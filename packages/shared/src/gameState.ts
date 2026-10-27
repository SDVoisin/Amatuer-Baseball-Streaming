/**
 * Game-state engine.
 *
 * A game is stored as an ordered log of entries (pitches, plate-appearance results without a
 * pitch, and between-pitch events). Replaying the log produces the full game state at every
 * moment: count, outs, runners, score, who is batting and pitching. Plate appearances, pitch
 * context (count before the pitch, runners on, etc.) and runs are all derived here, so the
 * scorer only ever records what happened and the system works out the rest.
 *
 * The engine is pure and deterministic: same log in, same records out. The API re-runs it on
 * every change to a game's log, which is what keeps clips and stats in agreement.
 */
import {
  type BaseFrom,
  type BaseTo,
  type GameEventType,
  type Half,
  type PaOutcome,
  type PitchResult,
  type Position,
  type RunnerMove,
  HIT_OUTCOMES,
  STRIKEOUT_OUTCOMES,
} from "./types.js";

export type TeamSide = "away" | "home";

export interface LineupSlot {
  playerId: string;
  position: Position;
}

export interface Lineups {
  /** Batting order, 9 (or more, for leagues with extra hitters) slots. */
  away: LineupSlot[];
  home: LineupSlot[];
  /** Starting pitchers. Needed even when the pitcher also bats. */
  awayPitcherId: string;
  homePitcherId: string;
}

export interface PitchEntry {
  kind: "pitch";
  id: string;
  result: PitchResult;
  /** Required when the pitch ends the plate appearance with a ball in play;
   *  optional override otherwise (e.g. "strikeout_reached" on a dropped third strike). */
  outcome?: PaOutcome;
  /** Optional override of where every runner ended up. Defaults follow standard scoring. */
  moves?: RunnerMove[];
  /** Optional RBI override for the plate appearance this pitch ends. */
  rbi?: number;
  /** Allow runs to count on a play that makes the third out (a "time play"). */
  runsCountOnThirdOut?: boolean;
}

export interface PaResultEntry {
  /** A plate appearance that ends without a pitch, e.g. an automatic intentional walk. */
  kind: "pa_result";
  id: string;
  outcome: PaOutcome;
  moves?: RunnerMove[];
  rbi?: number;
}

export interface EventEntry {
  kind: "event";
  id: string;
  type: GameEventType;
  moves?: RunnerMove[];
  /** substitution / pitching_change details */
  team?: TeamSide;
  /** 0-based batting-order slot that the new player takes over */
  slot?: number;
  playerId?: string;
  position?: Position;
  /** For a pinch runner: the base whose runner is replaced by playerId. */
  replaceRunnerOn?: 1 | 2 | 3;
}

export type LogEntry = PitchEntry | PaResultEntry | EventEntry;

export interface Runner {
  playerId: string;
  /** Pitcher charged if this runner scores. */
  responsiblePitcherId: string;
  /** False once the runner reached base on an error (their run becomes unearned). */
  earned: boolean;
}

export type Bases = { 1?: Runner; 2?: Runner; 3?: Runner };

export interface GameState {
  inning: number;
  half: Half;
  outs: number;
  balls: number;
  strikes: number;
  bases: Bases;
  score: { away: number; home: number };
  lineups: { away: LineupSlot[]; home: LineupSlot[] };
  battingIndex: { away: number; home: number };
  pitcher: { away: string; home: string };
}

/** Snapshot of the situation before a pitch or a plate appearance. */
export interface Situation {
  inning: number;
  half: Half;
  outs: number;
  balls: number;
  strikes: number;
  /** Bit mask of occupied bases: 1 = first, 2 = second, 4 = third. */
  basesMask: number;
  runnerIds: { 1?: string; 2?: string; 3?: string };
  scoreBatting: number;
  scoreFielding: number;
}

export interface PitchRecord {
  entryId: string;
  paIndex: number;
  pitchOfPa: number; // 1-based
  pitchOfGameForPitcher: number; // 1-based
  battingSide: TeamSide;
  batterId: string;
  pitcherId: string;
  catcherId: string | null;
  result: PitchResult;
  isStrike: boolean;
  before: Situation;
  /** True if this pitch ended the plate appearance. */
  endsPa: boolean;
}

