/** Types, the RPE picker and the weekly load chart shared by the program and workout pages. */
import type { ProgramBody, WeekLoad } from "@diamond/shared";
import { rpeLabel } from "@diamond/shared";
import { formatDay } from "./types";

export interface ProgramListItem {
  id: string;
  name: string;
  description: string | null;
  archived: boolean;
  updatedAt: string;
  players: number;
  blocks: number;
  weeks: number;
  days: number;
  exercises: number;
}
export interface ProgramDetail {
  program: ProgramBody & { id: string; archived: boolean; updatedAt: string };
  assigned: { playerId: string; startDate: string; firstName: string; lastName: string }[];
  logged: number;
}
export interface LogRow {
  exerciseId: string;
  blockId: string;
  week: number;
  date: string;
  weight: number | null;
  sets: number | null;
  reps: number | null;
  rpe: number | null;
  done: boolean;
  volume: number | null;
  note?: string;
}
export interface SessionRow {
  dayId: string;
  blockId: string;
  week: number;
  date: string;
  minutes: number | null;
  rpe: number | null;
  notes?: string;
  load: number | null;
}
export interface PlayerProgram {
  canLog: boolean;
  assignment: { programId: string; startDate: string } | null;
  program?: ProgramBody & { id: string };
  position?: { blockIndex: number; week: number; status: "before" | "on" | "after" };
  logs?: LogRow[];
  sessions?: SessionRow[];
  maxes: Record<string, number>;
}
export interface ProgramProgress {
  weeks: WeekLoad[];
  exercises: {
    name: string;
    lift: string | null;
    first: number;
    last: number;
    change: number;
    points: { date: string; weight: number; reps: number | null; rpe: number | null; e1rm: number | null; volume: number | null; prescription: string }[];
  }[];
  totals: { sessions: number; volume: number; sessionLoad: number; avgExerciseRpe: number | null; lastWorkout: string | null };
}
export interface LoadRow {
  playerId: string;
  program: { id: string; name: string };
  position: { blockIndex: number; week: number; status: string; block: string | null };
  planned: number;
  sessions: number;
  minutes: number;
  sessionLoad: number;
  avgRpe: number | null;
  avgExerciseRpe: number | null;
  volume: number;
  acwr: number | null;
  flag: "spike" | "low" | null;
  lastWorkout: string | null;
  trend: { week: string; sessionLoad: number; volume: number }[];
}

export const lb = (n: number) => Math.round(n).toLocaleString();

/**
 * Rate of perceived exertion, 1–10, as a row of green steps: the further along, the deeper the
 * green. Tapping the chosen value again clears it.
 */
export function RpePicker({ value, onChange, disabled, label = "RPE", id }: { value: number | null; onChange: (v: number | null) => void; disabled?: boolean; label?: string; id: string }) {
  return (
    <div className="rpe" role="radiogroup" aria-labelledby={`${id}-label`}>
      <span className="rpe-label" id={`${id}-label`}>
        {label}
        {value != null && (
          <>
            {" "}
            <b>{value}</b> <span className="rpe-word">{rpeLabel(value)}</span>
          </>
        )}
      </span>
      <span className="rpe-steps">
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n}: ${rpeLabel(n)}`}
            title={rpeLabel(n)}
            disabled={disabled}
            className={value != null && n <= value ? "on" : undefined}
            style={{ ["--step" as string]: n }}
            onClick={() => onChange(value === n ? null : n)}
          >
            {n}
          </button>
        ))}
      </span>
    </div>
  );
}

/** Bars per week, one measure; the latest week is filled, the rest outlined. */
export function WeekBars({ weeks, value, unit, label, flag }: { weeks: { week: string; [k: string]: unknown }[]; value: (w: { week: string; [k: string]: unknown }) => number; unit: string; label: string; flag?: (w: { week: string; [k: string]: unknown }) => boolean }) {
  if (!weeks.length) return null;
  const shown = weeks.slice(-12);
  const max = Math.max(1, ...shown.map(value));
  const W = 560;
  const H = 170;
  const pad = { l: 8, r: 8, t: 18, b: 26 };
  // A few weeks shouldn't make a few giant bars.
  const bw = Math.min((W - pad.l - pad.r) / shown.length, 64);
  return (
    <figure className="dev-chart" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label={label}>
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="var(--rule-strong)" />
        {shown.map((w, i) => {
          const v = value(w);
          const h = ((H - pad.t - pad.b) * v) / max;
          const x = pad.l + i * bw + bw * 0.15;
          const last = i === shown.length - 1;
          const hot = flag?.(w);
          return (
            <g key={w.week}>
              <title>{`Week of ${formatDay(w.week)}: ${lb(v)} ${unit}`}</title>
              <rect
                x={x}
                y={H - pad.b - h}
                width={bw * 0.7}
                height={Math.max(h, v ? 1 : 0)}
                rx={2}
                fill={last ? (hot ? "var(--signal)" : "var(--ink)") : hot ? "#f6c5ca" : "var(--sand)"}
                stroke={hot ? "var(--signal)" : "var(--rule-strong)"}
              />
              {v > 0 && (
                <text x={x + bw * 0.35} y={H - pad.b - h - 4} textAnchor="middle" fontSize="11" fill="var(--ink-2)">
                  {v >= 10000 ? `${Math.round(v / 1000)}k` : lb(v)}
                </text>
              )}
              {(shown.length <= 8 || i % 2 === shown.length % 2 || last) && (
                <text x={x + bw * 0.35} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--ink-2)">
                  {formatDay(w.week, { month: "short", day: "numeric" })}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className="muted" style={{ fontSize: 13 }}>
        {label} ({unit}), by week
      </figcaption>
    </figure>
  );
}

/** "Mon" date of this week, ISO. */
export function mondayOf(d = new Date()) {
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
}
