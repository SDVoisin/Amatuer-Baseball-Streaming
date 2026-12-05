/**
 * Markerless biomechanics from video: body landmarks tracked frame by frame (Google MediaPipe Pose
 * Landmarker, in the browser) turned into the events and metrics coaches use for pitchers and
 * hitters.
 *
 *   track    per frame, 19 body points in the image (x, y as a fraction of the frame) and in 3D
 *            (metres, centred on the hips, y down), plus the frame times
 *   events   pitching: leg lift, foot plant, ball release; hitting: load, foot down, contact
 *   metrics  stride, lead knee, pelvis and trunk rotation, hip–shoulder separation, tilts, arm
 *            slot, rotational speeds and the kinematic sequence, timing, head movement
 *
 * From one camera, how far each number can be trusted varies, so every metric carries a tier
 * that follows published validation of markerless systems against marker-based capture: lower
 * body and stride agree best; pelvis and trunk rotation follow the right shape but discrete
 * values (hip–shoulder separation) can be biased; fast shoulder and elbow motion is hardest,
 * so maximum shoulder external rotation isn't reported at all. Numbers are most useful for one
 * player over time with the same camera set-up.
 */
import { z } from "zod";

// ─── Landmarks ────────────────────────────────────────────────────────────────

/** The MediaPipe landmarks kept (of 33), in storage order. "L"/"R" are the athlete's own sides. */
export const POSE_POINTS = [
  { mp: 0, key: "nose" },
  { mp: 7, key: "lEar" },
  { mp: 8, key: "rEar" },
  { mp: 11, key: "lShoulder" },
  { mp: 12, key: "rShoulder" },
  { mp: 13, key: "lElbow" },
  { mp: 14, key: "rElbow" },
  { mp: 15, key: "lWrist" },
  { mp: 16, key: "rWrist" },
  { mp: 23, key: "lHip" },
  { mp: 24, key: "rHip" },
  { mp: 25, key: "lKnee" },
  { mp: 26, key: "rKnee" },
  { mp: 27, key: "lAnkle" },
  { mp: 28, key: "rAnkle" },
  { mp: 29, key: "lHeel" },
  { mp: 30, key: "rHeel" },
  { mp: 31, key: "lToe" },
  { mp: 32, key: "rToe" },
] as const;
export type PointKey = (typeof POSE_POINTS)[number]["key"];
const IX = Object.fromEntries(POSE_POINTS.map((p, i) => [p.key, i])) as Record<PointKey, number>;
export const N_POINTS = POSE_POINTS.length;

/** Lines drawn for the skeleton overlay. */
export const SKELETON: [PointKey, PointKey][] = [
  ["lShoulder", "rShoulder"],
  ["lShoulder", "lElbow"],
  ["lElbow", "lWrist"],
  ["rShoulder", "rElbow"],
  ["rElbow", "rWrist"],
  ["lShoulder", "lHip"],
  ["rShoulder", "rHip"],
  ["lHip", "rHip"],
  ["lHip", "lKnee"],
  ["lKnee", "lAnkle"],
  ["rHip", "rKnee"],
  ["rKnee", "rAnkle"],
  ["lAnkle", "lHeel"],
  ["lHeel", "lToe"],
  ["lAnkle", "lToe"],
  ["rAnkle", "rHeel"],
  ["rHeel", "rToe"],
  ["rAnkle", "rToe"],
  ["lEar", "rEar"],
];

export interface Vec2 {
  x: number;
  y: number;
}
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** What the tracker produced for one clip. Missing points are NaN. */
export interface PoseTrack {
  /** Frame times in ms from the start of the video. */
  times: number[];
  /** Frame width ÷ height, to keep image angles true. */
  aspect: number;
  /** Per frame, per point: x, y as fractions of the frame. */
  img: Vec2[][];
  /** Per frame, per point: metres, centred on the hips, y pointing down. */
  world: Vec3[][];
}

// ─── Storage: compact base64 ──────────────────────────────────────────────────

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < bytes.length ? B64[(n >> 6) & 63]! : "=") + (i + 2 < bytes.length ? B64[n & 63]! : "=");
  }
  return out;
}
function fromBase64(s: string): Uint8Array {
  const clean = s.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = (B64.indexOf(clean[i]!) << 18) | (B64.indexOf(clean[i + 1] ?? "A") << 12) | (B64.indexOf(clean[i + 2] ?? "A") << 6) | B64.indexOf(clean[i + 3] ?? "A");
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}
const MISSING = -32768;
const PER_FRAME = N_POINTS * 5;

/** Pack a track: image points to 1/10000 of the frame, 3D points to the millimetre. */
export function encodeTrack(t: PoseTrack): { times: number[]; aspect: number; data: string } {
  const a = new Int16Array(t.times.length * PER_FRAME);
  const q = (v: number, s: number) => (Number.isFinite(v) ? Math.max(-32767, Math.min(32767, Math.round(v * s))) : MISSING);
  t.times.forEach((_, f) => {
    for (let j = 0; j < N_POINTS; j++) {
      const o = f * PER_FRAME + j * 5;
      const p = t.img[f]![j]!;
      const w = t.world[f]![j]!;
      a[o] = q(p.x, 10000);
      a[o + 1] = q(p.y, 10000);
      a[o + 2] = q(w.x, 1000);
      a[o + 3] = q(w.y, 1000);
      a[o + 4] = q(w.z, 1000);
    }
  });
  const bytes = new Uint8Array(a.length * 2);
  a.forEach((v, i) => {
    bytes[i * 2] = v & 255;
    bytes[i * 2 + 1] = (v >> 8) & 255;
  });
  return { times: t.times.map((x) => Math.round(x * 10) / 10), aspect: Math.round(t.aspect * 10000) / 10000, data: toBase64(bytes) };
}