export interface RunRecord {
  entryId: string;
  playerId: string;
  responsiblePitcherId: string;
  earned: boolean;
  battingSide: TeamSide;
}

export interface PaRecord {
  index: number;
  battingSide: TeamSide;
  batterId: string;
  pitcherId: string;
  before: Situation;
  pitchEntryIds: string[];
  /** Null when the half-inning ended (e.g. caught stealing) before the batter finished. */
  outcome: PaOutcome | null;
  rbi: number;
  outsOnPlay: number;
  runs: RunRecord[];
  /** Entry that ended the plate appearance. */
  endEntryId: string;
}

export interface EventRecord {
  entryId: string;
  type: GameEventType;
  battingSide: TeamSide;
  pitcherId: string;
  before: Situation;
  /** Players who moved, in the order of the moves. */
  runnerMoves: { playerId: string; from: BaseFrom; to: BaseTo }[];
  runs: RunRecord[];
  outsOnPlay: number;
}

export interface GameReplay {
  state: GameState;
  plateAppearances: PaRecord[];
  pitches: PitchRecord[];
  events: EventRecord[];
  runs: RunRecord[];
  /** Outs recorded while each pitcher was on the mound (for innings pitched). */
  pitcherOuts: Record<string, number>;
  /** Plate appearance currently in progress, if any. */
  currentPa: { batterId: string; pitcherId: string; pitchEntryIds: string[] } | null;
}

export class GameLogError extends Error {
  constructor(
    public readonly entryId: string,
    message: string,
  ) {
    super(`Entry ${entryId}: ${message}`);
    this.name = "GameLogError";
  }
}

const STRIKE_RESULTS: ReadonlySet<PitchResult> = new Set([
  "called_strike",
  "swinging_strike",
  "foul",
  "foul_tip",
  "foul_bunt",
  "in_play",
]);

export function isStrikeResult(result: PitchResult): boolean {
  return STRIKE_RESULTS.has(result);
}

const BALL_IN_PLAY_OUTCOMES: ReadonlySet<PaOutcome> = new Set<PaOutcome>([
  "single",
  "double",
  "triple",
  "home_run",
  "groundout",
  "flyout",
  "lineout",
  "popout",
  "sac_fly",
  "sac_bunt",
  "fielders_choice",
  "double_play",
  "triple_play",
  "reached_on_error",
]);

export function initialState(lineups: Lineups): GameState {
  return {
    inning: 1,
    half: "top",
    outs: 0,
    balls: 0,
    strikes: 0,
    bases: {},
    score: { away: 0, home: 0 },
    lineups: {
      away: lineups.away.map((s) => ({ ...s })),
      home: lineups.home.map((s) => ({ ...s })),
    },
    battingIndex: { away: 0, home: 0 },
    pitcher: { away: lineups.awayPitcherId, home: lineups.homePitcherId },
  };
}

export const battingSideOf = (half: Half): TeamSide => (half === "top" ? "away" : "home");
export const fieldingSideOf = (half: Half): TeamSide => (half === "top" ? "home" : "away");

export function currentBatterId(state: GameState): string {
  const side = battingSideOf(state.half);
  const order = state.lineups[side];
  const slot = order[state.battingIndex[side] % order.length];
  if (!slot) throw new Error("Empty lineup");
  return slot.playerId;
}

export function currentPitcherId(state: GameState): string {
  return state.pitcher[fieldingSideOf(state.half)];
}

export function currentCatcherId(state: GameState): string | null {
  const fielding = state.lineups[fieldingSideOf(state.half)];
  return fielding.find((s) => s.position === "C")?.playerId ?? null;
}

/** Defensive alignment of the fielding team, by position. */
export function fieldersOf(state: GameState): Partial<Record<Position, string>> {
  const side = fieldingSideOf(state.half);
  const out: Partial<Record<Position, string>> = { P: state.pitcher[side] };
  for (const s of state.lineups[side]) {
    if (s.position !== "DH" && s.position !== "P") out[s.position] = s.playerId;
  }
  return out;
}

