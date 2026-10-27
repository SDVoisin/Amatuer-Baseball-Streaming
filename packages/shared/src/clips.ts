/**
 * Clip rules: turn the pitch log's timestamps into clip windows.
 *
 * All times here are on the GAME CLOCK in milliseconds (the clock the scorer's tablet stamps
 * against). Each camera's video file has an offset on that clock, so one clip window maps onto
 * every angle with `toAssetTime`.
 *
 * Clips are pointers (start/end), never re-encoded video, so changing a rule or nudging a
 * timestamp re-cuts every clip instantly.
 */
import type { EventRecord, PaRecord, PitchRecord } from "./gameState.js";
import type { ClipKind, GameEventType } from "./types.js";

export interface ClipRules {
  /** Pitch clip starts this long before the pitch mark. */
  pitchPreMs: number;
  /** ...and ends this long after it when the ball is not put in play. */
  pitchPostMs: number;
  /** End of a ball-in-play clip when the scorer did not mark the end of the play. */
  inPlayPostMs: number;
  /** Extra time after a marked end of play. */
  playEndPadMs: number;
  /** Plate-appearance clip starts this long before the first pitch. */
  paPreMs: number;
  /** A non-final pitch clip never runs into the next pitch's lead-in. */
  minGapBeforeNextPitchMs: number;
  /** Baserunning/event clips: before and after the event mark. */
  eventPreMs: number;
  eventPostMs: number;
}

export const DEFAULT_CLIP_RULES: ClipRules = {
  pitchPreMs: 3000,
  pitchPostMs: 5000,
  inPlayPostMs: 8000,
  playEndPadMs: 3000,
  paPreMs: 4000,
  minGapBeforeNextPitchMs: 1000,
  eventPreMs: 3000,
  eventPostMs: 6000,
};

/** Timing for one pitch, as marked by the scorer. */
export interface PitchMark {
  entryId: string;
  /** When the pitch was released (game clock, ms). */
  timeMs: number;
  /** Optional: when the play ended (ball dead), for balls in play. */
  playEndMs?: number | null;
  /** Player ids of fielders who handled the ball, for defensive clips. */
  fielderIds?: string[];
}

export interface EventMark {
  entryId: string;
  timeMs: number;
}

export type ClipRole = "batter" | "pitcher" | "catcher" | "fielder" | "runner";

export interface ClipSpec {
  kind: ClipKind;
  startMs: number;
  endMs: number;
  /** The log entry the clip belongs to (pitch entry, or the PA's last entry). */
  sourceEntryId: string;
  paIndex: number | null;
  players: { playerId: string; role: ClipRole }[];
  title: string;
}

const BASERUNNING_EVENTS: ReadonlySet<GameEventType> = new Set<GameEventType>([
  "stolen_base",
  "caught_stealing",
  "pickoff",
  "wild_pitch",
  "passed_ball",
  "balk",
  "defensive_indifference",
  "runner_advance_other",
  "runner_out_other",
]);

const outcomeLabel = (s: string) => s.replace(/_/g, " ");

/**
 * Build every automatic clip for a game: one per pitch, one per plate appearance, one per
 * defensive play, one per baserunning event. Pitcher outings are playlists of pitch clips,
 * built at query time, so they are not separate clips here.
 */
