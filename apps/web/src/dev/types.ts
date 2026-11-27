/** Types and helpers for the development screens (testing, strength, TrackMan, dev video). */
import type { TmHitSummary, TmPitchRow } from "@diamond/shared";

export interface DevPlayer {
  id: string;
  firstName: string;
  lastName: string;
  teamId: string | null;
  jersey: string | null;
  positions?: string[] | null;
  primaryPosition?: string | null;
  bats?: string | null;
  throws?: string | null;
  gradYear?: number | null;
  heightIn?: number | null;
  weightLb?: number | null;
  hometown?: string | null;
  school?: string | null;
  /** Alumni: the year they moved on and where they are now. */
  alumniYear?: number | null;
  nowAt?: string | null;
}
export interface DevTeam {
  id: string;
  name: string;
  shortName: string;
  color: string | null;
  players: number;
}
export interface DevRoster {
  season: { id: string; name: string; year: number } | null;
  teams: DevTeam[];
  players: DevPlayer[];
}
export interface TestEventRow {
  id: string;
  name: string;
  date: string;
  kind: string;
  metrics: string[];
  notes: string | null;
  results: number;
  players: number;
}
export interface TestEventDetail {
  event: { id: string; name: string; date: string; kind: string; metrics: string[]; notes: string | null };
  results: { id: string; playerId: string; metric: string; value: number }[];
  previous: { playerId: string; metric: string; value: number; date: string }[];
  roster: DevRoster;
}
export interface MetricRow {
  id: string;
  metric: string;
  value: number;
  unit: string;
  date: string;
  detail: { weight?: number; reps?: number; note?: string } | null;
  eventId: string | null;
  eventName: string | null;
  source: string | null;
}
export interface DevFile {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  url: string;
}
export interface TmSession {
  id: string;
  playerId: string;
  playerName?: string;
  kind: "bullpen" | "hitting";
  date: string;
  title: string | null;
  pitchTypes: TmPitchRow[];
  hitting: TmHitSummary | null;
  notes: string | null;
  files: DevFile[] | number;
}
export interface DevVideo {
  id: string;
  playerId: string;
  kind: string;
  /** development | highlight */
  category: string;
  /** Also visible to the player and their parents. */
  shared: boolean;
  /** The key moment (contact, release…) in ms, for lining videos up when comparing. */
  markMs: number | null;
  fps: number | null;
  title: string;
  recordedOn: string;
  notes: string | null;
  tmSessionId: string | null;
  status: string;
  originalFilename: string;
  sizeBytes: number;
  receivedBytes: number;
  durationMs: number | null;
  error: string | null;
  playback: { url: string; durationMs: number | null; sprites: unknown } | null;
}
export interface PlayerDevelopment {
  metrics: MetricRow[];
  sessions: (TmSession & { files: DevFile[] })[];
  videos: DevVideo[];
}

/** A calendar date ("2026-02-15") as the coach typed it: no time-zone shift. */
export function formatDay(d: string, opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" }) {
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, day ?? 1).toLocaleDateString(undefined, opts);
}
export function today() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
export const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`;

/** Read a number field; blank is null. */
export const num = (s: string): number | null => {
  const t = s.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