export function decodeTrack(e: { times: number[]; aspect: number; data: string }): PoseTrack {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(e.data)) throw new Error("Tracked points aren't valid base64");
  const bytes = fromBase64(e.data);
  if (bytes.length !== e.times.length * PER_FRAME * 2) throw new Error("Tracked points don't match the number of frames");
  const v = (i: number) => {
    const n = bytes[i * 2]! | (bytes[i * 2 + 1]! << 8);
    return n >= 32768 ? n - 65536 : n;
  };
  const d = (n: number, s: number) => (n === MISSING ? NaN : n / s);
  const img: Vec2[][] = [];
  const world: Vec3[][] = [];
  e.times.forEach((_, f) => {
    const fi: Vec2[] = [];
    const fw: Vec3[] = [];
    for (let j = 0; j < N_POINTS; j++) {
      const o = f * PER_FRAME + j * 5;
      fi.push({ x: d(v(o), 10000), y: d(v(o + 1), 10000) });
      fw.push({ x: d(v(o + 2), 1000), y: d(v(o + 3), 1000), z: d(v(o + 4), 1000) });
    }
    img.push(fi);
    world.push(fw);
  });
  return { times: e.times, aspect: e.aspect, img, world };
}

// ─── Signal processing ────────────────────────────────────────────────────────

/** Fill gaps by straight lines between good values; hold the ends. */
export function fillGaps(xs: number[]): number[] {
  const out = [...xs];
  const good = out.map((v, i) => (Number.isFinite(v) ? i : -1)).filter((i) => i >= 0);
  if (!good.length) return out.map(() => 0);
  for (let i = 0; i < out.length; i++) {
    if (Number.isFinite(out[i])) continue;
    const prev = [...good].reverse().find((g) => g < i);
    const next = good.find((g) => g > i);
    if (prev == null) out[i] = out[next!]!;
    else if (next == null) out[i] = out[prev]!;
    else out[i] = out[prev]! + ((out[next]! - out[prev]!) * (i - prev)) / (next - prev);
  }
  return out;
}

/**
 * Zero-lag low-pass filter: a second-order Butterworth run forwards and backwards, as is usual
 * for motion data. Cut-off in Hz; nothing is done when it's near the sampling limit.
 */
export function lowPass(xs: number[], fps: number, cutoff: number): number[] {
  if (xs.length < 7 || cutoff >= fps * 0.45) return [...xs];
  const c = 1 / Math.tan((Math.PI * cutoff) / fps);
  const a0 = 1 / (1 + Math.SQRT2 * c + c * c);
  const b = [a0, 2 * a0, a0];
  const a1 = 2 * (1 - c * c) * a0;
  const a2 = (1 - Math.SQRT2 * c + c * c) * a0;
  const pass = (s: number[]) => {
    const y = new Array<number>(s.length);
    for (let n = 0; n < s.length; n++) {
      const x0 = s[n]!;
      const x1 = n > 0 ? s[n - 1]! : x0;
      const x2 = n > 1 ? s[n - 2]! : x1;
      const y1 = n > 0 ? y[n - 1]! : x0;
      const y2 = n > 1 ? y[n - 2]! : y1;
      y[n] = b[0]! * x0 + b[1]! * x1 + b[2]! * x2 - a1 * y1 - a2 * y2;
    }
    return y;
  };
  // Mirror the ends so the filter settles before the real data.
  const pad = Math.min(xs.length - 1, 12);
  const head = xs.slice(1, pad + 1).reverse().map((v) => 2 * xs[0]! - v);
  const tail = xs.slice(-pad - 1, -1).reverse().map((v) => 2 * xs[xs.length - 1]! - v);
  const ext = [...head, ...xs, ...tail];
  const fwd = pass(ext);
  const back = pass(fwd.reverse()).reverse();
  return back.slice(pad, pad + xs.length);
}

/** Rate of change per second (central differences). */
export function derivative(xs: number[], fps: number): number[] {
  return xs.map((_, i) => {
    const a = xs[Math.max(0, i - 1)]!;
    const b = xs[Math.min(xs.length - 1, i + 1)]!;
    const span = Math.min(xs.length - 1, i + 1) - Math.max(0, i - 1);
    return span ? ((b - a) / span) * fps : 0;
  });
}

/** Remove 360° jumps from an angle series (degrees). */
export function unwrap(deg: number[]): number[] {
  const out: number[] = [];
  let shift = 0;
  deg.forEach((d, i) => {
    if (i > 0) {
      const prev = deg[i - 1]!;
      if (d - prev > 180) shift -= 360;
      else if (d - prev < -180) shift += 360;
    }
    out.push(d + shift);
  });
  return out;
}

// ─── Geometry ─────────────────────────────────────────────────────────────────

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: Vec3) => Math.sqrt(dot(a, a));
const unit = (a: Vec3) => {
  const l = len(a) || 1;
  return scale(a, 1 / l);
};
const mid = (a: Vec3, b: Vec3) => scale(add(a, b), 0.5);
const DEG = 180 / Math.PI;
/** Up, in MediaPipe's world frame (its y points down). */
const UP: Vec3 = { x: 0, y: -1, z: 0 };
const horizontal = (a: Vec3): Vec3 => ({ x: a.x, y: 0, z: a.z });
/** The angle at b, between b→a and b→c, in degrees. */
const angleAt = (a: Vec3, b: Vec3, c: Vec3) => {
  const u = sub(a, b);
  const v = sub(c, b);
  return Math.acos(Math.max(-1, Math.min(1, dot(u, v) / ((len(u) || 1) * (len(v) || 1))))) * DEG;
};

