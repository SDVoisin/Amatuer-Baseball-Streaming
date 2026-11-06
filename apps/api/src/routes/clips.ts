/**
 * Clip search and clip tools.
 *
 * Search answers "show me every…" questions by filtering pitch and plate-appearance rows and
 * returning the matching clips with ready-to-play sources for each camera angle.
 */
import { type SQL, and, eq, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type ClipSearch, clipSearchSchema } from "@diamond/shared";
import { type AuthUser, HttpError, assertCanViewGame, isStaff, requireRole, requireUser, signMediaToken, visibleTeamIds } from "../auth.js";
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";
import { enqueue } from "../jobs.js";
import { rebuildGame } from "../services/rebuild.js";
import { readyAssetsForGames, sourcesForClip } from "../video/playback.js";
import { playerNames } from "./games.js";

const uuid = z.string().uuid();
const PITCH_FILTERS = ["balls", "strikes", "pitchType", "pitchResult", "battedBallType", "pitcherHand", "batterHand", "minVelo", "maxVelo"] as const;

export interface ClipResult {
  id: string;
  kind: string;
  title: string;
  gameId: string;
  gameDate: string;
  matchup: string;
  startMs: number;
  endMs: number;
  inning: number | null;
  half: string | null;
  batterId: string | null;
  pitcherId: string | null;
  batterName?: string;
  pitcherName?: string;
  pitch: { result: string; pitchType: string | null; velocityMph: number | null; balls: number; strikes: number; zoneX: number | null; zoneY: number | null } | null;
  outcome: string | null;
  sources: ReturnType<typeof sourcesForClip>;
}

