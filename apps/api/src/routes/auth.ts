import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { roleSchema } from "@diamond/shared";
import {
  HttpError,
  SESSION_COOKIE,
  createSession,
  hashPassword,
  linkedPlayerIds,
  requireRole,
  requireUser,
  setSessionCookie,
  verifyPassword,
} from "../auth.js";
import { schema as s } from "../db/client.js";

export async function authRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.post("/api/auth/login", async (req, reply) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const [u] = await db.select().from(s.users).where(eq(s.users.email, body.email.toLowerCase()));
    if (!u || !(await verifyPassword(body.password, u.passwordHash))) throw new HttpError(401, "Wrong email or password");
    const session = await createSession(db, u.id);
    setSessionCookie(reply, session.id, session.expiresAt);
    return { user: { id: u.id, email: u.email, name: u.name, role: u.role } };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const sid = req.cookies[SESSION_COOKIE];
    if (sid) await db.delete(s.sessions).where(eq(s.sessions.id, sid));
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", async (req) => {
    const u = requireUser(req);
    const players = u.role === "player" || u.role === "parent" ? await linkedPlayerIds(db, u.id) : [];
    const teams = await db.select({ teamId: s.userTeams.teamId }).from(s.userTeams).where(eq(s.userTeams.userId, u.id));
    return { user: u, playerIds: players, teamIds: teams.map((t) => t.teamId) };
  });

  // Admins create accounts and link them to teams or players.
  app.post("/api/users", async (req) => {
    requireRole(req, "admin");
    const body = z
      .object({
        email: z.string().email(),
        name: z.string().min(1),
        password: z.string().min(8),
        role: roleSchema,
        teamIds: z.array(z.string().uuid()).default([]),
        players: z.array(z.object({ playerId: z.string().uuid(), relation: z.enum(["self", "guardian"]) })).default([]),
      })
      .parse(req.body);
    const [u] = await db
      .insert(s.users)
      .values({ email: body.email.toLowerCase(), name: body.name, role: body.role, passwordHash: await hashPassword(body.password) })
      .returning({ id: s.users.id, email: s.users.email, name: s.users.name, role: s.users.role });
    if (body.teamIds.length) await db.insert(s.userTeams).values(body.teamIds.map((teamId) => ({ userId: u!.id, teamId })));
    if (body.players.length) await db.insert(s.userPlayers).values(body.players.map((p) => ({ userId: u!.id, ...p })));
    return { user: u };
  });

  app.get("/api/users", async (req) => {
    requireRole(req, "admin");
    return {
      users: await db
        .select({ id: s.users.id, email: s.users.email, name: s.users.name, role: s.users.role })
        .from(s.users)
        .orderBy(s.users.name),
    };
  });
}
