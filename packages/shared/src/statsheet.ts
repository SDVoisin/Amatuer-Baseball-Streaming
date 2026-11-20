/**
 * Past-season stat sheets pasted in from GameChanger (or any spreadsheet): the team's batting,
 * pitching or fielding table copied from the GameChanger web stats page, or its CSV export
 * opened in Excel or Sheets. Kept as a reference, exactly as GameChanger showed them.
 *
 * GameChanger's export has a group row above the column names (Batting, Pitching, Fielding…),
 * repeats names like H, BB and SO in each group, puts the jersey number and names in their own
 * columns, and ends with Totals and a Glossary. The web page puts "Name #12" in one cell instead.
 * Both shapes, and plain sheets with a Player column, are read here.
 */
import { splitDelimited } from "./roster.js";

export const STAT_SHEET_KINDS = [
  { key: "batting", label: "Batting" },
  { key: "pitching", label: "Pitching" },
  { key: "fielding", label: "Fielding" },
  { key: "mixed", label: "Batting, pitching and fielding" },
] as const;
export type StatSheetKind = (typeof STAT_SHEET_KINDS)[number]["key"];

export interface StatColumn {
  label: string;
  /** The group heading above it in GameChanger's export (Batting, Pitching…), if any. */
  group: string | null;
}

export interface StatSheetRow {
  /** The name as written, e.g. "Jake Smith". */
  name: string;
  first: string | null;
  last: string | null;
  jersey: string | null;
  values: string[];
  /** The team totals line. */
  total: boolean;
}

export interface ParsedStatSheet {
  columns: StatColumn[];
  rows: StatSheetRow[];
  kind: StatSheetKind;
}

const GROUPS = ["batting", "pitching", "fielding", "catching", "baserunning", "hitting", "defense"];
const NAME_HEADERS = ["player", "name", "player name", "full name", "athlete", "players"];
const FIRST_HEADERS = ["first", "first name", "firstname"];
const LAST_HEADERS = ["last", "last name", "lastname", "surname"];
const NUMBER_HEADERS = ["#", "number", "no", "no.", "num", "jersey", "jersey #", "jersey number"];
// A few column names that say "this row is the header", for sheets with no name heading.
const STAT_HEADERS = ["gp", "pa", "ab", "avg", "obp", "ops", "slg", "ip", "era", "whip", "bf", "tc", "fpct"];

const isGroupRow = (row: string[]) => {
  const filled = row.filter((c) => c.trim());
  return filled.length > 0 && filled.every((c) => GROUPS.includes(c.trim().toLowerCase()));
};

