/**
 * Development → Biomechanics: markerless motion analysis of pitchers and hitters from video.
 *
 *   /dev/biomech                 recent analyses
 *   /dev/biomech/new             pick a player and a video, choose the moment, analyse, review, save
 *   /dev/biomech/:id             one analysis: video with skeleton, key moments, metrics, curves
 *   /dev/biomech/compare?a=&b=   two analyses side by side
 *
 * Tracking runs in the coach's browser (src/pose.ts); the maths is shared (biomech.ts).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Hls from "hls.js";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  type Analysis,
  EVENT_LABEL,
  type EventKey,
  type Events,
  type Movement,
  type PoseTrack,
  analyzeTrack,
  biomechMetric,
  decodeTrack,
  encodeTrack,
  eventsFor,
  formatBiomech,
  guessSide,
} from "@diamond/shared";
import { api } from "../../api";
import { AnalysisCurves, BiomechPlayer, type Clip, MetricsReport } from "../../components/BiomechPlayer";
import { type Series, TrendChart } from "../../components/DevCharts";
import { type DevVideo, formatDay, fullName, today } from "../../dev/types";
import { POSE_MODEL, type Tracked, loadPose, measureFps, trackPose } from "../../pose";
import { useSession } from "../../session";
import { queueUploads } from "../../upload-queue";
import { PlayerSelect, useRoster } from "./common";

interface ListItem {
  id: string;
  playerId: string;
  firstName: string;
  lastName: string;
  devVideoId: string | null;
  movement: Movement;
  side: "R" | "L";
  recordedOn: string;
  title: string | null;
  fps: number;
  metrics: Record<string, number | null>;
}
interface Saved {
  analysis: {
    id: string;
    playerId: string;
    movement: Movement;
    side: "R" | "L";
    view: string;
    recordedOn: string;
    title: string | null;
    notes: string | null;
    fps: number;
    track: { times: number[]; aspect: number; data: string; videoFromMs?: number; videoStepMs?: number };
    events: Events;
    metrics: Record<string, number | null>;
    player: { id: string; firstName: string; lastName: string; heightIn: number | null };
  };
  video: { id: string; title: string; fps: number | null; playback: { url: string } | null } | null;
}

const MOVEMENT_LABEL: Record<Movement, string> = { pitch: "Pitching", swing: "Hitting" };
/** The headline numbers for lists and trends. */
const KEY_METRICS: Record<Movement, string[]> = {
  pitch: ["strideLengthPct", "leadKneeExtension", "separationFP", "pelvisPeakVel", "trunkPeakVel", "trunkFwdTiltRel"],
  swing: ["strideLengthPct", "separationFD", "pelvisPeakVel", "trunkPeakVel", "headMovePct", "fdToContactMs"],
};

// ─── List ─────────────────────────────────────────────────────────────────────

export function BiomechPage() {
  const [movement, setMovement] = useState<Movement | "">("");
  const q = useQuery({ queryKey: ["biomech", "all", movement], queryFn: () => api<{ analyses: ListItem[] }>(`/api/biomech${movement ? `?movement=${movement}` : ""}`) });
  const list = q.data?.analyses ?? [];
  return (
    <>
      <div className="page-head">
        <p className="muted" style={{ margin: 0, maxWidth: 700 }}>
          Markerless motion analysis from video, for pitchers and hitters: the body is tracked frame by frame, then stride, front leg, hip–shoulder separation, rotation speeds and the kinematic sequence are measured.
        </p>
        <div className="actions">
          <Link className="btn primary" to="/dev/biomech/new">
            New analysis
          </Link>
        </div>
      </div>
      <div className="chip-row" style={{ marginBottom: 12 }}>
        {(["", "pitch", "swing"] as const).map((m) => (
          <button key={m} type="button" className="chip" aria-pressed={movement === m} onClick={() => setMovement(m)}>
            {m ? MOVEMENT_LABEL[m] : "All"}
          </button>
        ))}
      </div>
      {q.isLoading && <p className="muted">Loading…</p>}
      {q.data && !list.length && (
        <div className="empty">
          No analyses yet. Film a pitch or swing side-on in slow motion with the whole body in view, then start a new analysis.
          <div>
            <Link className="btn primary" to="/dev/biomech/new">
              New analysis
            </Link>
          </div>
        </div>
      )}
      {list.length > 0 && <AnalysisTable list={list} showPlayer />}
      <CaptureTips />
    </>
  );
}

