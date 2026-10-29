import { describe, expect, it } from "vitest";
import {
  type LogEntry,
  type Lineups,
  GameLogError,
  currentBatterId,
  defaultMoves,
  replayGame,
} from "./gameState.js";
import { battingLinesForGame, battingRates, formatAvg, formatIp, pitchingLinesForGame, pitchingRates } from "./stats.js";
import { buildClips, findTimingIssues, toAssetTime } from "./clips.js";
import type { PitchResult } from "./types.js";

const id = (prefix: string, n: number) => `${prefix}${n}`;
const lineups = (): Lineups => ({
  away: Array.from({ length: 9 }, (_, i) => ({
    playerId: id("a", i + 1),
    position: (["CF", "SS", "1B", "C", "3B", "LF", "RF", "2B", "DH"] as const)[i]!,
  })),
  home: Array.from({ length: 9 }, (_, i) => ({
    playerId: id("h", i + 1),
    position: (["SS", "2B", "C", "1B", "3B", "LF", "CF", "RF", "DH"] as const)[i]!,
  })),
  awayPitcherId: "aP",
  homePitcherId: "hP",
});

let seq = 0;
const p = (result: PitchResult, extra: Partial<Extract<LogEntry, { kind: "pitch" }>> = {}): LogEntry => ({
  kind: "pitch",
  id: `e${++seq}`,
  result,
  ...extra,
});
const k = () => [p("called_strike"), p("swinging_strike"), p("swinging_strike")];
const walk = () => [p("ball"), p("ball"), p("ball"), p("ball")];

describe("count and plate appearances", () => {
  it("ends a plate appearance on ball four and strike three", () => {
    const r = replayGame(lineups(), [...walk(), ...k()]);
    expect(r.plateAppearances.map((x) => x.outcome)).toEqual(["walk", "strikeout_swinging"]);
    expect(r.state.outs).toBe(1);
    expect(r.state.bases[1]?.playerId).toBe("a1");
    expect(currentBatterId(r.state)).toBe("a3");
  });

  it("does not add a third strike on a foul ball", () => {
    const r = replayGame(lineups(), [p("called_strike"), p("called_strike"), p("foul"), p("foul")]);
    expect(r.state.strikes).toBe(2);
    expect(r.plateAppearances).toHaveLength(0);
    expect(r.currentPa?.pitchEntryIds).toHaveLength(4);
  });

  it("records the count before every pitch", () => {
    const r = replayGame(lineups(), [p("ball"), p("called_strike"), p("in_play", { outcome: "single" })]);
    expect(r.pitches.map((x) => `${x.before.balls}-${x.before.strikes}`)).toEqual(["0-0", "1-0", "1-1"]);
    expect(r.pitches[2]!.endsPa).toBe(true);
  });

  it("requires an outcome for a ball in play", () => {
    expect(() => replayGame(lineups(), [p("in_play")])).toThrow(GameLogError);
  });

  it("allows a dropped third strike where the batter reaches", () => {
    const r = replayGame(lineups(), [
      p("called_strike"),
      p("called_strike"),
      p("swinging_strike", { outcome: "strikeout_reached" }),
    ]);
    expect(r.plateAppearances[0]!.outcome).toBe("strikeout_reached");
    expect(r.state.outs).toBe(0);
    expect(r.state.bases[1]?.playerId).toBe("a1");
  });
});

