/**
 * Recordings split across several files. Camcorders cut a long recording into files of a few GB
 * (AVCHD: about 47 minutes at 1080p). Each file after the first "follows" the one before it, and
 * is placed on the game clock where that file ends, as soon as that file has been processed.
 */
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";

type Asset = typeof s.videoAssets.$inferSelect;

/** Length of a file's playable timeline: what playback actually steps through. */
export function timelineMs(a: Pick<Asset, "segmentDurations" | "durationMs">): number | null {
  if (a.segmentDurations?.length) return Math.round(a.segmentDurations.reduce((t, d) => t + d, 0) * 1000);
  return a.durationMs ?? null;
}

/** Where a file that follows `prev` starts, or null while `prev` isn't placed and processed yet. */
export function followOnOffset(prev: Pick<Asset, "status" | "offsetPending" | "offsetMs" | "segmentDurations" | "durationMs">): number | null {
  if (prev.status !== "ready" || prev.offsetPending) return null;
  const len = timelineMs(prev);
  return len == null ? null : prev.offsetMs + len;
}

/** Place every file down the chain after `assetId` (call when a file is processed or moved). */
export async function placeFollowers(db: Db, assetId: string): Promise<void> {
  const queue = [assetId];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue; // guard against a cycle
    seen.add(id);
    const [prev] = await db.select().from(s.videoAssets).where(eq(s.videoAssets.id, id));
    if (!prev) continue;
    const at = followOnOffset(prev);
    if (at == null) continue;
    const followers = await db
      .update(s.videoAssets)
      .set({ offsetMs: at, offsetPending: false })
      .where(eq(s.videoAssets.followsAssetId, id))
      .returning({ id: s.videoAssets.id });
    queue.push(...followers.map((f) => f.id));
  }
}
