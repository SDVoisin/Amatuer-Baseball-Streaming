import { describe, expect, it } from "vitest";
import { countLeverage, isInZone, summarizeDiscipline, swingDecision, zoneCell } from "./discipline.js";

describe("plate discipline", () => {
  it("decides the zone with inclusive edges", () => {
    expect(isInZone(1, 1)).toBe(true);
    expect(isInZone(-1.01, 0.5)).toBe(false);
    expect(isInZone(0, -0.01)).toBe(false);
    expect(isInZone(null, 0.5)).toBe(null);
  });

  it("classifies swing decisions", () => {
    expect(swingDecision(0, 0.5, "foul")).toBe("zone_swing");
    expect(swingDecision(0, 0.5, "called_strike")).toBe("zone_take");
    expect(swingDecision(1.4, 0.5, "swinging_strike")).toBe("chase");
    expect(swingDecision(1.4, 0.5, "ball")).toBe("take");
    expect(swingDecision(null, null, "ball")).toBe(null);
  });

  it("matches the Pitch Tracker's count leverage", () => {
    expect(["3-0", "2-0", "3-1", "1-0"].map((c) => countLeverage(+c[0]!, +c[2]!))).toEqual(["hitter", "hitter", "hitter", "hitter"]);
    expect(["0-0", "1-1", "2-1", "3-2"].map((c) => countLeverage(+c[0]!, +c[2]!))).toEqual(["even", "even", "even", "even"]);
    expect(["0-1", "1-2", "2-2", "0-2"].map((c) => countLeverage(+c[0]!, +c[2]!))).toEqual(["pitcher", "pitcher", "pitcher", "pitcher"]);
  });

  it("summarizes rates and the PD score", () => {
    const d = summarizeDiscipline([
      { x: 0, y: 0.5, result: "foul" }, // zone swing
      { x: 0.2, y: 0.4, result: "swinging_strike" }, // zone swing, whiff
      { x: 0.5, y: 0.9, result: "called_strike" }, // take in zone
      { x: 1.5, y: 0.5, result: "ball" }, // disciplined take
      { x: -1.4, y: -0.3, result: "swinging_strike" }, // chase, whiff
      { x: null, y: null, result: "in_play" }, // not charted: counts as a swing only
    ]);
    expect(d).toMatchObject({ pitches: 6, located: 5, swings: 4, whiffs: 2, inZone: 3, outZone: 2, zoneSwings: 2, chases: 1, good: 3, bad: 2 });
    expect(d.zonePct).toBeCloseTo(0.6);
    expect(d.chasePct).toBeCloseTo(0.5);
    expect(d.zoneSwingPct).toBeCloseTo(2 / 3);
    expect(d.whiffPct).toBeCloseTo(0.5);
    expect(d.cswPct).toBeCloseTo(3 / 6);
    expect(d.zoneContactPct).toBeCloseTo(0.5);
    expect(d.pdScore).toBe(60);
    expect(summarizeDiscipline([]).pdScore).toBe(null);
  });

  it("places pitches on the heat-map grid", () => {
    expect(zoneCell(0, 0.5)).toEqual({ row: 2, col: 2 });
    expect(zoneCell(-1, 1)).toEqual({ row: 1, col: 1 });
    expect(zoneCell(1.6, -0.4)).toEqual({ row: 4, col: 4 });
    expect(zoneCell(-3, 2.5)).toEqual({ row: 0, col: 0 });
  });
});
