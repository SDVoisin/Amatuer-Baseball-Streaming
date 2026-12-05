import { describe, expect, it } from "vitest";
import { type PoseTrack, type Vec2, type Vec3, POSE_POINTS, analyzeTrack, decodeTrack, encodeTrack, fillGaps, lowPass, unwrap } from "./biomech.js";

/**
 * A synthetic right-handed pitcher filmed side-on at 240 fps, built so the answers are known:
 * leg lift at 0.40 s, foot plant at 0.80 s, release at 0.95 s; stride 1.20 m for a 1.80 m pitcher
 * (66.7%); lead knee about 54° bent at foot plant and 12° at release (the hip joint moves forward as
 * the pelvis opens, so the geometry works out to those); pelvis 50° open at foot plant and the
 * trunk about 10°, so about 40° of separation; pelvis peaks 80 ms before the trunk, the hand last.
 */
function syntheticPitch(): PoseTrack {
  const fps = 240;
  const thigh = 0.441;
  const shank = 0.4428; // with the thigh, 49.1% of 1.80 m
  const logistic = (x: number) => 1 / (1 + Math.exp(-x));
  const smooth = (t: number, a: number, b: number) => {
    const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
    return x * x * (3 - 2 * x);
  };
  // Two-link leg: the knee between hip and ankle, bending forward (+X). Ground frame, Y up.
  const knee = (hx: number, hy: number, ax: number, ay: number) => {
    const dx = ax - hx;
    const dy = ay - hy;
    const d = Math.hypot(dx, dy);
    const a = (thigh * thigh - shank * shank + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, thigh * thigh - a * a));
    const px = hx + (a * dx) / d;
    const py = hy + (a * dy) / d;
    const k1 = { x: px - (h * dy) / d, y: py + (h * dx) / d };
    const k2 = { x: px + (h * dy) / d, y: py - (h * dx) / d };
    return k1.x > k2.x ? k1 : k2;
  };
  const times: number[] = [];
  const img: Vec2[][] = [];
  const world: Vec3[][] = [];
  for (let i = 0; i < 1.2 * fps; i++) {
    const t = i / fps;
    times.push(t * 1000);
    // Hips: over the back foot, then forward and down to foot plant, then up a little as the front leg firms.
    const hipX = 0.6255 * smooth(t, 0.45, 0.8);
    const hipY = 0.86 - 0.26 * smooth(t, 0.45, 0.8) + 0.054 * smooth(t, 0.8, 0.95);
    const backAnkle = { x: 0.1 * smooth(t, 0.8, 0.95), y: 0 };
    const leadAnkle = { x: 0.15 + 1.05 * smooth(t, 0.5, 0.8), y: 0.35 * smooth(t, 0.15, 0.4) - 0.35 * smooth(t, 0.4, 0.8) };
    const pel = (100 * logistic((t - 0.8) / 0.04) * Math.PI) / 180;
    const tru = (110 * logistic((t - 0.88) / 0.035) * Math.PI) / 180;
    const fwd = (35 * logistic((t - 0.92) / 0.03) * Math.PI) / 180;
    const psi = Math.PI * logistic((t - 0.95) / 0.02);
    // Points relative to the hip centre, MediaPipe style: y down.
    const P = (X: number, Y: number, z = 0): Vec3 => ({ x: X - hipX, y: -(Y - hipY), z });
    const leadHip = { x: 0.1 * Math.cos(pel), z: -0.1 * Math.sin(pel) };
    const backHip = { x: -leadHip.x, z: -leadHip.z };
    const sc = { x: hipX + 0.52 * Math.sin(fwd), y: hipY + 0.52 * Math.cos(fwd) };
    const leadSh = { x: sc.x + 0.2 * Math.cos(tru), y: sc.y, z: -0.2 * Math.sin(tru) };
    const backSh = { x: sc.x - 0.2 * Math.cos(tru), y: sc.y, z: 0.2 * Math.sin(tru) };
    const wrist = { x: backSh.x - 0.6 * Math.cos(psi), y: backSh.y + 0.6 * Math.sin(psi), z: backSh.z };
    const lk = knee(hipX + leadHip.x, hipY, leadAnkle.x, leadAnkle.y);
    const bk = knee(hipX + backHip.x, hipY, backAnkle.x, backAnkle.y);
    const pts: Record<string, Vec3> = {
      nose: P(sc.x + 0.08 + 0.25 * Math.sin(fwd), sc.y + 0.25 * Math.cos(fwd)),
      lEar: P(sc.x + 0.2 * Math.sin(fwd), sc.y + 0.22, -0.07),
      rEar: P(sc.x + 0.2 * Math.sin(fwd), sc.y + 0.22, 0.07),
      lShoulder: P(leadSh.x, leadSh.y, leadSh.z),
      rShoulder: P(backSh.x, backSh.y, backSh.z),
      lElbow: P(leadSh.x + 0.15, leadSh.y - 0.2, leadSh.z),
      rElbow: P((backSh.x + wrist.x) / 2, (backSh.y + wrist.y) / 2 + 0.02, backSh.z),
      lWrist: P(leadSh.x + 0.3, leadSh.y - 0.2, leadSh.z),
      rWrist: P(wrist.x, wrist.y, wrist.z),
      lHip: P(hipX + leadHip.x, hipY, leadHip.z),
      rHip: P(hipX + backHip.x, hipY, backHip.z),
      lKnee: P(lk.x, lk.y, leadHip.z),
      rKnee: P(bk.x, bk.y, backHip.z),
      lAnkle: P(leadAnkle.x, leadAnkle.y, leadHip.z),
      rAnkle: P(backAnkle.x, backAnkle.y, backHip.z),
      lHeel: P(leadAnkle.x - 0.05, leadAnkle.y - 0.05, leadHip.z),
      rHeel: P(backAnkle.x - 0.05, backAnkle.y - 0.05, backHip.z),
      lToe: P(leadAnkle.x + 0.15, leadAnkle.y - 0.06, leadHip.z),
      rToe: P(backAnkle.x + 0.15, backAnkle.y - 0.06, backHip.z),
    };
    const w = POSE_POINTS.map((p) => pts[p.key]!);
    world.push(w);
    // A side-on camera: the image is the X–Y plane (back in ground coordinates).
    img.push(w.map((q) => ({ x: 0.2 + (q.x + hipX) * 0.25, y: 0.9 - (-q.y + hipY) * 0.25 })));
  }
  return { times, aspect: 1, img, world };
}

