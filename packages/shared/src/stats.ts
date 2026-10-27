/**
 * Stats engine. Every number is computed from replayed game records, never typed in,
 * so a corrected pitch updates the stats and the clips together.
 */
import type { EventRecord, GameReplay, PaRecord, PitchRecord, RunRecord } from "./gameState.js";
import { HIT_OUTCOMES, NON_AB_OUTCOMES, STRIKEOUT_OUTCOMES, type PaOutcome } from "./types.js";

export interface BattingLine {
  G: number;
  PA: number;
  AB: number;
  H: number;
  "1B": number;
  "2B": number;
  "3B": number;
  HR: number;
  R: number;
  RBI: number;
  BB: number;
  IBB: number;
  HBP: number;
  SO: number;
  SF: number;
  SH: number;
  SB: number;
  CS: number;
  ROE: number;
  GIDP: number;
  pitchesSeen: number;
}

export interface BattingRates {
  AVG: number | null;
  OBP: number | null;
  SLG: number | null;
  OPS: number | null;
  ISO: number | null;
  BABIP: number | null;
  "K%": number | null;
  "BB%": number | null;
  "P/PA": number | null;
}

export interface PitchingLine {
  G: number;
  GS: number;
  outs: number;
  BF: number;
  H: number;
  R: number;
  ER: number;
  BB: number;
  IBB: number;
  HBP: number;
  SO: number;
  HR: number;
  pitches: number;
  strikes: number;
  firstPitchStrikes: number;
  /** Batters faced who saw at least one pitch (denominator for first-pitch strike %). */
  battersWithPitch: number;
  whiffs: number;
  swings: number;
  groundBalls: number;
  flyBalls: number;
}

export interface PitchingRates {
  IP: string;
  ERA: number | null;
  WHIP: number | null;
  "K/9": number | null;
  "BB/9": number | null;
  "K%": number | null;
  "BB%": number | null;
  "Strike%": number | null;
  "FPS%": number | null;
  "Whiff%": number | null;
}

/** Extra per-pitch details stored alongside the log (not needed by the state engine). */
export interface PitchDetail {
  entryId: string;
  battedBallType?: string | null;
}

export const emptyBattingLine = (): BattingLine => ({
  G: 0,
  PA: 0,
  AB: 0,
  H: 0,
  "1B": 0,
  "2B": 0,
  "3B": 0,
  HR: 0,
  R: 0,
  RBI: 0,
  BB: 0,
  IBB: 0,
  HBP: 0,
  SO: 0,
  SF: 0,
  SH: 0,
  SB: 0,
  CS: 0,
  ROE: 0,
  GIDP: 0,
  pitchesSeen: 0,
});

export const emptyPitchingLine = (): PitchingLine => ({
  G: 0,
  GS: 0,
  outs: 0,
  BF: 0,
  H: 0,
  R: 0,
  ER: 0,
  BB: 0,
  IBB: 0,
  HBP: 0,
  SO: 0,
  HR: 0,
  pitches: 0,
  strikes: 0,
  firstPitchStrikes: 0,
  battersWithPitch: 0,
  whiffs: 0,
  swings: 0,
  groundBalls: 0,
  flyBalls: 0,
});

function addOutcome(line: BattingLine, outcome: PaOutcome) {
  if (!NON_AB_OUTCOMES.includes(outcome)) line.AB++;
  if (HIT_OUTCOMES.includes(outcome)) line.H++;
  switch (outcome) {
    case "single":
      line["1B"]++;
      break;
    case "double":
      line["2B"]++;
      break;
    case "triple":
      line["3B"]++;
      break;
    case "home_run":
      line.HR++;
      break;
    case "walk":
      line.BB++;
      break;
    case "intentional_walk":
      line.BB++;
      line.IBB++;
      break;
    case "hit_by_pitch":
      line.HBP++;
      break;
    case "sac_fly":
      line.SF++;
      break;
    case "sac_bunt":
      line.SH++;
      break;
    case "reached_on_error":
      line.ROE++;
      break;
    case "double_play":
      line.GIDP++;
      break;
  }
  if (STRIKEOUT_OUTCOMES.includes(outcome)) line.SO++;
}

/** Batting lines per player for one replayed game. */
export function battingLinesForGame(replay: GameReplay): Map<string, BattingLine> {
  const lines = new Map<string, BattingLine>();
  const get = (id: string) => {
    let l = lines.get(id);
    if (!l) {
      l = emptyBattingLine();
      l.G = 1;
      lines.set(id, l);
    }
    return l;
  };
  for (const pa of replay.plateAppearances) {
    const l = get(pa.batterId);
    l.pitchesSeen += pa.pitchEntryIds.length;
    if (pa.outcome === null) continue;
    l.PA++;
    addOutcome(l, pa.outcome);
    l.RBI += pa.rbi;
  }
  for (const r of replay.runs) get(r.playerId).R++;
  for (const ev of replay.events) {
    for (const m of ev.runnerMoves) {
      if (ev.type === "stolen_base" && m.to !== "out") get(m.playerId).SB++;
      if (ev.type === "caught_stealing" && m.to === "out") get(m.playerId).CS++;
    }
  }
  // Players who were in the lineup but never batted still played the game.
  for (const side of ["away", "home"] as const) {
    for (const s of replay.state.lineups[side]) get(s.playerId);
  }
  return lines;
}

