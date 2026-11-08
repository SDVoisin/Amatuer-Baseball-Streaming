/**
 * Plate-discipline charts: every located pitch coloured by the hitter's decision, and a zone
 * heat map. Both use the tagging console's strike-zone coordinates, from the catcher's view.
 */
import { type SwingDecision, SWING_DECISIONS, ZONE_GRID, swingDecision, zoneCell } from "@diamond/shared";

export const DECISION_COLOR: Record<SwingDecision, string> = {
  zone_swing: "#0f8a7a",
  take: "#1f6fd1",
  chase: "#e07b00",
  zone_take: "#d31729",
};

const W = 260;
const H = 300;
// The same window as the tagging strike zone: x -1.7..1.7, y -0.55..1.55.
const px = (x: number) => ((Math.max(-1.7, Math.min(1.7, x)) + 1.7) / 3.4) * W;
const py = (y: number) => ((1.55 - Math.max(-0.55, Math.min(1.55, y))) / 2.1) * H;

function ZoneFrame() {
  const [x0, x1, y0, y1] = [px(-1), px(1), py(1), py(0)];
  return (
    <>
      <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} fill="none" stroke="var(--ink)" strokeWidth="2" />
      {[1, 2].map((i) => (
        <g key={i} stroke="var(--rule-strong)" strokeWidth="1">
          <line x1={x0 + ((x1 - x0) * i) / 3} x2={x0 + ((x1 - x0) * i) / 3} y1={y0} y2={y1} />
          <line y1={y0 + ((y1 - y0) * i) / 3} y2={y0 + ((y1 - y0) * i) / 3} x1={x0} x2={x1} />
        </g>
      ))}
      <path d={`M${x0 + 6} ${H - 16} h${x1 - x0 - 12} l-6 7 h${-(x1 - x0 - 24)} z`} fill="var(--rule-strong)" />
    </>
  );
}

/** Every located pitch, coloured by swing decision. */
export function DecisionPlot({ pitches, label }: { pitches: { x: number | null; y: number | null; result: string }[]; label: string }) {
  const dots = pitches.flatMap((p) => {
    const d = swingDecision(p.x, p.y, p.result);
    return d ? [{ x: p.x!, y: p.y!, d }] : [];
  });
  const counts = Object.fromEntries(SWING_DECISIONS.map((s) => [s.key, dots.filter((d) => d.d === s.key).length]));
  return (
    <figure className="dev-chart zone-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        <rect width={W} height={H} rx="4" fill="var(--sand)" />
        <ZoneFrame />
        {dots.map((d, i) => (
          <circle key={i} cx={px(d.x)} cy={py(d.y)} r="5.5" fill={DECISION_COLOR[d.d]} fillOpacity="0.8" stroke="#fff" strokeWidth="0.75" />
        ))}
      </svg>
      <figcaption className="legend">
        {SWING_DECISIONS.map((s) => (
          <span key={s.key}>
            <i style={{ background: DECISION_COLOR[s.key] }} aria-hidden="true" />
            {s.label} {counts[s.key]}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

type Pitch = { x: number | null; y: number | null; result: string };
export interface HeatMetric {
  key: string;
  label: string;
  /** The cell's value as a fraction, given its pitches and the number of located pitches overall. */
  value: (cell: Pitch[], located: number) => number | null;
  /** What the value is out of, for the cell's small count (pitches, swings…). */
  base: string;
  n: (cell: Pitch[]) => number;
}

/**
 * A 5×5 grid: the zone's thirds in the middle and the area just off the plate around them.
 * Each cell shows its value and how many pitches it's based on; shading follows the value.
 */
export function ZoneHeatMap({ pitches, metric, label }: { pitches: { x: number | null; y: number | null; result: string }[]; metric: HeatMetric; label: string }) {
  const cells: (typeof pitches)[][] = Array.from({ length: 5 }, () => Array.from({ length: 5 }, () => []));
  let located = 0;
  for (const p of pitches) {
    const c = zoneCell(p.x, p.y);
    if (!c) continue;
    located++;
    cells[c.row]![c.col]!.push(p);
  }
  const values = cells.map((row) => row.map((c) => (metric.n(c) ? metric.value(c, located) : null)));
  const max = Math.max(0.0001, ...values.flat().filter((v): v is number => v !== null));
  const xs = ZONE_GRID.x.map(px);
  const ys = ZONE_GRID.y.map(py);
  return (
    <figure className="dev-chart zone-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        <rect width={W} height={H} rx="4" fill="var(--sand)" />
        {cells.map((row, r) =>
          row.map((c, col) => {
            const v = values[r]![col] ?? null;
            const [x, y, w, h] = [xs[col]!, ys[r]!, xs[col + 1]! - xs[col]!, ys[r + 1]! - ys[r]!];
            const share = v === null ? 0 : v / max;
            return (
              <g key={`${r}${col}`}>
                <rect x={x + 1} y={y + 1} width={w - 2} height={h - 2} rx="3" fill="#b3121f" fillOpacity={v === null ? 0 : 0.08 + share * 0.82}>
                  <title>{v === null ? "No pitches" : `${metric.label} ${(v * 100).toFixed(0)}% (${metric.n(c)} ${metric.base})`}</title>
                </rect>
                {v !== null && (
                  <>
                    <text x={x + w / 2} y={y + h / 2 + 1} textAnchor="middle" className="cell-v" fill={share > 0.5 ? "#fff" : "var(--ink)"}>
                      {(v * 100).toFixed(0)}
                    </text>
                    <text x={x + w / 2} y={y + h / 2 + 14} textAnchor="middle" className="cell-n" fill={share > 0.5 ? "rgba(255,255,255,.75)" : "var(--ink-2)"}>
                      {metric.n(c)}
                    </text>
                  </>
                )}
              </g>
            );
          }),
        )}
        <rect x={px(-1)} y={py(1)} width={px(1) - px(-1)} height={py(0) - py(1)} fill="none" stroke="var(--signal)" strokeWidth="2" />
      </svg>
      <figcaption className="legend">
        <span className="muted">
          {metric.label} in each area (%), with the number of {metric.base} under it. The red box is the strike zone.
        </span>
      </figcaption>
    </figure>
  );
}
