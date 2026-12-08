import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createSkeleton } from "./garment-mesh";
import { orthoToStage } from "./tryon-coords";
import {
  ARM_TARGET_RULE,
  captureArmLengthBind,
  createArmSolverMemory,
  filterLayerResiduals,
  FOREARM_LIMIT,
  residualsFromScreenJoints,
  solveArmChain,
  UPPER_ARM_LIMIT,
  type ArmLengthBind,
  type ArmSideChain,
  type ArmSolveResult,
} from "./arm-solver";
import { rayAgainstWorldChain } from "./tryon-fit-target";
import { rawLandmarkIsFresh } from "./tryon-debug";

const POSITION_TOLERANCE = 1e-3;

function rig() {
  const group = new THREE.Group();
  const built = createSkeleton(group);
  group.updateMatrixWorld(true);
  return {
    group,
    ...built,
    bind: {
      L: captureArmLengthBind(built.bones.get("forearm.L")!),
      R: captureArmLengthBind(built.bones.get("forearm.R")!),
    },
  };
}

function chainOf(built: ReturnType<typeof rig>, side: "L" | "R"): ArmSideChain {
  return {
    root: built.rootBone,
    shoulder: built.bones.get(`shoulder.${side}`)!,
    upper: built.bones.get(`upper_arm.${side}`)!,
    forearm: built.bones.get(`forearm.${side}`)!,
  };
}

function rootPoint(root: THREE.Object3D, object: THREE.Object3D) {
  root.updateMatrixWorld(true);
  return root.worldToLocal(object.getWorldPosition(new THREE.Vector3()));
}

function solve(
  chain: ArmSideChain,
  bind: ArmLengthBind,
  elbowTarget: THREE.Vector3,
  wristTarget: THREE.Vector3,
  ratios = { upper: 1, forearm: 1 },
  dtSeconds = 1,
) {
  return solveArmChain({
    chain,
    bind,
    memory: createArmSolverMemory(),
    elbowTarget,
    wristTarget,
    upperRatio: ratios.upper,
    forearmRatio: ratios.forearm,
    dtSeconds,
    solveUpper: true,
    solveForearm: true,
  });
}

function reach(origin: THREE.Vector3, bind: ArmLengthBind, upperDir: THREE.Vector3, forearmDir: THREE.Vector3, ratios = { upper: 1, forearm: 1 }) {
  const elbow = origin.clone().add(upperDir.clone().normalize().multiplyScalar(bind.upperLength * ratios.upper));
  const wrist = elbow.clone().add(forearmDir.clone().normalize().multiplyScalar(bind.forearmLength * ratios.forearm));
  return { elbow, wrist };
}

function direction(from: THREE.Vector3, to: THREE.Vector3) {
  return to.clone().sub(from).normalize();
}

