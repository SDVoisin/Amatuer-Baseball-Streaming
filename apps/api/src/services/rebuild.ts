/**
 * Rebuild everything derived from a game's log.
 *
 * Called after every change to the log (new pitch, edit, removal, lineup change). Replays the
 * log with the shared engine, then refreshes plate appearances, pitches, clips (keeping clip ids
 * stable) and per-game stat lines in one transaction.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  type ClipRules,
  type GameReplay,
  type LogEntry,
  type PitchMark,
  GameLogError,
  battingLinesForGame,
  buildClips,
  pitchingLinesForGame,
  replayGame,
} from "@diamond/shared";
import type { Db, Tx } from "../db/client.js";
import { schema as s } from "../db/client.js";

type LogRow = typeof s.logEntries.$inferSelect;

export function rowToEntry(r: LogRow): LogEntry {
  if (r.kind === "pitch") {
    return {
      kind: "pitch",
      id: r.id,
      result: r.type as never,
      ...(r.outcome && { outcome: r.outcome as never }),
      ...(r.moves && { moves: r.moves }),
      ...(r.rbi !== null && { rbi: r.rbi }),
      ...(r.runsCountOnThirdOut && { runsCountOnThirdOut: true }),
    };
  }
  if (r.kind === "pa_result") {
    return {
      kind: "pa_result",
      id: r.id,
      outcome: r.outcome as never,
      ...(r.moves && { moves: r.moves }),
      ...(r.rbi !== null && { rbi: r.rbi }),
    };
  }
  return {
    kind: "event",
    id: r.id,
    type: r.type as never,
    ...(r.moves && { moves: r.moves }),
    ...(r.team && { team: r.team as "away" | "home" }),
    ...(r.slot !== null && { slot: r.slot }),
    ...(r.playerId && { playerId: r.playerId }),
    ...(r.position && { position: r.position as never }),
    ...(r.replaceRunnerOn !== null && { replaceRunnerOn: r.replaceRunnerOn as 1 | 2 | 3 }),
  };
}

export async function loadLog(db: Tx, gameId: string): Promise<LogRow[]> {
  return db.select().from(s.logEntries).where(eq(s.logEntries.gameId, gameId)).orderBy(asc(s.logEntries.seq));
}

export interface ReplayResult {
  game: typeof s.games.$inferSelect;
  rows: LogRow[];
  replay: GameReplay | null;
  error: string | null;
}

/** Replay a game's current log without writing anything. */
export async function replayFromDb(db: Tx, gameId: string, extra?: LogRow[]): Promise<ReplayResult> {
  const [game] = await db.select().from(s.games).where(eq(s.games.id, gameId));
  if (!game) throw new Error("Game not found");
  const rows = extra ?? (await loadLog(db, gameId));
  if (!game.lineups) return { game, rows, replay: null, error: rows.length ? "Lineups are not set" : null };
  try {
    return { game, rows, replay: replayGame(game.lineups, rows.map(rowToEntry)), error: null };
  } catch (err) {
    if (err instanceof GameLogError) return { game, rows, replay: null, error: err.message };
    throw err;
  }
}

