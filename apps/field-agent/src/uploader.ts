/**
 * After a game, each camera's full-quality recording goes up to the platform, where it becomes a
 * clip-able camera angle. The queue is saved to disk, so a reboot or a dropped connection just
 * means the upload carries on later from where it stopped.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Api } from "./api.js";
import { run } from "./ffmpeg.js";
import type { CameraRecording } from "./production.js";

interface Job extends CameraRecording {
  gameId: string;
  file: string | null;
  assetId: string | null;
  status: "waiting" | "uploading" | "done" | "failed";
  pct: number;
  attempts: number;
  message?: string;
  updatedAt?: number;
}

const CHUNK = 8 * 1024 * 1024;

export class Uploader {
  private jobs: Job[] = [];
  private busy = false;
  private readonly file: string;

  constructor(
    private readonly api: Api,
    dataDir: string,
    private readonly log: (m: string) => void,
  ) {
    this.file = path.join(dataDir, "uploads.json");
  }

  async load() {
    try {
      this.jobs = JSON.parse(await fs.readFile(this.file, "utf8"));
      for (const j of this.jobs) if (j.status === "uploading") j.status = "waiting";
    } catch {
      this.jobs = [];
    }
  }

  private async save() {
    for (const j of this.jobs) j.updatedAt ??= Date.now();
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(this.jobs, null, 2));
    await fs.rename(`${this.file}.tmp`, this.file);
  }

  async enqueue(gameId: string, recs: CameraRecording[]) {
    for (const r of recs) this.jobs.push({ ...r, gameId, file: null, assetId: null, status: "waiting", pct: 0, attempts: 0 });
    await this.save();
    void this.work();
  }

  /** Progress per camera for a game, reported in the heartbeat. */
  progress(gameId: string) {
    const out: Record<string, { status: Job["status"]; pct: number; message?: string }> = {};
    for (const j of this.jobs.filter((x) => x.gameId === gameId)) out[j.cameraId] = { status: j.status, pct: j.pct, ...(j.message && { message: j.message }) };
    return out;
  }

  /** Games whose upload progress the control room should still see (unfinished, or finished in the last 10 minutes). */
  gamesWithUploads() {
    const recent = Date.now() - 10 * 60_000;
    return [...new Set(this.jobs.filter((j) => j.status !== "done" || (j.updatedAt ?? 0) > recent).map((j) => j.gameId))];
  }

  async work() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const job of this.jobs) {
        if (job.status === "done" || (job.status === "failed" && job.attempts >= 8)) continue;
        try {
          await this.upload(job);
        } catch (e) {
          job.attempts++;
          job.status = job.attempts >= 8 ? "failed" : "waiting";
          job.message = (e as Error).message.slice(0, 300);
          this.log(`Upload of ${job.name} failed (attempt ${job.attempts}): ${job.message}`);
          await this.save();
        }
      }
    } finally {
      this.busy = false;
    }
    // Retry anything still waiting in a minute.
    if (this.jobs.some((j) => j.status === "waiting")) setTimeout(() => void this.work(), 60_000);
  }

  private async upload(job: Job) {
    job.status = "uploading";
    job.message = undefined;
    // 1. Turn the camera's segments into one MP4 (no re-encode).
    if (!job.file) {
      const out = path.join(job.dir, "recording.mp4");
      const r = await run(["-hide_banner", "-y", "-i", path.join(job.dir, "index.m3u8"), "-c", "copy", "-movflags", "+faststart", out], 30 * 60_000);
      if (r.code !== 0) throw new Error(`Couldn't package the recording: ${r.stderr.split("\n").filter(Boolean).slice(-1)[0]}`);
      job.file = out;
      await this.save();
    }
    const size = (await fs.stat(job.file)).size;
    // 2. Create the platform video (once) and resume from wherever the platform has got to.
    if (!job.assetId) {
      const { asset } = await this.api.json<{ asset: { id: string } }>("POST", `/api/games/${job.gameId}/assets`, {
        filename: `${job.name.replace(/[^\w.-]+/g, "-")}.mp4`,
        sizeBytes: size,
        angle: job.angle,
        offsetMs: job.offsetMs,
        cameraId: job.cameraId,
        startedAt: job.startedAt,
      });
      job.assetId = asset.id;
      await this.save();
    }
    const { asset } = await this.api.json<{ asset: { receivedBytes: number; status: string } }>("GET", `/api/assets/${job.assetId}`);
    let offset = asset.status === "uploading" ? asset.receivedBytes : size;
    while (offset < size) {
      try {
        const r = await this.api.putRange(`/api/assets/${job.assetId}/upload`, job.file, offset, Math.min(size, offset + CHUNK));
        offset = r.receivedBytes;
      } catch (e) {
        const m = (e as Error).message.match(/Resume from byte (\d+)/);
        if (!m) throw e;
        offset = Number(m[1]);
      }
      job.pct = Math.round((offset / size) * 100);
    }
    if (asset.status === "uploading" || offset >= size) {
      await this.api.json("POST", `/api/assets/${job.assetId}/complete`).catch((e) => {
        if ((e as { status?: number }).status !== 409) throw e;
      });
    }
    job.status = "done";
    job.pct = 100;
    job.updatedAt = Date.now();
    await this.save();
    this.log(`Uploaded ${job.name} for game ${job.gameId}`);
  }
}