function AnalysisTable({ list, showPlayer }: { list: ListItem[]; showPlayer?: boolean }) {
  const movements = [...new Set(list.map((a) => a.movement))];
  return (
    <>
      {movements.map((mv) => {
        const rows = list.filter((a) => a.movement === mv);
        return (
          <section key={mv} className="section">
            <h2>{MOVEMENT_LABEL[mv]}</h2>
            <div className="table-scroll">
              <table className="stats">
                <thead>
                  <tr>
                    <th className="text">Date</th>
                    {showPlayer && <th className="text">Player</th>}
                    <th className="text">Clip</th>
                    {KEY_METRICS[mv].map((k) => (
                      <th key={k} title={biomechMetric(mv, k)?.label}>
                        {biomechMetric(mv, k)?.short}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((a) => (
                    <tr key={a.id}>
                      <td className="text">
                        <Link to={`/dev/biomech/${a.id}`}>{formatDay(a.recordedOn)}</Link>
                      </td>
                      {showPlayer && (
                        <td className="text">
                          <Link to={`/players/${a.playerId}/biomech`}>{fullName(a)}</Link>
                        </td>
                      )}
                      <td className="text">
                        <Link to={`/dev/biomech/${a.id}`}>{a.title || `${MOVEMENT_LABEL[a.movement]} (${a.side === "R" ? "right" : "left"})`}</Link>
                      </td>
                      {KEY_METRICS[mv].map((k) => (
                        <td key={k}>{formatBiomech(biomechMetric(mv, k)!, a.metrics[k])}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </>
  );
}

function CaptureTips() {
  return (
    <details className="capture-tips">
      <summary>
        <b>How to film for the best numbers</b>
      </summary>
      <ul>
        <li>Slow motion, 120 or 240 frames a second. Normal 30 fps video is too coarse for timing and rotation speeds.</li>
        <li>Side-on, level with the hips, about 6–10 m away: for a pitcher, square to the line to home plate; for a hitter, square to the line to the pitcher.</li>
        <li>The whole body in frame from leg lift (or load) to follow-through, feet included. A tripod, not a hand.</li>
        <li>Good light, and nobody walking between the camera and the athlete. Plain clothing helps more than dark, baggy layers.</li>
        <li>Same spot, same height, same distance every time, so numbers compare session to session.</li>
      </ul>
    </details>
  );
}

// ─── New analysis ─────────────────────────────────────────────────────────────

type Source = { kind: "file"; file: File; url: string } | { kind: "video"; video: DevVideo };

export function NewAnalysisPage() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast } = useSession();
  const roster = useRoster();
  const [playerId, setPlayerId] = useState(params.get("player") ?? "");
  const player = roster.data?.players.find((p) => p.id === playerId);
  const isPitcher = Boolean(player && [player.primaryPosition, ...(player.positions ?? [])].some((x) => /P$|^P/.test(x ?? "")));
  const [movement, setMovement] = useState<Movement>((params.get("movement") as Movement) || "pitch");
  const [side, setSide] = useState<"R" | "L">("R");
  const [recordedOn, setRecordedOn] = useState(today());
  const [source, setSource] = useState<Source | null>(null);
  const [fileFps, setFileFps] = useState<number | null>(null);
  const [captureFps, setCaptureFps] = useState<number | null>(null);
  const [range, setRange] = useState<{ from: number; to: number } | null>(null);
  const [duration, setDuration] = useState(0);
  const [progress, setProgress] = useState<{ label: string; pct: number } | null>(null);
  const [tracked, setTracked] = useState<Tracked | null>(null);
  const [events, setEvents] = useState<Events>({});
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const abort = useRef<AbortController | null>(null);

  // Default the movement and side from the player.
  useEffect(() => {
    if (!player) return;
    if (!params.get("movement")) setMovement(isPitcher ? "pitch" : "swing");
  }, [player?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!player) return;
    const s = movement === "pitch" ? player.throws : player.bats;
    if (s === "L" || s === "R") setSide(s);
  }, [player?.id, movement]); // eslint-disable-line react-hooks/exhaustive-deps

  const uploads = useQuery({
    queryKey: ["player-uploads", playerId],
    queryFn: () => api<{ videos: DevVideo[] }>(`/api/players/${playerId}/uploads`),
    enabled: Boolean(playerId),
  });
  const usable = (uploads.data?.videos ?? []).filter((v) => v.status === "ready" && v.playback);

  // Load the chosen video into the preview.
  useEffect(() => {
    const v = video.current;
    if (!v || !source) return;
    setTracked(null);
    setRange(null);
    setError(null);
    let hls: Hls | null = null;
    const ready = async () => {
      const d = v.duration;
      setDuration(d);
      setRange({ from: 0, to: Math.min(d, 4) });
      const fps = source.kind === "video" && source.video.fps ? Math.round(source.video.fps) : await measureFps(v);
      setFileFps(fps);
      setCaptureFps(fps);
    };
    if (source.kind === "video") {
      const url = source.video.playback!.url;
      if (!v.canPlayType("application/vnd.apple.mpegurl") && Hls.isSupported()) {
        hls = new Hls({ maxBufferLength: 60 });
        hls.loadSource(url);
        hls.attachMedia(v);
      } else v.src = url;
    } else v.src = source.url;
    v.addEventListener("loadedmetadata", () => void ready(), { once: true });
    return () => hls?.destroy();
  }, [source]);
  useEffect(() => () => (source?.kind === "file" ? URL.revokeObjectURL(source.url) : undefined), [source]);

  const opts = { movement, side, heightIn: player?.heightIn ?? null };
  const result: Analysis | null = useMemo(() => (tracked ? analyzeTrack(tracked.track, opts, events) : null), [tracked, events, movement, side, player?.heightIn]); // eslint-disable-line react-hooks/exhaustive-deps
  const frames = range && fileFps ? Math.floor((range.to - range.from) * fileFps) : 0;

  const run = async () => {
    const v = video.current;
    if (!v || !range || !fileFps || !captureFps) return;
    setError(null);
    abort.current = new AbortController();
    try {
      setProgress({ label: "Loading the body tracker (about 45 MB the first time)", pct: 0 });
      await loadPose();
      const t = await trackPose(v, {
        from: range.from,
        to: range.to,
        fileFps,
        captureFps,
        maxFrames: 600,
        signal: abort.current.signal,
        onProgress: (d, n) => setProgress({ label: `Tracking the body: frame ${d} of ${n}`, pct: Math.round((d / n) * 100) }),
      });
      const found = t.track.img.filter((f) => f.some((p) => Number.isFinite(p.x))).length;
      if (found < t.track.times.length * 0.3) throw new Error("The body couldn't be found in most frames. Check the whole body is in view and well lit, or choose a different part of the clip.");
      setEvents({});
      setTracked(t);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message || "Tracking failed");
    } finally {
      setProgress(null);
    }
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!tracked || !result || !player) throw new Error("Nothing to save yet");
      let devVideoId: string | null = source?.kind === "video" ? source.video.id : null;
      if (source?.kind === "file") {
        // Upload the clip with the analysis, so it plays back with the skeleton later.
        devVideoId = await new Promise<string>((resolve, reject) => {
          void queueUploads(
            player.id,
            [source.file],
            { kind: movement === "pitch" ? "pitching" : "hitting", category: "development", shared: false, recordedOn, notes: null, title: title || `${MOVEMENT_LABEL[movement]} analysis` },
            () => qc.invalidateQueries({ queryKey: ["player-uploads", player.id] }),
            (id) => resolve(id),
          ).catch(reject);
          setTimeout(() => reject(new Error("The video upload didn't start; check your connection")), 30_000);
        });
      }
      const track = { ...encodeTrack(tracked.track), videoFromMs: tracked.videoFromMs, videoStepMs: tracked.videoStepMs };
      return api<{ id: string }>("/api/biomech", {
        body: {
          playerId: player.id,
          devVideoId,
          movement,
          side,
          view: "side",
          recordedOn,
          title: title || undefined,
          notes: notes || undefined,
          fps: tracked.fps,
          track,
          events: result.events,
          metrics: result.metrics,
          model: POSE_MODEL,
        },
      });
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["biomech"] });
      toast(source?.kind === "file" ? "Analysis saved. The video keeps uploading in the background." : "Analysis saved");
      nav(`/dev/biomech/${r.id}`);
    },
    onError: (e) => toast((e as Error).message, true),
  });

  const clip: Clip | null = tracked && source ? { url: source.kind === "file" ? source.url : source.video.playback!.url, hls: source.kind === "video", fromMs: tracked.videoFromMs, stepMs: tracked.videoStepMs } : null;

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <Link to="/dev/biomech">Biomechanics</Link>
        <span className="muted">/ New analysis</span>
      </div>
      {!tracked && (
        <div className="bio-setup">
          <div className="grid-2">
            <label className="field">
              Player
              <PlayerSelect roster={roster.data} value={playerId} onChange={(id) => (setPlayerId(id), setSource(null))} />
            </label>
            <label className="field">
              Date filmed
              <input type="date" value={recordedOn} max={today()} onChange={(e) => setRecordedOn(e.target.value)} />
            </label>
          </div>
          <div className="row" style={{ gap: 16, flexWrap: "wrap", marginTop: 12 }}>
            <fieldset className="seg-field">
              <legend>Movement</legend>
              <div className="seg">
                {(["pitch", "swing"] as const).map((m) => (
                  <button key={m} type="button" aria-pressed={movement === m} onClick={() => setMovement(m)}>
                    {MOVEMENT_LABEL[m]}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset className="seg-field">
              <legend>{movement === "pitch" ? "Throws" : "Bats"}</legend>
              <div className="seg">
                {(["R", "L"] as const).map((s) => (
                  <button key={s} type="button" aria-pressed={side === s} onClick={() => setSide(s)}>
                    {s === "R" ? "Right" : "Left"}
                  </button>
                ))}
              </div>
            </fieldset>
          </div>

          {playerId && (
            <section className="section">
              <h3>Video</h3>
              <div className="row" style={{ gap: 12, flexWrap: "wrap", alignItems: "start" }}>
                <label className="btn primary file-btn">
                  Choose a video file
                  <input type="file" accept="video/*" hidden onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) setSource({ kind: "file", file: f, url: URL.createObjectURL(f) });
                    e.target.value = "";
                  }} />
                </label>
                {usable.length > 0 && (
                  <label className="field" style={{ minWidth: 260 }}>
                    or one already uploaded
                    <select value={source?.kind === "video" ? source.video.id : ""} onChange={(e) => {
                      const v = usable.find((x) => x.id === e.target.value);
                      if (v) setSource({ kind: "video", video: v });
                    }}>
                      <option value="">Choose…</option>
                      {usable.map((v) => (
                        <option key={v.id} value={v.id}>
                          {formatDay(v.recordedOn)}: {v.title}
                          {v.fps ? ` (${Math.round(v.fps)} fps)` : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </section>
          )}

          <div className="bio-preview" hidden={!source}>
            <video ref={video} controls playsInline muted preload="auto" />
            {range && fileFps && (
              <div className="bio-trim">
                <p className="muted" style={{ margin: 0 }}>
                  Play or scrub to just before the {movement === "pitch" ? "leg lift" : "load"}, press <b>Start here</b>; then just after the follow-through, <b>End here</b>. One {movement === "pitch" ? "pitch" : "swing"}, 1–3 seconds.
                </p>
                <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "end" }}>
                  <button type="button" className="btn" onClick={() => video.current && setRange((r) => ({ from: video.current!.currentTime, to: Math.max(video.current!.currentTime + 0.2, r?.to ?? duration) }))}>
                    Start here ({range.from.toFixed(2)} s)
                  </button>
                  <button type="button" className="btn" onClick={() => video.current && setRange((r) => ({ from: Math.min(r?.from ?? 0, video.current!.currentTime - 0.2), to: video.current!.currentTime }))}>
                    End here ({range.to.toFixed(2)} s)
                  </button>
                  <label className="field" style={{ width: 150 }}>
                    This file: fps
                    <input type="number" min={10} max={1000} value={fileFps} onChange={(e) => setFileFps(Number(e.target.value) || 30)} />
                  </label>
                  <label className="field" style={{ width: 170 }}>
                    Filmed at: fps
                    <select value={captureFps ?? fileFps} onChange={(e) => setCaptureFps(Number(e.target.value))}>
                      {[...new Set([fileFps, 60, 120, 240, 480, 960])].sort((a, b) => a - b).map((f) => (
                        <option key={f} value={f}>
                          {f}
                          {f === fileFps ? " (same as file)" : ` (slow motion ×${Math.round((f / fileFps) * 10) / 10})`}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  {frames} frames to analyse{frames > 600 ? ` (every ${Math.ceil(frames / 600)}th, to keep it quick)` : ""}. Slow-motion clips shared from an iPhone often play at 30 fps: set "Filmed at" to 240 so timing is real time.
                </p>
                {error && <p className="error-text">{error}</p>}
                {progress ? (
                  <div className="bio-progress" role="status">
                    <span>{progress.label}</span>
                    <progress max={100} value={progress.pct} />
                    <button type="button" className="btn small ghost" onClick={() => abort.current?.abort()}>
                      Stop
                    </button>
                  </div>
                ) : (
                  <button type="button" className="btn primary" disabled={!player || range.to - range.from < 0.2} onClick={() => void run()}>
                    Analyse this {movement === "pitch" ? "pitch" : "swing"}
                  </button>
                )}
              </div>
            )}
          </div>
          {!source && <CaptureTips />}
        </div>
      )}

      {tracked && result && clip && player && (
        <Review
          clip={clip}
          track={tracked.track}
          movement={movement}
          side={side}
          result={result}
          onSetEvent={(k, f) => setEvents((e) => ({ ...e, [k]: f }))}
          onSwitchSide={(s) => {
            setSide(s);
            setEvents({});
          }}
          header={
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <div>
                <h2 style={{ margin: 0 }}>
                  {fullName(player)}: {MOVEMENT_LABEL[movement].toLowerCase()}
                </h2>
                <p className="muted" style={{ margin: 0 }}>
                  Check each key moment against the video. If one is off, step to the right frame and press <b>Set here</b>; the numbers update.
                </p>
              </div>
              <button type="button" className="btn ghost" onClick={() => setTracked(null)}>
                Back to the video
              </button>
            </div>
          }
          footer={
            <div className="bio-save">
              <label className="field" style={{ flex: 1, minWidth: 220 }}>
                Title (optional)
                <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="Bullpen fastball, cage front toss…" />
              </label>
              <label className="field" style={{ flex: 2, minWidth: 260 }}>
                Notes
                <input value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
              </label>
              <button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? "Saving…" : "Save analysis"}
              </button>
            </div>
          }
        />
      )}
    </>
  );
}

function Review({ clip, track, movement, side, result, onSetEvent, onSwitchSide, header, footer, compare }: { clip: Clip; track: PoseTrack; movement: Movement; side: "R" | "L"; result: Analysis; onSetEvent?: (k: EventKey, f: number) => void; onSwitchSide?: (s: "R" | "L") => void; header?: ReactNode; footer?: ReactNode; compare?: { a: Analysis; label: string } | null }) {
  const [cursor, setCursor] = useState<number | null>(null);
  const missing = eventsFor(movement).filter((k) => result.events[k] == null);
  // The stride foot gives away the side; a mismatch flips the front and back legs in every number.
  const guessed = useMemo(() => guessSide(track), [track]);
  const hand = (s: "R" | "L") => `${s === "R" ? "right" : "left"}-handed ${movement === "pitch" ? "pitcher" : "hitter"}`;
  return (
    <div className="bio-review">
      {header}
      {result.warnings.map((w) => (
        <p key={w} className="notice">
          {w}
        </p>
      ))}
      {guessed && guessed !== side && (
        <p className="notice side-notice">
          The {guessed === "R" ? "left" : "right"} foot strides in this clip, so this looks like a {hand(guessed)}, not a {hand(side)}. With the wrong side the front and back legs swap and the numbers are wrong.{" "}
          {onSwitchSide && (
            <button type="button" className="btn small primary" onClick={() => onSwitchSide(guessed)}>
              Switch to {hand(guessed)}
            </button>
          )}
        </p>
      )}
      {missing.length > 0 && <p className="notice">Couldn't find: {missing.map((k) => EVENT_LABEL[k]).join(", ")}. Step to the frame and press Set here.</p>}
      <div className="bio-layout">
        <BiomechPlayer clip={clip} track={track} movement={movement} side={side} events={result.events} onSetEvent={onSetEvent} onFrame={setCursor} />
        <div>
          <MetricsReport movement={movement} metrics={result.metrics} compare={compare ? compare.a.metrics : undefined} compareLabel={compare?.label} />
        </div>
      </div>
      <AnalysisCurves a={result} movement={movement} cursorFrame={cursor} compare={compare} />
      {footer}
    </div>
  );
}

// ─── One analysis ─────────────────────────────────────────────────────────────

function useAnalysis(id: string | null) {
  return useQuery({ queryKey: ["biomech", id], queryFn: () => api<Saved>(`/api/biomech/${id}`), enabled: Boolean(id) });
}
function computed(s: Saved, events?: Events, side?: "R" | "L") {
  const a = s.analysis;
  const track = decodeTrack(a.track);
  // A changed side means the saved moments were found for the other leg: find them again.
  const ev = events ?? (side && side !== a.side ? {} : a.events);
  return { track, result: analyzeTrack(track, { movement: a.movement, side: side ?? a.side, heightIn: a.player.heightIn }, ev) };
}
function clipOf(s: Saved): Clip | null {
  const t = s.analysis.track;
  if (!s.video?.playback || t.videoFromMs == null || !t.videoStepMs) return null;
  return { url: s.video.playback.url, hls: true, fromMs: t.videoFromMs, stepMs: t.videoStepMs };
}

export function AnalysisPage() {
  const { id = "" } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { toast } = useSession();
  const q = useAnalysis(id);
  const [events, setEvents] = useState<Events | null>(null);
  const [side, setSide] = useState<"R" | "L" | null>(null);
  const others = useQuery({
    queryKey: ["biomech", "player", q.data?.analysis.playerId, q.data?.analysis.movement],
    queryFn: () => api<{ analyses: ListItem[] }>(`/api/biomech?playerId=${q.data!.analysis.playerId}&movement=${q.data!.analysis.movement}`),
    enabled: Boolean(q.data),
  });
  const base = useMemo(() => (q.data ? computed(q.data, events ?? undefined, side ?? undefined) : null), [q.data, events, side]);
  const save = useMutation({
    mutationFn: () => api(`/api/biomech/${id}`, { method: "PATCH", body: { events: base!.result.events, metrics: base!.result.metrics, ...(side ? { side } : {}) } }),
    onSuccess: () => {
      setEvents(null);
      setSide(null);
      qc.invalidateQueries({ queryKey: ["biomech"] });
      toast("Key moments saved");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/biomech/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["biomech"] });
      nav(`/players/${q.data!.analysis.playerId}/biomech`);
    },
  });
  if (q.error) return <p className="error-text">{(q.error as Error).message}</p>;
  if (!q.data || !base) return <p className="muted">Loading…</p>;
  const a = q.data.analysis;
  const clip = clipOf(q.data);
  const choices = (others.data?.analyses ?? []).filter((x) => x.id !== id);
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <Link to="/dev/biomech">Biomechanics</Link>
        <span className="muted">/</span>
        <Link to={`/players/${a.playerId}/biomech`}>{fullName(a.player)}</Link>
      </div>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
        <div>
          <h2 style={{ margin: 0 }}>{a.title || `${MOVEMENT_LABEL[a.movement]} (${a.side === "R" ? "right" : "left"})`}</h2>
          <p className="muted" style={{ margin: 0 }}>
            {formatDay(a.recordedOn)} · {Math.round(a.fps)} frames a second{a.notes ? ` · ${a.notes}` : ""}
          </p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {choices.length > 0 && (
            <select value="" onChange={(e) => e.target.value && nav(`/dev/biomech/compare?a=${id}&b=${e.target.value}`)} aria-label="Compare with">
              <option value="">Compare with…</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {formatDay(c.recordedOn)}
                  {c.title ? `: ${c.title}` : ""}
                </option>
              ))}
            </select>
          )}
          {(events || side) && (
            <button type="button" className="btn primary" onClick={() => save.mutate()} disabled={save.isPending}>
              Save changes
            </button>
          )}
          <button type="button" className="btn ghost" onClick={() => confirm("Delete this analysis? The video stays.") && remove.mutate()}>
            Delete
          </button>
        </div>
      </div>
      {!clip && <p className="notice">{q.data.video ? "The video is still processing; the skeleton appears over it when it's ready. The numbers below are complete." : "The video for this analysis isn't available."}</p>}
      {clip ? (
        <Review
          clip={clip}
          track={base.track}
          movement={a.movement}
          side={side ?? a.side}
          result={base.result}
          onSetEvent={(k, f) => setEvents((e) => ({ ...(e ?? base.result.events), [k]: f }))}
          onSwitchSide={(s) => {
            setSide(s);
            setEvents(null);
          }}
        />
      ) : (
        <>
          <MetricsReport movement={a.movement} metrics={base.result.metrics} />
          <AnalysisCurves a={base.result} movement={a.movement} />
        </>
      )}
    </>
  );
}

// ─── Compare ──────────────────────────────────────────────────────────────────

export function ComparePage() {
  const [params] = useSearchParams();
  const A = useAnalysis(params.get("a"));
  const B = useAnalysis(params.get("b"));
  const [seek, setSeek] = useState<{ a: { frame: number }; b: { frame: number } } | null>(null);
  const ca = useMemo(() => (A.data ? computed(A.data) : null), [A.data]);
  const cb = useMemo(() => (B.data ? computed(B.data) : null), [B.data]);
  if (A.error || B.error) return <p className="error-text">{((A.error ?? B.error) as Error).message}</p>;
  if (!A.data || !B.data || !ca || !cb) return <p className="muted">Loading…</p>;
  const a = A.data.analysis;
  const b = B.data.analysis;
  if (a.movement !== b.movement) return <p className="error-text">Pick two analyses of the same movement to compare.</p>;
  const base = (x: Saved["analysis"]) => `${x.playerId === a.playerId && x.playerId === b.playerId ? "" : `${x.player.firstName} `}${x.title ? x.title : formatDay(x.recordedOn, { month: "short", day: "numeric", year: "numeric" })}`;
  // Two clips from the same day with no titles still need telling apart.
  const same = base(a) === base(b);
  const label = (x: Saved["analysis"]) => `${base(x)}${same ? (x.id === a.id ? " (A)" : " (B)") : ""}`;
  const clipA = clipOf(A.data);
  const clipB = clipOf(B.data);
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <Link to="/dev/biomech">Biomechanics</Link>
        <span className="muted">/ Compare</span>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <span className="muted">Line both up at:</span>
        {eventsFor(a.movement).map((k) => (
          <button key={k} type="button" className="chip" onClick={() => setSeek({ a: { frame: ca.result.events[k] ?? 0 }, b: { frame: cb.result.events[k] ?? 0 } })}>
            {EVENT_LABEL[k]}
          </button>
        ))}
      </div>
      <div className="bio-compare">
        {[
          { s: A.data, c: ca, clip: clipA, seekTo: seek?.a },
          { s: B.data, c: cb, clip: clipB, seekTo: seek?.b },
        ].map(({ s, c, clip, seekTo }) => (
          <div key={s.analysis.id}>
            <h3 style={{ margin: "0 0 6px" }}>
              <Link to={`/dev/biomech/${s.analysis.id}`}>
                {fullName(s.analysis.player)}, {label(s.analysis)}
              </Link>
            </h3>
            {clip ? <BiomechPlayer clip={clip} track={c.track} movement={s.analysis.movement} side={s.analysis.side} events={c.result.events} seekTo={seekTo} /> : <p className="notice">Video still processing.</p>}
          </div>
        ))}
      </div>
      <h2 style={{ marginTop: 24 }}>
        {label(a)} against {label(b)}
      </h2>
      <MetricsReport movement={a.movement} metrics={ca.result.metrics} compare={cb.result.metrics} compareLabel={label(b)} />
      <AnalysisCurves a={ca.result} movement={a.movement} compare={{ a: cb.result, label: label(b) }} />
    </>
  );
}

// ─── Player tab ───────────────────────────────────────────────────────────────

const COLORS = ["#17171a", "#d31729", "#1f6fd1", "#2e9d4f", "#e07b00", "#6b4f8a"];

export function PlayerBiomech({ playerId }: { playerId: string }) {
  const q = useQuery({ queryKey: ["biomech", "player", playerId], queryFn: () => api<{ analyses: ListItem[] }>(`/api/biomech?playerId=${playerId}`) });
  const list = q.data?.analyses ?? [];
  const movements = [...new Set(list.map((a) => a.movement))];
  const [mv, setMv] = useState<Movement | null>(null);
  const movement = mv ?? movements[0] ?? "pitch";
  const [metric, setMetric] = useState<string | null>(null);
  const rows = list.filter((a) => a.movement === movement);
  const key = metric ?? KEY_METRICS[movement][0]!;
  const def = biomechMetric(movement, key);
  const series: Series[] = def
    ? [{ label: def.label, color: COLORS[1]!, points: rows.filter((a) => a.metrics[key] != null).map((a) => ({ date: a.recordedOn, value: a.metrics[key]!, note: a.title ?? undefined })) }]
    : [];
  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <p className="muted" style={{ margin: 0, maxWidth: 640 }}>
          Markerless motion analysis from slow-motion video. Compare a player with himself, filmed the same way, to see changes in his mechanics.
        </p>
        <Link className="btn primary" to={`/dev/biomech/new?player=${playerId}`}>
          New analysis
        </Link>
      </div>
      {q.data && !list.length && <div className="empty">No analyses for this player yet.</div>}
      {list.length > 0 && (
        <>
          {movements.length > 1 && (
            <div className="chip-row" style={{ margin: "12px 0" }}>
              {movements.map((m) => (
                <button key={m} type="button" className="chip" aria-pressed={m === movement} onClick={() => (setMv(m), setMetric(null))}>
                  {MOVEMENT_LABEL[m]}
                </button>
              ))}
            </div>
          )}
          {rows.length > 1 && def && (
            <section className="section">
              <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <h3 style={{ margin: 0 }}>Over time</h3>
                <select value={key} onChange={(e) => setMetric(e.target.value)} aria-label="Metric">
                  {KEY_METRICS[movement].map((k) => (
                    <option key={k} value={k}>
                      {biomechMetric(movement, k)?.label}
                    </option>
                  ))}
                </select>
              </div>
              <TrendChart series={series} unit={def.unit} decimals={def.decimals} label={`${def.label} over time`} />
            </section>
          )}
          <AnalysisTable list={rows} />
        </>
      )}
    </>
  );
}
