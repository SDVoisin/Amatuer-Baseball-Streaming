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