// ─── Analysis ─────────────────────────────────────────────────────────────────

export const MOVEMENTS = ["pitch", "swing"] as const;
export type Movement = (typeof MOVEMENTS)[number];
export type Side = "R" | "L";

export const PITCH_EVENTS = ["legLift", "footPlant", "release"] as const;
export const SWING_EVENTS = ["load", "footDown", "contact"] as const;
export type EventKey = (typeof PITCH_EVENTS)[number] | (typeof SWING_EVENTS)[number];
export const EVENT_LABEL: Record<EventKey, string> = {
  legLift: "Leg lift",
  footPlant: "Foot plant",
  release: "Ball release",
  load: "Load",
  footDown: "Foot down",
  contact: "Contact",
};
export const eventsFor = (m: Movement) => (m === "pitch" ? PITCH_EVENTS : SWING_EVENTS);
/** Frame index of each event; null when it couldn't be found. */
export type Events = Partial<Record<EventKey, number | null>>;

export type Tier = "high" | "medium" | "low";
export const TIER_LABEL: Record<Tier, string> = { high: "Reliable", medium: "Use for trends", low: "Rough estimate" };
export const TIER_HELP: Record<Tier, string> = {
  high: "Lower-body and stride measures agree closely with marker-based lab capture in validation studies.",
  medium: "Pelvis and trunk rotation follow the right pattern, but single values such as hip–shoulder separation can be off by several degrees. Compare a player with himself, filmed the same way.",
  low: "Fast arm motion is the hardest to track from video, especially with one camera. Treat as a rough guide only.",
};

