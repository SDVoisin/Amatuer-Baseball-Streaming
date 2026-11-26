/**
 * Reads TrackMan report screenshots: the words and positions an OCR engine found on the image go
 * in, and a bullpen's per-pitch-type table or a hitting session's summary comes out, ready to
 * fill the session form for staff to check.
 *
 * TrackMan's tables have a heading row and left-aligned values under each heading, with blank
 * cells where it has no reading (no 3D spin axis on a slider, no spin on some batted balls). So
 * each value is placed by where it sits across the page, under the heading it lines up with,
 * rather than by counting values along the row.
 *
 * Bullpen: Pitch Type, MPH, RPM, IVB, HB, Extension, Rel Height, Rel Side, 2D/3D Spin Axis, Gyro.
 * Hitting: the Session Summary (Hit, EV, Max EV, Distance, Max Distance, LA) and the
 * Pitch-by-Pitch Summary (Hit Type, Distance, Exit Speed, Launch Angle…), from which the hard-hit,
 * sweet-spot and batted-ball-type rates are worked out.
 */
import { TM_HIT_FIELDS, TM_PITCH_FIELDS, type TmHitSummary, type TmPitchRow } from "./development.js";

export interface OcrWord {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

type ColSpec = { key: string; words: string[][] };
type TableKind = "pitchTypes" | "hitSummary" | "hitRows";

// Each column: one or more ways TrackMan (or a similar report) writes its heading.
const SPECS: Record<TableKind, ColSpec[]> = {
  pitchTypes: [
    { key: "type", words: [["pitch", "type"], ["tagged", "pitch", "type"], ["pitch"]] },
    { key: "count", words: [["pitches"], ["count"], ["#"], ["no", "of", "pitches"]] },
    { key: "veloMax", words: [["max", "mph"], ["max", "velo"], ["top", "velo"], ["max", "velocity"]] },
    { key: "veloAvg", words: [["mph"], ["velo"], ["velocity"], ["rel", "speed"], ["release", "speed"], ["speed"]] },
    { key: "spinAvg", words: [["rpm"], ["spin", "rate"], ["spin"]] },
    { key: "ivb", words: [["ivb"], ["induced", "vert", "break"], ["induced", "vertical", "break"], ["vert", "break"]] },
    { key: "hb", words: [["hb"], ["horz", "break"], ["horizontal", "break"], ["horz"]] },
    { key: "extension", words: [["extension"], ["ext"]] },
    { key: "relHeight", words: [["rel", "height"], ["release", "height"], ["rel", "ht"]] },
    { key: "relSide", words: [["rel", "side"], ["release", "side"]] },
    { key: "spinAxis3d", words: [["3d", "spin", "axis"]] },
    { key: "spinAxis", words: [["2d", "spin", "axis"], ["spin", "axis"], ["tilt"]] },
    { key: "gyro", words: [["gyro"], ["gyro", "degree"]] },
    { key: "spinEff", words: [["spin", "eff"], ["spin", "efficiency"], ["efficiency"]] },
    { key: "vaa", words: [["vaa"], ["vert", "appr", "angle"], ["vertical", "approach", "angle"]] },
    { key: "strikePct", words: [["strike", "%"], ["strike"], ["strikes", "%"]] },
  ],
  hitSummary: [
    { key: "swings", words: [["hit"], ["hits"], ["balls"], ["bbe"]] },
    { key: "evMax", words: [["max", "ev"], ["max", "exit", "speed"], ["max", "exit", "velo"]] },
    { key: "evAvg", words: [["ev"], ["avg", "ev"], ["exit", "speed"], ["exit", "velo"]] },
    { key: "distMax", words: [["max", "distance"], ["max", "dist"]] },
    { key: "distAvg", words: [["distance"], ["dist"], ["avg", "distance"]] },
    { key: "laAvg", words: [["la"], ["launch", "angle"], ["avg", "la"]] },
    { key: "hardHitPct", words: [["hard", "hit", "%"], ["hard", "hit"]] },
  ],
  hitRows: [
    { key: "hitType", words: [["hit", "type"], ["batted", "ball", "type"]] },
    { key: "location", words: [["hitting", "location"], ["location"]] },
    { key: "distance", words: [["distance"]] },
    { key: "exitSpeed", words: [["exit", "speed"], ["exit", "velo"], ["exit", "velocity"]] },
    { key: "launchAngle", words: [["launch", "angle"]] },
    { key: "spin", words: [["hit", "spin", "rate"], ["spin", "rate"]] },
  ],
};

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[()]/g, "")
    .replace(/^(ft|in|mph|rpm|deg)$/, (m) => m)
    .trim();

