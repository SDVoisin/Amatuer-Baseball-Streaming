/**
 * Read a training program workbook laid out like GLC's "17U/18U Pitchers Program":
 *
 *   "S&C Block N" sheets    tables headed Order | Exercise | Link | Week 1…Week N | Notes, one per
 *                           training day, the day's title in the column left of Order; a
 *                           "Weight Used" column under each week means weights are logged,
 *                           "Completed" means it's ticked off (speed and conditioning).
 *   "Exercise Library"      Exercise | Video | Notes (lifting), and Exercise | Video | Sets x Reps |
 *                           Notes (other routines) beside it.
 *   "Movement Prep…"        warm-up sections (a title row, then Exercise | Link | Sets x Reps |
 *                           Notes) and an FAQ.
 *
 * Headings are found by their text, so moved columns, extra blocks and blank cells are fine.
 * Days still titled "[INSERT …]" with no exercises, and blocks with no exercises, are skipped.
 */
import ExcelJS from "exceljs";
import { type ProgramBlock, type ProgramBody, type WarmupSection, newProgramId } from "@diamond/shared";

export interface LibraryItem {
  name: string;
  category: "lifting" | "other";
  link: string | null;
  notes: string | null;
  defaultSets: string | null;
}
export interface ImportedProgram {
  program: ProgramBody;
  library: LibraryItem[];
  /** What was found, for the coach to check. */
  summary: { blocks: number; days: number; exercises: number; emptyBlocks: number; library: number; warmup: number };
}

type Cell = ExcelJS.Cell;

