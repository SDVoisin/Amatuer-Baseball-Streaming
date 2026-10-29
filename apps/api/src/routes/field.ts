/**
 * Routes the field server (the PC at the ballpark) calls, authenticated by its device token.
 *
 *   GET  /api/field/config                       who am I, my field, my cameras
 *   GET  /api/field/schedule                     games at my field soon, with recording settings
 *   POST /api/field/heartbeat                    health in, control-room commands out (long-poll)
 *   POST /api/field/commands/:id/result          report a command's outcome
 *   POST /api/field/games/:id/started            recording started (sets game clock 0)
 *   PUT  /api/field/live/:assetId/:file          live HLS push: segments and the playlist
 *   POST /api/field/games/:id/stopped            recording stopped
 *   PUT  /api/field/cameras/:id/snapshot         preview image for the control room
 *   POST /api/field/speedtest                    upload-speed test (body is discarded)
 */
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, asc, desc, eq, gte, inArray, lt, lte, ne, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type FieldServerStatus, type LiveState, parseLiveDurations } from "@diamond/shared";
import { HttpError, decryptSecret, requireDevice } from "../auth.js";
import { schema as s } from "../db/client.js";
import { commandBus, liveFor, recordingFor, updateLive } from "../services/live.js";
import { ensureDir, paths } from "../video/storage.js";

const uuid = z.string().uuid();

/** A command handed to the field server but not answered in this long is handed over again. */
export const REDELIVER_MS = 15_000;

