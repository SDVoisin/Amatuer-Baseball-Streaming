import path from "node:path";

const required = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing environment variable ${name}`);
  return v;
};

export const config = {
  databaseUrl: required("DATABASE_URL", "postgres://diamond:diamond@localhost:5432/diamond"),
  storageDir: path.resolve(required("STORAGE_DIR", "./storage")),
  port: Number(required("API_PORT", "4000")),
  sessionSecret: required("SESSION_SECRET", "dev-only-secret-change-me"),
  webOrigin: required("WEB_ORIGIN", "http://localhost:5173"),
  /** Session lifetime. */
  sessionDays: 30,
  /** Media URL tokens expire after this many seconds. */
  mediaTokenTtlSec: 6 * 60 * 60,
  isProduction: process.env.NODE_ENV === "production",
};
