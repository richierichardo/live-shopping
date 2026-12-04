import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createSkeleton } from "./garment-mesh";
import { captureArmLengthBind, createArmSolverMemory, solveArmChain } from "./arm-solver";
import { BONE_STILL_STD, FILTER_AFTER, FILTER_BEFORE, LIVE_QUATERNION_TAU } from "./tryon-filter-baseline";
import {
  FILTER_DELTAS_SEC,
  FILTER_PATTERNS,
  SCREEN_ONE_EURO,
  STILL_WARMUP_SEC,
  WORLD_XY_ONE_EURO,
  WORLD_Z_ONE_EURO,
  createLandmarkFilter,
  RECOVERY_BLEND_FRAMES,
  createOneEuroState,
  emaScalarFilter,
  measureSeries,
  motionSample,
  oneEuroScalarFilter,
  quaternionTauAfterBaseline,
  resetLandmarkFilter,
  roundMetric,
  shouldResetPoint,
  shouldResetWorld,
  smoothAcceptedPose,
  stepOneEuro,
  stepVisibilityEma,
  type FilterablePose,
  type MotionPattern,
} from "./tryon-filter";

function cell(table: typeof FILTER_BEFORE, pattern: MotionPattern, dtSeconds: number) {
  const found = table.find((row) => row.pattern === pattern && row.dtSeconds === dtSeconds);
  if (!found) throw new Error(`missing ${pattern} ${dtSeconds}`);
  return found;
}

function expectRow(actual: ReturnType<typeof measureSeries>, stored: (typeof FILTER_BEFORE)[number]) {
  expect(roundMetric(actual.settleMs)).toBe(stored.settleMs);
  expect(roundMetric(actual.peakLagPx)).toBe(stored.peakLagPx);
  expect(roundMetric(actual.stillStdPx)).toBe(stored.stillStdPx);
  expect(roundMetric(actual.errorAt50Ms)).toBe(stored.errorAt50Ms);
  expect(roundMetric(actual.tailMs)).toBe(stored.tailMs);
}

function std(values: number[]) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
}

function boneStillStd(dt: number, mode: "baseline" | "direct") {
  const group = new THREE.Group();
  const built = createSkeleton(group);
  group.updateMatrixWorld(true);
  const forearm = built.bones.get("forearm.L")!;
  const bind = captureArmLengthBind(forearm);
  const chain = {
    root: built.rootBone,
    shoulder: built.bones.get("shoulder.L")!,
    upper: built.bones.get("upper_arm.L")!,
    forearm,
  };
  chain.root.updateMatrixWorld(true);
  const elbowBind = chain.root.worldToLocal(chain.forearm.getWorldPosition(new THREE.Vector3()));
  const wristBind = chain.root.worldToLocal(chain.forearm.localToWorld(bind.forearmRest.clone()));
  const memory = createArmSolverMemory();
  const filter = mode === "baseline" ? emaScalarFilter(1) : oneEuroScalarFilter();
  const samples: number[] = [];
  const count = Math.round(1.4 / dt);
  const scale = bind.upperLength * 0.02;
  for (let index = 0; index <= count; index += 1) {
    const timeSec = index * dt;
    const filtered = filter.step(motionSample("still", timeSec, index) - 100, timeSec);
    const offset = new THREE.Vector3(filtered * scale, 0, 0);
    const solved = solveArmChain({
      chain,
      bind,
      memory,
      elbowTarget: elbowBind.clone().add(offset),
      wristTarget: wristBind.clone().add(offset),
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: dt,
      solveUpper: true,
      solveForearm: true,
      quaternionTau: mode === "direct" ? null : undefined,
    });
    if (timeSec + 1e-9 >= STILL_WARMUP_SEC) samples.push(solved.wrist.x - wristBind.x);
  }
  return std(samples);
}

function point(x: number, y: number, visibility = 1) {
  return { x, y, visibility };
}

function world(x: number, y = 0, z = 0) {
  return { x, y, z, visibility: 1 };
}

function poseWithWrist(x: number, worldX: number, visibility = 1): FilterablePose {
  return {
    leftShoulder: point(100, 40),
    rightShoulder: point(300, 40),
    leftElbow: point(90, 120),
    rightElbow: point(310, 120),
    leftWrist: point(x, 180, visibility),
    rightWrist: point(320, 180),
    leftHip: point(130, 240),
    rightHip: point(270, 240),
    world: {
      leftShoulder: world(0),
      rightShoulder: world(0.4),
      leftElbow: world(-0.05, -0.2),
      rightElbow: world(0.45, -0.2),
      leftWrist: world(worldX, -0.4),
      rightWrist: world(0.5, -0.4),
      leftHip: world(0.05, -0.5),
      rightHip: world(0.35, -0.5),
    },
  };
}