export interface BiomechMetricDef {
  key: string;
  label: string;
  short: string;
  unit: string;
  decimals: number;
  tier: Tier;
  movement: Movement;
  /** What it is and when it's measured. */
  help: string;
}
const m = (movement: Movement, key: string, label: string, short: string, unit: string, decimals: number, tier: Tier, help: string): BiomechMetricDef => ({ key, label, short, unit, decimals, tier, movement, help });
export const BIOMECH_METRICS: BiomechMetricDef[] = [
  m("pitch", "strideLengthPct", "Stride length", "Stride", "% ht", 0, "high", "Back ankle to front ankle at foot plant, as a percentage of the pitcher's height."),
  m("pitch", "strideLengthIn", "Stride length", "Stride in", "in", 0, "high", "The same stride in inches, from the height on the player's profile."),
  m("pitch", "kneeLiftPct", "Leg lift height", "Lift", "% ht", 0, "high", "How high the lead knee gets above the ground at leg lift, as a percentage of height."),
  m("pitch", "leadKneeFlexFP", "Lead knee flexion at foot plant", "Knee FP", "°", 0, "high", "Bend in the front knee as the foot lands (0° is straight)."),
  m("pitch", "leadKneeFlexRel", "Lead knee flexion at release", "Knee rel", "°", 0, "high", "Bend in the front knee at release. Less than at foot plant means the front leg is firming up (blocking)."),
  m("pitch", "leadKneeExtension", "Lead knee extension, foot plant to release", "Block", "°", 0, "high", "How much the front knee straightens between foot plant and release. Positive is a firming front leg."),
  m("pitch", "separationFP", "Hip–shoulder separation at foot plant", "Sep FP", "°", 0, "medium", "How far the hips have opened ahead of the shoulders when the front foot lands."),
  m("pitch", "separationMax", "Peak hip–shoulder separation", "Sep max", "°", 0, "medium", "The most the hips get ahead of the shoulders during the delivery."),
  m("pitch", "pelvisOpenFP", "Pelvis rotation at foot plant", "Pelvis FP", "°", 0, "medium", "How far the hips have turned toward the plate at foot plant, from closed at leg lift."),
  m("pitch", "trunkFwdTiltRel", "Forward trunk tilt at release", "Fwd tilt", "°", 0, "medium", "How far the trunk leans toward home plate at release (0° is upright)."),
  m("pitch", "trunkLatTiltRel", "Lateral trunk tilt at release", "Side tilt", "°", 0, "medium", "Lean of the trunk toward the glove side at release. Higher arm slots usually come with more."),
  m("pitch", "pelvisPeakVel", "Peak pelvis rotation speed", "Pelvis vel", "°/s", 0, "medium", "Fastest the hips rotate."),
  m("pitch", "trunkPeakVel", "Peak trunk rotation speed", "Trunk vel", "°/s", 0, "medium", "Fastest the shoulders rotate."),
  m("pitch", "sequenceOk", "Kinematic sequence in order", "Sequence", "", 0, "medium", "1 when the pelvis peaks before the trunk, and the trunk before the arm: energy passing from the ground up."),
  m("pitch", "pelvisToTrunkMs", "Pelvis to trunk peak", "P→T", "ms", 0, "medium", "Time from peak pelvis speed to peak trunk speed. Some gap is good; none means they turn together."),
  m("pitch", "fpToReleaseMs", "Foot plant to release", "FP→rel", "ms", 0, "high", "Time from front foot landing to ball release."),
  m("pitch", "liftToFpMs", "Leg lift to foot plant", "Lift→FP", "ms", 0, "high", "Time from the top of the leg lift to foot plant: how fast the pitcher moves down the mound."),
  m("pitch", "armSlotRel", "Arm slot at release", "Slot", "°", 0, "low", "Angle of the throwing arm above horizontal at release: 90° is over the top, around 45° three-quarters, near 0° sidearm."),
  m("pitch", "shoulderAbdFP", "Shoulder abduction at foot plant", "Abd FP", "°", 0, "low", "Angle between the throwing upper arm and the trunk at foot plant (90° is elbow level with the shoulders)."),
  m("pitch", "elbowFlexFP", "Elbow flexion at foot plant", "Elbow FP", "°", 0, "low", "Bend in the throwing elbow at foot plant."),
  m("pitch", "handSpeed", "Peak hand speed", "Hand spd", "mph", 0, "low", "Fastest the throwing hand moves, from the profile height. A rough guide."),
  m("swing", "strideLengthPct", "Stride length", "Stride", "% ht", 0, "high", "Back ankle to front ankle at foot down, as a percentage of the hitter's height."),
  m("swing", "strideLengthIn", "Stride length", "Stride in", "in", 0, "high", "The same stride in inches, from the height on the player's profile."),
  m("swing", "leadKneeFlexFD", "Lead knee flexion at foot down", "Knee FD", "°", 0, "high", "Bend in the front knee as the stride foot lands."),
  m("swing", "leadKneeFlexContact", "Lead knee flexion at contact", "Knee con", "°", 0, "high", "Bend in the front knee at contact."),
  m("swing", "leadKneeExtension", "Lead knee extension, foot down to contact", "Firm", "°", 0, "high", "How much the front knee straightens into contact. Positive is a firming front side."),
  m("swing", "separationFD", "Hip–shoulder separation at foot down", "Sep FD", "°", 0, "medium", "How far the hips have started to turn ahead of the shoulders when the front foot lands."),
  m("swing", "separationMax", "Peak hip–shoulder separation", "Sep max", "°", 0, "medium", "The most the hips get ahead of the shoulders."),
  m("swing", "pelvisPeakVel", "Peak pelvis rotation speed", "Pelvis vel", "°/s", 0, "medium", "Fastest the hips rotate."),
  m("swing", "trunkPeakVel", "Peak trunk rotation speed", "Trunk vel", "°/s", 0, "medium", "Fastest the shoulders rotate."),
  m("swing", "sequenceOk", "Kinematic sequence in order", "Sequence", "", 0, "medium", "1 when the pelvis peaks before the trunk, and the trunk before the hands."),
  m("swing", "pelvisToTrunkMs", "Pelvis to trunk peak", "P→T", "ms", 0, "medium", "Time from peak pelvis speed to peak trunk speed."),
  m("swing", "sideBendContact", "Side bend at contact", "Side bend", "°", 0, "medium", "Tilt of the spine toward the catcher at contact (0° is upright)."),
  m("swing", "headMovePct", "Head movement, load to contact", "Head mv", "% ht", 1, "medium", "How far the head drifts toward the pitcher from load to contact, as a percentage of height. Less is steadier."),
  m("swing", "headDropPct", "Head drop, load to contact", "Head drop", "% ht", 1, "medium", "How far the head drops from load to contact, as a percentage of height."),
  m("swing", "fdToContactMs", "Foot down to contact", "FD→con", "ms", 0, "high", "Time from the front foot landing to contact."),
  m("swing", "loadToContactMs", "Load to contact", "Load→con", "ms", 0, "high", "Time from the hands' farthest point back to contact."),
  m("swing", "handSpeed", "Peak hand speed", "Hand spd", "mph", 0, "low", "Fastest the hands move, from the profile height. A rough guide."),
];
export const biomechMetric = (movement: Movement, key: string) => BIOMECH_METRICS.find((d) => d.movement === movement && d.key === key);
export const metricsFor = (movement: Movement) => BIOMECH_METRICS.filter((d) => d.movement === movement);

export interface AnalysisOptions {
  movement: Movement;
  /** Pitching: throwing hand. Hitting: the side they bat from. */
  side: Side;
  /** From the profile, for strides in inches and hand speed. */
  heightIn?: number | null;
}

export interface Series {
  /** ms from the start of the video, per frame. */
  t: number[];
  pelvis: number[];
  trunk: number[];
  separation: number[];
  pelvisVel: number[];
  trunkVel: number[];
  /** Throwing hand (pitch) or hands (swing), body heights per second. */
  handSpeed: number[];
  leadKnee: number[];
}

export interface Analysis {
  events: Events;
  metrics: Record<string, number | null>;
  series: Series;
  /** Frames where the body was found. */
  coverage: number;
  /** Things the coach should know about this clip. */
  warnings: string[];
}