/** A cell's shown text: formula results, rich text and links included. Merged-away cells are empty. */
function cellText(cell: Cell | undefined): string {
  if (!cell) return "";
  if (cell.isMerged && cell.master && cell.master.address !== cell.address) return "";
  const v = cell.value as unknown;
  const of = (x: unknown): string => {
    if (x == null) return "";
    if (typeof x === "string") return x;
    if (typeof x === "number" || typeof x === "boolean") return String(x);
    if (x instanceof Date) return x.toISOString().slice(0, 10);
    if (typeof x === "object") {
      const o = x as Record<string, unknown>;
      if ("result" in o) return of(o.result);
      if ("richText" in o && Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join("");
      if ("text" in o) return of(o.text);
      if ("error" in o) return "";
    }
    return "";
  };
  return of(v).replace(/\s+/g, " ").trim();
}

const isPlaceholder = (s: string) => /^\[.*\]$/.test(s.trim());
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function readLibrary(ws: ExcelJS.Worksheet | undefined): LibraryItem[] {
  if (!ws) return [];
  const out: LibraryItem[] = [];
  // Find each "Exercise" heading and read the table under it.
  ws.eachRow((row, r) => {
    row.eachCell((cell, c) => {
      if (norm(cellText(cell)) !== "exercise") return;
      const heads = new Map<string, number>();
      for (let x = c; x <= c + 4; x++) heads.set(norm(cellText(row.getCell(x))), x);
      const video = heads.get("video") ?? heads.get("link");
      const sets = heads.get("sets x reps");
      const notes = heads.get("notes");
      const category = sets ? "other" : "lifting";
      for (let y = r + 1; y <= ws.rowCount; y++) {
        const name = cellText(ws.getRow(y).getCell(c));
        if (!name) continue;
        if (norm(name) === "exercise") break;
        const linkCell = video ? ws.getRow(y).getCell(video) : undefined;
        const link = linkCell ? ((linkCell.value as { hyperlink?: string } | null)?.hyperlink ?? cellText(linkCell)) : "";
        out.push({
          name,
          category,
          link: /^https?:\/\//i.test(link) ? link : null,
          notes: notes ? cellText(ws.getRow(y).getCell(notes)) || null : null,
          defaultSets: sets ? cellText(ws.getRow(y).getCell(sets)) || null : null,
        });
      }
    });
  });
  // One entry per name.
  const seen = new Set<string>();
  return out.filter((i) => {
    const k = i.name.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function readBlock(ws: ExcelJS.Worksheet, n: number, lib: Map<string, LibraryItem>): ProgramBlock {
  const block: ProgramBlock = { id: newProgramId(), name: `Block ${n}`, weeks: 4, days: [] };
  let speedSection = false;
  for (let r = 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const texts: { c: number; t: string }[] = [];
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      const t = cellText(cell);
      if (t) texts.push({ c, t });
    });
    if (texts.some((x) => /speed|conditioning/i.test(x.t) && /block/i.test(x.t))) speedSection = true;
    const order = texts.find((x) => norm(x.t) === "order");
    const exercise = texts.find((x) => norm(x.t) === "exercise");
    if (!order || !exercise) continue;
    // A day's table.
    const weekCols = texts.filter((x) => /^week\s*\d+$/i.test(x.t)).map((x) => x.c);
    const notesCol = texts.find((x) => norm(x.t) === "notes")?.c;
    const sub = ws.getRow(r + 1);
    const trackWeight = weekCols.some((c) => /weight/i.test(cellText(sub.getCell(c + 3))) || /weight/i.test(cellText(sub.getCell(c + 2))) || /weight/i.test(cellText(sub.getCell(c + 1))));
    if (weekCols.length) block.weeks = Math.max(1, Math.min(12, weekCols.length));
    let title = "";
    const titleFrom = (rr: number) => {
      for (let c = order.c - 1; c >= 1; c--) {
        const t = cellText(ws.getRow(rr).getCell(c));
        if (t) return t;
      }
      return "";
    };
    title = titleFrom(r);
    const day = { id: newProgramId(), title: "", kind: (speedSection || !trackWeight ? "speed" : "lift") as "lift" | "speed", exercises: [] as ProgramBlock["days"][number]["exercises"] };
    let y = r + 2;
    for (; y <= ws.rowCount; y++) {
      const dr = ws.getRow(y);
      const label = cellText(dr.getCell(order.c));
      const name = cellText(dr.getCell(exercise.c));
      if (norm(label) === "order" || norm(name) === "exercise") break;
      if (!title) title = titleFrom(y);
      if (!label && !name) {
        // Two blank rows end the table.
        if (!cellText(ws.getRow(y + 1).getCell(exercise.c)) && !cellText(ws.getRow(y + 1).getCell(order.c))) break;
        continue;
      }
      if (!name) continue;
      const known = lib.get(name.toLowerCase());
      day.exercises.push({
        id: newProgramId(),
        label: label.slice(0, 12),
        name: name.slice(0, 120),
        sets: weekCols.map((c) => cellText(dr.getCell(c)).slice(0, 60)),
        notes: ((notesCol ? cellText(dr.getCell(notesCol)) : "") || known?.notes || undefined)?.slice(0, 1000),
        link: known?.link ?? undefined,
        track: trackWeight ? "weight" : "done",
      });
    }
    r = y - 1;
    if (!day.exercises.length) continue;
    // Untitled for now; filled from the block before, or "Day N".
    day.title = (isPlaceholder(title) ? "" : title).slice(0, 120);
    block.days.push(day);
  }
  return block;
}

function readWarmup(ws: ExcelJS.Worksheet | undefined, lib: Map<string, LibraryItem>): { warmup: WarmupSection[]; notes: string } {
  if (!ws) return { warmup: [], notes: "" };
  const sections: WarmupSection[] = [];
  const faq: string[] = [];
  let cols: { name: number; sets?: number; notes?: number } = { name: 2 };
  let inFaq = false;
  for (let r = 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cells: { c: number; t: string }[] = [];
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      const t = cellText(cell);
      if (t) cells.push({ c, t });
    });
    if (!cells.length) continue;
    if (cells.some((x) => norm(x.t) === "exercise")) {
      cols = {
        name: cells.find((x) => norm(x.t) === "exercise")!.c,
        sets: cells.find((x) => /sets/i.test(x.t))?.c,
        notes: cells.find((x) => norm(x.t) === "notes")?.c,
      };
      continue;
    }
    const first = cells[0]!;
    if (/^faq|notes$/i.test(first.t) && cells.length === 1 && first.t.length < 30) {
      inFaq = true;
      continue;
    }
    if (inFaq) {
      faq.push(cells.map((x) => x.t).join(" "));
      continue;
    }
    // A section title: one upper-case cell on its own.
    if (cells.length === 1 && first.t === first.t.toUpperCase() && /[A-Z]/.test(first.t)) {
      sections.push({ title: first.t.slice(0, 120), items: [] });
      continue;
    }
    const name = cellText(row.getCell(cols.name)) || first.t;
    if (!sections.length) sections.push({ title: "Warm-up", items: [] });
    const known = lib.get(name.toLowerCase());
    sections[sections.length - 1]!.items.push({
      name: name.slice(0, 120),
      sets: ((cols.sets ? cellText(row.getCell(cols.sets)) : "") || cells.find((x) => /^\d*\s*x/i.test(x.t))?.t || "").slice(0, 60),
      notes: ((cols.notes ? cellText(row.getCell(cols.notes)) : "") || known?.notes || undefined)?.slice(0, 1000),
      link: known?.link ?? undefined,
    });
  }
  return { warmup: sections.filter((s) => s.items.length).slice(0, 12), notes: faq.join("\n\n").slice(0, 8000) };
}

