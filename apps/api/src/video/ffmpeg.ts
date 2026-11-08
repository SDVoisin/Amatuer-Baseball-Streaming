/**
 * Thin wrappers around ffmpeg/ffprobe. Everything here runs in the background worker.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { PITCH_COLORS } from "@diamond/shared";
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
  /** Side-by-side layout: the video beside a strike-zone chart that fills in pitch by pitch. */
  chart?: PitchChart;
}

export interface PitchChart {
  /** The batter's name. */
  title: string;
  /** "vs pitcher · inning · date" and so on. */
  subtitle: string;
  pitches: {
    /** Strike-zone coordinates (x -1..1 plate edges, y 0..1 zone bottom..top); null when not charted. */
    x: number | null;
    y: number | null;
    /** Short pitch type, e.g. FB. */
    type: string | null;
    velo: number | null;
    result: string;
    count: string;
    /** Seconds into this piece of video when the pitch appears on the chart. */
    atSec: number;
  }[];
  outcome?: { text: string; atSec: number };
}

export interface TitleCard {
  lines: string[];
  durationSec: number;
}

const OUT = { w: 1280, h: 720, fps: 30 } as const;

/**
 * The side-by-side layout on a 1280x720 frame: video 960x540 top left, the strike zone and a
 * pitch-by-pitch list down the right, and the batter, matchup and result along the bottom.
 * Drawn entirely with ffmpeg filters (boxes, text, and discs made with geq), so no image library
 * is needed. Returns the extra lavfi inputs and a filter graph ending in [outv].
 */
