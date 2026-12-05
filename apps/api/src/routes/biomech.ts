/**
 * Biomechanics analyses (staff only, like the rest of player development).
 *
 *   POST   /api/biomech                      save an analysis made in the browser
 *   GET    /api/biomech?playerId=&movement=  recent analyses, without the tracked points
 *   GET    /api/biomech/:id                  one analysis with its points and video
 *   PATCH  /api/biomech/:id                  events moved by the coach (with recomputed
 *                                            metrics), title, notes, date
 *   DELETE /api/biomech/:id
 *
 * The tracking and the maths run in the browser (see packages/shared/src/biomech.ts), so the
 * server only checks and stores.
 */
import { and, desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MOVEMENTS, biomechSaveSchema, decodeTrack, eventsFor } from "@diamond/shared";
import { HttpError, requireRole } from "../auth.js";
import { schema as s } from "../db/client.js";
import { devVideoPlayback } from "./development.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const staff = (req: Parameters<typeof requireRole>[0]) => requireRole(req, "coach", "operator");

export async function biomechRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  /** Events must be frames of this clip and belong to the movement. */
  function checkEvents(movement: (typeof MOVEMENTS)[number], frames: number, events: Record<string, number | null>) {
    const allowed = new Set<string>(eventsFor(movement));
    for (const [k, v] of Object.entries(events)) {
      if (!allowed.has(k)) throw new HttpError(400, `${k} isn't a moment in a ${movement}`);
      if (v != null && v >= frames) throw new HttpError(400, "An event is past the end of the clip");
    }
  }

  app.post("/api/biomech", async (req) => {
    const user = staff(req);
    const body = biomechSaveSchema.parse(req.body);
    // The packed points must unpack to the frames claimed.
    let frames: number;
    try {
      const t = decodeTrack(body.track);
      frames = t.times.length;
      if (!frames || t.img.length !== frames) throw new Error();
    } catch {
      throw new HttpError(400, "The tracked points couldn't be read");
    }
    checkEvents(body.movement, frames, body.events);
    const [p] = await db.select({ id: s.players.id }).from(s.players).where(eq(s.players.id, body.playerId));
    if (!p) throw new HttpError(404, "Player not found");
    if (body.devVideoId) {
      const [v] = await db.select({ playerId: s.devVideos.playerId }).from(s.devVideos).where(eq(s.devVideos.id, body.devVideoId));
      if (!v || v.playerId !== body.playerId) throw new HttpError(400, "That video isn't this player's");
    }
    const [row] = await db
      .insert(s.biomechAnalyses)
      .values({
        playerId: body.playerId,
        devVideoId: body.devVideoId ?? null,
        movement: body.movement,
        side: body.side,
        view: body.view,
        recordedOn: body.recordedOn,
        title: body.title || null,
        notes: body.notes || null,
        fps: body.fps,
        track: body.track,
        events: body.events,
        metrics: body.metrics,
        model: body.model,
        createdBy: user.id,
      })
      .returning({ id: s.biomechAnalyses.id });
    return { id: row!.id };
  });

  app.get("/api/biomech", async (req) => {
    staff(req);
    const q = z.object({ playerId: uuid.optional(), movement: z.enum(MOVEMENTS).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    const where = [q.playerId ? eq(s.biomechAnalyses.playerId, q.playerId) : undefined, q.movement ? eq(s.biomechAnalyses.movement, q.movement) : undefined].filter(Boolean);
    const rows = await db
      .select({
        id: s.biomechAnalyses.id,
        playerId: s.biomechAnalyses.playerId,
        firstName: s.players.firstName,
        lastName: s.players.lastName,
        devVideoId: s.biomechAnalyses.devVideoId,
        movement: s.biomechAnalyses.movement,
        side: s.biomechAnalyses.side,
        view: s.biomechAnalyses.view,
        recordedOn: s.biomechAnalyses.recordedOn,
        title: s.biomechAnalyses.title,
        fps: s.biomechAnalyses.fps,
        metrics: s.biomechAnalyses.metrics,
        createdAt: s.biomechAnalyses.createdAt,
      })
      .from(s.biomechAnalyses)
      .innerJoin(s.players, eq(s.players.id, s.biomechAnalyses.playerId))
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(s.biomechAnalyses.recordedOn), desc(s.biomechAnalyses.createdAt))
      .limit(q.limit);
    return { analyses: rows };
  });

  app.get("/api/biomech/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const [row] = await db
      .select({ a: s.biomechAnalyses, firstName: s.players.firstName, lastName: s.players.lastName, heightIn: s.players.heightIn })
      .from(s.biomechAnalyses)
      .innerJoin(s.players, eq(s.players.id, s.biomechAnalyses.playerId))
      .where(eq(s.biomechAnalyses.id, id));
    if (!row) throw new HttpError(404, "Analysis not found");
    let video = null;
    if (row.a.devVideoId) {
      const [v] = await db.select().from(s.devVideos).where(eq(s.devVideos.id, row.a.devVideoId));
      if (v) video = { id: v.id, title: v.title, fps: v.fps, width: v.width, height: v.height, playback: devVideoPlayback(v) };
    }
    return { analysis: { ...row.a, player: { id: row.a.playerId, firstName: row.firstName, lastName: row.lastName, heightIn: row.heightIn } }, video };
  });

  app.patch("/api/biomech/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        events: z.record(z.string(), z.number().int().min(0).nullable()).optional(),
        metrics: z.record(z.string(), z.number().nullable()).optional(),
        title: z.string().trim().max(120).nullish(),
        notes: z.string().trim().max(2000).nullish(),
        recordedOn: z.string().date().optional(),
        side: z.enum(["R", "L"]).optional(),
      })
      .parse(req.body);
    const [a] = await db.select({ movement: s.biomechAnalyses.movement, track: s.biomechAnalyses.track }).from(s.biomechAnalyses).where(eq(s.biomechAnalyses.id, id));
    if (!a) throw new HttpError(404, "Analysis not found");
    if (body.events) checkEvents(a.movement as (typeof MOVEMENTS)[number], (a.track as { times: number[] }).times.length, body.events);
    await db
      .update(s.biomechAnalyses)
      .set({
        ...(body.events ? { events: body.events } : {}),
        ...(body.metrics ? { metrics: body.metrics } : {}),
        ...(body.title !== undefined ? { title: body.title || null } : {}),
        ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
        ...(body.recordedOn ? { recordedOn: body.recordedOn } : {}),
        ...(body.side ? { side: body.side } : {}),
        updatedAt: new Date(),
      })
      .where(eq(s.biomechAnalyses.id, id));
    return { ok: true };
  });

  app.delete("/api/biomech/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    await db.delete(s.biomechAnalyses).where(eq(s.biomechAnalyses.id, id));
    return { ok: true };
  });
}