export async function readProgramWorkbook(data: Buffer, filename: string): Promise<ImportedProgram> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(data as unknown as ArrayBuffer);
  } catch {
    throw new Error("That file couldn't be opened as an Excel workbook (.xlsx)");
  }
  const library = readLibrary(wb.worksheets.find((w) => /exercise\s*library/i.test(w.name)));
  const lib = new Map(library.map((i) => [i.name.toLowerCase(), i]));
  const blockSheets = wb.worksheets
    .map((w) => ({ w, n: Number(w.name.match(/block\s*(\d+)/i)?.[1]) }))
    .filter((x) => Number.isFinite(x.n) && x.n > 0)
    .sort((a, b) => a.n - b.n);
  const all = blockSheets.map(({ w, n }) => readBlock(w, n, lib));
  const blocks = all.filter((b) => b.days.length);
  // A day the sheet hasn't titled yet ("[INSERT LIFT TITLE]") takes the title of the same day in
  // the block before: blocks usually keep the weekly layout.
  for (const [i, b] of blocks.entries()) {
    const prev = blocks[i - 1];
    const lifts = b.days.filter((d) => d.kind === "lift");
    const prevLifts = prev?.days.filter((d) => d.kind === "lift") ?? [];
    for (const d of b.days) {
      if (d.title) continue;
      const same = d.kind === "lift" ? prevLifts[lifts.indexOf(d)] : prev?.days.filter((x) => x.kind === "speed")[b.days.filter((x) => x.kind === "speed").indexOf(d)];
      d.title = same?.title || `Day ${b.days.indexOf(d) + 1}`;
    }
  }
  const { warmup, notes } = readWarmup(wb.worksheets.find((w) => /movement\s*prep|warm.?up/i.test(w.name)), lib);
  if (!blocks.length && !library.length) {
    throw new Error("No program found: expected sheets named like “S&C Block 1” with Order, Exercise and Week columns");
  }
  const name = filename
    .replace(/\.xlsx?$/i, "")
    // "17_18U" is 17/18U; other underscores are spaces.
    .replace(/(\d+)_(\d+U)\b/gi, "$1/$2")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return {
    program: { name: name || "Training program", notes: notes || undefined, warmup, blocks },
    library,
    summary: {
      blocks: blocks.length,
      days: blocks.reduce((n, b) => n + b.days.length, 0),
      exercises: blocks.reduce((n, b) => n + b.days.reduce((m, d) => m + d.exercises.length, 0), 0),
      emptyBlocks: all.length - blocks.length,
      library: library.length,
      warmup: warmup.reduce((n, s) => n + s.items.length, 0),
    },
  };
}
