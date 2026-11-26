/**
 * Player development: the testing battery, strength (lift maxes) and TrackMan session data.
 * One catalog drives entry screens, charts, leaderboards and spreadsheet import, so a metric
 * is named, rounded and compared the same way everywhere.
 */
import { z } from "zod";

export type MetricCategory = "body" | "power" | "speed" | "grip" | "throwing" | "hitting" | "strength";

export interface MetricDef {
  key: string;
  label: string;
  /** Column header in tight tables. */
  short: string;
  unit: string;
  category: MetricCategory;
  /** Times: a smaller number is the better result. */
  lowerIsBetter?: boolean;
  decimals: number;
  /** Spreadsheet headers that mean this metric (lowercase, punctuation stripped). */
  aliases: string[];
  /** Typical range, to catch typos at entry and import. */
  min: number;
  max: number;
}

export const METRIC_CATEGORIES: { key: MetricCategory; label: string }[] = [
  { key: "body", label: "Body" },
  { key: "power", label: "Power" },
  { key: "speed", label: "Speed and agility" },
  { key: "grip", label: "Grip" },
  { key: "throwing", label: "Throwing" },
  { key: "hitting", label: "Hitting" },
  { key: "strength", label: "Strength" },
];

const m = (d: Omit<MetricDef, "decimals" | "aliases"> & Partial<Pick<MetricDef, "decimals" | "aliases">>): MetricDef => ({
  decimals: 1,
  aliases: [],
  ...d,
});

export const TEST_METRICS: MetricDef[] = [
  m({ key: "height_in", label: "Height", short: "HT", unit: "in", category: "body", aliases: ["height", "ht", "height in"], min: 50, max: 84 }),
  m({ key: "weight_lb", label: "Weight", short: "WT", unit: "lb", category: "body", aliases: ["weight", "wt", "weight lbs", "weight lb"], min: 60, max: 300 }),
  m({ key: "wingspan_in", label: "Wingspan", short: "Wing", unit: "in", category: "body", aliases: ["wingspan", "wing span"], min: 50, max: 90, decimals: 2 }),
  m({ key: "handspan_in", label: "Hand span", short: "Hand", unit: "in", category: "body", aliases: ["handspan", "hand span"], min: 5, max: 13, decimals: 2 }),
  m({ key: "standing_reach_in", label: "Standing reach", short: "Reach", unit: "in", category: "body", aliases: ["reach", "standing reach"], min: 60, max: 115, decimals: 2 }),
  m({ key: "vertical_in", label: "Vertical jump", short: "Vert", unit: "in", category: "power", aliases: ["vertical", "vertical jump", "vert", "measured vert", "meas vert"], min: 8, max: 45 }),
  m({ key: "vertical_touch_in", label: "Vertical touch", short: "Touch", unit: "in", category: "power", aliases: ["vertical touch", "vert touch", "jump reach"], min: 70, max: 150 }),
  m({ key: "broad_jump_in", label: "Broad jump", short: "Broad", unit: "in", category: "power", aliases: ["broad", "broad jump"], min: 50, max: 140, decimals: 2 }),
  m({ key: "mb_toss_ft", label: "Med ball toss", short: "MB toss", unit: "ft", category: "power", aliases: ["mb toss", "med ball", "medicine ball toss", "med ball toss"], min: 5, max: 70 }),
  m({ key: "sprint_10_s", label: "10-yard sprint", short: "10 yd", unit: "s", category: "speed", lowerIsBetter: true, decimals: 2, aliases: ["10 yd", "10yd", "10 yard", "10 yd sprint", "10"], min: 1.2, max: 3 }),
  m({ key: "sprint_30_s", label: "30-yard sprint", short: "30 yd", unit: "s", category: "speed", lowerIsBetter: true, decimals: 2, aliases: ["30 yd", "30yd", "30 yard", "30 yd sprint", "30"], min: 3, max: 6 }),
  m({ key: "sprint_60_s", label: "60-yard dash", short: "60 yd", unit: "s", category: "speed", lowerIsBetter: true, decimals: 2, aliases: ["60 yd", "60yd", "60 yard", "60 yard dash", "60"], min: 5.8, max: 11 }),
  m({ key: "bolt_20_30_s", label: "Bolt test (20–30 yd)", short: "Bolt", unit: "s", category: "speed", lowerIsBetter: true, decimals: 2, aliases: ["bolt", "bolt time", "20 30 time", "20 30", "flying 10"], min: 0.7, max: 1.8 }),
  m({ key: "pro_agility_s", label: "Pro agility", short: "Pro ag", unit: "s", category: "speed", lowerIsBetter: true, decimals: 2, aliases: ["pro agility", "pro ag", "5 10 5"], min: 3.5, max: 6.5 }),
  m({ key: "grip_lb", label: "Grip (both hands)", short: "Grip", unit: "lb", category: "grip", decimals: 0, aliases: ["grip", "grip strength", "grip combined"], min: 50, max: 450 }),
  m({ key: "throw_velo_mph", label: "Position throw velo", short: "Throw", unit: "mph", category: "throwing", aliases: ["throw velo", "throwing velo", "if velo", "of velo", "inf velo"], min: 40, max: 105 }),
  m({ key: "pop_time_s", label: "Pop time", short: "Pop", unit: "s", category: "throwing", lowerIsBetter: true, decimals: 2, aliases: ["pop time", "pop"], min: 1.5, max: 3 }),
  m({ key: "pitch_velo_mph", label: "Pitching velo", short: "Pitch", unit: "mph", category: "throwing", aliases: ["pitch velo", "pitching velo", "fb velo", "mound velo"], min: 40, max: 105 }),
  m({ key: "tee_velo_mph", label: "Tee exit velo", short: "Tee EV", unit: "mph", category: "hitting", aliases: ["tee velo", "tee ev", "tee exit velo"], min: 40, max: 120 }),
  m({ key: "exit_velo_mph", label: "Exit velo", short: "EV", unit: "mph", category: "hitting", aliases: ["exit velo", "ev", "exit velocity", "max exit velo"], min: 40, max: 120 }),
  m({ key: "batted_distance_ft", label: "Batted ball distance", short: "Dist", unit: "ft", category: "hitting", decimals: 0, aliases: ["distance", "dist", "batted distance"], min: 50, max: 500 }),
];