const CHROME = "0x0E0E10"; // the app's black
const VIDEO = { w: 960, h: 540 };
// Zone view (same window as the app's strike zone): x -1.7..1.7, y -0.55..1.55.
const ZV = { x0: 970, w: 300, top: 64, sy: 150 };
const zx = (x: number) => ZV.x0 + ((Math.max(-1.7, Math.min(1.7, x)) + 1.7) / 3.4) * ZV.w;
const zy = (y: number) => ZV.top + (1.55 - Math.max(-0.55, Math.min(1.55, y))) * ZV.sy;
const DISC = 28;
const LIST = { top: 404, row: 28, max: 11 };
const hex = (c: string) => `0x${c.replace("#", "")}`;
const rgb = (c: string) => {
  const n = Number.parseInt(c.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
};

async function chartGraph(
  chart: PitchChart,
  font: string,
  workDir: string,
  tag: string,
  firstInput: number,
  colorOf: (type: string | null) => string,
  /** Seconds to cut from the start of the input inside the graph (inputs that can't be seeked by timestamp). */
  trimSec: number,
  hasAudio: boolean,
) {
  const ff = filterPath(font);
  let files = 0;
  const text = async (s: string, opts: string, enableAt?: number) => {
    const f = path.join(workDir, `${tag}_t${files++}.txt`);
    await fs.writeFile(f, s);
    return `drawtext=fontfile='${ff}':textfile='${filterPath(f)}':expansion=none:${opts}${enableAt !== undefined ? `:enable='gte(t,${enableAt.toFixed(2)})'` : ""}`;
  };
  const inputs: string[] = ["-f", "lavfi", "-i", `color=c=${CHROME}:s=${OUT.w}x${OUT.h}:r=${OUT.fps}`];
  const colors = [...new Set(chart.pitches.filter((p) => p.x !== null && p.y !== null).map((p) => colorOf(p.type)))];
  for (const c of colors) {
    const [r, g, b] = rgb(c);
    const m = (DISC - 1) / 2;
    inputs.push("-f", "lavfi", "-i", `color=c=black:s=${DISC}x${DISC}:r=${OUT.fps},format=rgba,geq=r=${r}:g=${g}:b=${b}:a='255*lte(hypot(X-${m},Y-${m}),${m})'`);
  }
  const bg = firstInput;
  const steps: string[] = [];
  // Static frame: zone window, zone, thirds, plate, headings.
  const [z0, z1] = [zx(-1), zx(1)];
  const [zt, zb] = [zy(1), zy(0)];
  const box = (x: number, y: number, w: number, h: number, color: string, t = "fill") =>
    `drawbox=x=${Math.round(x)}:y=${Math.round(y)}:w=${Math.round(w)}:h=${Math.round(h)}:color=${color}:t=${t}`;
  const statics = [
    box(ZV.x0, ZV.top, ZV.w, 2.1 * ZV.sy, "0xe8ebef"),
    box(z0, zt, z1 - z0, zb - zt, "white"),
    box(z0 + (z1 - z0) / 3, zt, 1, zb - zt, "0xb4bcc8"),
    box(z0 + (2 * (z1 - z0)) / 3, zt, 1, zb - zt, "0xb4bcc8"),
    box(z0, zt + (zb - zt) / 3, z1 - z0, 1, "0xb4bcc8"),
    box(z0, zt + (2 * (zb - zt)) / 3, z1 - z0, 1, "0xb4bcc8"),
    box(z0, zt, z1 - z0, zb - zt, "0x1f252d", "3"),
    box(z0 + 8, zy(-0.42), z1 - z0 - 16, 8, "0xd5d9e0"),
    await text("Pitch chart", "fontcolor=white:fontsize=22:x=976:y=22"),
    await text("Catcher's view", "fontcolor=0xb9c2d0:fontsize=14:x=1270-text_w:y=28"),
    await text(chart.title, "fontcolor=white:fontsize=40:x=32:y=566"),
    await text(chart.subtitle, "fontcolor=0xb9c2d0:fontsize=22:x=32:y=620"),
  ];
  steps.push(`[${bg}:v]${statics.join(",")}[s0]`);
  let cur = "s0";
  const discUses = new Map<string, string[]>();
  chart.pitches.forEach((p, i) => {
    if (p.x === null || p.y === null) return;
    const c = colorOf(p.type);
    discUses.set(c, [...(discUses.get(c) ?? []), `d${i}`]);
  });
  for (const [ci, c] of colors.entries()) {
    const uses = discUses.get(c)!;
    steps.push(`[${firstInput + 1 + ci}:v]${uses.length > 1 ? `split=${uses.length}` : "null"}${uses.map((u) => `[${u}]`).join("")}`);
  }
  for (const [i, p] of chart.pitches.entries()) {
    const at = Math.max(0, p.atSec);
    const color = colorOf(p.type);
    const parts: string[] = [];
    if (p.x !== null && p.y !== null) {
      const [px, py] = [zx(p.x), zy(p.y)];
      steps.push(`[${cur}][d${i}]overlay=x=${Math.round(px - DISC / 2)}:y=${Math.round(py - DISC / 2)}:enable='gte(t,${at.toFixed(2)})'[o${i}]`);
      cur = `o${i}`;
      parts.push(await text(String(i + 1), `fontcolor=white:fontsize=15:x=${Math.round(px)}-text_w/2:y=${Math.round(py)}-text_h/2`, at));
    }
    if (i < LIST.max) {
      const y = LIST.top + i * LIST.row;
      const line = [p.count, p.type ?? "", p.velo ? String(Math.round(p.velo)) : "", p.result].filter(Boolean).join("   ");
      parts.push(await text(String(i + 1), `fontcolor=${hex(color)}:fontsize=18:x=978:y=${y}`, at));
      parts.push(await text(line, `fontcolor=white:fontsize=17:x=1006:y=${y + 1}`, at));
    }
    if (parts.length) {
      steps.push(`[${cur}]${parts.join(",")}[p${i}]`);
      cur = `p${i}`;
    }
  }
  if (chart.outcome) {
    steps.push(`[${cur}]${await text(chart.outcome.text, `fontcolor=white:fontsize=26:box=1:boxcolor=0xD31729:boxborderw=10:x=42:y=668`, Math.max(0, chart.outcome.atSec))}[oc]`);
    cur = "oc";
  }
  // Start the video's clock at 0 so it lines up with the chart's, cutting the lead-in if asked.
  const trim = trimSec > 0 ? `trim=start=${trimSec.toFixed(3)},setpts=PTS-STARTPTS,` : "";
  steps.push(
    `[0:v]setpts=PTS-STARTPTS,${trim}scale=${VIDEO.w}:${VIDEO.h}:force_original_aspect_ratio=decrease,pad=${VIDEO.w}:${VIDEO.h}:(ow-iw)/2:(oh-ih)/2,setsar=1[vid]`,
    `[${cur}][vid]overlay=0:0:shortest=1,format=yuv420p[outv]`,
  );
  if (hasAudio) steps.push(`[0:a]asetpts=PTS-STARTPTS${trimSec > 0 ? `,atrim=start=${trimSec.toFixed(3)},asetpts=PTS-STARTPTS` : ""}[outa]`);
  return { inputs, graph: steps.join(";") };
}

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
      `color=c=0x0e0e10:s=${OUT.w}x${OUT.h}:d=${title.durationSec}:r=${OUT.fps}`,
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
    if (seg.chart && font) {
      const colorOf = (type: string | null) => (type && PITCH_COLORS[type]) || "#7a7f87";
      const first = seg.hasAudio ? 1 : 2;
      // HLS pieces are cut inside the graph (by frame position); files are seeked on input.
      const { inputs, graph } = await chartGraph(seg.chart, font, workDir, `c${i}`, first, colorOf, seg.exactSeek ? seg.startSec : 0, seg.hasAudio);
      await run("ffmpeg", [
        "-y",
        ...(seg.exactSeek ? ["-allowed_extensions", "ALL"] : seek),
        "-i",
        seg.input,
        ...(seg.hasAudio ? [] : ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000"]),
        ...inputs,
        "-t",
        seg.durationSec.toFixed(3),
        "-filter_complex",
        graph,
        "-map",
        "[outv]",
        "-map",
        seg.hasAudio ? "[outa]" : "1:a:0",
        ...videoEncode,
        ...audioEncode,
        "-shortest",
        partOut,
      ]);
      parts.push(partOut);
      continue;
    }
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
