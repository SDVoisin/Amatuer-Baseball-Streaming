/**
 * Playlists (saved searches, homework for players) and recruiting reels, plus share links.
 */
import crypto from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { clipSearchSchema } from "@diamond/shared";
import { type AuthUser, HttpError, isStaff, linkedPlayerIds, requireRole, requireUser, signMediaToken } from "../auth.js";
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";
import { enqueue } from "../jobs.js";
import { searchClips } from "./clips.js";

const uuid = z.string().uuid();
type Playlist = typeof s.playlists.$inferSelect;

async function canView(db: Db, user: AuthUser, pl: Playlist) {
  if (pl.ownerId === user.id || user.role === "admin") return true;
  if (pl.visibility !== "private" && isStaff(user)) return true;
  if (pl.playerId && (await linkedPlayerIds(db, user.id)).includes(pl.playerId)) return true;
  return false;
}

async function canEdit(db: Db, user: AuthUser, pl: Playlist) {
  if (pl.ownerId === user.id || user.role === "admin") return true;
  // Players and guardians can manage reels about themselves.
  return Boolean(pl.playerId && pl.kind === "reel" && (await linkedPlayerIds(db, user.id)).includes(pl.playerId));
}

export async function playlistItems(db: Db, user: AuthUser | null, playlistId: string) {
  const items = await db
    .select()
    .from(s.playlistItems)
    .where(eq(s.playlistItems.playlistId, playlistId))
    .orderBy(asc(s.playlistItems.position));
  const { clips } = await searchClips(db, user, clipSearchSchema.parse({ limit: 500 }), {
    restrictToClipIds: items.map((i) => i.clipId),
  });
  const byId = new Map(clips.map((c) => [c.id, c]));
  return items.flatMap((i) => {
    const clip = byId.get(i.clipId);
    return clip ? [{ itemId: i.id, angle: i.angle, note: i.note, clip }] : [];
  });
}

