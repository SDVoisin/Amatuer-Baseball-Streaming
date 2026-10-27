/**
 * The game log: what the scorer's tablet reads and writes.
 *
 * Every write is validated by replaying the whole log with the change applied BEFORE it is saved,
 * so the log can never get into an impossible state (e.g. two runners on second).
 */
import crypto from "node:crypto";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  type GameReplay,
  type NewLogEntry,
  currentBatterId,
  currentCatcherId,
  currentPitcherId,
  fieldersOf,
  findTimingIssues,
  newLogEntrySchema,
} from "@diamond/shared";
import { HttpError, assertCanViewGame, requireRole, requireUser } from "../auth.js";
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";
import { loadLog, rebuildGame, replayFromDb } from "../services/rebuild.js";
import { playerNames } from "./games.js";

type LogRow = typeof s.logEntries.$inferSelect;
const uuid = z.string().uuid();

function inputToColumns(input: NewLogEntry): Partial<LogRow> {
  const base = {
    kind: input.kind,
    moves: input.moves ?? null,
    videoTimeMs: input.videoTimeMs ?? null,
  };
  if (input.kind === "pitch") {
    return {
      ...base,
      type: input.result,
      outcome: input.outcome ?? null,
      rbi: input.rbi ?? null,
      runsCountOnThirdOut: input.runsCountOnThirdOut ?? null,
      pitchType: input.pitchType ?? null,
      velocityMph: input.velocityMph ?? null,
      zoneX: input.zoneX ?? null,
      zoneY: input.zoneY ?? null,
      battedBallType: input.battedBallType ?? null,
      sprayAngle: input.sprayAngle ?? null,
      sprayDistanceFt: input.sprayDistanceFt ?? null,
      fielderIds: input.fielderIds ?? null,
      playEndMs: input.playEndMs ?? null,
      spinRpm: input.spinRpm ?? null,
      exitVeloMph: input.exitVeloMph ?? null,
      launchAngle: input.launchAngle ?? null,
    };
  }
  if (input.kind === "pa_result") {
    return { ...base, type: "pa_result", outcome: input.outcome, rbi: input.rbi ?? null };
  }
  return {
    ...base,
    type: input.type,
    team: input.team ?? null,
    slot: input.slot ?? null,
    playerId: input.playerId ?? null,
    position: input.position ?? null,
    replaceRunnerOn: input.replaceRunnerOn ?? null,
  };
}

/** Blank row with every column, so a candidate can be replayed before it's saved. */
function candidateRow(gameId: string, seq: number, cols: Partial<LogRow>): LogRow {
  return {
    id: crypto.randomUUID(),
    gameId,
    seq,
    kind: "pitch",
    type: "",
    outcome: null,
    moves: null,
    rbi: null,
    runsCountOnThirdOut: null,
    team: null,
    slot: null,
    playerId: null,
    position: null,
    replaceRunnerOn: null,
    pitchType: null,
    velocityMph: null,
    zoneX: null,
    zoneY: null,
    battedBallType: null,
    sprayAngle: null,
    sprayDistanceFt: null,
    fielderIds: null,
    spinRpm: null,
    exitVeloMph: null,
    launchAngle: null,
    videoTimeMs: null,
    playEndMs: null,
    version: 1,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...cols,
  };
}

async function validate(db: Db, gameId: string, rows: LogRow[]) {
  const { replay, error } = await replayFromDb(db, gameId, rows);
  if (!replay) throw new HttpError(422, error ?? "Lineups are not set");
  return replay;
}