export function situationOf(state: GameState): Situation {
  const side = battingSideOf(state.half);
  const other = fieldingSideOf(state.half);
  return {
    inning: state.inning,
    half: state.half,
    outs: state.outs,
    balls: state.balls,
    strikes: state.strikes,
    basesMask: (state.bases[1] ? 1 : 0) | (state.bases[2] ? 2 : 0) | (state.bases[3] ? 4 : 0),
    runnerIds: {
      ...(state.bases[1] && { 1: state.bases[1].playerId }),
      ...(state.bases[2] && { 2: state.bases[2].playerId }),
      ...(state.bases[3] && { 3: state.bases[3].playerId }),
    },
    scoreBatting: state.score[side],
    scoreFielding: state.score[other],
  };
}

/**
 * Standard-scoring default for where everyone ends up after a plate appearance.
 * The scorer can override any of it; these defaults just save taps.
 */
export function defaultMoves(outcome: PaOutcome, bases: Bases): RunnerMove[] {
  const on = (b: 1 | 2 | 3) => Boolean(bases[b]);
  const moves: RunnerMove[] = [];
  const advanceAll = (n: number) => {
    for (const b of [3, 2, 1] as const) {
      if (!on(b)) continue;
      const dest = b + n;
      moves.push({ from: b, to: dest >= 4 ? "H" : (dest as 1 | 2 | 3) });
    }
  };
  const forceAdvance = () => {
    // Batter takes first; only runners forced by those behind them move up one base.
    if (on(1)) {
      if (on(2)) {
        if (on(3)) moves.push({ from: 3, to: "H" });
        moves.push({ from: 2, to: 3 });
      }
      moves.push({ from: 1, to: 2 });
    }
  };
  const leadRunner = (): 1 | 2 | 3 | null => (on(3) ? 3 : on(2) ? 2 : on(1) ? 1 : null);

  switch (outcome) {
    case "walk":
    case "intentional_walk":
    case "hit_by_pitch":
    case "catcher_interference":
    case "strikeout_reached":
      forceAdvance();
      moves.push({ from: "B", to: 1 });
      break;
    case "single":
      advanceAll(1);
      moves.push({ from: "B", to: 1 });
      break;
    case "double":
      advanceAll(2);
      moves.push({ from: "B", to: 2 });
      break;
    case "triple":
      advanceAll(3);
      moves.push({ from: "B", to: 3 });
      break;
    case "home_run":
      advanceAll(4);
      moves.push({ from: "B", to: "H" });
      break;
    case "reached_on_error":
      advanceAll(1);
      moves.push({ from: "B", to: 1, earned: false });
      break;
    case "strikeout_swinging":
    case "strikeout_looking":
    case "groundout":
    case "flyout":
    case "lineout":
    case "popout":
      moves.push({ from: "B", to: "out" });
      break;
    case "sac_fly":
      if (on(3)) moves.push({ from: 3, to: "H" });
      moves.push({ from: "B", to: "out" });
      break;
    case "sac_bunt":
      advanceAll(1);
      moves.push({ from: "B", to: "out" });
      break;
    case "fielders_choice": {
      // Default: the forced runner from first is out; otherwise the lead runner.
      const victim = on(1) ? 1 : leadRunner();
      if (victim) moves.push({ from: victim, to: "out" });
      if (victim === 1) {
        // Remaining forced runners hold unless the scorer says otherwise.
      }
      moves.push({ from: "B", to: 1 });
      break;
    }
    case "double_play": {
      const victim = on(1) ? 1 : leadRunner();
      if (victim) moves.push({ from: victim, to: "out" });
      moves.push({ from: "B", to: "out" });
      break;
    }
    case "triple_play": {
      let outsNeeded = 2;
      for (const b of [1, 2, 3] as const) {
        if (on(b) && outsNeeded > 0) {
          moves.push({ from: b, to: "out" });
          outsNeeded--;
        }
      }
      moves.push({ from: "B", to: "out" });
      break;
    }
  }
  return moves;
}

/** Runs batted in for a plate appearance, by standard scoring defaults. */
function defaultRbi(outcome: PaOutcome, runsScored: number): number {
  if (outcome === "reached_on_error" || outcome === "double_play" || outcome === "triple_play") return 0;
  return runsScored;
}