describe("signal helpers", () => {
  it("fills gaps, unwraps angles and smooths without lag", () => {
    expect(fillGaps([1, NaN, NaN, 4, NaN])).toEqual([1, 2, 3, 4, 4]);
    expect(unwrap([170, -175, -160])).toEqual([170, 185, 200]);
    const step = Array.from({ length: 200 }, (_, i) => (i < 100 ? 0 : 1));
    const f = lowPass(step, 240, 13.4);
    // Zero phase: the filtered edge crosses halfway at the step.
    expect(f[99]!).toBeLessThan(0.5);
    expect(f[100]!).toBeGreaterThan(0.5);
  });

  it("packs a track small and unpacks it", () => {
    const t = syntheticPitch();
    t.img[5]![3] = { x: NaN, y: NaN };
    const e = encodeTrack(t);
    expect(e.data.length).toBeLessThan(400_000);
    const back = decodeTrack(e);
    expect(back.times).toHaveLength(t.times.length);
    expect(back.img[10]![9]!.x).toBeCloseTo(t.img[10]![9]!.x, 3);
    expect(back.world[100]![13]!.y).toBeCloseTo(t.world[100]![13]!.y, 2);
    expect(Number.isNaN(back.img[5]![3]!.x)).toBe(true);
  });
});

describe("pitching analysis", () => {
  const a = analyzeTrack(syntheticPitch(), { movement: "pitch", side: "R", heightIn: 71 });
  it("finds leg lift, foot plant and release", () => {
    expect(Math.abs(a.events.release! - 228)).toBeLessThanOrEqual(3);
    expect(Math.abs(a.events.footPlant! - 192)).toBeLessThanOrEqual(6);
    expect(Math.abs(a.events.legLift! - 96)).toBeLessThanOrEqual(14);
  });
  it("measures the stride, the front leg and the separation", () => {
    expect(a.metrics.strideLengthPct!).toBeGreaterThan(63);
    expect(a.metrics.strideLengthPct!).toBeLessThan(70);
    expect(a.metrics.strideLengthIn!).toBeCloseTo(a.metrics.strideLengthPct! * 0.71, 3);
    expect(a.metrics.leadKneeFlexFP!).toBeGreaterThan(47);
    expect(a.metrics.leadKneeFlexFP!).toBeLessThan(61);
    expect(a.metrics.leadKneeFlexRel!).toBeGreaterThan(6);
    expect(a.metrics.leadKneeFlexRel!).toBeLessThan(18);
    expect(a.metrics.leadKneeExtension!).toBeGreaterThan(30);
    expect(a.metrics.separationFP!).toBeGreaterThan(30);
    expect(a.metrics.separationFP!).toBeLessThan(50);
    expect(a.metrics.trunkFwdTiltRel!).toBeGreaterThan(20);
    expect(a.metrics.trunkFwdTiltRel!).toBeLessThan(31);
    expect(Math.abs(a.metrics.armSlotRel! - 90)).toBeLessThan(12);
  });
  it("gets the kinematic sequence and its timing", () => {
    expect(a.metrics.sequenceOk).toBe(1);
    expect(a.metrics.pelvisToTrunkMs!).toBeGreaterThan(60);
    expect(a.metrics.pelvisToTrunkMs!).toBeLessThan(100);
    expect(a.metrics.fpToReleaseMs!).toBeGreaterThan(130);
    expect(a.metrics.fpToReleaseMs!).toBeLessThan(180);
    expect(a.metrics.pelvisPeakVel!).toBeGreaterThan(400);
  });
  it("recomputes from events the coach moved", () => {
    const moved = analyzeTrack(syntheticPitch(), { movement: "pitch", side: "R" }, { footPlant: 192 });
    expect(moved.events.footPlant).toBe(192);
    expect(moved.metrics.leadKneeFlexFP!).toBeCloseTo(54, -1);
    expect(moved.metrics.strideLengthIn).toBeNull();
    expect(moved.warnings.some((w) => /height/.test(w))).toBe(true);
  });
});

