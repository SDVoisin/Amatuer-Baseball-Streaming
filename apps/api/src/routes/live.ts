/**
 * Phase 2, people-facing: fields and cameras, field-server registration, the control room
 * (one operator at a time), recording settings, and the score-bug feed for overlays.
 */
import crypto from "node:crypto";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  type FieldServerStatus,
  type LiveState,
  type RecordingConfig,
  cameraAngleSchema,
  recordingConfigSchema,
  requiredUploadKbps,
} from "@diamond/shared";
import {
  HttpError,
  assertCanViewGame,
  encryptSecret,
  hashToken,
  maskSecret,
  newDeviceToken,
  requireRole,
  requireUser,
  signMediaToken,
} from "../auth.js";
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";
import { enqueueCommand, fieldServerForGame, isOnline, liveFor, liveGameState, recordingFor, updateLive } from "../services/live.js";
import { fileSize, paths } from "../video/storage.js";

const uuid = z.string().uuid();
const LOCK_STALE_MS = 60_000;
/** How long the field server gets to start recording before the control room lets the operator try again. */
const START_TIMEOUT_MS = 90_000;

type Server = typeof s.fieldServers.$inferSelect;

function serverView(server: Server | null) {
  if (!server) return null;
  return {
    id: server.id,
    name: server.name,
    tokenHint: server.tokenHint,
    lastSeenAt: server.lastSeenAt,
    online: isOnline(server),
    status: server.status as FieldServerStatus | null,
  };
}

/** Recording settings for the browser: stream keys masked to their last four characters. */
const maskRecording = (rec: RecordingConfig): RecordingConfig => ({
  ...rec,
  destinations: rec.destinations.map((d) => ({ ...d, key: maskSecret(d.key) })),
});

async function cameraViews(db: Db, fieldId: string | null, server: Server | null) {
  if (!fieldId) return [];
  const cams = await db.select().from(s.cameras).where(eq(s.cameras.fieldId, fieldId)).orderBy(asc(s.cameras.sortOrder), asc(s.cameras.createdAt));
  const health = (server?.status as FieldServerStatus | null)?.cameras ?? {};
  return Promise.all(
    cams.map(async (c) => ({
      ...c,
      health: health[c.id] ?? null,
      snapshotUrl: (await fileSize(paths.snapshot(c.id))) > 0 ? `/media/${signMediaToken(`snap:${c.id}`, 600)}/snap/${c.id}.jpg` : null,
    })),
  );
}

