/**
 * Sign-in, accounts and passwords.
 *
 * There's no email service: an admin invites someone (or issues a password reset) and gets a
 * one-time link to send them by email or text. Opening the link lets the person choose a password.
 */
import crypto from "node:crypto";
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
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
import type { Db } from "../db/client.js";
import { schema as s } from "../db/client.js";

const uuid = z.string().uuid();
const password = z.string().min(10, "Use at least 10 characters").max(200);
const INVITE_DAYS = 14;
const RESET_DAYS = 3;

const hashToken = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

/** Issue a one-time link, replacing any unused links of the same kind. */
export async function issueToken(db: Db, userId: string, purpose: "invite" | "reset", createdBy: string | null) {
  await db.delete(s.userTokens).where(and(eq(s.userTokens.userId, userId), isNull(s.userTokens.usedAt)));
  const token = crypto.randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + (purpose === "invite" ? INVITE_DAYS : RESET_DAYS) * 86400_000);
  await db.insert(s.userTokens).values({ tokenHash: hashToken(token), userId, purpose, expiresAt, createdBy });
  return { path: `/welcome/${token}`, purpose, expiresAt };
}

/**
 * Slow down password guessing: after 8 failed sign-ins for an email from one address (or 40 from
 * one address overall) within 15 minutes, further attempts are refused until the window passes.
 */
