/**
 * Training programs, workout logging and alumni.
 *
 * Staff build programs (or import the program workbook), assign them to players and see the
 * team's training load. A player logs their own workouts; staff can log or correct anyone's.
 * Parents can see their player's program and log but not change them.
 *
 *   GET    /api/exercise-library
 *   GET    /api/programs                         list
 *   POST   /api/programs                         create (ProgramBody)
 *   POST   /api/programs/import?filename=        raw .xlsx body → new program + library
 *   GET    /api/programs/:id                     program and who's on it
 *   PUT    /api/programs/:id                     save (ProgramBody)
 *   PATCH  /api/programs/:id                     { archived }
 *   DELETE /api/programs/:id                     only when nothing has been logged
 *   PUT    /api/programs/:id/assignments         { playerIds, startDate }
 *   DELETE /api/players/:id/program              take a player off their program
 *   GET    /api/players/:id/program              their program, where they are, what they've logged
 *   PUT    /api/players/:id/program/logs         { logs: ProgramLogInput[] }
 *   PUT    /api/players/:id/program/sessions     ProgramSessionInput
 *   GET    /api/players/:id/program/progress     weekly load and each lift's history
 *   GET    /api/dev/program-load?teamId=         this week's load for every player
 *   GET    /api/alumni                           alumni, and former players who could be
 *   POST   /api/alumni                           a new alumnus (and, with an email, their login)
 *   POST   /api/alumni/:id/account               { email? }: create their login, or a fresh link
 *   PATCH  /api/players/:id/alumni               { alumni, alumniYear?, nowAt? }
 */
import type { Readable } from "node:stream";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  LIFTS,
  type ProgramBlock,
  type ProgramBody,
  addDays,
  liftMetricKey,
  matchLift,
  programBodySchema,
  programLogSchema,
  programPosition,
  programSessionSchema,
  sessionLoad,
  setOneRepMax,
  volumeLoad,
  weekOf,
  weeklyLoad,
} from "@diamond/shared";
import { type AuthUser, HttpError, isStaff, linkedPlayerIds, requireRole, requireUser } from "../auth.js";
import { schema as s } from "../db/client.js";
import { readProgramWorkbook } from "../services/program-import.js";
import { issueToken } from "./auth.js";
import { ALUMNI } from "./development.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const staff = (req: Parameters<typeof requireRole>[0]) => requireRole(req, "coach", "operator");
const MAX_WORKBOOK = 15 * 1024 * 1024;

/** Today in the league's time zone isn't needed here: a workout's date comes from the device. */
const todayIso = () => new Date().toISOString().slice(0, 10);

/** Every block, day and exercise id must be unique: logs point at them. */
function checkIds(body: ProgramBody) {
  const seen = new Set<string>();
  const add = (id: string, what: string) => {
    if (seen.has(id)) throw new HttpError(400, `Two ${what}s share an id (${id}); reload and try again`);
    seen.add(id);
  };
  for (const b of body.blocks) {
    add(b.id, "block");
    for (const d of b.days) {
      add(d.id, "day");
      for (const e of d.exercises) add(e.id, "exercise");
    }
  }
}

const programCounts = (blocks: ProgramBlock[]) => ({
  blocks: blocks.length,
  weeks: blocks.reduce((n, b) => n + b.weeks, 0),
  days: blocks.reduce((n, b) => n + b.days.length, 0),
  exercises: blocks.reduce((n, b) => n + b.days.reduce((m, d) => m + d.exercises.length, 0), 0),
});

function findExercise(blocks: ProgramBlock[], exerciseId: string) {
  for (const b of blocks) for (const d of b.days) for (const e of d.exercises) if (e.id === exerciseId) return { block: b, day: d, exercise: e };
  return null;
}

