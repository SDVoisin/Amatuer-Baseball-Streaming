/**
 * Request/response validation shared by the API and the web app.
 */
import { z } from "zod";
import {
  BATTED_BALL_TYPES,
  CAMERA_ANGLES,
  GAME_EVENT_TYPES,
  PA_OUTCOMES,
  PITCH_RESULTS,
  PITCH_TYPES,
  POSITIONS,
  ROLES,
} from "./types.js";

export const runnerMoveSchema = z.object({
  from: z.union([z.literal("B"), z.literal(1), z.literal(2), z.literal(3)]),
  to: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal("H"), z.literal("out")]),
  earned: z.boolean().optional(),
});

export const lineupSlotSchema = z.object({
  playerId: z.string().uuid(),
  position: z.enum(POSITIONS),
});

export const lineupsSchema = z.object({
  away: z.array(lineupSlotSchema).min(1).max(12),
  home: z.array(lineupSlotSchema).min(1).max(12),
  awayPitcherId: z.string().uuid(),
  homePitcherId: z.string().uuid(),
});

/** Pitch-level details the tagging console sends with each pitch. */
export const pitchDetailsSchema = z.object({
  pitchType: z.enum(PITCH_TYPES).nullish(),
  velocityMph: z.number().min(20).max(110).nullish(),
  /** Location relative to the strike zone: x -1..1 = plate edges (catcher's view), y 0..1 = bottom..top. */
  zoneX: z.number().min(-3).max(3).nullish(),
  zoneY: z.number().min(-2).max(3).nullish(),
  battedBallType: z.enum(BATTED_BALL_TYPES).nullish(),
  /** Spray direction in degrees: -45 = third-base line, 0 = center, 45 = first-base line. */
  sprayAngle: z.number().min(-90).max(90).nullish(),
  sprayDistanceFt: z.number().min(0).max(600).nullish(),
  /** Fielders who handled the ball (player ids). */
  fielderIds: z.array(z.string().uuid()).max(9).nullish(),
  /** Game-clock time of release, ms. */
  videoTimeMs: z.number().int().min(0).nullish(),
  /** Game-clock time the play ended, ms (balls in play). */
  playEndMs: z.number().int().min(0).nullish(),
  // Optional imported tracking data
  spinRpm: z.number().min(0).max(4000).nullish(),
  exitVeloMph: z.number().min(0).max(130).nullish(),
  launchAngle: z.number().min(-90).max(90).nullish(),
});

export const newPitchSchema = pitchDetailsSchema.extend({
  kind: z.literal("pitch"),
  result: z.enum(PITCH_RESULTS),
  outcome: z.enum(PA_OUTCOMES).optional(),
  moves: z.array(runnerMoveSchema).optional(),
  rbi: z.number().int().min(0).max(4).optional(),
  runsCountOnThirdOut: z.boolean().optional(),
});

export const newPaResultSchema = z.object({
  kind: z.literal("pa_result"),
  outcome: z.enum(PA_OUTCOMES),
  moves: z.array(runnerMoveSchema).optional(),
  rbi: z.number().int().min(0).max(4).optional(),
  videoTimeMs: z.number().int().min(0).nullish(),
});

export const newEventSchema = z.object({
  kind: z.literal("event"),
  type: z.enum(GAME_EVENT_TYPES),
  moves: z.array(runnerMoveSchema).optional(),
  team: z.enum(["away", "home"]).optional(),
  slot: z.number().int().min(0).max(11).optional(),
  playerId: z.string().uuid().optional(),
  position: z.enum(POSITIONS).optional(),
  replaceRunnerOn: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  videoTimeMs: z.number().int().min(0).nullish(),
});

export const newLogEntrySchema = z.discriminatedUnion("kind", [newPitchSchema, newPaResultSchema, newEventSchema]);
export type NewLogEntry = z.infer<typeof newLogEntrySchema>;

export const cameraAngleSchema = z.enum(CAMERA_ANGLES);
export const roleSchema = z.enum(ROLES);

/** Clip search filters (all optional, combined with AND). */
export const clipSearchSchema = z.object({
  kind: z.enum(["pitch", "plate_appearance", "defense", "baserunning", "manual"]).optional(),
  batterId: z.string().uuid().optional(),
  pitcherId: z.string().uuid().optional(),
  playerId: z.string().uuid().optional(),
  teamId: z.string().uuid().optional(),
  gameId: z.string().uuid().optional(),
  seasonId: z.string().uuid().optional(),
  dateFrom: z.string().date().optional(),
  dateTo: z.string().date().optional(),
  inning: z.coerce.number().int().min(1).max(30).optional(),
  balls: z.coerce.number().int().min(0).max(3).optional(),
  strikes: z.coerce.number().int().min(0).max(2).optional(),
  outs: z.coerce.number().int().min(0).max(2).optional(),
  runnersOn: z.enum(["empty", "on", "risp", "loaded"]).optional(),
  pitchType: z.enum(PITCH_TYPES).optional(),
  pitchResult: z.enum(PITCH_RESULTS).optional(),
  outcome: z.enum(PA_OUTCOMES).optional(),
  battedBallType: z.enum(BATTED_BALL_TYPES).optional(),
  batterHand: z.enum(["L", "R"]).optional(),
  pitcherHand: z.enum(["L", "R"]).optional(),
  minVelo: z.coerce.number().optional(),
  maxVelo: z.coerce.number().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ClipSearch = z.infer<typeof clipSearchSchema>;
