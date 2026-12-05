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

describe("live production (Phase 2)", () => {
  let token = "";
  let fieldId = "";
  const device = () => ({ authorization: `Bearer ${token}` });

  it("registers a field server whose token only opens field-server routes", async () => {
    const admin = await login("admin@example.com");
    const g = (await db.execute(sql`select field_id from games where id = ${seeded.demoGameId}`)).rows[0] as { field_id: string };
    fieldId = g.field_id;
    const res = await app.inject({ method: "POST", url: `/api/fields/${fieldId}/servers`, headers: admin, payload: { name: "Test PC" } });
    token = res.json().token;
    expect(token).toMatch(/^fs_/);
    expect((await app.inject({ method: "GET", url: "/api/field/config", headers: device() })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/games", headers: device() })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/field/config", headers: { authorization: "Bearer fs_wrong" } })).statusCode).toBe(401);
  });

  it("stores stream keys encrypted and only shows the last four characters", async () => {
    const op = await login("operator@example.com");
    const cam = await app.inject({ method: "POST", url: `/api/fields/${fieldId}/cameras`, headers: op, payload: { name: "CF", angle: "cf", inputUrl: "test:cf" } });
    expect(cam.statusCode).toBe(200);
    const res = await app.inject({
      method: "PUT",
      url: `/api/games/${seeded.demoGameId}/recording`,
      headers: op,
      payload: { destinations: [{ id: "yt", name: "YouTube", url: "rtmp://a.rtmp.youtube.com/live2", key: "abcd-efgh-1234" }] },
    });
    expect(res.json().recording.destinations[0].key).toBe("••••1234");
    const stored = (await db.execute(sql`select recording from games where id = ${seeded.demoGameId}`)).rows[0] as { recording: { destinations: { key: string }[] } };
    expect(stored.recording.destinations[0]!.key).toMatch(/^enc:/);
    // Saving again with the masked value keeps the real key.
    await app.inject({
      method: "PUT",
      url: `/api/games/${seeded.demoGameId}/recording`,
      headers: op,
      payload: { destinations: [{ id: "yt", name: "YouTube", url: "rtmp://a.rtmp.youtube.com/live2", key: "••••1234" }] },
    });
    // The demo game is a few days old; move it to now so it's on the field server's schedule.
    await db.execute(sql`update games set scheduled_at = now() where id = ${seeded.demoGameId}`);
    const sched = (await app.inject({ method: "GET", url: "/api/field/schedule", headers: device() })).json();
    const game = sched.games.find((x: { id: string }) => x.id === seeded.demoGameId);
    expect(game.recording.destinations[0].key).toBe("abcd-efgh-1234");
  });

  it("runs the control room: lock, commands to the field server, live ingest, stop", async () => {
    const op = await login("operator@example.com");
    const coach = await login("coach@example.com");
    const admin = await login("admin@example.com");
    const gameUrl = `/api/games/${seeded.demoGameId}`;

    // Commands need the lock, and the field server must be online.
    expect((await app.inject({ method: "POST", url: `${gameUrl}/control/command`, headers: op, payload: { type: "start" } })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `${gameUrl}/control/lock`, headers: coach, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: `${gameUrl}/control/lock`, headers: op, payload: {} })).statusCode).toBe(200);
    // Someone else can't take it without asking to take over.
    expect((await app.inject({ method: "POST", url: `${gameUrl}/control/lock`, headers: admin, payload: {} })).statusCode).toBe(409);

    await app.inject({ method: "POST", url: "/api/field/heartbeat", headers: device(), payload: { status: { cameras: {} }, waitSec: 0 } });
    const start = await app.inject({ method: "POST", url: `${gameUrl}/control/command`, headers: op, payload: { type: "start" } });
    expect(start.statusCode).toBe(200);
    // A second "go live" while the first is on its way is refused.
    const again = await app.inject({ method: "POST", url: `${gameUrl}/control/command`, headers: op, payload: { type: "start" } });
    expect(again.json().error).toBe("Already starting");
    const hb = (await app.inject({ method: "POST", url: "/api/field/heartbeat", headers: device(), payload: { status: { cameras: {} }, waitSec: 0 } })).json();
    expect(hb.commands.map((c: { type: string }) => c.type)).toEqual(["start"]);
    // Handed over but never answered (say the connection died on the way): it's handed over again.
    const beatNow = async () =>
      (await app.inject({ method: "POST", url: "/api/field/heartbeat", headers: device(), payload: { status: { cameras: {} }, waitSec: 0 } })).json().commands;
    expect(await beatNow()).toEqual([]);
    await db.execute(sql`update field_commands set sent_at = now() - interval '20 seconds' where id = ${hb.commands[0].id}`);
    expect((await beatNow()).map((c: { id: string }) => c.id)).toEqual([hb.commands[0].id]);
    await app.inject({ method: "POST", url: `/api/field/commands/${hb.commands[0].id}/result`, headers: device(), payload: { ok: true } });
    await db.execute(sql`update field_commands set sent_at = now() - interval '20 seconds' where id = ${hb.commands[0].id}`);
    expect(await beatNow()).toEqual([]);

    // The field server reports it's live; the program feed becomes a live video.
    const started = (
      await app.inject({ method: "POST", url: `/api/field/games/${seeded.demoGameId}/started`, headers: device(), payload: { startedAt: Date.now() } })
    ).json();
    expect(started.live.status).toBe("live");
    const assetId = started.programAssetId;
    const put = (file: string, body: string) =>
      app.inject({ method: "PUT", url: `/api/field/live/${assetId}/${file}`, headers: { ...device(), "content-type": "application/octet-stream" }, payload: Buffer.from(body) });
    expect((await put("seg_00000.ts", "x".repeat(188))).statusCode).toBe(200);
    expect((await put("index.m3u8", "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2.0,\nseg_00000.ts\n")).statusCode).toBe(200);
    expect((await put("../../etc/passwd", "x")).statusCode).toBeGreaterThanOrEqual(400);
    const asset = (await db.execute(sql`select status, segment_durations from video_assets where id = ${assetId}`)).rows[0] as { status: string; segment_durations: number[] };
    expect(asset).toEqual({ status: "live", segment_durations: [2] });

    // A waiting heartbeat wakes as soon as the operator switches cameras.
    const camId = ((await db.execute(sql`select id from cameras where field_id = ${fieldId} limit 1`)).rows[0] as { id: string }).id;
    const t0 = Date.now();
    const waiting = app.inject({ method: "POST", url: "/api/field/heartbeat", headers: device(), payload: { status: { cameras: {} }, waitSec: 10 } });
    await new Promise((r) => setTimeout(r, 200));
    await app.inject({ method: "POST", url: `${gameUrl}/control/command`, headers: op, payload: { type: "switch_program", cameraId: camId } });
    const woke = (await waiting).json();
    expect(woke.commands[0].type).toBe("switch_program");
    expect(Date.now() - t0).toBeLessThan(3000);

    // A heartbeat that hasn't seen the switch yet still names the old camera; the control room keeps the new one,
    // even if it arrives after the switch was done.
    const liveState = async () => (await app.inject({ method: "GET", url: `${gameUrl}/live`, headers: op })).json().live;
    const switchId = woke.commands[0].id;
    const beat = (live: object) =>
      app.inject({ method: "POST", url: "/api/field/heartbeat", headers: device(), payload: { status: { cameras: {} }, live: { gameId: seeded.demoGameId, ...live }, waitSec: 0 } });
    await beat({ programCameraId: null });
    expect((await liveState()).programCameraId).toBe(camId);
    await app.inject({ method: "POST", url: `/api/field/commands/${switchId}/result`, headers: device(), payload: { ok: true } });
    await beat({ programCameraId: null });
    expect((await liveState()).programCameraId).toBe(camId);
    // Once the field server reports the switch it handled, its report is the truth (e.g. the switch failed).
    await beat({ programCameraId: null, switchCommandId: switchId });
    expect((await liveState()).programCameraId).toBe(null);
    await beat({ programCameraId: camId, switchCommandId: switchId });
    expect((await liveState()).programCameraId).toBe(camId);

    // The score bug: open with the overlay key, closed without it.
    const key = ((await db.execute(sql`select overlay_key from games where id = ${seeded.demoGameId}`)).rows[0] as { overlay_key: string }).overlay_key;
    const bug = await app.inject({ method: "GET", url: `${gameUrl}/live-state?k=${key}` });
    expect(bug.statusCode).toBe(200);
    expect(bug.json().status).toBe("live");
    expect((await app.inject({ method: "GET", url: `${gameUrl}/live-state?k=wrong-key-wrong-key-12` })).statusCode).toBe(401);

    // Stop: the live video is closed and becomes a normal video.
    await app.inject({ method: "POST", url: `/api/field/games/${seeded.demoGameId}/stopped`, headers: device(), payload: { endedAt: Date.now() } });
    const after = (await db.execute(sql`select status from video_assets where id = ${assetId}`)).rows[0] as { status: string };
    expect(after.status).toBe("ready");

    // Take-over works when asked for explicitly.
    expect((await app.inject({ method: "POST", url: `${gameUrl}/control/lock`, headers: admin, payload: { takeover: true } })).statusCode).toBe(200);
  });
});

