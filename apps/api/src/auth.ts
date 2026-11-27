/**
 * Accounts, sessions and access rules.
 *
 * Roles (from the design doc):
 *   admin     – everything
 *   operator  – schedule games, upload video, tag, trim clips
 *   coach     – all league game video and stats (scouting), notes, playlists, reels
 *   player    – own profile, own team's games, playlists shared with them
 *   parent    – their child's profile; approves outside sharing
 *   recruiter – only what is shared with them (share links), no league browsing
 */
import crypto from "node:crypto";
import { promisify } from "node:util";
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Role } from "@diamond/shared";
import { config } from "./config.js";
import type { Db } from "./db/client.js";
import { schema as s } from "./db/client.js";

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, saltB64, keyB64] = stored.split("$");
  if (algo !== "scrypt" || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64");
  const key = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length);
  return crypto.timingSafeEqual(key, expected);
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

declare module "fastify" {
  interface FastifyRequest {
    user: AuthUser | null;
  }
}

export const SESSION_COOKIE = "sid";

export async function createSession(db: Db, userId: string): Promise<{ id: string; expiresAt: Date }> {
  const id = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + config.sessionDays * 86400_000);
  await db.insert(s.sessions).values({ id, userId, expiresAt });
  return { id, expiresAt };
}

export async function userFromSession(db: Db, sessionId: string | undefined): Promise<AuthUser | null> {
  if (!sessionId) return null;
  const [row] = await db
    .select({ id: s.users.id, email: s.users.email, name: s.users.name, role: s.users.role })
    .from(s.sessions)
    .innerJoin(s.users, eq(s.users.id, s.sessions.userId))
    .where(and(eq(s.sessions.id, sessionId), gt(s.sessions.expiresAt, new Date()), isNull(s.users.disabledAt)));
  return row ? { ...row, role: row.role as Role } : null;
}

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export function requireUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw new HttpError(401, "Sign in required");
  return req.user;
}

export function requireRole(req: FastifyRequest, ...roles: Role[]): AuthUser {
  const u = requireUser(req);
  if (u.role !== "admin" && !roles.includes(u.role)) throw new HttpError(403, "Not allowed for your role");
  return u;
}

export const isStaff = (u: AuthUser) => u.role === "admin" || u.role === "operator" || u.role === "coach";

/** Player ids a player/parent account is linked to. */
export async function linkedPlayerIds(db: Db, userId: string): Promise<string[]> {
  const rows = await db.select({ id: s.userPlayers.playerId }).from(s.userPlayers).where(eq(s.userPlayers.userId, userId));
  return rows.map((r) => r.id);
}

/** Teams a player/parent account can see: every team their linked players are rostered on. */
export async function visibleTeamIds(db: Db, user: AuthUser): Promise<string[] | "all"> {
  if (isStaff(user)) return "all";
  if (user.role === "recruiter") return [];
  const pids = await linkedPlayerIds(db, user.id);
  if (!pids.length) return [];
  const rows = await db
    .select({ teamId: s.rosterEntries.teamId })
    .from(s.rosterEntries)
    .where(inArray(s.rosterEntries.playerId, pids));
  return [...new Set(rows.map((r) => r.teamId))];
}

/** Admins and operators manage every team; a coach manages the teams they're assigned to. */
export async function assertCanManageTeam(db: Db, user: AuthUser, teamId: string) {
  if (user.role === "admin" || user.role === "operator") return;
  if (user.role === "coach") {
    const [mine] = await db
      .select({ teamId: s.userTeams.teamId })
      .from(s.userTeams)
      .where(and(eq(s.userTeams.userId, user.id), eq(s.userTeams.teamId, teamId)));
    if (mine) return;
  }
  throw new HttpError(403, "You can only change the roster of a team you coach");
}

export async function assertCanViewGame(db: Db, user: AuthUser, gameId: string) {
  const teams = await visibleTeamIds(db, user);
  if (teams === "all") return;
  if (!teams.length) throw new HttpError(403, "You don't have access to this game");
  const [g] = await db
    .select({ id: s.games.id })
    .from(s.games)
    .where(
      and(eq(s.games.id, gameId), or(inArray(s.games.awayTeamId, teams), inArray(s.games.homeTeamId, teams))),
    );
  if (!g) throw new HttpError(403, "You don't have access to this game");
}

