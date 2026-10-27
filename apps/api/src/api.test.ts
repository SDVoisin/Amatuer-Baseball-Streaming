/**
 * API integration tests against a real Postgres database (TEST_DATABASE_URL).
 * Runs migrations and the seed (without video), then exercises the main flows.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createDb } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { seed } from "./db/seed.js";

const url = process.env.TEST_DATABASE_URL ?? "postgres://diamond:diamond@localhost:5432/diamond_test";
const { db, pool } = createDb(url);
let app: FastifyInstance;
let seeded: Awaited<ReturnType<typeof seed>>;

async function login(email: string) {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: "diamond123" } });
  expect(res.statusCode).toBe(200);
  const cookie = res.cookies.find((c) => c.name === "sid")!;
  return { cookie: `sid=${cookie.value}` };
}

beforeAll(async () => {
  await runMigrations(url);
  seeded = await seed(db, { innings: 3 });
  app = await buildApp({ db });
}, 60_000);

afterAll(async () => {
  await app?.close();
  await pool.end();
});

describe("auth", () => {
  it("rejects a wrong password and requires sign-in", async () => {
    const bad = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "coach@example.com", password: "nope" } });
    expect(bad.statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/games" })).statusCode).toBe(401);
  });
});

describe("game log", () => {
  it("appends a pitch, rejects impossible entries, and undoes", async () => {
    const op = await login("operator@example.com");
    const gameUrl = `/api/games/${seeded.demoGameId}/log`;
    const before = (await app.inject({ method: "GET", url: gameUrl, headers: op })).json();
    expect(before.error).toBeNull();

    const add = await app.inject({
      method: "POST",
      url: gameUrl,
      headers: op,
      payload: { entry: { kind: "pitch", result: "called_strike", pitchType: "slider", videoTimeMs: 999_000 } },
    });
    expect(add.statusCode).toBe(200);
    expect(add.json().view.state.strikes).toBe(before.state.strikes + 1);

    const bad = await app.inject({ method: "POST", url: gameUrl, headers: op, payload: { entry: { kind: "pitch", result: "in_play" } } });
    expect(bad.statusCode).toBe(422);

    const undo = await app.inject({ method: "POST", url: `${gameUrl}/undo`, headers: op });
    expect(undo.json().view.state.strikes).toBe(before.state.strikes);
  });

  it("keeps clip ids stable when the log is rebuilt", async () => {
    const op = await login("operator@example.com");
    const ids = async () =>
      (await db.execute(sql`select id from clips where game_id = ${seeded.demoGameId} and auto order by id`)).rows.map((r) => r.id);
    const first = await ids();
    await app.inject({ method: "POST", url: `/api/games/${seeded.demoGameId}/log`, headers: op, payload: { entry: { kind: "pitch", result: "ball", videoTimeMs: 998_000 } } });
    await app.inject({ method: "POST", url: `/api/games/${seeded.demoGameId}/log/undo`, headers: op });
    expect(await ids()).toEqual(first);
  });

  it("only lets operators write the log", async () => {
    const coach = await login("coach@example.com");
    const res = await app.inject({ method: "POST", url: `/api/games/${seeded.demoGameId}/log`, headers: coach, payload: { entry: { kind: "pitch", result: "ball" } } });
    expect(res.statusCode).toBe(403);
  });
});

describe("stats and clips agree", () => {
  it("has one plate-appearance clip per completed plate appearance", async () => {
    const pa = await db.execute(sql`select count(*)::int n from plate_appearances where game_id = ${seeded.demoGameId}`);
    const clips = await db.execute(sql`select count(*)::int n from clips where game_id = ${seeded.demoGameId} and kind = 'plate_appearance'`);
    expect(clips.rows[0]).toEqual(pa.rows[0]);
  });

  it("totals batting PA to the number of completed plate appearances", async () => {
    const pa = await db.execute(sql`select count(*)::int n from plate_appearances where game_id = ${seeded.demoGameId} and outcome is not null`);
    const lines = await db.execute(sql`select coalesce(sum((line->>'PA')::int), 0)::int n from player_game_batting where game_id = ${seeded.demoGameId}`);
    expect(lines.rows[0]).toEqual(pa.rows[0]);
  });

  it("searches clips by situation", async () => {
    const coach = await login("coach@example.com");
    const res = await app.inject({ method: "GET", url: `/api/clips?gameId=${seeded.demoGameId}&strikes=2&kind=pitch&limit=500`, headers: coach });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBeGreaterThan(0);
    for (const c of body.clips) expect(c.pitch.strikes).toBe(2);
  });
});

describe("privacy", () => {
  it("hides a teammate's private details from a player", async () => {
    const player = await login("player@example.com");
    const coach = await login("coach@example.com");
    const teammate = (
      await db.execute(sql`
        select r2.player_id as id from roster_entries r1 join roster_entries r2 on r2.team_id = r1.team_id
        where r1.player_id = ${seeded.featuredPlayerId} and r2.player_id <> ${seeded.featuredPlayerId} limit 1`)
    ).rows[0]!.id as string;
    const asPlayer = (await app.inject({ method: "GET", url: `/api/players/${teammate}/profile`, headers: player })).json();
    expect(asPlayer.player.birthDate).toBeUndefined();
    const asCoach = (await app.inject({ method: "GET", url: `/api/players/${teammate}/profile`, headers: coach })).json();
    expect(asCoach.player.birthDate).toBeTruthy();
  });

  it("requires guardian approval before sharing a reel outside the league", async () => {
    const coach = await login("coach@example.com");
    const unapproved = (await db.execute(sql`select id from players where external_share_approved = false limit 1`)).rows[0]!.id;
    const pl = (await app.inject({ method: "POST", url: "/api/playlists", headers: coach, payload: { title: "Reel", kind: "reel", playerId: unapproved } })).json();
    const res = await app.inject({ method: "POST", url: `/api/playlists/${pl.playlist.id}/share`, headers: coach, payload: {} });
    expect(res.statusCode).toBe(409);
  });

  it("lets only a guardian or admin change consent", async () => {
    const player = await login("player@example.com");
    const parent = await login("parent@example.com");
    const url = `/api/players/${seeded.featuredPlayerId}`;
    expect((await app.inject({ method: "PATCH", url, headers: player, payload: { externalShareApproved: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PATCH", url, headers: parent, payload: { externalShareApproved: true } })).statusCode).toBe(200);
  });
});
