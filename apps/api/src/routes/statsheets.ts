/**
 * Past-season stat sheets: GameChanger team stats (or any spreadsheet) pasted in as a reference
 * for staff. The page reads the paste; this stores it, links rows to players, and shows a player's
 * lines across every sheet on their profile. Staff only.
 *
 *   GET    /api/stat-sheets                 every sheet, newest season first
 *   POST   /api/stat-sheets/match           which player each pasted row is (for the preview)
 *   POST   /api/stat-sheets                 save a sheet
 *   GET    /api/stat-sheets/:id             a sheet with its rows
 *   PATCH  /api/stat-sheets/:id             title, team, season, kind, notes
 *   DELETE /api/stat-sheets/:id
 *   PATCH  /api/stat-sheet-rows/:id         link a row to a player, or unlink it
 *   GET    /api/players/:id/stat-sheets     a player's lines from every sheet
 */
import { asc, desc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { STAT_SHEET_KINDS, matchPlayer } from "@diamond/shared";
import { HttpError, requireRole } from "../auth.js";
import { schema as s } from "../db/client.js";

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const staff = (req: Parameters<typeof requireRole>[0]) => requireRole(req, "coach", "operator");
const kind = z.enum(STAT_SHEET_KINDS.map((k) => k.key) as [string, ...string[]]);
const cell = z.string().max(40);
const rowIn = z.object({ name: z.string().trim().max(120), first: z.string().max(80).nullish(), last: z.string().max(80).nullish(), jersey: z.string().max(4).nullish() });

export async function statSheetRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  /** Every player, with the jersey number from their most recent roster, for matching names. */
  async function candidates() {
    const rows = await db.execute(sql`
      select p.id, p.first_name as "firstName", p.last_name as "lastName",
        (select r.jersey_number from roster_entries r join teams t on t.id = r.team_id join seasons se on se.id = t.season_id
          where r.player_id = p.id order by se.year desc, se.created_at desc limit 1) as "jerseyNumber"
      from players p`);
    return rows.rows as { id: string; firstName: string; lastName: string; jerseyNumber: string | null }[];
  }

  app.get("/api/stat-sheets", async (req) => {
    staff(req);
    const sheets = (
      await db.execute(sql`
        select sh.id, sh.title, sh.team_name as "teamName", sh.season_label as "seasonLabel", sh.kind, sh.source, sh.created_at as "createdAt",
          count(r.*) filter (where not r.total)::int as players,
          count(r.player_id)::int as linked
        from stat_sheets sh left join stat_sheet_rows r on r.sheet_id = sh.id
        group by sh.id
        order by sh.season_label desc, sh.team_name, sh.kind, sh.created_at desc`)
    ).rows;
    return { sheets };
  });

  app.post("/api/stat-sheets/match", async (req) => {
    staff(req);
    const { rows } = z.object({ rows: z.array(rowIn).max(200) }).parse(req.body);
    const players = await candidates();
    const byId = new Map(players.map((p) => [p.id, p]));
    return {
      matches: rows.map((r) => {
        const id = r.name ? matchPlayer({ name: r.name, first: r.first ?? null, last: r.last ?? null, jersey: r.jersey ?? null }, players) : null;
        const p = id ? byId.get(id) : undefined;
        return p ? { playerId: p.id, name: `${p.firstName} ${p.lastName}` } : null;
      }),
    };
  });

  app.post("/api/stat-sheets", async (req) => {
    const user = staff(req);
    const body = z
      .object({
        title: z.string().trim().max(120).nullish(),
        teamName: z.string().trim().min(1).max(60),
        seasonLabel: z.string().trim().min(1).max(40),
        kind,
        source: z.enum(["gamechanger", "other"]).default("gamechanger"),
        notes: z.string().max(2000).nullish(),
        columns: z.array(z.object({ label: z.string().trim().min(1).max(30), group: z.string().max(30).nullable() })).min(1).max(120),
        rows: z
          .array(z.object({ name: z.string().trim().min(1).max(120), jersey: z.string().max(4).nullish(), values: z.array(cell), total: z.boolean().default(false), playerId: uuid.nullish() }))
          .min(1)
          .max(200),
      })
      .parse(req.body);
    if (body.rows.some((r) => r.values.length !== body.columns.length)) throw new HttpError(400, "Every row needs a value (even an empty one) for each column");
    const kindLabel = STAT_SHEET_KINDS.find((k) => k.key === body.kind)!.label;
    const sheet = await db.transaction(async (tx) => {
      const [sh] = await tx
        .insert(s.statSheets)
        .values({
          title: body.title || `${body.teamName} ${kindLabel.toLowerCase()}, ${body.seasonLabel}`,
          teamName: body.teamName,
          seasonLabel: body.seasonLabel,
          kind: body.kind,
          source: body.source,
          notes: body.notes ?? null,
          columns: body.columns,
          createdBy: user.id,
        })
        .returning();
      await tx.insert(s.statSheetRows).values(
        body.rows.map((r, i) => ({ sheetId: sh!.id, position: i, playerId: r.total ? null : (r.playerId ?? null), name: r.name, jersey: r.jersey ?? null, values: r.values, total: r.total })),
      );
      return sh!;
    });
    return { sheet };
  });

  async function getSheet(id: string) {
    const [sheet] = await db.select().from(s.statSheets).where(eq(s.statSheets.id, id));
    if (!sheet) throw new HttpError(404, "Stat sheet not found");
    return sheet;
  }

  app.get("/api/stat-sheets/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const sheet = await getSheet(id);
    const rows = await db
      .select({ row: s.statSheetRows, firstName: s.players.firstName, lastName: s.players.lastName })
      .from(s.statSheetRows)
      .leftJoin(s.players, eq(s.players.id, s.statSheetRows.playerId))
      .where(eq(s.statSheetRows.sheetId, id))
      .orderBy(asc(s.statSheetRows.position));
    return {
      sheet,
      rows: rows.map((r) => ({ ...r.row, playerName: r.firstName ? `${r.firstName} ${r.lastName}` : null })),
    };
  });

  app.patch("/api/stat-sheets/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    await getSheet(id);
    const body = z
      .object({
        title: z.string().trim().min(1).max(120).optional(),
        teamName: z.string().trim().min(1).max(60).optional(),
        seasonLabel: z.string().trim().min(1).max(40).optional(),
        kind: kind.optional(),
        notes: z.string().max(2000).nullish(),
      })
      .parse(req.body);
    const [sheet] = await db.update(s.statSheets).set(body).where(eq(s.statSheets.id, id)).returning();
    return { sheet };
  });

  app.delete("/api/stat-sheets/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    await getSheet(id);
    await db.delete(s.statSheets).where(eq(s.statSheets.id, id));
    return { ok: true };
  });

  app.patch("/api/stat-sheet-rows/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const { playerId } = z.object({ playerId: uuid.nullable() }).parse(req.body);
    const [row] = await db.select().from(s.statSheetRows).where(eq(s.statSheetRows.id, id));
    if (!row) throw new HttpError(404, "Row not found");
    if (row.total) throw new HttpError(400, "The totals line can't be linked to a player");
    if (playerId) {
      const [p] = await db.select({ id: s.players.id }).from(s.players).where(eq(s.players.id, playerId));
      if (!p) throw new HttpError(404, "Player not found");
    }
    const [updated] = await db.update(s.statSheetRows).set({ playerId }).where(eq(s.statSheetRows.id, id)).returning();
    return { row: updated };
  });

  app.get("/api/players/:id/stat-sheets", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const rows = await db
      .select({ row: s.statSheetRows, sheet: s.statSheets })
      .from(s.statSheetRows)
      .innerJoin(s.statSheets, eq(s.statSheets.id, s.statSheetRows.sheetId))
      .where(eq(s.statSheetRows.playerId, id))
      .orderBy(desc(s.statSheets.seasonLabel), asc(s.statSheets.kind));
    return {
      lines: rows.map((r) => ({
        sheet: { id: r.sheet.id, title: r.sheet.title, teamName: r.sheet.teamName, seasonLabel: r.sheet.seasonLabel, kind: r.sheet.kind, columns: r.sheet.columns },
        rowId: r.row.id,
        values: r.row.values,
      })),
    };
  });
}