export async function rebuildGame(db: Db, gameId: string): Promise<{ error: string | null }> {
  return db.transaction(async (tx) => {
    // Serialize rebuilds of the same game.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${gameId}))`);
    const { game, rows, replay, error } = await replayFromDb(tx, gameId);
    if (!replay) {
      await tx.update(s.games).set({ logError: error }).where(eq(s.games.id, gameId));
      return { error };
    }

    const [season] = await tx.select().from(s.seasons).where(eq(s.seasons.id, game.seasonId));
    const rowById = new Map(rows.map((r) => [r.id, r]));
    const teamOf = { away: game.awayTeamId, home: game.homeTeamId } as const;
    const other = { away: "home", home: "away" } as const;

    // Handedness for split filters.
    const playerIds = new Set<string>();
    for (const p of replay.pitches) {
      playerIds.add(p.batterId);
      playerIds.add(p.pitcherId);
    }
    const hands = playerIds.size
      ? await tx
          .select({ id: s.players.id, bats: s.players.bats, throws: s.players.throws })
          .from(s.players)
          .where(inArray(s.players.id, [...playerIds]))
      : [];
    const handOf = new Map(hands.map((h) => [h.id, h]));
    const pitcherHand = (id: string) => handOf.get(id)?.throws ?? null;
    const batterHand = (batterId: string, pitcherId: string) => {
      const b = handOf.get(batterId)?.bats ?? null;
      if (b !== "S") return b;
      // Switch hitters bat opposite the pitcher.
      return pitcherHand(pitcherId) === "L" ? "R" : "L";
    };

    // ── Plate appearances and pitches ──
    await tx.delete(s.plateAppearances).where(eq(s.plateAppearances.gameId, gameId));
    await tx.delete(s.pitches).where(eq(s.pitches.gameId, gameId));
    if (replay.plateAppearances.length) {
      await tx.insert(s.plateAppearances).values(
        replay.plateAppearances.map((pa) => ({
          gameId,
          paIndex: pa.index,
          battingTeamId: teamOf[pa.battingSide],
          fieldingTeamId: teamOf[other[pa.battingSide]],
          batterId: pa.batterId,
          pitcherId: pa.pitcherId,
          inning: pa.before.inning,
          half: pa.before.half,
          outsBefore: pa.before.outs,
          basesMask: pa.before.basesMask,
          scoreBatting: pa.before.scoreBatting,
          scoreFielding: pa.before.scoreFielding,
          outcome: pa.outcome,
          rbi: pa.rbi,
          pitchCount: pa.pitchEntryIds.length,
          endEntryId: pa.endEntryId,
        })),
      );
    }
    const paOutcome = new Map(replay.plateAppearances.map((pa) => [pa.endEntryId, pa.outcome]));
    if (replay.pitches.length) {
      await tx.insert(s.pitches).values(
        replay.pitches.map((p) => {
          const r = rowById.get(p.entryId)!;
          return {
            entryId: p.entryId,
            gameId,
            paIndex: p.paIndex,
            pitchOfPa: p.pitchOfPa,
            pitchOfGame: p.pitchOfGameForPitcher,
            batterId: p.batterId,
            pitcherId: p.pitcherId,
            catcherId: p.catcherId,
            battingTeamId: teamOf[p.battingSide],
            batterHand: batterHand(p.batterId, p.pitcherId),
            pitcherHand: pitcherHand(p.pitcherId),
            result: p.result,
            isStrike: p.isStrike,
            inning: p.before.inning,
            half: p.before.half,
            balls: p.before.balls,
            strikes: p.before.strikes,
            outs: p.before.outs,
            basesMask: p.before.basesMask,
            pitchType: r.pitchType,
            velocityMph: r.velocityMph,
            zoneX: r.zoneX,
            zoneY: r.zoneY,
            battedBallType: r.battedBallType,
            sprayAngle: r.sprayAngle,
            sprayDistanceFt: r.sprayDistanceFt,
            outcome: p.endsPa ? (paOutcome.get(p.entryId) ?? null) : null,
            videoTimeMs: r.videoTimeMs,
          };
        }),
      );
    }

    // ── Clips (ids stay stable: upsert by source entry + kind) ──
    const pitchMarks: PitchMark[] = rows
      .filter((r) => r.kind === "pitch" && r.videoTimeMs !== null)
      .map((r) => ({
        entryId: r.id,
        timeMs: r.videoTimeMs!,
        playEndMs: r.playEndMs,
        fielderIds: r.fielderIds ?? undefined,
      }));
    const eventMarks = rows
      .filter((r) => r.kind === "event" && r.videoTimeMs !== null)
      .map((r) => ({ entryId: r.id, timeMs: r.videoTimeMs! }));
    const specs = buildClips({
      pitches: replay.pitches,
      plateAppearances: replay.plateAppearances,
      events: replay.events,
      pitchMarks,
      eventMarks,
      rules: (season?.clipRules as Partial<ClipRules> | null) ?? undefined,
    });
    const trims = await tx.select().from(s.clipTrims).where(eq(s.clipTrims.gameId, gameId));
    const trimOf = new Map(trims.map((t) => [`${t.sourceEntryId}:${t.kind}`, t]));

    const keep: string[] = [];
    const playerRows: { clipId: string; playerId: string; role: string }[] = [];
    for (const c of specs) {
      const t = trimOf.get(`${c.sourceEntryId}:${c.kind}`);
      const startMs = Math.max(0, c.startMs + (t?.startDeltaMs ?? 0));
      const endMs = Math.max(startMs + 500, c.endMs + (t?.endDeltaMs ?? 0));
      const [row] = await tx
        .insert(s.clips)
        .values({
          gameId,
          kind: c.kind,
          startMs,
          endMs,
          sourceEntryId: c.sourceEntryId,
          paIndex: c.paIndex,
          title: c.title,
          auto: true,
        })
        .onConflictDoUpdate({
          target: [s.clips.sourceEntryId, s.clips.kind],
          targetWhere: sql`auto`,
          set: { startMs, endMs, paIndex: c.paIndex, title: c.title, gameId },
        })
        .returning({ id: s.clips.id });
      keep.push(row!.id);
      const seen = new Set<string>();
      for (const p of c.players) {
        const key = `${p.playerId}:${p.role}`;
        if (seen.has(key)) continue;
        seen.add(key);
        playerRows.push({ clipId: row!.id, playerId: p.playerId, role: p.role });
      }
    }
    const autoClipIds = await tx
      .select({ id: s.clips.id })
      .from(s.clips)
      .where(and(eq(s.clips.gameId, gameId), eq(s.clips.auto, true)));
    const stale = autoClipIds.map((c) => c.id).filter((id) => !keep.includes(id));
    if (stale.length) await tx.delete(s.clips).where(inArray(s.clips.id, stale));
    if (keep.length) await tx.delete(s.clipPlayers).where(inArray(s.clipPlayers.clipId, keep));
    for (let i = 0; i < playerRows.length; i += 1000) {
      await tx.insert(s.clipPlayers).values(playerRows.slice(i, i + 1000));
    }

    // ── Per-game stat lines ──
    await tx.delete(s.playerGameBatting).where(eq(s.playerGameBatting.gameId, gameId));
    await tx.delete(s.playerGamePitching).where(eq(s.playerGamePitching.gameId, gameId));
    const sideOfBatter = new Map<string, "away" | "home">();
    for (const side of ["away", "home"] as const) {
      for (const slot of game.lineups![side]) sideOfBatter.set(slot.playerId, side);
      for (const slot of replay.state.lineups[side]) sideOfBatter.set(slot.playerId, side);
    }
    for (const pa of replay.plateAppearances) sideOfBatter.set(pa.batterId, pa.battingSide);
    for (const r of replay.runs) sideOfBatter.set(r.playerId, r.battingSide);

    const batting = [...battingLinesForGame(replay)].flatMap(([playerId, line]) => {
      const side = sideOfBatter.get(playerId);
      return side ? [{ gameId, playerId, teamId: teamOf[side], line }] : [];
    });
    if (batting.length) await tx.insert(s.playerGameBatting).values(batting);

    const sideOfPitcher = new Map<string, "away" | "home">([
      [game.lineups!.awayPitcherId, "away"],
      [game.lineups!.homePitcherId, "home"],
    ]);
    for (const p of replay.pitches) sideOfPitcher.set(p.pitcherId, other[p.battingSide]);
    for (const e of replay.events) {
      if (e.type === "pitching_change") {
        const row = rowById.get(e.entryId);
        if (row?.playerId && row.team) sideOfPitcher.set(row.playerId, row.team as "away" | "home");
      }
    }
    const pitching = [
      ...pitchingLinesForGame(
        replay,
        { away: game.lineups!.awayPitcherId, home: game.lineups!.homePitcherId },
        rows.map((r) => ({ entryId: r.id, battedBallType: r.battedBallType })),
      ),
    ].flatMap(([playerId, line]) => {
      const side = sideOfPitcher.get(playerId);
      return side ? [{ gameId, playerId, teamId: teamOf[side], line }] : [];
    });
    if (pitching.length) await tx.insert(s.playerGamePitching).values(pitching);

    await tx
      .update(s.games)
      .set({
        awayScore: replay.state.score.away,
        homeScore: replay.state.score.home,
        inning: replay.state.inning,
        half: replay.state.half,
        logError: null,
      })
      .where(eq(s.games.id, gameId));
    return { error: null };
  });
}