export async function fieldRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.get("/api/time", async () => ({ serverTime: Date.now() }));

  app.get("/api/field/config", async (req) => {
    const device = requireDevice(req);
    const [field] = await db.select().from(s.fields).where(eq(s.fields.id, device.fieldId));
    const cams = await db
      .select()
      .from(s.cameras)
      .where(and(eq(s.cameras.fieldId, device.fieldId), eq(s.cameras.enabled, true)))
      .orderBy(asc(s.cameras.sortOrder), asc(s.cameras.createdAt));
    return { server: device, field, cameras: cams, serverTime: Date.now() };
  });

  app.get("/api/field/schedule", async (req) => {
    const device = requireDevice(req);
    const now = Date.now();
    const games = await db
      .select()
      .from(s.games)
      .where(
        and(
          eq(s.games.fieldId, device.fieldId),
          gte(s.games.scheduledAt, new Date(now - 8 * 3600_000)),
          lte(s.games.scheduledAt, new Date(now + 24 * 3600_000)),
          ne(s.games.status, "final"),
        ),
      )
      .orderBy(asc(s.games.scheduledAt));
    const teamIds = [...new Set(games.flatMap((g) => [g.awayTeamId, g.homeTeamId]))];
    const teams = teamIds.length ? await db.select().from(s.teams).where(inArray(s.teams.id, teamIds)) : [];
    const short = Object.fromEntries(teams.map((t) => [t.id, t.shortName]));
    return {
      serverTime: now,
      games: games.map((g) => {
        const rec = recordingFor(g);
        return {
          id: g.id,
          scheduledAt: g.scheduledAt,
          title: `${short[g.awayTeamId]} @ ${short[g.homeTeamId]}`,
          status: g.status,
          live: liveFor(g),
          // The field server needs the real stream keys to push to YouTube etc.
          recording: { ...rec, destinations: rec.destinations.map((d) => ({ ...d, key: decryptSecret(d.key) })) },
        };
      }),
    };
  });

  app.post("/api/field/heartbeat", async (req, reply) => {
    const device = requireDevice(req);
    const body = z
      .object({
        status: z.record(z.string(), z.unknown()),
        live: z
          .object({
            gameId: uuid,
            destinations: z.record(z.string(), z.object({ ok: z.boolean(), message: z.string().optional() })).optional(),
            uploads: z.record(z.string(), z.object({ status: z.enum(["waiting", "uploading", "done", "failed"]), pct: z.number(), message: z.string().optional() })).optional(),
            programCameraId: uuid.nullish(),
            switchCommandId: uuid.nullish(),
          })
          .nullish(),
        waitSec: z.number().min(0).max(30).default(20),
      })
      .parse(req.body);
    await db
      .update(s.fieldServers)
      .set({ status: body.status as unknown as FieldServerStatus, lastSeenAt: new Date() })
      .where(eq(s.fieldServers.id, device.id));
    if (body.live) {
      const l = body.live;
      // The program camera the field server reports only counts if it has seen the latest camera switch
      // from the control room; otherwise it's from before the switch and would undo it.
      let programCameraId = l.programCameraId;
      if (programCameraId !== undefined) {
        const [latest] = await db
          .select({ id: s.fieldCommands.id })
          .from(s.fieldCommands)
          .where(and(eq(s.fieldCommands.gameId, l.gameId), eq(s.fieldCommands.type, "switch_program")))
          .orderBy(desc(s.fieldCommands.createdAt))
          .limit(1);
        if (latest && latest.id !== l.switchCommandId) programCameraId = undefined;
      }
      await updateLive(db, l.gameId, () => ({
        ...(l.destinations && { destinations: l.destinations }),
        ...(l.uploads && { uploads: l.uploads }),
        ...(programCameraId !== undefined && { programCameraId: programCameraId ?? null }),
        fieldServerId: device.id,
      }));
    }

    // Long-poll: hand over queued commands as soon as there are any. A command handed over but not
    // answered within REDELIVER_MS is handed over again (the field server ignores ones it already ran),
    // so a command given to a connection that died on the way is never lost.
    const take = async () => {
      if (reply.raw.destroyed || req.raw.socket?.destroyed) return [];
      const rows = await db
        .update(s.fieldCommands)
        .set({ status: "sent", sentAt: new Date() })
        .where(
          and(
            eq(s.fieldCommands.fieldServerId, device.id),
            or(
              eq(s.fieldCommands.status, "queued"),
              and(eq(s.fieldCommands.status, "sent"), lt(s.fieldCommands.sentAt, new Date(Date.now() - REDELIVER_MS))),
            ),
          ),
        )
        .returning();
      return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    };
    let commands = await take();
    if (!commands.length && body.waitSec > 0) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          commandBus.off(device.id, done);
          reply.raw.off("close", done);
          resolve();
        };
        const timer = setTimeout(done, body.waitSec * 1000);
        commandBus.on(device.id, done);
        // The response's "close" fires if the field server goes away while we wait.
        reply.raw.on("close", done);
      });
      commands = await take();
    }
    return {
      serverTime: Date.now(),
      commands: commands.map((c) => ({ id: c.id, gameId: c.gameId, type: c.type, payload: c.payload })),
    };
  });

  app.post("/api/field/commands/:id/result", async (req) => {
    const device = requireDevice(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ ok: z.boolean(), result: z.unknown().optional() }).parse(req.body);
    await db
      .update(s.fieldCommands)
      .set({ status: body.ok ? "done" : "failed", result: (body.result ?? null) as never, doneAt: new Date() })
      .where(and(eq(s.fieldCommands.id, id), eq(s.fieldCommands.fieldServerId, device.id)));
    const [cmd] = await db.select().from(s.fieldCommands).where(eq(s.fieldCommands.id, id));
    // A start that failed leaves the game showing why, ready to try again.
    if (cmd?.type === "start" && cmd.gameId && !body.ok) {
      const error = (body.result as { error?: string } | undefined)?.error ?? "The field server couldn't start recording";
      await updateLive(db, cmd.gameId, (cur) => (cur.status === "starting" ? { status: "error", error } : {}));
    }
    // End the field server's waiting heartbeat so its next one reports the new state right away.
    commandBus.emit(device.id);
    return { ok: true };
  });

  /** Recording has started. The program feed becomes a live video asset; game clock 0 = startedAt. */
  app.post("/api/field/games/:id/started", async (req) => {
    const device = requireDevice(req);
    const { id: gameId } = z.object({ id: uuid }).parse(req.params);
    const body = z
      .object({ startedAt: z.number().int(), programCameraId: uuid.nullish(), sendToPlatform: z.boolean().default(true) })
      .parse(req.body);
    const [game] = await db.select().from(s.games).where(eq(s.games.id, gameId));
    if (!game || game.fieldId !== device.fieldId) throw new HttpError(404, "Game not found at this field");
    let programAssetId: string | null = null;
    if (body.sendToPlatform) {
      const [asset] = await db
        .insert(s.videoAssets)
        .values({
          gameId,
          angle: "program",
          source: "live",
          status: "live",
          originalFilename: "program.m3u8",
          offsetMs: 0,
          startedAt: new Date(body.startedAt),
          segmentDurations: [],
          durationMs: 0,
        })
        .returning();
      programAssetId = asset!.id;
      await ensureDir(paths.hlsDir(asset!.id));
    }
    await db.update(s.games).set({ status: "live" }).where(eq(s.games.id, gameId));
    const live = await updateLive(db, gameId, (): Partial<LiveState> => ({
      status: "live",
      startedAt: new Date(body.startedAt).toISOString(),
      endedAt: null,
      programAssetId,
      programCameraId: body.programCameraId ?? null,
      fieldServerId: device.id,
      error: null,
    }));
    return { programAssetId, live };
  });

  app.put("/api/field/live/:assetId/:file", async (req) => {
    requireDevice(req);
    const p = z.object({ assetId: uuid, file: z.string().regex(/^(seg_\d{5}\.ts|index\.m3u8)$/) }).parse(req.params);
    const [asset] = await db.select().from(s.videoAssets).where(eq(s.videoAssets.id, p.assetId));
    if (!asset || asset.source !== "live") throw new HttpError(404, "Live stream not found");
    const dir = paths.hlsDir(asset.id);
    await ensureDir(dir);
    const target = path.join(dir, p.file);
    const tmp = `${target}.part`;
    await pipeline(req.body as Readable, createWriteStream(tmp));
    await fs.rename(tmp, target); // players never see half a file
    if (p.file === "index.m3u8") {
      const text = await fs.readFile(target, "utf8");
      const durations = parseLiveDurations(text);
      const ended = text.includes("#EXT-X-ENDLIST");
      await db
        .update(s.videoAssets)
        .set({
          segmentDurations: durations,
          durationMs: Math.round(durations.reduce((a, b) => a + b, 0) * 1000),
          ...(ended && { status: "ready" }),
        })
        .where(eq(s.videoAssets.id, asset.id));
    }
    return { ok: true };
  });

  app.post("/api/field/games/:id/stopped", async (req) => {
    const device = requireDevice(req);
    const { id: gameId } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ endedAt: z.number().int(), error: z.string().nullish() }).parse(req.body);
    const [game] = await db.select().from(s.games).where(eq(s.games.id, gameId));
    if (!game || game.fieldId !== device.fieldId) throw new HttpError(404, "Game not found at this field");
    const live = liveFor(game);
    if (live.programAssetId) {
      // Close the live playlist so players treat it as a finished video.
      const index = path.join(paths.hlsDir(live.programAssetId), "index.m3u8");
      try {
        const text = await fs.readFile(index, "utf8");
        if (!text.includes("#EXT-X-ENDLIST")) await fs.writeFile(index, `${text.trimEnd()}\n#EXT-X-ENDLIST\n`);
      } catch {
        /* no playlist was ever pushed */
      }
      await db.update(s.videoAssets).set({ status: "ready" }).where(and(eq(s.videoAssets.id, live.programAssetId), eq(s.videoAssets.status, "live")));
    }
    await db.update(s.games).set({ status: "tagging" }).where(and(eq(s.games.id, gameId), eq(s.games.status, "live")));
    const next = await updateLive(db, gameId, () => ({
      status: body.error ? "error" : "ended",
      endedAt: new Date(body.endedAt).toISOString(),
      error: body.error ?? null,
    }));
    return { live: next };
  });

  app.put("/api/field/cameras/:id/snapshot", async (req) => {
    const device = requireDevice(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const [cam] = await db.select({ fieldId: s.cameras.fieldId }).from(s.cameras).where(eq(s.cameras.id, id));
    if (!cam || cam.fieldId !== device.fieldId) throw new HttpError(404, "Camera not found at this field");
    await ensureDir(paths.snapshotsDir());
    const tmp = `${paths.snapshot(id)}.part`;
    await pipeline(req.body as Readable, createWriteStream(tmp));
    await fs.rename(tmp, paths.snapshot(id));
    return { ok: true };
  });

  /** Upload-speed test: the field server times how long this takes. */
  app.post("/api/field/speedtest", async (req) => {
    requireDevice(req);
    const start = Date.now();
    let bytes = 0;
    for await (const chunk of req.body as Readable) bytes += (chunk as Buffer).length;
    return { bytes, ms: Date.now() - start };
  });

  // Housekeeping: commands the field server hasn't run in 10 minutes are stale.
  const sweep = setInterval(() => {
    void db
      .update(s.fieldCommands)
      .set({ status: "failed", result: { error: "Field server didn't pick this up" } as never })
      .where(and(inArray(s.fieldCommands.status, ["queued", "sent"]), sql`created_at < now() - interval '10 minutes'`))
      .catch(() => {});
  }, 60_000);
  app.addHook("onClose", async () => clearInterval(sweep));
}