describe("arm solver on a Three.js skeleton", () => {
  it("holds the rest pose at the bind joints", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const elbowBind = rootPoint(chain.root, chain.forearm);
    const wristBind = rootPoint(chain.root, built.bones.get("wrist.L")!);
    const solved = solve(chain, built.bind.L, elbowBind, wristBind);
    expect(solved.elbow.distanceTo(elbowBind)).toBeLessThan(POSITION_TOLERANCE);
    expect(solved.wrist.distanceTo(wristBind)).toBeLessThan(POSITION_TOLERANCE);
    expect(solved.upperOrigin.distanceTo(origin)).toBeLessThan(POSITION_TOLERANCE);
  });

  it("extends both arms from the upper-arm joint", () => {
    const built = rig();
    for (const side of ["L", "R"] as const) {
      const chain = chainOf(built, side);
      const origin = rootPoint(chain.root, chain.upper);
      const outward = new THREE.Vector3(side === "L" ? -1 : 1, 0, 0);
      const targets = reach(origin, built.bind[side], outward, outward);
      const solved = solve(chain, built.bind[side], targets.elbow, targets.wrist);
      expect(solved.elbow.distanceTo(targets.elbow)).toBeLessThan(POSITION_TOLERANCE);
      expect(solved.wrist.distanceTo(targets.wrist)).toBeLessThan(POSITION_TOLERANCE);
      expect(direction(solved.upperOrigin, solved.elbow).dot(outward)).toBeGreaterThan(0.999);
    }
  });

  it("keeps the forearm direction while the upper arm rotates", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const targets = reach(origin, built.bind.L, new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, -1, 0));
    const solved = solve(chain, built.bind.L, targets.elbow, targets.wrist);
    expect(direction(solved.upperOrigin, solved.elbow).dot(new THREE.Vector3(-1, 0, 0))).toBeGreaterThan(0.999);
    expect(direction(solved.elbow, solved.wrist).dot(new THREE.Vector3(0, -1, 0))).toBeGreaterThan(0.999);
    expect(solved.wrist.distanceTo(targets.wrist)).toBeLessThan(POSITION_TOLERANCE);
  });

  it("bends the elbow and reaches a hand forward on Z", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const bent = reach(origin, built.bind.L, built.bind.L.upperRest, new THREE.Vector3(-1, 0, 0));
    const bentSolved = solve(chain, built.bind.L, bent.elbow, bent.wrist);
    expect(direction(bentSolved.elbow, bentSolved.wrist).dot(new THREE.Vector3(-1, 0, 0))).toBeGreaterThan(0.999);

    const fresh = rig();
    const forwardChain = chainOf(fresh, "L");
    const forwardOrigin = rootPoint(forwardChain.root, forwardChain.upper);
    const forward = reach(forwardOrigin, fresh.bind.L, fresh.bind.L.upperRest, new THREE.Vector3(0, -0.25, 1));
    const forwardSolved = solve(forwardChain, fresh.bind.L, forward.elbow, forward.wrist);
    expect(forwardSolved.wrist.z).toBeGreaterThan(forwardSolved.elbow.z + fresh.bind.L.forearmLength * 0.5);
    expect(forwardSolved.wrist.distanceTo(forward.wrist)).toBeLessThan(POSITION_TOLERANCE);
  });

  it("matches unequal segment lengths without stacking parent scale", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const ratios = { upper: 1.2, forearm: 1.2 };
    const targets = reach(origin, built.bind.L, built.bind.L.upperRest, built.bind.L.forearmRest, ratios);
    const solved = solve(chain, built.bind.L, targets.elbow, targets.wrist, ratios);
    expect(solved.upperActual / built.bind.L.upperLength).toBeCloseTo(1.2, 3);
    expect(solved.forearmActual / built.bind.L.forearmLength).toBeCloseTo(1.2, 3);
    expect(solved.forearmActual / built.bind.L.forearmLength).toBeLessThan(1.3);
    expect(chain.upper.scale.x).toBe(1);
    expect(chain.forearm.scale.x).toBe(1);
    expect(solved.elbow.distanceTo(targets.elbow)).toBeLessThan(POSITION_TOLERANCE);

    const uneven = rig();
    const unevenChain = chainOf(uneven, "R");
    const unevenOrigin = rootPoint(unevenChain.root, unevenChain.upper);
    const unevenRatios = { upper: 1.3, forearm: 0.8 };
    const unevenTargets = reach(unevenOrigin, uneven.bind.R, uneven.bind.R.upperRest, new THREE.Vector3(0.2, -1, 0.1), unevenRatios);
    const unevenSolved = solve(unevenChain, uneven.bind.R, unevenTargets.elbow, unevenTargets.wrist, unevenRatios);
    expect(unevenSolved.upperActual / uneven.bind.R.upperLength).toBeCloseTo(1.3, 3);
    expect(unevenSolved.forearmActual / uneven.bind.R.forearmLength).toBeCloseTo(0.8, 3);
  });

  it("follows a rotated root in world space", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    built.rootBone.rotation.y = 0.4;
    const origin = rootPoint(chain.root, chain.upper);
    const targets = reach(origin, built.bind.L, new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, -1, 0));
    const solved = solve(chain, built.bind.L, targets.elbow, targets.wrist);
    expect(direction(solved.elbow, solved.wrist).dot(new THREE.Vector3(0, -1, 0))).toBeGreaterThan(0.999);
    const elbowWorld = chain.root.localToWorld(solved.elbow.clone());
    const wristWorld = chain.root.localToWorld(solved.wrist.clone());
    const expected = new THREE.Vector3(0, -1, 0).applyQuaternion(built.rootBone.getWorldQuaternion(new THREE.Quaternion()));
    expect(direction(elbowWorld, wristWorld).dot(expected)).toBeGreaterThan(0.999);
  });

  it("snaps when the live tau is null and does not keep moving on a repeated target", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const targets = reach(origin, built.bind.L, new THREE.Vector3(-1, 0, 0), new THREE.Vector3(-1, 0, 0));
    const memory = createArmSolverMemory();
    const once = solveArmChain({
      chain,
      bind: built.bind.L,
      memory,
      elbowTarget: targets.elbow,
      wristTarget: targets.wrist,
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 0.016,
      solveUpper: true,
      solveForearm: true,
      quaternionTau: null,
    });
    expect(direction(origin, once.elbow).angleTo(new THREE.Vector3(-1, 0, 0))).toBeLessThan(1e-3);
    const again = solveArmChain({
      chain,
      bind: built.bind.L,
      memory,
      elbowTarget: targets.elbow,
      wristTarget: targets.wrist,
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 0.016,
      solveUpper: true,
      solveForearm: true,
      quaternionTau: null,
    });
    expect(again.wrist.distanceTo(once.wrist)).toBeLessThan(1e-6);
    const held = solveArmChain({
      chain,
      bind: built.bind.L,
      memory,
      elbowTarget: origin.clone(),
      wristTarget: origin.clone(),
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 0.016,
      solveUpper: true,
      solveForearm: true,
      quaternionTau: 0.04,
      applyQuaternion: false,
    });
    expect(held.elbow.distanceTo(again.elbow)).toBeLessThan(1e-6);
  });

  it("settles after the baseline tau and honors different frame steps", () => {
    const run = (dt: number, frames: number) => {
      const built = rig();
      const chain = chainOf(built, "L");
      const origin = rootPoint(chain.root, chain.upper);
      const targets = reach(origin, built.bind.L, new THREE.Vector3(-1, 0, 0), new THREE.Vector3(-1, 0, 0));
      const memory = createArmSolverMemory();
      let solved: ArmSolveResult | null = null;
      for (let frame = 0; frame < frames; frame += 1) {
        solved = solveArmChain({
          chain,
          bind: built.bind.L,
          memory,
          elbowTarget: targets.elbow,
          wristTarget: targets.wrist,
          upperRatio: 1,
          forearmRatio: 1,
          dtSeconds: dt,
          solveUpper: true,
          solveForearm: true,
        });
      }
      const error = direction(origin, solved!.elbow).angleTo(new THREE.Vector3(-1, 0, 0));
      return error;
    };

    expect(run(0.02, 1)).toBeGreaterThan(0.4);
    expect(run(0.02, 5)).toBeGreaterThan(run(0.1, 5));
    expect(run(0.02, 40)).toBeLessThan(1e-3);
    expect(run(0.1, 8)).toBeLessThan(1e-3);
  });

  it("reads residual from the joint after it moves", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    built.group.scale.setScalar(200);
    built.group.updateMatrixWorld(true);
    const elbowBind = rootPoint(chain.root, chain.forearm);
    const project = (local: THREE.Vector3) => {
      const world = chain.root.localToWorld(local.clone());
      return orthoToStage(world.x, world.y, 400, 360);
    };
    const rest = project(elbowBind);
    const origin = rootPoint(chain.root, chain.upper);
    const targets = reach(origin, built.bind.L, new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, -1, 0));
    const solved = solve(chain, built.bind.L, targets.elbow, targets.wrist);
    const moved = project(solved.elbow);
    const restResidual = residualsFromScreenJoints([
      { label: "elbow.L", cameraX: 180, cameraY: 120, modelX: rest.x, modelY: rest.y },
    ], 120)[0]!;
    const movedResidual = residualsFromScreenJoints([
      { label: "elbow.L", cameraX: 180, cameraY: 120, modelX: moved.x, modelY: moved.y },
    ], 120)[0]!;
    expect(Math.abs(movedResidual.errorPx - restResidual.errorPx)).toBeGreaterThan(1);
    expect(movedResidual.modelX).not.toBeCloseTo(restResidual.modelX, 1);
    expect(movedResidual.errorPct).toBeCloseTo((movedResidual.errorPx / 120) * 100, 5);
  });
});

