/**
 * The analysed video with the tracked skeleton drawn over it, frame stepping, slow motion, the
 * key moments marked on the timeline, and (when editing) buttons to move a moment to this frame.
 * Plus the curves chart and the metrics report used on the biomechanics pages.
 */
import Hls from "hls.js";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Analysis,
  BIOMECH_METRICS,
  type BiomechMetricDef,
  EVENT_LABEL,
  type EventKey,
  type Events,
  type Movement,
  type PoseTrack,
  SKELETON,
  TIER_HELP,
  TIER_LABEL,
  type Tier,
  POSE_POINTS,
  eventsFor,
  formatBiomech,
} from "@diamond/shared";

export interface Clip {
  /** A video file on this device (object URL) or the uploaded video (HLS). */
  url: string;
  hls?: boolean;
  /** Where analysed frame 0 is in the file, and the step between analysed frames (ms). */
  fromMs: number;
  stepMs: number;
}

const IDX = Object.fromEntries(POSE_POINTS.map((p, i) => [p.key, i])) as Record<string, number>;

export function BiomechPlayer({
  clip,
  track,
  movement,
  side,
  events,
  onSetEvent,
  onFrame,
  seekTo,
}: {
  clip: Clip;
  track: PoseTrack;
  movement: Movement;
  side: "R" | "L";
  events: Events;
  /** When given, the coach can move a moment to the current frame. */
  onSetEvent?: (key: EventKey, frame: number) => void;
  onFrame?: (frame: number) => void;
  /** Jump to a frame from outside (a new object each time). */
  seekTo?: { frame: number } | null;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(0.25);
  const [skeleton, setSkeleton] = useState(true);
  const n = track.times.length;
  const frameAt = useCallback((tSec: number) => Math.max(0, Math.min(n - 1, Math.round((tSec * 1000 - clip.fromMs) / clip.stepMs))), [clip.fromMs, clip.stepMs, n]);
  const timeOf = useCallback((f: number) => (clip.fromMs + f * clip.stepMs) / 1000, [clip.fromMs, clip.stepMs]);

  // Load the video (HLS where needed) and start on the first analysed frame.
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let hls: Hls | null = null;
    const start = () => {
      v.currentTime = timeOf(events[movement === "pitch" ? "footPlant" : "footDown"] ?? 0);
    };
    if (clip.hls && !v.canPlayType("application/vnd.apple.mpegurl") && Hls.isSupported()) {
      hls = new Hls({ maxBufferLength: 30 });
      hls.loadSource(clip.url);
      hls.attachMedia(v);
      hls.on(Hls.Events.MANIFEST_PARSED, start);
    } else {
      v.src = clip.url;
      v.addEventListener("loadedmetadata", start, { once: true });
    }
    return () => hls?.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.url, clip.hls]);

  // Draw the skeleton for the frame on screen.
  const draw = useCallback(() => {
    const v = video.current;
    const c = canvas.current;
    if (!v || !c) return;
    const f = frameAt(v.currentTime);
    setFrame(f);
    onFrame?.(f);
    const w = c.clientWidth;
    const h = c.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr);
    if (c.height !== Math.round(h * dpr)) c.height = Math.round(h * dpr);
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (!skeleton) return;
    // The video is letterboxed inside the element: find the picture.
    const ar = track.aspect;
    const boxW = Math.min(w, h * ar);
    const boxH = boxW / ar;
    const ox = (w - boxW) / 2;
    const oy = (h - boxH) / 2;
    const pts = track.img[f]!;
    const P = (k: string) => {
      const p = pts[IDX[k]!]!;
      return Number.isFinite(p.x) ? { x: ox + p.x * boxW, y: oy + p.y * boxH } : null;
    };
    const lead = side === "R" ? "l" : "r";
    g.lineCap = "round";
    for (const [a, b] of SKELETON) {
      const pa = P(a);
      const pb = P(b);
      if (!pa || !pb) continue;
      const isLead = a.startsWith(lead) && b.startsWith(lead);
      const core = (a.endsWith("Hip") && b.endsWith("Hip")) || (a.endsWith("Shoulder") && b.endsWith("Shoulder"));
      g.strokeStyle = "rgba(0,0,0,0.55)";
      g.lineWidth = core ? 7 : 5;
      g.beginPath();
      g.moveTo(pa.x, pa.y);
      g.lineTo(pb.x, pb.y);
      g.stroke();
      g.strokeStyle = core ? "#ffd400" : isLead ? "#ff3b4a" : "#ffffff";
      g.lineWidth = core ? 4 : 2.5;
      g.stroke();
    }
    for (const k of Object.keys(IDX)) {
      const p = P(k);
      if (!p) continue;
      g.fillStyle = k.startsWith(lead) ? "#ff3b4a" : "#ffffff";
      g.beginPath();
      g.arc(p.x, p.y, 3, 0, Math.PI * 2);
      g.fill();
    }
  }, [frameAt, onFrame, side, skeleton, track]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let raf = 0;
    const loop = () => {
      draw();
      if (!v.paused) raf = requestAnimationFrame(loop);
    };
    const onPlay = () => {
      setPlaying(true);
      loop();
    };
    const onPause = () => {
      setPlaying(false);
      draw();
    };
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("seeked", draw);
    v.addEventListener("loadeddata", draw);
    window.addEventListener("resize", draw);
    draw();
    return () => {
      cancelAnimationFrame(raf);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("seeked", draw);
      v.removeEventListener("loadeddata", draw);
      window.removeEventListener("resize", draw);
    };
  }, [draw]);

  useEffect(() => {
    if (video.current) video.current.playbackRate = rate;
  }, [rate]);

  const go = (f: number) => {
    const v = video.current;
    if (!v) return;
    v.pause();
    v.currentTime = timeOf(Math.max(0, Math.min(n - 1, f)));
  };
  useEffect(() => {
    if (seekTo) go(seekTo.frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekTo]);
  const keys = eventsFor(movement);
  const ms = (f: number) => {
    const ref = events[movement === "pitch" ? "footPlant" : "footDown"];
    return ref == null ? null : Math.round(track.times[f]! - track.times[ref]!);
  };
  const rel = ms(frame);

  return (
    <div className="bio-player">
      <div className="bio-stage">
        <video ref={video} playsInline muted preload="auto" onClick={() => (video.current?.paused ? void video.current.play() : video.current?.pause())} />
        <canvas ref={canvas} aria-hidden="true" />
        <span className="bio-frame">
          Frame {frame + 1}/{n}
          {rel != null && ` · ${rel > 0 ? "+" : ""}${rel} ms from ${movement === "pitch" ? "foot plant" : "foot down"}`}
        </span>
      </div>
      <div className="bio-timeline">
        <input type="range" min={0} max={n - 1} value={frame} onChange={(e) => go(Number(e.target.value))} aria-label="Frame" />
        <div className="bio-ticks" aria-hidden="true">
          {keys.map((k, i) =>
            events[k] != null ? (
              // Alternate rows, so moments close together (foot plant and release) don't overlap.
              <span key={k} className={i % 2 ? "low" : undefined} style={{ left: `${(events[k]! / Math.max(1, n - 1)) * 100}%` }} title={EVENT_LABEL[k]}>
                {EVENT_LABEL[k]}
              </span>
            ) : null,
          )}
        </div>
      </div>
      <div className="bio-controls">
        <button type="button" className="btn small" onClick={() => go(frame - 1)} aria-label="Previous frame">
          ◀ Frame
        </button>
        <button type="button" className="btn small primary" onClick={() => (playing ? video.current?.pause() : void video.current?.play())}>
          {playing ? "Pause" : "Play"}
        </button>
        <button type="button" className="btn small" onClick={() => go(frame + 1)} aria-label="Next frame">
          Frame ▶
        </button>
        <select value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label="Speed">
          {[1, 0.5, 0.25, 0.1].map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={skeleton} onChange={(e) => setSkeleton(e.target.checked)} />
          Skeleton
        </label>
        <span className="bio-events">
          {keys.map((k) => (
            <span key={k} className="bio-event">
              <button type="button" className="chip" disabled={events[k] == null} onClick={() => events[k] != null && go(events[k]!)}>
                {EVENT_LABEL[k]}
              </button>
              {onSetEvent && (
                <button type="button" className="btn small ghost" onClick={() => onSetEvent(k, frame)} title={`Make frame ${frame + 1} the ${EVENT_LABEL[k].toLowerCase()}`}>
                  Set here
                </button>
              )}
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}

// ─── Curves ───────────────────────────────────────────────────────────────────

export interface Curve {
  label: string;
  color: string;
  values: number[];
  dashed?: boolean;
}

/** Lines over time (ms from foot plant / foot down), with the key moments marked. */
export function CurveChart({ t, curves, marks, unit, title, cursor }: { t: number[]; curves: Curve[]; marks: { label: string; t: number }[]; unit: string; title: string; cursor?: number | null }) {
  const W = 640;
  const H = 220;
  const pad = { l: 46, r: 10, t: 12, b: 26 };
  const all = curves.flatMap((c) => c.values).filter(Number.isFinite);
  if (!all.length || t.length < 2) return null;
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (hi - lo < 1e-6) hi = lo + 1;
  const span = hi - lo;
  lo -= span * 0.06;
  hi += span * 0.06;
  const t0 = t[0]!;
  const t1 = t[t.length - 1]!;
  const X = (x: number) => pad.l + ((x - t0) / (t1 - t0 || 1)) * (W - pad.l - pad.r);
  const Y = (y: number) => pad.t + (1 - (y - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const ticks = niceTicks(lo, hi, 4);
  const tticks = niceTicks(t0, t1, 6);
  return (
    <figure className="dev-chart" style={{ margin: 0 }}>
      <figcaption className="curve-title">
        <b>{title}</b>
        <span className="curve-legend">
          {curves.map((c) => (
            <span key={c.label}>
              <i style={{ background: c.color, opacity: c.dashed ? 0.6 : 1 }} />
              {c.label}
            </span>
          ))}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label={`${title} over time`}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} stroke="var(--rule)" />
            <text x={pad.l - 6} y={Y(v) + 4} textAnchor="end" fontSize="11" fill="var(--ink-2)">
              {Math.round(v)}
            </text>
          </g>
        ))}
        {lo < 0 && hi > 0 && <line x1={pad.l} x2={W - pad.r} y1={Y(0)} y2={Y(0)} stroke="var(--rule-strong)" />}
        {tticks.map((v) => (
          <text key={v} x={X(v)} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--ink-2)">
            {Math.round(v)}
          </text>
        ))}
        <text x={W - pad.r} y={H - 8} textAnchor="end" fontSize="11" fill="var(--ink-2)">
          ms
        </text>
        <text x={4} y={pad.t + 2} fontSize="11" fill="var(--ink-2)">
          {unit}
        </text>
        {marks.map((m, i) => (
          <g key={m.label}>
            <line x1={X(m.t)} x2={X(m.t)} y1={pad.t} y2={H - pad.b} stroke="var(--ink)" strokeDasharray="3 3" opacity={0.5} />
            <text x={X(m.t) + 3} y={pad.t + 10 + (i % 2) * 12} fontSize="10" fill="var(--ink-2)">
              {m.label}
            </text>
          </g>
        ))}
        {cursor != null && <line x1={X(cursor)} x2={X(cursor)} y1={pad.t} y2={H - pad.b} stroke="var(--signal)" strokeWidth={1.5} />}
        {curves.map((c) => (
          <polyline
            key={c.label}
            fill="none"
            stroke={c.color}
            strokeWidth={2}
            strokeDasharray={c.dashed ? "5 4" : undefined}
            points={c.values.map((v, i) => (Number.isFinite(v) ? `${X(t[i]!).toFixed(1)},${Y(v).toFixed(1)}` : "")).filter(Boolean).join(" ")}
          />
        ))}
      </svg>
    </figure>
  );
}

function niceTicks(lo: number, hi: number, count: number) {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? mag * 10;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

/** The curves for one analysis: rotation, speeds and the front knee, timed from foot plant/down. */
export function AnalysisCurves({ a, movement, cursorFrame, compare }: { a: Analysis; movement: Movement; cursorFrame?: number | null; compare?: { a: Analysis; label: string } | null }) {
  const refKey = movement === "pitch" ? "footPlant" : "footDown";
  const ref = a.events[refKey];
  const t0 = ref != null ? a.series.t[ref]! : 0;
  const t = a.series.t.map((x) => x - t0);
  const marks = eventsFor(movement)
    .filter((k) => a.events[k] != null)
    .map((k) => ({ label: EVENT_LABEL[k], t: t[a.events[k]!]! }));
  // A second analysis lined up on the same moment, resampled to these times.
  const other = (pick: (x: Analysis) => number[]) => {
    if (!compare) return null;
    const c = compare.a;
    const r = c.events[refKey];
    const ct = c.series.t.map((x) => x - (r != null ? c.series.t[r]! : 0));
    const vals = pick(c);
    return t.map((x) => {
      const j = ct.findIndex((y) => y >= x);
      if (j <= 0) return NaN;
      const f = (x - ct[j - 1]!) / (ct[j]! - ct[j - 1]! || 1);
      return vals[j - 1]! + f * (vals[j]! - vals[j - 1]!);
    });
  };
  const cursor = cursorFrame != null ? t[cursorFrame] : null;
  const withCompare = (curves: Curve[], picks: ((x: Analysis) => number[])[]) =>
    compare ? [...curves, ...curves.map((c, i) => ({ ...c, label: `${c.label} (${compare.label})`, values: other(picks[i]!)!, dashed: true }))] : curves;
  return (
    <div className="bio-curves">
      <CurveChart
        title="Rotation speed"
        unit="°/s"
        t={t}
        marks={marks}
        cursor={cursor}
        curves={withCompare(
          [
            { label: "Pelvis", color: "#d31729", values: a.series.pelvisVel },
            { label: "Trunk", color: "#17171a", values: a.series.trunkVel },
          ],
          [(x) => x.series.pelvisVel, (x) => x.series.trunkVel],
        )}
      />
      <CurveChart
        title="Hip–shoulder separation"
        unit="°"
        t={t}
        marks={marks}
        cursor={cursor}
        curves={withCompare([{ label: "Separation", color: "#e07b00", values: a.series.separation }], [(x) => x.series.separation])}
      />
      <CurveChart
        title="Front knee bend"
        unit="°"
        t={t}
        marks={marks}
        cursor={cursor}
        curves={withCompare([{ label: "Lead knee flexion", color: "#1f6fd1", values: a.series.leadKnee }], [(x) => x.series.leadKnee])}
      />
    </div>
  );
}

// ─── Metrics ──────────────────────────────────────────────────────────────────

const TIERS: Tier[] = ["high", "medium", "low"];

/** Metrics grouped by how far they can be trusted, with an optional second analysis to compare. */
export function MetricsReport({ movement, metrics, compare, compareLabel }: { movement: Movement; metrics: Record<string, number | null>; compare?: Record<string, number | null> | null; compareLabel?: string }) {
  const defs = BIOMECH_METRICS.filter((d) => d.movement === movement && (metrics[d.key] != null || compare?.[d.key] != null));
  return (
    <div className="bio-metrics">
      {TIERS.map((tier) => {
        const list = defs.filter((d) => d.tier === tier);
        if (!list.length) return null;
        return (
          <section key={tier} className={`bio-tier ${tier}`}>
            <h4>
              <span className={`tier-badge ${tier}`}>{TIER_LABEL[tier]}</span>
              <small>{TIER_HELP[tier]}</small>
            </h4>
            <div className="bio-metric-grid">
              {list.map((d) => (
                <MetricCard key={d.key} def={d} value={metrics[d.key]} compare={compare ? compare[d.key] : undefined} compareLabel={compareLabel} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function MetricCard({ def, value, compare, compareLabel }: { def: BiomechMetricDef; value: number | null | undefined; compare?: number | null; compareLabel?: string }) {
  const diff = value != null && compare != null && def.key !== "sequenceOk" ? value - compare : null;
  return (
    <div className="bio-metric" title={def.help}>
      <span className="bio-metric-label">{def.label}</span>
      <span className="bio-metric-value">
        {formatBiomech(def, value)}
        {def.unit && def.unit !== "°" && value != null && def.key !== "sequenceOk" && <small> {def.unit}</small>}
      </span>
      {compare !== undefined && (
        <span className="bio-metric-compare">
          {compareLabel ?? "Other"}: {formatBiomech(def, compare)}
          {diff != null && Math.abs(diff) >= 10 ** -def.decimals && (
            <b className={diff > 0 ? "up" : "down"}>
              {" "}
              ({diff > 0 ? "+" : ""}
              {diff.toFixed(def.decimals)})
            </b>
          )}
        </span>
      )}
      <span className="bio-metric-help">{def.help}</span>
    </div>
  );
}
