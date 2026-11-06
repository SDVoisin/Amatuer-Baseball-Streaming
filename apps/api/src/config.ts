import path from "node:path";

const required = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing environment variable ${name}`);
  return v;
};

const isProduction = process.env.NODE_ENV === "production";

/** Which proxies to trust for the client's address (rate limiting, logs): "true", or their addresses/CIDRs. */
function trustProxy(): boolean | string {
  const v = process.env.TRUST_PROXY;
  if (v === undefined || v === "" || v === "false") return false;
  return v === "true" ? true : v;
}

export const config = {
  databaseUrl: required("DATABASE_URL", "postgres://diamond:diamond@localhost:5432/diamond"),
  storageDir: path.resolve(required("STORAGE_DIR", "./storage")),
  port: Number(required("API_PORT", "4000")),
  sessionSecret: required("SESSION_SECRET", "dev-only-secret-change-me"),
  webOrigin: required("WEB_ORIGIN", "http://localhost:5173"),
  /** In production the API also serves the built web app from here (unset in development). */
  webDist: process.env.WEB_DIST ? path.resolve(process.env.WEB_DIST) : null,
  /** Session lifetime. */
  sessionDays: 30,
  /** Media URL tokens expire after this many seconds. */
  mediaTokenTtlSec: 6 * 60 * 60,
  isProduction,
  trustProxy: trustProxy(),
  /**
   * Keep each uploaded original after it's processed (KEEP_ORIGINALS=false deletes it). Originals
   * are ~4x the size of the 720p playback copy and only used for full-quality MP4 exports;
   * without them, exports come from the 720p copy.
   */
  keepOriginals: process.env.KEEP_ORIGINALS !== "false",
  /** The organization's time zone, for dates burned into exported video (games are stored as instants). */
  timeZone: process.env.TIME_ZONE || "America/Toronto",
};

/** Refuse to start a production server with settings that would be unsafe. */
export function checkProductionConfig(): string[] {
  if (!isProduction) return [];
  const problems: string[] = [];
  if (!process.env.SESSION_SECRET || config.sessionSecret.length < 32 || /change-me|dev-only/.test(config.sessionSecret)) {
    problems.push("SESSION_SECRET must be a long random string (32+ characters). Generate one with: openssl rand -base64 48");
  }
  if (!process.env.DATABASE_URL) problems.push("DATABASE_URL must be set");
  if (!/^https:\/\//.test(config.webOrigin) && !/localhost|127\.0\.0\.1/.test(config.webOrigin)) {
    problems.push("WEB_ORIGIN must be the site's https:// address (sign-in cookies are only sent over https in production)");
  }
  return problems;
}
