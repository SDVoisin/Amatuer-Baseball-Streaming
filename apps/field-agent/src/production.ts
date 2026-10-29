/**
 * One recorded game at the field.
 *
 *   camera ─► FFmpeg (one encode) ─┬─► local HLS (full recording + instant replay on the LAN)
 *                                  └─► UDP to the program mixer
 *   program mixer (FFmpeg): picks a camera (switchable live over ZeroMQ), burns in the score bug,
 *   sets audio gain ─┬─► local HLS ─► pushed to the platform segment by segment (live viewing,
 *                    │                live tagging and clips while the game is on)
 *                    └─► UDP ─► one relay per destination ─► RTMP/SRT to YouTube, Facebook, …
 *                                   (a relay that drops reconnects on its own; the recording is unaffected)
 *
 * Game clock 0 = when the program feed's first frame was captured (in platform server time).
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  type Destination,
  type LiveGameState,
  type RecordingConfig,
  ffmpegInputArgs,
  scoreBugLines,
} from "@diamond/shared";
import type { Api } from "./api.js";
import { type LongRunning, buildEventPlaylist, firstFramePts, fontFile, fq, parseVolume, playlistSegments, run, spawnLong } from "./ffmpeg.js";
import { zmqRequest } from "./zmq.js";

export interface Camera {
  id: string;
  name: string;
  angle: string;
  inputUrl: string;
  audioSource: boolean;
}

export interface ScheduledGame {
  id: string;
  title: string;
  scheduledAt: string;
  recording: RecordingConfig;
}

interface CameraRun {
  cam: Camera;
  index: number;
  dir: string;
  udpPort: number;
  ff: LongRunning;
  hasAudio: boolean;
  /** Server time this camera's first frame was captured. */
  startedAt: number | null;
  /** Timestamp (s) of that first frame in the camera's own output. */
  pts0: number;
  fps: number | null;
  error: string | null;
  levelDb: number | null;
  peakDb: number | null;
}

export interface CameraRecording {
  cameraId: string;
  name: string;
  angle: string;
  dir: string;
  /** Where this camera's recording starts on the game clock. */
  offsetMs: number;
  startedAt: number;
}

const BASE_UDP = 21000;
const RELAY_UDP = 21500;
const ZMQ_VIDEO = 5555;
const ZMQ_AUDIO = 5556;

const waitFor = async (check: () => Promise<boolean> | boolean, timeoutMs: number, everyMs = 250) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, everyMs));
  }
  return false;
};

async function readSegments(dir: string) {
  try {
    return playlistSegments(await fs.readFile(path.join(dir, "index.m3u8"), "utf8"));
  } catch {
    return [];
  }
}

/**
 * The program mixer's camera picker. With several cameras and a ZeroMQ build it's a live switch
 * (streamselect, which needs at least two inputs); with one camera, or no ZeroMQ, it's that camera.
 */
export function videoSelectChain(cameras: number, selectIndex: number, seamless: boolean): string {
  if (seamless && cameras > 1) {
    const inputs = Array.from({ length: cameras }, (_, i) => `[v${i}]`).join("");
    return `${inputs}streamselect@sel=inputs=${cameras}:map=${selectIndex},zmq=bind_address='tcp\\://127.0.0.1\\:${ZMQ_VIDEO}'`;
  }
  return `[v${selectIndex}]null`;
}

/** A plain-language reason a stream destination dropped, from the relay's FFmpeg log. */
export function relayFailure(log: string): string {
  const l = log.toLowerCase();
  if (/connection refused/.test(l)) return "The destination refused the connection (is the stream set up there, and the address right?).";
  if (/server returned 4\d\d|unauthorized|forbidden|403|401/.test(l)) return "The destination turned the stream away (check the stream key).";
  if (/name or service not known|failed to resolve|could not resolve/.test(l)) return "Can't find the destination's address (check the URL and the internet connection).";
  if (/timed out|timeout/.test(l)) return "The connection to the destination timed out.";
  if (/broken pipe|connection reset|end of file|i\/o error|failed to update header/.test(l)) return "The destination closed the connection.";
  return "Stream stopped reaching this destination.";
}

