/**
 * A player's development, on their profile: testing and strength (with trends), TrackMan
 * sessions (velo by pitch type, movement, exit velo) and development video.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";
import {
  DEV_VIDEO_KINDS,
  LIFTS,
  METRIC_BY_KEY,
  METRIC_CATEGORIES,
  TM_PITCH_TYPES,
  formatMetric,
  improvement,
  liftMetricKey,
} from "@diamond/shared";
import { api } from "../api";
import { Dialog } from "../components/Dialog";
import { MovementPlot, PITCH_COLORS, type Series, TrendChart } from "../components/DevCharts";
import { VideoPlayer } from "../components/VideoPlayer";
import { type DevVideo, type MetricRow, type PlayerDevelopment, formatDay, today } from "../dev/types";
import { useSession } from "../session";
import { sendChunks } from "../upload";
import { LogLiftDialog } from "./dev/Strength";
import { sessionSummary } from "./dev/Trackman";

export function useDevelopment(playerId: string) {
  return useQuery({
    queryKey: ["development", playerId],
    queryFn: () => api<PlayerDevelopment>(`/api/players/${playerId}/development`),
    // Keep checking while a video is processing.
    refetchInterval: (q) => (q.state.data?.videos.some((v) => ["uploaded", "processing"].includes(v.status)) ? 5000 : false),
  });
}

const LIFT_KEYS = new Set(LIFTS.map((l) => liftMetricKey(l.key)));

export function PlayerTesting({ playerId }: { playerId: string }) {
  const q = useDevelopment(playerId);
  const [liftOpen, setLiftOpen] = useState(false);
  const [chart, setChart] = useState<string | null>(null);
  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data) return <p className="muted">Loading…</p>;
  const byMetric = new Map<string, MetricRow[]>();
  for (const m of q.data.metrics) {
    if (!METRIC_BY_KEY[m.metric]) continue;
    byMetric.set(m.metric, [...(byMetric.get(m.metric) ?? []), m]);
  }
  const tests = [...byMetric.keys()].filter((k) => !LIFT_KEYS.has(k));
  const lifts = [...byMetric.keys()].filter((k) => LIFT_KEYS.has(k));
  const shown = chart && byMetric.has(chart) ? chart : (tests.find((k) => (byMetric.get(k)?.length ?? 0) > 1) ?? tests[0] ?? null);
  const shownDef = shown ? METRIC_BY_KEY[shown] : undefined;
  const liftSeries: Series[] = lifts.map((k, i) => ({
    label: METRIC_BY_KEY[k]!.label,
    color: ["#17171a", "#d31729", "#1f6fd1", "#2e9d4f", "#e07b00", "#6b4f8a"][i % 6]!,
    points: byMetric.get(k)!.map((m) => ({ date: m.date, value: m.value, note: m.detail?.weight ? `${m.detail.weight} × ${m.detail.reps ?? 1}` : undefined })),
  }));

  return (
    <>
      {!tests.length && !lifts.length && (
        <div className="empty">
          No testing or strength results yet. Results come from <Link to="/dev/testing">test events</Link> and logged lifts.
          <div>
            <button className="btn primary" type="button" onClick={() => setLiftOpen(true)}>
              Log a lift
            </button>
          </div>
        </div>
      )}
      {tests.length > 0 && (
        <section className="section">
          <h2>Testing</h2>
          <div className="grid-2 testing-split">
            <div className="table-scroll">
              <table className="stats">
                <thead>
                  <tr>
                    <th>Measurement</th>
                    <th>Latest</th>
                    <th>Change</th>
                    <th>Best</th>
                    <th>Tested</th>
                  </tr>
                </thead>
                {METRIC_CATEGORIES.map((c) => {
                  const keys = tests.filter((k) => METRIC_BY_KEY[k]!.category === c.key);
                  if (!keys.length) return null;
                  return (
                    <tbody key={c.key}>
                      <tr className="group-row">
                        <th colSpan={5}>{c.label}</th>
                      </tr>
                      {keys.map((k) => {
                        const def = METRIC_BY_KEY[k]!;
                        const list = byMetric.get(k)!;
                        const last = list.at(-1)!;
                        const prev = list.at(-2);
                        const best = list.reduce((b, m) => ((def.lowerIsBetter ? m.value < b : m.value > b) ? m.value : b), list[0]!.value);
                        const ch = prev ? improvement(def, prev.value, last.value) : null;
                        return (
                          <tr key={k} aria-selected={k === shown} className={k === shown ? "selected" : undefined}>
                            <td className="click" onClick={() => setChart(k)}>
                              {def.label}
                            </td>
                            <td>
                              {formatMetric(def, last.value)} <small className="muted">{def.unit}</small>
                            </td>
                            <td>
                              {ch !== null && def.category !== "body" ? (
                                <span className={ch > 0 ? "up" : ch < 0 ? "down" : "muted"}>
                                  {ch > 0 ? "▲" : ch < 0 ? "▼" : ""}
                                  {formatMetric(def, Math.abs(ch))}
                                </span>
                              ) : ch !== null ? (
                                <span className="muted">
                                  {last.value - prev!.value >= 0 ? "+" : "−"}
                                  {formatMetric(def, Math.abs(last.value - prev!.value))}
                                </span>
                              ) : (
                                "–"
                              )}
                            </td>
                            <td>{formatMetric(def, best)}</td>
                            <td title={last.eventName ?? undefined}>{formatDay(last.date, { month: "short", year: "numeric" })}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  );
                })}
              </table>
            </div>
            {shownDef && shown && (
              <div className="panel">
                <h3>{shownDef.label}</h3>
                <TrendChart
                  label={`${shownDef.label} over time`}
                  unit={shownDef.unit}
                  decimals={shownDef.decimals}
                  series={[{ label: shownDef.label, color: "#17171a", points: byMetric.get(shown)!.map((m) => ({ date: m.date, value: m.value, note: m.eventName ?? undefined })) }]}
                />
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  {shownDef.lowerIsBetter ? "Lower is better. " : ""}Pick a measurement in the table to chart it.
                </p>
              </div>
            )}
          </div>
        </section>
      )}
      {(lifts.length > 0 || tests.length > 0) && (
        <section className="section">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2 style={{ margin: 0 }}>Strength</h2>
            <button className="btn" type="button" onClick={() => setLiftOpen(true)}>
              Log a lift
            </button>
          </div>
          {!lifts.length ? (
            <p className="muted">No lifts logged yet.</p>
          ) : (
            <div className="grid-2" style={{ marginTop: 12 }}>
              <div className="table-scroll">
                <table className="stats">
                  <thead>
                    <tr>
                      <th>Lift</th>
                      <th>Est. 1RM</th>
                      <th>Set</th>
                      <th>Best</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lifts.map((k) => {
                      const list = byMetric.get(k)!;
                      const last = list.at(-1)!;
                      return (
                        <tr key={k}>
                          <td>{METRIC_BY_KEY[k]!.label}</td>
                          <td>{last.value} lb</td>
                          <td>
                            {last.detail?.weight ?? last.value} × {last.detail?.reps ?? 1}
                          </td>
                          <td>{Math.max(...list.map((m) => m.value))}</td>
                          <td>{formatDay(last.date, { month: "short", day: "numeric", year: "2-digit" })}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="panel">
                <TrendChart label="Estimated maxes over time" unit="lb" decimals={0} series={liftSeries} />
              </div>
            </div>
          )}
        </section>
      )}
      <LogLiftDialog open={liftOpen} onClose={() => setLiftOpen(false)} playerId={playerId} />
    </>
  );
}

export function PlayerTrackman({ playerId }: { playerId: string }) {
  const q = useDevelopment(playerId);
  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data) return <p className="muted">Loading…</p>;
  const pens = q.data.sessions.filter((s) => s.kind === "bullpen").slice().sort((a, b) => a.date.localeCompare(b.date));
  const hits = q.data.sessions.filter((s) => s.kind === "hitting").slice().sort((a, b) => a.date.localeCompare(b.date));
  const typesSeen = TM_PITCH_TYPES.map((t) => t.key).filter((k) => pens.some((p) => p.pitchTypes.some((r) => r.type === k)));
  const veloSeries: Series[] = typesSeen
    .map((k) => ({
      label: k,
      color: PITCH_COLORS[k] ?? "#7a7f87",
      points: pens.flatMap((p) => {
        const r = p.pitchTypes.find((x) => x.type === k);
        const v = r?.veloAvg ?? r?.veloMax;
        return v != null ? [{ date: p.date, value: v, note: r?.veloMax != null ? `top ${r.veloMax}` : undefined }] : [];
      }),
    }))
    .filter((s) => s.points.length);
  const latestPen = pens.at(-1);
  const movement = pens.flatMap((p) =>
    p.pitchTypes.filter((r) => r.hb != null && r.ivb != null).map((r) => ({ type: r.type, hb: r.hb!, ivb: r.ivb!, date: p.date, latest: p === latestPen })),
  );
  const evSeries: Series[] = [
    { label: "Max EV", color: "#d31729", points: hits.filter((h) => h.hitting?.evMax != null).map((h) => ({ date: h.date, value: h.hitting!.evMax! })) },
    { label: "Avg EV", color: "#17171a", points: hits.filter((h) => h.hitting?.evAvg != null).map((h) => ({ date: h.date, value: h.hitting!.evAvg! })) },
  ].filter((s) => s.points.length);

  return (
    <>
      <div className="row" style={{ marginBottom: 16 }}>
        <Link className="btn primary" to={`/dev/trackman/new?kind=bullpen&playerId=${playerId}`}>
          Add a bullpen
        </Link>
        <Link className="btn primary" to={`/dev/trackman/new?kind=hitting&playerId=${playerId}`}>
          Add a hitting session
        </Link>
      </div>
      {!pens.length && !hits.length && <div className="empty">No TrackMan sessions yet.</div>}
      {pens.length > 0 && (
        <section className="section">
          <h2>Pitching</h2>
          <div className="grid-2">
            {veloSeries.length > 0 && (
              <div className="panel">
                <h3>Velo by pitch type (avg)</h3>
                <TrendChart label="Average velocity by pitch type over time" unit="mph" series={veloSeries} />
              </div>
            )}
            {movement.length > 0 && (
              <div className="panel">
                <h3>Movement</h3>
                <MovementPlot label="Pitch movement: horizontal and induced vertical break" points={movement} />
              </div>
            )}
          </div>
          <SessionTable sessions={pens.slice().reverse()} />
        </section>
      )}
      {hits.length > 0 && (
        <section className="section">
          <h2>Hitting</h2>
          {evSeries.length > 0 && (
            <div className="panel" style={{ maxWidth: 640, marginBottom: 12 }}>
              <h3>Exit velo</h3>
              <TrendChart label="Exit velocity over time" unit="mph" series={evSeries} />
            </div>
          )}
          <SessionTable sessions={hits.slice().reverse()} />
        </section>
      )}
    </>
  );
}

function SessionTable({ sessions }: { sessions: PlayerDevelopment["sessions"] }) {
  return (
    <div className="table-scroll" style={{ marginTop: 12 }}>
      <table className="stats">
        <thead>
          <tr>
            <th>Date</th>
            <th className="text">Session</th>
            <th className="text">Numbers</th>
            <th>Report</th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((s) => (
            <tr key={s.id}>
              <td>{formatDay(s.date, { month: "short", day: "numeric", year: "2-digit" })}</td>
              <td className="text">
                <Link to={`/dev/trackman/${s.id}`}>{s.title || (s.kind === "bullpen" ? "Bullpen" : "Hitting")}</Link>
              </td>
              <td className="text">{sessionSummary(s)}</td>
              <td>{s.files.length ? "Attached" : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const KIND_LABEL = Object.fromEntries(DEV_VIDEO_KINDS.map((k) => [k.key, k.label]));

/** Development video: upload bullpen, swing and lift videos to the profile and watch them. */
export function DevVideos({ playerId }: { playerId: string }) {
  const q = useDevelopment(playerId);
  const qc = useQueryClient();
  const { toast } = useSession();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("");
  const [current, setCurrent] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const del = useMutation({
    mutationFn: (id: string) => api(`/api/dev-videos/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["development", playerId] });
      toast("Video deleted");
    },
  });
  const videos = (q.data?.videos ?? []).filter((v) => !kind || v.kind === kind);
  const ready = videos.filter((v) => v.playback);
  const playing = ready.find((v) => v.id === current) ?? ready[0];
  const kindsPresent = DEV_VIDEO_KINDS.filter((k) => q.data?.videos.some((v) => v.kind === k.key));

  return (
    <>
      <div className="row" style={{ marginBottom: 12, justifyContent: "space-between" }}>
        <div className="chip-row" role="group" aria-label="Video type">
          <button type="button" className="chip" aria-pressed={kind === ""} onClick={() => setKind("")}>
            All
          </button>
          {kindsPresent.map((k) => (
            <button key={k.key} type="button" className="chip" aria-pressed={kind === k.key} onClick={() => setKind(k.key)}>
              {k.label}
            </button>
          ))}
        </div>
        <button className="btn primary" type="button" onClick={() => setOpen(true)}>
          Upload video
        </button>
      </div>
      {!q.data?.videos.length && <div className="empty">No development videos yet. Upload bullpens, swings or lifts from a phone or camera.</div>}
      {playing && (
        <div className="dev-video-layout">
          <VideoPlayer
            src={playing.playback!.url}
            caption={
              <span>
                <b>{playing.title}</b> · {KIND_LABEL[playing.kind]} · {formatDay(playing.recordedOn)}
              </span>
            }
          />
          {playing.notes && <p style={{ whiteSpace: "pre-wrap" }}>{playing.notes}</p>}
        </div>
      )}
      {videos.length > 0 && (
        <ul className="dev-video-list">
          {videos.map((v) => (
            <li key={v.id} className={v.id === playing?.id ? "current" : undefined}>
              <button type="button" disabled={!v.playback} onClick={() => setCurrent(v.id)}>
                <b>{v.title}</b>
                <span className="muted">
                  {KIND_LABEL[v.kind]} · {formatDay(v.recordedOn, { month: "short", day: "numeric", year: "numeric" })}
                  {v.durationMs ? ` · ${Math.round(v.durationMs / 1000)} s` : ""}
                </span>
                <VideoStatus v={v} progress={progress[v.id]} />
              </button>
              <button className="btn small ghost" type="button" onClick={() => del.mutate(v.id)} aria-label={`Delete ${v.title}`}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      <UploadDevVideo
        open={open}
        onClose={() => setOpen(false)}
        playerId={playerId}
        sessions={q.data?.sessions ?? []}
        onProgress={(id, pct) => setProgress((p) => ({ ...p, [id]: pct }))}
      />
    </>
  );
}

function VideoStatus({ v, progress }: { v: DevVideo; progress?: number }) {
  if (v.status === "ready") return null;
  if (v.status === "uploading") return <span className="pill working">Uploading {progress ?? Math.round((100 * v.receivedBytes) / v.sizeBytes)}%</span>;
  if (v.status === "failed") return <span className="pill bad" title={v.error ?? undefined}>Couldn't process</span>;
  return <span className="pill working">Processing</span>;
}

function UploadDevVideo({
  open,
  onClose,
  playerId,
  sessions,
  onProgress,
}: {
  open: boolean;
  onClose: () => void;
  playerId: string;
  sessions: PlayerDevelopment["sessions"];
  onProgress: (id: string, pct: number) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const [f, setF] = useState({ kind: "pitching", title: "", recordedOn: today(), notes: "", tmSessionId: "" });
  const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({
    mutationFn: async () => {
      if (!file) return;
      const { video } = await api<{ video: DevVideo }>(`/api/players/${playerId}/dev-videos`, {
        body: { filename: file.name, sizeBytes: file.size, kind: f.kind, title: f.title || file.name.replace(/\.[^.]+$/, ""), recordedOn: f.recordedOn, notes: f.notes || null, tmSessionId: f.tmSessionId || null },
      });
      qc.invalidateQueries({ queryKey: ["development", playerId] });
      onClose();
      await sendChunks(`/api/dev-videos/${video.id}`, file, 0, (b) => onProgress(video.id, Math.round((100 * b) / file.size)));
      await api(`/api/dev-videos/${video.id}/complete`, { method: "POST" });
      qc.invalidateQueries({ queryKey: ["development", playerId] });
    },
    onSuccess: () => {
      toast("Uploaded. The video is being processed.");
      setFile(null);
      setF({ ...f, title: "", notes: "" });
    },
    onError: (e) => toast((e as Error).message, true),
  });
  return (
    <Dialog
      open={open}
      title="Upload a development video"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="button" disabled={!file || upload.isPending} onClick={() => upload.mutate()}>
            Upload
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          <span>Video file</span>
          <input ref={fileRef} type="file" accept="video/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <div className="grid-2">
          <label className="field">
            <span>Type</span>
            <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              {DEV_VIDEO_KINDS.map((k) => (
                <option key={k.key} value={k.key}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Recorded</span>
            <input type="date" value={f.recordedOn} onChange={(e) => setF({ ...f, recordedOn: e.target.value })} />
          </label>
        </div>
        <label className="field">
          <span>Title</span>
          <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Bullpen, side view" />
        </label>
        {sessions.length > 0 && (
          <label className="field">
            <span>TrackMan session (optional)</span>
            <select value={f.tmSessionId} onChange={(e) => setF({ ...f, tmSessionId: e.target.value })}>
              <option value="">None</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {formatDay(s.date)} · {s.title || (s.kind === "bullpen" ? "Bullpen" : "Hitting")}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>Notes (optional)</span>
          <textarea rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
        </label>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>Only staff can see development videos.</p>
      </div>
    </Dialog>
  );
}
