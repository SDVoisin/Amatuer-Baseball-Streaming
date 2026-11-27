/**
 * Player development (staff only): testing events, lift maxes, TrackMan sessions typed in from
 * reports, report attachments, development video and the organization overview.
 *
 *   GET    /api/dev/roster                      players on the current season's teams
 *   GET    /api/dev/overview                    counts, recent activity, leaders, most improved
 *   GET    /api/dev/discipline?role=&teamId=&type=&days=  plate discipline per player from charted pitches
 *   GET    /api/test-events                     list
 *   POST   /api/test-events                     create
 *   GET    /api/test-events/:id                 event, results, each player's previous result
 *   PATCH  /api/test-events/:id   DELETE …
 *   PUT    /api/test-events/:id/results         { cells: [{ playerId, metric, value | null }] }
 *   GET    /api/metrics/:metric/leaders         latest value per player, ranked
 *   POST   /api/players/:id/lifts               { date, lift, weight, reps }
 *   GET    /api/strength                        current maxes per player and lift
 *   DELETE /api/dev-metrics/:id
 *   GET    /api/players/:id/development         everything above for one player
 *   GET    /api/tm-sessions   POST …   GET/PATCH/DELETE /api/tm-sessions/:id
 *   POST   /api/tm-sessions/:id/files?filename= raw image/PDF body
 *   DELETE /api/dev-files/:id
 *   GET    /api/players/:id/uploads             uploaded videos (staff: all; player and family: shared ones)
 *   POST   /api/players/:id/dev-videos          then PUT …/upload?offset=, POST …/complete
 *   GET/PATCH/DELETE /api/dev-videos/:id
 */
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  DEV_VIDEO_KINDS,
  UPLOAD_CATEGORIES,
  LIFTS,
  METRIC_BY_KEY,
  TEST_METRICS,
  estimateOneRepMax,
  improvement,
  inRange,
  liftMetricKey,
  summarizeDiscipline,
  testEventSchema,
  tmSessionSchema,
} from "@diamond/shared";
import { HttpError, assertCanViewPlayer, isStaff, requireRole, requireUser, signMediaToken } from "../auth.js";
import { schema as s } from "../db/client.js";
import { enqueue } from "../jobs.js";
import { SPRITE, ensureDir, fileSize, paths } from "../video/storage.js";
import { config } from "../config.js";

const uuid = z.string().uuid();
/** `column in (…)` for a list of values (false for an empty list). */
const inList = (column: string, values: readonly string[]) =>
  values.length ? sql`${sql.raw(column)} in (${sql.join(values.map((v) => sql`${v}`), sql`, `)})` : sql`false`;
const idParam = z.object({ id: uuid });
/** The roster group for alumni, alongside the current season's teams. */
export const ALUMNI = "alumni";
const teamParam = z.union([uuid, z.literal(ALUMNI)]);
/** "All teams" means the current teams: alumni are counted only when asked for. */
const inPool = (teamId: string | undefined) => (p: { teamId: string | null }) => (teamId ? p.teamId === teamId : p.teamId !== ALUMNI);
const VIDEO_EXT = /\.(mp4|mov|m4v|mkv|ts|mts|m2ts|avi|webm|3gp)$/i;
const FILE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".heic": "image/heic",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};
const MAX_FILE = 20 * 1024 * 1024;

/** Development data is for staff: coaches, operators and admins. */
const staff = (req: Parameters<typeof requireRole>[0]) => requireRole(req, "coach", "operator");

export const devFilePath = (id: string, filename: string) =>
  path.join(config.storageDir, "files", id.replace(/[^0-9a-f-]/gi, "") + (path.extname(filename).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".bin"));

export function devVideoPlayback(v: { id: string; status: string; durationMs: number | null; spriteCount: number | null }) {
  if (v.status !== "ready") return null;
  const token = signMediaToken(v.id);
  return {
    url: `/media/${token}/${v.id}/hls/index.m3u8`,
    durationMs: v.durationMs,
    sprites: v.spriteCount ? { baseUrl: `/media/${token}/${v.id}/sprites/`, count: v.spriteCount, ...SPRITE } : null,
  };
}

