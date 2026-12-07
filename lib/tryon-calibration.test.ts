import { describe, expect, it } from "vitest";
import {
  ARM_LENGTH_REFERENCE_NOTE,
  createProportionCalibrator,
  effectiveArmLength,
  proportionSampleFromPose,
  ratiosFromSamples,
  type ProportionPose,
  type ProportionSample,
} from "./tryon-calibration";

const model = {
  shoulderWidth: 0.74,
  torsoHeight: 0.8,
  upperArmLengthL: 0.4,
  upperArmLengthR: 0.4,
  forearmLengthL: 0.35,
  forearmLengthR: 0.35,
};

const RATIO_SHIFT = 0.02;

function samples(count: number, build: (index: number) => ProportionSample) {
  return Array.from({ length: count }, (_, index) => build(index));
}

function row(at: number, world: { shoulder: number; torso: number; upperL: number; upperR?: number; forearmL?: number; forearmR?: number }, pixels = { shoulder: 120, torso: 160 }): ProportionSample {
  return {
    at,
    shoulderPx: pixels.shoulder,
    torsoPx: pixels.torso,
    torsoWorld: world.torso,
    shoulderWorld: world.shoulder,
    upperWorldL: world.upperL,
    upperWorldR: world.upperR ?? world.upperL,
    forearmWorldL: world.forearmL ?? world.upperL * 0.875,
    forearmWorldR: world.forearmR ?? world.upperR ?? world.upperL * 0.875,
    rejects: [],
    hipWidthPx: 90,
  };
}

function matchedUpper(shoulderWorld: number) {
  return shoulderWorld * (model.upperArmLengthL / model.shoulderWidth);
}

function pose(elbowVis = 1, wristVis = 1): ProportionPose {
  const point = (x: number, y: number, visibility = 1) => ({ x, y, visibility });
  const world = (x: number, y: number, z = 0) => ({ x, y, z, visibility: 1 });
  return {
    leftShoulder: point(80, 80),
    rightShoulder: point(220, 80),
    leftElbow: point(70, 150, elbowVis),
    rightElbow: point(230, 150, elbowVis),
    leftWrist: point(60, 220, wristVis),
    rightWrist: point(240, 220, wristVis),
    leftHip: point(100, 240),
    rightHip: point(200, 240),
    world: {
      leftShoulder: world(-0.2, 0.2),
      rightShoulder: world(0.2, 0.2),
      leftElbow: world(-0.28, -0.1),
      rightElbow: world(0.28, -0.1),
      leftWrist: world(-0.3, -0.35),
      rightWrist: world(0.3, -0.35),
      leftHip: world(-0.12, -0.4),
      rightHip: world(0.12, -0.4),
    },
  };
}

describe("shoulder arm reference", () => {
  it("records the landmark-versus-origin assumption", () => {
    expect(ARM_LENGTH_REFERENCE_NOTE).toContain("upper-arm origin");
  });

  it("returns a ratio near 1 when the observation matches the bind", () => {
    const list = samples(8, (index) => row(index * 120, {
      shoulder: 0.4,
      torso: 0.5,
      upperL: matchedUpper(0.4),
      forearmL: 0.4 * (model.forearmLengthL / model.shoulderWidth),
    }));
    const ratios = ratiosFromSamples(list, model, 1200, "shoulder");
    expect(ratios.ready).toBe(true);
    expect(ratios.upperL).toBeCloseTo(1, 5);
    expect(ratios.forearmL).toBeCloseTo(1, 5);
    expect(ratios.upperL).toBeGreaterThan(0.75);
    expect(ratios.upperL).toBeLessThan(1.35);
  });

  it("keeps a long torso from shrinking an arm that matches the shoulders", () => {
    const narrow = { shoulder: 0.3, torso: 1.2, upperL: matchedUpper(0.3) };
    const list = samples(8, (index) => row(index * 120, narrow));
    const shoulder = ratiosFromSamples(list, model, 1200, "shoulder");
    const torso = ratiosFromSamples(list, model, 1200, "torso");
    expect(shoulder.upperL).toBeCloseTo(1, 5);
    expect(torso.upperL).toBeLessThan(shoulder.upperL);
    expect(effectiveArmLength(model.upperArmLengthL, shoulder.upperL, 1)).toBeCloseTo(model.upperArmLengthL, 5);
    expect(effectiveArmLength(model.upperArmLengthL, torso.upperL, 1)).toBeLessThan(model.upperArmLengthL);
  });

  it("keeps a short torso from stretching an arm that matches the shoulders", () => {
    const wide = { shoulder: 0.9, torso: 0.2, upperL: matchedUpper(0.9) };
    const list = samples(8, (index) => row(index * 120, wide));
    const shoulder = ratiosFromSamples(list, model, 1200, "shoulder");
    const torso = ratiosFromSamples(list, model, 1200, "torso");
    expect(shoulder.upperL).toBeCloseTo(1, 5);
    expect(torso.upperL).toBeGreaterThan(shoulder.upperL);
  });

  it("allows a different forearm ratio", () => {
    const list = samples(8, (index) => row(index * 120, {
      shoulder: 0.4,
      torso: 0.5,
      upperL: matchedUpper(0.4),
      forearmL: matchedUpper(0.4) * 1.2,
    }));
    const ratios = ratiosFromSamples(list, model, 1200, "shoulder");
    expect(ratios.upperL).toBeCloseTo(1, 5);
    expect(ratios.forearmL).toBeGreaterThan(1.1);
  });

  it("keeps the ratio when distance scales the world and crop only changes pixels", () => {
    const base = samples(8, (index) => row(index * 120, { shoulder: 0.4, torso: 0.5, upperL: matchedUpper(0.4) }));
    const farther = samples(8, (index) => row(index * 120, { shoulder: 0.8, torso: 1, upperL: matchedUpper(0.4) * 2 }));
    const cropped = samples(8, (index) => row(index * 120, { shoulder: 0.4, torso: 0.5, upperL: matchedUpper(0.4) }, { shoulder: 60, torso: 80 }));
    const turned = samples(8, (index) => row(index * 120, { shoulder: 0.4, torso: 0.5, upperL: matchedUpper(0.4) }, { shoulder: 90, torso: 160 }));
    const original = ratiosFromSamples(base, model, 1200, "shoulder").upperL;
    expect(Math.abs(ratiosFromSamples(farther, model, 1200, "shoulder").upperL - original)).toBeLessThanOrEqual(RATIO_SHIFT);
    expect(ratiosFromSamples(cropped, model, 1200, "shoulder").upperL).toBeCloseTo(original, 5);
    expect(ratiosFromSamples(turned, model, 1200, "shoulder").upperL).toBeCloseTo(original, 5);
  });

  it("ignores one noisy length in the median", () => {
    const clean = samples(8, (index) => row(index * 120, { shoulder: 0.4, torso: 0.5, upperL: matchedUpper(0.4) }));
    const noisy = clean.map((sample, index) => index === 3 ? { ...sample, upperWorldL: sample.upperWorldL * 8 } : sample);
    const original = ratiosFromSamples(clean, model, 1200, "shoulder").upperL;
    expect(Math.abs(ratiosFromSamples(noisy, model, 1200, "shoulder").upperL - original)).toBeLessThanOrEqual(RATIO_SHIFT);
  });
});