describe("camcorder recordings split across files", () => {
  it("places each file after the one before it, and keeps the chain when files move or go", async () => {
    const op = await login("operator@example.com");
    const admin = await login("admin@example.com");
    const game = seeded.demoGameId;
    const create = async (filename: string, follows?: string) =>
      (
        await app.inject({
          method: "POST",
          url: `/api/games/${game}/assets`,
          headers: op,
          payload: { filename, sizeBytes: 1000, angle: "open_3b", ...(follows ? { followsAssetId: follows } : { offsetMs: 5000 }) },
        })
      ).json().asset;
    const a = await create("00033.MTS");
    const b = await create("00034.MTS", a.id);
    const c = await create("00035.MTS", b.id);
    expect(b.offsetPending).toBe(true);
    const row = async (id: string) =>
      (await db.execute(sql`select offset_ms as "offsetMs", offset_pending as "pending", follows_asset_id as "follows" from video_assets where id = ${id}`)).rows[0] as {
        offsetMs: number;
        pending: boolean;
        follows: string | null;
      };
    // Processing finishes out of order: the third file first, then the first, then the second.
    const { placeFollowers } = await import("./video/placement.js");
    const ready = async (id: string, segs: number[]) => {
      await db.execute(sql`update video_assets set status = 'ready', duration_ms = ${Math.round(segs.reduce((t, d) => t + d, 0) * 1000)}, segment_durations = ${JSON.stringify(segs)}::jsonb where id = ${id}`);
      await placeFollowers(db, id);
    };
    await ready(c.id, [2, 2]);
    expect((await row(c.id)).pending).toBe(true);
    await ready(a.id, [2, 2, 1.5]);
    expect(await row(b.id)).toMatchObject({ offsetMs: 5000 + 5500, pending: false });
    expect((await row(c.id)).pending).toBe(true); // still waiting on the second file's length
    await ready(b.id, [2, 0.25]);
    expect(await row(c.id)).toMatchObject({ offsetMs: 5000 + 5500 + 2250, pending: false });

    // Nudging the first file moves the whole chain.
    await app.inject({ method: "PATCH", url: `/api/assets/${a.id}`, headers: op, payload: { offsetMs: 6000 } });
    expect((await row(c.id)).offsetMs).toBe(6000 + 5500 + 2250);

    // A clip across the join of the first two files plays as one track.
    const { sourcesForClip, angleTracks } = await import("./video/playback.js");
    const assets = (await db.execute(sql`select * from video_assets where game_id = ${game} and angle = 'open_3b'`)).rows.map((r: Record<string, unknown>) => ({
      ...r,
      id: r.id,
      angle: r.angle,
      status: r.status,
      offsetMs: r.offset_ms,
      durationMs: r.duration_ms,
      segmentDurations: r.segment_durations,
      offsetPending: r.offset_pending,
    })) as never[];
    const src = sourcesForClip({ startMs: 6000 + 4000, endMs: 6000 + 7000 }, assets);
    expect(src).toHaveLength(1);
    expect(src[0]!.url).toContain("/multi/");
    expect(src[0]!.durationSec).toBeCloseTo(3);
    const pl = await app.inject({ method: "GET", url: src[0]!.url });
    expect(pl.statusCode).toBe(200);
    expect(pl.body).toContain("#EXT-X-DISCONTINUITY");
    expect(pl.body.match(/#EXTINF/g)).toHaveLength(2);
    // A tampered spec is refused.
    expect((await app.inject({ method: "GET", url: src[0]!.url.replace(/\.(\d+)-(\d+)~/, ".0-$2~") })).statusCode).toBe(403);
    const track = angleTracks(assets).find((t) => t.angle === "open_3b")!;
    expect(track.files).toBe(3);
    expect(track.pieces.map((p) => p.trackStartSec)).toEqual([0, 5.5, 7.75]);

    // Deleting the middle file: the third now follows the first.
    await app.inject({ method: "DELETE", url: `/api/assets/${b.id}`, headers: admin });
    expect(await row(c.id)).toMatchObject({ follows: a.id, offsetMs: 6000 + 5500, pending: false });
    await app.inject({ method: "DELETE", url: `/api/assets/${a.id}`, headers: admin });
    await app.inject({ method: "DELETE", url: `/api/assets/${c.id}`, headers: admin });
  });
});

describe("league setup", () => {
  it("adds a season, a team and a pasted roster, and keeps coaches to their own team", async () => {
    const admin = await login("admin@example.com");
    const coach = await login("coach@example.com");
    const season = (
      await app.inject({ method: "POST", url: "/api/seasons", headers: admin, payload: { leagueId: seeded.leagueId, name: "2027 summer", year: 2027 } })
    ).json().season;
    expect(season.inningsPerGame).toBe(7);
    expect((await app.inject({ method: "PATCH", url: `/api/seasons/${season.id}`, headers: admin, payload: { inningsPerGame: 9 } })).json().season.inningsPerGame).toBe(9);
    expect((await app.inject({ method: "POST", url: "/api/seasons", headers: coach, payload: { leagueId: seeded.leagueId, name: "x", year: 2027 } })).statusCode).toBe(403);

    const team = (await app.inject({ method: "POST", url: "/api/teams", headers: admin, payload: { seasonId: season.id, name: "GLC 17U Black", shortName: "GLC" } })).json().team;
    const bulk = (rows: object[], who = admin) => app.inject({ method: "POST", url: `/api/teams/${team.id}/roster/bulk`, headers: who, payload: { players: rows } });
    const first = await bulk([
      { jerseyNumber: "40", firstName: "Holden", lastName: "Dietrich", primaryPosition: "CF" },
      { jerseyNumber: "3", firstName: "Hayden", lastName: "Tunks", bats: "L", throws: "R" },
    ]);
    expect(first.json()).toEqual({ added: 2, updated: 0 });
    // Pasting a corrected list updates the same players instead of adding them twice.
    expect((await bulk([{ jerseyNumber: "4", firstName: "holden", lastName: "dietrich", gradYear: 2027 }])).json()).toEqual({ added: 0, updated: 1 });
    const roster = (await app.inject({ method: "GET", url: `/api/teams/${team.id}`, headers: admin })).json().roster;
    expect(roster).toHaveLength(2);
    expect(roster.find((r: { player: { lastName: string } }) => r.player.lastName === "Dietrich")).toMatchObject({ jerseyNumber: "4", player: { gradYear: 2027, primaryPosition: "CF" } });

    // The seeded coach coaches the Hawks, not this team.
    expect((await bulk([{ firstName: "A", lastName: "B" }], coach)).statusCode).toBe(403);
    const hawks = (await db.execute(sql`select team_id from user_teams limit 1`)).rows[0] as { team_id: string };
    const own = await app.inject({ method: "POST", url: `/api/teams/${hawks.team_id}/roster/bulk`, headers: coach, payload: { players: [{ firstName: "New", lastName: "Kid" }] } });
    expect(own.json()).toEqual({ added: 1, updated: 0 });

    // A team on the schedule can't be removed; a game with pitches can only be cancelled.
    const other = (await app.inject({ method: "POST", url: "/api/teams", headers: admin, payload: { seasonId: season.id, name: "Visitors", shortName: "VIS" } })).json().team;
    const game = (
      await app.inject({ method: "POST", url: "/api/games", headers: admin, payload: { seasonId: season.id, scheduledAt: "2027-06-01T18:00:00Z", awayTeamId: other.id, homeTeamId: team.id } })
    ).json().game;
    expect((await app.inject({ method: "DELETE", url: `/api/teams/${team.id}`, headers: admin })).statusCode).toBe(409);
    expect((await app.inject({ method: "PATCH", url: `/api/games/${game.id}`, headers: admin, payload: { status: "postponed" } })).json().game.status).toBe("postponed");
    expect((await app.inject({ method: "DELETE", url: `/api/games/${seeded.demoGameId}`, headers: admin })).statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: `/api/games/${game.id}`, headers: admin })).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: `/api/teams/${other.id}`, headers: admin })).statusCode).toBe(200);
  });
});

