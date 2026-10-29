/**
 * Live production: the score-bug state, the command bus to field servers, and helpers shared by
 * the field-server routes and the control-room routes.
 */
import { EventEmitter } from "node:events";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  type BattingLine,
  DEFAULT_RECORDING,
  EMPTY_LIVE,
  type FieldCommandType,
  type LiveGameState,
  type LiveState,
  type RecordingConfig,
  addBatting,
  battingRates,
  currentBatterId,
  currentPitcherId,
  emptyBattingLine,
  formatAvg,
  recordingConfigSchema,
} from "@diamond/shared";
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";
import { replayFromDb } from "./rebuild.js";

type Game = typeof s.games.$inferSelect;

/** A field server counts as online if it checked in within this window. */
export const ONLINE_WINDOW_MS = 30_000;

export const recordingFor = (g: Pick<Game, "recording">): RecordingConfig => recordingConfigSchema.parse(g.recording ?? DEFAULT_RECORDING);
export const liveFor = (g: Pick<Game, "live">): LiveState => ({ ...EMPTY_LIVE, ...(g.live ?? {}) });

export async function updateLive(db: Db, gameId: string, patch: (cur: LiveState) => Partial<LiveState>) {
  return db.transaction(async (tx) => {
    const [g] = await tx.select({ live: s.games.live }).from(s.games).where(eq(s.games.id, gameId)).for("update");
    if (!g) return null;
    const cur = liveFor(g);
    const next = { ...cur, ...patch(cur) };
    await tx.update(s.games).set({ live: next }).where(eq(s.games.id, gameId));
    liveStateCache.delete(gameId);
    return next;
  });
}

// ─── Command bus ────────────────────────────────────────────────────────────

/** Wakes a field server's waiting heartbeat as soon as a command is queued for it. */
export const commandBus = new EventEmitter();
commandBus.setMaxListeners(500);

export async function enqueueCommand(
  db: Db,
  fieldServerId: string,
  cmd: { type: FieldCommandType; gameId: string | null; payload?: Record<string, unknown>; createdBy?: string },
) {
  const [row] = await db
    .insert(s.fieldCommands)
    .values({ fieldServerId, gameId: cmd.gameId, type: cmd.type, payload: cmd.payload ?? {}, createdBy: cmd.createdBy })
    .returning();
  commandBus.emit(fieldServerId);
  return row!;
}

/** The field server for a game: the one at the game's field that checked in most recently. */
export async function fieldServerForGame(db: Db, game: Pick<Game, "fieldId">) {
  if (!game.fieldId) return null;
  const [server] = await db
    .select()
    .from(s.fieldServers)
    .where(eq(s.fieldServers.fieldId, game.fieldId))
    .orderBy(desc(s.fieldServers.lastSeenAt))
    .limit(1);
  return server ?? null;
}

export const isOnline = (server: { lastSeenAt: Date | null } | null) =>
  Boolean(server?.lastSeenAt && Date.now() - server.lastSeenAt.getTime() < ONLINE_WINDOW_MS);

// ─── Score-bug state ────────────────────────────────────────────────────────

// The overlay polls about once a second per viewer; replays are cheap but not free.
const liveStateCache = new Map<string, { at: number; value: LiveGameState }>();
export const invalidateLiveState = (gameId: string) => liveStateCache.delete(gameId);

export async function liveGameState(db: Db, gameId: string): Promise<LiveGameState> {
  const hit = liveStateCache.get(gameId);
  if (hit && Date.now() - hit.at < 800) return hit.value;

  const { game, rows, replay } = await replayFromDb(db, gameId);
  const teams = await db.select().from(s.teams).where(inArray(s.teams.id, [game.awayTeamId, game.homeTeamId]));
  const away = teams.find((t) => t.id === game.awayTeamId)!;
  const home = teams.find((t) => t.id === game.homeTeamId)!;
  const live = liveFor(game);

  let batter: LiveGameState["batter"] = null;
  let pitcher: LiveGameState["pitcher"] = null;
  let lastPitch: LiveGameState["lastPitch"] = null;
  const st = replay?.state;
  if (replay && st) {
    const batterId = currentBatterId(st);
    const pitcherId = currentPitcherId(st);
    const people = await db.select().from(s.players).where(inArray(s.players.id, [batterId, pitcherId]));
    const jerseys = await db
      .select({ playerId: s.rosterEntries.playerId, jersey: s.rosterEntries.jerseyNumber })
      .from(s.rosterEntries)
      .where(and(inArray(s.rosterEntries.playerId, [batterId, pitcherId]), inArray(s.rosterEntries.teamId, [game.awayTeamId, game.homeTeamId])));
    const num = (id: string) => jerseys.find((j) => j.playerId === id)?.jersey ?? null;
    const name = (id: string) => {
      const p = people.find((x) => x.id === id);
      return p ? `${p.firstName} ${p.lastName}` : "";
    };

    // Today: hits-at-bats so far this game.
    let h = 0;
    let ab = 0;
    for (const pa of replay.plateAppearances) {
      if (pa.batterId !== batterId || !pa.outcome) continue;
      if (!["walk", "intentional_walk", "hit_by_pitch", "sac_fly", "sac_bunt", "catcher_interference"].includes(pa.outcome)) ab++;
      if (["single", "double", "triple", "home_run"].includes(pa.outcome)) h++;
    }
    // Season line from other games (this game's line is shown as "today").
    const lines = await db.select({ line: s.playerGameBatting.line, gameId: s.playerGameBatting.gameId }).from(s.playerGameBatting).where(eq(s.playerGameBatting.playerId, batterId));
    const season = lines.filter((l) => l.gameId !== gameId).reduce<BattingLine>((acc, l) => addBatting(acc, l.line), emptyBattingLine());
    const r = battingRates(season);
    batter = {
      id: batterId,
      name: name(batterId),
      number: num(batterId),
      today: ab || h ? `${h}-${ab} TODAY` : "FIRST AB",
      season: season.AB > 0 ? `${formatAvg(r.AVG)} AVG  ${season.HR} HR  ${season.RBI} RBI` : null,
    };
    pitcher = {
      id: pitcherId,
      name: name(pitcherId),
      number: num(pitcherId),
      pitches: replay.pitches.filter((p) => p.pitcherId === pitcherId).length,
    };
    const lastRow = [...rows].reverse().find((r) => r.kind === "pitch");
    if (lastRow) lastPitch = { result: lastRow.type, pitchType: lastRow.pitchType, velocityMph: lastRow.velocityMph };
  }

  const value: LiveGameState = {
    gameId,
    status: live.status,
    away: { name: away.name, shortName: away.shortName, color: away.color, score: st?.score.away ?? game.awayScore },
    home: { name: home.name, shortName: home.shortName, color: home.color, score: st?.score.home ?? game.homeScore },
    inning: st?.inning ?? 1,
    half: st?.half ?? "top",
    outs: st?.outs ?? 0,
    balls: st?.balls ?? 0,
    strikes: st?.strikes ?? 0,
    bases: { 1: Boolean(st?.bases[1]), 2: Boolean(st?.bases[2]), 3: Boolean(st?.bases[3]) },
    batter,
    pitcher,
    lastPitch,
    overlayVisible: live.overlayVisible,
    overlayPosition: recordingFor(game).overlayPosition,
    updatedAt: new Date().toISOString(),
  };
  liveStateCache.set(gameId, { at: Date.now(), value });
  return value;
}
