/**
 * Thin wrappers around ffmpeg/ffprobe. Everything here runs in the background worker.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { HLS_SEGMENT_SEC, SPRITE, ensureDir } from "./storage.js";

export function run(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => {
      stderr += d;
      if (stderr.length > 20_000) stderr = stderr.slice(-10_000);
    });
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} exited with ${code}: ${stderr.slice(-1500)}`));
    });
  });
}

export interface ProbeResult {
  durationMs: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
}

export async function probe(file: string): Promise<ProbeResult> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file]);
  const info = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: { codec_type: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string }[];
  };
  const video = info.streams?.find((s) => s.codec_type === "video");
  if (!video) throw new Error("No video stream found in the file");
  const [num, den] = (video.avg_frame_rate ?? "0/1").split("/").map(Number);
  const duration = Number(info.format?.duration ?? video.duration ?? 0);
  if (!duration) throw new Error("Could not read the video's duration");
  return {
    durationMs: Math.round(duration * 1000),
    width: video.width ?? null,
    height: video.height ?? null,
    fps: num && den ? Math.round((num / den) * 100) / 100 : null,
    hasAudio: Boolean(info.streams?.some((s) => s.codec_type === "audio")),
  };
}

/**
 * Transcode a master file to a single 720p HLS rendition with 2 s segments and a keyframe every
 * second, so any clip can start within a second of where it should without re-encoding.
 * Returns the segment durations (seconds), in order.
 */
export async function transcodeToHls(input: string, outDir: string, opts: { hasAudio: boolean }): Promise<number[]> {
  await fs.rm(outDir, { recursive: true, force: true });
  await ensureDir(outDir);
  const args = [
    "-y",
    "-i",
    input,
    "-map",
    "0:v:0",
    ...(opts.hasAudio ? ["-map", "0:a:0"] : []),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
    "-vf",
    "scale=-2:'min(720,ih)':flags=bicubic,setsar=1",
    "-force_key_frames",
    "expr:gte(t,n_forced*1)",
    "-sc_threshold",
    "0",
    ...(opts.hasAudio ? ["-c:a", "aac", "-b:a", "128k", "-ac", "2"] : []),
    "-f",
    "hls",
    "-hls_time",
    String(HLS_SEGMENT_SEC),
    "-hls_playlist_type",
    "vod",
    "-hls_segment_filename",
    path.join(outDir, "seg_%05d.ts"),
    path.join(outDir, "index.m3u8"),
  ];
  await run("ffmpeg", args);
  return parseSegmentDurations(await fs.readFile(path.join(outDir, "index.m3u8"), "utf8"));
}

export function parseSegmentDurations(m3u8: string): number[] {
  return [...m3u8.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]));
}

/** Scrub-bar thumbnails: one frame every 2 s, tiled 10x10 per JPEG. */
export async function makeSprites(input: string, outDir: string): Promise<number> {
  await fs.rm(outDir, { recursive: true, force: true });
  await ensureDir(outDir);
  const { width: w, height: h, cols, rows, intervalSec } = SPRITE;
  await run("ffmpeg", [
    "-y",
    "-i",
    input,
    "-vf",
    `fps=1/${intervalSec},scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,tile=${cols}x${rows}`,
    "-q:v",
    "6",
    path.join(outDir, "sprite_%03d.jpg"),
  ]);
  return (await fs.readdir(outDir)).filter((f) => f.endsWith(".jpg")).length;
}

const FONT_CANDIDATES = [
  process.env.FONT_FILE,
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/Library/Fonts/Arial Bold.ttf",
  "C:/Windows/Fonts/arialbd.ttf",
].filter((f): f is string => Boolean(f));

export const fontFile = (): string | null => FONT_CANDIDATES.find((f) => existsSync(f)) ?? null;

/** Escape a path for use inside an ffmpeg filter argument. */
const filterPath = (p: string) => p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");

export interface RenderSegment {
  input: string;
  hasAudio: boolean;
  startSec: number;
  durationSec: number;
  /**
   * Seek by decoding from the start of the input (exact, by frame position) instead of by
   * timestamp. Used for HLS inputs, whose timestamps don't start at 0.
   */
  exactSeek?: boolean;
  /** Optional caption burned into the lower-left corner. */
  label?: string;
}

export interface TitleCard {
  lines: string[];
  durationSec: number;
}

const OUT = { w: 1280, h: 720, fps: 30 } as const;

/**
 * Render a list of clips (and an optional title card) into one MP4.
 * Each piece is normalized to 1280x720 / 30 fps / stereo AAC, then joined without re-encoding.
 */
export async function renderMp4(segments: RenderSegment[], out: string, workDir: string, title?: TitleCard) {
  await fs.rm(workDir, { recursive: true, force: true });
  await ensureDir(workDir);
  await ensureDir(path.dirname(out));
  const font = fontFile();
  const parts: string[] = [];
  const videoEncode = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-r", String(OUT.fps)];
  const audioEncode = ["-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"];

  if (title && font) {
    const filters: string[] = [];
    for (let i = 0; i < title.lines.length; i++) {
      const tf = path.join(workDir, `title_${i}.txt`);
      await fs.writeFile(tf, title.lines[i] ?? "");
      const size = i === 0 ? 64 : 36;
      const y = i === 0 ? "h*0.30" : `h*0.30+${90 + (i - 1) * 56}`;
      filters.push(
        `drawtext=fontfile='${filterPath(font)}':textfile='${filterPath(tf)}':fontcolor=white:fontsize=${size}:x=(w-text_w)/2:y=${y}`,
      );
    }
    const titleOut = path.join(workDir, "part_title.mp4");
    await run("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=0x0b1f33:s=${OUT.w}x${OUT.h}:d=${title.durationSec}:r=${OUT.fps}`,
      "-f",
      "lavfi",
      "-i",
      "anullsrc=channel_layout=stereo:sample_rate=48000",
      "-vf",
      filters.join(","),
      "-shortest",
      ...videoEncode,
      ...audioEncode,
      titleOut,
    ]);
    parts.push(titleOut);
  }

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const partOut = path.join(workDir, `part_${String(i).padStart(4, "0")}.mp4`);
    const vf = [
      `scale=${OUT.w}:${OUT.h}:force_original_aspect_ratio=decrease`,
      `pad=${OUT.w}:${OUT.h}:(ow-iw)/2:(oh-ih)/2`,
      "setsar=1",
    ];
    if (seg.label && font) {
      const tf = path.join(workDir, `label_${i}.txt`);
      await fs.writeFile(tf, seg.label);
      vf.push(
        `drawtext=fontfile='${filterPath(font)}':textfile='${filterPath(tf)}':fontcolor=white:fontsize=28:box=1:boxcolor=black@0.55:boxborderw=12:x=32:y=h-text_h-40`,
      );
    }
    const seek = ["-ss", seg.startSec.toFixed(3)];
    await run("ffmpeg", [
      "-y",
      ...(seg.exactSeek ? ["-allowed_extensions", "ALL"] : seek),
      "-i",
      seg.input,
      ...(seg.hasAudio ? [] : ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000"]),
      ...(seg.exactSeek ? seek : []),
      "-t",
      seg.durationSec.toFixed(3),
      "-map",
      "0:v:0",
      "-map",
      seg.hasAudio ? "0:a:0" : "1:a:0",
      "-vf",
      vf.join(","),
      ...videoEncode,
      ...audioEncode,
      "-shortest",
      partOut,
    ]);
    parts.push(partOut);
  }

  const list = path.join(workDir, "list.txt");
  await fs.writeFile(list, parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"));
  await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", out]);
  await fs.rm(workDir, { recursive: true, force: true });
}
