/**
 * Phase 2: live production shared between the API, the field server and the web app.
 */
import { z } from "zod";

// ─── Recording configuration (per game) ─────────────────────────────────────

export const destinationSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(80),
  /** rtmp://… or rtmps://… or srt://… server URL, e.g. rtmp://a.rtmp.youtube.com/live2 */
  url: z.string().regex(/^(rtmps?|srt):\/\/\S+$/i, "Use an rtmp://, rtmps:// or srt:// address"),
  /** Stream key. Stored encrypted; the web app only ever sees the last 4 characters. */
  key: z.string().max(300).optional(),
  enabled: z.boolean().default(true),
});
export type Destination = z.infer<typeof destinationSchema>;

export const recordingConfigSchema = z.object({
  /** Start recording automatically this many minutes before the scheduled time. */
  autoStart: z.boolean().default(true),
  startLeadMin: z.number().int().min(0).max(120).default(15),
  /** Hard stop if nobody stops it. */
  maxDurationMin: z.number().int().min(30).max(600).default(240),
  /** Cameras to record (empty = every enabled camera at the field). */
  cameraIds: z.array(z.string().uuid()).default([]),
  /** Camera on the program feed when the stream starts. */
  programCameraId: z.string().uuid().nullish(),
  programBitrateKbps: z.number().int().min(500).max(12000).default(4000),
  /** Per-camera full-quality recording bitrate. */
  isoBitrateKbps: z.number().int().min(1000).max(40000).default(8000),
  resolution: z.enum(["1920x1080", "1280x720", "960x540"]).default("1280x720"),
  sendToPlatform: z.boolean().default(true),
  overlay: z.boolean().default(true),
  /** Where the burned-in score bug sits. Top suits a center-field camera, where the action fills the bottom. */
  overlayPosition: z.enum(["top", "bottom"]).default("top"),
  destinations: z.array(destinationSchema).max(4).default([]),
});
export type RecordingConfig = z.infer<typeof recordingConfigSchema>;

export const DEFAULT_RECORDING: RecordingConfig = recordingConfigSchema.parse({});

// ─── Live state (per game) ──────────────────────────────────────────────────

export const LIVE_STATUSES = ["idle", "starting", "live", "stopping", "ended", "error"] as const;
export type LiveStatus = (typeof LIVE_STATUSES)[number];

export interface LiveState {
  status: LiveStatus;
  programCameraId: string | null;
  overlayVisible: boolean;
  audioGainDb: number;
  /** Server time when recording started = game clock 0. */
  startedAt: string | null;
  endedAt: string | null;
  programAssetId: string | null;
  fieldServerId: string | null;
  error: string | null;
  /** Per destination: is the stream getting through? */
  destinations: Record<string, { ok: boolean; message?: string }>;
  /** Per camera: post-game upload progress of the full-quality recording. */
  uploads: Record<string, { status: "waiting" | "uploading" | "done" | "failed"; pct: number; message?: string }>;
}

export const EMPTY_LIVE: LiveState = {
  status: "idle",
  programCameraId: null,
  overlayVisible: true,
  audioGainDb: 0,
  startedAt: null,
  endedAt: null,
  programAssetId: null,
  fieldServerId: null,
  error: null,
  destinations: {},
  uploads: {},
};

// ─── Commands from the control room to the field server ─────────────────────

export const FIELD_COMMANDS = ["start", "stop", "switch_program", "set_overlay", "set_gain", "network_test", "refresh"] as const;
export type FieldCommandType = (typeof FIELD_COMMANDS)[number];

export interface FieldCommand {
  id: string;
  gameId: string | null;
  type: FieldCommandType;
  payload: Record<string, unknown>;
}

// ─── Field server health ────────────────────────────────────────────────────

export interface CameraHealth {
  online: boolean;
  /** Mean audio level in dBFS from the last sample, if the camera has audio. */
  levelDb: number | null;
  peakDb: number | null;
  fps: number | null;
  lastFrameAt: string | null;
  error?: string;
}

export interface FieldServerStatus {
  agentVersion: string;
  hostname: string;
  ffmpegVersion: string | null;
  /** Can switch angles without restarting the stream (FFmpeg built with ZeroMQ). */
  seamlessSwitching: boolean;
  diskFreeGb: number | null;
  loadAvg: number | null;
  /** Measured upload speed (kbps), from the last network test. */
  uploadKbps: number | null;
  uploadTestedAt: string | null;
  lanAddresses: string[];
  replayPort: number | null;
  recordingGameId: string | null;
  cameras: Record<string, CameraHealth>;
}

// ─── Bandwidth planning (Synergy's method) ──────────────────────────────────

/**
 * Required upload bandwidth for a field: each stream's bitrate counted once per destination
 * it goes to, plus a fixed overhead for system traffic, with headroom on top.
 * Mirrors how Synergy sizes venues (3,000 kbps overhead, 20% headroom).
 */
