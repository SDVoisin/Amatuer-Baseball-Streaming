import { describe, expect, it } from "vitest";
import { matchLift, parsePrescription, programPosition, targetWeight, volumeLoad, weekOf, weekStart, weeklyLoad } from "./program.js";

describe("prescriptions", () => {
  it("reads the sheet's ways of writing sets and reps", () => {
    expect(parsePrescription("4x3 @87.5%")).toMatchObject({ sets: 4, reps: 3, unit: "reps", pct: 87.5, perSide: false });
    expect(parsePrescription("3x8/side")).toMatchObject({ sets: 3, reps: 8, perSide: true });
    expect(parsePrescription("3x5 @ 2-3 RIR")).toMatchObject({ sets: 3, reps: 5, rir: "2-3" });
    expect(parsePrescription("1x8-10")).toMatchObject({ sets: 1, reps: 9 });
    expect(parsePrescription("3x20 sec each")).toMatchObject({ sets: 3, reps: 20, unit: "sec" });
    expect(parsePrescription("4x10 yds")).toMatchObject({ unit: "yds" });
    expect(parsePrescription("x5 each/side")).toMatchObject({ sets: 1, reps: 5, perSide: true });
    expect(parsePrescription("3x5 @ RPE 8")).toMatchObject({ rpe: 8 });
    expect(parsePrescription("X")).toMatchObject({ sets: null, reps: null });
  });

  it("works out volume load, counting both sides", () => {
    expect(volumeLoad("4x3 @80%", { weight: 225 })).toBe(2700);
    expect(volumeLoad("3x8/side", { weight: 40 })).toBe(1920);
    expect(volumeLoad("3x5", { weight: 100, sets: 2 })).toBe(1000);
    expect(volumeLoad("3x15 yds", { weight: 90 })).toBeNull();
    expect(volumeLoad("3x5", { weight: null })).toBeNull();
  });
});

describe("lifts", () => {
  it("matches exercises to tracked lifts", () => {
    expect(matchLift("Front Box Squat (Crossed Grip)")).toBe("front_box_squat");
    expect(matchLift("Front Squat (Crossed Grip)")).toBe("front_squat");
    expect(matchLift("Explosive Trap Bar Deadlift")).toBe("trap_bar_deadlift");
    expect(matchLift("Flat DB Bench Press")).toBe("db_bench");
    expect(matchLift("Barbell Bench Press")).toBe("bench_press");
    expect(matchLift("DB Reverse Lunge")).toBeNull();
  });

  it("turns a percentage into a weight", () => {
    expect(targetWeight("4x3 @80%", 300)).toBe(240);
    expect(targetWeight("3x3 @75%", 263)).toBe(195);
    expect(targetWeight("3x8", 300)).toBeNull();
  });
});

describe("calendar", () => {
  const blocks = [
    { id: "a", weeks: 4 },
    { id: "b", weeks: 4 },
  ];
  it("knows the block and week from the start date", () => {
    expect(programPosition(blocks, "2026-11-02", "2026-11-02")).toEqual({ blockIndex: 0, week: 1, status: "on" });
    expect(programPosition(blocks, "2026-11-02", "2026-11-30")).toEqual({ blockIndex: 1, week: 1, status: "on" });
    expect(programPosition(blocks, "2026-11-02", "2026-10-30").status).toBe("before");
    expect(programPosition(blocks, "2026-11-02", "2027-02-01")).toEqual({ blockIndex: 1, week: 4, status: "after" });
    expect(weekStart(blocks, "2026-11-02", 1, 2)).toBe("2026-12-07");
    expect(weekOf("2026-11-27")).toBe("2026-11-23");
  });
});

describe("weekly load", () => {
  it("adds up each week and flags a jump against the last four", () => {
    const sessions = [
      { date: "2026-11-02", minutes: 60, rpe: 6 },
      { date: "2026-11-09", minutes: 60, rpe: 6 },
      { date: "2026-11-16", minutes: 60, rpe: 6 },
      { date: "2026-11-23", minutes: 60, rpe: 7 },
      { date: "2026-11-25", minutes: 75, rpe: 9 },
      { date: "2026-11-27", minutes: 70, rpe: 8 },
    ];
    const w = weeklyLoad(sessions, [{ date: "2026-11-24", volume: 5000 }]);
    expect(w.map((x) => x.sessionLoad)).toEqual([360, 360, 360, 1655]);
    expect(w[3]).toMatchObject({ sessions: 3, minutes: 205, avgRpe: 8, volume: 5000, acwr: 2.42, flag: "spike" });
    expect(w[0]!.acwr).toBeNull();
  });

  it("counts a week with nothing logged as zero", () => {
    const w = weeklyLoad([{ date: "2026-11-02", minutes: 60, rpe: 5 }, { date: "2026-11-16", minutes: 60, rpe: 5 }], []);
    expect(w.map((x) => x.sessionLoad)).toEqual([300, 0, 300]);
  });
});
