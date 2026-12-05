import { existsSync } from "node:fs";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { ZodError } from "zod";
import { GameLogError } from "@diamond/shared";
import { eq, sql } from "drizzle-orm";
import { HttpError, SESSION_COOKIE, deviceMayCall, hashToken, userFromSession } from "./auth.js";
import { config } from "./config.js";
import { type Db, schema } from "./db/client.js";
import { fieldRoutes } from "./routes/field.js";
import { liveRoutes } from "./routes/live.js";
import { assetRoutes } from "./routes/assets.js";
import { authRoutes } from "./routes/auth.js";
import { clipRoutes } from "./routes/clips.js";
import { gameRoutes } from "./routes/games.js";
import { leagueRoutes } from "./routes/league.js";
import { logRoutes } from "./routes/log.js";
import { mediaRoutes } from "./routes/media.js";
import { developmentRoutes } from "./routes/development.js";
import { playerRoutes } from "./routes/players.js";
import { playlistRoutes } from "./routes/playlists.js";
import { shareRoutes } from "./routes/share.js";
import { biomechRoutes } from "./routes/biomech.js";
import { programRoutes } from "./routes/programs.js";
import { statSheetRoutes } from "./routes/statsheets.js";

export interface AppDeps {
  db: Db;
  /** Wake the job worker after enqueueing (optional). */
  pokeWorker?: () => void;
}

declare module "fastify" {
  interface FastifyInstance {
    deps: AppDeps;
  }
}

export async function buildApp(deps: AppDeps, opts: { logger?: boolean } = {}) {
  const app = Fastify({
    logger: opts.logger ?? false,
    // Upload chunks arrive as raw bodies; allow up to 64 MB per chunk.
    bodyLimit: 64 * 1024 * 1024,
    // Behind a reverse proxy (Caddy, nginx, a platform's load balancer), trust its client address.
    trustProxy: config.trustProxy,
  });
  app.decorate("deps", deps);
  await app.register(cookie, { secret: config.sessionSecret });
  await app.register(cors, { origin: config.webOrigin, credentials: true });

  // Raw upload chunks are streamed straight to disk.
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));

  app.decorateRequest("user", null);
  app.decorateRequest("device", null);
  app.addHook("onRequest", async (req, reply) => {
    const auth = req.headers.authorization;
    if (auth?.startsWith("Bearer fs_")) {
      // A field server. It acts as an operator, but only on the routes field servers need.
      const [server] = await deps.db
        .select({ id: schema.fieldServers.id, fieldId: schema.fieldServers.fieldId, name: schema.fieldServers.name })
        .from(schema.fieldServers)
        .where(eq(schema.fieldServers.tokenHash, hashToken(auth.slice(7))));
      if (!server) return reply.status(401).send({ error: "Unknown field server token" });
      if (!deviceMayCall(req.url)) return reply.status(403).send({ error: "Field servers can't call this" });
      req.device = server;
      req.user = { id: server.id, email: `${server.id}@field`, name: server.name, role: "operator" };
      return;
    }
    req.user = await userFromSession(deps.db, req.cookies[SESSION_COOKIE]);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.statusCode).send({ error: err.message });
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: describeIssues(err), issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    }
    if (err instanceof GameLogError) return reply.status(422).send({ error: err.message, entryId: err.entryId });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.status(status).send({ error: (err as Error).message });
    req.log.error(err);
    return reply.status(500).send({ error: "Something went wrong" });
  });

  // Security headers on every response. The web app's own pages also get a content policy.
  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    // Invite, reset and share links carry their token in the path; never send it to other sites.
    reply.header("Referrer-Policy", "same-origin");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (config.isProduction) reply.header("Strict-Transport-Security", "max-age=31536000");
    const type = String(reply.getHeader("content-type") ?? "");
    if (type.startsWith("text/html")) {
      reply.header(
        "Content-Security-Policy",
        [
          "default-src 'self'",
          // The TrackMan screenshot reader and the biomechanics body tracker run as WebAssembly.
          "script-src 'self' 'wasm-unsafe-eval'",
          "img-src 'self' data: blob:",
          "media-src 'self' blob:",
          "worker-src 'self' blob:",
          // The score-bug overlay page uses a style element.
          "style-src 'self' 'unsafe-inline'",
          // Google's copy of the body-tracking model, only if this server's own copy is missing.
          "connect-src 'self' https://storage.googleapis.com",
          "frame-ancestors 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join("; "),
      );
    }
    return payload;
  });

  /** For uptime checks and container health: the API is up and can reach the database. */
  app.get("/api/health", async (_req, reply) => {
    try {
      await deps.db.execute(sql`select 1`);
      return { ok: true };
    } catch {
      return reply.status(503).send({ ok: false, error: "Database unreachable" });
    }
  });
  await app.register(authRoutes);
  await app.register(leagueRoutes);
  await app.register(gameRoutes);
  await app.register(logRoutes);
  await app.register(assetRoutes);
  await app.register(clipRoutes);
  await app.register(playerRoutes);
  await app.register(playlistRoutes);
  await app.register(shareRoutes);
  await app.register(fieldRoutes);
  await app.register(liveRoutes);
  await app.register(developmentRoutes);
  await app.register(statSheetRoutes);
  await app.register(programRoutes);
  await app.register(biomechRoutes);
  await app.register(mediaRoutes);

  // Production: serve the built web app, with client-side routes falling back to index.html.
  if (config.webDist && existsSync(config.webDist)) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      wildcard: false,
      // Built assets have content hashes in their names, so they never change; the page itself always revalidates.
      setHeaders: (res, file) => res.header("Cache-Control", /[\\/]assets[\\/]/.test(file) ? "public, max-age=31536000, immutable" : "no-cache"),
    });
    app.setNotFoundHandler((req, reply) => {
      // A missing /assets/ file is a 404, never the page (a stale tab asking for an old build's file
      // must not get HTML back as JavaScript).
      if (req.method === "GET" && !/^\/(api|media|assets)\//.test(req.url)) {
        return reply.header("Cache-Control", "no-cache").sendFile("index.html");
      }
      return reply.status(404).send({ error: "Not found" });
    });
  }
  return app;
}

/** A readable sentence for the first problem in a request ("Short name can't be empty"). */
export function describeIssues(err: ZodError): string {
  const i = err.issues[0];
  if (!i) return "Invalid request";
  const field = [...i.path].reverse().find((p) => typeof p === "string") as string | undefined;
  const name = field
    ? field
        .replace(/Id$/, "")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/^./, (c) => c.toUpperCase())
        .replace(/\b([A-Z])([a-z]+)/g, (m, a, b, off) => (off === 0 ? m : a.toLowerCase() + b))
    : "Request";
  const issue = i as { code: string; minimum?: number | bigint; maximum?: number | bigint; origin?: string; input?: unknown };
  if (issue.code === "invalid_type" && issue.input === undefined) return `${name} is required`;
  if (issue.code === "too_small" && issue.origin === "string") return Number(issue.minimum) <= 1 ? `${name} can't be empty` : `${name} must be at least ${issue.minimum} characters`;
  if (issue.code === "too_big" && issue.origin === "string") return `${name} can be at most ${issue.maximum} characters`;
  if (issue.code === "too_small") return `${name} must be at least ${issue.minimum}`;
  if (issue.code === "too_big") return `${name} can be at most ${issue.maximum}`;
  if (issue.code === "invalid_format" || issue.code === "invalid_string") return `${name} isn't valid`;
  if (issue.code === "invalid_value" || issue.code === "invalid_enum_value") return `${name} isn't one of the allowed choices`;
  return `${name}: ${i.message}`;
}
