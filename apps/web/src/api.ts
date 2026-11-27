import type { CameraHealth, FieldServerStatus, LiveState, RecordingConfig } from "@diamond/shared";
import type { BattingLine, BattingRates, Lineups, PitchingLine, PitchingRates, RunnerMove } from "@diamond/shared";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; raw?: BodyInit; headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body !== undefined || init.raw ? "POST" : "GET"),
    credentials: "include",
    headers: init.raw ? init.headers : { ...(init.body !== undefined && { "content-type": "application/json" }), ...init.headers },
    body: init.raw ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const qs = (params: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

// ─── Response shapes ────────────────────────────────────────────────────────

export interface User {
  id: string;
  email: string;
  name: string;
  role: "admin" | "operator" | "coach" | "player" | "parent" | "recruiter";
}
export interface Me {
  user: User;
  playerIds: string[];
  teamIds: string[];
}

export interface Team {
  id: string;
  name: string;
  shortName: string;
  color: string | null;
  seasonId: string;
}

export interface GameListItem {
  id: string;
  seasonId: string;
  scheduledAt: string;
  status: string;
  recordingType: string;
  awayScore: number;
  homeScore: number;
  inning: number;
  half: string;
  awayTeam: Team;
  homeTeam: Team;
  video: { status: string; angle: string }[];
}

export interface Sprites {
  baseUrl: string;
  count: number;
  intervalSec: number;
  cols: number;
  rows: number;
  width: number;
  height: number;
}

export interface Playback {
  assetId: string;
  angle: string;
  offsetMs: number;
  durationMs: number | null;
  live?: boolean;
  url: string;
  sprites: Sprites | null;
}

export interface Asset {
  id: string;
  angle: string;
  status: string;
  originalFilename: string;
  sizeBytes: number;
  receivedBytes: number;
  durationMs: number | null;
  offsetMs: number;
  error: string | null;
  playback: Playback | null;
  source?: string;
  /** Continues straight on from this file (camcorder split files). */
  followsAssetId?: string | null;
  /** Waiting for the file before it to be processed before it can be placed on the game clock. */
  offsetPending?: boolean;
}

export interface RosterPlayer {
  id: string;
  name: string;
  jersey: string | null;
  bats: string | null;
  throws: string | null;
  position: string | null;
}

/** One camera's full-game playback; `pieces` place each file of it on the game clock. */
export type WatchTrack = Playback & { angle: string; files: number; pieces: { trackStartSec: number; lengthSec: number; offsetMs: number }[] };

/** Game clock (ms) at a point in a track. */
export function trackToGameMs(track: WatchTrack, sec: number): number {
  const p = [...track.pieces].reverse().find((x) => sec >= x.trackStartSec) ?? track.pieces[0]!;
  return Math.round(p.offsetMs + (sec - p.trackStartSec) * 1000);
}

/** Point in a track (seconds) showing a game-clock moment, or the nearest file edge. */
export function gameMsToTrack(track: WatchTrack, ms: number): number {
  for (const p of track.pieces) {
    const local = (ms - p.offsetMs) / 1000;
    if (local < p.lengthSec) return p.trackStartSec + Math.max(0, local);
  }
  const last = track.pieces[track.pieces.length - 1]!;
  return last.trackStartSec + last.lengthSec;
}

export interface GameDetail {
  game: {
    id: string;
    seasonId: string;
    fieldId: string | null;
    scheduledAt: string;
    status: string;
    awayTeamId: string;
    homeTeamId: string;
    awayScore: number;
    homeScore: number;
    lineups: Lineups | null;
    logError: string | null;
    live: { status: string; startedAt: string | null } | null;
  };
  awayTeam: Team;
  homeTeam: Team;
  field: { name: string; address: string | null; notes: string | null } | null;
  assets: Asset[];
  /** Full-game playback, one track per camera angle (files split by the camera play back to back). */
  watch: WatchTrack[];
  rosters: { away: RosterPlayer[]; home: RosterPlayer[] };
}

export interface LogRow {
  id: string;
  seq: number;
  kind: "pitch" | "pa_result" | "event";
  type: string;
  outcome: string | null;
  moves: RunnerMove[] | null;
  pitchType: string | null;
  velocityMph: number | null;
  zoneX: number | null;
  zoneY: number | null;
  battedBallType: string | null;
  sprayAngle: number | null;
  sprayDistanceFt: number | null;
  fielderIds: string[] | null;
  videoTimeMs: number | null;
  playEndMs: number | null;
  team: string | null;
  slot: number | null;
  playerId: string | null;
  position: string | null;
  replaceRunnerOn: number | null;
}

export interface GameState {
  inning: number;
  half: "top" | "bottom";
  outs: number;
  balls: number;
  strikes: number;
  score: { away: number; home: number };
  bases: { 1: string | null; 2: string | null; 3: string | null };
  batterId: string;
  pitcherId: string;
  catcherId: string | null;
  fielders: Record<string, string>;
  lineups: { away: { playerId: string; position: string }[]; home: { playerId: string; position: string }[] };
  battingIndex: { away: number; home: number };
  pitchers: { away: string; home: string };
  pitchesInPa: number;
  pitchCounts: Record<string, number>;
}

export interface LogView {
  game: { id: string; status: string; lineups: Lineups | null };
  entries: LogRow[];
  error: string | null;
  players: Record<string, { name: string; bats: string | null; throws: string | null }>;
  state: GameState | null;
  plateAppearances?: {
    index: number;
    batterId: string;
    pitcherId: string;
    inning: number;
    half: string;
    outcome: string | null;
    rbi: number;
    pitchEntryIds: string[];
    endEntryId: string;
  }[];
  timingIssues: { entryId: string; problem: string; detail: string }[];
}

export interface ClipSourceT {
  assetId: string;
  angle: string;
  url: string;
  startOffsetSec: number;
  durationSec: number;
}

export interface Clip {
  id: string;
  kind: string;
  title: string;
  gameId: string;
  gameDate: string;
  matchup: string;
  startMs: number;
  endMs: number;
  inning: number | null;
  half: string | null;
  batterId: string | null;
  pitcherId: string | null;
  batterName?: string;
  pitcherName?: string;
  pitch: { result: string; pitchType: string | null; velocityMph: number | null; balls: number; strikes: number; zoneX: number | null; zoneY: number | null } | null;
  outcome: string | null;
  sources: ClipSourceT[];
}

export interface BoxScore {
  logError: string | null;
  score: { away: number; home: number };
  lineScore: { away: number[]; home: number[] };
  through: { inning: number; half: "top" | "bottom" } | null;
  batting: Record<"away" | "home", { playerId: string; name: string; line: BattingLine; avg: string }[]>;
  pitching: Record<"away" | "home", { playerId: string; name: string; line: PitchingLine; ip: string; rates: PitchingRates }[]>;
}

export interface PlayerT {
  id: string;
  firstName: string;
  lastName: string;
  bats: string | null;
  throws: string | null;
  primaryPosition: string | null;
  positions: string[] | null;
  gradYear: number | null;
  heightIn: number | null;
  weightLb: number | null;
  bio: string | null;
  consentStatus: string;
  externalShareApproved: boolean;
  birthDate?: string | null;
  school?: string | null;
  alumniYear?: number | null;
  nowAt?: string | null;
  hometown?: string | null;
}

export interface Profile {
  player: PlayerT;
  teams: { teamId: string; name: string; shortName: string; season: string; seasonId: string; jersey: string | null }[];
  batting: { line: BattingLine; rates: BattingRates } | null;
  pitching: { line: PitchingLine; ip: string; rates: PitchingRates } | null;
  battingLog: { gameId: string; date: string; opponent: string; line: BattingLine }[];
  pitchingLog: { gameId: string; date: string; opponent: string; ip: string; line: PitchingLine }[];
  pitchMix: { pitchType: string | null; n: number; avgVelo: number | null; maxVelo: number | null; strikePct: number }[];
  clipCounts: { kind: string; role: string; n: number }[];
  metrics: { id: string; measuredOn: string; metric: string; value: number; unit: string; source: string | null }[];
}

export interface PlaylistT {
  id: string;
  title: string;
  description: string | null;
  kind: "playlist" | "reel";
  playerId: string | null;
  visibility: string;
  ownerId: string;
  owner?: string;
  itemCount?: number;
  createdAt: string;
}

export interface PlaylistDetail {
  playlist: PlaylistT;
  canEdit: boolean;
  items: { itemId: string; angle: string | null; note: string | null; clip: Clip }[];
  renders: { id: string; status: string; error: string | null; durationMs: number | null; createdAt: string; url: string | null }[];
  shares: { token: string; recipient: string | null; expiresAt: string; revokedAt: string | null; allowDownload: boolean; views: number; lastViewedAt: string | null }[];
}

// ─── Phase 2: live production ───────────────────────────────────────────────


export interface FieldServerView {
  id: string;
  name: string;
  tokenHint: string;
  lastSeenAt: string | null;
  online: boolean;
  status: FieldServerStatus | null;
}

export interface CameraView {
  id: string;
  fieldId: string;
  name: string;
  angle: string;
  inputUrl: string;
  audioSource: boolean;
  enabled: boolean;
  sortOrder: number;
  health: CameraHealth | null;
  snapshotUrl: string | null;
}

export interface FieldView {
  id: string;
  leagueId: string;
  name: string;
  address: string | null;
  notes: string | null;
  servers: FieldServerView[];
  cameras: CameraView[];
}

export interface ControlRoom {
  gameId: string;
  fieldId: string | null;
  live: LiveState;
  recording: RecordingConfig;
  server: FieldServerView | null;
  cameras: CameraView[];
  lock: { userId: string; name: string; mine: boolean; at: string } | null;
  program: { assetId: string; live: boolean; url: string } | null;
  bandwidth: { requiredKbps: number; recommendedKbps: number; breakdown: { label: string; kbps: number }[] };
  overlayUrl: string | null;
  serverTime: number;
}