export async function liveRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  // ─── Fields, cameras and field servers ─────────────────────────────────────

  app.get("/api/fields", async (req) => {
    requireRole(req, "operator", "coach");
    const fields = await db.select().from(s.fields).orderBy(asc(s.fields.name));
    const servers = await db.select().from(s.fieldServers);
    return {
      fields: await Promise.all(
        fields.map(async (f) => {
          const mine = servers.filter((x) => x.fieldId === f.id).sort((a, b) => (b.lastSeenAt?.getTime() ?? 0) - (a.lastSeenAt?.getTime() ?? 0));
          return { ...f, servers: mine.map(serverView), cameras: await cameraViews(db, f.id, mine[0] ?? null) };
        }),
      ),
    };
  });

  /** Register a field server. The token is shown once; only its hash is stored. */
  app.post("/api/fields/:id/servers", async (req) => {
    requireRole(req, "admin");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { name } = z.object({ name: z.string().min(1).max(80) }).parse(req.body);
    const token = newDeviceToken();
    const [server] = await db
      .insert(s.fieldServers)
      .values({ fieldId: id, name, tokenHash: hashToken(token), tokenHint: token.slice(-4) })
      .returning();
    return { server: serverView(server!), token };
  });

  app.delete("/api/field-servers/:id", async (req) => {
    requireRole(req, "admin");
    const { id } = z.object({ id: uuid }).parse(req.params);
    await db.delete(s.fieldServers).where(eq(s.fieldServers.id, id));
    return { ok: true };
  });

  app.post("/api/field-servers/:id/network-test", async (req) => {
    const user = requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const cmd = await enqueueCommand(db, id, { type: "network_test", gameId: null, createdBy: user.id });
    return { commandId: cmd.id };
  });

  const cameraBody = z.object({
    name: z.string().min(1).max(80),
    angle: cameraAngleSchema.exclude(["program"]),
    inputUrl: z.string().min(3).max(500),
    audioSource: z.boolean().default(false),
    enabled: z.boolean().default(true),
    sortOrder: z.number().int().default(0),
  });

  app.post("/api/fields/:id/cameras", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = cameraBody.parse(req.body);
    const [camera] = await db.insert(s.cameras).values({ ...body, fieldId: id }).returning();
    return { camera };
  });

  app.patch("/api/cameras/:id", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = cameraBody.partial().parse(req.body);
    const [camera] = await db.update(s.cameras).set(body).where(eq(s.cameras.id, id)).returning();
    if (!camera) throw new HttpError(404, "Camera not found");
    return { camera };
  });

  app.delete("/api/cameras/:id", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    await db.delete(s.cameras).where(eq(s.cameras.id, id));
    return { ok: true };
  });

  // ─── Control room ──────────────────────────────────────────────────────────

  const loadGame = async (id: string) => {
    const [g] = await db.select().from(s.games).where(eq(s.games.id, id));
    if (!g) throw new HttpError(404, "Game not found");
    return g;
  };

  app.get("/api/games/:id/live", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    await assertCanViewGame(db, user, id);
    const game = await loadGame(id);
    const server = await fieldServerForGame(db, game);
    const rec = recordingFor(game);
    const live = liveFor(game);
    const [lockUser] = game.controlLockUserId
      ? await db.select({ id: s.users.id, name: s.users.name }).from(s.users).where(eq(s.users.id, game.controlLockUserId))
      : [];
    const lockFresh = Boolean(game.controlLockAt && Date.now() - game.controlLockAt.getTime() < LOCK_STALE_MS);
    const program = live.programAssetId
      ? (await db.select().from(s.videoAssets).where(eq(s.videoAssets.id, live.programAssetId)))[0]
      : undefined;
    const bandwidth = requiredUploadKbps({
      programKbps: rec.programBitrateKbps,
      externalDestinations: rec.destinations.filter((d) => d.enabled).length,
      sendToPlatform: rec.sendToPlatform,
    });
    const canOperate = user.role === "admin" || user.role === "operator";
    return {
      gameId: id,
      fieldId: game.fieldId,
      live,
      recording: maskRecording(rec),
      server: serverView(server),
      cameras: await cameraViews(db, game.fieldId, server),
      lock: lockUser && lockFresh ? { userId: lockUser.id, name: lockUser.name, mine: lockUser.id === user.id, at: game.controlLockAt } : null,
      program:
        program && program.segmentDurations?.length
          ? { assetId: program.id, live: program.status === "live", url: `/media/${signMediaToken(program.id)}/${program.id}/hls/index.m3u8` }
          : null,
      bandwidth,
      overlayUrl: canOperate && game.overlayKey ? `/overlay/${id}?k=${game.overlayKey}` : null,
      serverTime: Date.now(),
    };
  });

  /** Save how this game is recorded and streamed. Stream keys left masked keep their saved value. */
  app.put("/api/games/:id/recording", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const game = await loadGame(id);
    const incoming = recordingConfigSchema.parse(req.body);
    const previous = recordingFor(game);
    const destinations = incoming.destinations.map((d) => {
      const old = previous.destinations.find((p) => p.id === d.id);
      if (!d.key || d.key.startsWith("••••")) return { ...d, key: old?.key };
      return { ...d, key: encryptSecret(d.key) };
    });
    const recording = { ...incoming, destinations };
    await db
      .update(s.games)
      .set({ recording, ...(!game.overlayKey && { overlayKey: crypto.randomBytes(16).toString("base64url") }) })
      .where(eq(s.games.id, id));
    // A running field server picks the change up on its next schedule check; nudge it now.
    const server = await fieldServerForGame(db, game);
    if (server) await enqueueCommand(db, server.id, { type: "refresh", gameId: id });
    return { recording: maskRecording(recording) };
  });

  /** Take (or keep) the control room. One operator at a time; a stale or forced lock can be taken over. */
  app.post("/api/games/:id/control/lock", async (req) => {
    const user = requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { takeover } = z.object({ takeover: z.boolean().default(false) }).parse(req.body ?? {});
    const game = await loadGame(id);
    const held = game.controlLockUserId && game.controlLockUserId !== user.id && game.controlLockAt && Date.now() - game.controlLockAt.getTime() < LOCK_STALE_MS;
    if (held && !takeover) {
      const [holder] = await db.select({ name: s.users.name }).from(s.users).where(eq(s.users.id, game.controlLockUserId!));
      throw new HttpError(409, `${holder?.name ?? "Someone"} is running the control room`);
    }
    await db
      .update(s.games)
      .set({ controlLockUserId: user.id, controlLockAt: new Date(), ...(!game.overlayKey && { overlayKey: crypto.randomBytes(16).toString("base64url") }) })
      .where(eq(s.games.id, id));
    return { ok: true };
  });

  app.post("/api/games/:id/control/release", async (req) => {
    const user = requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    await db
      .update(s.games)
      .set({ controlLockUserId: null, controlLockAt: null })
      .where(and(eq(s.games.id, id), eq(s.games.controlLockUserId, user.id)));
    return { ok: true };
  });

  app.post("/api/games/:id/control/command", async (req) => {
    const user = requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("start") }),
        z.object({ type: z.literal("stop") }),
        z.object({ type: z.literal("switch_program"), cameraId: uuid }),
        z.object({ type: z.literal("set_overlay"), visible: z.boolean() }),
        z.object({ type: z.literal("set_gain"), db: z.number().min(-30).max(20) }),
      ])
      .parse(req.body);
    const game = await loadGame(id);
    if (game.controlLockUserId !== user.id || !game.controlLockAt || Date.now() - game.controlLockAt.getTime() > LOCK_STALE_MS) {
      throw new HttpError(409, "Take control of the control room first");
    }
    const server = await fieldServerForGame(db, game);
    if (!server) throw new HttpError(409, "No field server is set up at this game's field");
    if (!isOnline(server)) throw new HttpError(409, `${server.name} is offline. Check that it's powered on and connected.`);
    const live = liveFor(game);
    if (body.type === "start" && live.status === "live") throw new HttpError(409, "Already recording");
    if (body.type === "start" && live.status === "starting") {
      // A start that the field server is still working on blocks another one; a lost or failed one doesn't.
      const [pending] = await db
        .select({ id: s.fieldCommands.id })
        .from(s.fieldCommands)
        .where(
          and(
            eq(s.fieldCommands.gameId, id),
            eq(s.fieldCommands.type, "start"),
            inArray(s.fieldCommands.status, ["queued", "sent"]),
            gt(s.fieldCommands.createdAt, new Date(Date.now() - START_TIMEOUT_MS)),
          ),
        )
        .limit(1);
      if (pending) throw new HttpError(409, "Already starting");
    }
    if (body.type !== "start" && body.type !== "set_overlay" && live.status !== "live") throw new HttpError(409, "The game isn't live");

    const { type, ...payload } = body;
    const cmd = await enqueueCommand(db, server.id, { type, gameId: id, payload, createdBy: user.id });
    // Reflect the operator's intent immediately; the field server confirms on its next heartbeat.
    await updateLive(db, id, (): Partial<LiveState> => {
      if (body.type === "start") return { status: "starting", error: null, fieldServerId: server.id };
      if (body.type === "stop") return { status: "stopping" };
      if (body.type === "switch_program") return { programCameraId: body.cameraId };
      if (body.type === "set_overlay") return { overlayVisible: body.visible };
      return { audioGainDb: body.db };
    });
    await db.update(s.games).set({ controlLockAt: new Date() }).where(eq(s.games.id, id));
    return { commandId: cmd.id };
  });

  app.get("/api/field-commands/:id", async (req) => {
    requireRole(req, "operator");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const [cmd] = await db.select().from(s.fieldCommands).where(eq(s.fieldCommands.id, id));
    if (!cmd) throw new HttpError(404, "Command not found");
    return { command: cmd };
  });

  // ─── Score bug feed ────────────────────────────────────────────────────────

  /**
   * The overlay's data. Open to anyone holding the game's overlay key (so it works as an OBS
   * browser source with no sign-in), or to a signed-in user who can see the game.
   */
  app.get("/api/games/:id/live-state", async (req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { k } = z.object({ k: z.string().optional() }).parse(req.query);
    const game = await loadGame(id);
    const keyOk = Boolean(k && game.overlayKey && k.length === game.overlayKey.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(game.overlayKey)));
    if (!keyOk) {
      const user = requireUser(req);
      await assertCanViewGame(db, user, id);
    }
    return liveGameState(db, id);
  });

  /** Games with live production state, for the schedule's "live now" strip. */
  app.get("/api/live-now", async (req) => {
    requireUser(req);
    const games = await db.select({ id: s.games.id, live: s.games.live }).from(s.games).where(inArray(s.games.status, ["live"]));
    return { games: games.map((g) => ({ id: g.id, status: liveFor(g).status })) };
  });
}