describe("runners and scoring", () => {
  it("forces in a run on a bases-loaded walk", () => {
    const r = replayGame(lineups(), [...walk(), ...walk(), ...walk(), ...walk()]);
    expect(r.state.score.away).toBe(1);
    expect(r.plateAppearances[3]!.rbi).toBe(1);
    expect(r.runs[0]!.playerId).toBe("a1");
  });

  it("does not move a runner on second on a walk with first open", () => {
    expect(defaultMoves("walk", { 2: { playerId: "x", responsiblePitcherId: "p", earned: true } })).toEqual([
      { from: "B", to: 1 },
    ]);
  });

  it("scores everyone on a home run", () => {
    const r = replayGame(lineups(), [...walk(), p("in_play", { outcome: "single" }), p("in_play", { outcome: "home_run" })]);
    expect(r.state.score.away).toBe(3);
    expect(r.plateAppearances[2]!.rbi).toBe(3);
    expect(Object.keys(r.state.bases)).toHaveLength(0);
  });

  it("switches sides after three outs and clears the bases", () => {
    const r = replayGame(lineups(), [...walk(), ...k(), ...k(), ...k()]);
    expect(r.state.half).toBe("bottom");
    expect(r.state.outs).toBe(0);
    expect(r.state.bases).toEqual({});
    expect(currentBatterId(r.state)).toBe("h1");
    // Away team resumes with the 5th hitter next inning.
    const r2 = replayGame(lineups(), [...walk(), ...k(), ...k(), ...k(), ...k(), ...k(), ...k()]);
    expect(r2.state.inning).toBe(2);
    expect(currentBatterId(r2.state)).toBe("a5");
  });

  it("does not count a run on a play that makes the third out", () => {
    const r = replayGame(lineups(), [
      ...k(),
      ...k(),
      ...walk(),
      p("in_play", { outcome: "groundout", moves: [{ from: 1, to: 2 }, { from: "B", to: "out" }] }),
    ]);
    expect(r.state.score.away).toBe(0);
    expect(r.state.half).toBe("bottom");
  });

  it("charges runs to the pitcher who allowed the runner", () => {
    const r = replayGame(lineups(), [
      ...walk(),
      { kind: "event", id: "chg", type: "pitching_change", team: "home", playerId: "hR" },
      p("in_play", { outcome: "triple" }),
    ]);
    expect(r.runs).toHaveLength(1);
    expect(r.runs[0]!.responsiblePitcherId).toBe("hP");
    const pit = pitchingLinesForGame(r, { away: "aP", home: "hP" });
    expect(pit.get("hP")!.R).toBe(1);
    expect(pit.get("hR")!.R).toBe(0);
    expect(pit.get("hR")!.H).toBe(1);
  });

  it("makes runs unearned for a batter who reached on an error", () => {
    const r = replayGame(lineups(), [
      p("in_play", { outcome: "reached_on_error" }),
      p("in_play", { outcome: "home_run" }),
    ]);
    expect(r.runs.map((x) => x.earned)).toEqual([false, true]);
    const pit = pitchingLinesForGame(r, { away: "aP", home: "hP" });
    expect(pit.get("hP")!.ER).toBe(1);
    expect(pit.get("hP")!.R).toBe(2);
  });

  it("rejects two runners on the same base", () => {
    expect(() =>
      replayGame(lineups(), [...walk(), p("in_play", { outcome: "single", moves: [{ from: "B", to: 1 }] })]),
    ).toThrow(/two runners on base 1/);
  });
});