export class Production {
  readonly dir: string;
  private cams: CameraRun[] = [];
  private program: LongRunning | null = null;
  private programDir: string;
  private overlayDir: string;
  private timers: NodeJS.Timeout[] = [];
  private pushed = new Set<string>();
  private pushedList: { file: string; duration: number }[] = [];
  private pushing = false;
  private lastPlaylist = "";
  programAssetId: string | null = null;
  /** Game clock 0, in server time. */
  startedAt: number | null = null;
  /** Capture time of the earliest camera's first frame: the program feed's time base. */
  private baseTime: number | null = null;
  programCameraId: string | null;
  /** The last control-room camera switch handled; reported with programCameraId so the platform knows how fresh it is. */
  switchCommandId: string | null = null;
  overlayVisible = true;
  gainDb = 0;
  status: "starting" | "live" | "stopping" | "stopped" | "error" = "starting";
  error: string | null = null;
  destinations: Record<string, { ok: boolean; message?: string }> = {};
  /** Called when something the control room shows has changed, so it can be reported right away. */
  onChange: () => void = () => {};

  private setDestination(id: string, v: { ok: boolean; message?: string }) {
    const before = this.destinations[id];
    this.destinations[id] = v;
    if (before?.ok !== v.ok) this.onChange();
  }

  constructor(
    private readonly api: Api,
    readonly game: ScheduledGame,
    private readonly cameras: Camera[],
    dataDir: string,
    private readonly seamless: boolean,
    private readonly log: (msg: string) => void,
  ) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.dir = path.join(dataDir, "games", game.id, stamp);
    this.programDir = path.join(this.dir, "program");
    this.overlayDir = path.join(this.dir, "overlay");
    const rec = game.recording;
    this.programCameraId = rec.programCameraId && cameras.some((c) => c.id === rec.programCameraId) ? rec.programCameraId : (cameras.find((c) => c.angle === "high_home") ?? cameras[0])?.id ?? null;
    this.overlayVisible = rec.overlay;
  }

  private get res() {
    const [w, h] = this.game.recording.resolution.split("x").map(Number) as [number, number];
    return { w, h };
  }

  // ─── Cameras ───────────────────────────────────────────────────────────────

  private startCamera(cam: Camera, index: number): CameraRun {
    const dir = path.join(this.dir, "cameras", cam.id);
    const { w, h } = this.res;
    const kbps = this.game.recording.isoBitrateKbps;
    const input = ffmpegInputArgs(cam.inputUrl, { resolution: `${w}x${h}` });
    const inputs = input.filter((a) => a === "-i").length;
    const font = fontFile();
    const vf = [`fps=30`, `scale=${w}:${h}:force_original_aspect_ratio=decrease`, `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`, "setsar=1"];
    if (cam.inputUrl.startsWith("test:") && font) {
      // Test cameras show their name and the time so switching and sync are easy to check.
      vf.push(`drawtext=fontfile=${fq(font)}:text=${fq(cam.name)}:fontsize=${Math.round(h / 9)}:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=10:x=24:y=24`);
      vf.push(`drawtext=fontfile=${fq(font)}:text='%{localtime}':fontsize=${Math.round(h / 18)}:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=8:x=w-tw-24:y=24`);
    }
    const udp = BASE_UDP + index;
    const run: CameraRun = { cam, index, dir, udpPort: udp, ff: null as never, hasAudio: false, startedAt: null, pts0: 0, fps: null, error: null, levelDb: null, peakDb: null };
    const args = [
      "-hide_banner",
      "-loglevel",
      "info",
      ...input,
      "-map",
      "0:v:0",
      "-map",
      inputs > 1 ? "1:a:0" : "0:a:0?",
      "-vf",
      vf.join(","),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-tune",
      "zerolatency",
      "-b:v",
      `${kbps}k`,
      "-maxrate",
      `${kbps}k`,
      "-bufsize",
      `${kbps * 2}k`,
      "-g",
      "30",
      "-keyint_min",
      "30",
      "-sc_threshold",
      "0",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-f",
      "tee",
      `[f=hls:hls_time=2:hls_playlist_type=event:hls_segment_filename=${path.join(dir, "seg_%05d.ts")}]${path.join(dir, "index.m3u8")}|[f=mpegts:onfail=ignore]udp://127.0.0.1:${udp}?pkt_size=1316`,
    ];
    let seenOutput = false;
    run.ff = spawnLong(args, (line) => {
      if (/^Output #0/.test(line)) seenOutput = true;
      if (!seenOutput && /Stream #\d+:\d+.*Audio:/.test(line)) run.hasAudio = true;
      const fps = line.match(/fps=\s*([\d.]+)/);
      if (fps) run.fps = Number(fps[1]);
    });
    void run.ff.exited.then((code) => {
      if (this.status === "live" || this.status === "starting") {
        run.error = `Camera stopped (FFmpeg exit ${code}): ${run.ff.log().split("\n").filter(Boolean).slice(-2).join(" ")}`;
        this.log(`${cam.name}: ${run.error}`);
      }
    });
    return run;
  }

  // ─── Program mixer ─────────────────────────────────────────────────────────

  private programArgs(live: CameraRun[], selectIndex: number): string[] {
    const { w, h } = this.res;
    const rec = this.game.recording;
    const kbps = rec.programBitrateKbps;
    // Keep each camera's timestamps (-copyts) and shift them onto one shared capture-time base,
    // so the program's timeline is "seconds since the first camera started", whichever camera is on.
    const args = ["-hide_banner", "-loglevel", "info", "-copyts"];
    for (const c of live) {
      args.push("-thread_queue_size", "1024", "-probesize", "500000", "-analyzeduration", "1000000", "-fflags", "+genpts+discardcorrupt");
      args.push("-i", `udp://127.0.0.1:${c.udpPort}?fifo_size=1000000&overrun_nonfatal=1`);
    }
    args.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
    const silent = live.length;

    const font = fontFile();
    const chains: string[] = [];
    const shift = (c: CameraRun) => ((c.startedAt! - this.baseTime!) / 1000 - c.pts0).toFixed(4);
    live.forEach((c, i) => chains.push(`[${i}:v]setpts=PTS+(${shift(c)})/TB,fps=30,scale=${w}:${h},setsar=1[v${i}]`));
    const sel = videoSelectChain(live.length, selectIndex, this.seamless);
    const bug: string[] = [];
    if (rec.overlay && font) {
      const big = Math.round(h / 26);
      const small = Math.round(h / 38);
      const top = rec.overlayPosition !== "bottom";
      const line = (n: number, size: number, y: string) =>
        `drawtext=fontfile=${fq(font)}:textfile=${fq(path.join(this.overlayDir, `l${n}.txt`))}:reload=1:expansion=none:fontsize=${size}:fontcolor=white:box=1:boxcolor=0x173A2C@0.92:boxborderw=${Math.round(size / 3)}:x=${Math.round(w * 0.03)}:y=${y}`;
      // Three stacked lines: score/count/bases, then the batter, then the pitcher.
      const y1 = top ? Math.round(h * 0.04) : Math.round(h * 0.79);
      const y2 = y1 + Math.round(big * 1.65);
      const y3 = y2 + Math.round(small * 1.55);
      const ys = [y1, y2, y3];
      bug.push(line(1, big, String(ys[0])), line(2, small, String(ys[1])), line(3, small, String(ys[2])));
    }
    chains.push(`${sel}${bug.length ? `,${bug.join(",")}` : ""}[vout]`);

    const audioCam = live.find((c) => c.cam.audioSource && c.hasAudio) ?? live.find((c) => c.hasAudio);
    const aIn = audioCam ? `${live.indexOf(audioCam)}:a` : `${silent}:a`;
    chains.push(
      `[${aIn}]asetpts=PTS+(${audioCam ? shift(audioCam) : "0"})/TB,aresample=48000:async=1,volume@gain=volume=${this.gainDb}dB${this.seamless ? `,azmq=bind_address='tcp\\://127.0.0.1\\:${ZMQ_AUDIO}'` : ""}[aout]`,
    );

    // append_list: if the program feed is ever restarted, segment numbering carries on.
    const outs = [`[f=hls:hls_time=2:hls_playlist_type=event:hls_flags=append_list:hls_segment_filename=${path.join(this.programDir, "seg_%05d.ts")}]${path.join(this.programDir, "index.m3u8")}`];
    // Destinations go through local relays (see startRelay), so a dropped connection can reconnect.
    for (const [i] of rec.destinations.filter((x: Destination) => x.enabled).entries()) {
      outs.push(`[f=mpegts:onfail=ignore]udp://127.0.0.1:${RELAY_UDP + i}?pkt_size=1316`);
    }
    args.push(
      "-filter_complex",
      chains.join(";"),
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-tune",
      "zerolatency",
      "-b:v",
      `${kbps}k`,
      "-maxrate",
      `${kbps}k`,
      "-bufsize",
      `${kbps * 2}k`,
      "-g",
      "30",
      "-keyint_min",
      "30",
      "-sc_threshold",
      "0",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-flags",
      "+global_header",
      "-f",
      "tee",
      outs.join("|"),
    );
    return args;
  }

  private startProgram(selectIndex: number) {
    const live = this.cams.filter((c) => !c.error);
    this.program = spawnLong(this.programArgs(live, selectIndex));
    void this.program.exited.then((code) => {
      if (this.status === "live" && !this.restartingProgram) {
        this.error = `Program feed stopped (FFmpeg exit ${code}). ${this.program?.log().split("\n").filter(Boolean).slice(-2).join(" ")}`;
        this.log(this.error);
      }
    });
  }

  private restartingProgram = false;

  // ─── Stream destinations ───────────────────────────────────────────────────

  private relays = new Map<string, LongRunning>();

  /**
   * Copy the program feed (no re-encode) to one destination. If the destination drops or refuses
   * the stream, wait and reconnect, backing off up to 30 s, until the game stops.
   */
  private startRelay(d: Destination, index: number, attempt = 0) {
    if (this.status === "stopping" || this.status === "stopped") return;
    const target = d.key ? `${d.url.replace(/\/+$/, "")}/${d.key}` : d.url;
    const srt = d.url.toLowerCase().startsWith("srt://");
    const args = [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-fflags",
      "+genpts+discardcorrupt",
      "-i",
      `udp://127.0.0.1:${RELAY_UDP + index}?fifo_size=100000&overrun_nonfatal=1&timeout=10000000`,
      "-map",
      "0",
      "-c",
      "copy",
      ...(srt ? ["-f", "mpegts"] : ["-bsf:a", "aac_adtstoasc", "-f", "flv"]),
      target,
    ];
    const relay = spawnLong(args);
    this.relays.set(d.id, relay);
    const startedAt = Date.now();
    // Counted as reaching the destination once the connection has held for a few seconds.
    const okTimer = setTimeout(() => {
      if (relay.proc.exitCode === null) this.setDestination(d.id, { ok: true });
    }, 4000);
    void relay.exited.then(() => {
      clearTimeout(okTimer);
      if (this.relays.get(d.id) !== relay || this.status === "stopping" || this.status === "stopped") return;
      const held = Date.now() - startedAt > 30_000;
      const next = held ? 0 : attempt + 1;
      const waitSec = Math.min(30, 2 ** Math.min(next, 5));
      const why = relayFailure(relay.log());
      this.setDestination(d.id, { ok: false, message: `${why} Retrying in ${waitSec} s.` });
      if (next === 1 || next % 5 === 0) this.log(`${d.name}: ${this.destinations[d.id]!.message}`);
      const t = setTimeout(() => this.startRelay(d, index, next), waitSec * 1000);
      this.timers.push(t);
    });
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────────────

  async start() {
    await fs.mkdir(this.programDir, { recursive: true });
    await fs.mkdir(this.overlayDir, { recursive: true });
    for (const n of [1, 2, 3]) await fs.writeFile(path.join(this.overlayDir, `l${n}.txt`), "");
    if (!this.cameras.length) throw new Error("No cameras are set up for this field");

    this.log(`Starting ${this.game.title}: ${this.cameras.length} camera(s)`);
    for (const [i, cam] of this.cameras.entries()) {
      await fs.mkdir(path.join(this.dir, "cameras", cam.id), { recursive: true });
      this.cams.push(this.startCamera(cam, i));
    }
    // Each camera is up once its first segment exists. Its start time = that moment − segment length.
    await Promise.all(
      this.cams.map(async (c) => {
        const ok = await waitFor(async () => (await readSegments(c.dir)).length > 0 || c.ff.proc.exitCode !== null, 25_000);
        const segs = await readSegments(c.dir);
        if (!ok || !segs.length) {
          c.error = c.error ?? `No picture from ${c.cam.name}. ${c.ff.log().split("\n").filter(Boolean).slice(-2).join(" ")}`;
          this.log(c.error);
          await c.ff.quit(1000);
          return;
        }
        // The first segment's file is closed when segment 2 starts, so capture of its first frame
        // was (file time − segment length). Its first timestamp maps that moment onto the camera's clock.
        const seg0 = path.join(c.dir, segs[0]!.file);
        const mtime = (await fs.stat(seg0)).mtimeMs;
        c.startedAt = this.api.toServer(mtime) - segs[0]!.duration * 1000;
        c.pts0 = (await firstFramePts(seg0)) ?? 0;
      }),
    );
    const live = this.cams.filter((c) => !c.error);
    if (!live.length) throw new Error("None of the cameras are sending a picture");
    this.baseTime = Math.min(...live.map((c) => c.startedAt!));
    if (!live.some((c) => c.cam.id === this.programCameraId)) this.programCameraId = live[0]!.cam.id;

    this.status = "starting";
    this.startProgram(live.findIndex((c) => c.cam.id === this.programCameraId));
    for (const [i, d] of this.game.recording.destinations.filter((x) => x.enabled).entries()) {
      this.setDestination(d.id, { ok: false, message: "Connecting…" });
      this.startRelay(d, i);
    }
    const ok = await waitFor(async () => (await readSegments(this.programDir)).length > 0 || this.program!.proc.exitCode !== null, 40_000);
    const segs = await readSegments(this.programDir);
    if (!ok || !segs.length) {
      const why = this.program!.log().split("\n").filter((l) => l && !/decode_slice|PPS|no frame|Last message/.test(l)).slice(-3).join(" ");
      throw new Error(`The program feed didn't start. ${why}`);
    }
    // Game clock 0 = capture time of the program's first frame (its timestamp is on the shared base).
    const p0 = await firstFramePts(path.join(this.programDir, segs[0]!.file));
    this.startedAt = p0 !== null ? this.baseTime! + p0 * 1000 : this.api.serverNow() - segs[0]!.duration * 1000;

    const res = await this.api.json<{ programAssetId: string | null }>("POST", `/api/field/games/${this.game.id}/started`, {
      startedAt: Math.round(this.startedAt),
      programCameraId: this.programCameraId,
      sendToPlatform: this.game.recording.sendToPlatform,
    });
    this.programAssetId = res.programAssetId;
    this.status = "live";
    this.log(`Live. Game clock 0 = ${new Date(this.startedAt).toISOString()}`);

    this.timers.push(setInterval(() => void this.pushProgram(false), 1000));
    if (this.game.recording.overlay) this.timers.push(setInterval(() => void this.updateOverlay(), 1000));
    this.timers.push(setInterval(() => void this.sampleCameras(), 3000));
    void this.updateOverlay();
  }

  async stop(reason?: string) {
    if (this.status === "stopping" || this.status === "stopped") return;
    this.status = "stopping";
    this.log(`Stopping ${this.game.title}${reason ? ` (${reason})` : ""}`);
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    await this.program?.quit();
    await Promise.all([...this.relays.values()].map((r) => r.quit(3000)));
    await Promise.all(this.cams.map((c) => c.ff.quit()));
    // Push whatever is left, then close the platform's playlist.
    for (let i = 0; i < 5 && !(await this.pushProgram(true)); i++) await new Promise((r) => setTimeout(r, 2000));
    await this.api
      .json("POST", `/api/field/games/${this.game.id}/stopped`, { endedAt: Math.round(this.api.serverNow()), error: this.error })
      .catch((e) => this.log(`Couldn't report the stop: ${(e as Error).message}`));
    this.status = "stopped";
  }

  /** Recordings to upload after the game, with each camera's place on the game clock. */
  recordings(): CameraRecording[] {
    return this.cams
      .filter((c) => c.startedAt !== null)
      .map((c) => ({
        cameraId: c.cam.id,
        name: c.cam.name,
        angle: c.cam.angle,
        dir: c.dir,
        startedAt: Math.round(c.startedAt!),
        offsetMs: Math.round(c.startedAt! - (this.startedAt ?? c.startedAt!)),
      }));
  }

  // ─── Live controls ─────────────────────────────────────────────────────────

  async switchTo(cameraId: string) {
    const live = this.cams.filter((c) => !c.error);
    const idx = live.findIndex((c) => c.cam.id === cameraId);
    if (idx === -1) throw new Error("That camera isn't sending a picture");
    if (live.length === 1) {
      // Only one camera: it's already on the program feed.
      this.programCameraId = cameraId;
      return;
    }
    if (this.seamless) {
      const reply = await zmqRequest(ZMQ_VIDEO, `streamselect@sel map ${idx}`);
      if (!reply.startsWith("0")) throw new Error(`Switch failed: ${reply}`);
    } else {
      // No ZeroMQ in this FFmpeg build: restart the program feed on the new camera (a short gap).
      this.restartingProgram = true;
      await this.program?.quit(3000);
      this.startProgram(idx);
      this.restartingProgram = false;
    }
    this.programCameraId = cameraId;
  }

  async setGain(db: number) {
    this.gainDb = db;
    if (this.seamless) {
      const reply = await zmqRequest(ZMQ_AUDIO, `volume@gain volume ${db}dB`);
      if (!reply.startsWith("0")) throw new Error(`Gain change failed: ${reply}`);
    }
  }

  async setOverlay(visible: boolean) {
    this.overlayVisible = visible;
    await this.updateOverlay();
  }

  // ─── Background loops ──────────────────────────────────────────────────────

  private overlayBusy = false;
  private async updateOverlay() {
    if (this.overlayBusy) return;
    this.overlayBusy = true;
    try {
      const state = await this.api.json<LiveGameState>("GET", `/api/games/${this.game.id}/live-state`);
      const show = this.overlayVisible && state.overlayVisible;
      const lines = show ? scoreBugLines(state) : ["", "", ""];
      for (const [i, text] of lines.entries()) {
        const f = path.join(this.overlayDir, `l${i + 1}.txt`);
        // Atomic replace: FFmpeg re-reads the file every frame and must never see half a write.
        await fs.writeFile(`${f}.tmp`, text);
        await fs.rename(`${f}.tmp`, f);
      }
    } catch {
      /* keep the last score bug if the platform is briefly unreachable */
    } finally {
      this.overlayBusy = false;
    }
  }

  /** Push new program segments to the platform, then a playlist that only lists pushed segments. */
  private async pushProgram(final: boolean): Promise<boolean> {
    if (!this.programAssetId || this.pushing) return !this.programAssetId;
    this.pushing = true;
    try {
      const segs = await readSegments(this.programDir);
      let complete = true;
      for (const seg of segs) {
        if (this.pushed.has(seg.file)) continue;
        try {
          await this.api.putBytes(`/api/field/live/${this.programAssetId}/${seg.file}`, path.join(this.programDir, seg.file));
          this.pushed.add(seg.file);
          this.pushedList.push(seg);
        } catch (e) {
          complete = false;
          this.log(`Upload of ${seg.file} failed, will retry: ${(e as Error).message}`);
          break; // keep order; retry next tick
        }
      }
      const ended = final && complete;
      const playlist = buildEventPlaylist(this.pushedList, ended);
      if (playlist !== this.lastPlaylist) {
        await this.api.putBytes(`/api/field/live/${this.programAssetId}/index.m3u8`, Buffer.from(playlist));
        this.lastPlaylist = playlist;
      }
      return complete;
    } catch (e) {
      this.log(`Platform push failed: ${(e as Error).message}`);
      return false;
    } finally {
      this.pushing = false;
    }
  }

  /** Preview image + audio level for each camera, for the control room. */
  private async sampleCameras() {
    for (const c of this.cams) {
      if (c.error) continue;
      const segs = await readSegments(c.dir);
      const last = segs.at(-1);
      if (!last) continue;
      const snap = path.join(this.dir, `snap_${c.cam.id}.jpg`);
      const res = await run(
        [
          "-hide_banner",
          "-y",
          "-i",
          path.join(c.dir, last.file),
          "-map",
          "0:v:0",
          "-frames:v",
          "1",
          "-vf",
          "scale=480:-2",
          "-q:v",
          "6",
          snap,
          ...(c.hasAudio ? ["-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"] : []),
        ],
        15_000,
      );
      const v = parseVolume(res.stderr);
      c.levelDb = v.mean;
      c.peakDb = v.peak;
      try {
        await this.api.putBytes(`/api/field/cameras/${c.cam.id}/snapshot`, snap);
      } catch {
        /* next time */
      }
    }
  }

  health() {
    const out: Record<string, { online: boolean; levelDb: number | null; peakDb: number | null; fps: number | null; lastFrameAt: string | null; error?: string }> = {};
    for (const c of this.cams) {
      out[c.cam.id] = {
        online: !c.error && c.ff.proc.exitCode === null,
        levelDb: c.levelDb,
        peakDb: c.peakDb,
        fps: c.fps,
        lastFrameAt: c.error ? null : new Date().toISOString(),
        ...(c.error && { error: c.error }),
      };
    }
    return out;
  }

  /** Local HLS folders for instant replay. */
  replaySources() {
    return {
      program: this.programDir,
      cameras: this.cams.map((c) => ({ id: c.cam.id, name: c.cam.name, angle: c.cam.angle, dir: c.dir, live: !c.error })),
    };
  }
}
