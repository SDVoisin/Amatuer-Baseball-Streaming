import { describe, expect, it } from "vitest";
import { words as bullpen } from "./fixtures/trackman-bullpen-ocr.js";
import { words as hitting } from "./fixtures/trackman-hitting-ocr.js";
import { combineReadings, pitchTypeCode, readNumber, readTrackmanReport } from "./trackman-report.js";

describe("reading TrackMan report screenshots", () => {
  it("reads a bullpen's pitch-type table, keeping blanks in their own column", () => {
    const r = readTrackmanReport(bullpen)!;
    expect(r.kind).toBe("bullpen");
    if (r.kind !== "bullpen") return;
    expect(r.pitchTypes.map((p) => p.type)).toEqual(["FB", "CH", "SL", "OT"]);
    expect(r.pitchTypes[0]).toMatchObject({ veloAvg: 88.58, spinAvg: 2175.28, ivb: 18.37, hb: -11.46, extension: 6.58, relHeight: 5.48, relSide: -1.48, spinAxis: "148", spinAxis3d: 153, gyro: -18, spinEff: 95 });
    // The slider has no 3D spin axis: its gyro must not slide into that column.
    expect(r.pitchTypes[2]).toMatchObject({ veloAvg: 78.82, hb: 2.48, spinAxis: "203", gyro: -76 });
    expect(r.pitchTypes[2]!.spinAxis3d).toBeUndefined();
    expect(r.pitchTypes[3]).toMatchObject({ veloAvg: 81.56, ivb: 12.4, hb: -10.9, spinAxis3d: 141, gyro: -24 });
  });

  it("reads a hitting session's summary and works out rates from the ball-by-ball table", () => {
    const r = readTrackmanReport(hitting)!;
    expect(r.kind).toBe("hitting");
    if (r.kind !== "hitting") return;
    expect(r.balls).toBe(7);
    expect(r.hitting).toMatchObject({ swings: 7, evAvg: 96.2, evMax: 103.9, distAvg: 203, distMax: 321, laAvg: 13.8 });
    // 5 of 7 at 95+ mph; launch angles 8–32° on 5 of 7; 2 ground balls and 5 line drives.
    expect(r.hitting).toMatchObject({ hardHitPct: 71, sweetSpotPct: 71, gbPct: 29, ldPct: 71, fbPct: 0 });
    // Hardest half: 103.89, 101.26, 99.87, 98.02 → 100.8.
    expect(r.hitting.evBestAvg).toBe(100.8);
  });

  it("reads numbers and pitch names the way OCR returns them", () => {
    expect(readNumber("2,175.28")).toBe(2175.28);
    expect(readNumber("−11.46")).toBe(-11.46);
    expect(readNumber("Zone")).toBeNull();
    expect(pitchTypeCode("ChangeUp")).toBe("CH");
    expect(pitchTypeCode("Four-Seam")).toBe("FB");
    expect(pitchTypeCode("Sweeper")).toBe("SW");
    expect(pitchTypeCode("Slider")).toBe("SL");
    expect(readTrackmanReport([{ text: "hello", x0: 0, y0: 0, x1: 10, y1: 10 }])).toBeNull();
  });
});

describe("undoing OCR slips", () => {
  it("restores TrackMan's two decimals", () => {
    expect(readNumber("548", true)).toBe(5.48);
    expect(readNumber("32091", true)).toBe(320.91);
    expect(readNumber("1.972.66", true)).toBe(1972.66);
    expect(readNumber("-1 48", true)).toBe(-1.48);
    expect(readNumber("320.91 14", true)).toBe(320.91);
    expect(readNumber("2077.25", true)).toBe(2077.25);
    expect(readNumber("148")).toBe(148);
  });

  it("knows pitch names OCR got slightly wrong", () => {
    expect(pitchTypeCode("Shder")).toBe("SL");
    expect(pitchTypeCode("ChungeUp")).toBe("CH");
    expect(pitchTypeCode("Zone")).toBeNull();
  });

  it("takes the value most readings agree on, and keeps a minus sign one reading lost", () => {
    const pen = (gyro: number, axis: string, relHeight: number) => ({ kind: "bullpen" as const, read: [], pitchTypes: [{ type: "OT", gyro, spinAxis: axis, relHeight }] });
    const r = combineReadings([pen(24, "147", 5.38), pen(-24, "147", 3.38), pen(24, "1477", 5.38)])!;
    expect(r.kind === "bullpen" && r.pitchTypes[0]).toMatchObject({ type: "OT", gyro: -24, spinAxis: "147", relHeight: 5.38 });
  });
});

describe("impossible numbers", () => {
  it("leaves a misread out rather than filling it in", () => {
    const hit = (distMax: number) => ({ kind: "hitting" as const, read: [], balls: 7, hitting: { distMax, evAvg: 96.2 } });
    const r = combineReadings([hit(3209114), hit(3209114), hit(3209114)])!;
    expect(r.kind === "hitting" && r.hitting).toEqual({ evAvg: 96.2 });
  });
});
