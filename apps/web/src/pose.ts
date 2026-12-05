/**
 * Body tracking for biomechanics: Google MediaPipe Pose Landmarker (heavy model) running in the
 * browser on the GPU where it can, stepping through a video frame by frame. Video never leaves the
 * device for this. The runtime and model are served from /pose (see scripts/copy-pose.mjs), with
 * Google's copy of the model as a fallback.
 */
import type { PoseLandmarker } from "@mediapipe/tasks-vision";
import { N_POINTS, POSE_POINTS, type PoseTrack, type Vec2, type Vec3 } from "@diamond/shared";

const LOCAL_MODEL = "/pose/pose_landmarker_heavy.task";
const REMOTE_MODEL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task";
export const POSE_MODEL = "mediapipe-pose-heavy-f16-v1";

let ready: Promise<PoseLandmarker> | null = null;

/** Load (once) the tracker. Downloads about 45 MB the first time; the browser caches it after. */
export function loadPose(): Promise<PoseLandmarker> {
  ready ??= (async () => {
    const { FilesetResolver, PoseLandmarker } = await import("@mediapipe/tasks-vision");
    const files = await FilesetResolver.forVisionTasks("/pose/wasm");
    // This server's copy, unless the build couldn't fetch it (then the app's own page comes back).
    const head = await fetch(LOCAL_MODEL, { method: "HEAD" }).catch(() => null);
    const model = head?.ok && !(head.headers.get("content-type") ?? "").includes("text/html") ? LOCAL_MODEL : REMOTE_MODEL;
    const make = (delegate: "GPU" | "CPU") =>
      PoseLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: model, delegate },
        runningMode: "VIDEO",
        // Two, so the athlete can be told apart from a catcher or coach in the frame.
        numPoses: 2,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    try {
      return await make("GPU");
    } catch {
      return await make("CPU");
    }
  })();
  ready.catch(() => {
    ready = null;
  });
  return ready;
}

/** Wait until the video shows the frame at t seconds. */
function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const onSeeked = () => {
      v.removeEventListener("seeked", onSeeked);
      // Wait for the frame to be painted where the browser can tell us; otherwise carry on.
      const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
      if (rvfc) {
        rvfc.call(v, finish);
        setTimeout(finish, 150);
      } else finish();
    };
    v.addEventListener("seeked", onSeeked);
    v.currentTime = t;
  });
}

/**
 * Frames per second of a video file, from the frames the browser shows while it plays briefly.
 * Falls back to 30 where the browser can't report frames.
 */
export async function measureFps(v: HTMLVideoElement): Promise<number> {
  const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number }).requestVideoFrameCallback;
  if (!rvfc) return 30;
  const times: number[] = [];
  const start = v.currentTime;
  v.muted = true;
  await new Promise<void>((resolve) => {
    const tick = (_: number, meta: { mediaTime: number }) => {
      times.push(meta.mediaTime);
      if (times.length < 24) rvfc.call(v, tick);
      else resolve();
    };
    rvfc.call(v, tick);
    v.playbackRate = 0.25;
    void v.play().catch(() => resolve());
    setTimeout(resolve, 4000);
  });
  v.pause();
  v.playbackRate = 1;
  await seek(v, start);
  const d = times
    .slice(1)
    .map((t, i) => t - times[i]!)
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  if (!d.length) return 30;
  const fps = 1 / d[Math.floor(d.length / 2)]!;
  // Snap to the usual rates.
  const common = [24, 25, 30, 50, 60, 100, 120, 240, 480, 960];
  const near = common.find((c) => Math.abs(c - fps) / c < 0.06);
  return near ?? Math.round(fps);
}

export interface TrackOptions {
  /** Part of the video to analyse, in seconds of the file. */
  from: number;
  to: number;
  /** Frames per second in the file. */
  fileFps: number;
  /** Frames per second it was filmed at (higher than fileFps when the file plays in slow motion). */
  captureFps: number;
  /** Analyse at most this many frames; longer clips skip frames evenly. */
  maxFrames?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface Tracked {
  track: PoseTrack;
  /** Frames per second of the analysed frames, in real time. */
  fps: number;
  /** Where the analysed frames sit in the file, for drawing over the video. */
  videoFromMs: number;
  videoStepMs: number;
}

/** Track the athlete through part of a video. */
export async function trackPose(v: HTMLVideoElement, o: TrackOptions): Promise<Tracked> {
  const lm = await loadPose();
  const fileFrame = 1 / o.fileFps;
  const total = Math.max(1, Math.floor((o.to - o.from) / fileFrame));
  const step = Math.max(1, Math.ceil(total / (o.maxFrames ?? 600)));
  const n = Math.floor(total / step);
  const times: number[] = [];
  const img: Vec2[][] = [];
  const world: Vec3[][] = [];
  let prev: { x: number; y: number } | null = null;
  const aspect = (v.videoWidth || 16) / (v.videoHeight || 9);
  const missing = () => ({ img: POSE_POINTS.map(() => ({ x: NaN, y: NaN })), world: POSE_POINTS.map(() => ({ x: NaN, y: NaN, z: NaN })) });
  for (let i = 0; i < n; i++) {
    if (o.signal?.aborted) throw new DOMException("Stopped", "AbortError");
    // The middle of each frame, so rounding never lands on the one before.
    const t = o.from + (i * step + 0.5) * fileFrame;
    await seek(v, t);
    const r = lm.detectForVideo(v, Math.round(t * 1000) + i);
    // Follow the same person: nearest the last frame's hips, or the tallest at the start.
    let pick = -1;
    let best = Infinity;
    r.landmarks.forEach((pose, k) => {
      const hip = { x: (pose[23]!.x + pose[24]!.x) / 2, y: (pose[23]!.y + pose[24]!.y) / 2 };
      const score = prev ? Math.hypot(hip.x - prev.x, hip.y - prev.y) : -(Math.max(pose[27]!.y, pose[28]!.y) - pose[0]!.y);
      if (score < best) {
        best = score;
        pick = k;
      }
    });
    times.push(((i * step) / o.captureFps) * 1000);
    if (pick < 0 || !r.worldLandmarks[pick]) {
      const m = missing();
      img.push(m.img);
      world.push(m.world);
    } else {
      const pose = r.landmarks[pick]!;
      const w = r.worldLandmarks[pick]!;
      prev = { x: (pose[23]!.x + pose[24]!.x) / 2, y: (pose[23]!.y + pose[24]!.y) / 2 };
      // Points the model marks as almost surely not there count as missing.
      img.push(POSE_POINTS.map((p) => ((pose[p.mp]!.visibility ?? 1) < 0.05 ? { x: NaN, y: NaN } : { x: pose[p.mp]!.x, y: pose[p.mp]!.y })));
      world.push(POSE_POINTS.map((p) => ({ x: w[p.mp]!.x, y: w[p.mp]!.y, z: w[p.mp]!.z })));
    }
    o.onProgress?.(i + 1, n);
    // Let the page breathe between frames.
    if (i % 4 === 3) await new Promise((res) => setTimeout(res, 0));
  }
  if (img.length && img[0]!.length !== N_POINTS) throw new Error("Unexpected landmark count");
  return { track: { times, aspect, img, world }, fps: o.captureFps / step, videoFromMs: (o.from + 0.5 * fileFrame) * 1000, videoStepMs: step * fileFrame * 1000 };
}
