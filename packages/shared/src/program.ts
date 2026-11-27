/**
 * Training programs: blocks of weeks, each with training days of ordered exercises and a
 * prescription per week ("4x3 @80%", "3x8/side", "3x5 @ 2-3 RIR"). Players log the weight used
 * and an RPE for each exercise, and an RPE and length for the whole session, which gives:
 *
 *   volume load  = sets × reps × weight (reps doubled for "/side" work)
 *   session load = session RPE × minutes (Foster's session-RPE method)
 *
 * Weekly totals of both, with this week's session load against the last four weeks' average
 * (acute:chronic ratio), show how hard the work has been and flag sudden jumps.
 */
import { z } from "zod";
import { LIFTS } from "./development.js";

// ─── Program shape ────────────────────────────────────────────────────────────

export const PROGRAM_DAY_KINDS = ["lift", "speed"] as const;

const itemId = z.string().min(1).max(64);
const text = (max: number) => z.string().trim().max(max);

export const programExerciseSchema = z.object({
  id: itemId,
  /** The order label from the sheet: "A.", "B1.", "P2.". */
  label: text(12).default(""),
  name: text(120).min(1),
  /** One prescription per week of the block. */
  sets: z.array(text(60)).max(12).default([]),
  notes: text(1000).optional(),
  link: text(500).optional(),
  /** weight: log the weight used; done: just tick it off (sprints, mobility). */
  track: z.enum(["weight", "done"]).default("weight"),
});
export const programDaySchema = z.object({
  id: itemId,
  title: text(120).default(""),
  kind: z.enum(PROGRAM_DAY_KINDS).default("lift"),
  exercises: z.array(programExerciseSchema).max(40).default([]),
});
export const programBlockSchema = z.object({
  id: itemId,
  name: text(60).min(1),
  weeks: z.number().int().min(1).max(12).default(4),
  days: z.array(programDaySchema).max(14).default([]),
});
export const warmupSectionSchema = z.object({
  title: text(120).default(""),
  items: z
    .array(z.object({ name: text(120).min(1), sets: text(60).default(""), notes: text(1000).optional(), link: text(500).optional() }))
    .max(40)
    .default([]),
});
export const programBodySchema = z.object({
  name: text(120).min(1),
  description: text(2000).optional(),
  /** Standing guidance for players: weight selection, rest, what to do when it hurts. */
  notes: text(8000).optional(),
  warmup: z.array(warmupSectionSchema).max(12).default([]),
  blocks: z.array(programBlockSchema).max(30).default([]),
});
export type ProgramExercise = z.infer<typeof programExerciseSchema>;
export type ProgramDay = z.infer<typeof programDaySchema>;
export type ProgramBlock = z.infer<typeof programBlockSchema>;
export type WarmupSection = z.infer<typeof warmupSectionSchema>;
export type ProgramBody = z.infer<typeof programBodySchema>;

export const rpeSchema = z.number().min(1).max(10).multipleOf(0.5);

/** One exercise in one week, as the player did it. */
export const programLogSchema = z.object({
  exerciseId: itemId,
  blockId: itemId,
  week: z.number().int().min(1).max(12),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  weight: z.number().min(0).max(2000).nullable().default(null),
  /** What was actually done, when it differed from the prescription. */
  sets: z.number().int().min(0).max(30).nullable().default(null),
  reps: z.number().min(0).max(200).nullable().default(null),
  rpe: rpeSchema.nullable().default(null),
  done: z.boolean().default(true),
  note: text(300).optional(),
});
/** One training day in one week: how long and how hard overall. */
export const programSessionSchema = z.object({
  dayId: itemId,
  blockId: itemId,
  week: z.number().int().min(1).max(12),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  minutes: z.number().int().min(1).max(400).nullable().default(null),
  rpe: rpeSchema.nullable().default(null),
  notes: text(1000).optional(),
});
export type ProgramLogInput = z.infer<typeof programLogSchema>;
export type ProgramSessionInput = z.infer<typeof programSessionSchema>;

/** The modified Borg CR-10 scale used for RPE. */
export const RPE_SCALE: Record<number, string> = {
  1: "Very easy",
  2: "Easy",
  3: "Moderate",
  4: "Somewhat hard",
  5: "Hard",
  6: "Hard",
  7: "Very hard",
  8: "Very hard",
  9: "Near max",
  10: "Max effort",
};
export const rpeLabel = (rpe: number) => RPE_SCALE[Math.round(rpe)] ?? "";