describe("accounts", () => {
  it("invites someone with a one-time link, resets and changes passwords, and switches accounts off", async () => {
    const admin = await login("admin@example.com");
    const team = (await db.execute(sql`select team_id from user_teams limit 1`)).rows[0] as { team_id: string };
    const inv = await app.inject({ method: "POST", url: "/api/users", headers: admin, payload: { email: "New.Coach@Example.com", name: "New Coach", role: "coach", teamIds: [team.team_id] } });
    expect(inv.statusCode).toBe(200);
    const { link } = inv.json();
    expect(link.path).toMatch(/^\/welcome\/[\w-]{30,}$/);
    const token = link.path.split("/").pop();
    expect((await app.inject({ method: "POST", url: "/api/users", headers: admin, payload: { email: "new.coach@example.com", name: "Dup", role: "coach" } })).statusCode).toBe(409);

    // Before choosing a password they can't sign in, and are told why.
    const early = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "new.coach@example.com", password: "whatever-123" } });
    expect(early.json().error).toMatch(/welcome link/);

    expect((await app.inject({ method: "GET", url: `/api/auth/links/${token}` })).json()).toMatchObject({ name: "New Coach", purpose: "invite" });
    expect((await app.inject({ method: "POST", url: `/api/auth/links/${token}`, payload: { password: "short" } })).json().error).toMatch(/at least 10/);
    const set = await app.inject({ method: "POST", url: `/api/auth/links/${token}`, payload: { password: "first-pitch-strike" } });
    expect(set.statusCode).toBe(200);
    const coachCookie = { cookie: `sid=${set.cookies.find((c) => c.name === "sid")!.value}` };
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: coachCookie })).json()).toMatchObject({ user: { name: "New Coach" }, teamIds: [team.team_id] });
    // A link works once.
    expect((await app.inject({ method: "POST", url: `/api/auth/links/${token}`, payload: { password: "another-password" } })).statusCode).toBe(410);

    // Change your own password: the old one stops working.
    expect((await app.inject({ method: "POST", url: "/api/auth/password", headers: coachCookie, payload: { current: "nope", password: "a-new-password-1" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/auth/password", headers: coachCookie, payload: { current: "first-pitch-strike", password: "a-new-password-1" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "new.coach@example.com", password: "first-pitch-strike" } })).statusCode).toBe(401);

    // Admin issues a reset link.
    const users = (await app.inject({ method: "GET", url: "/api/users", headers: admin })).json().users;
    const me = users.find((u: { email: string }) => u.email === "new.coach@example.com");
    expect(me).toMatchObject({ status: "active", teams: [{ teamId: team.team_id }] });
    const reset = (await app.inject({ method: "POST", url: `/api/users/${me.id}/link`, headers: admin })).json().link;
    expect(reset.purpose).toBe("reset");
    expect((await app.inject({ method: "POST", url: `/api/auth/links/${reset.path.split("/").pop()}`, payload: { password: "after-the-reset" } })).statusCode).toBe(200);
    // Resetting signs out every other session.
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: coachCookie })).statusCode).toBe(401);

    // Switching the account off signs them out and blocks sign-in.
    const again = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "new.coach@example.com", password: "after-the-reset" } });
    const c2 = { cookie: `sid=${again.cookies.find((c) => c.name === "sid")!.value}` };
    await app.inject({ method: "PATCH", url: `/api/users/${me.id}`, headers: admin, payload: { disabled: true } });
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: c2 })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "new.coach@example.com", password: "after-the-reset" } })).statusCode).toBe(403);
    // An admin can't lock themselves out.
    const adminId = users.find((u: { email: string }) => u.email === "admin@example.com").id;
    expect((await app.inject({ method: "PATCH", url: `/api/users/${adminId}`, headers: admin, payload: { role: "coach" } })).statusCode).toBe(409);
  });

  it("slows down password guessing", async () => {
    const { resetSignInThrottle } = await import("./routes/auth.js");
    resetSignInThrottle();
    const attempt = () => app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "coach@example.com", password: "guess" } });
    for (let i = 0; i < 8; i++) expect((await attempt()).statusCode).toBe(401);
    expect((await attempt()).statusCode).toBe(429);
    resetSignInThrottle();
  });
});

