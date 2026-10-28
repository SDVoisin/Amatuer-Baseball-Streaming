/**
 * Sample data for development and demos: a league, four teams with rosters, accounts for every
 * role, a schedule, and one fully logged game. With --video, also generates a demo video with the
 * game clock burned in (so you can see clips land on the right moment) and queues it for processing.
 *
 *   pnpm db:seed            # data only
 *   pnpm db:seed --video    # data + demo video (needs ffmpeg)
 *
 * All names are invented.
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { sql } from "drizzle-orm";
import {
  type LogEntry,
  type Lineups,
  type PaOutcome,
  type PitchResult,
  type Position,
  replayGame,
} from "@diamond/shared";
import { hashPassword } from "../auth.js";
import { enqueue } from "../jobs.js";
import { rebuildGame } from "../services/rebuild.js";
import { fontFile } from "../video/ffmpeg.js";
import { ensureDir, paths } from "../video/storage.js";
import { type Db, createDb, schema as s } from "./client.js";

const FIRST = ["Liam", "Noah", "Owen", "Mateo", "Ethan", "Lucas", "Caleb", "Jaden", "Marcus", "Theo", "Rafael", "Kai", "Dylan", "Evan", "Isaac", "Julian", "Nico", "Adrian", "Gabe", "Tyler", "Malik", "Jonah", "Sam", "Diego", "Aiden", "Cole", "Felix", "Ravi", "Hugo", "Luca", "Emmett", "Wes", "Andre", "Kenji", "Brody", "Xavier", "Simon", "Declan", "Mason", "Leo", "Omar", "Quinn", "Reid", "Tomas", "Victor", "Zane", "Ben", "Charlie", "Dante", "Elias", "Finn", "Grant"];
const LAST = ["Alvarez", "Bennett", "Chen", "Dubois", "Evans", "Fraser", "Garcia", "Hughes", "Ibrahim", "Jensen", "Kowalski", "Laurent", "Mendes", "Nakamura", "O'Brien", "Patel", "Quinn", "Rossi", "Singh", "Tremblay", "Usman", "Vargas", "Walsh", "Yamada", "Zhang", "Bouchard", "Costa", "Diaz", "Fischer", "Gagnon", "Herrera", "Kim", "Lopez", "MacLeod", "Novak", "Okafor", "Pereira", "Reyes", "Silva", "Thompson", "Wong", "Young", "Abbott", "Barnes", "Cruz", "Dawson", "Ellis", "Foster", "Gill", "Hayes", "Ivanov", "Joshi"];

/** Small seeded RNG so the demo game is the same every time. */
function rng(seed: number) {
  let t = seed;
  return () => {
    t = (t + 0x6d2b79f5) | 0;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(r: () => number, items: readonly (readonly [T, number])[]): T {
  const total = items.reduce((a, [, w]) => a + w, 0);
  let x = r() * total;
  for (const [v, w] of items) {
    x -= w;
    if (x <= 0) return v;
  }
  return items[items.length - 1]![0];
}

interface SimPitch {
  entry: LogEntry;
  detail: Partial<typeof s.logEntries.$inferInsert>;
}

/** Simulate a plausible game log, validating every step with the real engine. */
function simulateGame(lineups: Lineups, innings: number, seed: number, fieldersByTeam: { away: Record<string, string>; home: Record<string, string> }) {
  const r = rng(seed);
  const log: LogEntry[] = [];
  const details = new Map<string, Partial<typeof s.logEntries.$inferInsert>>();
  let clock = 30_000;
  let n = 0;
  const nextId = () => crypto.randomUUID();

  const pitchTypes = [["fastball", 55], ["slider", 18], ["curveball", 12], ["changeup", 15]] as const;
  const veloFor: Record<string, [number, number]> = { fastball: [78, 88], slider: [70, 77], curveball: [64, 72], changeup: [70, 78] };

  for (;;) {
    const st = replayGame(lineups, log).state;
    if (st.inning > innings) break;
    if (++n > 2000) break;
    const pitchType = pick(r, pitchTypes);
    const [lo, hi] = veloFor[pitchType]!;
    const velo = Math.round((lo + r() * (hi - lo)) * 10) / 10;
    const zoneX = Math.round((r() * 2.6 - 1.3) * 100) / 100;
    const zoneY = Math.round((r() * 1.6 - 0.3) * 100) / 100;
    const inZone = Math.abs(zoneX) <= 1 && zoneY >= 0 && zoneY <= 1;

    let result: PitchResult;
    if (r() < 0.01) result = "hit_by_pitch";
    else if (inZone) result = pick(r, [["called_strike", 22], ["swinging_strike", 12], ["foul", 28], ["in_play", 38]] as const);
    else result = pick(r, [["ball", 70], ["swinging_strike", 14], ["foul", 10], ["in_play", 6]] as const);

    const id = nextId();
    const entry: LogEntry & { kind: "pitch" } = { kind: "pitch", id, result };
    const detail: Partial<typeof s.logEntries.$inferInsert> = { pitchType, velocityMph: velo, zoneX, zoneY, videoTimeMs: clock };

    if (result === "in_play") {
      const on1 = Boolean(st.bases[1]);
      const on3 = Boolean(st.bases[3]);
      const anyOn = Boolean(st.bases[1] || st.bases[2] || st.bases[3]);
      const options: [PaOutcome, number][] = [
        ["single", 16], ["double", 5], ["triple", 1], ["home_run", 2],
        ["groundout", 24], ["flyout", 18], ["lineout", 7], ["popout", 6], ["reached_on_error", 2],
      ];
      if (anyOn) options.push(["fielders_choice", 4]);
      if (on1 && st.outs < 2) options.push(["double_play", 5]);
      if (on3 && st.outs < 2) options.push(["sac_fly", 4]);
      const outcome = pick(r, options);
      entry.outcome = outcome;
      const bbt =
        outcome === "groundout" || outcome === "double_play" || outcome === "fielders_choice"
          ? "ground_ball"
          : outcome === "flyout" || outcome === "sac_fly" || outcome === "home_run"
            ? "fly_ball"
            : outcome === "popout"
              ? "popup"
              : outcome === "lineout"
                ? "line_drive"
                : pick(r, [["ground_ball", 45], ["line_drive", 35], ["fly_ball", 20]] as const);
      detail.battedBallType = bbt;
      const angle = Math.round(r() * 90 - 45);
      detail.sprayAngle = angle;
      detail.sprayDistanceFt =
        outcome === "home_run" ? 330 + Math.round(r() * 60)
        : bbt === "ground_ball" ? 60 + Math.round(r() * 70)
        : bbt === "popup" ? 60 + Math.round(r() * 80)
        : 150 + Math.round(r() * 180);
      // Fielder by spray direction.
      const side = st.half === "top" ? "home" : "away";
      const pos: Position =
        bbt === "ground_ball" ? (angle < -22 ? "3B" : angle < 0 ? "SS" : angle < 22 ? "2B" : "1B")
        : angle < -15 ? "LF" : angle <= 15 ? "CF" : "RF";
      const fielder = fieldersByTeam[side][pos];
      if (fielder) detail.fielderIds = [fielder];
      detail.playEndMs = clock + 7000;
      clock += 25_000;
    } else {
      clock += 14_000 + Math.round(r() * 8000);
    }
    log.push(entry);
    details.set(id, detail);

    // An occasional stolen base attempt between pitches.
    const after = replayGame(lineups, log).state;
    if (after.bases[1] && !after.bases[2] && after.outs < 2 && r() < 0.12) {
      const safe = r() < 0.7;
      const ev: LogEntry = {
        kind: "event",
        id: nextId(),
        type: safe ? "stolen_base" : "caught_stealing",
        moves: [{ from: 1, to: safe ? 2 : "out" }],
      };
      log.push(ev);
      details.set(ev.id, { videoTimeMs: clock - 9000 });
    }
  }
  return { log, details, durationMs: clock + 30_000 };
}

function runFfmpeg(args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const p = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err = (err + d).slice(-3000)));
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err))));
  });
}