/** Players visible to the user: staff see all; players/parents see their teammates. */
export async function assertCanViewPlayer(db: Db, user: AuthUser, playerId: string) {
  const teams = await visibleTeamIds(db, user);
  if (teams === "all") return;
  if (teams.length) {
    const [r] = await db
      .select({ id: s.rosterEntries.id })
      .from(s.rosterEntries)
      .where(and(eq(s.rosterEntries.playerId, playerId), inArray(s.rosterEntries.teamId, teams)));
    if (r) return;
  }
  // A player (or their parent) can always see their own profile, team or not: alumni have none.
  if ((await linkedPlayerIds(db, user.id)).includes(playerId)) return;
  throw new HttpError(403, "You don't have access to this player");
}

/** Can see a minor's private details (birth date, school, hometown)? Staff, the player, or a guardian. */
export async function canSeePrivateDetails(db: Db, user: AuthUser, playerId: string): Promise<boolean> {
  if (isStaff(user)) return true;
  return (await linkedPlayerIds(db, user.id)).includes(playerId);
}

export function setSessionCookie(reply: FastifyReply, id: string, expiresAt: Date) {
  reply.setCookie(SESSION_COOKIE, id, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: config.isProduction,
    expires: expiresAt,
  });
}

// ─── Signed media tokens ────────────────────────────────────────────────────
// Video URLs carry a short-lived signed token in the PATH (/media/<token>/<assetId>/...), so HLS
// segment URLs resolved relative to a playlist inherit it. Links can't be scraped and reused later.

export function signMediaToken(scope: string, ttlSec = config.mediaTokenTtlSec): string {
  // Expiry is rounded up to the hour, so a video's URL stays the same for an hour at a time:
  // the player doesn't reload when a page refreshes its data, and the browser can reuse
  // cached segments. Links are good for at least ttlSec.
  const exp = Math.ceil((Date.now() / 1000 + ttlSec) / 3600) * 3600;
  const sig = crypto.createHmac("sha256", config.sessionSecret).update(`${scope}:${exp}`).digest("base64url").slice(0, 32);
  return `${exp}.${sig}`;
}

export function verifyMediaToken(token: string, scope: string): boolean {
  const [expStr, sig] = token.split(".");
  const exp = Number(expStr);
  if (!sig || !Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  const expected = crypto.createHmac("sha256", config.sessionSecret).update(`${scope}:${exp}`).digest("base64url").slice(0, 32);
  return expected.length === sig.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}

// ─── Field servers (device tokens) ──────────────────────────────────────────

export interface DevicePrincipal {
  id: string;
  fieldId: string;
  name: string;
}

declare module "fastify" {
  interface FastifyRequest {
    device: DevicePrincipal | null;
  }
}

export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
export const newDeviceToken = () => `fs_${crypto.randomBytes(24).toString("base64url")}`;

/** URLs a field server may call. Everything else needs a person's session. */
const DEVICE_ROUTES = [/^\/api\/field\//, /^\/api\/time$/, /^\/api\/games\/[0-9a-f-]{36}\/live-state$/, /^\/api\/games\/[0-9a-f-]{36}\/assets$/, /^\/api\/assets\/[0-9a-f-]{36}(\/upload|\/complete)?(\?.*)?$/];
export const deviceMayCall = (url: string) => DEVICE_ROUTES.some((r) => r.test(url.split("?")[0]!));

export function requireDevice(req: FastifyRequest): DevicePrincipal {
  if (!req.device) throw new HttpError(401, "Field server token required");
  return req.device;
}

// ─── Secrets at rest (stream keys) ──────────────────────────────────────────

const secretKey = () => crypto.createHash("sha256").update(`${config.sessionSecret}:secrets`).digest();

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `enc:${Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64")}`;
}

export function decryptSecret(stored: string | undefined | null): string | undefined {
  if (!stored) return undefined;
  if (!stored.startsWith("enc:")) return stored;
  const buf = Buffer.from(stored.slice(4), "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", secretKey(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

export const maskSecret = (stored: string | undefined | null) => {
  const plain = decryptSecret(stored);
  return plain ? `••••${plain.slice(-4)}` : undefined;
};
