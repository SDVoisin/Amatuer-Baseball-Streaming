/**
 * Public recruiter view of a shared reel: no account needed, but the link is private,
 * expires, can be revoked, and every view is logged for the family to see.
 */
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  type BattingLine,
  type PitchingLine,
  addBatting,
  addPitching,
  battingRates,
  emptyBattingLine,
  emptyPitchingLine,
  formatIp,
  pitchingRates,
} from "@diamond/shared";
import { HttpError, signMediaToken } from "../auth.js";
import { schema as s } from "../db/client.js";
import { playlistItems } from "./playlists.js";

export async function shareRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.get("/api/share/:token", async (req) => {
    const { token } = z.object({ token: z.string().min(10).max(100) }).parse(req.params);
    const [link] = await db
      .select()
      .from(s.shareLinks)
      .where(and(eq(s.shareLinks.token, token), isNull(s.shareLinks.revokedAt), gt(s.shareLinks.expiresAt, new Date())));
    if (!link || !link.playlistId) throw new HttpError(404, "This link has expired or was turned off");
    const [pl] = await db.select().from(s.playlists).where(eq(s.playlists.id, link.playlistId));
    if (!pl) throw new HttpError(404, "This link has expired or was turned off");
    await db.insert(s.shareViews).values({ token, userAgent: req.headers["user-agent"]?.slice(0, 300) });

    let player = null;
    if (pl.playerId) {
      const [p] = await db.select().from(s.players).where(eq(s.players.id, pl.playerId));
      if (p) {
        const bat = await db.select({ line: s.playerGameBatting.line }).from(s.playerGameBatting).where(eq(s.playerGameBatting.playerId, p.id));
        const pit = await db.select({ line: s.playerGamePitching.line }).from(s.playerGamePitching).where(eq(s.playerGamePitching.playerId, p.id));
        const b = bat.reduce<BattingLine>((acc, r) => addBatting(acc, r.line), emptyBattingLine());
        const pt = pit.reduce<PitchingLine>((acc, r) => addPitching(acc, r.line), emptyPitchingLine());
        // Only what the family approved for outside eyes: no birth date, no hometown.
        player = {
          name: `${p.firstName} ${p.lastName}`,
          gradYear: p.gradYear,
          primaryPosition: p.primaryPosition,
          positions: p.positions,
          bats: p.bats,
          throws: p.throws,
          heightIn: p.heightIn,
          weightLb: p.weightLb,
          school: p.externalShareApproved ? p.school : null,
          bio: p.bio,
          batting: b.PA > 0 ? { line: b, rates: battingRates(b) } : null,
          pitching: pt.outs > 0 ? { line: pt, ip: formatIp(pt.outs), rates: pitchingRates(pt) } : null,
        };
      }
    }
    const [render] = link.allowDownload
      ? await db
          .select()
          .from(s.renders)
          .where(and(eq(s.renders.playlistId, pl.id), eq(s.renders.status, "done")))
          .orderBy(desc(s.renders.createdAt))
          .limit(1)
      : [];
    return {
      title: pl.title,
      description: pl.description,
      expiresAt: link.expiresAt,
      player,
      items: await playlistItems(db, null, pl.id),
      download: render ? `/media/${signMediaToken(`render:${render.id}`, 3600)}/render/${render.id}.mp4?download=1` : null,
    };
  });
}