/** Everything the tagging console needs to draw the current situation. */
export async function logView(db: Db, gameId: string) {
  const { game, rows, replay, error } = await replayFromDb(db, gameId);
  const ids = new Set<string>();
  if (game.lineups) {
    for (const side of ["away", "home"] as const) game.lineups[side].forEach((x) => ids.add(x.playerId));
    ids.add(game.lineups.awayPitcherId);
    ids.add(game.lineups.homePitcherId);
  }
  rows.forEach((r) => r.playerId && ids.add(r.playerId));
  if (replay) {
    replay.state.lineups.away.forEach((x) => ids.add(x.playerId));
    replay.state.lineups.home.forEach((x) => ids.add(x.playerId));
  }
  const names = await playerNames(db, [...ids]);
  return {
    game: { id: game.id, status: game.status, lineups: game.lineups },
    entries: rows,
    error,
    players: names,
    state: replay ? stateSummary(replay) : null,
    plateAppearances: replay?.plateAppearances.map((pa) => ({
      index: pa.index,
      batterId: pa.batterId,
      pitcherId: pa.pitcherId,
      inning: pa.before.inning,
      half: pa.before.half,
      outcome: pa.outcome,
      rbi: pa.rbi,
      pitchEntryIds: pa.pitchEntryIds,
      endEntryId: pa.endEntryId,
    })),
    timingIssues: replay
      ? findTimingIssues(
          replay.pitches.map((p) => ({ entryId: p.entryId })),
          rows.filter((r) => r.kind === "pitch" && r.videoTimeMs !== null).map((r) => ({ entryId: r.id, timeMs: r.videoTimeMs! })),
        )
      : [],
  };
}

function stateSummary(replay: GameReplay) {
  const st = replay.state;
  return {
    inning: st.inning,
    half: st.half,
    outs: st.outs,
    balls: st.balls,
    strikes: st.strikes,
    score: st.score,
    bases: {
      1: st.bases[1]?.playerId ?? null,
      2: st.bases[2]?.playerId ?? null,
      3: st.bases[3]?.playerId ?? null,
    },
    batterId: currentBatterId(st),
    pitcherId: currentPitcherId(st),
    catcherId: currentCatcherId(st),
    fielders: fieldersOf(st),
    lineups: st.lineups,
    battingIndex: st.battingIndex,
    pitchers: st.pitcher,
    pitchesInPa: replay.currentPa?.pitchEntryIds.length ?? 0,
    pitchCounts: replay.pitches.reduce<Record<string, number>>((acc, p) => {
      acc[p.pitcherId] = (acc[p.pitcherId] ?? 0) + 1;
      return acc;
    }, {}),
  };
}