export function buildClips(input: {
  pitches: PitchRecord[];
  plateAppearances: PaRecord[];
  events: EventRecord[];
  pitchMarks: PitchMark[];
  eventMarks: EventMark[];
  rules?: Partial<ClipRules>;
}): ClipSpec[] {
  const rules = { ...DEFAULT_CLIP_RULES, ...input.rules };
  const markById = new Map(input.pitchMarks.map((m) => [m.entryId, m]));
  const eventMarkById = new Map(input.eventMarks.map((m) => [m.entryId, m]));
  const clips: ClipSpec[] = [];
  const pitchWindow = new Map<string, { start: number; end: number }>();

  // Pitches in time order, so each clip can stop before the next pitch's lead-in.
  const timed = input.pitches
    .map((p) => ({ p, mark: markById.get(p.entryId) }))
    .filter((x): x is { p: PitchRecord; mark: PitchMark } => x.mark !== undefined)
    .sort((a, b) => a.mark.timeMs - b.mark.timeMs);

  timed.forEach(({ p, mark }, i) => {
    const start = Math.max(0, mark.timeMs - rules.pitchPreMs);
    let end: number;
    if (p.result === "in_play") {
      end = mark.playEndMs != null ? mark.playEndMs + rules.playEndPadMs : mark.timeMs + rules.inPlayPostMs;
    } else {
      end = mark.timeMs + rules.pitchPostMs;
      const next = timed[i + 1];
      if (next) {
        const cap = next.mark.timeMs - rules.pitchPreMs - rules.minGapBeforeNextPitchMs;
        // Never shorter than 1.5 s after release, even if pitches were marked very close together.
        end = Math.max(Math.min(end, cap), mark.timeMs + 1500);
      }
    }
    pitchWindow.set(p.entryId, { start, end });
    const players: ClipSpec["players"] = [
      { playerId: p.batterId, role: "batter" },
      { playerId: p.pitcherId, role: "pitcher" },
    ];
    if (p.catcherId) players.push({ playerId: p.catcherId, role: "catcher" });
    clips.push({
      kind: "pitch",
      startMs: start,
      endMs: end,
      sourceEntryId: p.entryId,
      paIndex: p.paIndex,
      players,
      title: `Pitch ${p.pitchOfPa} · ${p.before.balls}-${p.before.strikes} · ${outcomeLabel(p.result)}`,
    });

    if (p.result === "in_play" && mark.fielderIds?.length) {
      clips.push({
        kind: "defense",
        startMs: mark.timeMs,
        endMs: end,
        sourceEntryId: p.entryId,
        paIndex: p.paIndex,
        players: [...new Set(mark.fielderIds)].map((id) => ({ playerId: id, role: "fielder" as const })),
        title: "Defensive play",
      });
    }
  });

  for (const pa of input.plateAppearances) {
    const windows = pa.pitchEntryIds.map((id) => pitchWindow.get(id)).filter((w) => w !== undefined);
    if (windows.length === 0) continue; // e.g. automatic intentional walk, or untimed pitches
    const firstMark = markById.get(pa.pitchEntryIds[0]!);
    const start = Math.max(0, (firstMark?.timeMs ?? windows[0]!.start) - rules.paPreMs);
    const end = Math.max(...windows.map((w) => w.end));
    const players: ClipSpec["players"] = [
      { playerId: pa.batterId, role: "batter" },
      { playerId: pa.pitcherId, role: "pitcher" },
    ];
    for (const r of pa.runs) {
      if (r.playerId !== pa.batterId) players.push({ playerId: r.playerId, role: "runner" });
    }
    clips.push({
      kind: "plate_appearance",
      startMs: start,
      endMs: end,
      sourceEntryId: pa.endEntryId,
      paIndex: pa.index,
      players,
      title: `${pa.before.half === "top" ? "Top" : "Bot"} ${pa.before.inning} · ${
        pa.outcome ? outcomeLabel(pa.outcome) : "inning ended"
      }`,
    });
  }

  for (const ev of input.events) {
    if (!BASERUNNING_EVENTS.has(ev.type)) continue;
    const mark = eventMarkById.get(ev.entryId);
    if (!mark) continue;
    const runners = [...new Set(ev.runnerMoves.map((m) => m.playerId))];
    clips.push({
      kind: "baserunning",
      startMs: Math.max(0, mark.timeMs - rules.eventPreMs),
      endMs: mark.timeMs + rules.eventPostMs,
      sourceEntryId: ev.entryId,
      paIndex: null,
      players: [
        ...runners.map((id) => ({ playerId: id, role: "runner" as const })),
        { playerId: ev.pitcherId, role: "pitcher" as const },
      ],
      title: outcomeLabel(ev.type),
    });
  }
  return clips;
}

/**
 * Map a game-clock window onto one camera's file.
 * `assetOffsetMs` is where the file's first frame sits on the game clock.
 * Returns null when the camera wasn't recording during the window.
 */
export function toAssetTime(
  clip: { startMs: number; endMs: number },
  asset: { offsetMs: number; durationMs: number },
): { startMs: number; endMs: number } | null {
  const start = clip.startMs - asset.offsetMs;
  const end = clip.endMs - asset.offsetMs;
  if (end <= 0 || start >= asset.durationMs) return null;
  return { startMs: Math.max(0, start), endMs: Math.min(asset.durationMs, end) };
}

export interface TimingIssue {
  entryId: string;
  problem: "missing_time" | "out_of_order" | "too_close";
  detail: string;
}

/** Post-game QC: flag pitch marks that look wrong so the operator can fix them. */
export function findTimingIssues(
  pitchesInLogOrder: { entryId: string }[],
  marks: PitchMark[],
  minGapMs = 4000,
): TimingIssue[] {
  const byId = new Map(marks.map((m) => [m.entryId, m]));
  const issues: TimingIssue[] = [];
  let prev: PitchMark | undefined;
  for (const p of pitchesInLogOrder) {
    const m = byId.get(p.entryId);
    if (!m) {
      issues.push({ entryId: p.entryId, problem: "missing_time", detail: "pitch has no video time" });
      continue;
    }
    if (prev) {
      if (m.timeMs < prev.timeMs) {
        issues.push({ entryId: p.entryId, problem: "out_of_order", detail: "marked earlier than the pitch before it" });
      } else if (m.timeMs - prev.timeMs < minGapMs) {
        issues.push({
          entryId: p.entryId,
          problem: "too_close",
          detail: `only ${((m.timeMs - prev.timeMs) / 1000).toFixed(1)} s after the previous pitch`,
        });
      }
    }
    prev = m;
  }
  return issues;
}