/** Smoothed per-point signals for the clip. */
function prepare(track: PoseTrack) {
  const n = track.times.length;
  const dt = n > 1 ? (track.times[n - 1]! - track.times[0]!) / (n - 1) : 1000 / 30;
  const fps = 1000 / (dt || 33.3);
  // About 13 Hz suits throwing and swinging; less when the frame rate can't support it.
  const cutoff = Math.min(13.4, fps * 0.2);
  const found = track.img.filter((f) => f.some((p) => Number.isFinite(p.x))).length;
  const smooth = (get: (f: number, j: number) => number, j: number) => lowPass(fillGaps(Array.from({ length: n }, (_, f) => get(f, j))), fps, cutoff);
  const img: Vec2[][] = Array.from({ length: n }, () => []);
  const world: Vec3[][] = Array.from({ length: n }, () => []);
  for (let j = 0; j < N_POINTS; j++) {
    const ix = smooth((f, jj) => track.img[f]![jj]!.x * track.aspect, j);
    const iy = smooth((f, jj) => track.img[f]![jj]!.y, j);
    const wx = smooth((f, jj) => track.world[f]![jj]!.x, j);
    const wy = smooth((f, jj) => track.world[f]![jj]!.y, j);
    const wz = smooth((f, jj) => track.world[f]![jj]!.z, j);
    for (let f = 0; f < n; f++) {
      img[f]![j] = { x: ix[f]!, y: iy[f]! };
      world[f]![j] = { x: wx[f]!, y: wy[f]!, z: wz[f]! };
    }
  }
  // Frames where the legs were really seen (not filled in) and not cut off at the frame edge.
  const seen = (p: Vec2 | undefined) => Boolean(p && Number.isFinite(p.x) && p.x > 0.005 && p.x < 0.995 && p.y > 0.005 && p.y < 1.1);
  const legsSeen = track.img.map((f) => ["lAnkle", "rAnkle", "lKnee", "rKnee", "lHip", "rHip"].every((k) => seen(f[IX[k as PointKey]])));
  return { n, fps, img, world, coverage: n ? found / n : 0, legsSeen };
}

const argMax = (xs: number[], from = 0, to = xs.length - 1) => {
  let best = -1;
  for (let i = Math.max(0, from); i <= Math.min(xs.length - 1, to); i++) if (best < 0 || xs[i]! > xs[best]!) best = i;
  return best;
};
const argMin = (xs: number[], from = 0, to = xs.length - 1) => argMax(xs.map((v) => -v), from, to);

/**
 * Which hand the athlete throws or bats with, judged from which foot strides: the stride foot
 * lifts higher (a pitcher's leg lift) and travels farther across the frame (a hitter's stride)
 * than the planted back foot. Returns null when it's not clear.
 */
export function guessSide(track: PoseTrack): Side | null {
  const P = prepare(track);
  const s = findStride(P);
  if (!s.hImg) return null;
  // Only around the stride (and the leg lift before it): walking about afterwards moves both feet.
  const frames = P.img.slice(Math.max(0, s.start - Math.round(1.2 * P.fps)), s.land + 1);
  const lift = (a: PointKey, b: PointKey) => Math.max(...frames.map((f) => f[IX[b]]!.y - f[IX[a]]!.y));
  const travel = (a: PointKey) => {
    const xs = frames.map((f) => f[IX[a]]!.x);
    return Math.max(...xs) - Math.min(...xs);
  };
  const hImg = s.hImg;
  // Positive: the left foot is the one that moves.
  const score = (lift("lAnkle", "rAnkle") - lift("rAnkle", "lAnkle") + travel("lAnkle") - travel("rAnkle")) / hImg;
  // Clear only when one foot moves at least 5% of height more than the other.
  if (Math.abs(score) < 0.05) return null;
  // The left foot strides for a right-handed thrower or hitter.
  return score > 0 ? "R" : "L";
}

/** Find the key moments of a pitch or swing from the tracked points. */
export function detectEvents(track: PoseTrack, opts: AnalysisOptions): Events {
  const P = prepare(track);
  return detectFrom(P, opts);
}

/**
 * The stride, from the gap between the ankles (which foot is which doesn't matter): where it
 * began, its fastest point, and where the foot landed. Frame indices.
 */
function findStride(P: ReturnType<typeof prepare>) {
  const { n, fps, img } = P;
  const hImg = median(img.map((f) => heightFromLegs2D(f)));
  // Across the frame only: a pitcher's leg lift moves the foot up, the stride moves it along the ground.
  const gap = img.map((f) => Math.abs(f[IX.lAnkle]!.x - f[IX.rAnkle]!.x) / (hImg || 1));
  // Only where the legs were properly seen on both sides of the frame: a lost foot jumping back
  // into place isn't a stride.
  const ok = (f: number) => Boolean(P.legsSeen[Math.max(0, f - 1)] && P.legsSeen[f] && P.legsSeen[Math.min(n - 1, f + 1)]);
  const opening = derivative(gap, fps);
  // The stride is the run of frames in which the feet spread apart the most in all: from close
  // together to wide. A follow-through or a few steps afterwards spread them far less. A longer
  // stretch where the legs weren't seen ends a run rather than joining it.
  let best = { from: 1, to: 1, rise: -Infinity };
  for (let f = 1; f < n - 1; ) {
    if (!(ok(f) && opening[f]! > 0)) {
      f++;
      continue;
    }
    // Up to three unseen frames in a row are bridged; the filled-in values carry the run.
    let g = f;
    let unseen = 0;
    while (g + 1 < n - 1 && opening[g + 1]! > 0 && (ok(g + 1) ? ((unseen = 0), true) : ++unseen <= 3)) g++;
    while (g > f && !ok(g)) g--;
    const rise = gap[g]! - gap[Math.max(0, f - 1)]!;
    if (rise > best.rise) best = { from: f, to: g, rise };
    f = g + 1;
  }
  const at = argMax(opening, best.from, best.to);
  // The foot is down once the spreading has nearly stopped.
  let land = best.to;
  for (let f = at; f <= best.to; f++) {
    if (opening[f]! < 0.15 * opening[at]!) {
      land = f;
      break;
    }
  }
  const start = best.from;
  return { start, at, land, hImg };
}

