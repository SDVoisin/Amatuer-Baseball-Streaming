/**
 * Plate discipline from charted pitches: where each pitch crossed the plate and what the hitter did.
 * Same definitions as the GLC Pitch Tracker so numbers carry over:
 *   - In the zone: inside the plate edges and between the bottom and top of the zone.
 *   - Swing decision: zone swing and disciplined take (out of the zone) are good decisions;
 *     chase and take in the zone are bad ones. PD score = good ÷ (good + bad).
 *   - Count leverage: hitter's counts, even counts and pitcher's counts.
 * Pitch locations use the tagging console's coordinates: x -1..1 = plate edges (catcher's view),
 * y 0..1 = bottom..top of the zone.
 */
import type { PaOutcome, PitchResult, PitchType } from "./types.js";

export const PITCH_TYPE_SHORT: Record<PitchType, string> = {
  fastball: "FB",
  sinker: "SI",
  cutter: "CT",
  slider: "SL",
  sweeper: "SW",
  curveball: "CB",
  changeup: "CH",
  splitter: "SP",
  knuckleball: "KN",
  other: "OT",
};

export const PA_OUTCOME_LABEL: Record<PaOutcome, string> = {
  single: "Single",
  double: "Double",
  triple: "Triple",
  home_run: "Home run",
  walk: "Walk",
  intentional_walk: "Intentional walk",
  hit_by_pitch: "Hit by pitch",
  strikeout_swinging: "Strikeout swinging",
  strikeout_looking: "Strikeout looking",
  strikeout_reached: "Strikeout, reached on dropped third strike",
  groundout: "Groundout",
  flyout: "Flyout",
  lineout: "Lineout",
  popout: "Popout",
  sac_fly: "Sacrifice fly",
  sac_bunt: "Sacrifice bunt",
  fielders_choice: "Fielder's choice",
  double_play: "Double play",
  triple_play: "Triple play",
  reached_on_error: "Reached on error",
  catcher_interference: "Catcher's interference",
};

/** One colour per pitch type, by short code, for charts and burned-in video. */
export const PITCH_COLORS: Record<string, string> = {
  FB: "#d31729",
  SI: "#e07b00",
  CT: "#8a5a00",
  SL: "#1f6fd1",
  SW: "#5b3fd1",
  CB: "#0f8a7a",
  CH: "#2e9d4f",
  SP: "#6b4f8a",
  KN: "#7a7f87",
  OT: "#7a7f87",
};

export const PITCH_RESULT_LABEL: Record<PitchResult, string> = {
  ball: "Ball",
  called_strike: "Called strike",
  swinging_strike: "Swinging strike",
  foul: "Foul",
  foul_tip: "Foul tip",
  foul_bunt: "Foul bunt",
  in_play: "In play",
  hit_by_pitch: "Hit by pitch",
};

const SWINGS = new Set<string>(["swinging_strike", "foul", "foul_tip", "foul_bunt", "in_play"]);
export const isSwing = (result: string) => SWINGS.has(result);
export const isWhiff = (result: string) => result === "swinging_strike";
export const isCsw = (result: string) => result === "called_strike" || result === "swinging_strike";

export const isInZone = (x: number | null | undefined, y: number | null | undefined): boolean | null =>
  x == null || y == null ? null : Math.abs(x) <= 1 && y >= 0 && y <= 1;

export type SwingDecision = "zone_swing" | "zone_take" | "chase" | "take";
export const SWING_DECISIONS: { key: SwingDecision; label: string; good: boolean }[] = [
  { key: "zone_swing", label: "Zone swing", good: true },
  { key: "take", label: "Disciplined take", good: true },
  { key: "chase", label: "Chase", good: false },
  { key: "zone_take", label: "Take in zone", good: false },
];

export function swingDecision(x: number | null | undefined, y: number | null | undefined, result: string): SwingDecision | null {
  const z = isInZone(x, y);
  if (z === null) return null;
  const sw = isSwing(result);
  return z ? (sw ? "zone_swing" : "zone_take") : sw ? "chase" : "take";
}

