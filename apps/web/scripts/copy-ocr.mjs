/**
 * Copies the OCR engine (Tesseract compiled to WebAssembly) and its English model into
 * public/ocr, so reading TrackMan screenshots works from this server with no outside CDN.
 * Runs before dev and build; the files are only downloaded by a browser when someone reads a
 * screenshot.
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "public", "ocr");
mkdirSync(out, { recursive: true });

const tess = dirname(require.resolve("tesseract.js/package.json"));
const core = dirname(require.resolve("tesseract.js-core/package.json", { paths: [tess] }));
const eng = dirname(require.resolve("@tesseract.js-data/eng/package.json"));

const files = [
  [join(tess, "dist", "worker.min.js"), "worker.min.js"],
  // The LSTM-only builds, in each flavour the worker picks from by browser support.
  ...["tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js"].map((f) => [join(core, f), f]),
  [join(eng, "4.0.0_best_int", "eng.traineddata.gz"), "eng.traineddata.gz"],
];
for (const [from, name] of files) {
  const to = join(out, name);
  if (existsSync(to) && statSync(to).size === statSync(from).size) continue;
  copyFileSync(from, to);
}