function sides(opts: AnalysisOptions) {
  // The lead (front) side is the glove side for a pitcher and the side facing the pitcher for a hitter.
  const lead = opts.side === "R" ? "l" : "r";
  const back = opts.side === "R" ? "r" : "l";
  const k = (s: string, part: string) => `${s}${part}` as PointKey;
  return { lead, back, k };
}

function detectFrom(P: ReturnType<typeof prepare>, opts: AnalysisOptions): Events {
  const { n, fps, img } = P;
  if (n < 8) return {};
  const { lead, back, k } = sides(opts);
  const at = (f: number, key: PointKey) => img[f]![IX[key]]!;
  // Body height in the image, from the legs and trunk (for normalising speeds).
  const hImg = median(Array.from({ length: n }, (_, f) => heightFromLegs2D(img[f]!)));
  // Speeds of points relative to another point of the body, so a camera that pans or a body
  // moving across the frame doesn't count as motion.
  const mean = (f: number, keys: PointKey[]) => ({ x: keys.reduce((s, kk) => s + at(f, kk).x, 0) / keys.length, y: keys.reduce((s, kk) => s + at(f, kk).y, 0) / keys.length });
  const speed = (keys: PointKey[], rel: PointKey[]) => {
    const xs = Array.from({ length: n }, (_, f) => mean(f, keys).x - mean(f, rel).x);
    const ys = Array.from({ length: n }, (_, f) => mean(f, keys).y - mean(f, rel).y);
    const vx = derivative(xs, fps);
    const vy = derivative(ys, fps);
    return vx.map((v, i) => Math.hypot(v, vy[i]!) / (hImg || 1));
  };
  const hips: PointKey[] = ["lHip", "rHip"];
  const handKeys: PointKey[] = opts.movement === "pitch" ? [k(back, "Wrist")] : ["lWrist", "rWrist"];
  const hand = speed(handKeys, hips);
  // The stride: the feet spreading fastest is its middle (walking around before or after a rep
  // doesn't open the feet like that); the foot is down once they stop spreading.
  const { start: strideStart, at: strideAt, land } = findStride(P);
  // Release or contact: the hand at its fastest soon after the foot lands (within about a third
  // of a second; a real swing or delivery is done well inside that).
  const peak = argMax(hand, land, Math.min(n - 1, land + Math.max(2, Math.round(0.35 * fps))));
  if (opts.movement === "pitch") {
    // Leg lift: the front knee at its highest above the stance foot, in the second or so before the stride.
    const kneeY = Array.from({ length: n }, (_, f) => at(f, k(lead, "Knee")).y - at(f, k(back, "Ankle")).y);
    const lift = argMin(kneeY, Math.max(0, strideAt - Math.round(1.2 * fps)), Math.max(0, strideAt));
    return { legLift: lift >= 0 ? lift : null, footPlant: land, release: peak };
  }
  // Load: the hands farthest from the pitcher before foot down.
  const toward = Math.sign(at(land, k(lead, "Ankle")).x - at(land, k(back, "Ankle")).x) || 1;
  // Against the planted back foot, so the hips sliding forward in the stride don't count.
  const handsX = Array.from({ length: n }, (_, f) => ((at(f, "lWrist").x + at(f, "rWrist").x) / 2 - at(f, k(back, "Ankle")).x) * toward);
  // Load: the hands farthest back, from just before the stride begins until the foot lands.
  const load = argMin(handsX, Math.max(0, strideStart - Math.round(0.25 * fps)), land);
  return { load: load >= 0 ? load : null, footDown: land, contact: peak };
}

function median(xs: number[]) {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
}
/** Hip-to-ankle is about 49% of standing height (Drillis & Contini segment ratios). */
const LEG_FRACTION = 0.491;
function heightFromLegs2D(pts: Vec2[]) {
  const d = (a: PointKey, b: PointKey) => Math.hypot(pts[IX[a]]!.x - pts[IX[b]]!.x, pts[IX[a]]!.y - pts[IX[b]]!.y);
  const legs = Math.max(d("lHip", "lKnee") + d("lKnee", "lAnkle"), d("rHip", "rKnee") + d("rKnee", "rAnkle"));
  return legs / LEG_FRACTION;
}
function heightFromLegs3D(pts: Vec3[]) {
  const d = (a: PointKey, b: PointKey) => len(sub(pts[IX[a]]!, pts[IX[b]]!));
  return ((d("lHip", "lKnee") + d("lKnee", "lAnkle") + d("rHip", "rKnee") + d("rKnee", "rAnkle")) / 2) / LEG_FRACTION;
}