/**
 * "2,175.28" → 2175.28; "−11.46" → -11.46; anything else → null.
 * With `twoDecimals` (TrackMan shows these columns to two places), OCR's usual slips are undone:
 * a lost point ("548" → 5.48, "32091" → 320.91), a comma read as a point ("1.972.66"), or a
 * split number ("-1 48").
 */
export function readNumber(s: string, twoDecimals = false): number | null {
  // Two words in one cell where one is already a clean number ("320.91 14"): a stray from the
  // next column, so keep the clean one rather than gluing them together.
  if (twoDecimals) {
    const clean = s.split(/\s+/).find((w) => /^[-\u2212]?\d[\d,]*\.\d{2}$/.test(w));
    if (clean && clean !== s.trim()) s = clean;
  }
  let t = s
    .replace(/[\u2212\u2012\u2013\u2014~]/g, "-")
    .replace(/,/g, "")
    .replace(/[^\d.\-]/g, "")
    .replace(/(?!^)-/g, "");
  if (twoDecimals) {
    const dots = t.split(".").length - 1;
    if (dots > 1) t = t.replace(/\.(?=.*\.)/g, "");
    else if (dots === 0 && t.replace("-", "").length >= 3) t = `${t.slice(0, -2)}.${t.slice(-2)}`;
  }
  if (!/^-?\d*\.?\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Columns TrackMan prints to two decimal places; the rest (counts, axes, gyro) are whole numbers. */
const TWO_DECIMALS = new Set(["veloAvg", "veloMax", "spinAvg", "ivb", "hb", "extension", "relHeight", "relSide", "vaa", "evMax", "evAvg", "distMax", "distAvg", "laAvg", "distance", "exitSpeed", "launchAngle", "spin"]);
const cell = (key: string, v: string | undefined) => (v ? readNumber(v, TWO_DECIMALS.has(key)) : null);

const PITCH_NAMES: [RegExp, string][] = [
  [/^(four.?seam|4.?seam|fastball|ff|fb)/, "FB"],
  [/^(two.?seam|2.?seam|sinker|si)/, "SI"],
  [/^(cutter|cut|ct|fc)/, "CT"],
  [/^(sweeper|sw|st)$/, "SW"],
  [/^(slider|sl)/, "SL"],
  [/^(curve|curveball|knuckle.?curve|slurve|cb|cu|kc)/, "CB"],
  [/^(change|changeup|ch)/, "CH"],
  [/^(split|splitter|forkball|sp|fs)/, "SP"],
  [/^(knuckleball|kn)$/, "KN"],
  [/^(other|undefined|unknown|ot)/, "OT"],
];
// Full names for near-miss OCR ("Shder", "ChungeUp"). Worse misreads are left to the other passes.
const FULL_NAMES: [string, string][] = [
  ["fastball", "FB"],
  ["fourseam", "FB"],
  ["twoseam", "SI"],
  ["sinker", "SI"],
  ["cutter", "CT"],
  ["sweeper", "SW"],
  ["slider", "SL"],
  ["curveball", "CB"],
  ["changeup", "CH"],
  ["splitter", "SP"],
  ["knuckleball", "KN"],
  ["other", "OT"],
];
function editDistance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}
export function pitchTypeCode(name: string): string | null {
  const s = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const [re, code] of PITCH_NAMES) if (re.test(s)) return code;
  if (s.length < 4) return null;
  const best = FULL_NAMES.map(([n, code]) => ({ code, d: editDistance(s, n) })).sort((a, b) => a.d - b.d)[0]!;
  return best.d <= Math.max(1, Math.round(s.length * 0.4)) ? best.code : null;
}