describe("player development", () => {
  it("records a testing event, shows each player's previous result, and refuses typos", async () => {
    const coach = await login("coach@example.com");
    const roster = (await app.inject({ method: "GET", url: "/api/dev/roster", headers: coach })).json();
    expect(roster.players.length).toBeGreaterThanOrEqual(2);
    const [a, b] = roster.players as { id: string }[];

    const nov = (await app.inject({ method: "POST", url: "/api/test-events", headers: coach, payload: { name: "November testing", date: "2025-11-15", kind: "testing" } })).json().event;
    expect(nov.metrics).toContain("pro_agility_s");
    const put = (id: string, cells: unknown[]) => app.inject({ method: "PUT", url: `/api/test-events/${id}/results`, headers: coach, payload: { cells } });
    expect((await put(nov.id, [{ playerId: a!.id, metric: "pro_agility_s", value: 4.6 }, { playerId: b!.id, metric: "pro_agility_s", value: 4.4 }])).json().saved).toBe(2);

    const feb = (await app.inject({ method: "POST", url: "/api/test-events", headers: coach, payload: { name: "February testing", date: "2026-02-15", kind: "testing" } })).json().event;
    await put(feb.id, [{ playerId: a!.id, metric: "pro_agility_s", value: 4.3 }]);
    // Entering the same cell again updates it; a blank clears it; a new measurement adds a column.
    await put(feb.id, [{ playerId: a!.id, metric: "pro_agility_s", value: 4.35 }, { playerId: a!.id, metric: "exit_velo_mph", value: 91 }]);
    const typo = await put(feb.id, [{ playerId: a!.id, metric: "mb_toss_ft", value: 1610 }]);
    expect(typo.statusCode).toBe(400);
    expect(typo.json().error).toMatch(/Med ball toss/);

    const view = (await app.inject({ method: "GET", url: `/api/test-events/${feb.id}`, headers: coach })).json();
    expect(view.results).toHaveLength(2);
    expect(view.event.metrics).toContain("exit_velo_mph");
    expect(view.previous.find((p: { playerId: string }) => p.playerId === a!.id).value).toBeCloseTo(4.6);

    // Pro agility: lower is better, so the 4.35 leads the 4.4 from November.
    const leaders = (await app.inject({ method: "GET", url: "/api/metrics/pro_agility_s/leaders", headers: coach })).json();
    expect(leaders.leaders[0].playerId).toBe(a!.id);
    const overview = (await app.inject({ method: "GET", url: "/api/dev/overview", headers: coach })).json();
    expect(overview.improvers.some((i: { playerId: string; metric: string }) => i.playerId === a!.id && i.metric === "pro_agility_s")).toBe(true);
  });

  it("logs lift maxes as estimated 1-rep maxes", async () => {
    const coach = await login("coach@example.com");
    const roster = (await app.inject({ method: "GET", url: "/api/dev/roster", headers: coach })).json();
    const p = roster.players[0];
    const r = await app.inject({ method: "POST", url: `/api/players/${p.id}/lifts`, headers: coach, payload: { date: "2026-01-10", lift: "trap_bar_deadlift", weight: 300, reps: 3 } });
    expect(r.json().entry.value).toBe(330);
    const sres = await app.inject({ method: "GET", url: "/api/strength", headers: coach });
    expect(sres.statusCode, sres.body).toBe(200);
    const strength = sres.json();
    expect(strength.latest.find((x: { playerId: string; metric: string }) => x.playerId === p.id && x.metric === "lift_trap_bar_deadlift").value).toBe(330);
  });

  it("stores TrackMan sessions with their report, and keeps development data from players", async () => {
    const coach = await login("coach@example.com");
    const roster = (await app.inject({ method: "GET", url: "/api/dev/roster", headers: coach })).json();
    const p = roster.players[1];
    const made = await app.inject({
      method: "POST",
      url: "/api/tm-sessions",
      headers: coach,
      payload: {
        playerId: p.id,
        kind: "bullpen",
        date: "2026-01-20",
        pitchTypes: [
          { type: "FB", count: 20, veloAvg: 84.2, veloMax: 86.1, spinAvg: 2210, ivb: 16.5, hb: 9.1, spinAxis: "1:15" },
          { type: "SL", veloAvg: null },
        ],
      },
    });
    expect(made.statusCode).toBe(200);
    const session = made.json().session;
    expect(session.pitchTypes).toHaveLength(1);

    const file = await app.inject({
      method: "POST",
      url: `/api/tm-sessions/${session.id}/files?filename=report.png`,
      headers: { ...coach, "content-type": "application/octet-stream" },
      payload: Buffer.from("89504e470d0a1a0a", "hex"),
    });
    expect(file.statusCode).toBe(200);
    const got = await app.inject({ method: "GET", url: file.json().file.url });
    expect(got.statusCode).toBe(200);
    expect(got.headers["content-type"]).toBe("image/png");
    const exe = await app.inject({ method: "POST", url: `/api/tm-sessions/${session.id}/files?filename=x.exe`, headers: { ...coach, "content-type": "application/octet-stream" }, payload: Buffer.from("x") });
    expect(exe.statusCode).toBe(400);

    const dev = (await app.inject({ method: "GET", url: `/api/players/${p.id}/development`, headers: coach })).json();
    expect(dev.sessions[0].files).toHaveLength(1);

    const player = await login("player@example.com");
    expect((await app.inject({ method: "GET", url: `/api/players/${p.id}/development`, headers: player })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/tm-sessions", headers: player })).statusCode).toBe(403);
  });
});

describe("plate discipline and at-bat video", () => {
  it("lists a hitter's charted pitches and sums them up per player for staff", async () => {
    const coach = await login("coach@example.com");
    const top = (
      await db.execute(sql`select batter_id as id, count(*)::int n from pitches where game_id = ${seeded.demoGameId} and zone_x is not null group by batter_id order by n desc limit 1`)
    ).rows[0] as { id: string; n: number };
    const all = (await db.execute(sql`select count(*)::int n from pitches where batter_id = ${top.id}`)).rows[0] as { n: number };
    const log = await app.inject({ method: "GET", url: `/api/players/${top.id}/pitch-log?role=batter`, headers: coach });
    expect(log.statusCode).toBe(200);
    const pitches = log.json().pitches;
    expect(pitches).toHaveLength(all.n);
    expect(pitches[0]).toMatchObject({ gameId: seeded.demoGameId, recordingType: "game" });
    expect(typeof pitches[0].opponent).toBe("string");

    // Put the hitter on the newest season's first team so the organization table includes him.
    const team = (await db.execute(sql`select t.id from teams t join seasons s on s.id = t.season_id order by s.year desc, s.created_at desc, t.name limit 1`)).rows[0] as { id: string };
    await db.execute(sql`insert into roster_entries (team_id, player_id) values (${team.id}, ${top.id}) on conflict do nothing`);
    const org = await app.inject({ method: "GET", url: "/api/dev/discipline?role=batter&type=game", headers: coach });
    expect(org.statusCode).toBe(200);
    const row = org.json().rows.find((r: { player: { id: string } }) => r.player.id === top.id);
    expect(row).toMatchObject({ pitches: all.n, games: 1 });
    expect(row.located).toBe(top.n);
    expect(row.good + row.bad).toBe(top.n);
    const practice = (await app.inject({ method: "GET", url: "/api/dev/discipline?role=batter&type=practice", headers: coach })).json();
    expect(practice.rows.find((r: { player: { id: string } }) => r.player.id === top.id)).toBeUndefined();

    const player = await login("player@example.com");
    expect((await app.inject({ method: "GET", url: "/api/dev/discipline", headers: player })).statusCode).toBe(403);
  });

  it("queues an at-bat side by side with its pitch chart, and only for at-bats", async () => {
    const coach = await login("coach@example.com");
    const ab = (await db.execute(sql`select id from clips where game_id = ${seeded.demoGameId} and kind = 'plate_appearance' limit 1`)).rows[0] as { id: string };
    const pitch = (await db.execute(sql`select id from clips where game_id = ${seeded.demoGameId} and kind = 'pitch' limit 1`)).rows[0] as { id: string };
    const ok = await app.inject({ method: "POST", url: `/api/clips/${ab.id}/render`, headers: coach, payload: { layout: "pitch_chart" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().render).toMatchObject({ layout: "pitch_chart", status: "queued" });
    const bad = await app.inject({ method: "POST", url: `/api/clips/${pitch.id}/render`, headers: coach, payload: { layout: "pitch_chart" } });
    expect(bad.statusCode).toBe(400);
  });
});

describe("finding players", () => {
  it("matches every word of a full name against first or last names", async () => {
    const coach = await login("coach@example.com");
    const find = async (q: string) =>
      (await app.inject({ method: "GET", url: `/api/players?search=${encodeURIComponent(q)}`, headers: coach })).json().players.map((p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`);
    expect(await find("evan thom")).toEqual(["Evan Thompson"]);
    expect(await find("THOMPSON")).toContain("Evan Thompson");
    expect(await find("evan nobody")).toEqual([]);
    expect(await find("100%")).toEqual([]);
  });
});

describe("development roster season", () => {
  it("skips a newer season that has no players yet", async () => {
    const coach = await login("coach@example.com");
    const before = (await app.inject({ method: "GET", url: "/api/dev/roster", headers: coach })).json();
    expect(before.players.length).toBeGreaterThan(0);
    const league = (await db.execute(sql`select id from leagues limit 1`)).rows[0] as { id: string };
    await db.execute(sql`insert into seasons (league_id, name, year) values (${league.id}, 'Next year', 2099)`);
    const after = (await app.inject({ method: "GET", url: "/api/dev/roster", headers: coach })).json();
    expect(after.season.id).toBe(before.season.id);
    expect(after.players.length).toBe(before.players.length);
    await db.execute(sql`delete from seasons where year = 2099`);
  });
});

describe("uploaded video", () => {
  it("uploads several clips, shares highlights with the family, and remembers a key moment", async () => {
    const coach = await login("coach@example.com");
    const player = await login("player@example.com");
    const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: player })).json();
    const pid = me.playerIds[0] as string;
    const make = async (body: Record<string, unknown>) =>
      (
        await app.inject({
          method: "POST",
          url: `/api/players/${pid}/dev-videos`,
          headers: coach,
          payload: { filename: "swing.mp4", sizeBytes: 4, kind: "hitting", title: "Swing", recordedOn: "2025-07-01", ...body },
        })
      ).json().video;
    const highlight = await make({ category: "highlight", shared: true, title: "Double vs Mets" });
    const cage = await make({ title: "Cage, side view" });
    expect(highlight).toMatchObject({ category: "highlight", shared: true });
    expect(cage).toMatchObject({ category: "development", shared: false });

    // Staff see both, even while uploading.
    const staffList = (await app.inject({ method: "GET", url: `/api/players/${pid}/uploads`, headers: coach })).json().videos;
    expect(staffList.map((v: { id: string }) => v.id)).toEqual(expect.arrayContaining([highlight.id, cage.id]));
    // The family only sees shared videos once they're ready.
    const famBefore = (await app.inject({ method: "GET", url: `/api/players/${pid}/uploads`, headers: player })).json().videos;
    expect(famBefore.find((v: { id: string }) => v.id === highlight.id)).toBeUndefined();
    await db.execute(sql`update dev_videos set status = 'ready', duration_ms = 4000 where id in (${highlight.id}, ${cage.id})`);
    const famAfter = (await app.inject({ method: "GET", url: `/api/players/${pid}/uploads`, headers: player })).json().videos;
    expect(famAfter.map((v: { id: string }) => v.id)).toEqual([highlight.id]);
    expect((await app.inject({ method: "GET", url: `/api/dev-videos/${highlight.id}`, headers: player })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/dev-videos/${cage.id}`, headers: player })).statusCode).toBe(404);
    // Only staff upload or change videos.
    expect((await app.inject({ method: "PATCH", url: `/api/dev-videos/${highlight.id}`, headers: player, payload: { markMs: 1 } })).statusCode).toBe(403);

    const marked = await app.inject({ method: "PATCH", url: `/api/dev-videos/${highlight.id}`, headers: coach, payload: { markMs: 1234 } });
    expect(marked.json().video.markMs).toBe(1234);
    const unshare = await app.inject({ method: "PATCH", url: `/api/dev-videos/${highlight.id}`, headers: coach, payload: { shared: false } });
    expect(unshare.json().video.shared).toBe(false);
    expect((await app.inject({ method: "GET", url: `/api/players/${pid}/uploads`, headers: player })).json().videos).toEqual([]);
  });
});

describe("past stat sheets", () => {
  it("matches pasted rows to players, saves the sheet, and shows a player's lines", async () => {
    const coach = await login("coach@example.com");
    const p = (await db.execute(sql`select id, first_name as f, last_name as l from players order by created_at limit 1`)).rows[0] as { id: string; f: string; l: string };
    const rows = [
      { name: `${p.f} ${p.l}`, first: p.f, last: p.l, jersey: null },
      { name: "Nobody Atall", first: "Nobody", last: "Atall", jersey: "99" },
    ];
    const m = (await app.inject({ method: "POST", url: "/api/stat-sheets/match", headers: coach, payload: { rows } })).json();
    expect(m.matches[0]).toMatchObject({ playerId: p.id });
    expect(m.matches[1]).toBeNull();

    const columns = [
      { label: "AVG", group: "Batting" },
      { label: "OBP", group: "Batting" },
    ];
    const save = await app.inject({
      method: "POST",
      url: "/api/stat-sheets",
      headers: coach,
      payload: {
        teamName: "17U",
        seasonLabel: "2025",
        kind: "batting",
        columns,
        rows: [
          { name: rows[0]!.name, values: [".317", ".410"], playerId: p.id },
          { name: "Nobody Atall", jersey: "99", values: [".250", ".300"] },
          { name: "Team totals", values: [".271", ".360"], total: true, playerId: p.id },
        ],
      },
    });
    expect(save.statusCode).toBe(200);
    const sheet = save.json().sheet;
    expect(sheet.title).toBe("17U batting, 2025");

    const list = (await app.inject({ method: "GET", url: "/api/stat-sheets", headers: coach })).json().sheets;
    expect(list.find((x: { id: string }) => x.id === sheet.id)).toMatchObject({ players: 2, linked: 1 });

    const detail = (await app.inject({ method: "GET", url: `/api/stat-sheets/${sheet.id}`, headers: coach })).json();
    expect(detail.rows.map((r: { playerName: string | null; total: boolean }) => [r.playerName, r.total])).toEqual([
      [`${p.f} ${p.l}`, false],
      [null, false],
      [null, true],
    ]);
    // Link the unknown row by hand, then unlink it; the totals line can't be linked.
    const unknown = detail.rows[1];
    expect((await app.inject({ method: "PATCH", url: `/api/stat-sheet-rows/${unknown.id}`, headers: coach, payload: { playerId: p.id } })).json().row.playerId).toBe(p.id);
    expect((await app.inject({ method: "PATCH", url: `/api/stat-sheet-rows/${unknown.id}`, headers: coach, payload: { playerId: null } })).json().row.playerId).toBeNull();
    expect((await app.inject({ method: "PATCH", url: `/api/stat-sheet-rows/${detail.rows[2].id}`, headers: coach, payload: { playerId: p.id } })).statusCode).toBe(400);

    const lines = (await app.inject({ method: "GET", url: `/api/players/${p.id}/stat-sheets`, headers: coach })).json().lines;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ values: [".317", ".410"], sheet: { seasonLabel: "2025", columns } });

    // Staff only.
    const player = await login("player@example.com");
    expect((await app.inject({ method: "GET", url: "/api/stat-sheets", headers: player })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: `/api/players/${p.id}/stat-sheets`, headers: player })).statusCode).toBe(403);

    expect((await app.inject({ method: "DELETE", url: `/api/stat-sheets/${sheet.id}`, headers: coach })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/players/${p.id}/stat-sheets`, headers: coach })).json().lines).toEqual([]);
  });
});

describe("training programs and alumni", () => {
  /** A small workbook laid out like the GLC program sheet. */
  async function workbook() {
    const { default: ExcelJS } = await import("exceljs");
    const wb = new ExcelJS.Workbook();
    const lib = wb.addWorksheet("Exercise Library");
    lib.addRow(["LIFTING", "", "", "", "OTHER ROUTINES"]);
    lib.addRow(["Exercise", "Video", "Notes", "", "Exercise", "Video", "Sets x Reps", "Notes"]);
    lib.addRow(["Front Box Squat (Crossed Grip)", "https://example.com/fbs", "Squat to the box, explode up.", "", "A-Skip", "https://example.com/askip", "x15-20yds", "Drive the knees up"]);
    const ws = wb.addWorksheet("S&C Block 1");
    const put = (r: number, cells: Record<string, string>) => {
      for (const [c, v] of Object.entries(cells)) ws.getCell(`${c}${r}`).value = v;
    };
    put(6, { C: "Order", E: "Exercise", L: "Link", N: "Week 1", T: "Week 2", Z: "Week 3", AF: "Week 4", AL: "Notes" });
    put(7, { N: "Sets x Reps", Q: "Weight Used", T: "Sets x Reps", W: "Weight Used", Z: "Sets x Reps", AC: "Weight Used", AF: "Sets x Reps", AI: "Weight Used" });
    put(8, { B: "MONDAY: Lower 1 Strength", C: "A.", E: "Front Box Squat (Crossed Grip)", N: "3x3 @75%", T: "4x3 @80%", Z: "4x3 @85%", AF: "4x3 @87.5%" });
    put(9, { C: "B.", E: "DB Reverse Lunge", N: "3x8/side", T: "3x8/side", Z: "3x8/side", AF: "3x8/side", AL: "Hold 2 DBs" });
    put(12, { C: "SPEED & CONDITIONING - BLOCK 1" });
    put(14, { C: "Order", E: "Exercise", L: "Link", N: "Week 1", T: "Week 2", Z: "Week 3", AF: "Week 4", AL: "Notes" });
    put(15, { N: "Sets x Reps", Q: "Completed", T: "Sets x Reps", W: "Completed", Z: "Sets x Reps", AC: "Completed", AF: "Sets x Reps", AI: "Completed" });
    put(16, { B: "Speed 1", C: "A.", E: "Steal Start Sprint", N: "5x10 yds", T: "5x10 yds", Z: "5x10 yds", AF: "5x10 yds" });
    wb.addWorksheet("S&C Block 2").getCell("B8").value = "[INSERT LIFT TITLE]";
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it("imports a program, lets the player log it, and adds up the load", async () => {
    const coach = { ...(await login("coach@example.com")) };
    const player = await login("player@example.com");
    const parent = await login("parent@example.com");
    const imp = await app.inject({
      method: "POST",
      url: "/api/programs/import?filename=GLC_Pitchers_Program.xlsx",
      headers: { ...coach, "content-type": "application/octet-stream" },
      payload: await workbook(),
    });
    expect(imp.statusCode, imp.body).toBe(200);
    expect(imp.json().summary).toMatchObject({ blocks: 1, days: 2, exercises: 3, emptyBlocks: 1, library: 2 });
    const programId = imp.json().id as string;
    const prog = (await app.inject({ method: "GET", url: `/api/programs/${programId}`, headers: coach })).json().program;
    expect(prog.name).toBe("GLC Pitchers Program");
    const [lift, speed] = prog.blocks[0].days;
    expect(lift).toMatchObject({ title: "MONDAY: Lower 1 Strength", kind: "lift" });
    expect(speed).toMatchObject({ title: "Speed 1", kind: "speed" });
    expect(lift.exercises[0]).toMatchObject({ name: "Front Box Squat (Crossed Grip)", link: "https://example.com/fbs", track: "weight" });

    const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: player })).json();
    const playerId = me.playerIds[0] as string;
    const monday = new Date(Date.now() - ((new Date().getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
    expect((await app.inject({ method: "PUT", url: `/api/programs/${programId}/assignments`, headers: coach, payload: { playerIds: [playerId], startDate: monday } })).statusCode).toBe(200);

    const mine = (await app.inject({ method: "GET", url: `/api/players/${playerId}/program`, headers: player })).json();
    expect(mine).toMatchObject({ canLog: true, position: { blockIndex: 0, week: 1, status: "on" } });
    const blockId = prog.blocks[0].id;
    const squat = lift.exercises[0].id;
    const today = new Date().toISOString().slice(0, 10);
    const log = await app.inject({
      method: "PUT",
      url: `/api/players/${playerId}/program/logs`,
      headers: player,
      payload: { logs: [{ exerciseId: squat, blockId, week: 1, date: today, weight: 225, rpe: 8 }, { exerciseId: lift.exercises[1].id, blockId, week: 1, date: today, weight: 30, rpe: 7 }] },
    });
    expect(log.statusCode, log.body).toBe(200);
    expect(log.json().saved.map((x: { volume: number }) => x.volume)).toEqual([2025, 1440]);
    expect((await app.inject({ method: "PUT", url: `/api/players/${playerId}/program/sessions`, headers: player, payload: { dayId: lift.id, blockId, week: 1, date: today, minutes: 60, rpe: 7 } })).json()).toEqual({ load: 420 });

    // A parent can follow along but not log.
    expect((await app.inject({ method: "GET", url: `/api/players/${playerId}/program`, headers: parent })).json().canLog).toBe(false);
    expect((await app.inject({ method: "PUT", url: `/api/players/${playerId}/program/sessions`, headers: parent, payload: { dayId: lift.id, blockId, week: 1, date: today, minutes: 1, rpe: 1 } })).statusCode).toBe(403);
    // Nobody else's workouts.
    const other = (await db.execute(sql`select id from players where id <> ${playerId} limit 1`)).rows[0]!.id as string;
    expect((await app.inject({ method: "GET", url: `/api/players/${other}/program`, headers: player })).statusCode).toBe(403);

    const progress = (await app.inject({ method: "GET", url: `/api/players/${playerId}/program/progress`, headers: player })).json();
    expect(progress.totals).toMatchObject({ sessions: 1, volume: 3465, sessionLoad: 420, avgExerciseRpe: 7.5 });
    expect(progress.exercises[0]).toMatchObject({ name: "Front Box Squat (Crossed Grip)", lift: "front_box_squat" });
    const load = (await app.inject({ method: "GET", url: "/api/dev/program-load", headers: coach })).json();
    expect(load.rows.find((r: { playerId: string }) => r.playerId === playerId)).toMatchObject({ sessions: 1, sessionLoad: 420, volume: 3465, avgExerciseRpe: 7.5, planned: 2 });

    // Logged history keeps a program from being deleted.
    expect((await app.inject({ method: "DELETE", url: `/api/programs/${programId}`, headers: coach })).statusCode).toBe(409);
  });

  it("keeps alumni as their own group", async () => {
    const coach = await login("coach@example.com");
    const roster = (await app.inject({ method: "GET", url: "/api/dev/roster", headers: coach })).json();
    const p = roster.players[0];
    const set = await app.inject({ method: "PATCH", url: `/api/players/${p.id}/alumni`, headers: coach, payload: { alumni: true, alumniYear: 2025, nowAt: "University of Kentucky" } });
    expect(set.json()).toMatchObject({ alumniYear: 2025, nowAt: "University of Kentucky" });
    const after = (await app.inject({ method: "GET", url: "/api/dev/roster", headers: coach })).json();
    expect(after.teams.at(-1)).toMatchObject({ id: "alumni", name: "Alumni", players: 1 });
    expect(after.players.find((x: { id: string }) => x.id === p.id).teamId).toBe("alumni");
    expect((await app.inject({ method: "GET", url: "/api/strength?teamId=alumni", headers: coach })).statusCode).toBe(200);
    const list = (await app.inject({ method: "GET", url: "/api/alumni", headers: coach })).json();
    expect(list.alumni).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: "/api/alumni", headers: await login("player@example.com") })).statusCode).toBe(403);
    await app.inject({ method: "PATCH", url: `/api/players/${p.id}/alumni`, headers: coach, payload: { alumni: false } });
    expect((await app.inject({ method: "GET", url: "/api/dev/roster", headers: coach })).json().teams.some((t: { id: string }) => t.id === "alumni")).toBe(false);
  });
});

describe("creating alumni", () => {
  it("creates an alumnus with their own login, and staff track their numbers", async () => {
    const coach = await login("coach@example.com");
    const made = await app.inject({
      method: "POST",
      url: "/api/alumni",
      headers: coach,
      payload: { firstName: "Owen", lastName: "Caissie", alumniYear: 2021, nowAt: "Miami Marlins", primaryPosition: "of", bats: "L", throws: "R", email: "Owen.Alum@example.com" },
    });
    expect(made.statusCode, made.body).toBe(200);
    const { id, account } = made.json();
    expect(account).toMatchObject({ email: "owen.alum@example.com", link: { purpose: "invite" } });

    // They set a password from the welcome link and land on their own profile.
    const token = account.link.path.split("/").pop();
    const set = await app.inject({ method: "POST", url: `/api/auth/links/${token}`, payload: { password: "alumni-pass-123" } });
    expect(set.statusCode, set.body).toBe(200);
    const alum = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "owen.alum@example.com", password: "alumni-pass-123" } });
    const alumHeaders = { cookie: alum.headers["set-cookie"] as string };
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: alumHeaders })).json().playerIds).toEqual([id]);
    expect((await app.inject({ method: "GET", url: `/api/players/${id}/profile`, headers: alumHeaders })).statusCode).toBe(200);

    // Staff log their numbers like anyone else's.
    const metric = await app.inject({ method: "POST", url: `/api/players/${id}/metrics`, headers: coach, payload: { measuredOn: "2026-11-20", metric: "exit_velo_mph", value: 104.2, unit: "mph" } });
    expect(metric.statusCode, metric.body).toBe(200);
    const list = (await app.inject({ method: "GET", url: "/api/alumni", headers: coach })).json();
    const row = list.alumni.find((a: { id: string }) => a.id === id);
    expect(row).toMatchObject({ nowAt: "Miami Marlins", primaryPosition: "OF", account: { status: "active" }, metrics: { exit_velo_mph: { value: 104.2 } } });
    expect((await app.inject({ method: "GET", url: "/api/dev/roster", headers: coach })).json().players.find((p: { id: string }) => p.id === id).teamId).toBe("alumni");

    // A fresh link for someone who already has a login is a password reset.
    expect((await app.inject({ method: "POST", url: `/api/alumni/${id}/account`, headers: coach, payload: {} })).json().link.purpose).toBe("reset");
    // The same email can't make a second account.
    expect((await app.inject({ method: "POST", url: "/api/alumni", headers: coach, payload: { firstName: "A", lastName: "B", alumniYear: 2022, email: "owen.alum@example.com" } })).statusCode).toBe(409);
  });

  it("only makes logins for alumni", async () => {
    const coach = await login("coach@example.com");
    const current = (await db.execute(sql`select id from players where alumni_year is null limit 1`)).rows[0]!.id as string;
    expect((await app.inject({ method: "POST", url: `/api/alumni/${current}/account`, headers: coach, payload: { email: "nope@example.com" } })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/api/alumni", headers: await login("player@example.com"), payload: { firstName: "A", lastName: "B", alumniYear: 2022 } })).statusCode).toBe(403);
  });
});

describe("editing a profile", () => {
  it("lets staff, the player and their parent edit, and nobody else", async () => {
    const coach = await login("coach@example.com");
    const player = await login("player@example.com");
    const me = (await app.inject({ method: "GET", url: "/api/auth/me", headers: player })).json();
    const id = me.playerIds[0] as string;
    const edit = await app.inject({ method: "PATCH", url: `/api/players/${id}`, headers: coach, payload: { heightIn: 74, weightLb: 192, primaryPosition: "SS", positions: ["SS", "2B", "RHP"] } });
    expect(edit.statusCode, edit.body).toBe(200);
    expect(edit.json().player).toMatchObject({ heightIn: 74, weightLb: 192, primaryPosition: "SS", positions: ["SS", "2B", "RHP"] });
    // The player fixes their own height; clearing a field sets it empty.
    const own = await app.inject({ method: "PATCH", url: `/api/players/${id}`, headers: player, payload: { heightIn: 75, weightLb: null } });
    expect(own.json().player).toMatchObject({ heightIn: 75, weightLb: null });
    const other = (await db.execute(sql`select id from players where id <> ${id} limit 1`)).rows[0]!.id as string;
    expect((await app.inject({ method: "PATCH", url: `/api/players/${other}`, headers: player, payload: { heightIn: 80 } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PATCH", url: `/api/players/${id}`, headers: coach, payload: { heightIn: 20 } })).statusCode).toBe(400);
  });
});

describe("biomechanics analyses", () => {
  it("saves, lists, adjusts and keeps them staff-only", async () => {
    const { encodeTrack, POSE_POINTS } = await import("@diamond/shared");
    const coach = await login("coach@example.com");
    const player = await login("player@example.com");
    const playerId = (await app.inject({ method: "GET", url: "/api/auth/me", headers: player })).json().playerIds[0] as string;
    const frames = 12;
    const track = encodeTrack({
      times: Array.from({ length: frames }, (_, i) => i * (1000 / 240)),
      aspect: 16 / 9,
      img: Array.from({ length: frames }, () => POSE_POINTS.map(() => ({ x: 0.5, y: 0.5 }))),
      world: Array.from({ length: frames }, () => POSE_POINTS.map(() => ({ x: 0, y: 0, z: 0 }))),
    });
    const body = { playerId, movement: "pitch", side: "R", recordedOn: "2026-12-04", fps: 240, track, events: { legLift: 1, footPlant: 6, release: 9 }, metrics: { strideLengthPct: 82.4, separationFP: 41 } };
    const made = await app.inject({ method: "POST", url: "/api/biomech", headers: coach, payload: body });
    expect(made.statusCode, made.body).toBe(200);
    const id = made.json().id as string;

    const list = (await app.inject({ method: "GET", url: `/api/biomech?playerId=${playerId}`, headers: coach })).json();
    expect(list.analyses[0]).toMatchObject({ id, movement: "pitch", metrics: { strideLengthPct: 82.4 } });
    expect(list.analyses[0].track).toBeUndefined();
    const one = (await app.inject({ method: "GET", url: `/api/biomech/${id}`, headers: coach })).json();
    expect(one.analysis.track.times).toHaveLength(frames);

    const moved = await app.inject({ method: "PATCH", url: `/api/biomech/${id}`, headers: coach, payload: { events: { legLift: 1, footPlant: 7, release: 9 }, metrics: { strideLengthPct: 83 } } });
    expect(moved.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/api/biomech/${id}`, headers: coach })).json().analysis.events.footPlant).toBe(7);

    expect((await app.inject({ method: "PATCH", url: `/api/biomech/${id}`, headers: coach, payload: { events: { contact: 3 } } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: `/api/biomech/${id}`, headers: coach, payload: { events: { release: 40 } } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/biomech", headers: coach, payload: { ...body, track: { ...track, data: "!!" } } })).statusCode).toBe(400);
    // Development data: not for players or parents.
    expect((await app.inject({ method: "GET", url: `/api/biomech/${id}`, headers: player })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/biomech", headers: player, payload: body })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: `/api/biomech/${id}`, headers: coach })).statusCode).toBe(200);
  });
});