/** Everything for a clip: events (found, or as the coach set them), metrics and the curves. */
export function analyzeTrack(track: PoseTrack, opts: AnalysisOptions, override?: Events): Analysis {
  const P = prepare(track);
  const warnings: string[] = [];
  if (P.coverage < 0.8) warnings.push(`The body was only found in ${Math.round(P.coverage * 100)}% of frames: film from farther back with the whole body in view.`);
  if (P.fps < 100) warnings.push(`This clip is ${Math.round(P.fps)} frames a second. Slow motion (120–240) makes timing and rotation speeds far more accurate.`);
  const found = detectFrom(P, opts);
  const events: Events = { ...found, ...Object.fromEntries(Object.entries(override ?? {}).filter(([, v]) => v != null)) };
  const { n, fps, world, img } = P;
  const { lead, back, k } = sides(opts);
  const W = (f: number, key: PointKey) => world[f]![IX[key]]!;
  const I = (f: number, key: PointKey) => img[f]![IX[key]]!;
  const H = median(Array.from({ length: n }, (_, f) => heightFromLegs3D(world[f]!)));
  const hImg = median(Array.from({ length: n }, (_, f) => heightFromLegs2D(img[f]!)));

  const land = (opts.movement === "pitch" ? events.footPlant : events.footDown) ?? null;
  const end = (opts.movement === "pitch" ? events.release : events.contact) ?? null;
  const ref = land ?? Math.floor(n / 2);
  // Toward the target: back ankle to front ankle when the foot lands.
  const d = unit(horizontal(sub(W(ref, k(lead, "Ankle")), W(ref, k(back, "Ankle")))));
  // Rotation of a left–right line (hips or shoulders) about the vertical, relative to the target.
  const lineAngle = (a: PointKey, b: PointKey) =>
    unwrap(
      Array.from({ length: n }, (_, f) => {
        const v = horizontal(sub(W(f, a), W(f, b)));
        // Signed angle in the horizontal plane (x–z), from d to v.
        return Math.atan2(d.z * v.x - d.x * v.z, d.x * v.x + d.z * v.z) * DEG;
      }),
    );
  let pelvis = lineAngle(k(lead, "Hip"), k(back, "Hip"));
  let trunk = lineAngle(k(lead, "Shoulder"), k(back, "Shoulder"));
  // Make "opening toward the target" positive, and closed at the start about zero.
  const from = (opts.movement === "pitch" ? events.legLift : events.load) ?? 0;
  const to = end ?? n - 1;
  if (pelvis[to]! - pelvis[from]! < 0) {
    pelvis = pelvis.map((v) => -v);
    trunk = trunk.map((v) => -v);
  }
  // Put both angles in the same turn as the hips at the start (avoid a 360° offset between them).
  const off = Math.round((trunk[from]! - pelvis[from]!) / 360) * 360;
  trunk = trunk.map((v) => v - off);
  // Rotation comes from depth, which one camera estimates least steadily: smooth it more before
  // taking speeds, or frame-to-frame wobble shows up as spikes of hundreds of degrees a second.
  const rotCut = Math.min(8, fps * 0.15);
  pelvis = lowPass(pelvis, fps, rotCut);
  trunk = lowPass(trunk, fps, rotCut);
  const separation = pelvis.map((p, i) => p - trunk[i]!);
  const pelvisVel = derivative(pelvis, fps);
  const trunkVel = derivative(trunk, fps);
  const handKeys: PointKey[] = opts.movement === "pitch" ? [k(back, "Wrist")] : ["lWrist", "rWrist"];
  const handPos = (f: number) => {
    const ps = handKeys.map((kk) => W(f, kk));
    return scale(ps.reduce(add), 1 / ps.length);
  };
  // World points are centred on the hips each frame, so hand speed is relative to the hips;
  // fine for comparing a player with himself.
  const handSpeed = (() => {
    const xs = derivative(Array.from({ length: n }, (_, f) => handPos(f).x), fps);
    const ys = derivative(Array.from({ length: n }, (_, f) => handPos(f).y), fps);
    const zs = derivative(Array.from({ length: n }, (_, f) => handPos(f).z), fps);
    return xs.map((x, i) => Math.sqrt(x * x + ys[i]! ** 2 + zs[i]! ** 2) / (H || 1));
  })();
  const knee = Array.from({ length: n }, (_, f) => 180 - angleAt(W(f, k(lead, "Hip")), W(f, k(lead, "Knee")), W(f, k(lead, "Ankle"))));

  const metrics: Record<string, number | null> = {};
  const set = (key: string, v: number | null | undefined) => {
    metrics[key] = v == null || !Number.isFinite(v) ? null : v;
  };
  const ms = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? null : track.times[b]! - track.times[a]!);
  const stride = land != null ? len(horizontal(sub(W(land, k(lead, "Ankle")), W(land, k(back, "Ankle"))))) / H : null;
  set("strideLengthPct", stride != null ? stride * 100 : null);
  set("strideLengthIn", stride != null && opts.heightIn ? stride * opts.heightIn : null);
  // Kinematic sequence: pelvis, trunk, then the hand.
  const win0 = Math.max(0, (land ?? from) - Math.round(0.25 * fps));
  const win1 = Math.min(n - 1, (end ?? n - 1) + Math.round(0.05 * fps));
  const pPk = argMax(pelvisVel, win0, win1);
  const tPk = argMax(trunkVel, win0, win1);
  const hPk = argMax(handSpeed, win0, win1);
  set("pelvisPeakVel", pPk >= 0 ? pelvisVel[pPk] : null);
  set("trunkPeakVel", tPk >= 0 ? trunkVel[tPk] : null);
  // Peaks on the same frame can't be put in order: say nothing rather than guess.
  set("sequenceOk", pPk >= 0 && tPk >= 0 && hPk >= 0 && pPk !== tPk ? Number(pPk < tPk && tPk <= hPk) : null);
  set("pelvisToTrunkMs", pPk >= 0 && tPk >= 0 ? ms(pPk, tPk) : null);
  const maxSep = Math.max(...separation.slice(from, (end ?? n - 1) + 1));
  set("separationMax", maxSep);
  const mph = (bhPerSec: number) => (opts.heightIn ? bhPerSec * opts.heightIn * 0.0254 * 2.23694 : null);
  set("handSpeed", hPk >= 0 ? mph(handSpeed[hPk]!) : null);

  if (opts.movement === "pitch") {
    const lift = events.legLift ?? null;
    if (lift != null) {
      // Knee height above the stance foot, in body heights (y points down).
      set("kneeLiftPct", ((W(lift, k(back, "Ankle")).y - W(lift, k(lead, "Knee")).y) / H) * 100);
    }
    if (land != null) {
      set("leadKneeFlexFP", knee[land]);
      set("separationFP", separation[land]);
      set("pelvisOpenFP", pelvis[land]! - pelvis[from]!);
      const sh = W(land, k(back, "Shoulder"));
      set("shoulderAbdFP", angleAt(W(land, k(back, "Elbow")), sh, W(land, k(back, "Hip"))));
      set("elbowFlexFP", 180 - angleAt(sh, W(land, k(back, "Elbow")), W(land, k(back, "Wrist"))));
    }
    if (end != null) {
      set("leadKneeFlexRel", knee[end]);
      if (land != null) set("leadKneeExtension", knee[land]! - knee[end]!);
      const trunkV = sub(mid(W(end, "lShoulder"), W(end, "rShoulder")), mid(W(end, "lHip"), W(end, "rHip")));
      set("trunkFwdTiltRel", Math.atan2(dot(trunkV, d), dot(trunkV, UP)) * DEG);
      // Toward the glove side: across the shoulders at release, square to the target.
      const across = horizontal(sub(W(end, k(lead, "Shoulder")), W(end, k(back, "Shoulder"))));
      const g = unit(sub(across, scale(d, dot(across, d))));
      set("trunkLatTiltRel", Math.atan2(dot(trunkV, g), dot(trunkV, UP)) * DEG);
      const arm = sub(W(end, k(back, "Wrist")), W(end, k(back, "Shoulder")));
      set("armSlotRel", Math.atan2(dot(arm, UP), Math.abs(dot(arm, g)) + 1e-9) * DEG);
    }
    set("fpToReleaseMs", ms(land, end));
    set("liftToFpMs", ms(lift, land));
  } else {
    const load = events.load ?? null;
    if (land != null) {
      set("leadKneeFlexFD", knee[land]);
      set("separationFD", separation[land]);
    }
    if (end != null) {
      set("leadKneeFlexContact", knee[end]);
      if (land != null) set("leadKneeExtension", knee[land]! - knee[end]!);
      const trunkV = sub(mid(W(end, "lShoulder"), W(end, "rShoulder")), mid(W(end, "lHip"), W(end, "rHip")));
      // The hitter's side bend lies along the line to the pitcher: positive toward the catcher.
      set("sideBendContact", Math.atan2(-dot(trunkV, d), dot(trunkV, UP)) * DEG);
      if (load != null && hImg) {
        // In the image: the camera is side-on, so drift toward the pitcher is across the frame.
        // Measured against the back foot, which stays planted, so a moving camera doesn't count.
        const toward = Math.sign(I(land ?? end, k(lead, "Ankle")).x - I(land ?? end, k(back, "Ankle")).x) || 1;
        const head = (f: number) => ({ x: I(f, "nose").x - I(f, k(back, "Ankle")).x, y: I(f, "nose").y - I(f, k(back, "Ankle")).y });
        set("headMovePct", (((head(end).x - head(load).x) * toward) / hImg) * 100);
        set("headDropPct", ((head(end).y - head(load).y) / hImg) * 100);
      }
    }
    set("fdToContactMs", ms(land, end));
    set("loadToContactMs", ms(load, end));
  }
  if (!opts.heightIn) warnings.push("Add the player's height to their profile to see stride in inches and hand speed.");
  const round = (xs: number[], dp = 1) => xs.map((v) => Math.round(v * 10 ** dp) / 10 ** dp);
  return {
    events,
    metrics,
    series: {
      t: track.times.map((x) => Math.round(x)),
      pelvis: round(pelvis),
      trunk: round(trunk),
      separation: round(separation),
      pelvisVel: round(pelvisVel, 0),
      trunkVel: round(trunkVel, 0),
      handSpeed: round(handSpeed, 2),
      leadKnee: round(knee),
    },
    coverage: Math.round(P.coverage * 100) / 100,
    warnings,
  };
}

