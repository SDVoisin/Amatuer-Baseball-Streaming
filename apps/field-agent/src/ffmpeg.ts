/** FFmpeg helpers for the field server. */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";

export const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
export const FFPROBE = process.env.FFPROBE_PATH ?? FFMPEG.replace(/ffmpeg(\.exe)?$/i, (_m, exe) => `ffprobe${exe ?? ""}`);

export function run(args: string[], timeoutMs = 60_000, bin = FFMPEG): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => {
      stderr += d;
      if (stderr.length > 50_000) stderr = stderr.slice(-25_000);
    });
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", () => resolve({ stdout, stderr: stderr + "\nffmpeg could not start", code: -1 }));
    p.on("close", (code) => {
      clearTimeout(t);
      resolve({ stdout, stderr, code });
    });
  });
}

export interface LongRunning {
  proc: ChildProcess;
  /** Last ~20 KB of FFmpeg's log. */
  log: () => string;
  exited: Promise<number | null>;
  /** Ask FFmpeg to finish cleanly (writes trailers and the end of playlists). */
  quit: (graceMs?: number) => Promise<void>;
}

export function spawnLong(args: string[], onLine?: (line: string) => void): LongRunning {
  const proc = spawn(FFMPEG, args, { stdio: ["pipe", "ignore", "pipe"] });
  let log = "";
  let partial = "";
  proc.stderr!.on("data", (d: Buffer) => {
    const s = d.toString();
    log += s;
    if (log.length > 40_000) log = log.slice(-20_000);
    if (onLine) {
      partial += s;
      const lines = partial.split(/\r|\n/);
      partial = lines.pop() ?? "";
      for (const l of lines) if (l) onLine(l);
    }
  });
  const exited = new Promise<number | null>((resolve) => {
    proc.on("close", (code) => resolve(code));
    proc.on("error", () => resolve(-1));
  });
  return {
    proc,
    log: () => log,
    exited,
    quit: async (graceMs = 8000) => {
      if (proc.exitCode !== null) return;
      try {
        proc.stdin?.write("q");
        proc.stdin?.end();
      } catch {
        /* already gone */
      }
      const t = setTimeout(() => proc.kill("SIGINT"), graceMs);
      const t2 = setTimeout(() => proc.kill("SIGKILL"), graceMs * 2);
      await exited;
      clearTimeout(t);
      clearTimeout(t2);
    },
  };
}

export async function ffmpegInfo(): Promise<{ version: string | null; zmq: boolean }> {
  const v = await run(["-hide_banner", "-version"], 10_000);
  const f = await run(["-hide_banner", "-filters"], 10_000);
  return {
    version: v.stdout.match(/ffmpeg version (\S+)/)?.[1] ?? null,
    zmq: /\szmq\s/.test(f.stdout) && /\sstreamselect\s/.test(f.stdout),
  };
}

const FONT_CANDIDATES = [
  process.env.FONT_FILE,
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/Library/Fonts/Arial Bold.ttf",
  "C:/Windows/Fonts/arialbd.ttf",
].filter((f): f is string => Boolean(f));
export const fontFile = () => FONT_CANDIDATES.find((f) => existsSync(f)) ?? null;

/** Escape a value for use inside a single-quoted FFmpeg filter option. */
export const fq = (s: string) => `'${s.replace(/\\/g, "/").replace(/'/g, "'\\''").replace(/:/g, "\\:")}'`;

/** Parse "mean_volume: -23.4 dB" / "max_volume" from a volumedetect run. */
export function parseVolume(stderr: string): { mean: number | null; peak: number | null } {
  const mean = stderr.match(/mean_volume:\s*(-?[\d.]+|-inf) dB/)?.[1];
  const peak = stderr.match(/max_volume:\s*(-?[\d.]+|-inf) dB/)?.[1];
  const num = (v: string | undefined) => (v === undefined ? null : v === "-inf" ? -91 : Number(v));
  return { mean: num(mean), peak: num(peak) };
}

/** Segments listed in an HLS playlist, in order, with durations. */
export function playlistSegments(m3u8: string): { file: string; duration: number }[] {
  const out: { file: string; duration: number }[] = [];
  const lines = m3u8.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/^#EXTINF:([\d.]+)/);
    if (m && lines[i + 1] && !lines[i + 1]!.startsWith("#")) out.push({ file: lines[i + 1]!.trim(), duration: Number(m[1]) });
  }
  return out;
}

export function buildEventPlaylist(segs: { file: string; duration: number }[], ended: boolean): string {
  const target = Math.ceil(Math.max(2, ...segs.map((s) => s.duration)));
  return [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    `#EXT-X-TARGETDURATION:${target}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:EVENT",
    ...segs.flatMap((s) => [`#EXTINF:${s.duration.toFixed(6)},`, s.file]),
    ...(ended ? ["#EXT-X-ENDLIST"] : []),
    "",
  ].join("\n");
}

/** Presentation time (seconds) of the first video frame in a media file. */
export async function firstFramePts(file: string): Promise<number | null> {
  const r = await run(["-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#1", "-show_entries", "frame=pts_time", "-of", "csv=p=0", file], 15_000, FFPROBE);
  const v = Number.parseFloat(r.stdout.trim().split(/[\n,]/)[0] ?? "");
  return Number.isFinite(v) ? v : null;
}