/** Lifts tracked as maxes. Stored as the estimated 1-rep max; the set that produced it is kept too. */
/**
 * Lifts tracked as estimated 1-rep maxes. `core` lifts are the organization's main ones: every
 * player profile lists them, logged or not, so it's clear what still needs a max.
 */
export const LIFTS: { key: string; label: string; core?: boolean }[] = [
  { key: "back_squat", label: "Back squat", core: true },
  { key: "back_box_squat", label: "Back box squat", core: true },
  { key: "front_squat", label: "Front squat", core: true },
  { key: "front_box_squat", label: "Front box squat", core: true },
  { key: "barbell_reverse_lunge", label: "Barbell reverse lunge", core: true },
  { key: "trap_bar_deadlift", label: "Trap bar deadlift" },
  { key: "deadlift", label: "Deadlift" },
  { key: "bench_press", label: "Bench press" },
  { key: "db_bench", label: "DB bench (per hand)" },
  { key: "split_squat", label: "Split squat" },
  { key: "hip_thrust", label: "Hip thrust" },
  { key: "pull_up", label: "Weighted pull-up (added)" },
  { key: "landmine_press", label: "Landmine press" },
];
export const CORE_LIFTS = LIFTS.filter((l) => l.core);

export const liftMetricKey = (lift: string) => `lift_${lift}`;
export const LIFT_METRICS: MetricDef[] = LIFTS.map((l) =>
  m({ key: liftMetricKey(l.key), label: l.label, short: l.label, unit: "lb", category: "strength", decimals: 0, aliases: [l.label.toLowerCase(), l.label.toLowerCase().replace(/^barbell /, "")], min: 0, max: 900 }),
);

export const ALL_METRICS: MetricDef[] = [...TEST_METRICS, ...LIFT_METRICS];
export const METRIC_BY_KEY: Record<string, MetricDef> = Object.fromEntries(ALL_METRICS.map((d) => [d.key, d]));

/** Estimated 1-rep max (Epley), the usual coaching estimate; a single is the max itself. */
export function estimateOneRepMax(weight: number, reps: number): number {
  if (reps <= 1) return weight;
  return Math.round(weight * (1 + reps / 30));
}

/** Is `a` a better result than `b` for this metric? */
export function isBetter(def: Pick<MetricDef, "lowerIsBetter">, a: number, b: number): boolean {
  return def.lowerIsBetter ? a < b : a > b;
}

/** A change, signed so that positive always means improvement. */
export function improvement(def: Pick<MetricDef, "lowerIsBetter">, from: number, to: number): number {
  return def.lowerIsBetter ? from - to : to - from;
}