describe("actual joint after the matrix update", () => {
  it("places a reachable elbow and wrist on the target and keeps the locked length", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const bindElbow = rootPoint(chain.root, chain.forearm);
    const origin = rootPoint(chain.root, chain.upper);
    const targets = reach(origin, built.bind.L, new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, -1, 0));
    const solved = solveArmChain({
      chain,
      bind: built.bind.L,
      memory: createArmSolverMemory(),
      elbowTarget: targets.elbow,
      wristTarget: targets.wrist,
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 1,
      quaternionTau: null,
      solveUpper: true,
      solveForearm: true,
    });
    expect(solved.elbow.distanceTo(bindElbow)).toBeGreaterThan(0.05);
    expect(solved.elbow.distanceTo(targets.elbow)).toBeLessThan(POSITION_TOLERANCE);
    expect(solved.wrist.distanceTo(targets.wrist)).toBeLessThan(POSITION_TOLERANCE);
    expect(solved.upperActual).toBeCloseTo(solved.upperTarget, 4);
    expect(solved.forearmActual).toBeCloseTo(solved.forearmTarget, 4);
    expect(solved.sideClass).toBe("reachable");
  });

  it("keeps the locked length when the ray and the world chain disagree", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const locked = built.bind.L.upperLength;
    const chainPoint = origin.clone().add(new THREE.Vector3(-locked, 0, 0));
    const rayTarget = chainPoint.clone().add(new THREE.Vector3(0, 0.25, 0));
    const gap = rayAgainstWorldChain({
      origin,
      rayTarget,
      chainPoint,
      lockedLength: locked,
    });
    expect(gap.unit).toBe("garment-root local");
    expect(gap.zSign).toContain("smaller");
    expect(gap.rule).toBe(ARM_TARGET_RULE);
    expect(gap.endpointGap).toBeCloseTo(0.25, 4);
    expect(gap.keptLength).toBe(locked);

    const wristTarget = rayTarget.clone().add(new THREE.Vector3(0, -locked, 0));
    const solved = solveArmChain({
      chain,
      bind: built.bind.L,
      memory: createArmSolverMemory(),
      elbowTarget: rayTarget,
      wristTarget,
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 1,
      quaternionTau: null,
      solveUpper: true,
      solveForearm: true,
    });
    // Locked length stays; two-bone IK leaves the inconsistent elbow hint (residual).
    expect(solved.upperActual).toBeCloseTo(locked, 3);
    expect(solved.upperEndpoint).toBeGreaterThan(0.08);
    expect(solved.wrist.distanceTo(wristTarget)).toBeLessThan(0.05);
    // Hint residual / segment quality must not become a reach label by itself.
    expect(solved.upperClass).not.toBe("too_far");
    expect(UPPER_ARM_LIMIT).toBe(2.4);
    expect(FOREARM_LIMIT).toBe(2.2);
  });

  it("projects a wrist that is too far onto L1+L2 and keeps a finite pose", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const maxR = built.bind.L.upperLength + built.bind.L.forearmLength;
    const far = origin.clone().add(new THREE.Vector3(-1, -1, 0).normalize().multiplyScalar(maxR * 2.5));
    const elbow = origin.clone().add(new THREE.Vector3(-1, -0.2, 0).normalize().multiplyScalar(built.bind.L.upperLength));
    const solved = solveArmChain({
      chain,
      bind: built.bind.L,
      memory: createArmSolverMemory(),
      elbowTarget: elbow,
      wristTarget: far,
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 1,
      quaternionTau: null,
      solveUpper: true,
      solveForearm: true,
    });
    expect(solved.reachClass).toBe("too_far");
    expect(solved.sideClass).toBe("too_far");
    expect(Number.isFinite(solved.wrist.x)).toBe(true);
    expect(solved.upperActual).toBeCloseTo(solved.upperTarget, 3);
    expect(solved.forearmActual).toBeCloseTo(solved.forearmTarget, 3);
    expect(solved.upperOrigin.distanceTo(solved.wrist)).toBeLessThan(maxR + 1e-2);
  });

  it("projects a wrist that is too close onto |L1-L2| without NaN", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    // Unequal segments so |L1-L2| > 0; wrist at the origin is then too_close.
    const ratios = { upper: 1.3, forearm: 0.7 };
    const minR = Math.abs(built.bind.L.upperLength * ratios.upper - built.bind.L.forearmLength * ratios.forearm);
    const solved = solveArmChain({
      chain,
      bind: built.bind.L,
      memory: createArmSolverMemory(),
      elbowTarget: origin.clone().add(new THREE.Vector3(-0.01, 0, 0)),
      wristTarget: origin.clone(),
      upperRatio: ratios.upper,
      forearmRatio: ratios.forearm,
      dtSeconds: 1,
      quaternionTau: null,
      solveUpper: true,
      solveForearm: true,
    });
    expect(minR).toBeGreaterThan(0.05);
    expect(solved.reachClass).toBe("too_close");
    expect(["too_close", "clamped"]).toContain(solved.sideClass);
    expect(Number.isFinite(solved.wrist.x + solved.wrist.y + solved.wrist.z)).toBe(true);
    expect(solved.upperActual).toBeCloseTo(solved.upperTarget, 3);
    expect(solved.upperOrigin.distanceTo(solved.wrist)).toBeGreaterThan(minR * 0.9);
  });

  it("reports a clamped aim separately from a low-confidence segment", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const opposite = origin.clone().add(built.bind.L.upperRest.clone().multiplyScalar(-1));
    const wrist = opposite.clone().add(new THREE.Vector3(0, -built.bind.L.forearmLength, 0));
    const clamped = solveArmChain({
      chain,
      bind: built.bind.L,
      memory: createArmSolverMemory(),
      elbowTarget: opposite,
      wristTarget: wrist,
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 1,
      quaternionTau: null,
      solveUpper: true,
      solveForearm: true,
    });
    expect(clamped.upperClass).toBe("clamped");
    expect(clamped.upperClampRad).toBeGreaterThan(0);
    expect(clamped.upperActual).toBeCloseTo(clamped.upperTarget, 3);

    const quiet = rig();
    const quietChain = chainOf(quiet, "R");
    const quietSolved = solveArmChain({
      chain: quietChain,
      bind: quiet.bind.R,
      memory: createArmSolverMemory(),
      elbowTarget: new THREE.Vector3(1, 0, 0),
      wristTarget: new THREE.Vector3(1, -1, 0),
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 1,
      quaternionTau: null,
      solveUpper: false,
      solveForearm: false,
    });
    expect(quietSolved.sideClass).toBe("low_confidence");
    expect(quietChain.upper.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-4);
  });

  it("keeps one locked length through a down, bent, forward, and raised pose", () => {
    const poses = [
      [new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, -1, 0)],
      [new THREE.Vector3(-1, -1, 0), new THREE.Vector3(1, -0.2, 0)],
      [new THREE.Vector3(-0.2, -1, 0), new THREE.Vector3(0, -0.2, 1)],
      [new THREE.Vector3(-0.2, 1, 0), new THREE.Vector3(-0.2, 1, 0.2)],
    ];
    for (const [upperDir, forearmDir] of poses) {
      const built = rig();
      const chain = chainOf(built, "L");
      const origin = rootPoint(chain.root, chain.upper);
      const ratios = { upper: 1.1, forearm: 0.9 };
      const targets = reach(origin, built.bind.L, upperDir!, forearmDir!, ratios);
      const solved = solve(chain, built.bind.L, targets.elbow, targets.wrist, ratios);
      expect(solved.upperActual).toBeCloseTo(built.bind.L.upperLength * 1.1, 3);
      expect(solved.forearmActual).toBeCloseTo(built.bind.L.forearmLength * 0.9, 3);
      const again = solve(chain, built.bind.L, targets.elbow, targets.wrist, ratios);
      expect(again.upperActual).toBeCloseTo(solved.upperActual, 3);
    }
  });

  it("classifies equal-length zero reach as reachable while staying finite", () => {
    // |L1-L2|=0 and wrist at the origin is geometrically reachable; orientation is ambiguous.
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const L = built.bind.L.upperLength;
    // Force equal segments via ratios so minR is zero.
    const ratios = {
      upper: 1,
      forearm: L / built.bind.L.forearmLength,
    };
    const solved = solveArmChain({
      chain,
      bind: built.bind.L,
      memory: createArmSolverMemory(),
      elbowTarget: origin.clone().add(new THREE.Vector3(-1, 0, 0).multiplyScalar(L)),
      wristTarget: origin.clone(),
      upperRatio: ratios.upper,
      forearmRatio: ratios.forearm,
      dtSeconds: 1,
      quaternionTau: null,
      solveUpper: true,
      solveForearm: true,
    });
    expect(solved.reachClass).toBe("reachable");
    expect(solved.wristAimReplaced).toBe(true);
    // Original target was the origin; residual must not claim a hit on that point.
    expect(solved.forearmEndpoint).toBeGreaterThan(L * 0.2);
    expect(Number.isFinite(solved.wrist.x + solved.wrist.y + solved.wrist.z)).toBe(true);
    expect(solved.upperActual).toBeCloseTo(L, 3);
    expect(solved.forearmActual).toBeCloseTo(L, 3);
  });

  it("reaches a geometrically reachable wrist when the elbow hint is inconsistent", () => {
    // QA counterexample class: wrist inside L1+L2, no rotation clamp required, but an
    // elbow-first aim left the wrist ~half a chain away. Two-bone IK must prefer wrist.
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const L1 = built.bind.L.upperLength;
    const L2 = built.bind.L.forearmLength;
    const chainLen = L1 + L2;
    const wrist = origin.clone().add(new THREE.Vector3(0, -1, 0).multiplyScalar(chainLen * 0.65));
    const inconsistentElbow = origin.clone().add(new THREE.Vector3(-1, 0, 0).multiplyScalar(L1));
    expect(origin.distanceTo(wrist)).toBeLessThan(chainLen);
    expect(origin.distanceTo(wrist)).toBeGreaterThan(Math.abs(L1 - L2));
    const solved = solveArmChain({
      chain,
      bind: built.bind.L,
      memory: createArmSolverMemory(),
      elbowTarget: inconsistentElbow,
      wristTarget: wrist,
      upperRatio: 1,
      forearmRatio: 1,
      dtSeconds: 1,
      quaternionTau: null,
      solveUpper: true,
      solveForearm: true,
    });
    expect(solved.reachClass).toBe("reachable");
    expect(solved.sideClass).toBe("reachable");
    expect(solved.upperClampRad).toBe(0);
    expect(solved.forearmClampRad).toBe(0);
    expect(solved.wrist.distanceTo(wrist)).toBeLessThan(POSITION_TOLERANCE * 20);
    expect(solved.wrist.distanceTo(wrist) / chainLen).toBeLessThan(0.05);
    // Elbow may leave the hint; that residual is expected and reported.
    expect(solved.upperEndpoint).toBeGreaterThan(L1 * 0.2);
  });

  it("keeps bend-plane continuity for nearby frames near a straight arm", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const memory = createArmSolverMemory();
    const almost = origin.clone().add(new THREE.Vector3(-1, -0.05, 0.02).normalize().multiplyScalar(
      built.bind.L.upperLength + built.bind.L.forearmLength * 0.98,
    ));
    const elbowA = origin.clone().add(new THREE.Vector3(-1, 0.2, 0.3).normalize().multiplyScalar(built.bind.L.upperLength));
    const first = solveArmChain({
      chain, bind: built.bind.L, memory, elbowTarget: elbowA, wristTarget: almost,
      upperRatio: 1, forearmRatio: 1, dtSeconds: 1 / 30, quaternionTau: null,
      solveUpper: true, solveForearm: true,
    });
    const elbowB = origin.clone().add(new THREE.Vector3(-1, 0.21, 0.29).normalize().multiplyScalar(built.bind.L.upperLength));
    const second = solveArmChain({
      chain, bind: built.bind.L, memory, elbowTarget: elbowB, wristTarget: almost.clone().add(new THREE.Vector3(0, -0.002, 0)),
      upperRatio: 1, forearmRatio: 1, dtSeconds: 1 / 30, quaternionTau: null,
      solveUpper: true, solveForearm: true,
    });
    const bendA = direction(first.upperOrigin, first.elbow).cross(direction(first.elbow, first.wrist));
    const bendB = direction(second.upperOrigin, second.elbow).cross(direction(second.elbow, second.wrist));
    if (bendA.lengthSq() > 1e-8 && bendB.lengthSq() > 1e-8) {
      expect(bendA.normalize().dot(bendB.normalize())).toBeGreaterThan(0.85);
    }
    expect(first.elbow.distanceTo(second.elbow)).toBeLessThan(built.bind.L.upperLength * 0.15);
  });

  it("keeps elbow side under tiny opposite hints on the live skeleton chain", () => {
    const built = rig();
    const chain = chainOf(built, "L");
    const origin = rootPoint(chain.root, chain.upper);
    const L1 = built.bind.L.upperLength;
    const L2 = built.bind.L.forearmLength;
    const wrist = origin.clone().add(new THREE.Vector3(-1, -0.2, 0).normalize().multiplyScalar((L1 + L2) * 0.7));
    const memory = createArmSolverMemory();
    const along = wrist.clone().sub(origin).normalize();
    const perp = new THREE.Vector3(0, 0, 1).sub(along.clone().multiplyScalar(along.z)).normalize();
    const baseElbow = origin.clone().addScaledVector(along, L1 * 0.55).addScaledVector(perp, L1 * 0.4);
    const first = solveArmChain({
      chain, bind: built.bind.L, memory, elbowTarget: baseElbow, wristTarget: wrist,
      upperRatio: 1, forearmRatio: 1, dtSeconds: 1 / 30, quaternionTau: null,
      solveUpper: true, solveForearm: true,
    });
    const flippedHint = origin.clone().addScaledVector(along, L1 * 0.55).addScaledVector(perp, -L1 * 0.001);
    const second = solveArmChain({
      chain, bind: built.bind.L, memory, elbowTarget: flippedHint, wristTarget: wrist,
      upperRatio: 1, forearmRatio: 1, dtSeconds: 1 / 30, quaternionTau: null,
      solveUpper: true, solveForearm: true,
    });
    expect(first.wrist.distanceTo(wrist)).toBeLessThan(0.05);
    expect(second.wrist.distanceTo(wrist)).toBeLessThan(0.05);
    expect(first.elbow.distanceTo(second.elbow)).toBeLessThan(L1 * 0.08);
    expect(second.bendPlaneSource).toBe("memory");
  });
});