/** Format a metric for display. */
export function formatBiomech(def: BiomechMetricDef, v: number | null | undefined): string {
  if (v == null) return "–";
  if (def.key === "sequenceOk") return v ? "In order" : "Out of order";
  return `${v.toFixed(def.decimals)}${def.unit === "°" ? "°" : ""}`;
}

// ─── API shapes ───────────────────────────────────────────────────────────────

export const biomechSaveSchema = z.object({
  playerId: z.string().uuid(),
  devVideoId: z.string().uuid().nullish(),
  movement: z.enum(MOVEMENTS),
  side: z.enum(["R", "L"]),
  view: z.enum(["side", "back", "front"]).default("side"),
  recordedOn: z.string().date(),
  title: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(2000).optional(),
  fps: z.number().positive().max(1000),
  track: z.object({
    times: z.array(z.number()).max(1200),
    aspect: z.number().positive().max(10),
    data: z.string().max(400_000),
    /** Where the analysed frames sit in the video file (ms), for drawing over it. */
    videoFromMs: z.number().min(0).optional(),
    videoStepMs: z.number().positive().optional(),
  }),
  /** Events as frame indices. */
  events: z.record(z.string(), z.number().int().min(0).nullable()),
  metrics: z.record(z.string(), z.number().nullable()),
  model: z.string().max(60).default("mediapipe-pose-heavy"),
});
export type BiomechSave = z.infer<typeof biomechSaveSchema>;
