/**
 * First-time setup for a new install: creates the league and its first admin, and prints the
 * admin's one-time link to choose a password.
 *
 *   pnpm --filter @diamond/api league:setup "Metro Amateur Baseball League" you@example.com "Your Name"
 *
 * Run it again later to get a fresh link for an admin who is locked out.
 */
import { eq } from "drizzle-orm";
import { config } from "../config.js";
import { issueToken } from "../routes/auth.js";
import { createDb, schema as s } from "./client.js";

const [leagueName, emailArg, name] = process.argv.slice(2);
if (!leagueName || !emailArg || !name) {
  console.error('Usage: pnpm --filter @diamond/api league:setup "League name" admin@example.com "Admin name"');
  process.exit(1);
}
const email = emailArg.toLowerCase();
const { db, pool } = createDb();
try {
  const [league] = await db.select().from(s.leagues).limit(1);
  if (!league) {
    await db.insert(s.leagues).values({ name: leagueName });
    console.log(`Created the league "${leagueName}".`);
  }
  let [admin] = await db.select().from(s.users).where(eq(s.users.email, email));
  if (!admin) {
    [admin] = await db.insert(s.users).values({ email, name, role: "admin" }).returning();
    console.log(`Created the admin account for ${email}.`);
  } else {
    await db.update(s.users).set({ role: "admin", disabledAt: null }).where(eq(s.users.id, admin.id));
  }
  const link = await issueToken(db, admin!.id, admin!.passwordHash ? "reset" : "invite", null);
  console.log(`\nOpen this link to choose your password (it works once, until ${link.expiresAt.toLocaleString()}):\n\n  ${config.webOrigin}${link.path}\n`);
} finally {
  await pool.end();
}