interface Line {
  y: number;
  h: number;
  words: OcrWord[];
}

/** Group words into lines by their vertical middle. */
function toLines(words: OcrWord[]): Line[] {
  const ws = words.filter((w) => w.text.trim()).sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
  const lines: Line[] = [];
  for (const w of ws) {
    const mid = (w.y0 + w.y1) / 2;
    const h = w.y1 - w.y0;
    const line = lines.find((l) => Math.abs(l.y - mid) < Math.max(l.h, h) * 0.6);
    if (line) {
      line.words.push(w);
      line.y = (line.y * (line.words.length - 1) + mid) / line.words.length;
      line.h = Math.max(line.h, h);
    } else lines.push({ y: mid, h, words: [w] });
  }
  for (const l of lines) l.words.sort((a, b) => a.x0 - b.x0);
  return lines.sort((a, b) => a.y - b.y);
}

interface Header {
  kind: TableKind;
  cols: { key: string; x0: number }[];
  line: number;
}

/** Find a heading row: walk its words, taking the longest heading that starts at each one. */
function readHeader(line: Line, kind: TableKind): Header["cols"] {
  const toks = line.words.map((w) => norm(w.text));
  const cols: Header["cols"] = [];
  const used = new Set<string>();
  for (let i = 0; i < toks.length; ) {
    let best: { key: string; len: number } | null = null;
    for (const spec of SPECS[kind]) {
      if (used.has(spec.key)) continue;
      for (const seq of spec.words) {
        if (seq.every((s, j) => toks[i + j] === s) && (!best || seq.length > best.len)) best = { key: spec.key, len: seq.length };
      }
    }
    if (best) {
      cols.push({ key: best.key, x0: line.words[i]!.x0 });
      used.add(best.key);
      i += best.len;
    } else i++;
  }
  return cols;
}

function findHeaders(lines: Line[]): Header[] {
  const out: Header[] = [];
  lines.forEach((line, i) => {
    const text = line.words.map((w) => norm(w.text)).join(" ");
    let kind: TableKind | null = null;
    if (/\bpitch type\b/.test(text) && /\b(mph|rpm|ivb|hb|velo|spin)\b/.test(text)) kind = "pitchTypes";
    else if (/\b(hit type|exit speed|launch angle)\b/.test(text) && /\b(exit speed|launch angle|distance)\b/.test(text)) kind = "hitRows";
    else if (/\bev\b/.test(text) && /\b(max ev|distance|la)\b/.test(text)) kind = "hitSummary";
    if (!kind) return;
    const cols = readHeader(line, kind);
    if (cols.length >= 3) out.push({ kind, cols, line: i });
  });
  return out;
}

/** The rows under a heading: each value goes to the column whose heading it lines up under. */
function readRows(lines: Line[], header: Header, end: number): Record<string, string>[] {
  const cols = header.cols.slice().sort((a, b) => a.x0 - b.x0);
  const headLine = lines[header.line]!;
  const slack = headLine.h * 0.8;
  const rows: Record<string, string>[] = [];
  let lastY = headLine.y;
  const gaps: number[] = [];
  for (let i = header.line + 1; i < end; i++) {
    const line = lines[i]!;
    const gap = line.y - lastY;
    // A gap much bigger than the rows so far means the table has ended.
    if (gaps.length && gap > Math.max(...gaps) * 2.2) break;
    const row: Record<string, string> = {};
    for (const w of line.words) {
      let col: (typeof cols)[number] | undefined;
      for (const c of cols) if (c.x0 <= w.x0 + slack) col = c;
      if (!col) continue;
      row[col.key] = row[col.key] ? `${row[col.key]} ${w.text}` : w.text;
    }
    const numbers = Object.entries(row).filter(([k, v]) => !["type", "hitType", "location"].includes(k) && cell(k, v) !== null).length;
    if (numbers < 2) {
      if (rows.length) break;
      continue;
    }
    rows.push(row);
    gaps.push(gap);
    lastY = line.y;
  }
  return rows;
}

