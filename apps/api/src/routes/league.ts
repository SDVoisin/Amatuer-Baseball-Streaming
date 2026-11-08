/**
 * League structure: leagues, seasons, teams, fields, players and rosters.
 */
import { and, asc, eq, ilike, inArray, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError, assertCanManageTeam, canSeePrivateDetails, isStaff, linkedPlayerIds, requireRole, requireUser, visibleTeamIds } from "../auth.js";
import { schema as s } from "../db/client.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });

const playerBody = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  birthDate: z.string().date().nullish(),
  bats: z.enum(["L", "R", "S"]).nullish(),
  throws: z.enum(["L", "R"]).nullish(),
  primaryPosition: z.string().max(4).nullish(),
  positions: z.array(z.string().max(4)).nullish(),
  gradYear: z.number().int().min(2000).max(2100).nullish(),
  heightIn: z.number().int().min(36).max(96).nullish(),
  weightLb: z.number().int().min(50).max(400).nullish(),
  school: z.string().nullish(),
  hometown: z.string().nullish(),
  bio: z.string().max(2000).nullish(),
});

/** Public-safe view of a player: hides a minor's private details from people who shouldn't see them. */
export function publicPlayer(p: typeof s.players.$inferSelect, showPrivate: boolean) {
  const { birthDate, school, hometown, consentAt, consentVersion, ...rest } = p;
  return showPrivate ? { ...rest, birthDate, school, hometown, consentAt, consentVersion } : rest;
}

