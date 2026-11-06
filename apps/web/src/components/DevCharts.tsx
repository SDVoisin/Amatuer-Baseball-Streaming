/**
 * Small SVG charts for development data: a trend over time and a pitch movement plot.
 * Drawn to scale with labelled axes; sized by viewBox so they shrink on phones.
 */
import { formatDay } from "../dev/types";

export const PITCH_COLORS: Record<string, string> = {
  FB: "#d31729",
  SI: "#e07b00",
  CT: "#8a5a00",
  SL: "#1f6fd1",
  SW: "#5b3fd1",
  CB: "#0f8a7a",
  CH: "#2e9d4f",
  SP: "#6b4f8a",
  KN: "#7a7f87",
  OT: "#7a7f87",
};

/** Round tick values covering lo..hi. */
function ticks(lo: number, hi: number, count = 4): number[] {
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const start = Math.floor(lo / step) * step;
  const out: number[] = [];
  // Run until the top tick covers the highest value, so no point falls off the chart.
  for (let v = start; out.length < 20; v += step) {
    out.push(Number(v.toFixed(6)));
    if (v >= hi - 1e-9) break;
  }
  return out;
}

export interface Series {
  label: string;
  color: string;
  points: { date: string; value: number; note?: string }[];
}

export function TrendChart({ series, unit, decimals = 1, height = 200, label }: { series: Series[]; unit: string; decimals?: number; height?: number; label: string }) {
  const all = series.flatMap((s) => s.points);
  if (!all.length) return null;
  const W = 560;
  const H = height;
  const pad = { l: 46, r: 14, t: 12, b: 28 };
  const times = all.map((p) => Date.parse(p.date));
  let t0 = Math.min(...times);
  let t1 = Math.max(...times);
  if (t0 === t1) {
    t0 -= 15 * 86400_000;
    t1 += 15 * 86400_000;
  }
  const vals = all.map((p) => p.value);
  const yt = ticks(Math.min(...vals), Math.max(...vals));
  const lo = yt[0]!;
  const hi = yt.at(-1)!;
  const x = (d: string) => pad.l + ((Date.parse(d) - t0) / (t1 - t0)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo || 1)) * (H - pad.t - pad.b);
  const fmt = (v: number) => v.toFixed(decimals);
  const first = series.map((s) => s.points[0]).find(Boolean);
  const lastPts = series.map((s) => s.points.at(-1)).filter(Boolean);
  return (
    <figure className="dev-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {yt.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="grid" />
            <text x={pad.l - 6} y={y(v) + 4} textAnchor="end" className="tick">
              {Number.isInteger(v) ? v : v.toFixed(decimals)}
            </text>
          </g>
        ))}
        <text x={pad.l} y={H - 8} className="tick">
          {formatDay(new Date(t0).toISOString(), { month: "short", year: "numeric" })}
        </text>
        <text x={W - pad.r} y={H - 8} textAnchor="end" className="tick">
          {formatDay(new Date(t1).toISOString(), { month: "short", year: "numeric" })}
        </text>
        {series.map((s) => (
          <g key={s.label}>
            {s.points.length > 1 && (
              <polyline fill="none" stroke={s.color} strokeWidth="2.25" points={s.points.map((p) => `${x(p.date)},${y(p.value)}`).join(" ")} />
            )}
            {s.points.map((p, i) => (
              <circle key={i} cx={x(p.date)} cy={y(p.value)} r={i === s.points.length - 1 ? 4.5 : 3.25} fill={s.color} stroke="#fff" strokeWidth="1.5">
                <title>{`${s.label}: ${fmt(p.value)} ${unit}, ${formatDay(p.date)}${p.note ? ` (${p.note})` : ""}`}</title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
      {(series.length > 1 || first) && (
        <figcaption className="legend">
          {series.map((s) => (
            <span key={s.label}>
              <i style={{ background: s.color }} aria-hidden="true" />
              {s.label}
              {lastPts.length && s.points.at(-1) ? ` ${fmt(s.points.at(-1)!.value)}` : ""}
            </span>
          ))}
          <span className="muted">{unit}</span>
        </figcaption>
      )}
    </figure>
  );
}

/**
 * Pitch movement, catcher's view: horizontal break (in) across, induced vertical break (in) up.
 * Each point is a pitch type's average from one session; the latest session's points are solid.
 */
export function MovementPlot({ points, label }: { points: { type: string; hb: number; ivb: number; date: string; latest: boolean }[]; label: string }) {
  const W = 340;
  const H = 340;
  const R = Math.max(25, Math.ceil(Math.max(...points.flatMap((p) => [Math.abs(p.hb), Math.abs(p.ivb)]), 0) / 5) * 5 + 5);
  const c = W / 2;
  const s = (W / 2 - 24) / R;
  const x = (hb: number) => c + hb * s;
  const y = (ivb: number) => H / 2 - ivb * s;
  const rings = ticks(0, R, 3).filter((v) => v > 0 && v <= R);
  return (
    <figure className="dev-chart movement">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {rings.map((r) => (
          <g key={r}>
            <line x1={x(-r)} x2={x(-r)} y1={12} y2={H - 12} className="grid" />
            <line x1={x(r)} x2={x(r)} y1={12} y2={H - 12} className="grid" />
            <line y1={y(-r)} y2={y(-r)} x1={12} x2={W - 12} className="grid" />
            <line y1={y(r)} y2={y(r)} x1={12} x2={W - 12} className="grid" />
            <text x={x(r) + 3} y={H / 2 - 4} className="tick">
              {r}
            </text>
            <text x={c + 4} y={y(r) - 3} className="tick">
              {r}
            </text>
          </g>
        ))}
        <line x1={12} x2={W - 12} y1={H / 2} y2={H / 2} className="axis" />
        <line x1={c} x2={c} y1={12} y2={H - 12} className="axis" />
        <text x={W - 14} y={H / 2 + 14} textAnchor="end" className="tick">
          HB (in)
        </text>
        <text x={c + 4} y={22} className="tick">
          IVB (in)
        </text>
        {points
          .slice()
          .sort((a, b) => Number(a.latest) - Number(b.latest))
          .map((p, i) => (
            <circle key={i} cx={x(p.hb)} cy={y(p.ivb)} r={p.latest ? 7 : 5} fill={p.latest ? (PITCH_COLORS[p.type] ?? "#7a7f87") : "none"} stroke={PITCH_COLORS[p.type] ?? "#7a7f87"} strokeWidth="2">
              <title>{`${p.type} ${formatDay(p.date)}: HB ${p.hb.toFixed(1)}, IVB ${p.ivb.toFixed(1)}`}</title>
            </circle>
          ))}
      </svg>
      <figcaption className="legend">
        {[...new Set(points.map((p) => p.type))].map((t) => (
          <span key={t}>
            <i style={{ background: PITCH_COLORS[t] ?? "#7a7f87" }} aria-hidden="true" />
            {t}
          </span>
        ))}
        <span className="muted">Solid: latest session. Catcher's view.</span>
      </figcaption>
    </figure>
  );
}
