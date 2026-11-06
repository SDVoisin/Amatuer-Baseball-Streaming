/**
 * Turn a pasted roster (from a spreadsheet, an email or a team website) into player rows.
 * One player per line. Fields can be separated by tabs, commas or spaces, in any order:
 *
 *   12  Holden Dietrich  CF  R/R  2027
 *   #3, Tunks, Hayden, SS, L/R, Class of 2026
 *   45	Carter O'Connor	LHP	2027
 */
import { POSITIONS } from "./types.js";

export interface RosterRow {
  jerseyNumber: string | null;
  firstName: string;
  lastName: string;
  primaryPosition: string | null;
  bats: "L" | "R" | "S" | null;
  throws: "L" | "R" | null;
  gradYear: number | null;
}

export interface ParsedRoster {
  rows: RosterRow[];
  /** Lines that couldn't be read as a player (no name), with their line number. */
  skipped: { line: number; text: string }[];
}

// Pitcher shorthands map onto the P position; handedness is taken from them when B/T isn't given.
const POSITION_ALIASES: Record<string, { pos: string; throws?: "L" | "R" }> = {
  RHP: { pos: "P", throws: "R" },
  LHP: { pos: "P", throws: "L" },
  INF: { pos: "SS" },
  IF: { pos: "SS" },
  OF: { pos: "CF" },
  UT: { pos: "DH" },
  UTIL: { pos: "DH" },
};