/** "Smith, Jake", "Jake Smith #12", "#12 Jake Smith", "J Smith" → parts. */
export function splitPlayerName(raw: string): { name: string; first: string | null; last: string | null; jersey: string | null } {
  let s = raw.replace(/\s+/g, " ").trim();
  let jersey: string | null = null;
  const num = s.match(/(?:^|\s)#\s*(\d{1,3})(?=\s|$)|\((\d{1,3})\)/);
  if (num) {
    jersey = num[1] ?? num[2] ?? null;
    s = s.replace(num[0], " ").replace(/\s+/g, " ").trim();
  }
  if (s.includes(",")) {
    const [last, first] = s.split(",").map((x) => x.trim());
    return { name: `${first} ${last}`.trim(), first: first || null, last: last || null, jersey };
  }
  const parts = s.split(" ");
  return { name: s, first: parts.length > 1 ? parts.slice(0, -1).join(" ") : null, last: parts.length > 1 ? parts.at(-1)! : s || null, jersey };
}

function guessKind(columns: StatColumn[]): StatSheetKind {
  const groups = new Set(columns.map((c) => c.group?.toLowerCase()).filter(Boolean));
  if (groups.size > 1) return "mixed";
  const g = [...groups][0];
  if (g === "pitching") return "pitching";
  if (g === "fielding" || g === "catching" || g === "defense") return "fielding";
  if (g === "batting" || g === "hitting") return "batting";
  const labels = new Set(columns.map((c) => c.label.toLowerCase()));
  if (["ip", "era", "whip", "bf"].some((x) => labels.has(x))) return "pitching";
  if (["tc", "fpct", "po", "e"].filter((x) => labels.has(x)).length >= 2 && !labels.has("ab")) return "fielding";
  return "batting";
}

/** Read a pasted stat table. Returns null when there's no recognisable header or no players. */
export function parseStatSheet(text: string): ParsedStatSheet | null {
  const grid = splitDelimited(text);
  if (grid.length < 2) return null;
  const lower = (row: string[]) => row.map((c) => c.trim().toLowerCase());
  const headerAt = grid.findIndex((row) => {
    const l = lower(row);
    return (
      l.some((c) => NAME_HEADERS.includes(c) || LAST_HEADERS.includes(c)) ||
      l.filter((c) => STAT_HEADERS.includes(c)).length >= 2
    );
  });
  if (headerAt < 0) return null;
  const header = grid[headerAt]!;
  const h = lower(header);

  // The group row (Batting / Pitching / Fielding) sits just above; each group runs until the next.
  const groupRow = headerAt > 0 && isGroupRow(grid[headerAt - 1]!) ? grid[headerAt - 1]! : null;
  const groupOf: (string | null)[] = [];
  let current: string | null = null;
  for (let i = 0; i < header.length; i++) {
    const g = groupRow?.[i]?.trim();
    if (g) current = g[0]!.toUpperCase() + g.slice(1).toLowerCase();
    groupOf.push(current);
  }

  const nameCol = h.findIndex((c) => NAME_HEADERS.includes(c));
  const firstCol = h.findIndex((c) => FIRST_HEADERS.includes(c));
  const lastCol = h.findIndex((c) => LAST_HEADERS.includes(c));
  const numCol = h.findIndex((c) => NUMBER_HEADERS.includes(c));
  // No name heading at all: the first column holds the names.
  const fallbackName = nameCol < 0 && lastCol < 0 ? 0 : -1;
  const skip = new Set([nameCol, firstCol, lastCol, numCol, fallbackName].filter((i) => i >= 0));
  const statIdx = header.map((_, i) => i).filter((i) => !skip.has(i) && header[i]!.trim());

  const columns: StatColumn[] = statIdx.map((i) => ({ label: header[i]!.trim(), group: groupOf[i] ?? null }));
  const rows: StatSheetRow[] = [];
  for (const row of grid.slice(headerAt + 1)) {
    const first = row[0]?.trim().toLowerCase() ?? "";
    if (first.startsWith("glossary")) break;
    if (isGroupRow(row) || lower(row).join("|") === h.join("|")) continue; // a repeated heading
    const values = statIdx.map((i) => row[i]?.trim() ?? "");
    if (!values.some(Boolean)) continue;
    let who: ReturnType<typeof splitPlayerName>;
    if (nameCol >= 0 || fallbackName >= 0) who = splitPlayerName(row[nameCol >= 0 ? nameCol : fallbackName] ?? "");
    else {
      const f = row[firstCol]?.trim() ?? "";
      const l = row[lastCol]?.trim() ?? "";
      who = { name: `${f} ${l}`.trim(), first: f || null, last: l || null, jersey: null };
    }
    const jersey = numCol >= 0 ? (row[numCol]?.replace(/[^\d]/g, "") || null) : who.jersey;
    const total = /^(team )?totals?$/i.test(who.name) || /^totals?$/i.test(row[numCol >= 0 ? numCol : 0]?.trim() ?? "");
    if (!who.name && !total) continue;
    rows.push({ name: total ? "Team totals" : who.name, first: total ? null : who.first, last: total ? null : who.last, jersey: total ? null : jersey, values, total });
  }
  if (!rows.some((r) => !r.total) || !columns.length) return null;
  return { columns, rows, kind: guessKind(columns) };
}

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");

export interface NameCandidate {
  id: string;
  firstName: string;
  lastName: string;
  jerseyNumber?: string | null;
}

/**
 * Find the player a stat-sheet row means: full name (either order), then "J Smith", then a last
 * name that only one player has, then the jersey number to break a tie. Null when unsure.
 */
export function matchPlayer(row: Pick<StatSheetRow, "name" | "first" | "last" | "jersey">, players: NameCandidate[]): string | null {
  const full = norm(row.name);
  const pick = (list: NameCandidate[]) => {
    if (list.length === 1) return list[0]!.id;
    if (list.length > 1 && row.jersey) {
      const byNumber = list.filter((p) => p.jerseyNumber && p.jerseyNumber === row.jersey);
      if (byNumber.length === 1) return byNumber[0]!.id;
    }
    return null;
  };
  const exact = players.filter((p) => norm(p.firstName + p.lastName) === full || norm(p.lastName + p.firstName) === full);
  if (exact.length) return pick(exact);
  const last = row.last ? norm(row.last) : "";
  const first = row.first ? norm(row.first) : "";
  if (last && first) {
    // "J Smith" or a nickname that starts the same: same last name, first names agree on the start.
    const close = players.filter((p) => norm(p.lastName) === last && (norm(p.firstName).startsWith(first) || first.startsWith(norm(p.firstName)) || first.length === 1 && norm(p.firstName)[0] === first));
    if (close.length) return pick(close);
  }
  if (last && !first) return pick(players.filter((p) => norm(p.lastName) === last));
  return null;
}

/** Sortable number from a stat cell: ".312", "45.2%", "12.1" innings, "-" → null. */
export function statNumber(cell: string): number | null {
  const s = cell.trim().replace(/,/g, "");
  if (!s || s === "-" || s === "—" || /^n\/?a$/i.test(s)) return null;
  const m = s.match(/^-?\d*\.?\d+/);
  return m ? Number(m[0]) : null;
}

/** The same letters mean "allowed" on a pitching sheet. */
export const GC_PITCHING_GLOSSARY: Record<string, string> = {
  H: "Hits allowed",
  R: "Runs allowed",
  BB: "Walks allowed",
  SO: "Strikeouts",
  "K-L": "Strikeouts looking",
  HR: "Home runs allowed",
  HBP: "Batters hit by pitch",
  SB: "Stolen bases allowed",
  CS: "Runners caught stealing",
  PIK: "Runners picked off",
  GP: "Games pitched",
};

/** What a column means, given whether it sits in a pitching group or sheet. */
export const statColumnHelp = (label: string, pitching: boolean) => (pitching ? GC_PITCHING_GLOSSARY[label] : undefined) ?? GC_GLOSSARY[label];

/** What GameChanger's column abbreviations mean, for header tooltips. */
export const GC_GLOSSARY: Record<string, string> = {
  GP: "Games played",
  PA: "Plate appearances",
  AB: "At-bats",
  AVG: "Batting average",
  OBP: "On-base percentage",
  OPS: "On-base plus slugging",
  SLG: "Slugging percentage",
  H: "Hits",
  "1B": "Singles",
  "2B": "Doubles",
  "3B": "Triples",
  HR: "Home runs",
  RBI: "Runs batted in",
  R: "Runs",
  BB: "Walks",
  SO: "Strikeouts",
  "K-L": "Strikeouts looking",
  HBP: "Hit by pitch",
  SAC: "Sacrifice hits",
  SF: "Sacrifice flies",
  ROE: "Reached on error",
  FC: "Reached on fielder's choice",
  SB: "Stolen bases",
  "SB%": "Stolen base percentage",
  CS: "Caught stealing",
  PIK: "Picked off",
  QAB: "Quality at-bats",
  "QAB%": "Quality at-bats per plate appearance",
  "PA/BB": "Plate appearances per walk",
  "BB/K": "Walks per strikeout",
  "C%": "Contact rate",
  HHB: "Hard-hit balls",
  "LD%": "Line drive rate",
  "FB%": "Fly ball rate",
  "GB%": "Ground ball rate",
  BABIP: "Batting average on balls in play",
  "BA/RISP": "Batting average with runners in scoring position",
  LOB: "Runners left on base",
  "2OUTRBI": "Two-out RBIs",
  XBH: "Extra-base hits",
  TB: "Total bases",
  "PS": "Pitches seen",
  "PS/PA": "Pitches seen per plate appearance",
  "2S+3": "Plate appearances lasting 3+ pitches after 2 strikes",
  "2S+3%": "Share of two-strike plate appearances lasting 3+ more pitches",
  "6+": "Plate appearances of 6 or more pitches",
  "6+%": "Share of plate appearances of 6 or more pitches",
  "AB/HR": "At-bats per home run",
  GIDP: "Grounded into double plays",
  GITP: "Grounded into triple plays",
  CI: "Reached on catcher's interference",
  IP: "Innings pitched",
  GS: "Games started",
  BF: "Batters faced",
  "#P": "Pitches thrown",
  W: "Wins",
  L: "Losses",
  SV: "Saves",
  SVO: "Save opportunities",
  BS: "Blown saves",
  "SV%": "Save percentage",
  ER: "Earned runs",
  ERA: "Earned run average",
  WHIP: "Walks plus hits per inning",
  BK: "Balks",
  WP: "Wild pitches",
  "LOO": "Leadoff batters out",
  "1ST2OUT": "Innings with the first two batters out",
  "123INN": "1-2-3 innings",
  "<13": "Innings of fewer than 13 pitches",
  BAA: "Batting average against",
  "P/IP": "Pitches per inning",
  "P/BF": "Pitches per batter faced",
  "<3%": "Batters faced who were done in 3 pitches or fewer",
  LOBB: "Leadoff walks",
  LOBBS: "Leadoff walks that scored",
  SM: "Swings and misses",
  "SM%": "Swing and miss rate",
  "K/BF": "Strikeouts per batter faced",
  "K/BB": "Strikeouts per walk",
  "S%": "Strike percentage",
  FPS: "First-pitch strikes",
  "FPS%": "First-pitch strike percentage",
  "FPSO%": "Batters out after a first-pitch strike",
  "FPSW%": "Batters walked after a first-pitch strike",
  "FPSH%": "Hits allowed after a first-pitch strike",
  "BB/INN": "Walks per inning",
  "0BBINN": "Innings with no walks",
  BBS: "Walks that scored",
  TC: "Total chances",
  A: "Assists",
  PO: "Putouts",
  E: "Errors",
  DP: "Double plays",
  TP: "Triple plays",
  FPCT: "Fielding percentage",
  INN: "Innings played",
  PB: "Passed balls",
  "SB-ATT": "Stolen bases allowed out of attempts",
  "CS%": "Caught stealing percentage",
};