// ─── Prescriptions ────────────────────────────────────────────────────────────

export interface Prescription {
  sets: number | null;
  /** Reps per set; a range ("8-10") is its middle. */
  reps: number | null;
  /** "/side", "each side": reps count on both sides. */
  perSide: boolean;
  /** What the second number counts. */
  unit: "reps" | "sec" | "yds" | "m" | null;
  /** Percent of 1RM ("@80%"). */
  pct: number | null;
  /** Reps in reserve ("@ 2-3 RIR"). */
  rir: string | null;
  /** Target RPE ("@ RPE 8", "@8 RPE"). */
  rpe: number | null;
}

export function parsePrescription(input: string | null | undefined): Prescription {
  const t = (input ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const out: Prescription = { sets: null, reps: null, perSide: /\/\s*(side|leg|arm)|each side|per side|e\/s/.test(t), unit: null, pct: null, rir: null, rpe: null };
  const m = t.match(/^(\d+)?\s*[x×]\s*(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?/);
  if (m) {
    out.sets = m[1] ? Number(m[1]) : 1;
    const lo = Number(m[2]);
    const hi = m[3] ? Number(m[3]) : lo;
    out.reps = (lo + hi) / 2;
    const rest = t.slice(m[0].length);
    out.unit = /^\s*(s\b|sec|second)/.test(rest) ? "sec" : /^\s*(yd|yard)/.test(rest) ? "yds" : /^\s*(m\b|meter|metre)/.test(rest) ? "m" : "reps";
  }
  const pct = t.match(/(\d+(?:\.\d+)?)\s*%/);
  if (pct) out.pct = Number(pct[1]);
  const rir = t.match(/(\d+(?:\s*-\s*\d+)?)\s*rir/);
  if (rir) out.rir = rir[1]!.replace(/\s/g, "");
  const rpe = t.match(/rpe\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*rpe/);
  if (rpe) out.rpe = Number(rpe[1] ?? rpe[2]);
  return out;
}

/** Total reps across the sets, counting both sides of "/side" work. Null when it isn't reps. */
export function totalReps(p: Prescription, actual?: { sets?: number | null; reps?: number | null }): number | null {
  const sets = actual?.sets ?? p.sets;
  const reps = actual?.reps ?? p.reps;
  if (sets == null || reps == null || (p.unit && p.unit !== "reps")) return null;
  return sets * reps * (p.perSide ? 2 : 1);
}

/** Volume load (lb): sets × reps × weight. Null when there's no weight or it isn't reps. */
export function volumeLoad(prescription: string, log: { weight: number | null; sets?: number | null; reps?: number | null }): number | null {
  if (!log.weight) return null;
  const reps = totalReps(parsePrescription(prescription), log);
  return reps == null ? null : Math.round(reps * log.weight);
}

/** Session load (arbitrary units): session RPE × minutes. */
export const sessionLoad = (s: { rpe: number | null; minutes: number | null }) => (s.rpe != null && s.minutes != null ? Math.round(s.rpe * s.minutes) : null);

/** Epley estimate from a set, for following a lift's progress. */
export const setOneRepMax = (weight: number, reps: number) => (reps <= 1 ? weight : Math.round(weight * (1 + reps / 30)));

// ─── Lifts and targets ────────────────────────────────────────────────────────

const normName = (s: string) =>
  ` ${s
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
const IMPLEMENT = / (db|dumbbell|kb|kettlebell|landmine|sb|safety bar|ssb) /;

/** The tracked lift (LIFTS key) an exercise is, so %1RM can be turned into a weight. */
export function matchLift(exercise: string): string | null {
  const n = normName(exercise);
  let best: { key: string; len: number } | null = null;
  for (const l of LIFTS) {
    const label = normName(l.label.replace(/\(.*?\)/, ""));
    if (!n.includes(label)) continue;
    // "Flat DB Bench Press" isn't the barbell bench.
    const imp = n.match(IMPLEMENT)?.[1];
    if (imp && !label.includes(` ${imp} `)) continue;
    if (!best || label.length > best.len) best = { key: l.key, len: label.length };
  }
  return best?.key ?? null;
}

/** "4x3 @80%" of a 300 lb max → 240 (to the nearest 5 lb). */
export function targetWeight(prescription: string, oneRepMax: number | null | undefined): number | null {
  const p = parsePrescription(prescription);
  if (!p.pct || !oneRepMax) return null;
  return Math.round((oneRepMax * p.pct) / 100 / 5) * 5;
}

// ─── Calendar ─────────────────────────────────────────────────────────────────

const DAY = 86_400_000;
const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => toIso(new Date(toDate(iso).getTime() + n * DAY));
/** The Monday of the week a date falls in. */
export function weekOf(iso: string): string {
  const d = toDate(iso);
  return addDays(iso, -((d.getUTCDay() + 6) % 7));
}

/** Where a player is in their program on a date, from the day they started it. */
export function programPosition(blocks: { id: string; weeks: number }[], start: string, on: string): { blockIndex: number; week: number; status: "before" | "on" | "after" } {
  if (!blocks.length) return { blockIndex: 0, week: 1, status: "before" };
  let w = Math.floor((toDate(on).getTime() - toDate(start).getTime()) / DAY / 7);
  if (w < 0) return { blockIndex: 0, week: 1, status: "before" };
  for (const [i, b] of blocks.entries()) {
    if (w < b.weeks) return { blockIndex: i, week: w + 1, status: "on" };
    w -= b.weeks;
  }
  const last = blocks.length - 1;
  return { blockIndex: last, week: blocks[last]!.weeks, status: "after" };
}

/** The first day of a block's week, for a player who started on `start`. */
export function weekStart(blocks: { id: string; weeks: number }[], start: string, blockIndex: number, week: number): string {
  const before = blocks.slice(0, blockIndex).reduce((n, b) => n + b.weeks, 0);
  return addDays(start, (before + week - 1) * 7);
}

// ─── Weekly load ──────────────────────────────────────────────────────────────

export interface WeekLoad {
  /** Monday. */
  week: string;
  sessions: number;
  minutes: number;
  /** Σ session RPE × minutes. */
  sessionLoad: number;
  avgRpe: number | null;
  /** Σ sets × reps × weight. */
  volume: number;
  /** This week's session load ÷ the average of the last four weeks (this one included). */
  acwr: number | null;
  /** acwr above 1.5: a jump worth a look. Below 0.8: well under the usual. */
  flag: "spike" | "low" | null;
}

export function weeklyLoad(
  sessions: { date: string; minutes: number | null; rpe: number | null }[],
  logs: { date: string; volume: number | null }[],
): WeekLoad[] {
  const weeks = new Map<string, { sessions: number; minutes: number; load: number; rpes: number[]; volume: number }>();
  const get = (date: string) => {
    const k = weekOf(date);
    let w = weeks.get(k);
    if (!w) weeks.set(k, (w = { sessions: 0, minutes: 0, load: 0, rpes: [], volume: 0 }));
    return w;
  };
  for (const s of sessions) {
    const w = get(s.date);
    w.sessions++;
    w.minutes += s.minutes ?? 0;
    w.load += sessionLoad(s) ?? 0;
    if (s.rpe != null) w.rpes.push(s.rpe);
  }
  for (const l of logs) if (l.volume) get(l.date).volume += l.volume;
  if (!weeks.size) return [];
  // Every week from the first to the last, so quiet weeks count as quiet.
  const keys = [...weeks.keys()].sort();
  const all: string[] = [];
  for (let k = keys[0]!; k <= keys[keys.length - 1]!; k = addDays(k, 7)) all.push(k);
  const out: WeekLoad[] = [];
  for (const [i, k] of all.entries()) {
    const w = weeks.get(k) ?? { sessions: 0, minutes: 0, load: 0, rpes: [], volume: 0 };
    const window = all.slice(Math.max(0, i - 3), i + 1).map((x) => weeks.get(x)?.load ?? 0);
    const chronic = window.reduce((a, b) => a + b, 0) / window.length;
    const acwr = i >= 3 && chronic > 0 ? Math.round((w.load / chronic) * 100) / 100 : null;
    out.push({
      week: k,
      sessions: w.sessions,
      minutes: w.minutes,
      sessionLoad: w.load,
      avgRpe: w.rpes.length ? Math.round((w.rpes.reduce((a, b) => a + b, 0) / w.rpes.length) * 10) / 10 : null,
      volume: w.volume,
      acwr,
      flag: acwr == null ? null : acwr > 1.5 ? "spike" : acwr < 0.8 ? "low" : null,
    });
  }
  return out;
}

/** A fresh id for a block, day or exercise added in the editor. */
export const newProgramId = () =>
  (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
