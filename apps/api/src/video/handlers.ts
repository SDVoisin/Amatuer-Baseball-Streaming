/**
 * Background job handlers: transcode an uploaded game file, and render MP4 clips/reels.
 */
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { and, asc, eq } from "drizzle-orm";
import {
  type BattingLine,
  type PitchType,
  type PitchingLine,
  type PitchResult,
  PA_OUTCOME_LABEL,
  PITCH_RESULT_LABEL,
  PITCH_TYPE_SHORT,
  addBatting,
  addPitching,
  battingRates,
  emptyBattingLine,
  emptyPitchingLine,
  formatAvg,
  formatIp,
} from "@diamond/shared";
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";
import { config } from "../config.js";
import type { JobHandler } from "../jobs.js";
import { type PitchChart, type RenderSegment, type TitleCard, makeSprites, probe, renderMp4, transcodeToHls } from "./ffmpeg.js";
import { clipFileWindows, segmentRange } from "./playback.js";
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
    if (!config.keepOriginals) await fs.rm(master, { force: true });
  } catch (err) {
    await db
      .update(s.videoAssets)
      .set({ status: "failed", error: err instanceof Error ? err.message.slice(0, 2000) : String(err) })
      .where(eq(s.videoAssets.id, assetId));
    throw err;
  }
};

/** A player's development video: same processing as a game file, kept under assets/<id>. */
export const transcodeDevVideo: JobHandler = async (db, payload) => {
  const videoId = String(payload.videoId);
  const [v] = await db.select().from(s.devVideos).where(eq(s.devVideos.id, videoId));
  if (!v) return;
  const master = paths.master(v.id, v.originalFilename);
  try {
    await db.update(s.devVideos).set({ status: "processing", error: null }).where(eq(s.devVideos.id, videoId));
    const info = await probe(master);
    await transcodeToHls(master, paths.hlsDir(videoId), { hasAudio: info.hasAudio });
    const spriteCount = await makeSprites(master, paths.spritesDir(videoId));
    await db
      .update(s.devVideos)
      .set({ status: "ready", durationMs: info.durationMs, width: info.width, height: info.height, hasAudio: info.hasAudio, fps: info.fps, spriteCount })
      .where(eq(s.devVideos.id, videoId));
    if (!config.keepOriginals) await fs.rm(master, { force: true });
  } catch (err) {
    await db
      .update(s.devVideos)
      .set({ status: "failed", error: err instanceof Error ? err.message.slice(0, 2000) : String(err) })
      .where(eq(s.devVideos.id, videoId));
    throw err;
  }
};

/** A local playlist of an asset's segments first..last, for rendering from its HLS copy. */
function hlsPlaylist(assetId: string, durations: number[], first: number, last: number): string {
  const segs = durations.slice(first, last + 1);
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...segs, 1))}`, `#EXT-X-MEDIA-SEQUENCE:${first}`, "#EXT-X-PLAYLIST-TYPE:VOD"];
  segs.forEach((d, k) => lines.push(`#EXTINF:${d.toFixed(6)},`, path.join(paths.hlsDir(assetId), `seg_${String(first + k).padStart(5, "0")}.ts`)));
  lines.push("#EXT-X-ENDLIST", "");
  return lines.join("\n");
}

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

/** How long after a pitch's marked time its dot appears (the mark is around release). */
const DOT_DELAY_MS = 500;

/**
 * The at-bat's pitches for the side-by-side layout, with their times on the game clock. Null when
 * the clip isn't an at-bat.
 */