export async function logRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.get("/api/games/:id/log", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    await assertCanViewGame(db, user, id);
    return logView(db, id);
  });

  /** Append an entry (or insert it after `afterEntryId`). */
  app.post("/api/games/:id/log", async (req) => {
    const user = requireRole(req, "operator");
    const { id: gameId } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ entry: newLogEntrySchema, afterEntryId: uuid.optional() }).parse(req.body);
    const rows = await loadLog(db, gameId);

    let seq: number;
    let insertAt = rows.length;
    if (body.afterEntryId) {
      const i = rows.findIndex((r) => r.id === body.afterEntryId);
      if (i === -1) throw new HttpError(404, "Entry to insert after was not found");
      const next = rows[i + 1];
      seq = next ? (rows[i]!.seq + next.seq) / 2 : rows[i]!.seq + 1;
      insertAt = i + 1;
    } else {
      seq = (rows.at(-1)?.seq ?? 0) + 1;
    }
    const cols = inputToColumns(body.entry);
    const candidate = candidateRow(gameId, seq, cols);
    await validate(db, gameId, [...rows.slice(0, insertAt), candidate, ...rows.slice(insertAt)]);

    const [saved] = await db
      .insert(s.logEntries)
      .values({ ...cols, id: candidate.id, gameId, seq, kind: cols.kind!, type: cols.type!, createdBy: user.id })
      .returning();
    await db.update(s.games).set({ status: "tagging" }).where(and(eq(s.games.id, gameId), eq(s.games.status, "scheduled")));
    await rebuildGame(db, gameId);
    return { entry: saved, view: await logView(db, gameId) };
  });

  /** Change an entry (e.g. fix the pitch type, nudge the time, change the outcome). */
  app.patch("/api/log/:entryId", async (req) => {
    const user = requireRole(req, "operator");
    const { entryId } = z.object({ entryId: uuid }).parse(req.params);
    const body = z.object({ entry: newLogEntrySchema }).parse(req.body);
    const [existing] = await db.select().from(s.logEntries).where(eq(s.logEntries.id, entryId));
    if (!existing) throw new HttpError(404, "Entry not found");
    if (existing.kind !== body.entry.kind) throw new HttpError(400, "An entry can't change kind; remove it and add a new one");
    const cols = inputToColumns(body.entry);
    const rows = await loadLog(db, existing.gameId);
    await validate(
      db,
      existing.gameId,
      rows.map((r) => (r.id === entryId ? { ...r, ...cols } : r)),
    );
    await db.insert(s.logEntryHistory).values({ entryId, gameId: existing.gameId, action: "update", previous: existing, changedBy: user.id });
    const [saved] = await db
      .update(s.logEntries)
      .set({ ...cols, version: existing.version + 1, updatedAt: new Date() })
      .where(eq(s.logEntries.id, entryId))
      .returning();
    await rebuildGame(db, existing.gameId);
    return { entry: saved, view: await logView(db, existing.gameId) };
  });

  /** Quick timing fix from the QC screen: set when the pitch happened. */
  app.patch("/api/log/:entryId/time", async (req) => {
    const user = requireRole(req, "operator");
    const { entryId } = z.object({ entryId: uuid }).parse(req.params);
    const body = z.object({ videoTimeMs: z.number().int().min(0).nullable(), playEndMs: z.number().int().min(0).nullish() }).parse(req.body);
    const [existing] = await db.select().from(s.logEntries).where(eq(s.logEntries.id, entryId));
    if (!existing) throw new HttpError(404, "Entry not found");
    await db.insert(s.logEntryHistory).values({ entryId, gameId: existing.gameId, action: "update", previous: existing, changedBy: user.id });
    await db
      .update(s.logEntries)
      .set({ videoTimeMs: body.videoTimeMs, ...(body.playEndMs !== undefined && { playEndMs: body.playEndMs }), version: existing.version + 1, updatedAt: new Date() })
      .where(eq(s.logEntries.id, entryId));
    await rebuildGame(db, existing.gameId);
    return { ok: true };
  });

  app.delete("/api/log/:entryId", async (req) => {
    const user = requireRole(req, "operator");
    const { entryId } = z.object({ entryId: uuid }).parse(req.params);
    const [existing] = await db.select().from(s.logEntries).where(eq(s.logEntries.id, entryId));
    if (!existing) throw new HttpError(404, "Entry not found");
    const rows = await loadLog(db, existing.gameId);
    await validate(db, existing.gameId, rows.filter((r) => r.id !== entryId));
    await db.insert(s.logEntryHistory).values({ entryId, gameId: existing.gameId, action: "delete", previous: existing, changedBy: user.id });
    await db.delete(s.logEntries).where(eq(s.logEntries.id, entryId));
    await rebuildGame(db, existing.gameId);
    return { view: await logView(db, existing.gameId) };
  });

  /** Undo the last entry (the most common correction while tagging live). */
  app.post("/api/games/:id/log/undo", async (req) => {
    const user = requireRole(req, "operator");
    const { id: gameId } = z.object({ id: uuid }).parse(req.params);
    const [last] = await db.select().from(s.logEntries).where(eq(s.logEntries.gameId, gameId)).orderBy(desc(s.logEntries.seq)).limit(1);
    if (!last) throw new HttpError(400, "Nothing to undo");
    await db.insert(s.logEntryHistory).values({ entryId: last.id, gameId, action: "delete", previous: last, changedBy: user.id });
    await db.delete(s.logEntries).where(eq(s.logEntries.id, last.id));
    await rebuildGame(db, gameId);
    return { view: await logView(db, gameId) };
  });

  /** Entries after a given one, for clients syncing incrementally. */
  app.get("/api/games/:id/log/since/:seq", async (req) => {
    const user = requireUser(req);
    const p = z.object({ id: uuid, seq: z.coerce.number() }).parse(req.params);
    await assertCanViewGame(db, user, p.id);
    return {
      entries: await db
        .select()
        .from(s.logEntries)
        .where(and(eq(s.logEntries.gameId, p.id), gt(s.logEntries.seq, p.seq)))
        .orderBy(asc(s.logEntries.seq)),
    };
  });
}