async function clear(db: Db) {
  await db.execute(sql`truncate table leagues, users, players, jobs restart identity cascade`);
}

export async function seed(db: Db, opts: { video?: boolean; innings?: number } = {}) {
  await clear(db);
  const password = await hashPassword("diamond123");

  const [league] = await db.insert(s.leagues).values({ name: "Metro Amateur Baseball League" }).returning();
  const [season] = await db
    .insert(s.seasons)
    .values({
      leagueId: league!.id,
      name: "2026 Season",
      year: 2026,
      inningsPerGame: 7,
      pitchRules: [
        { maxAge: 14, dailyMax: 85, restDays: [{ minPitches: 66, days: 4 }, { minPitches: 51, days: 3 }, { minPitches: 36, days: 2 }, { minPitches: 21, days: 1 }] },
        { maxAge: 18, dailyMax: 105, restDays: [{ minPitches: 76, days: 4 }, { minPitches: 61, days: 3 }, { minPitches: 46, days: 2 }, { minPitches: 31, days: 1 }] },
      ],
    })
    .returning();
  const fieldRows = await db
    .insert(s.fields)
    .values([
      { leagueId: league!.id, name: "Riverside Park Diamond 1", address: "100 Riverside Dr", notes: "CF camera on the scoreboard tower; high-home on the press box. Cell upload ~22 Mbps." },
      { leagueId: league!.id, name: "Lakeview Stadium", address: "45 Lakeview Ave", notes: "Venue Wi-Fi in the press box." },
    ])
    .returning();

  const teamDefs = [
    { name: "Riverside Hawks", shortName: "RIV", color: "#1f6feb" },
    { name: "Lakeview Mariners", shortName: "LAK", color: "#0e7a6f" },
    { name: "Northside Foxes", shortName: "NOR", color: "#c2410c" },
    { name: "Eastend Royals", shortName: "EAS", color: "#7c3aed" },
  ];
  const teams = await db.insert(s.teams).values(teamDefs.map((t) => ({ ...t, seasonId: season!.id }))).returning();

  const r = rng(42);
  const positions: Position[] = ["C", "1B", "2B", "SS", "3B", "LF", "CF", "RF", "P", "P", "P", "C", "2B"];
  const rosters = new Map<string, { id: string; position: Position }[]>();
  let nameIdx = 0;
  for (const team of teams) {
    const list: { id: string; position: Position }[] = [];
    for (let i = 0; i < positions.length; i++) {
      const first = FIRST[nameIdx % FIRST.length]!;
      const last = LAST[(nameIdx * 7) % LAST.length]!;
      nameIdx++;
      const pos = positions[i]!;
      // Lefty throwers only where it's realistic (no left-handed catchers or middle infielders).
      const throwsL = ["P", "1B", "LF", "CF", "RF"].includes(pos) && r() < 0.25;
      const [p] = await db
        .insert(s.players)
        .values({
          firstName: first,
          lastName: last,
          birthDate: `${2008 + Math.floor(r() * 3)}-${String(1 + Math.floor(r() * 12)).padStart(2, "0")}-${String(1 + Math.floor(r() * 27)).padStart(2, "0")}`,
          bats: r() < 0.25 ? "L" : r() < 0.08 ? "S" : "R",
          throws: throwsL ? "L" : "R",
          primaryPosition: pos,
          positions: [pos],
          gradYear: 2026 + Math.floor(r() * 3),
          heightIn: 66 + Math.floor(r() * 9),
          weightLb: 145 + Math.floor(r() * 50),
          school: `${team.name.split(" ")[0]} Secondary School`,
          hometown: team.name.split(" ")[0],
          consentStatus: "granted",
          consentAt: new Date(),
          consentVersion: "2026-10",
          externalShareApproved: i < 4,
        })
        .returning();
      await db.insert(s.rosterEntries).values({ teamId: team.id, playerId: p!.id, jerseyNumber: String(2 + ((i * 3 + nameIdx) % 48)) });
      list.push({ id: p!.id, position: pos });
    }
    rosters.set(team.id, list);
  }

  // Accounts for every role. Password for all: diamond123
  const hawks = teams[0]!;
  const hawksPlayers = rosters.get(hawks.id)!;
  const users = await db
    .insert(s.users)
    .values([
      { email: "admin@example.com", name: "League Admin", role: "admin", passwordHash: password },
      { email: "operator@example.com", name: "Video Operator", role: "operator", passwordHash: password },
      { email: "coach@example.com", name: "Coach Rivera", role: "coach", passwordHash: password },
      { email: "player@example.com", name: "Hawks Player", role: "player", passwordHash: password },
      { email: "parent@example.com", name: "Hawks Parent", role: "parent", passwordHash: password },
    ])
    .returning();
  const byEmail = Object.fromEntries(users.map((u) => [u.email, u]));
  await db.insert(s.userTeams).values({ userId: byEmail["coach@example.com"]!.id, teamId: hawks.id });

  // Schedule: a round of games; the first one is fully logged.
  const lineupFor = (teamId: string) => {
    const list = rosters.get(teamId)!;
    const batters = list.filter((p) => p.position !== "P").slice(0, 8);
    const pitchers = list.filter((p) => p.position === "P");
    return {
      order: [...batters.map((b) => ({ playerId: b.id, position: b.position })), { playerId: list.find((p) => p.position === "C" && !batters.includes(p))?.id ?? batters[0]!.id, position: "DH" as Position }],
      pitcherId: pitchers[0]!.id,
    };
  };
  const now = Date.now();
  const games = [];
  const pairs: [number, number, number][] = [[0, 1, -6], [2, 3, -6], [1, 2, -3], [3, 0, -3], [0, 2, 2], [1, 3, 2]];
  for (const [a, h, dayOffset] of pairs) {
    const [g] = await db
      .insert(s.games)
      .values({
        seasonId: season!.id,
        fieldId: fieldRows[(a + h) % 2]!.id,
        scheduledAt: new Date(now + dayOffset * 86400_000),
        awayTeamId: teams[a]!.id,
        homeTeamId: teams[h]!.id,
        status: "scheduled",
      })
      .returning();
    games.push(g!);
  }

  const demo = games[0]!;
  const away = lineupFor(demo.awayTeamId);
  const home = lineupFor(demo.homeTeamId);
  const lineups: Lineups = { away: away.order, home: home.order, awayPitcherId: away.pitcherId, homePitcherId: home.pitcherId };
  const fielders = (order: { playerId: string; position: Position }[], pitcherId: string) =>
    Object.fromEntries([...order.filter((o) => o.position !== "DH").map((o) => [o.position, o.playerId]), ["P", pitcherId]]);
  const sim = simulateGame(lineups, opts.innings ?? 5, 7, { away: fielders(away.order, away.pitcherId), home: fielders(home.order, home.pitcherId) });
  await db.update(s.games).set({ lineups, status: "ready" }).where(sql`id = ${demo.id}`);
  let seq = 0;
  for (const e of sim.log) {
    const d = sim.details.get(e.id) ?? {};
    await db.insert(s.logEntries).values({
      id: e.id,
      gameId: demo.id,
      seq: ++seq,
      kind: e.kind,
      type: e.kind === "pitch" ? e.result : e.kind === "event" ? e.type : "pa_result",
      outcome: e.kind !== "event" ? (e.outcome ?? null) : null,
      moves: e.moves ?? null,
      createdBy: byEmail["operator@example.com"]!.id,
      ...d,
    });
  }
  const { error } = await rebuildGame(db, demo.id);
  if (error) throw new Error(`Demo game log did not replay: ${error}`);

  // Feature the Hawks hitter who had the best day: the demo player/parent accounts belong to them,
  // and their at-bats make up the sample recruiting reel.
  const best = await db.execute(sql`
    select player_id as id from player_game_batting
    where game_id = ${demo.id} and team_id = ${hawks.id}
    order by (line->>'H')::int desc, (line->>'BB')::int desc, (line->>'PA')::int desc limit 1`);
  const featured = (best.rows[0] as { id: string } | undefined)?.id ?? hawksPlayers[3]!.id;
  await db.update(s.players).set({ externalShareApproved: true }).where(sql`id = ${featured}`);
  await db.insert(s.userPlayers).values([
    { userId: byEmail["player@example.com"]!.id, playerId: featured, relation: "self" },
    { userId: byEmail["parent@example.com"]!.id, playerId: featured, relation: "guardian" },
  ]);
  const paClips = await db.execute(sql`
    select c.id from clips c join clip_players cp on cp.clip_id = c.id
    where c.game_id = ${demo.id} and c.kind = 'plate_appearance' and cp.player_id = ${featured} and cp.role = 'batter'
    order by c.start_ms`);
  const [reel] = await db
    .insert(s.playlists)
    .values({ ownerId: byEmail["coach@example.com"]!.id, title: "2026 at-bats", kind: "reel", playerId: featured, visibility: "team" })
    .returning();
  const ids = (paClips.rows as { id: string }[]).map((x) => x.id);
  if (ids.length) await db.insert(s.playlistItems).values(ids.map((clipId, i) => ({ playlistId: reel!.id, clipId, position: i + 1 })));

  await db.insert(s.devMetrics).values([
    { playerId: featured, measuredOn: "2026-03-15", metric: "Exit velocity", value: 82, unit: "mph", source: "Pocket radar" },
    { playerId: featured, measuredOn: "2026-06-15", metric: "Exit velocity", value: 86, unit: "mph", source: "Pocket radar" },
    { playerId: featured, measuredOn: "2026-09-15", metric: "Exit velocity", value: 89, unit: "mph", source: "Pocket radar" },
    { playerId: featured, measuredOn: "2026-03-15", metric: "60-yard dash", value: 7.45, unit: "s", source: "Laser timer" },
    { playerId: featured, measuredOn: "2026-09-15", metric: "60-yard dash", value: 7.18, unit: "s", source: "Laser timer" },
  ]);

  let videoAssetId: string | null = null;
  if (opts.video) {
    // Demo "CF camera" file: a test pattern with the game clock burned in, matching the log's timestamps.
    const [asset] = await db
      .insert(s.videoAssets)
      .values({ gameId: demo.id, angle: "cf", originalFilename: "demo-cf.mp4", offsetMs: 0, status: "uploaded" })
      .returning();
    const master = paths.master(asset!.id, "demo-cf.mp4");
    await ensureDir(paths.assetDir(asset!.id));
    const font = fontFile();
    const durationSec = Math.ceil(sim.durationMs / 1000);
    console.log(`Generating a ${Math.round(durationSec / 60)}-minute demo video…`);
    await runFfmpeg([
      "-y",
      "-f", "lavfi", "-i", `testsrc2=size=960x540:rate=15`,
      "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000",
      "-t", String(durationSec),
      ...(font
        ? ["-vf", `drawtext=fontfile='${font}':text='GAME CLOCK %{pts\\:hms}':fontsize=44:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=14:x=(w-text_w)/2:y=h-90`]
        : []),
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "64k",
      master,
    ]);
    const size = (await fs.stat(master)).size;
    await db.update(s.videoAssets).set({ sizeBytes: size, receivedBytes: size }).where(sql`id = ${asset!.id}`);
    await enqueue(db, "transcode_asset", { assetId: asset!.id });
    videoAssetId = asset!.id;
  }

  return { leagueId: league!.id, seasonId: season!.id, demoGameId: demo.id, featuredPlayerId: featured, videoAssetId, entries: sim.log.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { db, pool } = createDb();
  const video = process.argv.includes("--video");
  seed(db, { video })
    .then((r) => {
      console.log("Seeded:", r);
      console.log("Sign in with admin@example.com / operator@ / coach@ / player@ / parent@example.com — password diamond123");
      if (video) console.log("Start the API (pnpm dev) and the demo video will be processed by the worker.");
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