async function atBatChart(db: Db, clip: typeof s.clips.$inferSelect) {
  if (clip.kind !== "plate_appearance" || clip.paIndex === null) return null;
  const pitches = await db
    .select()
    .from(s.pitches)
    .where(and(eq(s.pitches.gameId, clip.gameId), eq(s.pitches.paIndex, clip.paIndex)))
    .orderBy(asc(s.pitches.pitchOfPa));
  const first = pitches[0];
  if (!first) return null;
  const [game] = await db.select().from(s.games).where(eq(s.games.id, clip.gameId));
  const people = await db.select().from(s.players).where(eq(s.players.id, first.batterId));
  const pitcher = await db.select().from(s.players).where(eq(s.players.id, first.pitcherId));
  const teams = game ? await db.select().from(s.teams).where(eq(s.teams.seasonId, game.seasonId)) : [];
  const teamName = (id: string | undefined) => teams.find((t) => t.id === id)?.name ?? "";
  const name = (p: typeof s.players.$inferSelect | undefined) => (p ? `${p.firstName} ${p.lastName}` : "");
  const date = game ? game.scheduledAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: config.timeZone }) : "";
  const matchup = game ? `${teamName(game.awayTeamId)} at ${teamName(game.homeTeamId)}` : "";
  const subtitle = [
    pitcher[0] && `vs ${name(pitcher[0])}${first.pitcherHand ? ` (${first.pitcherHand}HP)` : ""}`,
    `${first.half === "top" ? "Top" : "Bottom"} ${first.inning}`,
    date,
    matchup,
  ]
    .filter(Boolean)
    .join("   ·   ");
  const last = pitches.at(-1)!;
  const marks = pitches.map((p) => (p.videoTimeMs === null ? null : p.videoTimeMs + DOT_DELAY_MS));
  return {
    title: name(people[0]),
    subtitle,
    pitches: pitches.map((p, i) => ({
      x: p.zoneX,
      y: p.zoneY,
      type: p.pitchType ? PITCH_TYPE_SHORT[p.pitchType as PitchType] ?? null : null,
      velo: p.velocityMph,
      result: PITCH_RESULT_LABEL[p.result as PitchResult] ?? p.result,
      count: `${p.balls}-${p.strikes}`,
      gameMs: marks[i] ?? null,
    })),
    outcome: last.outcome ? { text: PA_OUTCOME_LABEL[last.outcome as keyof typeof PA_OUTCOME_LABEL] ?? last.outcome, gameMs: marks.at(-1) ?? null } : undefined,
  };
}
type AtBatChart = NonNullable<Awaited<ReturnType<typeof atBatChart>>>;

/** The chart for one piece of video that starts at `pieceStartMs` on the game clock. */
function chartForPiece(c: AtBatChart, pieceStartMs: number): PitchChart {
  // A pitch without a marked time shows from the start.
  const at = (ms: number | null) => (ms === null ? 0 : (ms - pieceStartMs) / 1000);
  return {
    title: c.title,
    subtitle: c.subtitle,
    pitches: c.pitches.map(({ gameMs, ...p }) => ({ ...p, atSec: at(gameMs) })),
    outcome: c.outcome && { text: c.outcome.text, atSec: at(c.outcome.gameMs) + 0.8 },
  };
}

export const renderJob: JobHandler = async (db, payload) => {
  const renderId = String(payload.renderId);
  const [render] = await db.select().from(s.renders).where(eq(s.renders.id, renderId));
  if (!render) return;
  await db.update(s.renders).set({ status: "running", error: null }).where(eq(s.renders.id, renderId));
  // Playlists of HLS segments for clips cut from a 720p copy (kept apart from renderMp4's work dir,
  // which it clears).
  const tmp = path.join(paths.tmpDir(), `${renderId}_lists`);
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
      const chart = render.layout === "pitch_chart" ? await atBatChart(db, clip) : null;
      let assets = assetsByGame.get(clip.gameId);
      if (!assets) {
        assets = (await db.select().from(s.videoAssets).where(eq(s.videoAssets.gameId, clip.gameId))).filter((a) => a.status === "ready");
        assetsByGame.set(clip.gameId, assets);
      }
      // The wanted angle if it has video for this clip, else the next angle that does. A camera's
      // recording may be split across files, so a clip can take a piece from each.
      const wanted = [angle ?? render.angle, ...ANGLE_FALLBACK];
      const windows = wanted.map((w) => clipFileWindows(clip, assets.filter((a) => a.angle === w))).find((x) => x.length) ?? [];
      for (const [i, w] of windows.entries()) {
        const base = {
          hasAudio: w.asset.hasAudio ?? w.asset.source === "live",
          durationSec: (w.endMs - w.startMs) / 1000,
          label: i === 0 ? clip.title : undefined,
          chart: chart ? chartForPiece(chart, w.asset.offsetMs + w.startMs) : undefined,
        };
        // Full-quality original when there is one.
        const master = paths.master(w.asset.id, w.asset.originalFilename);
        if (w.asset.source !== "live" && existsSync(master)) {
          segments.push({ ...base, input: master, startSec: w.startMs / 1000 });
          continue;
        }
        // A live program feed, or an upload whose original wasn't kept: cut from the 720p HLS copy.
        // Take just the segments the clip needs and trim by frame position inside them, the same
        // way playback finds a clip.
        const r = w.asset.segmentDurations && segmentRange(w.asset.segmentDurations, w.startMs, w.endMs);
        if (!r) continue;
        const list = path.join(tmp, `${renderId}_${segments.length}.m3u8`);
        await fs.mkdir(tmp, { recursive: true });
        await fs.writeFile(list, hlsPlaylist(w.asset.id, w.asset.segmentDurations!, r.first, r.last));
        segments.push({ ...base, input: list, startSec: (w.startMs - r.firstStartMs) / 1000, exactSeek: true });
      }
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
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
};

export const jobHandlers = { transcode_asset: transcodeAsset, transcode_dev_video: transcodeDevVideo, render: renderJob };
