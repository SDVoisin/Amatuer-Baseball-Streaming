/**
 * Player profiles: identity, stats computed from the pitch log, game logs, charts,
 * development metrics and pitch-count tracking.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  type BattingLine,
  type PitchingLine,
  addBatting,
  addPitching,
  battingRates,
  emptyBattingLine,
  emptyPitchingLine,
  formatIp,
  pitchingRates,
} from "@diamond/shared";
import { HttpError, assertCanViewPlayer, canSeePrivateDetails, requireRole, requireUser } from "../auth.js";
import { schema as s } from "../db/client.js";
import { publicPlayer } from "./league.js";

const uuid = z.string().uuid();

export async function playerRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.get("/api/players/:id/profile", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const q = z.object({ seasonId: uuid.optional() }).parse(req.query);
    await assertCanViewPlayer(db, user, id);
    const [player] = await db.select().from(s.players).where(eq(s.players.id, id));
    if (!player) throw new HttpError(404, "Player not found");

    const teams = await db
      .select({ team: s.teams, season: s.seasons, jersey: s.rosterEntries.jerseyNumber })
      .from(s.rosterEntries)
      .innerJoin(s.teams, eq(s.teams.id, s.rosterEntries.teamId))
      .innerJoin(s.seasons, eq(s.seasons.id, s.teams.seasonId))
      .where(eq(s.rosterEntries.playerId, id))
      .orderBy(desc(s.seasons.year));

    const gameCond = q.seasonId ? sql`g.season_id = ${q.seasonId}` : sql`true`;
    const batRows = (
      await db.execute(sql`
        select b.line, b.game_id as "gameId", b.team_id as "teamId", g.scheduled_at as "date",
          g.away_team_id as "awayTeamId", g.home_team_id as "homeTeamId", g.season_id as "seasonId"
        from player_game_batting b join games g on g.id = b.game_id
        where b.player_id = ${id} and ${gameCond} order by g.scheduled_at desc`)
    ).rows as { line: BattingLine; gameId: string; teamId: string; date: string; awayTeamId: string; homeTeamId: string; seasonId: string }[];
    const pitRows = (
      await db.execute(sql`
        select p.line, p.game_id as "gameId", p.team_id as "teamId", g.scheduled_at as "date",
          g.away_team_id as "awayTeamId", g.home_team_id as "homeTeamId", g.season_id as "seasonId"
        from player_game_pitching p join games g on g.id = p.game_id
        where p.player_id = ${id} and ${gameCond} order by g.scheduled_at desc`)
    ).rows as { line: PitchingLine; gameId: string; teamId: string; date: string; awayTeamId: string; homeTeamId: string; seasonId: string }[];

    const seasonIds = [...new Set([...batRows, ...pitRows].map((r) => r.seasonId))];
    const seasons = seasonIds.length ? await db.select().from(s.seasons).where(inArray(s.seasons.id, seasonIds)) : [];
    const innings = seasons[0]?.inningsPerGame ?? 7;
    const oppIds = [...new Set([...batRows, ...pitRows].flatMap((r) => [r.awayTeamId, r.homeTeamId]))];
    const oppTeams = oppIds.length ? await db.select().from(s.teams).where(inArray(s.teams.id, oppIds)) : [];
    const short = Object.fromEntries(oppTeams.map((t) => [t.id, t.shortName]));
    const opponent = (r: { teamId: string; awayTeamId: string; homeTeamId: string }) =>
      r.teamId === r.homeTeamId ? `vs ${short[r.awayTeamId]}` : `@ ${short[r.homeTeamId]}`;

    const batting = batRows.reduce((acc, r) => addBatting(acc, r.line), emptyBattingLine());
    const pitching = pitRows.reduce((acc, r) => addPitching(acc, r.line), emptyPitchingLine());

    // Pitch mix and velocity, for pitchers.
    const mix = (
      await db.execute(sql`
        select p.pitch_type as "pitchType", count(*)::int as n, avg(p.velocity_mph) as "avgVelo", max(p.velocity_mph) as "maxVelo",
          avg(case when p.is_strike then 1 else 0 end) as "strikePct"
        from pitches p join games g on g.id = p.game_id
        where p.pitcher_id = ${id} and ${gameCond}
        group by p.pitch_type order by n desc`)
    ).rows as { pitchType: string | null; n: number; avgVelo: number | null; maxVelo: number | null; strikePct: number }[];

    const clipCounts = (
      await db.execute(sql`
        select c.kind, cp.role, count(distinct c.id)::int as n
        from clip_players cp join clips c on c.id = cp.clip_id join games g on g.id = c.game_id
        where cp.player_id = ${id} and ${gameCond} group by c.kind, cp.role`)
    ).rows as { kind: string; role: string; n: number }[];

    const metrics = await db.select().from(s.devMetrics).where(eq(s.devMetrics.playerId, id)).orderBy(asc(s.devMetrics.measuredOn));

    return {
      player: publicPlayer(player, await canSeePrivateDetails(db, user, id)),
      teams: teams.map((t) => ({ teamId: t.team.id, name: t.team.name, shortName: t.team.shortName, season: t.season.name, seasonId: t.season.id, jersey: t.jersey })),
      batting: batting.PA > 0 ? { line: batting, rates: battingRates(batting) } : null,
      pitching: pitching.pitches > 0 || pitching.outs > 0 ? { line: pitching, ip: formatIp(pitching.outs), rates: pitchingRates(pitching, innings) } : null,
      battingLog: batRows
        .filter((r) => r.line.PA > 0)
        .map((r) => ({ gameId: r.gameId, date: r.date, opponent: opponent(r), line: r.line })),
      pitchingLog: pitRows.map((r) => ({ gameId: r.gameId, date: r.date, opponent: opponent(r), ip: formatIp(r.line.outs), line: r.line })),
      pitchMix: mix,
      clipCounts,
      metrics,
    };
  });

  /** Data for spray charts and zone heat maps. */
  app.get("/api/players/:id/charts", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const q = z.object({ seasonId: uuid.optional() }).parse(req.query);
    await assertCanViewPlayer(db, user, id);
    const gameCond = q.seasonId ? sql`g.season_id = ${q.seasonId}` : sql`true`;
    const spray = (
      await db.execute(sql`
        select p.entry_id as "entryId", p.spray_angle as "angle", p.spray_distance_ft as "distanceFt",
          p.batted_ball_type as "battedBallType", p.outcome
        from pitches p join games g on g.id = p.game_id
        where p.batter_id = ${id} and p.result = 'in_play' and p.spray_angle is not null and ${gameCond}`)
    ).rows;
    const asBatter = (
      await db.execute(sql`
        select p.zone_x as x, p.zone_y as y, p.result, p.pitch_type as "pitchType"
        from pitches p join games g on g.id = p.game_id
        where p.batter_id = ${id} and p.zone_x is not null and ${gameCond}`)
    ).rows;
    const asPitcher = (
      await db.execute(sql`
        select p.zone_x as x, p.zone_y as y, p.result, p.pitch_type as "pitchType", p.balls, p.strikes,
          p.velocity_mph as velo, p.inning
        from pitches p join games g on g.id = p.game_id
        where p.pitcher_id = ${id} and ${gameCond}`)
    ).rows;
    return { spray, zoneAsBatter: asBatter, pitchesAsPitcher: asPitcher };
  });

  /**
   * Every charted pitch this player saw (role=batter) or threw (role=pitcher), oldest first, with
   * the game and opponent. Plate discipline is worked out from these on the page.
   */
  app.get("/api/players/:id/pitch-log", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const q = z.object({ role: z.enum(["batter", "pitcher"]).default("batter") }).parse(req.query);
    await assertCanViewPlayer(db, user, id);
    const who = q.role === "batter" ? sql`p.batter_id = ${id}` : sql`p.pitcher_id = ${id}`;
    // The batter's opponent is the fielding side; the pitcher's is the batting side.
    const opponent =
      q.role === "batter"
        ? sql`case when p.batting_team_id = g.home_team_id then g.away_team_id else g.home_team_id end`
        : sql`p.batting_team_id`;
    const pitches = (
      await db.execute(sql`
        select p.entry_id as id, p.game_id as "gameId", g.scheduled_at as date, g.recording_type as "recordingType",
          t.name as opponent, p.pa_index as "paIndex", p.pitch_of_pa as "pitchOfPa",
          p.zone_x as x, p.zone_y as y, p.result, p.balls, p.strikes, p.pitch_type as "pitchType",
          p.velocity_mph as velo, p.batter_hand as "batterHand", p.pitcher_hand as "pitcherHand", p.outcome
        from pitches p join games g on g.id = p.game_id left join teams t on t.id = ${opponent}
        where ${who}
        order by g.scheduled_at, p.pitch_of_game`)
    ).rows;
    return { pitches };
  });

  /** Pitch counts per outing and days of rest, against the league's pitch-limit rules. */
  app.get("/api/players/:id/workload", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    await assertCanViewPlayer(db, user, id);
    const outings = (
      await db.execute(sql`
        select g.id as "gameId", g.scheduled_at as "date", g.season_id as "seasonId", count(*)::int as pitches
        from pitches p join games g on g.id = p.game_id
        where p.pitcher_id = ${id}
        group by g.id order by g.scheduled_at desc limit 20`)
    ).rows as { gameId: string; date: string; seasonId: string; pitches: number }[];
    const [player] = await db.select({ birthDate: s.players.birthDate }).from(s.players).where(eq(s.players.id, id));
    const [season] = outings[0] ? await db.select().from(s.seasons).where(eq(s.seasons.id, outings[0].seasonId)) : [];
    type Rule = { maxAge: number; dailyMax: number; restDays: { minPitches: number; days: number }[] };
    const rules = (season?.pitchRules as Rule[] | null) ?? null;
    const age = player?.birthDate ? Math.floor((Date.now() - Date.parse(player.birthDate)) / (365.25 * 86400_000)) : null;
    const rule = rules && age !== null ? rules.filter((r) => age <= r.maxAge).sort((a, b) => a.maxAge - b.maxAge)[0] : undefined;

    let availableOn: string | null = null;
    const last = outings[0];
    if (rule && last) {
      const need = [...rule.restDays].sort((a, b) => b.minPitches - a.minPitches).find((r) => last.pitches >= r.minPitches);
      if (need) {
        const d = new Date(last.date);
        d.setUTCDate(d.getUTCDate() + need.days + 1);
        availableOn = d.toISOString().slice(0, 10);
      }
    }
    return { outings, rule: rule ?? null, dailyMax: rule?.dailyMax ?? null, availableOn };
  });

  app.post("/api/players/:id/metrics", async (req) => {
    requireRole(req, "coach", "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z
      .object({
        measuredOn: z.string().date(),
        metric: z.string().min(1).max(60),
        value: z.number(),
        unit: z.string().min(1).max(20),
        source: z.string().max(100).nullish(),
      })
      .parse(req.body);
    const [metric] = await db.insert(s.devMetrics).values({ playerId: id, ...body }).returning();
    return { metric };
  });

  /** Season leaderboards. */
  app.get("/api/seasons/:id/leaders", async (req) => {
    requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const [season] = await db.select().from(s.seasons).where(eq(s.seasons.id, id));
    if (!season) throw new HttpError(404, "Season not found");
    const gameIds = (await db.select({ id: s.games.id }).from(s.games).where(eq(s.games.seasonId, id))).map((g) => g.id);
    if (!gameIds.length) return { batting: [], pitching: [] };
    const bat = await db.select().from(s.playerGameBatting).where(inArray(s.playerGameBatting.gameId, gameIds));
    const pit = await db.select().from(s.playerGamePitching).where(inArray(s.playerGamePitching.gameId, gameIds));
    const sumBat = new Map<string, BattingLine>();
    for (const r of bat) sumBat.set(r.playerId, addBatting(sumBat.get(r.playerId) ?? emptyBattingLine(), r.line));
    const sumPit = new Map<string, PitchingLine>();
    for (const r of pit) sumPit.set(r.playerId, addPitching(sumPit.get(r.playerId) ?? emptyPitchingLine(), r.line));
    const ids = [...new Set([...sumBat.keys(), ...sumPit.keys()])];
    const people = ids.length ? await db.select().from(s.players).where(and(inArray(s.players.id, ids))) : [];
    const name = Object.fromEntries(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));
    return {
      batting: [...sumBat].filter(([, l]) => l.PA > 0).map(([pid, l]) => ({ playerId: pid, name: name[pid], line: l, rates: battingRates(l) })),
      pitching: [...sumPit]
        .filter(([, l]) => l.outs > 0)
        .map(([pid, l]) => ({ playerId: pid, name: name[pid], line: l, ip: formatIp(l.outs), rates: pitchingRates(l, season.inningsPerGame) })),
    };
  });
}