export function formatMetric(def: Pick<MetricDef, "decimals">, v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return v.toFixed(def.decimals);
}

const normHeader = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Match a spreadsheet column header to a metric key (or null). */
export function metricForHeader(header: string): string | null {
  const h = normHeader(header);
  if (!h) return null;
  for (const d of ALL_METRICS) {
    if (normHeader(d.key) === h || normHeader(d.label) === h || normHeader(d.short) === h || d.aliases.includes(h)) return d.key;
  }
  return null;
}

/** Parse a measurement typed the way coaches type it: 5'11", 6ft2, 6-2 (height), 16'10" (toss). */
export function parseMeasurement(key: string, raw: string): number | null {
  const s = raw.trim();
  if (!s || /^(na|n\/a|-+|—+|dnp|dnt)$/i.test(s)) return null;
  const def = METRIC_BY_KEY[key];
  const feetUnit = def?.unit === "ft";
  const inchUnit = def?.unit === "in";
  const fi = s.match(/^(\d+)\s*(?:'|ft|foot|feet|,|-)\s*(\d+(?:\.\d+)?)?\s*(?:"|in|inches)?$/i);
  if (fi && (inchUnit || feetUnit) && /['ft,-]|foot|feet/i.test(s)) {
    const ft = Number(fi[1]);
    const inch = Number(fi[2] ?? 0);
    return feetUnit ? Math.round((ft + inch / 12) * 100) / 100 : ft * 12 + inch;
  }
  const n = Number(s.replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) && /\d/.test(s) ? n : null;
}

/** Is a value plausible for this metric? (Catches typos like 1610 for a med-ball toss.) */
export function inRange(key: string, v: number): boolean {
  const d = METRIC_BY_KEY[key];
  return !d || (v >= d.min && v <= d.max);
}

// ─── Test events ─────────────────────────────────────────────────────────────

export const TEST_EVENT_KINDS = ["testing", "combine", "bolt", "other"] as const;
export const testEventSchema = z.object({
  name: z.string().trim().min(1, "Give the event a name").max(120),
  date: z.string().date(),
  kind: z.enum(TEST_EVENT_KINDS).default("testing"),
  metrics: z.array(z.string()).max(40).default([]),
  notes: z.string().max(2000).nullish(),
});

// ─── TrackMan ───────────────────────────────────────────────────────────────

export const TM_PITCH_TYPES: { key: string; label: string }[] = [
  { key: "FB", label: "Four-seam" },
  { key: "SI", label: "Sinker / two-seam" },
  { key: "CT", label: "Cutter" },
  { key: "SL", label: "Slider" },
  { key: "SW", label: "Sweeper" },
  { key: "CB", label: "Curveball" },
  { key: "CH", label: "Changeup" },
  { key: "SP", label: "Splitter" },
  { key: "KN", label: "Knuckleball" },
  { key: "OT", label: "Other" },
];

export interface TmField {
  key: string;
  label: string;
  short: string;
  unit: string;
  decimals: number;
  min: number;
  max: number;
}
const f = (key: string, label: string, short: string, unit: string, decimals: number, min: number, max: number): TmField => ({ key, label, short, unit, decimals, min, max });

/** Per pitch type, as on a TrackMan bullpen report. */
export const TM_PITCH_FIELDS: TmField[] = [
  f("count", "Pitches", "#", "", 0, 0, 300),
  f("veloAvg", "Velo (avg)", "Velo", "mph", 1, 30, 105),
  f("veloMax", "Velo (top)", "Top", "mph", 1, 30, 105),
  f("spinAvg", "Spin rate", "Spin", "rpm", 0, 500, 3800),
  f("ivb", "Induced vertical break", "IVB", "in", 1, -30, 30),
  f("hb", "Horizontal break", "HB", "in", 1, -30, 30),
  f("spinAxis", "Spin axis (tilt)", "Tilt", "", 0, 0, 0),
  f("spinAxis3d", "3D spin axis", "3D axis", "°", 0, 0, 360),
  f("gyro", "Gyro degree", "Gyro", "°", 0, -90, 90),
  f("spinEff", "Spin efficiency", "Eff", "%", 0, 0, 100),
  f("relHeight", "Release height", "Rel ht", "ft", 2, 2, 8),
  f("relSide", "Release side", "Rel side", "ft", 2, -5, 5),
  f("extension", "Extension", "Ext", "ft", 2, 3, 8.5),
  f("vaa", "Vertical approach angle", "VAA", "°", 1, -15, 0),
  f("strikePct", "Strike %", "Str%", "%", 0, 0, 100),
];

/** A hitting session's summary, as on a TrackMan hitting report. */
export const TM_HIT_FIELDS: TmField[] = [
  f("swings", "Balls tracked", "BBE", "", 0, 0, 500),
  f("evMax", "Exit velo (top)", "Max EV", "mph", 1, 30, 125),
  f("evAvg", "Exit velo (avg)", "Avg EV", "mph", 1, 30, 120),
  f("evBestAvg", "Best-avg exit velo", "Best avg", "mph", 1, 30, 120),
  f("laAvg", "Launch angle (avg)", "LA", "°", 1, -60, 70),
  f("distMax", "Distance (top)", "Max dist", "ft", 0, 0, 500),
  f("distAvg", "Distance (avg)", "Avg dist", "ft", 0, 0, 450),
  f("hardHitPct", "Hard-hit %", "Hard%", "%", 0, 0, 100),
  f("sweetSpotPct", "Sweet-spot % (8–32°)", "SwSp%", "%", 0, 0, 100),
  f("gbPct", "Ground ball %", "GB%", "%", 0, 0, 100),
  f("ldPct", "Line drive %", "LD%", "%", 0, 0, 100),
  f("fbPct", "Fly ball %", "FB%", "%", 0, 0, 100),
];

const optNum = z.number().finite().nullish();
export const tmPitchRowSchema = z.object({
  type: z.string().min(1).max(4),
  count: optNum,
  veloAvg: optNum,
  veloMax: optNum,
  spinAvg: optNum,
  ivb: optNum,
  hb: optNum,
  /** Clock tilt as TrackMan shows it ("1:15") or degrees. */
  spinAxis: z.string().max(10).nullish(),
  /** TrackMan's 3D spin axis, degrees. */
  spinAxis3d: optNum,
  /** Gyro degree: how far the spin axis points toward the plate. Spin efficiency is about cos(gyro). */
  gyro: optNum,
  spinEff: optNum,
  relHeight: optNum,
  relSide: optNum,
  extension: optNum,
  vaa: optNum,
  strikePct: optNum,
});
export type TmPitchRow = z.infer<typeof tmPitchRowSchema>;

export const tmHitSummarySchema = z.object({
  swings: optNum,
  evMax: optNum,
  evAvg: optNum,
  evBestAvg: optNum,
  laAvg: optNum,
  distMax: optNum,
  distAvg: optNum,
  hardHitPct: optNum,
  sweetSpotPct: optNum,
  gbPct: optNum,
  ldPct: optNum,
  fbPct: optNum,
});
export type TmHitSummary = z.infer<typeof tmHitSummarySchema>;

export const TM_SESSION_KINDS = ["bullpen", "hitting"] as const;
export type TmSessionKind = (typeof TM_SESSION_KINDS)[number];

export const tmSessionSchema = z.object({
  playerId: z.string().uuid(),
  kind: z.enum(TM_SESSION_KINDS),
  date: z.string().date(),
  title: z.string().trim().max(120).nullish(),
  pitchTypes: z.array(tmPitchRowSchema).max(12).default([]),
  hitting: tmHitSummarySchema.nullish(),
  notes: z.string().max(4000).nullish(),
});

/** Turn "1:15" style tilt into degrees (12:00 = 180°, 6:00 = 0°, as TrackMan draws it). */
export function tiltToDegrees(tilt: string): number | null {
  const t = tilt.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (t) {
    const h = Number(t[1]) % 12;
    const min = Number(t[2]);
    if (min >= 60) return null;
    return ((h * 30 + min / 2 + 180) % 360);
  }
  const n = Number(tilt);
  return Number.isFinite(n) && n >= 0 && n <= 360 ? n : null;
}

// ─── Development videos ──────────────────────────────────────────────────────

export const UPLOAD_CATEGORIES = [
  { key: "highlight", label: "Highlights" },
  { key: "development", label: "Development" },
] as const;

export const DEV_VIDEO_KINDS = [
  { key: "pitching", label: "Pitching" },
  { key: "hitting", label: "Hitting" },
  { key: "fielding", label: "Fielding" },
  { key: "catching", label: "Catching" },
  { key: "strength", label: "Strength" },
  { key: "other", label: "Other" },
] as const;
