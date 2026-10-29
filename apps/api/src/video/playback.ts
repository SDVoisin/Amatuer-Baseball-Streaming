/**
 * Virtual clips: a clip is a window on the game clock. To play it, we map the window onto each
 * camera's HLS rendition and hand the player a tiny playlist containing only the segments that
 * cover it, plus where inside the first segment the clip starts.
 */
import { and, eq, inArray } from "drizzle-orm";
import { toAssetTime } from "@diamond/shared";
import { signMediaToken } from "../auth.js";
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";
import { SPRITE } from "./storage.js";

export interface ClipSource {
  assetId: string;
  angle: string;
  /** Playlist of just the segments covering the clip. */
  url: string;
  /** Seek here (seconds into the playlist) and stop after durationSec. */
  startOffsetSec: number;
  durationSec: number;
}

type Asset = typeof s.videoAssets.$inferSelect;

/** Processed uploads (once placed on the game clock), and live program feeds while they're still coming in. */
export const isPlayable = (a: Pick<Asset, "status"> & Partial<Pick<Asset, "offsetPending">>) =>
  (a.status === "ready" || a.status === "live") && !a.offsetPending;

/** Find the segment range that covers [startMs, endMs) of an asset. */
export function segmentRange(durations: number[], startMs: number, endMs: number) {
  let t = 0;
  let first = -1;
  let last = -1;
  let firstStart = 0;
  for (let i = 0; i < durations.length; i++) {
    const segStart = t;
    const segEnd = t + durations[i]! * 1000;
    if (first === -1 && segEnd > startMs) {
      first = i;
      firstStart = segStart;
    }
    if (segStart < endMs) last = i;
    t = segEnd;
  }
  if (first === -1 || last < first) return null;
  return { first, last, firstStartMs: firstStart };
}

export function clipPlaylist(durations: number[], first: number, last: number): string {
  const segs = durations.slice(first, last + 1);
  const target = Math.ceil(Math.max(...segs, 1));
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    `#EXT-X-TARGETDURATION:${target}`,
    `#EXT-X-MEDIA-SEQUENCE:${first}`,
    "#EXT-X-PLAYLIST-TYPE:VOD",
  ];
  segs.forEach((d, k) => {
    lines.push(`#EXTINF:${d.toFixed(6)},`, `../hls/seg_${String(first + k).padStart(5, "0")}.ts`);
  });
  lines.push("#EXT-X-ENDLIST", "");
  return lines.join("\n");
}

/** One file's share of a clip: which segments, and where the clip starts in the first one. */
interface Piece {
  asset: Asset;
  first: number;
  last: number;
  startOffsetMs: number;
  lengthMs: number;
}

function piecesFor(clip: { startMs: number; endMs: number }, files: Asset[]): Piece[] {
  const out: Piece[] = [];
  for (const a of [...files].sort((x, y) => x.offsetMs - y.offsetMs)) {
    if (!isPlayable(a) || !a.durationMs || !a.segmentDurations?.length) continue;
    const w = toAssetTime(clip, { offsetMs: a.offsetMs, durationMs: a.durationMs });
    if (!w) continue;
    const r = segmentRange(a.segmentDurations, w.startMs, w.endMs);
    if (!r) continue;
    out.push({ asset: a, first: r.first, last: r.last, startOffsetMs: w.startMs - r.firstStartMs, lengthMs: w.endMs - w.startMs });
  }
  return out;
}

/** Spec for a clip that runs across several files: "<assetId>.<first>-<last>~<assetId>.<first>-<last>". */
const multiSpec = (pieces: Piece[]) => pieces.map((p) => `${p.asset.id}.${p.first}-${p.last}`).join("~");

export function parseMultiSpec(spec: string): { assetId: string; first: number; last: number }[] | null {
  const parts = spec.split("~").map((p) => p.match(/^([0-9a-f-]{36})\.(\d+)-(\d+)$/i));
  if (!parts.length || parts.length > 8 || parts.some((m) => !m)) return null;
  return parts.map((m) => ({ assetId: m![1]!, first: Number(m![2]), last: Number(m![3]) }));
}

/** Playlist that plays segment ranges from several files back to back. */
export function multiFilePlaylist(pieces: { assetId: string; first: number; durations: number[]; segmentUrl: (n: number) => string }[]): string {
  const all = pieces.flatMap((p) => p.durations);
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...all, 1))}`, "#EXT-X-MEDIA-SEQUENCE:0", "#EXT-X-PLAYLIST-TYPE:VOD"];
  pieces.forEach((p, i) => {
    if (i > 0) lines.push("#EXT-X-DISCONTINUITY");
    p.durations.forEach((d, k) => lines.push(`#EXTINF:${d.toFixed(6)},`, p.segmentUrl(p.first + k)));
  });
  lines.push("#EXT-X-ENDLIST", "");
  return lines.join("\n");
}