describe("filter baseline", () => {
  it("reproduces the stored exponential measurements", () => {
    for (const pattern of FILTER_PATTERNS) {
      for (const dt of FILTER_DELTAS_SEC) {
        const measured = measureSeries(pattern, dt, emaScalarFilter(1));
        expectRow(measured, cell(FILTER_BEFORE, pattern, dt));
      }
    }
  });

  it("keeps the visibility scale on the copied exponential", () => {
    const full = stepVisibilityEma(0, 10, 0.016, 1);
    const dim = stepVisibilityEma(0, 10, 0.016, 0.5);
    expect(full).toBeGreaterThan(dim);
    expect(dim).toBeGreaterThan(0);
  });
});

describe("one euro", () => {
  it("uses the written screen and world parameters", () => {
    expect(SCREEN_ONE_EURO).toEqual({ minCutoffHz: 1, beta: 0.01, dCutoffHz: 1 });
    expect(WORLD_XY_ONE_EURO).toEqual({ minCutoffHz: 1, beta: 0.5, dCutoffHz: 1 });
    expect(WORLD_Z_ONE_EURO).toEqual({ minCutoffHz: 1.7, beta: 0.3, dCutoffHz: 1 });
  });

  it("matches the stored one euro measurements and the gates", () => {
    for (const pattern of FILTER_PATTERNS) {
      for (const dt of FILTER_DELTAS_SEC) {
        const measured = measureSeries(pattern, dt, oneEuroScalarFilter());
        const after = cell(FILTER_AFTER, pattern, dt);
        const before = cell(FILTER_BEFORE, pattern, dt);
        expectRow(measured, after);
        if (pattern === "still") expect(after.stillStdPx).toBeLessThan(before.stillStdPx);
        if (pattern === "fast") expect(after.errorAt50Ms).toBeLessThan(before.errorAt50Ms);
        if (pattern === "reverse") expect(after.tailMs).toBeLessThanOrEqual(before.tailMs);
      }
    }
  });

  it("derives speed from the previous raw sample and ignores a repeated timestamp", () => {
    const state = createOneEuroState();
    expect(stepOneEuro(state, 0, 0, SCREEN_ONE_EURO)).toBe(0);
    const moved = stepOneEuro(state, 10, 0.016, SCREEN_ONE_EURO);
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(10);
    expect(state.raw).toBe(10);
    const repeated = stepOneEuro(state, 40, 0.016, SCREEN_ONE_EURO);
    expect(repeated).toBe(moved);
    expect(state.raw).toBe(10);
  });

  it("resets on a new session and on a jump larger than half the shoulder span", () => {
    const filter = createLandmarkFilter();
    const first = poseWithWrist(80, -0.1);
    smoothAcceptedPose(filter, first, { nose: point(200, 20), leftEar: point(170, 30), rightEar: point(230, 30) }, 1);
    expect(first.leftWrist.x).toBe(80);

    const small = poseWithWrist(90, -0.08, 0.2);
    const dim = poseWithWrist(90, -0.08, 1);
    smoothAcceptedPose(filter, small, null, 1.016);
    resetLandmarkFilter(filter);
    smoothAcceptedPose(filter, poseWithWrist(80, -0.1), null, 1);
    smoothAcceptedPose(filter, dim, null, 1.016);
    expect(small.leftWrist.x).toBeCloseTo(dim.leftWrist.x, 6);
    expect(small.world.leftWrist.z).toBeCloseTo(dim.world.leftWrist.z, 6);

    const jumped = poseWithWrist(80 + 120, -0.1 + 0.3);
    smoothAcceptedPose(filter, jumped, null, 1.032);
    expect(jumped.leftWrist.x).toBe(80 + 120);
    expect(jumped.world.leftWrist.x).toBeCloseTo(-0.1 + 0.3, 6);
    expect(shouldResetPoint({ x: 80, y: 180 }, { x: 200, y: 180 }, 200)).toBe(true);
    expect(shouldResetPoint({ x: 80, y: 180 }, { x: 100, y: 180 }, 200)).toBe(false);
    expect(shouldResetWorld({ x: 0, y: 0, z: 0 }, { x: 0.3, y: 0, z: 0 }, 0.4)).toBe(true);
    expect(shouldResetWorld({ x: 0, y: 0, z: 0 }, { x: 0.1, y: 0, z: 0 }, 0.4)).toBe(false);
  });

  it("resets a large jump after a gap and reaches that sample within three frames", () => {
    const filter = createLandmarkFilter();
    smoothAcceptedPose(filter, poseWithWrist(80, -0.1), null, 1);
    const samples: number[] = [];
    for (let frame = 0; frame < RECOVERY_BLEND_FRAMES; frame += 1) {
      const returned = poseWithWrist(220, 0.5);
      smoothAcceptedPose(filter, returned, null, 1.016 + frame * 0.016);
      samples.push(returned.leftWrist.x);
    }
    const settled = samples.findIndex((value) => Math.abs(value - 220) < 1e-6);
    expect(settled).toBeGreaterThanOrEqual(0);
    expect(settled).toBeLessThan(RECOVERY_BLEND_FRAMES);
    expect(samples[0]).toBe(220);

    const filterSmall = createLandmarkFilter();
    smoothAcceptedPose(filterSmall, poseWithWrist(80, -0.1), null, 1);
    const small = poseWithWrist(90, -0.08);
    smoothAcceptedPose(filterSmall, small, null, 1.016);
    expect(small.leftWrist.x).toBeGreaterThan(80);
    expect(small.leftWrist.x).toBeLessThan(90);
  });

  it("does not feed a held joint", () => {
    const filter = createLandmarkFilter();
    smoothAcceptedPose(filter, poseWithWrist(80, -0.1), null, 1);
    const next = poseWithWrist(140, 0.2);
    next.leftElbow.x = 160;
    smoothAcceptedPose(filter, next, null, 1.016, ["leftWrist"]);
    expect(next.leftWrist.x).toBe(140);
    expect(next.leftElbow.x).toBeGreaterThan(90);
    expect(next.leftElbow.x).toBeLessThan(160);
  });
});

