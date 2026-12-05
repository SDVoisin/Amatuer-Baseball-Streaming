/**
 * Puts the body-tracking model (Google MediaPipe Pose Landmarker, heavy) and its WebAssembly
 * runtime in public/pose, so the biomechanics analysis runs from this server with no outside CDN.
 * Runs before dev and build; a browser only downloads them when someone analyzes a video.
 *
 * The runtime comes from the @mediapipe/tasks-vision package. The model (30 MB, Apache-2.0) is
 * downloaded once from Google and checked against a pinned SHA-256; a copy can also be supplied
 * at POSE_MODEL_FILE or ~/.cache/glc/. If neither works the build carries on and the app loads the
 * model from Google when it's first used.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "public", "pose");
mkdirSync(join(out, "wasm"), { recursive: true });

// The package exports only its bundles, so find its folder from the main entry.
const tasks = dirname(require.resolve("@mediapipe/tasks-vision"));
for (const f of ["vision_wasm_internal.js", "vision_wasm_internal.wasm", "vision_wasm_module_internal.js", "vision_wasm_module_internal.wasm"]) {
  const from = join(tasks, "wasm", f);
  const to = join(out, "wasm", f);
  if (existsSync(from) && !(existsSync(to) && statSync(to).size === statSync(from).size)) copyFileSync(from, to);
}

export const MODEL = "pose_landmarker_heavy.task";
export const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task";
export const MODEL_SHA256 = "64437af838a65d18e5ba7a0d39b465540069bc8aae8308de3e318aad31fcbc7b";
const target = join(out, MODEL);
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

if (existsSync(target) && sha(readFileSync(target)) === MODEL_SHA256) process.exit(0);

for (const candidate of [process.env.POSE_MODEL_FILE, join(homedir(), ".cache", "glc", MODEL)].filter(Boolean)) {
  if (existsSync(candidate)) {
    const buf = readFileSync(candidate);
    if (sha(buf) === MODEL_SHA256) {
      writeFileSync(target, buf);
      process.exit(0);
    }
    console.warn(`copy-pose: ${candidate} isn't the expected model (checksum differs); ignoring it`);
  }
}
try {
  const res = await fetch(MODEL_URL, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha(buf) !== MODEL_SHA256) throw new Error("checksum differs from the pinned model");
  writeFileSync(target, buf);
  console.log("copy-pose: downloaded the pose model");
} catch (err) {
  console.warn(`copy-pose: couldn't get the pose model (${err.message}); the app will load it from Google when first used`);
}