export async function programRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  /** May this user see (view) or log for (write) this player's workouts? */
  async function access(user: AuthUser, playerId: string): Promise<"write" | "view"> {
    if (isStaff(user)) return "write";
    if (user.role === "player" || user.role === "parent") {
      const [link] = await db
        .select({ relation: s.userPlayers.relation })
        .from(s.userPlayers)
        .where(and(eq(s.userPlayers.userId, user.id), eq(s.userPlayers.playerId, playerId)));
      if (link) return link.relation === "self" ? "write" : "view";
    }
    throw new HttpError(403, "You can only see your own workouts");
  }

  async function assignmentFor(playerId: string) {
    const [row] = await db
      .select({ a: s.programAssignments, p: s.programs })
      .from(s.programAssignments)
      .innerJoin(s.programs, eq(s.programs.id, s.programAssignments.programId))
      .where(eq(s.programAssignments.playerId, playerId));
    return row ? { ...row.a, program: { ...row.p, blocks: row.p.blocks as ProgramBlock[] } } : null;
  }

  async function upsertLibrary(items: { name: string; category: string; link: string | null; notes: string | null; defaultSets: string | null }[]) {
    if (!items.length) return;
    const existing = await db.select().from(s.exerciseLibrary);
    const byName = new Map(existing.map((e) => [e.name.toLowerCase(), e]));
    const fresh = items.filter((i) => !byName.has(i.name.toLowerCase()));
    for (let i = 0; i < fresh.length; i += 200) await db.insert(s.exerciseLibrary).values(fresh.slice(i, i + 200)).onConflictDoNothing();
    // Fill in links and notes the library didn't have yet; a coach's own edits are kept.
    for (const item of items) {
      const e = byName.get(item.name.toLowerCase());
      if (e && ((!e.link && item.link) || (!e.notes && item.notes))) {
        await db
          .update(s.exerciseLibrary)
          .set({ link: e.link ?? item.link, notes: e.notes ?? item.notes })
          .where(eq(s.exerciseLibrary.id, e.id));
      }
    }
  }

  // ─── Library and programs (staff) ───────────────────────────────────────────

  app.get("/api/exercise-library", async (req) => {
    staff(req);
    const rows = await db.select().from(s.exerciseLibrary).orderBy(asc(s.exerciseLibrary.name));
    return { exercises: rows.map((r) => ({ id: r.id, name: r.name, category: r.category, link: r.link, notes: r.notes, defaultSets: r.defaultSets })) };
  });

  app.get("/api/programs", async (req) => {
    staff(req);
    const rows = await db.select().from(s.programs).orderBy(desc(s.programs.updatedAt));
    const counts = (await db.execute(sql`select program_id, count(*)::int as n from program_assignments group by program_id`)).rows as { program_id: string; n: number }[];
    const players = new Map(counts.map((c) => [c.program_id, c.n]));
    return {
      programs: rows.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        archived: Boolean(p.archivedAt),
        updatedAt: p.updatedAt,
        players: players.get(p.id) ?? 0,
        ...programCounts(p.blocks as ProgramBlock[]),
      })),
    };
  });

  app.post("/api/programs", async (req) => {
    const user = staff(req);
    const body = programBodySchema.parse(req.body);
    checkIds(body);
    const [row] = await db
      .insert(s.programs)
      .values({ name: body.name, description: body.description, notes: body.notes, warmup: body.warmup, blocks: body.blocks, createdBy: user.id })
      .returning({ id: s.programs.id });
    return { id: row!.id };
  });

  /** Import the program workbook: a new program, and its exercise library added to ours. */
  app.post("/api/programs/import", async (req) => {
    const user = staff(req);
    const { filename } = z.object({ filename: z.string().min(1).max(200) }).parse(req.query);
    if (!/\.xlsx$/i.test(filename)) throw new HttpError(400, "Choose the program as an Excel workbook (.xlsx)");
    if (!req.body || typeof (req.body as Readable).pipe !== "function") throw new HttpError(400, "Send the file as application/octet-stream");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req.body as Readable) {
      size += (chunk as Buffer).length;
      if (size > MAX_WORKBOOK) throw new HttpError(413, "Workbooks up to 15 MB, please");
      chunks.push(chunk as Buffer);
    }
    let imported;
    try {
      imported = await readProgramWorkbook(Buffer.concat(chunks), filename);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    const body = programBodySchema.parse(imported.program);
    await upsertLibrary(imported.library);
    const [row] = await db
      .insert(s.programs)
      .values({ name: body.name, description: body.description, notes: body.notes, warmup: body.warmup, blocks: body.blocks, createdBy: user.id })
      .returning({ id: s.programs.id });
    return { id: row!.id, summary: imported.summary };
  });

  app.get("/api/programs/:id", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    const [p] = await db.select().from(s.programs).where(eq(s.programs.id, id));
    if (!p) throw new HttpError(404, "Program not found");
    if (!isStaff(user)) {
      // Players and parents may read the program they (or their player) are on.
      const mine = await linkedPlayerIds(db, user.id);
      const on = mine.length
        ? await db.select({ id: s.programAssignments.playerId }).from(s.programAssignments).where(and(eq(s.programAssignments.programId, id), inArray(s.programAssignments.playerId, mine)))
        : [];
      if (!on.length) throw new HttpError(403, "You don't have access to this program");
    }
    const assigned = isStaff(user)
      ? await db
          .select({ playerId: s.programAssignments.playerId, startDate: s.programAssignments.startDate, firstName: s.players.firstName, lastName: s.players.lastName })
          .from(s.programAssignments)
          .innerJoin(s.players, eq(s.players.id, s.programAssignments.playerId))
          .where(eq(s.programAssignments.programId, id))
          .orderBy(asc(s.players.lastName), asc(s.players.firstName))
      : [];
    const [logged] = (await db.execute(sql`select count(*)::int as n from program_logs where program_id = ${id}`)).rows as { n: number }[];
    return {
      program: { id: p.id, name: p.name, description: p.description ?? undefined, notes: p.notes ?? undefined, warmup: p.warmup, blocks: p.blocks, archived: Boolean(p.archivedAt), updatedAt: p.updatedAt },
      assigned,
      logged: logged?.n ?? 0,
    };
  });

  app.put("/api/programs/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const body = programBodySchema.parse(req.body);
    checkIds(body);
    const [row] = await db
      .update(s.programs)
      .set({ name: body.name, description: body.description ?? null, notes: body.notes ?? null, warmup: body.warmup, blocks: body.blocks, updatedAt: new Date() })
      .where(eq(s.programs.id, id))
      .returning({ id: s.programs.id, updatedAt: s.programs.updatedAt });
    if (!row) throw new HttpError(404, "Program not found");
    // New exercises typed into the program join the library.
    const names = body.blocks.flatMap((b) => b.days.flatMap((d) => d.exercises.map((e) => ({ name: e.name, category: "lifting", link: e.link ?? null, notes: e.notes ?? null, defaultSets: null }))));
    await upsertLibrary(names);
    return { ok: true, updatedAt: row.updatedAt };
  });

  app.patch("/api/programs/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const { archived } = z.object({ archived: z.boolean() }).parse(req.body);
    await db.update(s.programs).set({ archivedAt: archived ? new Date() : null }).where(eq(s.programs.id, id));
    return { ok: true };
  });

  app.delete("/api/programs/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const [logged] = (await db.execute(sql`select count(*)::int as n from program_logs where program_id = ${id}`)).rows as { n: number }[];
    if (logged?.n) throw new HttpError(409, "Players have logged workouts on this program. Archive it instead, so their history stays.");
    await db.delete(s.programs).where(eq(s.programs.id, id));
    return { ok: true };
  });

  app.put("/api/programs/:id/assignments", async (req) => {
    const user = staff(req);
    const { id } = idParam.parse(req.params);
    const body = z.object({ playerIds: z.array(uuid).min(1).max(300), startDate: isoDate }).parse(req.body);
    const [p] = await db.select({ id: s.programs.id }).from(s.programs).where(eq(s.programs.id, id));
    if (!p) throw new HttpError(404, "Program not found");
    for (const playerId of body.playerIds) {
      await db
        .insert(s.programAssignments)
        .values({ playerId, programId: id, startDate: body.startDate, assignedBy: user.id })
        .onConflictDoUpdate({ target: s.programAssignments.playerId, set: { programId: id, startDate: body.startDate, assignedBy: user.id } });
    }
    return { ok: true };
  });

  app.delete("/api/players/:id/program", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    await db.delete(s.programAssignments).where(eq(s.programAssignments.playerId, id));
    return { ok: true };
  });

  // ─── A player's workouts ────────────────────────────────────────────────────

  app.get("/api/players/:id/program", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    const can = await access(user, id);
    const assignment = await assignmentFor(id);
    // Latest estimated max per tracked lift, for turning "@80%" into a weight.
    const maxes = (
      await db.execute(sql`
        select distinct on (metric) metric, value from dev_metrics
        where player_id = ${id} and metric like 'lift_%'
        order by metric, measured_on desc, created_at desc`)
    ).rows as { metric: string; value: number }[];
    const maxByLift: Record<string, number> = {};
    for (const l of LIFTS) {
      const m = maxes.find((x) => x.metric === liftMetricKey(l.key));
      if (m) maxByLift[l.key] = m.value;
    }
    if (!assignment) return { canLog: can === "write", assignment: null, maxes: maxByLift };
    const logs = await db.select().from(s.programLogs).where(and(eq(s.programLogs.playerId, id), eq(s.programLogs.programId, assignment.programId)));
    const sessions = await db.select().from(s.programSessions).where(and(eq(s.programSessions.playerId, id), eq(s.programSessions.programId, assignment.programId)));
    const p = assignment.program;
    return {
      canLog: can === "write",
      assignment: { programId: assignment.programId, startDate: assignment.startDate },
      program: { id: p.id, name: p.name, description: p.description ?? undefined, notes: p.notes ?? undefined, warmup: p.warmup, blocks: p.blocks },
      position: programPosition(p.blocks, assignment.startDate, todayIso()),
      logs: logs.map((l) => ({ exerciseId: l.exerciseId, blockId: l.blockId, week: l.week, date: l.date, weight: l.weight, sets: l.sets, reps: l.reps, rpe: l.rpe, done: l.done, volume: l.volume, note: l.note ?? undefined })),
      sessions: sessions.map((x) => ({ dayId: x.dayId, blockId: x.blockId, week: x.week, date: x.date, minutes: x.minutes, rpe: x.rpe, notes: x.notes ?? undefined, load: sessionLoad(x) })),
      maxes: maxByLift,
    };
  });

  app.put("/api/players/:id/program/logs", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    if ((await access(user, id)) !== "write") throw new HttpError(403, "Only the player or staff can log workouts");
    const { logs } = z.object({ logs: z.array(programLogSchema).min(1).max(80) }).parse(req.body);
    const assignment = await assignmentFor(id);
    if (!assignment) throw new HttpError(409, "This player isn't on a program");
    const saved = [];
    for (const l of logs) {
      const found = findExercise(assignment.program.blocks, l.exerciseId);
      if (!found || found.block.id !== l.blockId) throw new HttpError(400, "That exercise isn't in the player's program any more; reload the page");
      if (l.week > found.block.weeks) throw new HttpError(400, `${found.block.name} has ${found.block.weeks} weeks`);
      const prescription = found.exercise.sets[l.week - 1] ?? "";
      const cell = and(eq(s.programLogs.playerId, id), eq(s.programLogs.exerciseId, l.exerciseId), eq(s.programLogs.week, l.week));
      // Nothing left in it: clear the entry.
      if (l.weight == null && l.rpe == null && !l.done && !l.note) {
        await db.delete(s.programLogs).where(cell);
        saved.push({ exerciseId: l.exerciseId, week: l.week, cleared: true });
        continue;
      }
      const volume = found.exercise.track === "weight" ? volumeLoad(prescription, l) : null;
      const values = {
        date: l.date,
        exercise: found.exercise.name,
        prescription,
        weight: l.weight,
        sets: l.sets,
        reps: l.reps,
        rpe: l.rpe,
        done: l.done,
        volume,
        note: l.note ?? null,
        loggedBy: user.id,
        updatedAt: new Date(),
      };
      await db
        .insert(s.programLogs)
        .values({ playerId: id, programId: assignment.programId, blockId: l.blockId, exerciseId: l.exerciseId, week: l.week, ...values })
        .onConflictDoUpdate({ target: [s.programLogs.playerId, s.programLogs.exerciseId, s.programLogs.week], set: { ...values, programId: assignment.programId, blockId: l.blockId } });
      saved.push({ exerciseId: l.exerciseId, week: l.week, volume });
    }
    return { saved };
  });

  app.put("/api/players/:id/program/sessions", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    if ((await access(user, id)) !== "write") throw new HttpError(403, "Only the player or staff can log workouts");
    const body = programSessionSchema.parse(req.body);
    const assignment = await assignmentFor(id);
    if (!assignment) throw new HttpError(409, "This player isn't on a program");
    const block = assignment.program.blocks.find((b) => b.id === body.blockId);
    const day = block?.days.find((d) => d.id === body.dayId);
    if (!block || !day) throw new HttpError(400, "That day isn't in the player's program any more; reload the page");
    const cell = and(eq(s.programSessions.playerId, id), eq(s.programSessions.dayId, body.dayId), eq(s.programSessions.week, body.week));
    if (body.minutes == null && body.rpe == null && !body.notes) {
      await db.delete(s.programSessions).where(cell);
      return { cleared: true };
    }
    const values = { date: body.date, title: day.title, minutes: body.minutes, rpe: body.rpe, notes: body.notes ?? null, loggedBy: user.id, updatedAt: new Date() };
    await db
      .insert(s.programSessions)
      .values({ playerId: id, programId: assignment.programId, blockId: body.blockId, dayId: body.dayId, week: body.week, ...values })
      .onConflictDoUpdate({ target: [s.programSessions.playerId, s.programSessions.dayId, s.programSessions.week], set: { ...values, programId: assignment.programId } });
    return { load: sessionLoad(body) };
  });

  /** Weekly load over every program the player has done, and each weighted exercise's history. */
  app.get("/api/players/:id/program/progress", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    await access(user, id);
    const logs = await db.select().from(s.programLogs).where(eq(s.programLogs.playerId, id)).orderBy(asc(s.programLogs.date));
    const sessions = await db.select().from(s.programSessions).where(eq(s.programSessions.playerId, id)).orderBy(asc(s.programSessions.date));
    const weeks = weeklyLoad(sessions, logs);
    const byExercise = new Map<string, { name: string; lift: string | null; points: { date: string; weight: number; reps: number | null; rpe: number | null; e1rm: number | null; volume: number | null; prescription: string }[] }>();
    for (const l of logs) {
      if (l.weight == null) continue;
      const key = l.exercise.toLowerCase();
      let ex = byExercise.get(key);
      if (!ex) byExercise.set(key, (ex = { name: l.exercise, lift: matchLift(l.exercise), points: [] }));
      const reps = l.reps ?? (Number(l.prescription.match(/x\s*(\d+)/i)?.[1]) || null);
      ex.points.push({ date: l.date, weight: l.weight, reps, rpe: l.rpe, e1rm: reps ? setOneRepMax(l.weight, reps) : null, volume: l.volume, prescription: l.prescription });
    }
    const exercises = [...byExercise.values()]
      .map((e) => {
        const first = e.points[0]!;
        const last = e.points[e.points.length - 1]!;
        return { ...e, first: first.weight, last: last.weight, change: last.weight - first.weight };
      })
      .sort((a, b) => Number(Boolean(b.lift)) - Number(Boolean(a.lift)) || b.points.length - a.points.length);
    const rpes = logs.filter((l) => l.rpe != null);
    return {
      weeks,
      exercises,
      totals: {
        sessions: sessions.length,
        volume: Math.round(logs.reduce((n, l) => n + (l.volume ?? 0), 0)),
        sessionLoad: sessions.reduce((n, x) => n + (sessionLoad(x) ?? 0), 0),
        avgExerciseRpe: rpes.length ? Math.round((rpes.reduce((n, l) => n + l.rpe!, 0) / rpes.length) * 10) / 10 : null,
        lastWorkout: [...sessions.map((x) => x.date), ...logs.map((l) => l.date)].sort().pop() ?? null,
      },
    };
  });

  /** The team's week: who's training, how hard, and who jumped. */
  app.get("/api/dev/program-load", async (req) => {
    staff(req);
    const q = z.object({ teamId: z.union([uuid, z.literal(ALUMNI)]).optional(), week: isoDate.optional() }).parse(req.query);
    const week = weekOf(q.week ?? todayIso());
    const from = addDays(week, -21);
    const to = addDays(week, 6);
    const assignments = await db
      .select({ playerId: s.programAssignments.playerId, startDate: s.programAssignments.startDate, programId: s.programs.id, programName: s.programs.name, blocks: s.programs.blocks })
      .from(s.programAssignments)
      .innerJoin(s.programs, eq(s.programs.id, s.programAssignments.programId));
    const ids = assignments.map((a) => a.playerId);
    const sessions = ids.length
      ? await db
          .select()
          .from(s.programSessions)
          .where(and(inArray(s.programSessions.playerId, ids), sql`${s.programSessions.date} between ${from} and ${to}`))
      : [];
    const logs = ids.length
      ? await db
          .select({ playerId: s.programLogs.playerId, date: s.programLogs.date, volume: s.programLogs.volume, rpe: s.programLogs.rpe })
          .from(s.programLogs)
          .where(and(inArray(s.programLogs.playerId, ids), sql`${s.programLogs.date} between ${from} and ${to}`))
      : [];
    const last = ids.length
      ? ((await db.execute(sql`select player_id, max(date)::text as d from (select player_id, date from program_sessions union all select player_id, date from program_logs) x group by player_id`)).rows as { player_id: string; d: string }[])
      : [];
    const lastBy = new Map(last.map((r) => [r.player_id, r.d]));
    const rows = assignments.map((a) => {
      const blocks = a.blocks as ProgramBlock[];
      const mine = sessions.filter((x) => x.playerId === a.playerId);
      const mineLogs = logs.filter((l) => l.playerId === a.playerId);
      // The ratio needs four weeks of history; a player's first weeks show no ratio rather than a "spike".
      const weeks = weeklyLoad(mine, mineLogs);
      const now = weeks.find((w) => w.week === week);
      const pos = programPosition(blocks, a.startDate, addDays(week, 3));
      const block = blocks[pos.blockIndex];
      const planned = block ? block.days.length : 0;
      const rpes = mineLogs.filter((l) => l.date >= week && l.rpe != null);
      return {
        playerId: a.playerId,
        program: { id: a.programId, name: a.programName },
        position: { ...pos, block: block?.name ?? null },
        planned,
        sessions: now?.sessions ?? 0,
        minutes: now?.minutes ?? 0,
        sessionLoad: now?.sessionLoad ?? 0,
        avgRpe: now?.avgRpe ?? null,
        avgExerciseRpe: rpes.length ? Math.round((rpes.reduce((n, l) => n + l.rpe!, 0) / rpes.length) * 10) / 10 : null,
        volume: Math.round(now?.volume ?? 0),
        acwr: now?.acwr ?? null,
        flag: now?.flag ?? null,
        lastWorkout: lastBy.get(a.playerId) ?? null,
        trend: weeks.filter((w) => w.week >= from).map((w) => ({ week: w.week, sessionLoad: w.sessionLoad, volume: Math.round(w.volume) })),
      };
    });
    return { week, rows };
  });

  // ─── Alumni ─────────────────────────────────────────────────────────────────

  app.get("/api/alumni", async (req) => {
    staff(req);
    const alumni = await db.select().from(s.players).where(sql`${s.players.alumniYear} is not null`).orderBy(desc(s.players.alumniYear), asc(s.players.lastName));
    const ids = alumni.map((p) => p.id);
    const headline = ["pitch_velo_mph", "exit_velo_mph", "sprint_60_s", "vertical_in", "lift_trap_bar_deadlift", "lift_back_squat"];
    const latest = ids.length
      ? ((
          await db.execute(sql`
            select distinct on (player_id, metric) player_id, metric, value, measured_on::text as date from dev_metrics
            where player_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) and metric in (${sql.join(headline.map((x) => sql`${x}`), sql`, `)})
            order by player_id, metric, measured_on desc, created_at desc`)
        ).rows as { player_id: string; metric: string; value: number; date: string }[])
      : [];
    const last = ids.length
      ? ((
          await db.execute(sql`
            select player_id, max(date)::text as d, count(*)::int as n from (
              select player_id, date from program_sessions union all select player_id, date from program_logs
              union all select player_id, measured_on as date from dev_metrics union all select player_id, date from tm_sessions
            ) x where player_id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)}) group by player_id`)
        ).rows as { player_id: string; d: string; n: number }[])
      : [];
    const programs = ids.length
      ? await db
          .select({ playerId: s.programAssignments.playerId, name: s.programs.name })
          .from(s.programAssignments)
          .innerJoin(s.programs, eq(s.programs.id, s.programAssignments.programId))
          .where(inArray(s.programAssignments.playerId, ids))
      : [];
    // Former players not yet marked: on an earlier season's roster but no longer on a current team.
    const suggestions = (
      await db.execute(sql`
        with latest_season as (
          select se.id from seasons se join teams t on t.season_id = se.id join roster_entries r on r.team_id = t.id
          order by se.year desc, se.created_at desc limit 1
        ),
        current_players as (
          select r.player_id from roster_entries r join teams t on t.id = r.team_id where t.season_id = (select id from latest_season)
        )
        select p.id, p.first_name as "firstName", p.last_name as "lastName", p.grad_year as "gradYear", max(se.year)::int as "lastSeason"
        from players p join roster_entries r on r.player_id = p.id join teams t on t.id = r.team_id join seasons se on se.id = t.season_id
        where p.alumni_year is null and p.id not in (select player_id from current_players)
        group by p.id order by max(se.year) desc, p.last_name limit 200`)
    ).rows as { id: string; firstName: string; lastName: string; gradYear: number | null; lastSeason: number }[];
    // Their own login, if they have one (relation "self"), for staff to see and re-send.
    const accounts = ids.length
      ? await db
          .select({ playerId: s.userPlayers.playerId, userId: s.users.id, email: s.users.email, hasPassword: sql<boolean>`${s.users.passwordHash} is not null`, disabledAt: s.users.disabledAt, lastLoginAt: s.users.lastLoginAt })
          .from(s.userPlayers)
          .innerJoin(s.users, eq(s.users.id, s.userPlayers.userId))
          .where(and(inArray(s.userPlayers.playerId, ids), eq(s.userPlayers.relation, "self")))
      : [];
    return {
      alumni: alumni.map((p) => ({
        id: p.id,
        firstName: p.firstName,
        lastName: p.lastName,
        gradYear: p.gradYear,
        alumniYear: p.alumniYear,
        nowAt: p.nowAt,
        positions: p.positions,
        primaryPosition: p.primaryPosition,
        throws: p.throws,
        bats: p.bats,
        program: programs.find((x) => x.playerId === p.id)?.name ?? null,
        lastActivity: last.find((x) => x.player_id === p.id)?.d ?? null,
        entries: last.find((x) => x.player_id === p.id)?.n ?? 0,
        metrics: Object.fromEntries(latest.filter((m) => m.player_id === p.id).map((m) => [m.metric, { value: m.value, date: m.date }])),
        account: (() => {
          const a = accounts.find((x) => x.playerId === p.id);
          return a ? { email: a.email, status: a.disabledAt ? "off" : a.hasPassword ? "active" : "invited", lastLoginAt: a.lastLoginAt } : null;
        })(),
      })),
      suggestions,
    };
  });

  /**
   * Give an alumnus their own login: a player account linked only to them, with a one-time welcome
   * link to send. Staff can do this for alumni (not other players: those accounts are the admin's
   * call on the People page). With an account already there, it's a fresh link.
   */
  async function alumniAccount(staffId: string, playerId: string, name: string, email: string | undefined) {
    const [existing] = await db
      .select({ id: s.users.id, hasPassword: sql<boolean>`${s.users.passwordHash} is not null`, disabledAt: s.users.disabledAt, email: s.users.email })
      .from(s.userPlayers)
      .innerJoin(s.users, eq(s.users.id, s.userPlayers.userId))
      .where(and(eq(s.userPlayers.playerId, playerId), eq(s.userPlayers.relation, "self")));
    if (existing) {
      if (existing.disabledAt) throw new HttpError(409, "Their account is switched off; an admin can switch it back on under People");
      return { email: existing.email, link: await issueToken(db, existing.id, existing.hasPassword ? "reset" : "invite", staffId) };
    }
    if (!email) throw new HttpError(400, "Enter their email to create a login");
    const lower = email.toLowerCase();
    const [taken] = await db.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, lower));
    if (taken) throw new HttpError(409, "Someone already has an account with that email");
    const [u] = await db.insert(s.users).values({ email: lower, name, role: "player" }).returning({ id: s.users.id });
    await db.insert(s.userPlayers).values({ userId: u!.id, playerId, relation: "self" });
    return { email: lower, link: await issueToken(db, u!.id, "invite", staffId) };
  }

  const alumnusBody = z.object({
    firstName: z.string().trim().min(1).max(60),
    lastName: z.string().trim().min(1).max(60),
    alumniYear: z.number().int().min(1990).max(2100),
    nowAt: z.string().trim().max(120).nullish(),
    gradYear: z.number().int().min(1990).max(2100).nullish(),
    primaryPosition: z.string().trim().max(4).nullish(),
    bats: z.enum(["L", "R", "S"]).nullish(),
    throws: z.enum(["L", "R"]).nullish(),
    heightIn: z.number().int().min(48).max(90).nullish(),
    weightLb: z.number().int().min(80).max(350).nullish(),
    hometown: z.string().trim().max(120).nullish(),
    email: z.string().trim().email().max(200).optional(),
  });

  app.post("/api/alumni", async (req) => {
    const user = staff(req);
    const body = alumnusBody.parse(req.body);
    if (body.email) {
      const [taken] = await db.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, body.email.toLowerCase()));
      if (taken) throw new HttpError(409, "Someone already has an account with that email");
    }
    const [player] = await db
      .insert(s.players)
      .values({
        firstName: body.firstName,
        lastName: body.lastName,
        alumniYear: body.alumniYear,
        nowAt: body.nowAt || null,
        gradYear: body.gradYear ?? null,
        primaryPosition: body.primaryPosition?.toUpperCase() || null,
        positions: body.primaryPosition ? [body.primaryPosition.toUpperCase()] : null,
        bats: body.bats ?? null,
        throws: body.throws ?? null,
        heightIn: body.heightIn ?? null,
        weightLb: body.weightLb ?? null,
        hometown: body.hometown || null,
      })
      .returning({ id: s.players.id });
    const account = body.email ? await alumniAccount(user.id, player!.id, `${body.firstName} ${body.lastName}`, body.email) : null;
    return { id: player!.id, account };
  });

  app.post("/api/alumni/:id/account", async (req) => {
    const user = staff(req);
    const { id } = idParam.parse(req.params);
    const { email } = z.object({ email: z.string().trim().email().max(200).optional() }).parse(req.body ?? {});
    const [p] = await db.select().from(s.players).where(eq(s.players.id, id));
    if (!p) throw new HttpError(404, "Player not found");
    if (p.alumniYear == null) throw new HttpError(409, "Only alumni logins can be made here; an admin adds other people under People");
    return alumniAccount(user.id, id, `${p.firstName} ${p.lastName}`, email);
  });

  app.patch("/api/players/:id/alumni", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        alumni: z.boolean(),
        alumniYear: z.number().int().min(1990).max(2100).optional(),
        nowAt: z.string().trim().max(120).nullable().optional(),
      })
      .parse(req.body);
    const [row] = await db
      .update(s.players)
      .set(
        body.alumni
          ? { alumniYear: body.alumniYear ?? new Date().getFullYear(), ...(body.nowAt !== undefined ? { nowAt: body.nowAt || null } : {}) }
          : { alumniYear: null },
      )
      .where(eq(s.players.id, id))
      .returning({ id: s.players.id, alumniYear: s.players.alumniYear, nowAt: s.players.nowAt });
    if (!row) throw new HttpError(404, "Player not found");
    return row;
  });
}