export function sourcesForClip(
  clip: { startMs: number; endMs: number },
  assets: Asset[],
  mediaBase = "/media",
): ClipSource[] {
  const out: ClipSource[] = [];
  // A camera's recording may be split across several files; play them as one track.
  const byAngle = new Map<string, Asset[]>();
  for (const a of assets) byAngle.set(a.angle, [...(byAngle.get(a.angle) ?? []), a]);
  for (const [angle, files] of byAngle) {
    const pieces = piecesFor(clip, files);
    if (!pieces.length) continue;
    const head = pieces[0]!;
    const url =
      pieces.length === 1
        ? `${mediaBase}/${signMediaToken(head.asset.id)}/${head.asset.id}/clip/${head.first}-${head.last}.m3u8`
        : `${mediaBase}/${signMediaToken(`multi:${multiSpec(pieces)}`)}/multi/${multiSpec(pieces)}.m3u8`;
    out.push({
      assetId: head.asset.id,
      angle,
      url,
      startOffsetSec: head.startOffsetMs / 1000,
      durationSec: pieces.reduce((t, p) => t + p.lengthMs, 0) / 1000,
    });
  }
  // CF angle first: it's the default view for pitch-by-pitch review.
  const order = ["cf", "high_home", "open_1b", "open_3b", "program", "other"];
  return out.sort((x, y) => order.indexOf(x.angle) - order.indexOf(y.angle));
}

/** The parts of each file a clip needs, in order (for rendering MP4s). */
export function clipFileWindows(clip: { startMs: number; endMs: number }, files: Asset[]): { asset: Asset; startMs: number; endMs: number }[] {
  const out: { asset: Asset; startMs: number; endMs: number }[] = [];
  for (const a of [...files].sort((x, y) => x.offsetMs - y.offsetMs)) {
    if (a.status !== "ready" || a.offsetPending || !a.durationMs) continue;
    const w = toAssetTime(clip, { offsetMs: a.offsetMs, durationMs: a.durationMs });
    if (w) out.push({ asset: a, ...w });
  }
  return out;
}

export async function readyAssetsForGames(db: Db, gameIds: string[]): Promise<Map<string, Asset[]>> {
  const map = new Map<string, Asset[]>();
  if (!gameIds.length) return map;
  const rows = await db
    .select()
    .from(s.videoAssets)
    .where(and(inArray(s.videoAssets.gameId, [...new Set(gameIds)]), inArray(s.videoAssets.status, ["ready", "live"])));
  for (const r of rows) if (isPlayable(r)) map.set(r.gameId, [...(map.get(r.gameId) ?? []), r]);
  return map;
}

/** Full-game playback for an asset, plus scrub-sprite info. */
export function fullAssetSource(a: Asset, mediaBase = "/media") {
  const token = signMediaToken(a.id);
  return {
    assetId: a.id,
    angle: a.angle,
    offsetMs: a.offsetMs,
    durationMs: a.durationMs,
    live: a.status === "live",
    url: `${mediaBase}/${token}/${a.id}/hls/index.m3u8`,
    sprites: a.spriteCount
      ? {
          baseUrl: `${mediaBase}/${token}/${a.id}/sprites/`,
          count: a.spriteCount,
          ...SPRITE,
        }
      : null,
  };
}

/**
 * Full-game playback, one track per camera angle. A camera whose recording is split across files
 * plays them back to back as one track (gaps between files are skipped).
 */
export function angleTracks(assets: Asset[], mediaBase = "/media") {
  const byAngle = new Map<string, Asset[]>();
  for (const a of assets) {
    if (!isPlayable(a) || !a.segmentDurations?.length) continue;
    byAngle.set(a.angle, [...(byAngle.get(a.angle) ?? []), a]);
  }
  const order = ["cf", "high_home", "open_1b", "open_3b", "program", "other"];
  return [...byAngle.entries()]
    .sort(([x], [y]) => order.indexOf(x) - order.indexOf(y))
    .map(([angle, files]) => {
      const sorted = [...files].sort((x, y) => x.offsetMs - y.offsetMs);
      // Where each file sits: track time (seconds into this playback) ↔ game clock.
      let at = 0;
      const pieces = sorted.map((a) => {
        const len = a.segmentDurations!.reduce((t, d) => t + d, 0);
        const piece = { trackStartSec: at, lengthSec: len, offsetMs: a.offsetMs };
        at += len;
        return piece;
      });
      if (sorted.length === 1) return { ...fullAssetSource(sorted[0]!, mediaBase), angle, files: 1, pieces };
      const spec = sorted.map((a) => `${a.id}.0-${a.segmentDurations!.length - 1}`).join("~");
      const last = sorted[sorted.length - 1]!;
      return {
        angle,
        files: sorted.length,
        assetId: sorted[0]!.id,
        offsetMs: sorted[0]!.offsetMs,
        durationMs: last.offsetMs + (last.durationMs ?? 0) - sorted[0]!.offsetMs,
        live: false,
        url: `${mediaBase}/${signMediaToken(`multi:${spec}`)}/multi/${spec}.m3u8`,
        sprites: null,
        pieces,
      };
    });
}