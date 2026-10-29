import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type BattingLine, type PitchingLine, battingRates, formatAvg, formatIp, lineupsSchema, pitchingRates } from "@diamond/shared";
import { HttpError, assertCanViewGame, requireRole, requireUser, visibleTeamIds } from "../auth.js";
import { schema as s } from "../db/client.js";
import { rebuildGame, replayFromDb } from "../services/rebuild.js";
import { angleTracks, fullAssetSource, isPlayable } from "../video/playback.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });

export async function playerNames(db: FastifyInstance["deps"]["db"], ids: string[]) {
  if (!ids.length) return {} as Record<string, { name: string; bats: string | null; throws: string | null }>;
  const rows = await db
    .select({ id: s.players.id, first: s.players.firstName, last: s.players.lastName, bats: s.players.bats, throws: s.players.throws })
    .from(s.players)
    .where(inArray(s.players.id, [...new Set(ids)]));
  return Object.fromEntries(rows.map((r) => [r.id, { name: `${r.first} ${r.last}`, bats: r.bats, throws: r.throws }]));
}

export async function gameRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.get("/api/games", async (req) => {
    const user = requireUser(req);
    const q = z
      .object({ seasonId: uuid.optional(), teamId: uuid.optional(), status: z.string().optional(), limit: z.coerce.number().max(500).default(200) })
      .parse(req.query);
    const visible = await visibleTeamIds(db, user);
    const conds = [];
    if (q.seasonId) conds.push(eq(s.games.seasonId, q.seasonId));
    if (q.status) conds.push(eq(s.games.status, q.status));
    if (q.teamId) conds.push(or(eq(s.games.awayTeamId, q.teamId), eq(s.games.homeTeamId, q.teamId)));
    if (visible !== "all") {
      if (!visible.length) return { games: [] };
      conds.push(or(inArray(s.games.awayTeamId, visible), inArray(s.games.homeTeamId, visible)));
    }
    const games = await db
      .select()
      .from(s.games)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(s.games.scheduledAt))
      .limit(q.limit);
    const teamIds = [...new Set(games.flatMap((g) => [g.awayTeamId, g.homeTeamId]))];
    const teams = teamIds.length ? await db.select().from(s.teams).where(inArray(s.teams.id, teamIds)) : [];
    const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
    const gameIds = games.map((g) => g.id);
    const assets = gameIds.length
      ? await db.select({ gameId: s.videoAssets.gameId, status: s.videoAssets.status, angle: s.videoAssets.angle }).from(s.videoAssets).where(inArray(s.videoAssets.gameId, gameIds))
      : [];
    return {
      games: games.map((g) => ({
        ...g,
        lineups: undefined,
        awayTeam: teamById[g.awayTeamId],
        homeTeam: teamById[g.homeTeamId],
        video: assets.filter((a) => a.gameId === g.id).map(({ status, angle }) => ({ status, angle })),
      })),
    };
  });

  app.post("/api/games", async (req) => {
    requireRole(req, "operator");
    const body = z
      .object({
        seasonId: uuid,
        fieldId: uuid.nullish(),
        scheduledAt: z.string().datetime({ offset: true }),
        awayTeamId: uuid,
        homeTeamId: uuid,
        recordingType: z.enum(["game", "practice", "bullpen", "scrimmage"]).default("game"),
      })
      .parse(req.body);
    if (body.awayTeamId === body.homeTeamId) throw new HttpError(400, "A team can't play itself");
    const [game] = await db
      .insert(s.games)
      .values({ ...body, scheduledAt: new Date(body.scheduledAt) })
      .returning();
    return { game };
  });

  app.patch("/api/games/:id", async (req) => {
    requireRole(req, "operator");
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        status: z.enum(["scheduled", "live", "tagging", "ready", "final", "postponed", "cancelled"]).optional(),
        scheduledAt: z.string().datetime({ offset: true }).optional(),
        fieldId: uuid.nullish(),
      })
      .parse(req.body);
    const { scheduledAt, ...rest } = body;
    const [game] = await db
      .update(s.games)
      .set({ ...rest, ...(scheduledAt && { scheduledAt: new Date(scheduledAt) }) })
      .where(eq(s.games.id, id))
      .returning();
    if (!game) throw new HttpError(404, "Game not found");
    return { game };
  });

  /** Remove a game entered by mistake. Games with pitches logged or video uploaded are kept. */
  app.delete("/api/games/:id", async (req) => {
    requireRole(req, "admin");
    const { id } = idParam.parse(req.params);
    const [logged] = await db.select({ id: s.logEntries.id }).from(s.logEntries).where(eq(s.logEntries.gameId, id)).limit(1);
    const [video] = await db.select({ id: s.videoAssets.id }).from(s.videoAssets).where(eq(s.videoAssets.gameId, id)).limit(1);
    if (logged || video) throw new HttpError(409, "This game has pitches or video. Mark it cancelled instead, or remove those first.");
    const [gone] = await db.delete(s.games).where(eq(s.games.id, id)).returning({ id: s.games.id });
    if (!gone) throw new HttpError(404, "Game not found");
    return { ok: true };
  });

  app.get("/api/games/:id", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    await assertCanViewGame(db, user, id);
    const [game] = await db.select().from(s.games).where(eq(s.games.id, id));
    if (!game) throw new HttpError(404, "Game not found");
    const teams = await db.select().from(s.teams).where(inArray(s.teams.id, [game.awayTeamId, game.homeTeamId]));
    const field = game.fieldId ? (await db.select().from(s.fields).where(eq(s.fields.id, game.fieldId)))[0] : null;
    const assets = await db.select().from(s.videoAssets).where(eq(s.videoAssets.gameId, id)).orderBy(asc(s.videoAssets.createdAt));
    const rosters = await db
      .select({ teamId: s.rosterEntries.teamId, jersey: s.rosterEntries.jerseyNumber, player: s.players })
      .from(s.rosterEntries)
      .innerJoin(s.players, eq(s.players.id, s.rosterEntries.playerId))
      .where(inArray(s.rosterEntries.teamId, [game.awayTeamId, game.homeTeamId]))
      .orderBy(asc(s.players.lastName));
    const { recording: _rec, overlayKey: _ok, controlLockUserId: _lu, controlLockAt: _la, live: liveRaw, ...publicGame } = game;
    return {
      game: { ...publicGame, live: liveRaw ? { status: liveRaw.status, startedAt: liveRaw.startedAt } : null },
      awayTeam: teams.find((t) => t.id === game.awayTeamId),
      homeTeam: teams.find((t) => t.id === game.homeTeamId),
      field,
      assets: assets.map((a) => ({
        id: a.id,
        angle: a.angle,
        status: a.status,
        originalFilename: a.originalFilename,
        sizeBytes: a.sizeBytes,
        receivedBytes: a.receivedBytes,
        durationMs: a.durationMs,
        offsetMs: a.offsetMs,
        error: a.error,
        playback: isPlayable(a) && a.segmentDurations?.length ? fullAssetSource(a) : null,
        source: a.source,
        followsAssetId: a.followsAssetId,
        offsetPending: a.offsetPending,
      })),
      // Full-game playback: one track per camera, even when its recording is split across files.
      watch: angleTracks(assets),
      rosters: {
        away: rosters.filter((r) => r.teamId === game.awayTeamId).map((r) => ({ jersey: r.jersey, id: r.player.id, name: `${r.player.firstName} ${r.player.lastName}`, bats: r.player.bats, throws: r.player.throws, position: r.player.primaryPosition })),
        home: rosters.filter((r) => r.teamId === game.homeTeamId).map((r) => ({ jersey: r.jersey, id: r.player.id, name: `${r.player.firstName} ${r.player.lastName}`, bats: r.player.bats, throws: r.player.throws, position: r.player.primaryPosition })),
      },
    };
  });

  app.put("/api/games/:id/lineups", async (req) => {
    requireRole(req, "operator");
    const { id } = idParam.parse(req.params);
    const lineups = lineupsSchema.parse(req.body);
    await db.update(s.games).set({ lineups }).where(eq(s.games.id, id));
    const { error } = await rebuildGame(db, id);
    return { ok: true, logError: error };
  });

  app.get("/api/games/:id/boxscore", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    await assertCanViewGame(db, user, id);
    const { game, replay, error } = await replayFromDb(db, id);
    const bat = await db.select().from(s.playerGameBatting).where(eq(s.playerGameBatting.gameId, id));
    const pit = await db.select().from(s.playerGamePitching).where(eq(s.playerGamePitching.gameId, id));
    const names = await playerNames(db, [...bat.map((b) => b.playerId), ...pit.map((p) => p.playerId)]);
    const [season] = await db.select().from(s.seasons).where(eq(s.seasons.id, game.seasonId));

    // Line score: runs per half-inning.
    const lineScore: { away: number[]; home: number[] } = { away: [], home: [] };
    if (replay) {
      const where = new Map<string, { inning: number; side: "away" | "home" }>();
      for (const pa of replay.plateAppearances) where.set(pa.endEntryId, { inning: pa.before.inning, side: pa.battingSide });
      for (const e of replay.events) where.set(e.entryId, { inning: e.before.inning, side: e.battingSide });
      const innings = Math.max(replay.state.inning, season?.inningsPerGame ?? 7);
      lineScore.away = Array(innings).fill(0);
      lineScore.home = Array(innings).fill(0);
      for (const r of replay.runs) {
        const w = where.get(r.entryId);
        if (w) lineScore[w.side][w.inning - 1]! += 1;
      }
    }
    // Batting order for display.
    const order = new Map<string, number>();
    if (game.lineups) {
      game.lineups.away.forEach((x, i) => order.set(x.playerId, i));
      game.lineups.home.forEach((x, i) => order.set(x.playerId, i));
    }
    const battingRow = (b: (typeof bat)[number]) => {
      const l = b.line as BattingLine;
      return { playerId: b.playerId, name: names[b.playerId]?.name, line: l, avg: formatAvg(battingRates(l).AVG) };
    };
    const pitchingRow = (p: (typeof pit)[number]) => {
      const l = p.line as PitchingLine;
      return { playerId: p.playerId, name: names[p.playerId]?.name, line: l, ip: formatIp(l.outs), rates: pitchingRates(l, season?.inningsPerGame ?? 7) };
    };
    const sortBat = (a: (typeof bat)[number], b: (typeof bat)[number]) => (order.get(a.playerId) ?? 99) - (order.get(b.playerId) ?? 99);
    return {
      logError: error,
      score: { away: game.awayScore, home: game.homeScore },
      lineScore,
      /** Where the game stands, so unplayed half-innings can be left blank. */
      through: replay ? { inning: replay.state.inning, half: replay.state.half } : null,
      batting: {
        away: bat.filter((b) => b.teamId === game.awayTeamId).sort(sortBat).map(battingRow),
        home: bat.filter((b) => b.teamId === game.homeTeamId).sort(sortBat).map(battingRow),
      },
      pitching: {
        away: pit.filter((p) => p.teamId === game.awayTeamId).map(pitchingRow),
        home: pit.filter((p) => p.teamId === game.homeTeamId).map(pitchingRow),
      },
    };
  });
}