describe("filter and model gaps", () => {
  it("measures a synthetic raw-to-filtered shift with the same residual function", () => {
    const shoulderSpanPx = 100;
    const shift = filterLayerResiduals([
      { label: "leftElbow", rawX: 10, rawY: 40, filteredX: 16, filteredY: 40, held: false },
    ], shoulderSpanPx);
    const direct = residualsFromScreenJoints([
      { label: "leftElbow", cameraX: 10, cameraY: 40, modelX: 16, modelY: 40 },
    ], shoulderSpanPx);
    expect(shift[0]?.errorPx).toBe(direct[0]?.errorPx);
    expect(shift[0]?.errorPx).toBe(6);
    expect(shift[0]?.errorPct).toBe(6);
    expect(shift[0]?.held).toBe(false);

    const modelGap = residualsFromScreenJoints([
      { label: "leftElbow", cameraX: 16, cameraY: 40, modelX: 16, modelY: 52 },
    ], shoulderSpanPx);
    expect(modelGap[0]?.errorPx).toBe(12);
    expect(modelGap[0]?.errorPct).toBe(12);
  });

  it("keeps a held joint marked instead of treating it as a fresh raw observation", () => {
    const gap = filterLayerResiduals([
      { label: "leftWrist", rawX: 20, rawY: 80, filteredX: 28, filteredY: 80, held: true },
    ], 80);
    expect(gap[0]?.held).toBe(true);
    expect(gap[0]?.errorPx).toBe(8);
    expect(rawLandmarkIsFresh(true)).toBe(false);
    expect(rawLandmarkIsFresh(false)).toBe(true);
  });
});