export async function developmentRoutes(app: FastifyInstance) {
  const { db } = app.deps;

  /**
   * The season development work is entered against: the newest season that has players on its
   * rosters. A newer season that's been added but not filled in yet doesn't hide everyone.
   */
  async function currentRoster() {
    const seasons = await db.select().from(s.seasons).orderBy(desc(s.seasons.year), desc(s.seasons.createdAt));
    const filled = new Set(
      (
        await db
          .selectDistinct({ seasonId: s.teams.seasonId })
          .from(s.rosterEntries)
          .innerJoin(s.teams, eq(s.teams.id, s.rosterEntries.teamId))
      ).map((r) => r.seasonId),
    );
    const season = seasons.find((x) => filled.has(x.id)) ?? seasons[0];
    const teams = season ? await db.select().from(s.teams).where(eq(s.teams.seasonId, season.id)).orderBy(asc(s.teams.name)) : [];
    const rows = teams.length
      ? await db
          .select({ player: s.players, teamId: s.rosterEntries.teamId, jersey: s.rosterEntries.jerseyNumber })
          .from(s.rosterEntries)
          .innerJoin(s.players, eq(s.players.id, s.rosterEntries.playerId))
          .where(inArray(s.rosterEntries.teamId, teams.map((t) => t.id)))
      : [];
    const toPlayer = (r: { player: typeof s.players.$inferSelect; teamId: string; jersey: string | null }) => ({
        id: r.player.id,
        firstName: r.player.firstName,
        lastName: r.player.lastName,
        teamId: r.teamId,
        jersey: r.jersey,
        positions: r.player.positions,
        primaryPosition: r.player.primaryPosition,
        bats: r.player.bats,
        throws: r.player.throws,
        gradYear: r.player.gradYear,
        heightIn: r.player.heightIn,
        weightLb: r.player.weightLb,
        hometown: r.player.hometown,
        school: r.player.school,
        nowAt: r.player.nowAt,
        alumniYear: r.player.alumniYear,
      });
    const byName = (a: { lastName: string; firstName: string }, b: { lastName: string; firstName: string }) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName);
    // Alumni have moved on from GLC but keep training and testing with us: they're their own group.
    const alumniRows = await db.select().from(s.players).where(sql`${s.players.alumniYear} is not null`);
    const alumniIds = new Set(alumniRows.map((p) => p.id));
    const players = [
      ...rows.filter((r) => !alumniIds.has(r.player.id)).map(toPlayer).sort(byName),
      ...alumniRows.map((p) => toPlayer({ player: p, teamId: ALUMNI, jersey: null })).sort(byName),
    ];
    const withPlayers = new Set(players.map((p) => p.teamId));
    const groups = [...teams, ...(alumniRows.length ? [{ id: ALUMNI, name: "Alumni", shortName: "ALUM", color: null }] : [])];
    return {
      season: season ? { id: season.id, name: season.name, year: season.year } : null,
      teams: groups.map((t) => ({ id: t.id, name: t.name, shortName: t.shortName, color: t.color, players: players.filter((p) => p.teamId === t.id).length })).filter((t) => withPlayers.has(t.id)),
      players,
    };
  }

  app.get("/api/dev/roster", async (req) => {
    staff(req);
    return currentRoster();
  });

  /**
   * Plate discipline for each rostered player from every charted pitch they saw (role=batter) or
   * threw (role=pitcher). type: game (games only), practice (practices, bullpens, scrimmages) or all.
   */
  app.get("/api/dev/discipline", async (req) => {
    staff(req);
    const q = z
      .object({
        role: z.enum(["batter", "pitcher"]).default("batter"),
        teamId: teamParam.optional(),
        type: z.enum(["all", "game", "practice"]).default("all"),
        days: z.coerce.number().int().min(1).max(3650).optional(),
      })
      .parse(req.query);
    const roster = await currentRoster();
    const players = roster.players.filter(inPool(q.teamId));
    if (!players.length) return { teams: roster.teams, rows: [] };
    const col = q.role === "batter" ? "p.batter_id" : "p.pitcher_id";
    const type = q.type === "game" ? sql`and g.recording_type = 'game'` : q.type === "practice" ? sql`and g.recording_type <> 'game'` : sql``;
    const since = q.days ? sql`and g.scheduled_at >= now() - make_interval(days => ${q.days})` : sql``;
    const pitches = (
      await db.execute(sql`
        select ${sql.raw(col)} as "playerId", p.zone_x as x, p.zone_y as y, p.result, p.velocity_mph as velo,
          p.pitch_type as "pitchType", p.game_id as "gameId"
        from pitches p join games g on g.id = p.game_id
        where ${inList(col, players.map((p) => p.id))} ${type} ${since}`)
    ).rows as { playerId: string; x: number | null; y: number | null; result: string; velo: number | null; pitchType: string | null; gameId: string }[];
    const byPlayer = new Map<string, typeof pitches>();
    for (const p of pitches) {
      const list = byPlayer.get(p.playerId);
      if (list) list.push(p);
      else byPlayer.set(p.playerId, [p]);
    }
    const rows = players
      .filter((p) => byPlayer.has(p.id))
      .map((p) => {
        const mine = byPlayer.get(p.id)!;
        const fb = mine.filter((x) => x.pitchType === "fastball" && x.velo != null).map((x) => x.velo!);
        return {
          player: p,
          games: new Set(mine.map((x) => x.gameId)).size,
          ...summarizeDiscipline(mine),
          fbVeloAvg: fb.length ? Math.round((fb.reduce((a, b) => a + b, 0) / fb.length) * 10) / 10 : null,
          fbVeloMax: fb.length ? Math.max(...fb) : null,
        };
      });
    return { teams: roster.teams, rows };
  });

  // ─── Test events ────────────────────────────────────────────────────────

  app.get("/api/test-events", async (req) => {
    staff(req);
    const rows = (
      await db.execute(sql`
        select e.id, e.name, e.date, e.kind, e.metrics, e.notes,
          count(m.id)::int as results, count(distinct m.player_id)::int as players
        from test_events e left join dev_metrics m on m.event_id = e.id
        group by e.id order by e.date desc, e.created_at desc`)
    ).rows;
    return { events: rows };
  });

  app.post("/api/test-events", async (req) => {
    const user = staff(req);
    const body = testEventSchema.parse(req.body);
    const metrics = body.metrics.filter((k) => METRIC_BY_KEY[k]);
    const [event] = await db
      .insert(s.testEvents)
      .values({ ...body, metrics: metrics.length ? metrics : defaultMetrics(body.kind), createdBy: user.id })
      .returning();
    return { event };
  });

  app.patch("/api/test-events/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const body = testEventSchema.partial().parse(req.body);
    if (body.metrics) body.metrics = body.metrics.filter((k) => METRIC_BY_KEY[k]);
    const [event] = await db.update(s.testEvents).set(body).where(eq(s.testEvents.id, id)).returning();
    if (!event) throw new HttpError(404, "Event not found");
    if (body.date) await db.update(s.devMetrics).set({ measuredOn: body.date }).where(eq(s.devMetrics.eventId, id));
    return { event };
  });

  app.delete("/api/test-events/:id", async (req) => {
    requireRole(req, "admin");
    const { id } = idParam.parse(req.params);
    await db.delete(s.testEvents).where(eq(s.testEvents.id, id));
    return { ok: true };
  });

  app.get("/api/test-events/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const [event] = await db.select().from(s.testEvents).where(eq(s.testEvents.id, id));
    if (!event) throw new HttpError(404, "Event not found");
    const results = await db
      .select({ id: s.devMetrics.id, playerId: s.devMetrics.playerId, metric: s.devMetrics.metric, value: s.devMetrics.value })
      .from(s.devMetrics)
      .where(eq(s.devMetrics.eventId, id));
    // Each player's most recent earlier result for each metric, to show the change.
    const previous = (
      await db.execute(sql`
        select distinct on (m.player_id, m.metric) m.player_id as "playerId", m.metric, m.value, m.measured_on as "date"
        from dev_metrics m
        where m.measured_on < ${event.date} and ${inList("m.metric", event.metrics)}
        order by m.player_id, m.metric, m.measured_on desc, m.created_at desc`)
    ).rows;
    const roster = await currentRoster();
    // Players with results here who are no longer on a current team still show.
    const missing = [...new Set(results.map((r) => r.playerId))].filter((pid) => !roster.players.some((p) => p.id === pid));
    const extra = missing.length ? await db.select().from(s.players).where(inArray(s.players.id, missing)) : [];
    return {
      event,
      results,
      previous,
      roster: {
        ...roster,
        players: [
          ...roster.players,
          ...extra.map((p) => ({ id: p.id, firstName: p.firstName, lastName: p.lastName, teamId: null, jersey: null, positions: p.positions })),
        ],
      },
    };
  });

  app.put("/api/test-events/:id/results", async (req) => {
    const user = staff(req);
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        cells: z
          .array(z.object({ playerId: uuid, metric: z.string(), value: z.number().finite().nullable() }))
          .max(5000),
      })
      .parse(req.body);
    const [event] = await db.select().from(s.testEvents).where(eq(s.testEvents.id, id));
    if (!event) throw new HttpError(404, "Event not found");
    const problems: string[] = [];
    for (const c of body.cells) {
      const def = METRIC_BY_KEY[c.metric];
      if (!def) problems.push(`Unknown measurement "${c.metric}"`);
      else if (c.value !== null && !inRange(c.metric, c.value)) problems.push(`${def.label} ${c.value} ${def.unit} is outside the usual ${def.min}–${def.max} ${def.unit}`);
    }
    if (problems.length) throw new HttpError(400, [...new Set(problems)].slice(0, 5).join("; "));
    const playerIds = [...new Set(body.cells.map((c) => c.playerId))];
    const known = playerIds.length ? await db.select({ id: s.players.id }).from(s.players).where(inArray(s.players.id, playerIds)) : [];
    if (known.length !== playerIds.length) throw new HttpError(400, "One of those players doesn't exist");
    let saved = 0;
    let removed = 0;
    await db.transaction(async (tx) => {
      for (const c of body.cells) {
        if (c.value === null) {
          const r = await tx
            .delete(s.devMetrics)
            .where(and(eq(s.devMetrics.eventId, id), eq(s.devMetrics.playerId, c.playerId), eq(s.devMetrics.metric, c.metric)))
            .returning({ id: s.devMetrics.id });
          removed += r.length;
          continue;
        }
        await tx
          .insert(s.devMetrics)
          .values({ playerId: c.playerId, eventId: id, metric: c.metric, value: c.value, unit: METRIC_BY_KEY[c.metric]!.unit, measuredOn: event.date, source: event.name, enteredBy: user.id })
          .onConflictDoUpdate({
            target: [s.devMetrics.eventId, s.devMetrics.playerId, s.devMetrics.metric],
            set: { value: c.value, enteredBy: user.id },
          });
        saved++;
      }
      // An event's columns grow to include anything entered for it.
      const used = [...new Set(body.cells.filter((c) => c.value !== null).map((c) => c.metric))].filter((k) => !event.metrics.includes(k));
      if (used.length) await tx.update(s.testEvents).set({ metrics: [...event.metrics, ...used] }).where(eq(s.testEvents.id, id));
    });
    return { saved, removed };
  });

  // ─── Leaders and the overview ───────────────────────────────────────────

  /** Latest value per player for each metric (optionally only players on one team). */
  async function latestValues(metricKeys: string[], playerIds?: string[]) {
    if (!metricKeys.length) return [];
    const cond = playerIds ? sql`and ${inList("m.player_id", playerIds)}` : sql``;
    return (
      await db.execute(sql`
        select distinct on (m.player_id, m.metric) m.player_id as "playerId", m.metric, m.value, m.measured_on as "date", m.detail
        from dev_metrics m where ${inList("m.metric", metricKeys)} ${cond}
        order by m.player_id, m.metric, m.measured_on desc, m.created_at desc`)
    ).rows as { playerId: string; metric: string; value: number; date: string; detail: { weight?: number; reps?: number } | null }[];
  }

  app.get("/api/metrics/:metric/leaders", async (req) => {
    staff(req);
    const { metric } = z.object({ metric: z.string() }).parse(req.params);
    const q = z.object({ teamId: teamParam.optional(), limit: z.coerce.number().int().min(1).max(500).default(25) }).parse(req.query);
    const def = METRIC_BY_KEY[metric];
    if (!def) throw new HttpError(404, "Unknown measurement");
    const roster = await currentRoster();
    const pool = roster.players.filter(inPool(q.teamId));
    const rows = await latestValues([metric], pool.map((p) => p.id));
    const byId = new Map(pool.map((p) => [p.id, p]));
    const leaders = rows
      .filter((r) => byId.has(r.playerId))
      .sort((a, b) => (def.lowerIsBetter ? a.value - b.value : b.value - a.value))
      .slice(0, q.limit)
      .map((r) => ({ ...r, player: byId.get(r.playerId)! }));
    return { metric: def, leaders };
  });

  app.get("/api/dev/overview", async (req) => {
    staff(req);
    const roster = await currentRoster();
    const ids = roster.players.filter(inPool(undefined)).map((p) => p.id);
    const [events] = (await db.execute(sql`select count(*)::int as n from test_events`)).rows as { n: number }[];
    const [sessions30] = (await db.execute(sql`select count(*)::int as n from tm_sessions where date >= current_date - 30`)).rows as { n: number }[];
    const [videos] = (await db.execute(sql`select count(*)::int as n from dev_videos where status = 'ready'`)).rows as { n: number }[];
    const recentEvents = (
      await db.execute(sql`
        select e.id, e.name, e.date, e.kind, count(distinct m.player_id)::int as players
        from test_events e left join dev_metrics m on m.event_id = e.id group by e.id order by e.date desc limit 5`)
    ).rows;
    const recentSessions = await db
      .select({ id: s.tmSessions.id, kind: s.tmSessions.kind, date: s.tmSessions.date, title: s.tmSessions.title, playerId: s.tmSessions.playerId, firstName: s.players.firstName, lastName: s.players.lastName })
      .from(s.tmSessions)
      .innerJoin(s.players, eq(s.players.id, s.tmSessions.playerId))
      .orderBy(desc(s.tmSessions.date), desc(s.tmSessions.createdAt))
      .limit(8);

    // Leaders on the headline numbers, and the biggest improvement between each player's last two results.
    const headline = ["exit_velo_mph", "sprint_60_s", "throw_velo_mph", "pitch_velo_mph", "vertical_in", "pro_agility_s"];
    const latest = ids.length ? await latestValues(headline, ids) : [];
    const name = new Map(roster.players.map((p) => [p.id, p]));
    const leaders = headline
      .map((k) => {
        const def = METRIC_BY_KEY[k]!;
        const top = latest
          .filter((r) => r.metric === k)
          .sort((a, b) => (def.lowerIsBetter ? a.value - b.value : b.value - a.value))
          .slice(0, 5)
          .map((r) => ({ playerId: r.playerId, value: r.value, date: r.date, player: name.get(r.playerId) }));
        return { metric: k, top };
      })
      .filter((l) => l.top.length);

    const pairs = ids.length
      ? ((
          await db.execute(sql`
            select player_id as "playerId", metric, value, measured_on as "date",
              row_number() over (partition by player_id, metric order by measured_on desc, created_at desc) as rn
            from dev_metrics where ${inList("player_id", ids)} and ${inList("metric", TEST_METRICS.map((d) => d.key))}`)
        ).rows as { playerId: string; metric: string; value: number; date: string; rn: string | number }[])
      : [];
    const improvers: { playerId: string; metric: string; from: number; to: number; gainPct: number; player: unknown }[] = [];
    const grouped = new Map<string, { [rn: number]: { value: number; date: string } }>();
    for (const r of pairs) {
      const rn = Number(r.rn);
      if (rn > 2) continue;
      const key = `${r.playerId}|${r.metric}`;
      grouped.set(key, { ...(grouped.get(key) ?? {}), [rn]: { value: r.value, date: r.date } });
    }
    for (const [key, g] of grouped) {
      if (!g[1] || !g[2]) continue;
      const [playerId, metric] = key.split("|") as [string, string];
      const def = METRIC_BY_KEY[metric]!;
      if (def.category === "body") continue;
      const gain = improvement(def, g[2].value, g[1].value);
      if (gain <= 0 || !g[2].value) continue;
      improvers.push({ playerId, metric, from: g[2].value, to: g[1].value, gainPct: (100 * gain) / Math.abs(g[2].value), player: name.get(playerId) });
    }
    // The biggest gain in each measurement, so one noisy test (grip) can't fill the list.
    const bestPerMetric = new Map<string, (typeof improvers)[number]>();
    for (const r of improvers) if (!bestPerMetric.has(r.metric) || bestPerMetric.get(r.metric)!.gainPct < r.gainPct) bestPerMetric.set(r.metric, r);
    improvers.length = 0;
    improvers.push(...[...bestPerMetric.values()].sort((a, b) => b.gainPct - a.gainPct));

    return {
      season: roster.season,
      counts: { players: ids.length, teams: roster.teams.length, testEvents: events?.n ?? 0, tmSessions30: sessions30?.n ?? 0, videos: videos?.n ?? 0 },
      teams: roster.teams,
      recentEvents,
      recentSessions,
      leaders,
      improvers: improvers.slice(0, 8),
    };
  });

  // ─── Strength ───────────────────────────────────────────────────────────

  app.post("/api/players/:id/lifts", async (req) => {
    const user = staff(req);
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        date: z.string().date(),
        lift: z.enum(LIFTS.map((l) => l.key) as [string, ...string[]]),
        weight: z.number().positive().max(1000),
        reps: z.number().int().min(1).max(20).default(1),
        note: z.string().max(300).nullish(),
      })
      .parse(req.body);
    const [p] = await db.select({ id: s.players.id }).from(s.players).where(eq(s.players.id, id));
    if (!p) throw new HttpError(404, "Player not found");
    const [entry] = await db
      .insert(s.devMetrics)
      .values({
        playerId: id,
        measuredOn: body.date,
        metric: liftMetricKey(body.lift),
        value: estimateOneRepMax(body.weight, body.reps),
        unit: "lb",
        source: "Strength",
        detail: { weight: body.weight, reps: body.reps, ...(body.note ? { note: body.note } : {}) },
        enteredBy: user.id,
      })
      .returning();
    return { entry };
  });

  /** Current maxes: each player's most recent entry per lift, their best ever, and bodyweight. */
  app.get("/api/strength", async (req) => {
    staff(req);
    const q = z.object({ teamId: teamParam.optional() }).parse(req.query);
    const roster = await currentRoster();
    const pool = roster.players.filter(inPool(q.teamId));
    const ids = pool.map((p) => p.id);
    const liftKeys = LIFTS.map((l) => liftMetricKey(l.key));
    const latest = ids.length ? await latestValues([...liftKeys, "weight_lb"], ids) : [];
    const best = ids.length
      ? ((
          await db.execute(sql`
            select player_id as "playerId", metric, max(value) as value from dev_metrics
            where ${inList("player_id", ids)} and ${inList("metric", liftKeys)} group by player_id, metric`)
        ).rows as { playerId: string; metric: string; value: number }[])
      : [];
    const recent = await db
      .select({ id: s.devMetrics.id, playerId: s.devMetrics.playerId, metric: s.devMetrics.metric, value: s.devMetrics.value, date: s.devMetrics.measuredOn, detail: s.devMetrics.detail })
      .from(s.devMetrics)
      .where(and(inArray(s.devMetrics.metric, liftKeys), isNull(s.devMetrics.eventId)))
      .orderBy(desc(s.devMetrics.measuredOn), desc(s.devMetrics.createdAt))
      .limit(30);
    return {
      teams: roster.teams,
      players: pool,
      latest,
      best,
      recent: recent.filter((r) => !q.teamId || ids.includes(r.playerId)),
    };
  });

  app.delete("/api/dev-metrics/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    await db.delete(s.devMetrics).where(eq(s.devMetrics.id, id));
    return { ok: true };
  });

  // ─── One player's development ───────────────────────────────────────────

  app.get("/api/players/:id/development", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const metrics = await db
      .select({
        id: s.devMetrics.id,
        metric: s.devMetrics.metric,
        value: s.devMetrics.value,
        unit: s.devMetrics.unit,
        date: s.devMetrics.measuredOn,
        detail: s.devMetrics.detail,
        eventId: s.devMetrics.eventId,
        eventName: s.testEvents.name,
        source: s.devMetrics.source,
      })
      .from(s.devMetrics)
      .leftJoin(s.testEvents, eq(s.testEvents.id, s.devMetrics.eventId))
      .where(eq(s.devMetrics.playerId, id))
      .orderBy(asc(s.devMetrics.measuredOn), asc(s.devMetrics.createdAt));
    const sessions = await db.select().from(s.tmSessions).where(eq(s.tmSessions.playerId, id)).orderBy(desc(s.tmSessions.date), desc(s.tmSessions.createdAt));
    const files = sessions.length
      ? await db.select().from(s.devFiles).where(and(eq(s.devFiles.ownerType, "tm_session"), inArray(s.devFiles.ownerId, sessions.map((x) => x.id))))
      : [];
    const videos = await db.select().from(s.devVideos).where(eq(s.devVideos.playerId, id)).orderBy(desc(s.devVideos.recordedOn), desc(s.devVideos.createdAt));
    return {
      metrics,
      sessions: sessions.map((x) => ({ ...x, files: files.filter((f) => f.ownerId === x.id).map(fileView) })),
      videos: videos.map(videoView),
    };
  });

  // ─── TrackMan sessions ──────────────────────────────────────────────────

  app.get("/api/tm-sessions", async (req) => {
    staff(req);
    const q = z
      .object({ playerId: uuid.optional(), kind: z.enum(["bullpen", "hitting"]).optional(), teamId: teamParam.optional(), limit: z.coerce.number().int().min(1).max(500).default(100) })
      .parse(req.query);
    let playerIds: string[] | undefined;
    if (q.teamId) playerIds = (await currentRoster()).players.filter((p) => p.teamId === q.teamId).map((p) => p.id);
    const conds = [
      q.playerId ? eq(s.tmSessions.playerId, q.playerId) : undefined,
      q.kind ? eq(s.tmSessions.kind, q.kind) : undefined,
      playerIds ? (playerIds.length ? inArray(s.tmSessions.playerId, playerIds) : sql`false`) : undefined,
    ].filter(Boolean);
    const rows = await db
      .select({ session: s.tmSessions, firstName: s.players.firstName, lastName: s.players.lastName })
      .from(s.tmSessions)
      .innerJoin(s.players, eq(s.players.id, s.tmSessions.playerId))
      .where(conds.length ? and(...(conds as ReturnType<typeof eq>[])) : undefined)
      .orderBy(desc(s.tmSessions.date), desc(s.tmSessions.createdAt))
      .limit(q.limit);
    const counts = rows.length
      ? ((await db.execute(sql`select owner_id as id, count(*)::int as n from dev_files where owner_type = 'tm_session' and ${inList("owner_id", rows.map((r) => r.session.id))} group by owner_id`)).rows as { id: string; n: number }[])
      : [];
    const fileCount = new Map(counts.map((c) => [c.id, c.n]));
    return { sessions: rows.map((r) => ({ ...r.session, playerName: `${r.firstName} ${r.lastName}`, files: fileCount.get(r.session.id) ?? 0 })) };
  });

  app.post("/api/tm-sessions", async (req) => {
    const user = staff(req);
    const body = tmSessionSchema.parse(req.body);
    const [p] = await db.select({ id: s.players.id }).from(s.players).where(eq(s.players.id, body.playerId));
    if (!p) throw new HttpError(404, "Player not found");
    const [session] = await db
      .insert(s.tmSessions)
      .values({ ...cleanSession(body), createdBy: user.id })
      .returning();
    return { session };
  });

  app.get("/api/tm-sessions/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const [row] = await db
      .select({ session: s.tmSessions, firstName: s.players.firstName, lastName: s.players.lastName })
      .from(s.tmSessions)
      .innerJoin(s.players, eq(s.players.id, s.tmSessions.playerId))
      .where(eq(s.tmSessions.id, id));
    if (!row) throw new HttpError(404, "Session not found");
    const files = await db.select().from(s.devFiles).where(and(eq(s.devFiles.ownerType, "tm_session"), eq(s.devFiles.ownerId, id)));
    const videos = await db.select().from(s.devVideos).where(eq(s.devVideos.tmSessionId, id));
    return { session: { ...row.session, playerName: `${row.firstName} ${row.lastName}` }, files: files.map(fileView), videos: videos.map(videoView) };
  });

  app.patch("/api/tm-sessions/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const body = tmSessionSchema.partial().parse(req.body);
    const [session] = await db.update(s.tmSessions).set(cleanSession(body)).where(eq(s.tmSessions.id, id)).returning();
    if (!session) throw new HttpError(404, "Session not found");
    return { session };
  });

  app.delete("/api/tm-sessions/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const files = await db.select().from(s.devFiles).where(and(eq(s.devFiles.ownerType, "tm_session"), eq(s.devFiles.ownerId, id)));
    for (const f of files) await fs.rm(devFilePath(f.id, f.filename), { force: true });
    await db.delete(s.devFiles).where(and(eq(s.devFiles.ownerType, "tm_session"), eq(s.devFiles.ownerId, id)));
    await db.delete(s.tmSessions).where(eq(s.tmSessions.id, id));
    return { ok: true };
  });

  /** Attach the TrackMan report (a screenshot or PDF) to a session. */
  app.post("/api/tm-sessions/:id/files", async (req) => {
    const user = staff(req);
    const { id } = idParam.parse(req.params);
    const { filename } = z.object({ filename: z.string().min(1).max(200) }).parse(req.query);
    const ext = path.extname(filename).toLowerCase();
    const contentType = FILE_TYPES[ext];
    if (!contentType) throw new HttpError(400, "Attach a screenshot (PNG, JPG, HEIC) or a PDF");
    const [session] = await db.select({ id: s.tmSessions.id }).from(s.tmSessions).where(eq(s.tmSessions.id, id));
    if (!session) throw new HttpError(404, "Session not found");
    if (!req.body || typeof (req.body as Readable).pipe !== "function") throw new HttpError(400, "Send the file as application/octet-stream");
    const [file] = await db.insert(s.devFiles).values({ ownerType: "tm_session", ownerId: id, filename, contentType, sizeBytes: 0, createdBy: user.id }).returning();
    const dest = devFilePath(file!.id, filename);
    await ensureDir(path.dirname(dest));
    let bytes = 0;
    const counter = async function* (src: AsyncIterable<Buffer>) {
      for await (const chunk of src) {
        bytes += chunk.length;
        if (bytes > MAX_FILE) throw new HttpError(413, "Files up to 20 MB, please");
        yield chunk;
      }
    };
    try {
      await pipeline(req.body as Readable, counter, createWriteStream(dest));
    } catch (err) {
      await fs.rm(dest, { force: true });
      await db.delete(s.devFiles).where(eq(s.devFiles.id, file!.id));
      throw err;
    }
    const [saved] = await db.update(s.devFiles).set({ sizeBytes: bytes }).where(eq(s.devFiles.id, file!.id)).returning();
    return { file: fileView(saved!) };
  });

  app.delete("/api/dev-files/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const [f] = await db.delete(s.devFiles).where(eq(s.devFiles.id, id)).returning();
    if (f) await fs.rm(devFilePath(f.id, f.filename), { force: true });
    return { ok: true };
  });

  // ─── Development video ──────────────────────────────────────────────────

  const getVideo = async (id: string) => {
    const [v] = await db.select().from(s.devVideos).where(eq(s.devVideos.id, id));
    if (!v) throw new HttpError(404, "Video not found");
    return v;
  };

  /**
   * A player's uploaded videos: development video and clipped highlights. Staff see everything;
   * the player and their parents see the ones marked as shared once they're ready.
   */
  app.get("/api/players/:id/uploads", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    const staffer = isStaff(user);
    if (!staffer) await assertCanViewPlayer(db, user, id);
    const where = staffer ? eq(s.devVideos.playerId, id) : and(eq(s.devVideos.playerId, id), eq(s.devVideos.shared, true), eq(s.devVideos.status, "ready"));
    const videos = await db.select().from(s.devVideos).where(where).orderBy(desc(s.devVideos.recordedOn), desc(s.devVideos.createdAt));
    return { videos: videos.map(videoView) };
  });

  app.post("/api/players/:id/dev-videos", async (req) => {
    const user = staff(req);
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        filename: z.string().min(1).max(255).regex(VIDEO_EXT, "Upload a video file (mp4, mov…)"),
        sizeBytes: z.number().int().positive().max(20 * 1024 ** 3),
        kind: z.enum(DEV_VIDEO_KINDS.map((k) => k.key) as [string, ...string[]]),
        category: z.enum(UPLOAD_CATEGORIES.map((k) => k.key) as [string, ...string[]]).default("development"),
        shared: z.boolean().default(false),
        title: z.string().trim().min(1).max(120),
        recordedOn: z.string().date(),
        notes: z.string().max(2000).nullish(),
        tmSessionId: uuid.nullish(),
      })
      .parse(req.body);
    const [p] = await db.select({ id: s.players.id }).from(s.players).where(eq(s.players.id, id));
    if (!p) throw new HttpError(404, "Player not found");
    const [video] = await db
      .insert(s.devVideos)
      .values({ playerId: id, kind: body.kind, category: body.category, shared: body.shared, title: body.title, recordedOn: body.recordedOn, notes: body.notes, tmSessionId: body.tmSessionId, originalFilename: body.filename, sizeBytes: body.sizeBytes, createdBy: user.id })
      .returning();
    await ensureDir(paths.assetDir(video!.id));
    await fs.writeFile(paths.master(video!.id, video!.originalFilename), "");
    return { video: videoView(video!) };
  });

  app.get("/api/dev-videos/:id", async (req) => {
    const user = requireUser(req);
    const { id } = idParam.parse(req.params);
    const v = await getVideo(id);
    if (!isStaff(user)) {
      if (!v.shared) throw new HttpError(404, "Video not found");
      await assertCanViewPlayer(db, user, v.playerId);
    }
    return { video: videoView(v) };
  });

  app.put("/api/dev-videos/:id/upload", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(req.query);
    const v = await getVideo(id);
    if (v.status !== "uploading") throw new HttpError(409, "This upload is already complete");
    const master = paths.master(v.id, v.originalFilename);
    const onDisk = await fileSize(master);
    if (offset !== onDisk) throw new HttpError(409, `Resume from byte ${onDisk}`);
    if (!req.body || typeof (req.body as Readable).pipe !== "function") throw new HttpError(400, "Send the chunk as application/octet-stream");
    await pipeline(req.body as Readable, createWriteStream(master, { flags: "a" }));
    const received = await fileSize(master);
    if (received > v.sizeBytes) {
      await fs.truncate(master, v.sizeBytes);
      throw new HttpError(400, "Received more bytes than the declared file size");
    }
    await db.update(s.devVideos).set({ receivedBytes: received }).where(eq(s.devVideos.id, id));
    return { receivedBytes: received };
  });

  app.post("/api/dev-videos/:id/complete", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const v = await getVideo(id);
    const received = await fileSize(paths.master(v.id, v.originalFilename));
    if (received !== v.sizeBytes) throw new HttpError(409, `Upload incomplete: ${received} of ${v.sizeBytes} bytes`);
    await db.update(s.devVideos).set({ status: "uploaded", receivedBytes: received }).where(eq(s.devVideos.id, id));
    await enqueue(db, "transcode_dev_video", { videoId: id });
    app.deps.pokeWorker?.();
    return { ok: true };
  });

  app.patch("/api/dev-videos/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        kind: z.enum(DEV_VIDEO_KINDS.map((k) => k.key) as [string, ...string[]]).optional(),
        category: z.enum(UPLOAD_CATEGORIES.map((k) => k.key) as [string, ...string[]]).optional(),
        shared: z.boolean().optional(),
        markMs: z.number().int().min(0).max(24 * 3600_000).nullish(),
        title: z.string().trim().min(1).max(120).optional(),
        recordedOn: z.string().date().optional(),
        notes: z.string().max(2000).nullish(),
        tmSessionId: uuid.nullish(),
      })
      .parse(req.body);
    const [video] = await db.update(s.devVideos).set(body).where(eq(s.devVideos.id, id)).returning();
    if (!video) throw new HttpError(404, "Video not found");
    return { video: videoView(video) };
  });

  app.post("/api/dev-videos/:id/retry", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    const v = await getVideo(id);
    if (v.status !== "failed") throw new HttpError(409, "Only a failed video can be retried");
    await db.update(s.devVideos).set({ status: "uploaded", error: null }).where(eq(s.devVideos.id, id));
    await enqueue(db, "transcode_dev_video", { videoId: id });
    app.deps.pokeWorker?.();
    return { ok: true };
  });

  app.delete("/api/dev-videos/:id", async (req) => {
    staff(req);
    const { id } = idParam.parse(req.params);
    await db.delete(s.devVideos).where(eq(s.devVideos.id, id));
    await fs.rm(paths.assetDir(id), { recursive: true, force: true });
    return { ok: true };
  });
}