/** Pitching lines per pitcher for one replayed game. */
export function pitchingLinesForGame(
  replay: GameReplay,
  starters: { away: string; home: string },
  details: PitchDetail[] = [],
): Map<string, PitchingLine> {
  const detailById = new Map(details.map((d) => [d.entryId, d]));
  const lines = new Map<string, PitchingLine>();
  const get = (id: string) => {
    let l = lines.get(id);
    if (!l) {
      l = emptyPitchingLine();
      l.G = 1;
      lines.set(id, l);
    }
    return l;
  };
  get(starters.away).GS = 1;
  get(starters.home).GS = 1;

  for (const p of replay.pitches) {
    const l = get(p.pitcherId);
    l.pitches++;
    if (p.isStrike) l.strikes++;
    if (p.pitchOfPa === 1) {
      l.battersWithPitch++;
      if (p.isStrike) l.firstPitchStrikes++;
    }
    const swing = ["swinging_strike", "foul", "foul_tip", "foul_bunt", "in_play"].includes(p.result);
    if (swing) l.swings++;
    if (p.result === "swinging_strike") l.whiffs++;
    const bb = detailById.get(p.entryId)?.battedBallType;
    if (p.result === "in_play" && bb) {
      if (bb === "ground_ball") l.groundBalls++;
      if (bb === "fly_ball" || bb === "popup") l.flyBalls++;
    }
  }
  for (const pa of replay.plateAppearances) {
    if (pa.outcome === null) continue;
    const l = get(pa.pitcherId);
    l.BF++;
    if (HIT_OUTCOMES.includes(pa.outcome)) l.H++;
    if (pa.outcome === "home_run") l.HR++;
    if (pa.outcome === "walk" || pa.outcome === "intentional_walk") l.BB++;
    if (pa.outcome === "intentional_walk") l.IBB++;
    if (pa.outcome === "hit_by_pitch") l.HBP++;
    if (STRIKEOUT_OUTCOMES.includes(pa.outcome)) l.SO++;
  }
  for (const r of replay.runs) {
    const l = get(r.responsiblePitcherId);
    l.R++;
    if (r.earned) l.ER++;
  }
  for (const [id, outs] of Object.entries(replay.pitcherOuts)) get(id).outs += outs;
  return lines;
}

export function addBatting(a: BattingLine, b: BattingLine): BattingLine {
  const out = { ...a };
  for (const k of Object.keys(b) as (keyof BattingLine)[]) out[k] += b[k];
  return out;
}

export function addPitching(a: PitchingLine, b: PitchingLine): PitchingLine {
  const out = { ...a };
  for (const k of Object.keys(b) as (keyof PitchingLine)[]) out[k] += b[k];
  return out;
}

const div = (n: number, d: number): number | null => (d > 0 ? n / d : null);

export function battingRates(l: BattingLine): BattingRates {
  const TB = l["1B"] + 2 * l["2B"] + 3 * l["3B"] + 4 * l.HR;
  const AVG = div(l.H, l.AB);
  const OBP = div(l.H + l.BB + l.HBP, l.AB + l.BB + l.HBP + l.SF);
  const SLG = div(TB, l.AB);
  return {
    AVG,
    OBP,
    SLG,
    OPS: OBP !== null && SLG !== null ? OBP + SLG : null,
    ISO: SLG !== null && AVG !== null ? SLG - AVG : null,
    BABIP: div(l.H - l.HR, l.AB - l.SO - l.HR + l.SF),
    "K%": div(l.SO, l.PA),
    "BB%": div(l.BB, l.PA),
    "P/PA": div(l.pitchesSeen, l.PA),
  };
}

/** Innings pitched in scorebook notation: 17 outs -> "5.2". */
export function formatIp(outs: number): string {
  return `${Math.floor(outs / 3)}.${outs % 3}`;
}

/**
 * @param inningsPerGame regulation length used for ERA and per-9 rates. Most amateur and
 * high-school leagues play 7; pass 9 for full-length games.
 */
export function pitchingRates(l: PitchingLine, inningsPerGame = 7): PitchingRates {
  const ip = l.outs / 3;
  return {
    IP: formatIp(l.outs),
    ERA: div(l.ER * inningsPerGame, ip),
    WHIP: div(l.BB + l.H, ip),
    "K/9": div(l.SO * 9, ip),
    "BB/9": div(l.BB * 9, ip),
    "K%": div(l.SO, l.BF),
    "BB%": div(l.BB, l.BF),
    "Strike%": div(l.strikes, l.pitches),
    "FPS%": div(l.firstPitchStrikes, l.battersWithPitch),
    "Whiff%": div(l.whiffs, l.swings),
  };
}

/** ".312" style for rate stats, "-" for undefined. */
export function formatAvg(v: number | null): string {
  if (v === null) return "-";
  const s = v.toFixed(3);
  return s.startsWith("0") ? s.slice(1) : s;
}

export function formatPct(v: number | null, digits = 1): string {
  return v === null ? "-" : `${(v * 100).toFixed(digits)}%`;
}

export function formatNum(v: number | null, digits = 2): string {
  return v === null ? "-" : v.toFixed(digits);
}

/** Re-exports so consumers can type helper functions without importing gameState. */
export type { EventRecord, PaRecord, PitchRecord, RunRecord };