const WINDOW_MS = 15 * 60_000;
const failures = new Map<string, number[]>();
function recent(key: string) {
  const now = Date.now();
  const list = (failures.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (list.length) failures.set(key, list);
  else failures.delete(key);
  return list;
}
function checkThrottle(req: FastifyRequest, email: string) {
  if (recent(`${req.ip}|${email}`).length >= 8 || recent(req.ip).length >= 40) {
    throw new HttpError(429, "Too many sign-in attempts. Wait 15 minutes, or ask your league admin for a password reset link.");
  }
}
function noteFailure(req: FastifyRequest, email: string) {
  for (const key of [`${req.ip}|${email}`, req.ip]) failures.set(key, [...recent(key), Date.now()]);
}
/** For tests. */
export const resetSignInThrottle = () => failures.clear();

const linksBody = {
  teamIds: z.array(uuid).max(20).default([]),
  players: z.array(z.object({ playerId: uuid, relation: z.enum(["self", "guardian"]) })).max(10).default([]),
};

export async function authRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  app.post("/api/auth/login", async (req, reply) => {
    const body = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const email = body.email.toLowerCase();
    checkThrottle(req, email);
    const [u] = await db.select().from(s.users).where(eq(s.users.email, email));
    if (!u || !u.passwordHash || !(await verifyPassword(body.password, u.passwordHash))) {
      noteFailure(req, email);
      if (u && !u.passwordHash) throw new HttpError(401, "This account isn't set up yet. Open the welcome link your league admin sent you to choose a password.");
      throw new HttpError(401, "Wrong email or password");
    }
    if (u.disabledAt) throw new HttpError(403, "This account has been switched off. Ask your league admin if you need access.");
    await db.update(s.users).set({ lastLoginAt: new Date() }).where(eq(s.users.id, u.id));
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

  app.patch("/api/auth/me", async (req) => {
    const u = requireUser(req);
    const { name } = z.object({ name: z.string().trim().min(1).max(100) }).parse(req.body);
    await db.update(s.users).set({ name }).where(eq(s.users.id, u.id));
    return { ok: true };
  });

  /** Change your own password. Other devices are signed out. */
  app.post("/api/auth/password", async (req) => {
    const u = requireUser(req);
    const body = z.object({ current: z.string().min(1), password }).parse(req.body);
    const [row] = await db.select().from(s.users).where(eq(s.users.id, u.id));
    if (!row?.passwordHash || !(await verifyPassword(body.current, row.passwordHash))) throw new HttpError(400, "Your current password isn't right");
    await db.update(s.users).set({ passwordHash: await hashPassword(body.password) }).where(eq(s.users.id, u.id));
    const sid = req.cookies[SESSION_COOKIE] ?? "";
    await db.delete(s.sessions).where(and(eq(s.sessions.userId, u.id), ne(s.sessions.id, sid)));
    return { ok: true };
  });

  // ─── One-time links ─────────────────────────────────────────────────────────

  const findToken = async (token: string) => {
    const [row] = await db
      .select({ t: s.userTokens, u: { id: s.users.id, name: s.users.name, email: s.users.email, disabledAt: s.users.disabledAt } })
      .from(s.userTokens)
      .innerJoin(s.users, eq(s.users.id, s.userTokens.userId))
      .where(eq(s.userTokens.tokenHash, hashToken(token)));
    if (!row || row.t.usedAt || row.t.expiresAt < new Date() || row.u.disabledAt) {
      throw new HttpError(410, "This link has expired or has already been used. Ask your league admin for a new one.");
    }
    return row;
  };

  app.get("/api/auth/links/:token", async (req) => {
    const { token } = z.object({ token: z.string().min(20).max(100) }).parse(req.params);
    const row = await findToken(token);
    return { name: row.u.name, email: row.u.email, purpose: row.t.purpose };
  });

  /** Choose a password from an invite or reset link, and sign in. */
  app.post("/api/auth/links/:token", async (req, reply) => {
    const { token } = z.object({ token: z.string().min(20).max(100) }).parse(req.params);
    const body = z.object({ password }).parse(req.body);
    const row = await findToken(token);
    await db.transaction(async (tx) => {
      await tx.update(s.users).set({ passwordHash: await hashPassword(body.password), lastLoginAt: new Date() }).where(eq(s.users.id, row.u.id));
      await tx.update(s.userTokens).set({ usedAt: new Date() }).where(eq(s.userTokens.tokenHash, hashToken(token)));
      await tx.delete(s.sessions).where(eq(s.sessions.userId, row.u.id));
    });
    const session = await createSession(db, row.u.id);
    setSessionCookie(reply, session.id, session.expiresAt);
    return { ok: true };
  });

  // ─── People (admin) ─────────────────────────────────────────────────────────

  /** Invite someone: creates the account and returns a welcome link to send them. */
  app.post("/api/users", async (req) => {
    const admin = requireRole(req, "admin");
    const body = z
      .object({
        email: z.string().email(),
        name: z.string().trim().min(1),
        role: roleSchema,
        // Only for scripts and tests: set a password directly instead of sending a link.
        password: password.optional(),
        ...linksBody,
      })
      .parse(req.body);
    const email = body.email.toLowerCase();
    const [taken] = await db.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, email));
    if (taken) throw new HttpError(409, "Someone already has an account with that email");
    const [u] = await db
      .insert(s.users)
      .values({ email, name: body.name, role: body.role, passwordHash: body.password ? await hashPassword(body.password) : null })
      .returning({ id: s.users.id, email: s.users.email, name: s.users.name, role: s.users.role });
    if (body.teamIds.length) await db.insert(s.userTeams).values(body.teamIds.map((teamId) => ({ userId: u!.id, teamId })));
    if (body.players.length) await db.insert(s.userPlayers).values(body.players.map((p) => ({ userId: u!.id, ...p })));
    const link = body.password ? null : await issueToken(db, u!.id, "invite", admin.id);
    return { user: u, link };
  });

  app.get("/api/users", async (req) => {
    requireRole(req, "admin");
    const users = await db
      .select({
        id: s.users.id,
        email: s.users.email,
        name: s.users.name,
        role: s.users.role,
        disabledAt: s.users.disabledAt,
        lastLoginAt: s.users.lastLoginAt,
        createdAt: s.users.createdAt,
        hasPassword: sql<boolean>`${s.users.passwordHash} is not null`,
      })
      .from(s.users)
      .orderBy(s.users.name);
    const ids = users.map((u) => u.id);
    const teams = ids.length
      ? await db
          .select({ userId: s.userTeams.userId, teamId: s.teams.id, name: s.teams.name, season: s.seasons.name })
          .from(s.userTeams)
          .innerJoin(s.teams, eq(s.teams.id, s.userTeams.teamId))
          .innerJoin(s.seasons, eq(s.seasons.id, s.teams.seasonId))
          .where(inArray(s.userTeams.userId, ids))
      : [];
    const players = ids.length
      ? await db
          .select({ userId: s.userPlayers.userId, playerId: s.players.id, relation: s.userPlayers.relation, firstName: s.players.firstName, lastName: s.players.lastName })
          .from(s.userPlayers)
          .innerJoin(s.players, eq(s.players.id, s.userPlayers.playerId))
          .where(inArray(s.userPlayers.userId, ids))
      : [];
    const pending = ids.length
      ? await db
          .select({ userId: s.userTokens.userId, purpose: s.userTokens.purpose, expiresAt: s.userTokens.expiresAt })
          .from(s.userTokens)
          .where(and(inArray(s.userTokens.userId, ids), isNull(s.userTokens.usedAt)))
          .orderBy(desc(s.userTokens.createdAt))
      : [];
    return {
      users: users.map((u) => ({
        ...u,
        status: u.disabledAt ? "off" : u.hasPassword ? "active" : "invited",
        teams: teams.filter((t) => t.userId === u.id).map(({ userId: _, ...t }) => t),
        players: players.filter((p) => p.userId === u.id).map(({ userId: _, ...p }) => p),
        openLink: pending.find((p) => p.userId === u.id && p.expiresAt > new Date()) ?? null,
      })),
    };
  });

  app.patch("/api/users/:id", async (req) => {
    const admin = requireRole(req, "admin");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const body = z
      .object({
        name: z.string().trim().min(1).optional(),
        email: z.string().email().optional(),
        role: roleSchema.optional(),
        disabled: z.boolean().optional(),
        teamIds: linksBody.teamIds.optional(),
        players: linksBody.players.optional(),
      })
      .parse(req.body);
    const [u] = await db.select().from(s.users).where(eq(s.users.id, id));
    if (!u) throw new HttpError(404, "Person not found");
    if (id === admin.id && (body.disabled || (body.role && body.role !== "admin"))) {
      throw new HttpError(409, "You can't switch off your own account or remove your own admin role");
    }
    if (body.email) {
      const [taken] = await db.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.email, body.email.toLowerCase()), ne(s.users.id, id)));
      if (taken) throw new HttpError(409, "Someone else already has an account with that email");
    }
    await db.transaction(async (tx) => {
      await tx
        .update(s.users)
        .set({
          ...(body.name && { name: body.name }),
          ...(body.email && { email: body.email.toLowerCase() }),
          ...(body.role && { role: body.role }),
          ...(body.disabled !== undefined && { disabledAt: body.disabled ? new Date() : null }),
        })
        .where(eq(s.users.id, id));
      if (body.disabled) await tx.delete(s.sessions).where(eq(s.sessions.userId, id));
      if (body.teamIds) {
        await tx.delete(s.userTeams).where(eq(s.userTeams.userId, id));
        if (body.teamIds.length) await tx.insert(s.userTeams).values(body.teamIds.map((teamId) => ({ userId: id, teamId })));
      }
      if (body.players) {
        await tx.delete(s.userPlayers).where(eq(s.userPlayers.userId, id));
        if (body.players.length) await tx.insert(s.userPlayers).values(body.players.map((p) => ({ userId: id, ...p })));
      }
    });
    return { ok: true };
  });

  /** A new one-time link: a fresh invite if they never set a password, otherwise a password reset. */
  app.post("/api/users/:id/link", async (req) => {
    const admin = requireRole(req, "admin");
    const { id } = z.object({ id: uuid }).parse(req.params);
    const [u] = await db.select().from(s.users).where(eq(s.users.id, id));
    if (!u) throw new HttpError(404, "Person not found");
    if (u.disabledAt) throw new HttpError(409, "Switch the account back on first");
    return { link: await issueToken(db, id, u.passwordHash ? "reset" : "invite", admin.id) };
  });
}