describe("arm sample gates", () => {
  it("drops an elbow below the arm visibility threshold from the locked length", () => {
    const hidden = proportionSampleFromPose(pose(0.2, 1), 0);
    expect(hidden.sample?.upperWorldL).toBe(0);
    expect(hidden.rejects).toContain("elbow_low_l");
    expect(hidden.sample?.forearmWorldL).toBeGreaterThan(0);
    const visible = proportionSampleFromPose(pose(1, 1), 0, { segmentGate: false });
    const calibrator = createProportionCalibrator("shoulder");
    for (let index = 0; index < 8; index += 1) {
      const next = proportionSampleFromPose(pose(0.2, 1), index * 120).sample!;
      calibrator.push({ ...next, at: index * 120 });
    }
    const locked = calibrator.current(model, 1200);
    expect(locked.ready).toBe(true);
    expect(locked.upperL).toBe(1);
    expect(visible.sample!.upperWorldL).toBeGreaterThan(0);
  });

  it("drops a dim wrist from the forearm and leaves the upper arm", () => {
    const built = proportionSampleFromPose(pose(1, 0.1), 0);
    expect(built.rejects).toContain("wrist_low_l");
    expect(built.sample?.forearmWorldL).toBe(0);
    expect(built.sample?.upperWorldL).toBeGreaterThan(0);
  });

  it("stays at the identity ratios until enough samples arrive", () => {
    const calibrator = createProportionCalibrator();
    for (let index = 0; index < 3; index += 1) {
      calibrator.push(row(index * 100, { shoulder: 0.4, torso: 0.5, upperL: matchedUpper(0.4) }));
    }
    const status = calibrator.status(model, 300);
    expect(status.phase).toBe("collecting");
    expect(status.ratios.ready).toBe(false);
    expect(status.ratios.upperL).toBe(1);
  });

  it("locks, ignores later motion, and allows a new lock after reset", () => {
    const calibrator = createProportionCalibrator("shoulder");
    for (let index = 0; index < 8; index += 1) {
      calibrator.push(row(index * 120, { shoulder: 0.4, torso: 0.5, upperL: matchedUpper(0.4) }));
    }
    const locked = calibrator.status(model, 1200);
    expect(locked.phase).toBe("locked");
    for (let index = 0; index < 8; index += 1) {
      calibrator.push(row(2000 + index * 120, { shoulder: 0.4, torso: 0.5, upperL: matchedUpper(0.4) * 1.5 }));
    }
    expect(calibrator.current(model, 3000).upperL).toBe(locked.ratios.upperL);
    calibrator.reset();
    const reset = calibrator.status(model, 3000);
    expect(reset.phase).toBe("reset");
    expect(reset.ratios.ready).toBe(false);
    for (let index = 0; index < 8; index += 1) {
      calibrator.push(row(4000 + index * 120, { shoulder: 0.4, torso: 0.5, upperL: matchedUpper(0.4) * 1.2 }));
    }
    const next = calibrator.status(model, 5000);
    expect(next.phase).toBe("locked");
    expect(next.ratios.upperL).not.toBe(locked.ratios.upperL);
  });

  it("names a rejected torso sample and a ratio that touches the clamp", () => {
    const calibrator = createProportionCalibrator("torso");
    const hidden = proportionSampleFromPose(pose(1, 1), 0);
    hidden.sample = null;
    calibrator.noteReject(["shoulder_low"]);
    expect(calibrator.status(model, 0).phase).toBe("rejected");
    expect(calibrator.status(model, 0).rejects).toEqual(["shoulder_low"]);
    for (let index = 0; index < 8; index += 1) {
      calibrator.push(row(index * 120, { shoulder: 0.3, torso: 1.2, upperL: matchedUpper(0.3) }));
    }
    const status = calibrator.status(model, 1200);
    expect(status.phase).toBe("locked");
    expect(status.clamped).toBe(true);
    expect(formatTouches(status.ratios.upperL)).toBe(true);
  });
});

function formatTouches(value: number) {
  return value === 0.75 || value === 1.35;
}
