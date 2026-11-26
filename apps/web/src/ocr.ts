/**
 * Optical character recognition in the browser (Tesseract, compiled to WebAssembly), served from
 * /ocr on this site. Loaded only when someone reads a screenshot, and kept for the next one.
 * Images never leave the browser for this.
 */
import type { OcrWord } from "@diamond/shared";

type Worker = Awaited<ReturnType<typeof import("tesseract.js")["createWorker"]>>;
let worker: Promise<Worker> | null = null;
let onProgress: ((p: { status: string; progress: number }) => void) | null = null;

function getWorker() {
  worker ??= import("tesseract.js").then(async ({ createWorker, PSM }) => {
    const w = await createWorker("eng", 1, {
      workerPath: "/ocr/worker.min.js",
      corePath: "/ocr/",
      langPath: "/ocr",
      gzip: true,
      logger: (m: { status: string; progress: number }) => onProgress?.(m),
    });
    void PSM;
    return w;
  });
  worker.catch(() => {
    worker = null;
  });
  return worker;
}

export interface OcrPass {
  /** Enlarge by this much on top of bringing the image up to about 2400 px wide. */
  scale: number;
  /** Tesseract page layout: "11" finds sparse words anywhere, "6" reads one block of text. */
  psm: "6" | "11";
  /** Turn the image pure black and white first. */
  binarize?: boolean;
}

/** Draw the image onto a canvas, enlarged so thin digits and decimal points read cleanly. */
async function prepare(file: Blob, pass: OcrPass): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(4, pass.scale * Math.max(1, 2400 / bmp.width));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  if (pass.binarize) {
    const img = g.getImageData(0, 0, c.width, c.height);
    const a = img.data;
    for (let i = 0; i < a.length; i += 4) {
      const v = 0.3 * a[i]! + 0.59 * a[i + 1]! + 0.11 * a[i + 2]! < 170 ? 0 : 255;
      a[i] = a[i + 1] = a[i + 2] = v;
    }
    g.putImageData(img, 0, 0);
  }
  return c;
}

interface TWord {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}
interface TBlock {
  paragraphs: { lines: { words: TWord[] }[] }[];
}

/** Every word Tesseract finds in the image, with its position. */
export async function readWords(file: Blob, pass: OcrPass, progress?: (label: string, pct: number) => void): Promise<OcrWord[]> {
  onProgress = (m) => progress?.(m.status.startsWith("recognizing") ? "Reading the numbers" : "Getting the reader ready", Math.round(m.progress * 100));
  const w = await getWorker();
  await w.setParameters({ tessedit_pageseg_mode: pass.psm as never });
  const canvas = await prepare(file, pass);
  const { data } = await w.recognize(canvas, {}, { blocks: true, text: false });
  onProgress = null;
  const words: OcrWord[] = [];
  for (const b of (data.blocks ?? []) as TBlock[])
    for (const p of b.paragraphs)
      for (const l of p.lines)
        for (const wd of l.words) if (wd.text.trim() && wd.confidence > 0) words.push({ text: wd.text, ...wd.bbox });
  return words;
}