export async function playlistRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  const load = async (id: string) => {
    const [pl] = await db.select().from(s.playlists).where(eq(s.playlists.id, id));
    if (!pl) throw new HttpError(404, "Playlist not found");
    return pl;
  };

  app.get("/api/playlists", async (req) => {
    const user = requireUser(req);
    const q = z.object({ playerId: uuid.optional() }).parse(req.query);
    const mine = await linkedPlayerIds(db, user.id);
    const visibility = [eq(s.playlists.ownerId, user.id)];
    if (isStaff(user)) visibility.push(inArray(s.playlists.visibility, ["team", "league"]));
    if (mine.length) visibility.push(inArray(s.playlists.playerId, mine));
    const rows = await db
      .select({
        playlist: s.playlists,
        owner: s.users.name,
        count: sql<number>`(select count(*)::int from playlist_items i where i.playlist_id = ${s.playlists.id})`,
      })
      .from(s.playlists)
      .innerJoin(s.users, eq(s.users.id, s.playlists.ownerId))
      .where(and(user.role === "admin" ? undefined : or(...visibility), q.playerId ? eq(s.playlists.playerId, q.playerId) : undefined))
      .orderBy(desc(s.playlists.createdAt));
    return { playlists: rows.map((r) => ({ ...r.playlist, owner: r.owner, itemCount: r.count })) };
  });

  app.post("/api/playlists", async (req) => {
    const user = requireRole(req, "coach", "operator", "player", "parent");
    const body = z
      .object({
        title: z.string().min(1).max(200),
        description: z.string().max(2000).nullish(),
        kind: z.enum(["playlist", "reel"]).default("playlist"),
        playerId: uuid.nullish(),
        visibility: z.enum(["private", "team", "league"]).default("private"),
        clipIds: z.array(uuid).max(500).default([]),
        search: z.record(z.string(), z.unknown()).nullish(),
      })
      .parse(req.body);
    if (body.kind === "reel" && !body.playerId) throw new HttpError(400, "A recruiting reel needs a player");
    if (!isStaff(user) && body.playerId && !(await linkedPlayerIds(db, user.id)).includes(body.playerId)) {
      throw new HttpError(403, "You can only make reels for your own profile");
    }
    const [pl] = await db
      .insert(s.playlists)
      .values({ ownerId: user.id, title: body.title, description: body.description, kind: body.kind, playerId: body.playerId, visibility: body.visibility, search: body.search })
      .returning();
    if (body.clipIds.length) {
      await db.insert(s.playlistItems).values(body.clipIds.map((clipId, i) => ({ playlistId: pl!.id, clipId, position: i + 1 })));
    }
    return { playlist: pl };
  });

  app.get("/api/playlists/:id", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const pl = await load(id);
    if (!(await canView(db, user, pl))) throw new HttpError(403, "You don't have access to this playlist");
    const renders = await db.select().from(s.renders).where(eq(s.renders.playlistId, id)).orderBy(desc(s.renders.createdAt)).limit(5);
    const shares = (await canEdit(db, user, pl))
      ? (
          await db.execute(sql`
            select l.token, l.recipient, l.expires_at as "expiresAt", l.revoked_at as "revokedAt", l.allow_download as "allowDownload",
              (select count(*)::int from share_views v where v.token = l.token) as views,
              (select max(viewed_at) from share_views v where v.token = l.token) as "lastViewedAt"
            from share_links l where l.playlist_id = ${id} order by l.created_at desc`)
        ).rows
      : [];
    return {
      playlist: pl,
      canEdit: await canEdit(db, user, pl),
      items: await playlistItems(db, user, id),
      renders: renders.map((r) => ({ ...r, url: r.status === "done" ? `/media/${signMediaToken(`render:${r.id}`)}/render/${r.id}.mp4` : null })),
      shares,
    };
  });

  app.patch("/api/playlists/:id", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const pl = await load(id);
    if (!(await canEdit(db, user, pl))) throw new HttpError(403, "You can't edit this playlist");
    const body = z
      .object({ title: z.string().min(1).max(200).optional(), description: z.string().max(2000).nullish(), visibility: z.enum(["private", "team", "league"]).optional() })
      .parse(req.body);
    const [updated] = await db.update(s.playlists).set(body).where(eq(s.playlists.id, id)).returning();
    return { playlist: updated };
  });

  app.delete("/api/playlists/:id", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const pl = await load(id);
    if (!(await canEdit(db, user, pl))) throw new HttpError(403, "You can't delete this playlist");
    await db.delete(s.playlists).where(eq(s.playlists.id, id));
    return { ok: true };
  });

  app.post("/api/playlists/:id/items", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const pl = await load(id);
    if (!(await canEdit(db, user, pl))) throw new HttpError(403, "You can't edit this playlist");
    const body = z.object({ clipIds: z.array(uuid).min(1).max(500), angle: z.string().nullish(), note: z.string().max(1000).nullish() }).parse(req.body);
    const [max] = await db.select({ m: sql<number>`coalesce(max(position), 0)` }).from(s.playlistItems).where(eq(s.playlistItems.playlistId, id));
    const start = Number(max?.m ?? 0);
    await db.insert(s.playlistItems).values(body.clipIds.map((clipId, i) => ({ playlistId: id, clipId, position: start + i + 1, angle: body.angle, note: body.note })));
    return { ok: true };
  });

  app.delete("/api/playlists/:id/items/:itemId", async (req) => {
    const user = requireUser(req);
    const p = z.object({ id: uuid, itemId: uuid }).parse(req.params);
    const pl = await load(p.id);
    if (!(await canEdit(db, user, pl))) throw new HttpError(403, "You can't edit this playlist");
    await db.delete(s.playlistItems).where(and(eq(s.playlistItems.id, p.itemId), eq(s.playlistItems.playlistId, p.id)));
    return { ok: true };
  });

  app.put("/api/playlists/:id/order", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const pl = await load(id);
    if (!(await canEdit(db, user, pl))) throw new HttpError(403, "You can't edit this playlist");
    const { itemIds } = z.object({ itemIds: z.array(uuid) }).parse(req.body);
    await db.transaction(async (tx) => {
      for (let i = 0; i < itemIds.length; i++) {
        await tx.update(s.playlistItems).set({ position: i + 1 }).where(and(eq(s.playlistItems.id, itemIds[i]!), eq(s.playlistItems.playlistId, id)));
      }
    });
    return { ok: true };
  });

  /** Render the playlist (with a title card for reels) into one MP4. */
  app.post("/api/playlists/:id/render", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const pl = await load(id);
    if (!(await canEdit(db, user, pl)) && !isStaff(user)) throw new HttpError(403, "You can't render this playlist");
    const { angle, layout } = z.object({ angle: z.string().default("cf"), layout: z.enum(["standard", "pitch_chart"]).default("standard") }).parse(req.body ?? {});
    const [render] = await db.insert(s.renders).values({ playlistId: id, angle, layout, requestedBy: user.id }).returning();
    await enqueue(db, "render", { renderId: render!.id });
    app.deps.pokeWorker?.();
    return { render };
  });

  /**
   * Share outside the league with an expiring private link.
   * For a reel about a player, the family must have approved outside sharing first.
   */
  app.post("/api/playlists/:id/share", async (req) => {
    const user = requireUser(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const pl = await load(id);
    if (!(await canEdit(db, user, pl)) && !(isStaff(user) && pl.visibility !== "private")) {
      throw new HttpError(403, "You can't share this playlist");
    }
    const body = z
      .object({ expiresInDays: z.number().int().min(1).max(365).default(30), recipient: z.string().max(200).nullish(), allowDownload: z.boolean().default(false) })
      .parse(req.body ?? {});
    if (pl.playerId) {
      const [player] = await db.select().from(s.players).where(eq(s.players.id, pl.playerId));
      if (player?.consentStatus !== "granted") {
        throw new HttpError(409, "The family hasn't given consent for this player's video to be filmed and kept, so it can't be shared");
      }
      if (!player?.externalShareApproved) {
        throw new HttpError(409, "A parent/guardian (or the player, if an adult) must approve outside sharing on the profile first");
      }
    }
    const token = crypto.randomBytes(24).toString("base64url");
    const [link] = await db
      .insert(s.shareLinks)
      .values({
        token,
        playlistId: id,
        playerId: pl.playerId,
        createdBy: user.id,
        recipient: body.recipient,
        allowDownload: body.allowDownload,
        expiresAt: new Date(Date.now() + body.expiresInDays * 86400_000),
      })
      .returning();
    return { link, path: `/share/${token}` };
  });

  app.delete("/api/share-links/:token", async (req) => {
    const user = requireUser(req);
    const { token } = z.object({ token: z.string().min(10) }).parse(req.params);
    const [link] = await db.select().from(s.shareLinks).where(and(eq(s.shareLinks.token, token), isNull(s.shareLinks.revokedAt)));
    if (!link) throw new HttpError(404, "Link not found");
    if (link.createdBy !== user.id && user.role !== "admin") {
      const mine = await linkedPlayerIds(db, user.id);
      if (!link.playerId || !mine.includes(link.playerId)) throw new HttpError(403, "You can't revoke this link");
    }
    await db.update(s.shareLinks).set({ revokedAt: new Date() }).where(eq(s.shareLinks.token, token));
    return { ok: true };
  });
}