describe("between-pitch events", () => {
  it("credits a stolen base and keeps the count", () => {
    const r = replayGame(lineups(), [
      ...walk(),
      p("ball"),
      { kind: "event", id: "sb", type: "stolen_base", moves: [{ from: 1, to: 2 }] },
      p("called_strike"),
    ]);
    expect(r.state.bases[2]?.playerId).toBe("a1");
    expect(r.state.balls).toBe(1);
    expect(r.state.strikes).toBe(1);
    expect(battingLinesForGame(r).get("a1")!.SB).toBe(1);
  });

  it("ends the inning on a caught stealing and the batter leads off next inning", () => {
    const r = replayGame(lineups(), [
      ...k(),
      ...k(),
      ...walk(),
      p("ball"),
      { kind: "event", id: "cs", type: "caught_stealing", moves: [{ from: 1, to: "out" }] },
    ]);
    expect(r.state.half).toBe("bottom");
    const unfinished = r.plateAppearances.at(-1)!;
    expect(unfinished.outcome).toBeNull();
    expect(unfinished.batterId).toBe("a4");
    // The bottom half is played, then a4 leads off the 2nd with a fresh count.
    const r2 = replayGame(lineups(), [
      ...k(),
      ...k(),
      ...walk(),
      p("ball"),
      { kind: "event", id: "cs2", type: "caught_stealing", moves: [{ from: 1, to: "out" }] },
      ...k(),
      ...k(),
      ...k(),
    ]);
    expect(currentBatterId(r2.state)).toBe("a4");
    expect(battingLinesForGame(r2).get("a4")!.PA).toBe(0);
    expect(battingLinesForGame(r2).get("a3")!.CS).toBe(1);
  });

  it("lets a pinch hitter take over a plate appearance in progress", () => {
    const r = replayGame(lineups(), [
      p("ball"),
      { kind: "event", id: "ph", type: "substitution", team: "away", slot: 0, playerId: "a10" },
      p("in_play", { outcome: "single" }),
    ]);
    expect(r.plateAppearances[0]!.batterId).toBe("a10");
    expect(r.state.lineups.away[0]!.playerId).toBe("a10");
  });
});

describe("stats", () => {
  it("computes batting rates", () => {
    // a1: single, (a1 bats again 10th) home run; a2: walk ... use a simple sequence
    const r = replayGame(lineups(), [
      p("in_play", { outcome: "single" }), // a1
      ...walk(), // a2
      ...k(), // a3
    ]);
    const lines = battingLinesForGame(r);
    expect(battingRates(lines.get("a1")!).AVG).toBe(1);
    expect(lines.get("a2")!.AB).toBe(0);
    expect(battingRates(lines.get("a2")!).OBP).toBe(1);
    expect(formatAvg(battingRates(lines.get("a3")!).AVG)).toBe(".000");
  });

  it("computes pitching lines with first-pitch strikes and innings", () => {
    const r = replayGame(lineups(), [...k(), ...walk(), ...k(), ...k()]);
    const l = pitchingLinesForGame(r, { away: "aP", home: "hP" }).get("hP")!;
    expect(formatIp(l.outs)).toBe("1.0");
    expect(l.SO).toBe(3);
    expect(l.BB).toBe(1);
    expect(l.pitches).toBe(13);
    expect(l.firstPitchStrikes).toBe(3);
    expect(pitchingRates(l)["FPS%"]).toBeCloseTo(0.75);
    expect(formatIp(17)).toBe("5.2");
  });
});