export type LeverageGroup = "hitter" | "even" | "pitcher";
export const LEVERAGE_GROUPS: { key: LeverageGroup; label: string; counts: string }[] = [
  { key: "hitter", label: "Hitter's counts", counts: "1-0, 2-0, 3-0, 3-1" },
  { key: "even", label: "Even counts", counts: "0-0, 1-1, 2-1, 3-2" },
  { key: "pitcher", label: "Pitcher's counts", counts: "0-1, 0-2, 1-2, 2-2" },
];

/** The count's leverage before the pitch. 2-1 and 3-2 count as even, as in the Pitch Tracker. */
export function countLeverage(balls: number, strikes: number): LeverageGroup {
  if ((balls >= 1 && strikes === 0) || (balls === 3 && strikes === 1)) return "hitter";
  if (strikes > balls || (balls === 2 && strikes === 2)) return "pitcher";
  return "even";
}

export interface ChartedPitch {
  x: number | null;
  y: number | null;
  result: string;
}

export interface Discipline {
  pitches: number;
  /** Pitches with a location charted: the base for zone-based rates. */
  located: number;
  swings: number;
  whiffs: number;
  inZone: number;
  outZone: number;
  zoneSwings: number;
  chases: number;
  zoneContact: number;
  good: number;
  bad: number;
  /** Rates as fractions (0–1); null when there's nothing to divide by. */
  zonePct: number | null;
  swingPct: number | null;
  zoneSwingPct: number | null;
  chasePct: number | null;
  /** Misses per swing. */
  whiffPct: number | null;
  /** Swinging strikes per pitch. */
  swStrPct: number | null;
  /** Called plus swinging strikes per pitch. */
  cswPct: number | null;
  zoneContactPct: number | null;
  /** Good decisions ÷ all decisions, 0–100 like the Pitch Tracker. */
  pdScore: number | null;
}

const rate = (n: number, d: number) => (d > 0 ? n / d : null);

export function summarizeDiscipline(pitches: ChartedPitch[]): Discipline {
  let swings = 0;
  let whiffs = 0;
  let csw = 0;
  let located = 0;
  let inZone = 0;
  let zoneSwings = 0;
  let chases = 0;
  let zoneContact = 0;
  for (const p of pitches) {
    const sw = isSwing(p.result);
    if (sw) swings++;
    if (isWhiff(p.result)) whiffs++;
    if (isCsw(p.result)) csw++;
    const z = isInZone(p.x, p.y);
    if (z === null) continue;
    located++;
    if (z) {
      inZone++;
      if (sw) {
        zoneSwings++;
        if (!isWhiff(p.result)) zoneContact++;
      }
    } else if (sw) chases++;
  }
  const outZone = located - inZone;
  const good = zoneSwings + (outZone - chases);
  const bad = chases + (inZone - zoneSwings);
  const pd = rate(good, good + bad);
  return {
    pitches: pitches.length,
    located,
    swings,
    whiffs,
    inZone,
    outZone,
    zoneSwings,
    chases,
    zoneContact,
    good,
    bad,
    zonePct: rate(inZone, located),
    swingPct: rate(swings, pitches.length),
    zoneSwingPct: rate(zoneSwings, inZone),
    chasePct: rate(chases, outZone),
    whiffPct: rate(whiffs, swings),
    swStrPct: rate(whiffs, pitches.length),
    cswPct: rate(csw, pitches.length),
    zoneContactPct: rate(zoneContact, zoneSwings),
    pdScore: pd === null ? null : Math.round(pd * 1000) / 10,
  };
}

/**
 * The 5×5 grid for zone heat maps: the middle 3×3 are the zone's thirds (row 1 = top), the outer
 * ring is just off the plate. Returns null for pitches outside the grid's reach or not charted.
 */
export const ZONE_GRID = { x: [-1.7, -1, -1 / 3, 1 / 3, 1, 1.7], y: [1.55, 1, 2 / 3, 1 / 3, 0, -0.55] } as const;
export function zoneCell(x: number | null | undefined, y: number | null | undefined): { row: number; col: number } | null {
  if (x == null || y == null) return null;
  // Zone edges count as in the zone, matching isInZone.
  const col = x < -1 ? 0 : x > 1 ? 4 : x < -1 / 3 ? 1 : x <= 1 / 3 ? 2 : 3;
  const row = y > 1 ? 0 : y < 0 ? 4 : y > 2 / 3 ? 1 : y >= 1 / 3 ? 2 : 3;
  return { row, col };
}