export function requiredUploadKbps(input: {
  programKbps: number;
  /** Outside destinations (YouTube, Facebook…) receiving the program feed. */
  externalDestinations: number;
  sendToPlatform: boolean;
  /** Extra camera feeds streamed live to the platform (0 in the standard setup). */
  liveCameraFeeds?: { kbps: number }[];
  overheadKbps?: number;
  headroom?: number;
}): { requiredKbps: number; recommendedKbps: number; breakdown: { label: string; kbps: number }[] } {
  const breakdown: { label: string; kbps: number }[] = [];
  const programCopies = input.externalDestinations + (input.sendToPlatform ? 1 : 0);
  if (programCopies > 0) breakdown.push({ label: `Program feed × ${programCopies}`, kbps: input.programKbps * programCopies });
  for (const f of input.liveCameraFeeds ?? []) breakdown.push({ label: "Extra camera feed", kbps: f.kbps });
  const overhead = input.overheadKbps ?? 3000;
  breakdown.push({ label: "System overhead", kbps: overhead });
  const requiredKbps = breakdown.reduce((a, b) => a + b.kbps, 0);
  return { requiredKbps, recommendedKbps: Math.ceil(requiredKbps * (1 + (input.headroom ?? 0.2))), breakdown };
}

// ─── Score bug (overlay) ────────────────────────────────────────────────────

export interface LiveGameState {
  gameId: string;
  status: LiveStatus;
  away: { name: string; shortName: string; color: string | null; score: number };
  home: { name: string; shortName: string; color: string | null; score: number };
  inning: number;
  half: "top" | "bottom";
  outs: number;
  balls: number;
  strikes: number;
  bases: { 1: boolean; 2: boolean; 3: boolean };
  batter: { id: string; name: string; number: string | null; today: string; season: string | null } | null;
  pitcher: { id: string; name: string; number: string | null; pitches: number } | null;
  lastPitch: { result: string; pitchType: string | null; velocityMph: number | null } | null;
  overlayVisible: boolean;
  overlayPosition: "top" | "bottom";
  updatedAt: string;
}

/**
 * The score bug as plain text lines (used by the field server's FFmpeg overlay, which reads text
 * files). Line 1: score and situation. Line 2: batter. Line 3: pitcher and last pitch.
 */
export function scoreBugLines(s: LiveGameState): [string, string, string] {
  const half = s.half === "top" ? "TOP" : "BOT";
  const on = ([1, 2, 3] as const).filter((b) => s.bases[b]).map((b) => ["", "1ST", "2ND", "3RD"][b]);
  const bases = on.length === 0 ? "BASES EMPTY" : on.length === 3 ? "BASES LOADED" : `ON ${on.join(" & ")}`;
  const outs = `${s.outs} OUT`;
  const line1 = `${s.away.shortName} ${s.away.score}   ${s.home.shortName} ${s.home.score}    ${half} ${s.inning}   ${s.balls}-${s.strikes}   ${outs}   ${bases}`;
  const b = s.batter;
  const line2 = b ? `${b.number ? `#${b.number} ` : ""}${b.name}   ${b.today}${b.season ? `   ${b.season}` : ""}` : "";
  const p = s.pitcher;
  const lp = s.lastPitch;
  const line3 = p
    ? `P: ${p.name}   ${p.pitches} P${lp?.velocityMph ? `   LAST ${Math.round(lp.velocityMph)} MPH${lp.pitchType ? ` ${lp.pitchType.toUpperCase()}` : ""}` : ""}`
    : "";
  return [line1, line2, line3];
}

/** How the field server turns a camera's input address into FFmpeg input arguments. */
export function ffmpegInputArgs(inputUrl: string, opts: { label?: string; resolution?: string } = {}): string[] {
  const url = inputUrl.trim();
  if (url.startsWith("test:")) {
    // Synthetic camera for testing and demos: a moving pattern plus a tone.
    const res = opts.resolution ?? "1280x720";
    return ["-re", "-f", "lavfi", "-i", `testsrc2=size=${res}:rate=30`, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"];
  }
  if (url.startsWith("rtsp://")) return ["-rtsp_transport", "tcp", "-timeout", "5000000", "-i", url];
  if (url.startsWith("srt://") || url.startsWith("udp://") || url.startsWith("rtmp://")) return ["-i", url];
  if (url.startsWith("v4l2:")) {
    // e.g. v4l2:/dev/video0  (HDMI capture card on Linux); audio from ALSA if given as v4l2:/dev/video0|alsa:hw:1
    const [video, audio] = url.slice(5).split("|");
    return ["-f", "v4l2", "-i", video!, ...(audio?.startsWith("alsa:") ? ["-f", "alsa", "-i", audio.slice(5)] : [])];
  }
  if (url.startsWith("decklink:")) return ["-f", "decklink", "-i", url.slice(9)];
  if (url.startsWith("avfoundation:")) return ["-f", "avfoundation", "-framerate", "30", "-i", url.slice(13)];
  if (url.startsWith("dshow:")) return ["-f", "dshow", "-i", url.slice(6)];
  if (url.startsWith("file:")) return ["-re", "-stream_loop", "-1", "-i", url.slice(5)];
  return ["-i", url];
}

/**
 * Segment durations from a live (EVENT) HLS playlist pushed by a field server. Segments are
 * numbered from 0 with no gaps (seg_00000.ts …), so index n is segment n.
 */
export function parseLiveDurations(m3u8: string): number[] {
  const seq = Number(m3u8.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1] ?? 0);
  if (seq !== 0) throw new Error("Live playlists must keep every segment (use an EVENT playlist)");
  return [...m3u8.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]));
}