export async function searchClips(db: Db, user: AuthUser | null, q: ClipSearch, opts: { restrictToClipIds?: string[] } = {}) {
  const pitchLevel = PITCH_FILTERS.some((k) => q[k] !== undefined);
  const kind = q.kind ?? (pitchLevel ? "pitch" : "plate_appearance");
  // Playlists hold clips of any kind, so a fixed clip list skips the kind filter.
  const conds: SQL[] = opts.restrictToClipIds && !q.kind ? [] : [sql`c.kind = ${kind}`];

  // Pitch-level conditions apply to the pitch itself, or to any pitch inside a plate appearance.
  const pc: SQL[] = [];
  if (q.balls !== undefined) pc.push(sql`p.balls = ${q.balls}`);
  if (q.strikes !== undefined) pc.push(sql`p.strikes = ${q.strikes}`);
  if (q.pitchType) pc.push(sql`p.pitch_type = ${q.pitchType}`);
  if (q.pitchResult) pc.push(sql`p.result = ${q.pitchResult}`);
  if (q.battedBallType) pc.push(sql`p.batted_ball_type = ${q.battedBallType}`);
  if (q.pitcherHand) pc.push(sql`p.pitcher_hand = ${q.pitcherHand}`);
  if (q.batterHand) pc.push(sql`p.batter_hand = ${q.batterHand}`);
  if (q.minVelo !== undefined) pc.push(sql`p.velocity_mph >= ${q.minVelo}`);
  if (q.maxVelo !== undefined) pc.push(sql`p.velocity_mph <= ${q.maxVelo}`);
  if (pc.length) {
    if (kind === "pitch") conds.push(...pc);
    else
      conds.push(
        sql`exists (select 1 from pitches p where p.game_id = c.game_id and p.pa_index = c.pa_index and ${sql.join(pc, sql` and `)})`,
      );
  }

  if (q.batterId) conds.push(sql`pa.batter_id = ${q.batterId}`);
  if (q.pitcherId) conds.push(kind === "pitch" ? sql`p.pitcher_id = ${q.pitcherId}` : sql`pa.pitcher_id = ${q.pitcherId}`);
  if (q.playerId) conds.push(sql`exists (select 1 from clip_players cp where cp.clip_id = c.id and cp.player_id = ${q.playerId})`);
  if (q.teamId) conds.push(sql`(pa.batting_team_id = ${q.teamId} or pa.fielding_team_id = ${q.teamId})`);
  if (q.gameId) conds.push(sql`c.game_id = ${q.gameId}`);
  if (q.seasonId) conds.push(sql`g.season_id = ${q.seasonId}`);
  if (q.dateFrom) conds.push(sql`g.scheduled_at >= ${q.dateFrom}::date`);
  if (q.dateTo) conds.push(sql`g.scheduled_at < (${q.dateTo}::date + 1)`);
  if (q.inning !== undefined) conds.push(sql`pa.inning = ${q.inning}`);
  if (q.outcome) conds.push(sql`pa.outcome = ${q.outcome}`);
  const outsCol = kind === "pitch" ? sql`p.outs` : sql`pa.outs_before`;
  const basesCol = kind === "pitch" ? sql`p.bases_mask` : sql`pa.bases_mask`;
  if (q.outs !== undefined) conds.push(sql`${outsCol} = ${q.outs}`);
  if (q.runnersOn === "empty") conds.push(sql`${basesCol} = 0`);
  if (q.runnersOn === "on") conds.push(sql`${basesCol} > 0`);
  if (q.runnersOn === "risp") conds.push(sql`(${basesCol} & 6) > 0`);
  if (q.runnersOn === "loaded") conds.push(sql`${basesCol} = 7`);
  if (opts.restrictToClipIds) {
    if (!opts.restrictToClipIds.length) return { total: 0, clips: [] as ClipResult[] };
    conds.push(sql`c.id in (${sql.join(opts.restrictToClipIds.map((id) => sql`${id}`), sql`, `)})`);
  }

  if (user) {
    const visible = await visibleTeamIds(db, user);
    if (visible !== "all") {
      if (!visible.length) return { total: 0, clips: [] as ClipResult[] };
      const list = sql.join(visible.map((t) => sql`${t}`), sql`, `);
      conds.push(sql`(g.away_team_id in (${list}) or g.home_team_id in (${list}))`);
    }
  }

  const where = conds.length ? sql.join(conds, sql` and `) : sql`true`;
  const from = sql`
    from clips c
    join games g on g.id = c.game_id
    left join plate_appearances pa on pa.game_id = c.game_id and pa.pa_index = c.pa_index
    left join pitches p on c.kind = 'pitch' and p.entry_id = c.source_entry_id`;
  const countRes = await db.execute(sql`select count(*)::int as n ${from} where ${where}`);
  const res = await db.execute(sql`
    select c.id, c.kind, c.title, c.game_id as "gameId", c.start_ms as "startMs", c.end_ms as "endMs",
      g.scheduled_at as "scheduledAt", g.away_team_id as "awayTeamId", g.home_team_id as "homeTeamId",
      pa.inning, pa.half, pa.batter_id as "batterId", coalesce(p.pitcher_id, pa.pitcher_id) as "pitcherId",
      pa.outcome, p.result, p.pitch_type as "pitchType", p.velocity_mph as "velocityMph",
      p.balls, p.strikes, p.zone_x as "zoneX", p.zone_y as "zoneY"
    ${from}
    where ${where}
    order by g.scheduled_at desc, c.game_id, c.start_ms
    limit ${q.limit} offset ${q.offset}`);
  type Row = {
    id: string; kind: string; title: string; gameId: string; startMs: number; endMs: number; scheduledAt: string | Date;
    awayTeamId: string; homeTeamId: string; inning: number | null; half: string | null; batterId: string | null;
    pitcherId: string | null; outcome: string | null; result: string | null; pitchType: string | null;
    velocityMph: number | null; balls: number | null; strikes: number | null; zoneX: number | null; zoneY: number | null;
  };
  const rows = res.rows as Row[];
  const assets = await readyAssetsForGames(db, rows.map((r) => r.gameId));
  const teamIds = [...new Set(rows.flatMap((r) => [r.awayTeamId, r.homeTeamId]))];
  const teams = teamIds.length ? await db.select().from(s.teams).where(inArray(s.teams.id, teamIds)) : [];
  const short = Object.fromEntries(teams.map((t) => [t.id, t.shortName]));
  const names = await playerNames(db, rows.flatMap((r) => [r.batterId, r.pitcherId].filter((x): x is string => Boolean(x))));
  const clips: ClipResult[] = rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    gameId: r.gameId,
    gameDate: new Date(r.scheduledAt).toISOString(),
    matchup: `${short[r.awayTeamId] ?? "?"} @ ${short[r.homeTeamId] ?? "?"}`,
    startMs: r.startMs,
    endMs: r.endMs,
    inning: r.inning,
    half: r.half,
    batterId: r.batterId,
    pitcherId: r.pitcherId,
    batterName: r.batterId ? names[r.batterId]?.name : undefined,
    pitcherName: r.pitcherId ? names[r.pitcherId]?.name : undefined,
    pitch: r.result
      ? { result: r.result, pitchType: r.pitchType, velocityMph: r.velocityMph, balls: r.balls ?? 0, strikes: r.strikes ?? 0, zoneX: r.zoneX, zoneY: r.zoneY }
      : null,
    outcome: r.outcome,
    sources: sourcesForClip(r, assets.get(r.gameId) ?? []),
  }));
  return { total: (countRes.rows[0] as { n: number }).n, clips };
}

