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

/** Processed uploads, and live program feeds while they're still coming in. */
export const isPlayable = (a: Pick<Asset, "status">) => a.status === "ready" || a.status === "live";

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

export function sourcesForClip(
  clip: { startMs: number; endMs: number },
  assets: Asset[],
  mediaBase = "/media",
): ClipSource[] {
  const out: ClipSource[] = [];
  for (const a of assets) {
    if (!isPlayable(a) || !a.durationMs || !a.segmentDurations?.length) continue;
    const w = toAssetTime(clip, { offsetMs: a.offsetMs, durationMs: a.durationMs });
    if (!w) continue;
    const r = segmentRange(a.segmentDurations, w.startMs, w.endMs);
    if (!r) continue;
    const token = signMediaToken(a.id);
    out.push({
      assetId: a.id,
      angle: a.angle,
      url: `${mediaBase}/${token}/${a.id}/clip/${r.first}-${r.last}.m3u8`,
      startOffsetSec: (w.startMs - r.firstStartMs) / 1000,
      durationSec: (w.endMs - w.startMs) / 1000,
    });
  }
  // CF angle first: it's the default view for pitch-by-pitch review.
  const order = ["cf", "high_home", "open_1b", "open_3b", "program", "other"];
  return out.sort((x, y) => order.indexOf(x.angle) - order.indexOf(y.angle));
}

export async function readyAssetsForGames(db: Db, gameIds: string[]): Promise<Map<string, Asset[]>> {
  const map = new Map<string, Asset[]>();
  if (!gameIds.length) return map;
  const rows = await db
    .select()
    .from(s.videoAssets)
    .where(and(inArray(s.videoAssets.gameId, [...new Set(gameIds)]), inArray(s.videoAssets.status, ["ready", "live"])));
  for (const r of rows) map.set(r.gameId, [...(map.get(r.gameId) ?? []), r]);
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