describe("clips", () => {
  it("cuts pitch and plate-appearance clips from pitch marks", () => {
    const entries = [p("ball"), p("in_play", { outcome: "single" })];
    const r = replayGame(lineups(), entries);
    const clips = buildClips({
      pitches: r.pitches,
      plateAppearances: r.plateAppearances,
      events: r.events,
      pitchMarks: [
        { entryId: entries[0]!.id, timeMs: 60_000 },
        { entryId: entries[1]!.id, timeMs: 80_000, playEndMs: 88_000, fielderIds: ["h7"] },
      ],
      eventMarks: [],
    });
    const pitchClips = clips.filter((c) => c.kind === "pitch");
    expect(pitchClips[0]).toMatchObject({ startMs: 57_000, endMs: 65_000 });
    expect(pitchClips[1]).toMatchObject({ startMs: 77_000, endMs: 91_000 });
    const pa = clips.find((c) => c.kind === "plate_appearance")!;
    expect(pa).toMatchObject({ startMs: 56_000, endMs: 91_000 });
    expect(pa.players.map((x) => x.role)).toEqual(["batter", "pitcher"]);
    expect(clips.find((c) => c.kind === "defense")!.players[0]!.playerId).toBe("h7");
    // The catcher is tagged on every pitch.
    expect(pitchClips[0]!.players.find((x) => x.role === "catcher")!.playerId).toBe("h3");
  });

  it("stops a pitch clip before the next pitch's lead-in", () => {
    const entries = [p("ball"), p("ball")];
    const r = replayGame(lineups(), entries);
    const clips = buildClips({
      pitches: r.pitches,
      plateAppearances: r.plateAppearances,
      events: r.events,
      pitchMarks: [
        { entryId: entries[0]!.id, timeMs: 10_000 },
        { entryId: entries[1]!.id, timeMs: 16_000 },
      ],
      eventMarks: [],
    });
    expect(clips[0]!.endMs).toBe(12_000);
  });

  it("maps a clip onto a camera file using its offset", () => {
    expect(toAssetTime({ startMs: 60_000, endMs: 70_000 }, { offsetMs: 5_000, durationMs: 3_600_000 })).toEqual({
      startMs: 55_000,
      endMs: 65_000,
    });
    expect(toAssetTime({ startMs: 1_000, endMs: 4_000 }, { offsetMs: 5_000, durationMs: 100_000 })).toBeNull();
  });

  it("flags pitch marks that look wrong", () => {
    const issues = findTimingIssues(
      [{ entryId: "x1" }, { entryId: "x2" }, { entryId: "x3" }, { entryId: "x4" }],
      [
        { entryId: "x1", timeMs: 10_000 },
        { entryId: "x2", timeMs: 11_000 },
        { entryId: "x3", timeMs: 5_000 },
      ],
    );
    expect(issues.map((i) => i.problem)).toEqual(["too_close", "out_of_order", "missing_time"]);
  });
});

describe("live production", async () => {
  const { requiredUploadKbps, scoreBugLines, ffmpegInputArgs } = await import("./live.js");
  it("sizes upload bandwidth like Synergy", () => {
    // 4,000 kbps program to YouTube and the platform + 3,000 overhead = 11,000; +20% = 13,200
    const r = requiredUploadKbps({ programKbps: 4000, externalDestinations: 1, sendToPlatform: true });
    expect(r.requiredKbps).toBe(11_000);
    expect(r.recommendedKbps).toBe(13_200);
  });
  it("formats the score bug", () => {
    const [l1, l2, l3] = scoreBugLines({
      gameId: "g",
      status: "live",
      away: { name: "Hawks", shortName: "RIV", color: null, score: 2 },
      home: { name: "Mariners", shortName: "LAK", color: null, score: 1 },
      inning: 4,
      half: "bottom",
      outs: 1,
      balls: 2,
      strikes: 1,
      bases: { 1: true, 2: false, 3: true },
      batter: { id: "b", name: "Mateo Vargas", number: "15", today: "1-2", season: ".312 AVG" },
      pitcher: { id: "p", name: "Jonah Barnes", number: "22", pitches: 61 },
      lastPitch: { result: "ball", pitchType: "slider", velocityMph: 74.6 },
      overlayVisible: true,
      overlayPosition: "top",
      updatedAt: "",
    });
    expect(l1).toBe("RIV 2   LAK 1    BOT 4   2-1   1 OUT   ON 1ST & 3RD");
    expect(l2).toBe("#15 Mateo Vargas   1-2   .312 AVG");
    expect(l3).toBe("P: Jonah Barnes   61 P   LAST 75 MPH SLIDER");
  });
  it("maps camera addresses to FFmpeg inputs", () => {
    expect(ffmpegInputArgs("rtsp://10.0.0.5/live")).toEqual(["-rtsp_transport", "tcp", "-timeout", "5000000", "-i", "rtsp://10.0.0.5/live"]);
    expect(ffmpegInputArgs("v4l2:/dev/video0|alsa:hw:1")).toEqual(["-f", "v4l2", "-i", "/dev/video0", "-f", "alsa", "-i", "hw:1"]);
  });
});