export async function leagueRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  // ── Leagues and seasons ──
  app.get("/api/leagues", async (req) => {
    requireUser(req);
    const leagues = await db.select().from(s.leagues).orderBy(asc(s.leagues.name));
    const seasons = await db.select().from(s.seasons).orderBy(asc(s.seasons.year));
    return { leagues: leagues.map((l) => ({ ...l, seasons: seasons.filter((x) => x.leagueId === l.id) })) };
  });

  app.post("/api/leagues", async (req) => {
    requireRole(req, "admin");
    const body = z.object({ name: z.string().min(1) }).parse(req.body);
    const [l] = await db.insert(s.leagues).values(body).returning();
    return { league: l };
  });

  app.post("/api/seasons", async (req) => {
    requireRole(req, "admin");
    const body = z
      .object({
        leagueId: uuid,
        name: z.string().min(1),
        year: z.number().int(),
        inningsPerGame: z.number().int().min(1).max(12).default(7),
        clipRules: z.record(z.string(), z.number()).nullish(),
      })
      .parse(req.body);
    const [season] = await db.insert(s.seasons).values(body).returning();
    return { season };
  });

  app.patch("/api/seasons/:id", async (req) => {
    requireRole(req, "admin");
    const { id } = idParam.parse(req.params);
    const body = z
      .object({ name: z.string().min(1).optional(), year: z.number().int().optional(), inningsPerGame: z.number().int().min(1).max(12).optional() })
      .parse(req.body);
    const [season] = await db.update(s.seasons).set(body).where(eq(s.seasons.id, id)).returning();
    if (!season) throw new HttpError(404, "Season not found");
    return { season };
  });

  app.get("/api/seasons/:id", async (req) => {
    requireUser(req);
    const { id } = idParam.parse(req.params);
    const [season] = await db.select().from(s.seasons).where(eq(s.seasons.id, id));
    if (!season) throw new HttpError(404, "Season not found");
    const teams = await db.select().from(s.teams).where(eq(s.teams.seasonId, id)).orderBy(asc(s.teams.name));
    const fields = await db.select().from(s.fields).where(eq(s.fields.leagueId, season.leagueId)).orderBy(asc(s.fields.name));
    return { season, teams, fields };
  });

  // ── Teams and rosters ──
  app.post("/api/teams", async (req) => {
    requireRole(req, "admin");
    const body = z
      .object({ seasonId: uuid, name: z.string().min(1), shortName: z.string().min(1).max(6), color: z.string().nullish() })
      .parse(req.body);
    const [team] = await db.insert(s.teams).values(body).returning();
    return { team };
  });

  app.patch("/api/teams/:id", async (req) => {
    requireRole(req, "admin");
    const { id } = idParam.parse(req.params);
    const body = z
      .object({ name: z.string().min(1).optional(), shortName: z.string().min(1).max(6).optional(), color: z.string().nullish() })
      .parse(req.body);
    const [team] = await db.update(s.teams).set(body).where(eq(s.teams.id, id)).returning();
    if (!team) throw new HttpError(404, "Team not found");
    return { team };
  });

  app.delete("/api/teams/:id", async (req) => {
    requireRole(req, "admin");
    const { id } = idParam.parse(req.params);
    const [used] = await db
      .select({ id: s.games.id })
      .from(s.games)
      .where(or(eq(s.games.awayTeamId, id), eq(s.games.homeTeamId, id)))
      .limit(1);
    if (used) throw new HttpError(409, "This team has games on the schedule. Remove those games first.");
    await db.delete(s.teams).where(eq(s.teams.id, id));
    return { ok: true };
  });

  /**
   * Add a whole roster at once (pasted from a spreadsheet). A player already on this team with the
   * same name is updated rather than added twice, so pasting a corrected list is safe.
   */
  /**
   * Import a whole organization's rosters at once (from a spreadsheet with a Team column).
   * Teams are created in the season as needed. A player who already exists (same first and last
   * name) keeps their history: their details are updated and they join the team.
   */
  app.post("/api/seasons/:id/roster-import", async (req) => {
    requireRole(req, "coach", "operator");
    const { id: seasonId } = idParam.parse(req.params);
    const { rows } = z
      .object({
        rows: z
          .array(
            playerBody
              .pick({ firstName: true, lastName: true, bats: true, throws: true, primaryPosition: true, positions: true, gradYear: true, heightIn: true, weightLb: true, school: true, hometown: true })
              .extend({ team: z.string().trim().min(1, "Every row needs a team").max(60), jerseyNumber: z.string().max(3).nullish() }),
          )
          .min(1)
          .max(1000),
      })
      .parse(req.body);
    const [season] = await db.select().from(s.seasons).where(eq(s.seasons.id, seasonId));
    if (!season) throw new HttpError(404, "Season not found");
    const teams = await db.select().from(s.teams).where(eq(s.teams.seasonId, seasonId));
    const teamByName = new Map(teams.map((t) => [t.name.trim().toLowerCase(), t]));
    const everyone = await db.select().from(s.players);
    const key = (f: string, l: string) => `${f.trim().toLowerCase().replace(/\s+/g, " ")}|${l.trim().toLowerCase().replace(/\s+/g, " ")}`;
    const byName = new Map<string, (typeof everyone)[number]>();
    for (const p of everyone) if (!byName.has(key(p.firstName, p.lastName))) byName.set(key(p.firstName, p.lastName), p);
    const result = { teamsCreated: [] as string[], added: 0, updated: 0 };
    await db.transaction(async (tx) => {
      for (const { team: teamName, jerseyNumber, ...p } of rows) {
        let team = teamByName.get(teamName.toLowerCase());
        if (!team) {
          [team] = await tx.insert(s.teams).values({ seasonId, name: teamName, shortName: shortNameFor(teamName) }).returning();
          teamByName.set(teamName.toLowerCase(), team!);
          result.teamsCreated.push(teamName);
        }
        const details = Object.fromEntries(
          Object.entries(p).filter(([k, v]) => k !== "firstName" && k !== "lastName" && v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length)),
        );
        const existing = byName.get(key(p.firstName, p.lastName));
        let playerId: string;
        if (existing) {
          if (Object.keys(details).length) await tx.update(s.players).set(details).where(eq(s.players.id, existing.id));
          playerId = existing.id;
          result.updated++;
        } else {
          const [created] = await tx
            .insert(s.players)
            .values({ ...details, firstName: p.firstName.trim(), lastName: p.lastName.trim() })
            .returning();
          playerId = created!.id;
          byName.set(key(p.firstName, p.lastName), created!);
          result.added++;
        }
        await tx
          .insert(s.rosterEntries)
          .values({ teamId: team!.id, playerId, jerseyNumber: jerseyNumber ?? null })
          .onConflictDoUpdate({ target: [s.rosterEntries.teamId, s.rosterEntries.playerId], set: { jerseyNumber: jerseyNumber ?? null } });
      }
    });
    return result;
  });

  app.post("/api/teams/:id/roster/bulk", async (req) => {
    const user = requireRole(req, "coach", "operator");
    const { id } = idParam.parse(req.params);
    await assertCanManageTeam(db, user, id);
    const { players } = z
      .object({
        players: z
          .array(
            playerBody.pick({ firstName: true, lastName: true, bats: true, throws: true, primaryPosition: true, gradYear: true }).extend({
              jerseyNumber: z.string().max(3).nullish(),
            }),
          )
          .min(1)
          .max(60),
      })
      .parse(req.body);
    const [team] = await db.select({ id: s.teams.id }).from(s.teams).where(eq(s.teams.id, id));
    if (!team) throw new HttpError(404, "Team not found");
    const current = await db
      .select({ player: s.players })
      .from(s.rosterEntries)
      .innerJoin(s.players, eq(s.players.id, s.rosterEntries.playerId))
      .where(eq(s.rosterEntries.teamId, id));
    const key = (f: string, l: string) => `${f.trim().toLowerCase()} ${l.trim().toLowerCase()}`;
    const byName = new Map(current.map((r) => [key(r.player.firstName, r.player.lastName), r.player]));
    let added = 0;
    let updated = 0;
    await db.transaction(async (tx) => {
      for (const { jerseyNumber, ...p } of players) {
        const existing = byName.get(key(p.firstName, p.lastName));
        // Only fill in what the pasted row gives; the name already matches, so it's left as entered.
        const { firstName: _f, lastName: _l, ...rest } = p;
        const details = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== null && v !== ""));
        let playerId: string;
        if (existing) {
          await tx.update(s.players).set(details).where(eq(s.players.id, existing.id));
          playerId = existing.id;
          updated++;
        } else {
          const [created] = await tx.insert(s.players).values({ ...p, firstName: p.firstName.trim(), lastName: p.lastName.trim() }).returning();
          playerId = created!.id;
          added++;
        }
        await tx
          .insert(s.rosterEntries)
          .values({ teamId: id, playerId, jerseyNumber: jerseyNumber ?? null })
          .onConflictDoUpdate({ target: [s.rosterEntries.teamId, s.rosterEntries.playerId], set: { jerseyNumber: jerseyNumber ?? null } });
      }
    });
    return { added, updated };
  });

  app.get("/api/teams/:id", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    const visible = await visibleTeamIds(db, user);
    if (visible !== "all" && !visible.includes(id)) throw new HttpError(403, "You don't have access to this team");
    const [team] = await db.select().from(s.teams).where(eq(s.teams.id, id));
    if (!team) throw new HttpError(404, "Team not found");
    const roster = await db
      .select({ entry: s.rosterEntries, player: s.players })
      .from(s.rosterEntries)
      .innerJoin(s.players, eq(s.players.id, s.rosterEntries.playerId))
      .where(eq(s.rosterEntries.teamId, id))
      .orderBy(asc(s.players.lastName));
    const mine = await linkedPlayerIds(db, user.id);
    return {
      team,
      roster: roster.map((r) => ({
        rosterId: r.entry.id,
        jerseyNumber: r.entry.jerseyNumber,
        player: publicPlayer(r.player, isStaff(user) || mine.includes(r.player.id)),
      })),
    };
  });

  app.post("/api/teams/:id/roster", async (req) => {
    const user = requireRole(req, "coach", "operator");
    const { id } = idParam.parse(req.params);
    await assertCanManageTeam(db, user, id);
    const body = z.object({ playerId: uuid, jerseyNumber: z.string().max(3).nullish() }).parse(req.body);
    const [entry] = await db
      .insert(s.rosterEntries)
      .values({ teamId: id, ...body })
      .onConflictDoUpdate({ target: [s.rosterEntries.teamId, s.rosterEntries.playerId], set: { jerseyNumber: body.jerseyNumber } })
      .returning();
    return { entry };
  });

  app.delete("/api/roster/:id", async (req) => {
    const user = requireRole(req, "coach", "operator");
    const { id } = idParam.parse(req.params);
    const [entry] = await db.select().from(s.rosterEntries).where(eq(s.rosterEntries.id, id));
    if (!entry) throw new HttpError(404, "Not on the roster");
    await assertCanManageTeam(db, user, entry.teamId);
    await db.delete(s.rosterEntries).where(eq(s.rosterEntries.id, id));
    return { ok: true };
  });

  // ── Fields ──
  app.post("/api/fields", async (req) => {
    requireRole(req, "admin");
    const body = z
      .object({ leagueId: uuid, name: z.string().min(1), address: z.string().nullish(), notes: z.string().nullish() })
      .parse(req.body);
    const [field] = await db.insert(s.fields).values(body).returning();
    return { field };
  });

  app.patch("/api/fields/:id", async (req) => {
    requireRole(req, "admin");
    const { id } = idParam.parse(req.params);
    const body = z.object({ name: z.string().min(1).optional(), address: z.string().nullish(), notes: z.string().nullish() }).parse(req.body);
    const [field] = await db.update(s.fields).set(body).where(eq(s.fields.id, id)).returning();
    if (!field) throw new HttpError(404, "Field not found");
    return { field };
  });

  // ── Players ──
  app.get("/api/players", async (req) => {
    const user = requireUser(req);
    const q = z.object({ search: z.string().optional(), teamId: uuid.optional() }).parse(req.query);
    const visible = await visibleTeamIds(db, user);
    const conds = [];
    // Every word has to match the first or last name, so "evan thom" finds Evan Thompson.
    for (const word of (q.search ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 4)) {
      const like = `%${word.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      conds.push(or(ilike(s.players.firstName, like), ilike(s.players.lastName, like)));
    }
    let teamFilter: string[] | null = q.teamId ? [q.teamId] : null;
    if (visible !== "all") teamFilter = (teamFilter ?? visible).filter((t) => visible.includes(t));
    if (teamFilter) {
      if (!teamFilter.length) return { players: [] };
      const ids = await db
        .select({ id: s.rosterEntries.playerId })
        .from(s.rosterEntries)
        .where(inArray(s.rosterEntries.teamId, teamFilter));
      if (!ids.length) return { players: [] };
      conds.push(inArray(s.players.id, [...new Set(ids.map((r) => r.id))]));
    }
    const rows = await db
      .select()
      .from(s.players)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(s.players.lastName), asc(s.players.firstName))
      .limit(500);
    return { players: rows.map((p) => publicPlayer(p, isStaff(user))) };
  });

  app.post("/api/players", async (req) => {
    requireRole(req, "coach", "operator");
    const body = playerBody.parse(req.body);
    const [player] = await db.insert(s.players).values(body).returning();
    return { player };
  });

  app.patch("/api/players/:id", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    const mine = await linkedPlayerIds(db, user.id);
    const isGuardian = user.role === "parent" && mine.includes(id);
    const isSelf = user.role === "player" && mine.includes(id);
    if (!isStaff(user) && !isGuardian && !isSelf) throw new HttpError(403, "You can't edit this player");

    const body = playerBody
      .partial()
      .extend({
        consentStatus: z.enum(["none", "pending", "granted", "revoked"]).optional(),
        externalShareApproved: z.boolean().optional(),
      })
      .parse(req.body);
    // Consent and outside sharing are the family's decision (or an admin recording it).
    if ((body.consentStatus !== undefined || body.externalShareApproved !== undefined) && !isGuardian && user.role !== "admin") {
      throw new HttpError(403, "Only a parent/guardian or an admin can change consent and sharing");
    }
    const update: Partial<typeof s.players.$inferInsert> = { ...body };
    if (body.consentStatus) {
      update.consentAt = new Date();
      update.consentVersion = "2026-10";
    }
    const [player] = await db.update(s.players).set(update).where(eq(s.players.id, id)).returning();
    if (!player) throw new HttpError(404, "Player not found");
    return { player: publicPlayer(player, await canSeePrivateDetails(db, user, id)) };
  });
}

/** A scoreboard short name for a team: "18U Roster" → 18U, "14U Jacques" → 14UJAC. */
export function shortNameFor(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => !/^(roster|team)$/i.test(w));
  const age = words.find((w) => /^\d{1,2}u$/i.test(w));
  if (age) {
    const rest = words.filter((w) => w !== age && !/^glc$/i.test(w));
    return (age.toUpperCase() + (rest[0] ?? "").slice(0, 6 - age.length).toUpperCase()).slice(0, 6);
  }
  const acronym = words.find((w) => /^[A-Z]{2,6}$/.test(w));
  if (acronym) return acronym;
  return words.map((w) => w[0]!.toUpperCase()).join("").slice(0, 6) || name.slice(0, 6).toUpperCase();
}