export type TrackmanReading =
  | { kind: "bullpen"; pitchTypes: TmPitchRow[]; read: string[] }
  | { kind: "hitting"; hitting: TmHitSummary; read: string[]; balls: number };

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Read a TrackMan report from OCR words. Null when no TrackMan table is found. */
export function readTrackmanReport(words: OcrWord[]): TrackmanReading | null {
  const lines = toLines(words);
  const headers = findHeaders(lines);
  if (!headers.length) return null;
  const endOf = (h: Header) => headers.find((x) => x.line > h.line)?.line ?? lines.length;

  const pitchHeader = headers.find((h) => h.kind === "pitchTypes");
  if (pitchHeader) {
    const read = new Set<string>();
    const pitchTypes: TmPitchRow[] = [];
    for (const r of readRows(lines, pitchHeader, endOf(pitchHeader))) {
      // The coloured dot before the name can come through as a stray letter or symbol.
      const name = (r.type ?? "").split(/\s+/).filter((w) => /[a-z]{2,}/i.test(w)).join(" ");
      const type = pitchTypeCode(name);
      if (!type || pitchTypes.some((p) => p.type === type)) continue;
      const row: TmPitchRow = { type };
      for (const [k, v] of Object.entries(r)) {
        if (k === "type") continue;
        const n = cell(k, v);
        if (n === null) continue;
        if (k === "spinAxis") (row as Record<string, unknown>)[k] = String(Math.round(n));
        else (row as Record<string, unknown>)[k] = n;
        read.add(k);
      }
      // Spin efficiency follows from the gyro degree when the report doesn't give it.
      if (row.spinEff == null && row.gyro != null && Math.abs(row.gyro) <= 90) {
        row.spinEff = Math.round(Math.cos((row.gyro * Math.PI) / 180) * 100);
        read.add("spinEff");
      }
      pitchTypes.push(row);
    }
    return pitchTypes.length ? { kind: "bullpen", pitchTypes, read: [...read] } : null;
  }

  const hitting: TmHitSummary = {};
  const read = new Set<string>();
  const set = (k: keyof TmHitSummary, v: number | null, d = 1) => {
    if (v === null || hitting[k] != null) return;
    hitting[k] = round(v, d);
    read.add(k);
  };
  const summary = headers.find((h) => h.kind === "hitSummary");
  if (summary) {
    const r = readRows(lines, summary, endOf(summary))[0];
    if (r) {
      for (const k of ["swings", "evMax", "evAvg", "distMax", "distAvg", "laAvg", "hardHitPct"] as const) set(k, cell(k, r[k]), k === "swings" || k.startsWith("dist") ? 0 : 1);
    }
  }
  let balls = 0;
  const rowsHeader = headers.find((h) => h.kind === "hitRows");
  if (rowsHeader) {
    const rows = readRows(lines, rowsHeader, endOf(rowsHeader)).map((r) => ({
      type: (r.hitType ?? "").toLowerCase().replace(/[^a-z]/g, ""),
      ev: cell("exitSpeed", r.exitSpeed),
      la: cell("launchAngle", r.launchAngle),
      dist: cell("distance", r.distance),
    }));
    balls = rows.length;
    if (rows.length) {
      const evs = rows.map((r) => r.ev).filter((v): v is number => v !== null);
      const las = rows.map((r) => r.la).filter((v): v is number => v !== null);
      const dists = rows.map((r) => r.dist).filter((v): v is number => v !== null);
      set("swings", rows.length, 0);
      set("evAvg", avg(evs));
      set("evMax", evs.length ? Math.max(...evs) : null);
      set("laAvg", avg(las));
      set("distAvg", avg(dists), 0);
      set("distMax", dists.length ? Math.max(...dists) : null, 0);
      // Best-average exit velo: the average of the hardest-hit half.
      const top = evs.slice().sort((a, b) => b - a).slice(0, Math.max(1, Math.ceil(evs.length / 2)));
      set("evBestAvg", avg(top));
      if (evs.length) set("hardHitPct", (100 * evs.filter((v) => v >= 95).length) / evs.length, 0);
      if (las.length) set("sweetSpotPct", (100 * las.filter((v) => v >= 8 && v <= 32).length) / las.length, 0);
      const typed = rows.filter((r) => r.type);
      if (typed.length) {
        const share = (re: RegExp) => (100 * typed.filter((r) => re.test(r.type)).length) / typed.length;
        set("gbPct", share(/^ground/), 0);
        set("ldPct", share(/^line/), 0);
        set("fbPct", share(/^(fly|pop)/), 0);
      }
    }
  }
  return read.size ? { kind: "hitting", hitting, read: [...read], balls } : null;
}

