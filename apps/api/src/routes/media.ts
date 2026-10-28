/**
 * Video delivery. Every URL carries a signed, expiring token in its path:
 *
 *   /media/<token>/<assetId>/hls/index.m3u8      full game, one camera
 *   /media/<token>/<assetId>/hls/seg_00012.ts
 *   /media/<token>/<assetId>/clip/12-17.m3u8     just the segments one clip needs
 *   /media/<token>/<assetId>/sprites/sprite_000.jpg
 *   /media/<token>/render/<renderId>.mp4         rendered clip or reel (Range requests supported)
 */
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { verifyMediaToken } from "../auth.js";
import { schema as s } from "../db/client.js";
import { clipPlaylist } from "../video/playback.js";
import { paths, safeJoin } from "../video/storage.js";

const UUID = /^[0-9a-f-]{36}$/i;

const TYPES: Record<string, string> = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
};

async function sendFile(reply: FastifyReply, file: string, range?: string, downloadName?: string) {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    return reply.status(404).send({ error: "Not found" });
  }
  const ext = file.slice(file.lastIndexOf("."));
  reply.header("Content-Type", TYPES[ext] ?? "application/octet-stream");
  reply.header("Accept-Ranges", "bytes");
  // Playlists can grow while a game is live, so they're never cached; segments never change.
  reply.header("Cache-Control", ext === ".m3u8" ? "no-cache" : ext === ".jpg" ? "no-cache" : "private, max-age=86400");
  if (downloadName) reply.header("Content-Disposition", `attachment; filename="${downloadName.replace(/"/g, "")}"`);
  const m = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : stat.size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : stat.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, stat.size - 1);
    if (start > end) return reply.status(416).header("Content-Range", `bytes */${stat.size}`).send();
    reply.status(206).header("Content-Range", `bytes ${start}-${end}/${stat.size}`).header("Content-Length", end - start + 1);
    return reply.send(createReadStream(file, { start, end }));
  }
  reply.header("Content-Length", stat.size);
  return reply.send(createReadStream(file));
}

export async function mediaRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.get<{ Params: { token: string; assetId: string; file: string } }>("/media/:token/:assetId/hls/:file", async (req, reply) => {
    const { token, assetId, file } = req.params;
    if (!UUID.test(assetId) || !verifyMediaToken(token, assetId)) return reply.status(403).send({ error: "Link expired" });
    const p = safeJoin(paths.hlsDir(assetId), file);
    if (!p) return reply.status(400).send({ error: "Bad path" });
    return sendFile(reply, p);
  });

  app.get<{ Params: { token: string; assetId: string; file: string } }>("/media/:token/:assetId/sprites/:file", async (req, reply) => {
    const { token, assetId, file } = req.params;
    if (!UUID.test(assetId) || !verifyMediaToken(token, assetId)) return reply.status(403).send({ error: "Link expired" });
    const p = safeJoin(paths.spritesDir(assetId), file);
    if (!p) return reply.status(400).send({ error: "Bad path" });
    return sendFile(reply, p);
  });

  app.get<{ Params: { token: string; assetId: string; range: string } }>("/media/:token/:assetId/clip/:range", async (req, reply) => {
    const { token, assetId, range } = req.params;
    if (!UUID.test(assetId) || !verifyMediaToken(token, assetId)) return reply.status(403).send({ error: "Link expired" });
    const m = range.match(/^(\d+)-(\d+)\.m3u8$/);
    if (!m) return reply.status(400).send({ error: "Bad range" });
    const [asset] = await db
      .select({ durations: s.videoAssets.segmentDurations })
      .from(s.videoAssets)
      .where(eq(s.videoAssets.id, assetId));
    const durations = asset?.durations;
    const first = Number(m[1]);
    const last = Number(m[2]);
    if (!durations || first > last || last >= durations.length) return reply.status(404).send({ error: "Not found" });
    reply.header("Content-Type", TYPES[".m3u8"]).header("Cache-Control", "private, max-age=3600");
    return clipPlaylist(durations, first, last);
  });

  app.get<{ Params: { token: string; file: string } }>("/media/:token/snap/:file", async (req, reply) => {
    const id = req.params.file.replace(/\.jpg$/, "");
    if (!UUID.test(id) || !verifyMediaToken(req.params.token, `snap:${id}`)) return reply.status(403).send({ error: "Link expired" });
    return sendFile(reply, paths.snapshot(id));
  });

  app.get<{ Params: { token: string; file: string }; Querystring: { download?: string } }>(
    "/media/:token/render/:file",
    async (req, reply) => {
      const { token, file } = req.params;
      const id = file.replace(/\.mp4$/, "");
      if (!UUID.test(id) || !verifyMediaToken(token, `render:${id}`)) return reply.status(403).send({ error: "Link expired" });
      return sendFile(reply, paths.render(id), req.headers.range, req.query.download ? `diamond-${id.slice(0, 8)}.mp4` : undefined);
    },
  );
}
