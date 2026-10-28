/**
 * Video uploads. Chunked and resumable: a 3-hour game file is large, and field uploads drop.
 *
 *   POST /api/games/:id/assets            { filename, sizeBytes, angle, offsetMs }  → asset
 *   GET  /api/assets/:id                  → receivedBytes (where to resume from)
 *   PUT  /api/assets/:id/upload?offset=N  raw bytes (application/octet-stream), appended at N
 *   POST /api/assets/:id/complete         → queues transcoding
 */
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { cameraAngleSchema } from "@diamond/shared";
import { HttpError, assertCanViewGame, requireRole, requireUser } from "../auth.js";
import { schema as s } from "../db/client.js";
import { enqueue } from "../jobs.js";
import { fullAssetSource } from "../video/playback.js";
import { ensureDir, fileSize, paths } from "../video/storage.js";

const uuid = z.string().uuid();
const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|ts|mts|m2ts|avi|webm)$/i;

export async function assetRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  const getAsset = async (id: string) => {
    const [a] = await db.select().from(s.videoAssets).where(eq(s.videoAssets.id, id));
    if (!a) throw new HttpError(404, "Video not found");
    return a;
  };

  app.post("/api/games/:id/assets", async (req) => {
    requireRole(req, "operator");
    const { id: gameId } = z.object({ id: uuid }).parse(req.params);
    const body = z
      .object({
        filename: z.string().min(1).max(255).regex(VIDEO_EXT, "Upload a video file (mp4, mov, mkv, ts…)"),
        sizeBytes: z.number().int().positive().max(200 * 1024 ** 3),
        angle: cameraAngleSchema,
        offsetMs: z.number().int().default(0),
        // Set by a field server uploading a camera's full-quality recording after the game.
        cameraId: z.string().uuid().optional(),
        startedAt: z.number().int().optional(),
      })
      .parse(req.body);
    const [game] = await db.select({ id: s.games.id }).from(s.games).where(eq(s.games.id, gameId));
    if (!game) throw new HttpError(404, "Game not found");
    const [asset] = await db
      .insert(s.videoAssets)
      .values({
        gameId,
        angle: body.angle,
        originalFilename: body.filename,
        sizeBytes: body.sizeBytes,
        offsetMs: body.offsetMs,
        ...(req.device && { source: "field_iso", cameraId: body.cameraId, startedAt: body.startedAt ? new Date(body.startedAt) : undefined }),
      })
      .returning();
    await ensureDir(paths.assetDir(asset!.id));
    await fs.writeFile(paths.master(asset!.id, asset!.originalFilename), "");
    return { asset };
  });

  app.get("/api/assets/:id", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const a = await getAsset(id);
    await assertCanViewGame(db, user, a.gameId);
    return { asset: { ...a, segmentDurations: undefined, playback: a.status === "ready" ? fullAssetSource(a) : null } };
  });

  app.put("/api/assets/:id/upload", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(req.query);
    const a = await getAsset(id);
    if (a.status !== "uploading") throw new HttpError(409, "This upload is already complete");
    const master = paths.master(a.id, a.originalFilename);
    const onDisk = await fileSize(master);
    if (offset !== onDisk) {
      // Client is out of sync (e.g. a chunk failed half-way): tell it where to resume.
      throw new HttpError(409, `Resume from byte ${onDisk}`);
    }
    if (!req.body || typeof (req.body as Readable).pipe !== "function") {
      throw new HttpError(400, "Send the chunk as application/octet-stream");
    }
    await pipeline(req.body as Readable, createWriteStream(master, { flags: "a" }));
    const received = await fileSize(master);
    if (received > a.sizeBytes) {
      await fs.truncate(master, a.sizeBytes);
      throw new HttpError(400, "Received more bytes than the declared file size");
    }
    await db.update(s.videoAssets).set({ receivedBytes: received }).where(eq(s.videoAssets.id, id));
    return { receivedBytes: received };
  });

  app.post("/api/assets/:id/complete", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const a = await getAsset(id);
    const received = await fileSize(paths.master(a.id, a.originalFilename));
    if (received !== a.sizeBytes) throw new HttpError(409, `Upload incomplete: ${received} of ${a.sizeBytes} bytes`);
    await db.update(s.videoAssets).set({ status: "uploaded", receivedBytes: received }).where(eq(s.videoAssets.id, id));
    await enqueue(db, "transcode_asset", { assetId: id });
    app.deps.pokeWorker?.();
    return { ok: true };
  });

  app.post("/api/assets/:id/retry", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const a = await getAsset(id);
    if (a.status !== "failed") throw new HttpError(409, "Only a failed video can be retried");
    await db.update(s.videoAssets).set({ status: "uploaded", error: null }).where(eq(s.videoAssets.id, id));
    await enqueue(db, "transcode_asset", { assetId: id });
    app.deps.pokeWorker?.();
    return { ok: true };
  });

  /** Set where this camera's file starts on the game clock (sync between angles), or relabel it. */
  app.patch("/api/assets/:id", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z.object({ offsetMs: z.number().int().optional(), angle: cameraAngleSchema.optional() }).parse(req.body);
    const [asset] = await db.update(s.videoAssets).set(body).where(eq(s.videoAssets.id, id)).returning();
    if (!asset) throw new HttpError(404, "Video not found");
    return { asset: { ...asset, segmentDurations: undefined } };
  });

  app.delete("/api/assets/:id", async (req) => {
    requireRole(req, "admin");
    const { id } = z.object({ id: uuid }).parse(req.params);
    await getAsset(id);
    await db.delete(s.videoAssets).where(eq(s.videoAssets.id, id));
    await fs.rm(paths.assetDir(id), { recursive: true, force: true });
    return { ok: true };
  });
}
