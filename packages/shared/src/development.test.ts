import { describe, expect, it } from "vitest";
import { estimateOneRepMax, improvement, inRange, metricForHeader, parseMeasurement, tiltToDegrees, METRIC_BY_KEY } from "./development.js";

describe("development helpers", () => {
  it("reads heights and distances the way coaches write them", () => {
    expect(parseMeasurement("height_in", "6ft2")).toBe(74);
    expect(parseMeasurement("height_in", `5'11"`)).toBe(71);
    expect(parseMeasurement("height_in", "5,10")).toBe(70);
    expect(parseMeasurement("height_in", "6 foot")).toBe(72);
    expect(parseMeasurement("height_in", "5 foot 11")).toBe(71);
    expect(parseMeasurement("height_in", "72.5")).toBe(72.5);
    expect(parseMeasurement("mb_toss_ft", `16'10"`)).toBeCloseTo(16.83, 2);
    expect(parseMeasurement("weight_lb", "165 pounds")).toBe(165);
    expect(parseMeasurement("weight_lb", "105 LBS")).toBe(105);
    expect(parseMeasurement("sprint_10_s", "———")).toBeNull();
    expect(parseMeasurement("sprint_10_s", "NA")).toBeNull();
  });
  it("catches typos and matches spreadsheet headers", () => {
    expect(inRange("mb_toss_ft", 1610)).toBe(false);
    expect(inRange("vertical_in", -89.5)).toBe(false);
    expect(inRange("pro_agility_s", 4.4)).toBe(true);
    expect(metricForHeader("Pro Agility (sec)")).toBe("pro_agility_s");
    expect(metricForHeader("60 Yd")).toBe("sprint_60_s");
    expect(metricForHeader("Exit Velo")).toBe("exit_velo_mph");
    expect(metricForHeader("Player")).toBeNull();
  });
  it("estimates maxes, signs improvements and reads tilt", () => {
    expect(estimateOneRepMax(300, 3)).toBe(330);
    expect(estimateOneRepMax(225, 1)).toBe(225);
    expect(improvement(METRIC_BY_KEY.sprint_60_s!, 7.2, 7.0)).toBeCloseTo(0.2);
    expect(improvement(METRIC_BY_KEY.exit_velo_mph!, 90, 94)).toBe(4);
    expect(tiltToDegrees("12:00")).toBe(180);
    expect(tiltToDegrees("1:15")).toBeCloseTo(217.5);
    expect(tiltToDegrees("6:00")).toBe(0);
  });
});