interface ApplyResult {
  runs: RunRecord[];
  outs: number;
  moved: { playerId: string; from: BaseFrom; to: BaseTo }[];
}

/**
 * Apply runner moves to the bases. Runners not mentioned stay where they are.
 * The batter, if moving, is created as a new runner charged to the current pitcher.
 */
function applyMoves(
  state: GameState,
  moves: RunnerMove[],
  entryId: string,
  opts: { batterId?: string; batterEarned?: boolean; runsCountOnThirdOut?: boolean },
): ApplyResult {
  const side = battingSideOf(state.half);
  const pitcherId = currentPitcherId(state);
  const seen = new Set<BaseFrom>();
  for (const m of moves) {
    if (seen.has(m.from)) throw new GameLogError(entryId, `runner on ${m.from} moved twice`);
    seen.add(m.from);
    if (m.from !== "B" && !state.bases[m.from])
      throw new GameLogError(entryId, `no runner on base ${m.from}`);
    if (m.from === "B" && !opts.batterId) throw new GameLogError(entryId, "batter cannot move on this entry");
    if (typeof m.from === "number" && typeof m.to === "number" && m.to < m.from)
      throw new GameLogError(entryId, `runner cannot go backwards from ${m.from} to ${m.to}`);
  }

  const next: Bases = {};
  // Runners who don't move keep their base.
  for (const b of [1, 2, 3] as const) {
    const r = state.bases[b];
    if (r && !seen.has(b)) next[b] = r;
  }
  const result: ApplyResult = { runs: [], outs: 0, moved: [] };
  const scoring: { runner: Runner; earnedOverride?: boolean }[] = [];

  for (const m of moves) {
    const runner: Runner =
      m.from === "B"
        ? {
            playerId: opts.batterId!,
            responsiblePitcherId: pitcherId,
            earned: opts.batterEarned ?? true,
          }
        : state.bases[m.from]!;
    if (m.from === "B" && m.earned === false) runner.earned = false;
    result.moved.push({ playerId: runner.playerId, from: m.from, to: m.to });
    if (m.to === "out") {
      result.outs++;
    } else if (m.to === "H") {
      scoring.push({ runner, earnedOverride: m.from === "B" ? undefined : m.earned });
    } else {
      if (next[m.to]) throw new GameLogError(entryId, `two runners on base ${m.to}`);
      next[m.to] = runner;
    }
  }

  const outsAfter = state.outs + result.outs;
  const runsCount = outsAfter < 3 || opts.runsCountOnThirdOut === true;
  if (runsCount) {
    for (const s of scoring) {
      result.runs.push({
        entryId,
        playerId: s.runner.playerId,
        responsiblePitcherId: s.runner.responsiblePitcherId,
        earned: s.earnedOverride ?? s.runner.earned,
        battingSide: side,
      });
    }
    state.score[side] += result.runs.length;
  }
  state.bases = next;
  state.outs = Math.min(outsAfter, 3);
  return result;
}

function endHalfInningIfNeeded(state: GameState): boolean {
  if (state.outs < 3) return false;
  state.outs = 0;
  state.balls = 0;
  state.strikes = 0;
  state.bases = {};
  if (state.half === "top") {
    state.half = "bottom";
  } else {
    state.half = "top";
    state.inning++;
  }
  return true;
}