describe("quaternion decision", () => {
  it("drops the slerp because the direct bone is quieter than the stacked baseline", () => {
    for (const row of BONE_STILL_STD) {
      const baseline = boneStillStd(row.dtSeconds, "baseline");
      const direct = boneStillStd(row.dtSeconds, "direct");
      expect(baseline).toBeCloseTo(row.baseline, 8);
      expect(direct).toBeCloseTo(row.direct, 8);
      expect(direct).toBeLessThan(baseline);
      expect(quaternionTauAfterBaseline(baseline, direct)).toBeNull();
    }
    expect(LIVE_QUATERNION_TAU).toBeNull();
  });

  it("reads the actual elbow after the upper arm has moved", () => {
    const group = new THREE.Group();
    const built = createSkeleton(group);
    group.updateMatrixWorld(true);
    const forearm = built.bones.get("forearm.L")!;
    const bind = captureArmLengthBind(forearm);
    const chain = {
      root: built.rootBone,
      shoulder: built.bones.get("shoulder.L")!,
      upper: built.bones.get("upper_arm.L")!,
      forearm,
    };
    chain.root.updateMatrixWorld(true);
    const elbowBefore = chain.root.worldToLocal(forearm.getWorldPosition(new THREE.Vector3()));
    const origin = chain.root.worldToLocal(chain.upper.getWorldPosition(new THREE.Vector3()));
    const elbowTarget = origin.clone().add(new THREE.Vector3(-bind.upperLength, 0, 0));
    const wristTarget = elbowTarget.clone().add(new THREE.Vector3(0, -bind.forearmLength, 0));
    const solved = solveArmChain({
      chain,
      bind,
      memory: createArmSolverMemory(),
      elbowTarget,
      wristTarget,
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 0.016,
      solveUpper: true,
      solveForearm: true,
      quaternionTau: LIVE_QUATERNION_TAU,
    });
    const elbowAfter = chain.root.worldToLocal(forearm.getWorldPosition(new THREE.Vector3()));
    expect(solved.elbow.distanceTo(elbowAfter)).toBeLessThan(1e-6);
    expect(solved.elbow.distanceTo(elbowBefore)).toBeGreaterThan(bind.upperLength * 0.25);
    expect(solved.upperActual).toBeCloseTo(bind.upperLength, 3);
    expect(Number.isFinite(chain.upper.quaternion.x)).toBe(true);
    expect(Number.isFinite(chain.forearm.quaternion.w)).toBe(true);
  });
});

describe("live wiring", () => {
  it("filters accepted landmarks in the modal and snaps the live quaternion", () => {
    const modal = readFileSync(new URL("../components/try-on-modal.tsx", import.meta.url), "utf8");
    const garment = readFileSync(new URL("./garment-3d.ts", import.meta.url), "utf8");
    expect(modal).toContain("smoothAcceptedPose");
    expect(modal).toContain("resetLandmarkFilter");
    expect(modal).not.toContain("dtAlpha(dtSeconds, 0.08)");
    expect(modal).toContain("dtAlpha(dtSeconds, 0.12)");
    expect(garment).toContain("LIVE_QUATERNION_TAU");
    const stopStart = modal.indexOf("const stopCamera");
    const stop = modal.slice(stopStart, modal.indexOf("useEffect", stopStart));
    expect(stop).toContain("resetLandmarkFilter");
  });
});
