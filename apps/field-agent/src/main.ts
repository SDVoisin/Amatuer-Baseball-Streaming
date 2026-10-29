/**
 * Diamond Insights field server. Runs on the PC at a ballpark.
 *
 *   DIAMOND_URL=https://league.example.com FIELD_TOKEN=fs_… pnpm --filter @diamond/field-agent start
 *
 * Optional: DATA_DIR (local recordings, default ./field-data), REPLAY_PORT (default 8090),
 * FFMPEG_PATH, FONT_FILE.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type FieldCommand, type FieldServerStatus, type LiveState, ffmpegInputArgs } from "@diamond/shared";
import { Api } from "./api.js";
import { ffmpegInfo, run } from "./ffmpeg.js";
import { type Camera, Production, type ScheduledGame } from "./production.js";
import { startReplayServer } from "./replay.js";
import { Uploader } from "./uploader.js";

const VERSION = "0.2.0";
const apiUrl = (process.env.DIAMOND_URL ?? "http://localhost:4000").replace(/\/+$/, "");
const token = process.env.FIELD_TOKEN;
const dataDir = path.resolve(process.env.DATA_DIR ?? "./field-data");
const replayPort = Number(process.env.REPLAY_PORT ?? 8090);

const log = (msg: string) => console.log(`${new Date().toISOString()}  ${msg}`);

if (!token) {
  console.error("Set FIELD_TOKEN to the token shown when this field server was added in Diamond Insights (Fields page).");
  process.exit(1);
}

interface ScheduleGame extends ScheduledGame {
  status: string;
  live: LiveState;
}

class Agent {
  api = new Api(apiUrl, token!);
  uploader = new Uploader(this.api, dataDir, log);
  cameras: Camera[] = [];
  schedule: ScheduleGame[] = [];
  production: Production | null = null;
  ffmpeg = { version: null as string | null, zmq: false };
  uploadKbps: number | null = null;
  uploadTestedAt: string | null = null;
  idleHealth: FieldServerStatus["cameras"] = {};
  stopping = false;

  async boot() {
    await fs.mkdir(dataDir, { recursive: true });
    this.ffmpeg = await ffmpegInfo();
    if (!this.ffmpeg.version) throw new Error("FFmpeg isn't installed or isn't on the PATH (set FFMPEG_PATH)");
    log(`FFmpeg ${this.ffmpeg.version}; seamless switching ${this.ffmpeg.zmq ? "available" : "NOT available (switching restarts the stream)"}`);
    const sync = await this.api.syncClock();
    log(`Connected to ${apiUrl} (clock offset ${Math.round(sync.offset)} ms, round trip ${sync.rtt} ms)`);
    await this.refreshConfig();
    await this.uploader.load();
    void this.uploader.work();
    startReplayServer(
      replayPort,
      () => {
        const src = this.production?.replaySources();
        return { gameTitle: this.production?.game.title ?? null, program: src?.program ?? null, cameras: src?.cameras ?? [] };
      },
      () => (this.production?.startedAt ? this.api.serverNow() - this.production.startedAt : null),
      log,
    );
    void this.heartbeatLoop();
    this.every(30_000, () => this.checkSchedule());
    this.every(15_000, () => this.idleSnapshots());
    this.every(10 * 60_000, async () => void (await this.api.syncClock()));
    void this.networkTest();
  }

  private every(ms: number, fn: () => Promise<void>) {
    const tick = async () => {
      if (this.stopping) return;
      try {
        await fn();
      } catch (e) {
        log(`Background task failed: ${(e as Error).message}`);
      }
      setTimeout(tick, ms);
    };
    setTimeout(tick, 1000);
  }

  async refreshConfig() {
    const cfg = await this.api.json<{ field: { name: string }; cameras: Camera[] }>("GET", "/api/field/config");
    this.cameras = cfg.cameras;
    const sched = await this.api.json<{ games: ScheduleGame[] }>("GET", "/api/field/schedule");
    this.schedule = sched.games;
    log(`${cfg.field.name}: ${this.cameras.length} camera(s), ${this.schedule.length} game(s) in the next day`);
  }

  async status(): Promise<FieldServerStatus> {
    let diskFreeGb: number | null = null;
    try {
      const st = await fs.statfs(dataDir);
      diskFreeGb = Math.round(((st.bavail * st.bsize) / 1e9) * 10) / 10;
    } catch {
      /* not supported on this OS */
    }
    const lan = Object.values(os.networkInterfaces())
      .flat()
      .filter((i): i is os.NetworkInterfaceInfo => Boolean(i && i.family === "IPv4" && !i.internal))
      .map((i) => i.address);
    return {
      agentVersion: VERSION,
      hostname: os.hostname(),
      ffmpegVersion: this.ffmpeg.version,
      seamlessSwitching: this.ffmpeg.zmq,
      diskFreeGb,
      loadAvg: Math.round(os.loadavg()[0]! * 100) / 100,
      uploadKbps: this.uploadKbps,
      uploadTestedAt: this.uploadTestedAt,
      lanAddresses: lan,
      replayPort,
      recordingGameId: this.production?.game.id ?? null,
      cameras: this.production ? this.production.health() : this.idleHealth,
    };
  }

  private async heartbeat(waitSec: number) {
    const p = this.production;
    const uploadGame = this.uploader.gamesWithUploads()[0];
    const live = p
      ? {
          gameId: p.game.id,
          destinations: p.destinations,
          uploads: this.uploader.progress(p.game.id),
          programCameraId: p.programCameraId,
          switchCommandId: p.switchCommandId,
        }
      : uploadGame
        ? { gameId: uploadGame, uploads: this.uploader.progress(uploadGame) }
        : null;
    const res = await this.api.json<{ commands: FieldCommand[] }>("POST", "/api/field/heartbeat", { status: await this.status(), live, waitSec });
    for (const cmd of res.commands) {
      // The platform hands a command over again if it hasn't heard back yet; run each one once.
      if (this.handled.has(cmd.id)) continue;
      this.handled.add(cmd.id);
      if (this.handled.size > 500) this.handled.delete(this.handled.values().next().value!);
      void this.handle(cmd);
    }
  }

  private handled = new Set<string>();

  /** Report now, without waiting for the next heartbeat (e.g. a stream destination just dropped). */
  private reportSoon = debounce(() => void this.heartbeat(0).catch(() => {}), 500);

  async heartbeatLoop() {
    while (!this.stopping) {
      try {
        await this.heartbeat(20);
      } catch (e) {
        log(`Can't reach the platform: ${(e as Error).message}. Recording continues; retrying.`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  async handle(cmd: FieldCommand) {
    log(`Command: ${cmd.type} ${JSON.stringify(cmd.payload)}`);
    const reply = (ok: boolean, result?: unknown) =>
      this.api.json("POST", `/api/field/commands/${cmd.id}/result`, { ok, result }).catch(() => {});
    try {
      switch (cmd.type) {
        case "start":
          await this.startGame(cmd.gameId!);
          break;
        case "stop":
          await this.stopGame("stopped from the control room");
          break;
        case "switch_program": {
          const p = this.requireProduction(cmd.gameId);
          try {
            await p.switchTo(String(cmd.payload.cameraId));
          } finally {
            // Whether or not it worked, programCameraId now reflects this switch.
            p.switchCommandId = cmd.id;
          }
          break;
        }
        case "set_overlay":
          if (this.production) await this.production.setOverlay(Boolean(cmd.payload.visible));
          break;
        case "set_gain":
          await this.requireProduction(cmd.gameId).setGain(Number(cmd.payload.db));
          break;
        case "network_test":
          await this.networkTest();
          break;
        case "refresh":
          await this.refreshConfig();
          break;
      }
      await reply(true);
    } catch (e) {
      log(`${cmd.type} failed: ${(e as Error).message}`);
      await reply(false, { error: (e as Error).message });
    }
  }

  requireProduction(gameId: string | null) {
    if (!this.production || (gameId && this.production.game.id !== gameId)) throw new Error("This game isn't recording here");
    return this.production;
  }

  async startGame(gameId: string) {
    if (this.production) {
      if (this.production.game.id === gameId) return;
      throw new Error(`Already recording ${this.production.game.title}`);
    }
    await this.refreshConfig();
    const game = this.schedule.find((g) => g.id === gameId);
    if (!game) throw new Error("That game isn't on this field's schedule for today");
    const want = game.recording.cameraIds;
    const cams = this.cameras.filter((c) => !want.length || want.includes(c.id));
    const prod = new Production(this.api, game, cams, dataDir, this.ffmpeg.zmq, log);
    prod.onChange = () => this.reportSoon();
    this.production = prod;
    try {
      await prod.start();
    } catch (e) {
      log(`Couldn't start: ${(e as Error).message}`);
      prod.error = (e as Error).message;
      await prod.stop("failed to start");
      this.production = null;
      throw e;
    }
  }

  async stopGame(reason: string) {
    const prod = this.production;
    if (!prod) return;
    await prod.stop(reason);
    this.production = null;
    await this.uploader.enqueue(prod.game.id, prod.recordings());
  }

  /** Auto start before scheduled games and auto stop runaway recordings. */
  async checkSchedule() {
    await this.refreshConfig();
    const now = this.api.serverNow();
    const p = this.production;
    if (p?.startedAt && now > p.startedAt + p.game.recording.maxDurationMin * 60_000) {
      await this.stopGame("reached the maximum recording length");
      return;
    }
    if (p) return;
    for (const g of this.schedule) {
      const at = Date.parse(g.scheduledAt);
      const rec = g.recording;
      const inWindow = now >= at - rec.startLeadMin * 60_000 && now < at + rec.maxDurationMin * 60_000;
      if (rec.autoStart && inWindow && g.live.status === "idle" && g.status !== "final") {
        log(`Auto-starting ${g.title}`);
        await this.startGame(g.id).catch(() => {});
        return;
      }
    }
  }

  /** Before the game: a fresh picture from each camera every 15 s so the control room can check them. */
  async idleSnapshots() {
    if (this.production) return;
    const out: FieldServerStatus["cameras"] = {};
    for (const cam of this.cameras) {
      const file = path.join(dataDir, `idle_${cam.id}.jpg`);
      const input = ffmpegInputArgs(cam.inputUrl, { resolution: "640x360" });
      const r = await run(["-hide_banner", "-y", ...input, "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "6", file], 15_000);
      const online = r.code === 0;
      out[cam.id] = {
        online,
        levelDb: null,
        peakDb: null,
        fps: null,
        lastFrameAt: online ? new Date().toISOString() : null,
        ...(!online && { error: r.stderr.split("\n").filter(Boolean).slice(-1)[0]?.slice(0, 200) ?? "No picture" }),
      };
      if (online) await this.api.putBytes(`/api/field/cameras/${cam.id}/snapshot`, file).catch(() => {});
    }
    this.idleHealth = out;
  }

  async networkTest() {
    try {
      this.uploadKbps = await this.api.speedTest();
      this.uploadTestedAt = new Date().toISOString();
      log(`Upload speed: ${(this.uploadKbps / 1000).toFixed(1)} Mbps`);
    } catch (e) {
      log(`Network test failed: ${(e as Error).message}`);
    }
  }

  async shutdown() {
    this.stopping = true;
    await this.stopGame("field server shutting down");
    process.exit(0);
  }
}

const agent = new Agent();
process.on("SIGINT", () => void agent.shutdown());
process.on("SIGTERM", () => void agent.shutdown());
agent.boot().catch((e) => {
  console.error(`Field server couldn't start: ${(e as Error).message}`);
  process.exit(1);
});

function debounce(fn: () => void, ms: number) {
  let t: NodeJS.Timeout | null = null;
  return () => {
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      t = null;
      fn();
    }, ms);
  };
}