function defaultMetrics(kind: string): string[] {
  if (kind === "combine") return ["sprint_10_s", "sprint_30_s", "sprint_60_s", "throw_velo_mph", "pop_time_s", "tee_velo_mph", "exit_velo_mph", "batted_distance_ft", "pitch_velo_mph"];
  if (kind === "bolt") return ["bolt_20_30_s"];
  if (kind === "testing")
    return ["height_in", "weight_lb", "grip_lb", "wingspan_in", "standing_reach_in", "vertical_in", "broad_jump_in", "mb_toss_ft", "pro_agility_s", "sprint_10_s", "sprint_30_s"];
  return [];
}

/** Drop empty pitch-type rows and blank fields so stored sessions stay tidy. */
function cleanSession<T extends { pitchTypes?: Record<string, unknown>[]; hitting?: Record<string, unknown> | null; title?: string | null }>(b: T): T {
  const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ""));
  const out = { ...b };
  if (b.pitchTypes) out.pitchTypes = b.pitchTypes.map(strip).filter((r) => Object.keys(r).length > 1);
  if (b.hitting) out.hitting = strip(b.hitting);
  if (b.title !== undefined) out.title = b.title?.trim() || null;
  return out;
}

function fileView(f: typeof s.devFiles.$inferSelect) {
  const token = signMediaToken(`file:${f.id}`);
  return { id: f.id, filename: f.filename, contentType: f.contentType, sizeBytes: f.sizeBytes, url: `/media/${token}/file/${f.id}`, createdAt: f.createdAt };
}

function videoView(v: typeof s.devVideos.$inferSelect) {
  return { ...v, playback: devVideoPlayback(v) };
}
