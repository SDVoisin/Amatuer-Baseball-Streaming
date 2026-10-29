/**
 * Background job handlers: transcode an uploaded game file, and render MP4 clips/reels.
 */
import path from "node:path";
import { asc, eq } from "drizzle-orm";
import { type BattingLine, type PitchingLine, addBatting, addPitching, battingRates, emptyBattingLine, emptyPitchingLine, formatAvg, formatIp } from "@diamond/shared";
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";
import type { JobHandler } from "../jobs.js";
import { type RenderSegment, type TitleCard, makeSprites, probe, renderMp4, transcodeToHls } from "./ffmpeg.js";
import { clipFileWindows } from "./playback.js";
import { placeFollowers } from "./placement.js";
import { paths } from "./storage.js";

export const transcodeAsset: JobHandler = async (db, payload) => {
  const assetId = String(payload.assetId);
  const [asset] = await db.select().from(s.videoAssets).where(eq(s.videoAssets.id, assetId));
  if (!asset) return;
  const master = paths.master(asset.id, asset.originalFilename);
  try {
    await db.update(s.videoAssets).set({ status: "processing", error: null }).where(eq(s.videoAssets.id, assetId));
    const info = await probe(master);
    await db
      .update(s.videoAssets)
      .set({ durationMs: info.durationMs, width: info.width, height: info.height, fps: info.fps, hasAudio: info.hasAudio })
      .where(eq(s.videoAssets.id, assetId));
    const segmentDurations = await transcodeToHls(master, paths.hlsDir(assetId), { hasAudio: info.hasAudio });
    const spriteCount = await makeSprites(master, paths.spritesDir(assetId));
    await db
      .update(s.videoAssets)
      .set({ status: "ready", segmentDurations, spriteCount })
      .where(eq(s.videoAssets.id, assetId));
    await placeFollowers(db, assetId);
  } catch (err) {
    await db
      .update(s.videoAssets)
      .set({ status: "failed", error: err instanceof Error ? err.message.slice(0, 2000) : String(err) })
      .where(eq(s.videoAssets.id, assetId));
    throw err;
  }
};

const ANGLE_FALLBACK = ["cf", "high_home", "open_1b", "open_3b", "program", "other"];

async function reelTitleCard(db: Db, playerId: string): Promise<TitleCard | undefined> {
  const [p] = await db.select().from(s.players).where(eq(s.players.id, playerId));
  if (!p) return undefined;
  const bat = await db.select({ line: s.playerGameBatting.line }).from(s.playerGameBatting).where(eq(s.playerGameBatting.playerId, playerId));
  const pit = await db.select({ line: s.playerGamePitching.line }).from(s.playerGamePitching).where(eq(s.playerGamePitching.playerId, playerId));
  const b = bat.reduce<BattingLine>((acc, r) => addBatting(acc, r.line), emptyBattingLine());
  const pl = pit.reduce<PitchingLine>((acc, r) => addPitching(acc, r.line), emptyPitchingLine());
  const lines = [`${p.firstName} ${p.lastName}`];
  const meta = [
    p.gradYear && `Class of ${p.gradYear}`,
    p.primaryPosition,
    p.bats && p.throws && `B/T ${p.bats}/${p.throws}`,
  ].filter(Boolean);
  if (meta.length) lines.push(meta.join("  ·  "));
  const body = [p.heightIn && `${Math.floor(p.heightIn / 12)}'${p.heightIn % 12}"`, p.weightLb && `${p.weightLb} lb`, p.externalShareApproved && p.school].filter(Boolean);
  if (body.length) lines.push(body.join("  ·  "));
  if (b.PA > 0) {
    const r = battingRates(b);
    lines.push(`${formatAvg(r.AVG)} AVG  ·  ${formatAvg(r.OBP)} OBP  ·  ${formatAvg(r.SLG)} SLG  ·  ${b.HR} HR  (${b.PA} PA)`);
  }
  if (pl.outs > 0) lines.push(`${formatIp(pl.outs)} IP  ·  ${pl.SO} K  ·  ${pl.BB} BB`);
  return { lines, durationSec: 4 };
}

export const renderJob: JobHandler = async (db, payload) => {
  const renderId = String(payload.renderId);
  const [render] = await db.select().from(s.renders).where(eq(s.renders.id, renderId));
  if (!render) return;
  await db.update(s.renders).set({ status: "running", error: null }).where(eq(s.renders.id, renderId));
  try {
    const items: { clip: typeof s.clips.$inferSelect; angle: string | null }[] = [];
    let title: TitleCard | undefined;
    if (render.playlistId) {
      const [pl] = await db.select().from(s.playlists).where(eq(s.playlists.id, render.playlistId));
      const rows = await db
        .select({ clip: s.clips, angle: s.playlistItems.angle })
        .from(s.playlistItems)
        .innerJoin(s.clips, eq(s.clips.id, s.playlistItems.clipId))
        .where(eq(s.playlistItems.playlistId, render.playlistId))
        .orderBy(asc(s.playlistItems.position));
      items.push(...rows);
      if (pl?.kind === "reel" && pl.playerId) title = await reelTitleCard(db, pl.playerId);
    } else if (render.clipId) {
      const [clip] = await db.select().from(s.clips).where(eq(s.clips.id, render.clipId));
      if (clip) items.push({ clip, angle: null });
    }
    if (!items.length) throw new Error("Nothing to render");

    const assetsByGame = new Map<string, (typeof s.videoAssets.$inferSelect)[]>();
    const segments: RenderSegment[] = [];
    for (const { clip, angle } of items) {
      let assets = assetsByGame.get(clip.gameId);
      if (!assets) {
        assets = (await db.select().from(s.videoAssets).where(eq(s.videoAssets.gameId, clip.gameId))).filter((a) => a.status === "ready");
        assetsByGame.set(clip.gameId, assets);
      }
      // The wanted angle if it has video for this clip, else the next angle that does. A camera's
      // recording may be split across files, so a clip can take a piece from each.
      const wanted = [angle ?? render.angle, ...ANGLE_FALLBACK];
      const windows = wanted.map((w) => clipFileWindows(clip, assets.filter((a) => a.angle === w))).find((x) => x.length) ?? [];
      windows.forEach((w, i) =>
        segments.push({
          // A live-recorded program feed only exists as HLS; uploads keep their full-quality master.
          input: w.asset.source === "live" ? path.join(paths.hlsDir(w.asset.id), "index.m3u8") : paths.master(w.asset.id, w.asset.originalFilename),
          hasAudio: w.asset.hasAudio ?? w.asset.source === "live",
          startSec: w.startMs / 1000,
          durationSec: (w.endMs - w.startMs) / 1000,
          label: i === 0 ? clip.title : undefined,
        }),
      );
    }
    if (!segments.length) throw new Error("None of the clips have video for that angle yet");
    const out = paths.render(renderId);
    await renderMp4(segments, out, path.join(paths.tmpDir(), renderId), title);
    const total = segments.reduce((acc, x) => acc + x.durationSec, 0) + (title?.durationSec ?? 0);
    await db.update(s.renders).set({ status: "done", durationMs: Math.round(total * 1000) }).where(eq(s.renders.id, renderId));
  } catch (err) {
    await db
      .update(s.renders)
      .set({ status: "failed", error: err instanceof Error ? err.message.slice(0, 2000) : String(err) })
      .where(eq(s.renders.id, renderId));
    throw err;
  }
};

export const jobHandlers = { transcode_asset: transcodeAsset, render: renderJob };