export function parseRosterText(text: string): ParsedRoster {
  const rows: RosterRow[] = [];
  const skipped: ParsedRoster["skipped"] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    // A header row ("No, Name, Pos…") is not a player.
    if (/^(#|no\.?|number|jersey)\s*[,\t ]+\s*(name|player|first)/i.test(line)) return;
    let jersey: string | null = null;
    let pos: string | null = null;
    let bats: RosterRow["bats"] = null;
    let throws: RosterRow["throws"] = null;
    let grad: number | null = null;
    const nameParts: string[] = [];
    const commaFields = line.includes("\t") || line.includes(",") ? line.split(/\t|,/).map((f) => f.trim()).filter(Boolean) : [line];
    // "Last, First" when a field-separated line has exactly two name fields.
    const nameFields: string[] = [];
    for (const field of commaFields) {
      const leftover: string[] = [];
      for (const tok of field.split(/\s+/)) {
        const t = tok.replace(/[()]/g, "");
        const up = t.toUpperCase();
        let m: RegExpMatchArray | null;
        if (jersey === null && (m = t.match(/^#?(\d{1,3})$/)) && !/^\d{4}$/.test(t)) jersey = m[1]!;
        else if ((m = up.match(/^([LRS])\s*[/-]\s*([LR])$/))) {
          bats = m[1] as RosterRow["bats"];
          throws = m[2] as RosterRow["throws"];
        } else if ((m = t.match(/^(?:'|’)?((?:19|20)\d{2})$/))) grad = Number(m[1]);
        else if (/^class$|^of$|^grad$/i.test(t)) continue;
        else if ((m = t.match(/^'(\d{2})$/))) grad = 2000 + Number(m[1]);
        else if (!pos && (POSITIONS as readonly string[]).includes(up)) pos = up;
        else if (!pos && POSITION_ALIASES[up]) {
          pos = POSITION_ALIASES[up]!.pos;
          throws = throws ?? POSITION_ALIASES[up]!.throws ?? null;
        } else if (/^[\p{L}][\p{L}'’.-]*$/u.test(t)) leftover.push(t);
      }
      if (leftover.length) nameFields.push(leftover.join(" "));
    }
    if (commaFields.length > 1 && nameFields.length === 2 && !nameFields[0]!.includes(" ") && !nameFields[1]!.includes(" ")) {
      // "Tunks, Hayden"
      nameParts.push(nameFields[1]!, nameFields[0]!);
    } else nameParts.push(...nameFields.join(" ").split(/\s+/).filter(Boolean));
    if (!nameParts.length) {
      skipped.push({ line: i + 1, text: line });
      return;
    }
    const firstName = nameParts.length > 1 ? nameParts.slice(0, -1).join(" ") : nameParts[0]!;
    const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1]! : jersey ? `#${jersey}` : "(no last name)";
    rows.push({ jerseyNumber: jersey, firstName, lastName, primaryPosition: pos, bats, throws, gradYear: grad });
  });
  return { rows, skipped };
}

// ─── Spreadsheet rosters (header row, one column per field) ─────────────────

/**
 * Split pasted spreadsheet text into rows of cells: tab-separated (copied from Excel or Google
 * Sheets) or CSV with quoted fields ("Mooretown, ON").
 */
export function splitDelimited(text: string): string[][] {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  if (lines.some((l) => l.includes("\t"))) return lines.map((l) => l.split("\t").map((c) => c.trim()));
  return lines.map((line) => {
    const cells: string[] = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") {
        cells.push(cur.trim());
        cur = "";
      } else cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  });
}

export interface RosterSheetRow extends RosterRow {
  team: string | null;
  positions: string[];
  heightIn: number | null;
  weightLb: number | null;
  hometown: string | null;
  school: string | null;
}

const COLUMN_ALIASES: Record<string, string[]> = {
  team: ["team", "roster", "squad", "age group"],
  jersey: ["#", "no", "no.", "num", "number", "jersey", "jersey #"],
  name: ["player", "name", "full name", "player name", "athlete"],
  first: ["first", "first name", "firstname", "given name"],
  last: ["last", "last name", "lastname", "surname", "family name"],
  pos: ["pos", "position", "positions", "pos."],
  bt: ["b/t", "bt", "b-t", "bats/throws"],
  bats: ["bats", "b", "bat"],
  throws: ["throws", "t", "throw"],
  ht: ["ht", "height", "ht."],
  wt: ["wt", "weight", "wt.", "weight (lbs)", "weight lbs"],
  hometown: ["hometown", "home town", "city", "town"],
  school: ["hs", "high school", "school", "highschool"],
  grad: ["grad", "grad year", "class", "year", "graduation", "grad yr"],
};

function columnFor(header: string): string | null {
  const h = header.trim().toLowerCase().replace(/\s+/g, " ");
  for (const [key, names] of Object.entries(COLUMN_ALIASES)) if (names.includes(h)) return key;
  return null;
}

/** Height in inches from 6ft2, 6'2", 5,10, 6-1, "6 foot", "5 foot 11" or 74. */
export function parseHeight(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const m = s.match(/^(\d)\s*(?:'|’|ft|foot|feet|,|-|\s)\s*(\d{1,2}(?:\.\d+)?)?\s*(?:"|”|in|inches)?$/i);
  if (m) return Number(m[1]) * 12 + Math.round(Number(m[2] ?? 0));
  const n = Number(s);
  return Number.isFinite(n) && n >= 48 && n <= 90 ? Math.round(n) : null;
}

/**
 * Parse a roster copied from a spreadsheet with a header row (Team, #, Player or First/Last,
 * Pos, HT, WT, B, T, Hometown, School, Grad). Returns null when the first line isn't a header,
 * so callers can fall back to parseRosterText.
 */
export function parseRosterSheet(text: string): { rows: RosterSheetRow[]; skipped: { line: number; text: string }[]; columns: string[] } | null {
  const table = splitDelimited(text);
  if (!table.length) return null;
  const header = table[0]!.map(columnFor);
  const has = (k: string) => header.includes(k);
  if (!(has("name") || (has("first") && has("last")))) return null;
  const col = (cells: string[], k: string) => {
    const i = header.indexOf(k);
    return i >= 0 ? (cells[i] ?? "").trim() : "";
  };
  const rows: RosterSheetRow[] = [];
  const skipped: { line: number; text: string }[] = [];
  table.slice(1).forEach((c, i) => {
    let firstName = col(c, "first");
    let lastName = col(c, "last");
    if (!firstName && !lastName) {
      const full = col(c, "name").replace(/\s+/g, " ");
      if (full.includes(",")) {
        const [l, f] = full.split(",").map((x) => x.trim());
        firstName = f ?? "";
        lastName = l ?? "";
      } else {
        const parts = full.split(" ").filter(Boolean);
        firstName = parts.slice(0, -1).join(" ") || parts[0] || "";
        lastName = parts.length > 1 ? parts.at(-1)! : "";
      }
    }
    if (!firstName || !lastName) {
      skipped.push({ line: i + 2, text: c.join(" ").trim() });
      return;
    }
    const posRaw = col(c, "pos").toUpperCase();
    const positions = posRaw.split(/[/,;|\s]+/).filter(Boolean).map((p) => p.slice(0, 4));
    let primaryPosition: string | null = null;
    let throwsFromPos: "L" | "R" | null = null;
    for (const p of positions) {
      if ((POSITIONS as readonly string[]).includes(p)) {
        primaryPosition = p;
        break;
      }
      if (POSITION_ALIASES[p]) {
        primaryPosition = POSITION_ALIASES[p]!.pos;
        throwsFromPos = POSITION_ALIASES[p]!.throws ?? null;
        break;
      }
    }
    let bats = col(c, "bats").toUpperCase().slice(0, 1) as RosterRow["bats"] | string;
    let throws = col(c, "throws").toUpperCase().slice(0, 1) as RosterRow["throws"] | string;
    const bt = col(c, "bt").toUpperCase().match(/^([LRS])\s*[/-]?\s*([LR])$/);
    if (bt) {
      bats = bt[1]!;
      throws = bt[2]!;
    }
    const gradM = col(c, "grad").match(/(19|20)\d{2}/);
    const wt = Number(col(c, "wt").replace(/[^\d.]/g, ""));
    const jersey = col(c, "jersey").replace(/^#/, "");
    rows.push({
      team: col(c, "team") || null,
      jerseyNumber: jersey ? jersey.slice(0, 3) : null,
      firstName,
      lastName,
      primaryPosition,
      positions,
      bats: ["L", "R", "S"].includes(bats as string) ? (bats as RosterRow["bats"]) : null,
      throws: ["L", "R"].includes(throws as string) ? (throws as RosterRow["throws"]) : throwsFromPos,
      gradYear: gradM ? Number(gradM[0]) : null,
      heightIn: parseHeight(col(c, "ht")),
      weightLb: wt >= 50 && wt <= 400 ? Math.round(wt) : null,
      hometown: col(c, "hometown") || null,
      school: col(c, "school") || null,
    });
  });
  return { rows, skipped, columns: header.filter((h): h is string => Boolean(h)) };
}