describe("hitting analysis", () => {
  it("finds load, foot down and contact on the same kind of motion", () => {
    const s = analyzeTrack(syntheticPitch(), { movement: "swing", side: "R" });
    expect(Math.abs(s.events.footDown! - 192)).toBeLessThanOrEqual(6);
    expect(s.events.contact).toBeGreaterThan(s.events.footDown!);
    expect(s.events.load).toBeLessThan(s.events.footDown!);
    expect(s.metrics.fdToContactMs).toBeGreaterThan(0);
  });
});

describe("real-world tracking", () => {
  it("copes with jitter and a few lost frames", () => {
    // Deterministic noise: about ±0.4% of the frame in the image and ±1.5 cm in 3D, and 5% of frames lost.
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
    const t = syntheticPitch();
    t.img = t.img.map((f, i) => f.map((p) => (i % 20 === 3 ? { x: NaN, y: NaN } : { x: p.x + rnd() * 0.004, y: p.y + rnd() * 0.004 })));
    t.world = t.world.map((f, i) => f.map((p) => (i % 20 === 3 ? { x: NaN, y: NaN, z: NaN } : { x: p.x + rnd() * 0.015, y: p.y + rnd() * 0.015, z: p.z + rnd() * 0.015 })));
    const a = analyzeTrack(t, { movement: "pitch", side: "R" });
    expect(Math.abs(a.events.release! - 228)).toBeLessThanOrEqual(4);
    expect(Math.abs(a.events.footPlant! - 192)).toBeLessThanOrEqual(8);
    expect(a.metrics.strideLengthPct!).toBeGreaterThan(62);
    expect(a.metrics.strideLengthPct!).toBeLessThan(71);
    expect(a.metrics.sequenceOk).toBe(1);
    expect(a.coverage).toBeCloseTo(0.95, 2);
  });
});

describe("a panning camera", () => {
  it("finds the same moments when the camera follows the pitcher", () => {
    const t = syntheticPitch();
    // The camera swings to follow the stride, fastest around foot plant.
    t.img = t.img.map((f, i) => {
      const s = i / t.img.length;
      const pan = 0.35 / (1 + Math.exp(-(s - 0.62) / 0.05));
      return f.map((p) => ({ x: p.x + pan, y: p.y }));
    });
    const a = analyzeTrack(t, { movement: "pitch", side: "R" });
    expect(Math.abs(a.events.release! - 228)).toBeLessThanOrEqual(4);
    expect(Math.abs(a.events.footPlant! - 192)).toBeLessThanOrEqual(8);
    expect(Math.abs(a.events.legLift! - 96)).toBeLessThanOrEqual(14);
  });
});

describe("which side", () => {
  it("tells a right-hander from the striding left foot", async () => {
    const { guessSide } = await import("./biomech.js");
    expect(guessSide(syntheticPitch())).toBe("R");
    // Mirror the athlete: swap every left and right point.
    const t = syntheticPitch();
    const swap = <T,>(f: T[]) => POSE_POINTS.map((p) => f[POSE_POINTS.findIndex((q) => q.key === (p.key.startsWith("l") ? `r${p.key.slice(1)}` : p.key.startsWith("r") ? `l${p.key.slice(1)}` : p.key))]!);
    t.img = t.img.map(swap);
    t.world = t.world.map(swap);
    expect(guessSide(t)).toBe("L");
  });
});
