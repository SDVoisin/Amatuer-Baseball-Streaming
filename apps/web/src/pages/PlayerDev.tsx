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
  TEST_METRICS,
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
  const [liftChoice, setLiftChoice] = useState<string | undefined>(undefined);
  const [resultOpen, setResultOpen] = useState(false);
  const logLift = (lift?: string) => {
    setLiftChoice(lift);
    setLiftOpen(true);
  };
  const [chart, setChart] = useState<string | null>(null);
  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data) return <p className="muted">Loading…</p>;
  const byMetric = new Map<string, MetricRow[]>();
  for (const m of q.data.metrics) {
    if (!METRIC_BY_KEY[m.metric]) continue;
    byMetric.set(m.metric, [...(byMetric.get(m.metric) ?? []), m]);
  }
  const tests = [...byMetric.keys()].filter((k) => !LIFT_KEYS.has(k));
  // Lifts in the catalogue's order: the main lifts always, then any others with a max.
  const lifts = LIFTS.map((l) => liftMetricKey(l.key)).filter((k) => byMetric.has(k));
  const liftRows = LIFTS.filter((l) => l.core || byMetric.has(liftMetricKey(l.key))).map((l) => liftMetricKey(l.key));
  const shown = chart && byMetric.has(chart) ? chart : (tests.find((k) => (byMetric.get(k)?.length ?? 0) > 1) ?? tests[0] ?? null);
  const shownDef = shown ? METRIC_BY_KEY[shown] : undefined;
  const liftSeries: Series[] = lifts.map((k, i) => ({
    label: METRIC_BY_KEY[k]!.label,
    color: ["#17171a", "#d31729", "#1f6fd1", "#2e9d4f", "#e07b00", "#6b4f8a"][i % 6]!,
    points: byMetric.get(k)!.map((m) => ({ date: m.date, value: m.value, note: m.detail?.weight ? `${m.detail.weight} × ${m.detail.reps ?? 1}` : undefined })),
  }));

  return (
    <>
      {!tests.length && !lifts.length ? (
        <div className="empty">
          No testing or strength results yet. Log a result here, or record a whole group at a <Link to="/dev/testing">test event</Link>.
          <div className="row" style={{ gap: 8, justifyContent: "center" }}>
            <button className="btn primary" type="button" onClick={() => setResultOpen(true)}>
              Log a test result
            </button>
            <button className="btn" type="button" onClick={() => setLiftOpen(true)}>
              Log a lift
            </button>
          </div>
        </div>
      ) : (
        <div className="row" style={{ gap: 8, justifyContent: "flex-end", marginBottom: 8 }}>
          <button className="btn" type="button" onClick={() => setResultOpen(true)}>
            Log a test result
          </button>
          <button className="btn" type="button" onClick={() => setLiftOpen(true)}>
            Log a lift
          </button>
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
      <section className="section">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>Strength</h2>
          <button className="btn" type="button" onClick={() => logLift()}>
            Log a lift
          </button>
        </div>
        <div className={lifts.length ? "grid-2" : undefined} style={{ marginTop: 12 }}>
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
                {liftRows.map((k) => {
                  const list = byMetric.get(k);
                  const def = METRIC_BY_KEY[k]!;
                  if (!list) {
                    // A main lift with no max yet: say so, with a quick way to log it.
                    return (
                      <tr key={k} className="unlogged">
                        <td>{def.label}</td>
                        <td colSpan={3} className="muted">
                          Not logged yet
                        </td>
                        <td>
                          <button className="btn small" type="button" onClick={() => logLift(k.replace(/^lift_/, ""))} aria-label={`Log ${def.label}`}>
                            Log
                          </button>
                        </td>
                      </tr>
                    );
                  }
                  const last = list.at(-1)!;
                  return (
                    <tr key={k}>
                      <td>{def.label}</td>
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
          {lifts.length > 0 && (
            <div className="panel">
              <TrendChart label="Estimated maxes over time" unit="lb" decimals={0} series={liftSeries} />
            </div>
          )}
        </div>
      </section>
      <LogLiftDialog open={liftOpen} onClose={() => setLiftOpen(false)} playerId={playerId} lift={liftChoice} />
      {resultOpen && <LogResultDialog playerId={playerId} onClose={() => setResultOpen(false)} />}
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

/** One test result for one player, without setting up a test event: for players who test on their own (alumni). */
function LogResultDialog({ playerId, onClose }: { playerId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useSession();
  const [metric, setMetric] = useState("");
  const [value, setValue] = useState("");
  const [date, setDate] = useState(today());
  const def = METRIC_BY_KEY[metric];
  const n = Number(value);
  const odd = def && value.trim() !== "" && Number.isFinite(n) && (n < def.min || n > def.max);
  const save = useMutation({
    mutationFn: () => api(`/api/players/${playerId}/metrics`, { body: { measuredOn: date, metric, value: n, unit: def!.unit, source: "Logged on profile" } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["development", playerId] });
      qc.invalidateQueries({ queryKey: ["alumni"] });
      toast(`${def!.label} saved`);
      setValue("");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const ok = def && value.trim() !== "" && Number.isFinite(n);
  return (
    <Dialog
      open
      title="Log a test result"
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>
            Done
          </button>
          <button className="btn primary" type="submit" form="log-result" disabled={!ok || save.isPending}>
            Save result
          </button>
        </>
      }
    >
      <form
        id="log-result"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (odd && !confirm(`${value} ${def!.unit} is outside the usual ${def!.min}–${def!.max}. Save it anyway?`)) return;
          save.mutate();
        }}
      >
        <label className="field">
          Test
          <select value={metric} onChange={(e) => setMetric(e.target.value)} required autoFocus>
            <option value="">Choose…</option>
            {METRIC_CATEGORIES.filter((c) => c.key !== "strength").map((c) => (
              <optgroup key={c.key} label={c.label}>
                {TEST_METRICS.filter((d) => d.category === c.key).map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.label} ({d.unit})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
          <label className="field" style={{ flex: 1, minWidth: 140 }}>
            Result {def && <small>{def.unit}</small>}
            <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.\-]/g, ""))} required />
          </label>
          <label className="field" style={{ flex: 1, minWidth: 160 }}>
            Date
            <input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required />
          </label>
        </div>
        {odd && <p className="error-text" style={{ margin: 0 }}>That's outside the usual range for {def!.label.toLowerCase()} ({def!.min}–{def!.max} {def!.unit}). Check it before saving.</p>}
        <p className="muted" style={{ margin: 0 }}>Saving keeps this open so you can log the next test.</p>
      </form>
    </Dialog>
  );
}
