/**
 * Where video lives on disk. Local storage for now; the layout maps 1:1 onto an object-storage
 * bucket (R2/S3) when the platform moves to the cloud.
 *
 *   assets/<assetId>/master.<ext>        original upload (full quality)
 *   assets/<assetId>/hls/index.m3u8      streaming rendition, 2 s segments, keyframe every 1 s
 *   assets/<assetId>/hls/seg_00000.ts
 *   assets/<assetId>/sprites/sprite_001.jpg   scrub thumbnails (numbered from 001), 10x10 grid, one every 2 s
 *   renders/<renderId>.mp4               rendered clips and recruiting reels
 */
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

export const SPRITE = { intervalSec: 2, cols: 10, rows: 10, width: 160, height: 90 } as const;
export const HLS_SEGMENT_SEC = 2;

const safeId = (id: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Bad id");
  return id;
};

export const paths = {
  assetDir: (assetId: string) => path.join(config.storageDir, "assets", safeId(assetId)),
  master: (assetId: string, filename: string) => {
    const ext = path.extname(filename).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".mp4";
    return path.join(paths.assetDir(assetId), `master${ext}`);
  },
  hlsDir: (assetId: string) => path.join(paths.assetDir(assetId), "hls"),
  spritesDir: (assetId: string) => path.join(paths.assetDir(assetId), "sprites"),
  rendersDir: () => path.join(config.storageDir, "renders"),
  render: (renderId: string) => path.join(config.storageDir, "renders", `${safeId(renderId)}.mp4`),
  tmpDir: () => path.join(config.storageDir, "tmp"),
  snapshotsDir: () => path.join(config.storageDir, "snapshots"),
  snapshot: (cameraId: string) => path.join(config.storageDir, "snapshots", `${safeId(cameraId)}.jpg`),
};

export async function ensureDir(dir: string) {
  await fs.mkdir(dir, { recursive: true });
}

export async function fileSize(p: string): Promise<number> {
  try {
    return (await fs.stat(p)).size;
  } catch {
    return 0;
  }
}

/** Resolve a file inside a directory, refusing anything that escapes it. */
export function safeJoin(dir: string, name: string): string | null {
  if (!/^[a-zA-Z0-9_.-]+$/.test(name) || name.startsWith(".")) return null;
  const p = path.join(dir, name);
  return p.startsWith(dir + path.sep) ? p : null;
}