/** Replay a whole game log. Throws GameLogError on an impossible entry. */
export function replayGame(lineups: Lineups, log: readonly LogEntry[]): GameReplay {
  const state = initialState(lineups);
  const out: GameReplay = {
    state,
    plateAppearances: [],
    pitches: [],
    events: [],
    runs: [],
    pitcherOuts: {},
    currentPa: null,
  };
  const pitchCounts: Record<string, number> = {};
  let pa: { batterId: string; pitcherId: string; before: Situation; pitchEntryIds: string[] } | null = null;

  const creditOuts = (n: number) => {
    if (n <= 0) return;
    const p = currentPitcherId(state);
    out.pitcherOuts[p] = (out.pitcherOuts[p] ?? 0) + n;
  };

  const startPaIfNeeded = () => {
    if (pa) return pa;
    pa = {
      batterId: currentBatterId(state),
      pitcherId: currentPitcherId(state),
      before: situationOf(state),
      pitchEntryIds: [],
    };
    return pa;
  };

  const finishPa = (
    entryId: string,
    outcome: PaOutcome,
    moves: RunnerMove[] | undefined,
    rbiOverride: number | undefined,
    runsCountOnThirdOut: boolean | undefined,
  ) => {
    const cur = startPaIfNeeded();
    const resolved = moves ?? defaultMoves(outcome, state.bases);
    if (!resolved.some((m) => m.from === "B"))
      throw new GameLogError(entryId, "plate appearance result must say where the batter ended up");
    const side = battingSideOf(state.half);
    const applied = applyMoves(state, resolved, entryId, {
      batterId: cur.batterId,
      batterEarned: outcome !== "reached_on_error",
      runsCountOnThirdOut,
    });
    creditOuts(applied.outs);
    out.runs.push(...applied.runs);
    out.plateAppearances.push({
      index: out.plateAppearances.length,
      battingSide: side,
      batterId: cur.batterId,
      pitcherId: cur.pitcherId,
      before: cur.before,
      pitchEntryIds: cur.pitchEntryIds,
      outcome,
      rbi: rbiOverride ?? defaultRbi(outcome, applied.runs.length),
      outsOnPlay: applied.outs,
      runs: applied.runs,
      endEntryId: entryId,
    });
    state.battingIndex[side] = (state.battingIndex[side] + 1) % state.lineups[side].length;
    state.balls = 0;
    state.strikes = 0;
    pa = null;
    endHalfInningIfNeeded(state);
  };

  for (const entry of log) {
    if (entry.kind === "pitch") {
      const cur = startPaIfNeeded();
      const pitcherId = currentPitcherId(state);
      pitchCounts[pitcherId] = (pitchCounts[pitcherId] ?? 0) + 1;
      cur.pitchEntryIds.push(entry.id);
      const before = situationOf(state);
      const record: PitchRecord = {
        entryId: entry.id,
        paIndex: out.plateAppearances.length,
        pitchOfPa: cur.pitchEntryIds.length,
        pitchOfGameForPitcher: pitchCounts[pitcherId]!,
        battingSide: battingSideOf(state.half),
        batterId: cur.batterId,
        pitcherId,
        catcherId: currentCatcherId(state),
        result: entry.result,
        isStrike: isStrikeResult(entry.result),
        before,
        endsPa: false,
      };
      out.pitches.push(record);

      let ending: PaOutcome | null = null;
      switch (entry.result) {
        case "ball":
          state.balls++;
          if (state.balls >= 4) ending = "walk";
          break;
        case "called_strike":
          state.strikes++;
          if (state.strikes >= 3) ending = "strikeout_looking";
          break;
        case "swinging_strike":
        case "foul_tip":
        case "foul_bunt":
          state.strikes++;
          if (state.strikes >= 3) ending = "strikeout_swinging";
          break;
        case "foul":
          if (state.strikes < 2) state.strikes++;
          break;
        case "hit_by_pitch":
          ending = "hit_by_pitch";
          break;
        case "in_play":
          if (!entry.outcome) throw new GameLogError(entry.id, "a ball in play needs an outcome");
          if (!BALL_IN_PLAY_OUTCOMES.has(entry.outcome))
            throw new GameLogError(entry.id, `${entry.outcome} is not a ball-in-play outcome`);
          ending = entry.outcome;
          break;
      }

      if (entry.outcome && entry.result !== "in_play") {
        // Allowed overrides on a pitch that already ends the PA.
        const okOverride =
          (ending === "strikeout_swinging" || ending === "strikeout_looking") &&
          STRIKEOUT_OUTCOMES.includes(entry.outcome);
        const okWalk = ending === "walk" && entry.outcome === "walk";
        if (!ending) throw new GameLogError(entry.id, "outcome given on a pitch that does not end the at-bat");
        if (!okOverride && !okWalk && entry.outcome !== ending)
          throw new GameLogError(entry.id, `outcome ${entry.outcome} does not match a ${entry.result}`);
        ending = entry.outcome;
      }

      if (ending) {
        record.endsPa = true;
        finishPa(entry.id, ending, entry.moves, entry.rbi, entry.runsCountOnThirdOut);
      } else if (entry.moves?.length) {
        throw new GameLogError(entry.id, "runner moves on a pitch that does not end the at-bat belong in an event");
      }
    } else if (entry.kind === "pa_result") {
      finishPa(entry.id, entry.outcome, entry.moves, entry.rbi, false);
    } else {
      applyEvent(entry);
    }
  }

  function applyEvent(entry: EventEntry) {
    const before = situationOf(state);
    const side = battingSideOf(state.half);
    const rec: EventRecord = {
      entryId: entry.id,
      type: entry.type,
      battingSide: side,
      pitcherId: currentPitcherId(state),
      before,
      runnerMoves: [],
      runs: [],
      outsOnPlay: 0,
    };

    if (entry.type === "substitution" || entry.type === "pitching_change") {
      const team = entry.team;
      if (!team || !entry.playerId) throw new GameLogError(entry.id, "substitution needs team and playerId");
      if (entry.type === "pitching_change") state.pitcher[team] = entry.playerId;
      if (entry.slot !== undefined) {
        const order = state.lineups[team];
        if (entry.slot < 0 || entry.slot >= order.length) throw new GameLogError(entry.id, "bad lineup slot");
        const oldId = order[entry.slot]!.playerId;
        order[entry.slot] = {
          playerId: entry.playerId,
          position: entry.position ?? order[entry.slot]!.position,
        };
        // Pinch hitter mid-at-bat takes over the current plate appearance.
        if (pa && pa.batterId === oldId) pa.batterId = entry.playerId;
      } else if (entry.type === "substitution" && entry.position && entry.replaceRunnerOn === undefined) {
        // Defensive position change for a player already in the lineup.
        const slot = state.lineups[team].find((s) => s.playerId === entry.playerId);
        if (!slot) throw new GameLogError(entry.id, "player is not in the lineup");
        slot.position = entry.position;
      }
      if (entry.replaceRunnerOn !== undefined) {
        const r = state.bases[entry.replaceRunnerOn];
        if (!r) throw new GameLogError(entry.id, `no runner on ${entry.replaceRunnerOn} to replace`);
        state.bases[entry.replaceRunnerOn] = { ...r, playerId: entry.playerId };
      }
      out.events.push(rec);
      return;
    }

    if (!entry.moves || entry.moves.length === 0)
      throw new GameLogError(entry.id, `${entry.type} needs at least one runner move`);
    if (entry.moves.some((m) => m.from === "B"))
      throw new GameLogError(entry.id, "the batter cannot move on a between-pitch event");
    const applied = applyMoves(state, entry.moves, entry.id, {});
    creditOuts(applied.outs);
    rec.runnerMoves = applied.moved;
    rec.runs = applied.runs;
    rec.outsOnPlay = applied.outs;
    out.runs.push(...applied.runs);
    out.events.push(rec);

    if (state.outs >= 3) {
      // Half-inning ended mid at-bat: the batter's plate appearance does not count,
      // and the same batter leads off next inning with a fresh count.
      if (pa) {
        const cur: { batterId: string; pitcherId: string; before: Situation; pitchEntryIds: string[] } = pa;
        out.plateAppearances.push({
          index: out.plateAppearances.length,
          battingSide: side,
          batterId: cur.batterId,
          pitcherId: cur.pitcherId,
          before: cur.before,
          pitchEntryIds: cur.pitchEntryIds,
          outcome: null,
          rbi: 0,
          outsOnPlay: 0,
          runs: [],
          endEntryId: entry.id,
        });
        pa = null;
      }
      endHalfInningIfNeeded(state);
    }
  }

  const pending = pa as { batterId: string; pitcherId: string; pitchEntryIds: string[] } | null;
  out.currentPa = pending
    ? { batterId: pending.batterId, pitcherId: pending.pitcherId, pitchEntryIds: pending.pitchEntryIds }
    : null;
  return out;
}

export function isHit(outcome: PaOutcome | null): boolean {
  return outcome !== null && HIT_OUTCOMES.includes(outcome);
}
