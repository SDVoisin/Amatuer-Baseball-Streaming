/**
 * Core baseball vocabulary shared by the API, the tagging console and the stats engine.
 * Every stat and every clip in the system is derived from these records.
 */

export const PITCH_RESULTS = [
  "ball",
  "called_strike",
  "swinging_strike",
  "foul",
  "foul_tip", // caught foul tip: always a strike, can be strike three
  "foul_bunt", // foul bunt: a strike, can be strike three
  "in_play",
  "hit_by_pitch",
] as const;
export type PitchResult = (typeof PITCH_RESULTS)[number];

export const PITCH_TYPES = [
  "fastball",
  "sinker",
  "cutter",
  "slider",
  "sweeper",
  "curveball",
  "changeup",
  "splitter",
  "knuckleball",
  "other",
] as const;
export type PitchType = (typeof PITCH_TYPES)[number];

export const BATTED_BALL_TYPES = ["ground_ball", "line_drive", "fly_ball", "popup", "bunt"] as const;
export type BattedBallType = (typeof BATTED_BALL_TYPES)[number];

/** How a plate appearance ended. */
export const PA_OUTCOMES = [
  "single",
  "double",
  "triple",
  "home_run",
  "walk",
  "intentional_walk",
  "hit_by_pitch",
  "strikeout_swinging",
  "strikeout_looking",
  "strikeout_reached", // dropped third strike, batter reaches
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
  "catcher_interference",
] as const;
export type PaOutcome = (typeof PA_OUTCOMES)[number];

export const HIT_OUTCOMES: readonly PaOutcome[] = ["single", "double", "triple", "home_run"];
export const STRIKEOUT_OUTCOMES: readonly PaOutcome[] = [
  "strikeout_swinging",
  "strikeout_looking",
  "strikeout_reached",
];
/** Outcomes that do not count as an official at-bat. */
export const NON_AB_OUTCOMES: readonly PaOutcome[] = [
  "walk",
  "intentional_walk",
  "hit_by_pitch",
  "sac_fly",
  "sac_bunt",
  "catcher_interference",
];

/** Between-pitch game events. */
export const GAME_EVENT_TYPES = [
  "stolen_base",
  "caught_stealing",
  "pickoff",
  "wild_pitch",
  "passed_ball",
  "balk",
  "defensive_indifference",
  "runner_advance_other",
  "runner_out_other",
  "substitution",
  "pitching_change",
] as const;
export type GameEventType = (typeof GAME_EVENT_TYPES)[number];

/** Bases a runner can occupy. "B" is the batter at the plate. */
export type BaseFrom = "B" | 1 | 2 | 3;
export type BaseTo = 1 | 2 | 3 | "H" | "out";

export interface RunnerMove {
  from: BaseFrom;
  to: BaseTo;
  /** False when the run is unearned (scorer's call). Defaults to true. */
  earned?: boolean;
}

export type Half = "top" | "bottom";

/** Fielding positions, by scorebook number. */
export const POSITIONS = ["P", "C", "1B", "2B", "3B", "SS", "LF", "CF", "RF", "DH"] as const;
export type Position = (typeof POSITIONS)[number];

export type Hand = "L" | "R" | "S";

export const CAMERA_ANGLES = ["cf", "high_home", "open_1b", "open_3b", "program", "other"] as const;
export type CameraAngle = (typeof CAMERA_ANGLES)[number];

export const CLIP_KINDS = ["pitch", "plate_appearance", "defense", "baserunning", "manual"] as const;
export type ClipKind = (typeof CLIP_KINDS)[number];

export const ROLES = ["admin", "operator", "coach", "player", "parent", "recruiter"] as const;
export type Role = (typeof ROLES)[number];