/**
 * Combine readings of the same screenshot made at different settings: for each number, the value
 * most readings agree on. OCR drops a minus sign far more often than it invents one, so when the
 * readings differ only in sign, the negative wins.
 */
export function combineReadings(readings: (TrackmanReading | null)[]): TrackmanReading | null {
  const rs = readings.filter((r): r is TrackmanReading => r !== null);
  if (!rs.length) return null;
  const pens = rs.filter((r): r is Extract<TrackmanReading, { kind: "bullpen" }> => r.kind === "bullpen");
  const hits = rs.filter((r): r is Extract<TrackmanReading, { kind: "hitting" }> => r.kind === "hitting");
  // A number no real report could show ("3209114 ft") is a misread: leave the box for staff to fill.
  const range = new Map([...TM_PITCH_FIELDS, ...TM_HIT_FIELDS].map((f) => [f.key, f]));
  const vote = (vals: unknown[], key: string) => {
    const tally = new Map<string, { n: number; v: number | string }>();
    const f = range.get(key);
    for (const v of vals) {
      if (v == null || v === "" || (typeof v !== "number" && typeof v !== "string")) continue;
      if (typeof v === "number" && f && (v < f.min || v > f.max)) continue;
      const key = String(v).replace(/^-/, "");
      const t = tally.get(key) ?? { n: 0, v };
      t.n++;
      if (String(v).startsWith("-")) t.v = v;
      tally.set(key, t);
    }
    return [...tally.values()].sort((a, b) => b.n - a.n)[0]?.v;
  };
  if (pens.length >= hits.length) {
    const order: string[] = [];
    for (const r of pens) for (const p of r.pitchTypes) if (!order.includes(p.type)) order.push(p.type);
    // A pitch type that fewer than half the readings found is more likely noise than a pitch.
    const types = order.filter((t) => pens.filter((r) => r.pitchTypes.some((p) => p.type === t)).length * 2 >= pens.length);
    const keys = new Set(pens.flatMap((r) => r.pitchTypes.flatMap((p) => Object.keys(p))));
    keys.delete("type");
    const pitchTypes = types.map((type) => {
      const row: Record<string, unknown> = { type };
      for (const k of keys) {
        const v = vote(pens.map((r) => (r.pitchTypes.find((p) => p.type === type) as Record<string, unknown> | undefined)?.[k]), k);
        if (v !== undefined) row[k] = v;
      }
      return row as TmPitchRow;
    });
    return { kind: "bullpen", pitchTypes, read: [...new Set(pens.flatMap((r) => r.read))] };
  }
  const hitting: TmHitSummary = {};
  const keys = new Set(hits.flatMap((r) => Object.keys(r.hitting))) as Set<keyof TmHitSummary>;
  for (const k of keys) {
    const v = vote(hits.map((r) => r.hitting[k]), k);
    if (typeof v === "number") hitting[k] = v;
  }
  return { kind: "hitting", hitting, read: Object.keys(hitting), balls: Math.max(...hits.map((r) => r.balls)) };
}