export async function clipRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.get("/api/clips", async (req) => {
    const user = requireUser(req);
    if (user.role === "recruiter") throw new HttpError(403, "Recruiters see shared reels only");
    return searchClips(db, user, clipSearchSchema.parse(req.query));
  });

  app.get("/api/clips/:id", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const [clip] = await db.select().from(s.clips).where(eq(s.clips.id, id));
    if (!clip) throw new HttpError(404, "Clip not found");
    await assertCanViewGame(db, user, clip.gameId);
    const players = await db.select().from(s.clipPlayers).where(eq(s.clipPlayers.clipId, id));
    const names = await playerNames(db, players.map((p) => p.playerId));
    const noteConds = [eq(s.notes.targetType, "clip"), eq(s.notes.targetId, id)];
    if (!isStaff(user)) noteConds.push(eq(s.notes.visibility, "player"));
    const notes = await db
      .select({ id: s.notes.id, body: s.notes.body, visibility: s.notes.visibility, createdAt: s.notes.createdAt, author: s.users.name })
      .from(s.notes)
      .innerJoin(s.users, eq(s.users.id, s.notes.authorId))
      .where(and(...noteConds));
    const assets = await readyAssetsForGames(db, [clip.gameId]);
    return {
      clip,
      players: players.map((p) => ({ ...p, name: names[p.playerId]?.name })),
      notes,
      sources: sourcesForClip(clip, assets.get(clip.gameId) ?? []),
    };
  });

  /** Nudge a clip's start/end (frame-accurate trim). Survives re-tagging. */
  app.patch("/api/clips/:id/trim", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ startDeltaMs: z.number().int().min(-60_000).max(60_000), endDeltaMs: z.number().int().min(-60_000).max(60_000) }).parse(req.body);
    const [clip] = await db.select().from(s.clips).where(eq(s.clips.id, id));
    if (!clip) throw new HttpError(404, "Clip not found");
    if (!clip.auto || !clip.sourceEntryId) {
      const startMs = Math.max(0, clip.startMs + body.startDeltaMs);
      await db.update(s.clips).set({ startMs, endMs: Math.max(startMs + 500, clip.endMs + body.endDeltaMs) }).where(eq(s.clips.id, id));
      return { ok: true };
    }
    await db
      .insert(s.clipTrims)
      .values({ gameId: clip.gameId, sourceEntryId: clip.sourceEntryId, kind: clip.kind, ...body })
      .onConflictDoUpdate({ target: [s.clipTrims.sourceEntryId, s.clipTrims.kind], set: body });
    await rebuildGame(db, clip.gameId);
    return { ok: true };
  });

  /** A hand-made clip (e.g. a great defensive play the log doesn't cover). */
  app.post("/api/clips", async (req) => {
    const user = requireRole(req, "operator", "coach");
    const body = z
      .object({
        gameId: uuid,
        startMs: z.number().int().min(0),
        endMs: z.number().int().min(1),
        title: z.string().min(1).max(200),
        players: z.array(z.object({ playerId: uuid, role: z.enum(["batter", "pitcher", "catcher", "fielder", "runner"]) })).default([]),
      })
      .refine((b) => b.endMs > b.startMs, "The clip must end after it starts")
      .parse(req.body);
    const [clip] = await db
      .insert(s.clips)
      .values({ gameId: body.gameId, kind: "manual", startMs: body.startMs, endMs: body.endMs, title: body.title, auto: false, createdBy: user.id })
      .returning();
    if (body.players.length) await db.insert(s.clipPlayers).values(body.players.map((p) => ({ clipId: clip!.id, ...p })));
    return { clip };
  });

  app.post("/api/clips/:id/notes", async (req) => {
    const user = requireRole(req, "coach", "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ body: z.string().min(1).max(4000), visibility: z.enum(["staff", "player"]).default("staff") }).parse(req.body);
    const [note] = await db.insert(s.notes).values({ authorId: user.id, targetType: "clip", targetId: id, ...body }).returning();
    return { note };
  });

  /** Render one clip to an MP4 for download. */
  app.post("/api/clips/:id/render", async (req) => {
    const user = requireRole(req, "coach", "operator", "player", "parent");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { angle, layout } = z.object({ angle: z.string().default("cf"), layout: z.enum(["standard", "pitch_chart"]).default("standard") }).parse(req.body ?? {});
    const [clip] = await db.select().from(s.clips).where(eq(s.clips.id, id));
    if (!clip) throw new HttpError(404, "Clip not found");
    await assertCanViewGame(db, user, clip.gameId);
    if (layout === "pitch_chart" && clip.kind !== "plate_appearance") throw new HttpError(400, "The pitch chart layout is for at-bats");
    const [render] = await db.insert(s.renders).values({ clipId: id, angle, layout, requestedBy: user.id }).returning();
    await enqueue(db, "render", { renderId: render!.id });
    app.deps.pokeWorker?.();
    return { render };
  });

  app.get("/api/renders/:id", async (req) => {
    requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const [render] = await db.select().from(s.renders).where(eq(s.renders.id, id));
    if (!render) throw new HttpError(404, "Render not found");
    return {
      render,
      url: render.status === "done" ? `/media/${signMediaToken(`render:${id}`)}/render/${id}.mp4` : null,
    };
  });
}
