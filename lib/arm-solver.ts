/**
 * Parent-then-child arm solve shared by the live renderer and the skeleton tests.
 *
 * Spaces used here:
 * - Targets are garment-root local (+Y up, +Z forward), the same space as root.worldToLocal.
 * - Upper-arm rest is the bind forearm.position (the outgoing upper segment).
 * - Forearm rest is that bind vector in forearm local space: the outgoing wrist offset.
 *   There is no skinned wrist bone; the tip is this offset, not a new skin index.
 * - Length is the root-local distance after ancestor bone transforms. bone.scale stays
 *   (1, 1, 1), so a parent scale cannot multiply the forearm a second time.
 *   The garment group's screen scale is outside this length.
 */

import * as THREE from "three";
import { dtAlpha } from "./tryon-track";

export const ARM_SOLVER_TAU = 0.08;
export const UPPER_ARM_LIMIT = 2.4;
export const FOREARM_LIMIT = 2.2;
/** Relative gap between the screen-ray length and the locked bone length. */
export const ARM_REACH_RATIO = 0.08;

export type TargetClass = "reachable" | "out_of_reach" | "clamped" | "low_confidence";

/**
 * The screen ray supplies direction. Locked length stays put.
 * MediaPipe world Z is smaller when the joint is closer to the camera.
 * That Z only moves the existing depth plane. No extra depth is added to shrink pixels.
 */
export const ARM_TARGET_RULE = "ray direction, locked length, existing depth plane";

export type ArmSideChain = {
  root: THREE.Object3D;
  shoulder: THREE.Bone;
  upper: THREE.Bone;
  forearm: THREE.Bone;
};

export type ArmLengthBind = {
  /** Bind forearm.position. Its direction is the upper-arm rest axis and the forearm's outgoing axis. */
  upperRest: THREE.Vector3;
  forearmRest: THREE.Vector3;
  upperLength: number;
  forearmLength: number;
};

export type ArmSolverMemory = {
  upper: THREE.Quaternion;
  forearm: THREE.Quaternion;
  hasUpper: boolean;
  hasForearm: boolean;
};

export type ArmSolveResult = {
  elbow: THREE.Vector3;
  wrist: THREE.Vector3;
  upperOrigin: THREE.Vector3;
  upperTarget: number;
  forearmTarget: number;
  upperActual: number;
  forearmActual: number;
  upperClass: TargetClass;
  forearmClass: TargetClass;
  sideClass: TargetClass;
  /** Radians removed by the existing rotation limit. Separate from screen residual. */
  upperClampRad: number;
  forearmClampRad: number;
  /** Root-local distance from the actual joint to the ray target. */
  upperEndpoint: number;
  forearmEndpoint: number;
  /** Radians between the solved segment and the ray direction. */
  upperDirection: number;
  forearmDirection: number;
};

export type ScreenJointResidual = {
  label: string;
  cameraX: number;
  cameraY: number;
  modelX: number;
  modelY: number;
  errorPx: number;
  /** errorPx as a percent of the camera shoulder span. */
  errorPct: number;
};

export type FilterLayerResidual = {
  label: string;
  errorPx: number;
  errorPct: number;
  held: boolean;
};

export function createArmSolverMemory(): ArmSolverMemory {
  return {
    upper: new THREE.Quaternion(),
    forearm: new THREE.Quaternion(),
    hasUpper: false,
    hasForearm: false,
  };
}

export function resetArmSolverMemory(memory: ArmSolverMemory) {
  memory.upper.identity();
  memory.forearm.identity();
  memory.hasUpper = false;
  memory.hasForearm = false;
}

/** Read bind lengths before any pose overwrites the bone positions. */
export function captureArmLengthBind(forearm: THREE.Bone): ArmLengthBind {
  const upperRest = forearm.position.clone();
  const upperLength = Math.max(upperRest.length(), 1e-4);
  return {
    upperRest,
    forearmRest: upperRest.clone(),
    upperLength,
    forearmLength: upperLength,
  };
}

/**
 * Set the upper length on the elbow offset and keep the forearm length on the wrist offset.
 * Parent scale is forced back to 1 so it cannot stack onto the child.
 */
export function applyArmLengths(forearm: THREE.Bone, bind: ArmLengthBind, upperRatio: number, forearmRatio: number) {
  forearm.parent?.scale.set(1, 1, 1);
  forearm.scale.set(1, 1, 1);
  const upperLength = bind.upperLength * upperRatio;
  const forearmLength = bind.forearmLength * forearmRatio;
  forearm.position.copy(bind.upperRest).normalize().multiplyScalar(upperLength);
  return { upperLength, forearmLength };
}

function clampTowardBind(bind: THREE.Quaternion, target: THREE.Quaternion, limit: number) {
  const angle = bind.angleTo(target);
  if (angle <= limit) return { quaternion: target, clamped: false, clampRadians: 0 };
  const t = limit / Math.max(angle, 1e-5);
  return { quaternion: bind.clone().slerp(target, t), clamped: true, clampRadians: angle - limit };
}

export function classifyArmTarget(input: { solved: boolean; clamped: boolean; rayLength: number; lockedLength: number }): TargetClass {
  if (!input.solved) return "low_confidence";
  if (input.clamped) return "clamped";
  const gap = Math.abs(input.rayLength - input.lockedLength) / Math.max(input.lockedLength, 1e-4);
  if (gap > ARM_REACH_RATIO) return "out_of_reach";
  return "reachable";
}

export function worseTargetClass(left: TargetClass, right: TargetClass): TargetClass {
  const rank: Record<TargetClass, number> = { clamped: 3, out_of_reach: 2, low_confidence: 1, reachable: 0 };
  return rank[left] >= rank[right] ? left : right;
}

function directionError(from: THREE.Vector3, to: THREE.Vector3, ray: THREE.Vector3) {
  const actual = to.clone().sub(from);
  if (actual.lengthSq() < 1e-8 || ray.lengthSq() < 1e-8) return 0;
  return actual.angleTo(ray);
}

function aimInParent(
  parent: THREE.Object3D,
  root: THREE.Object3D,
  restLocal: THREE.Vector3,
  desiredRoot: THREE.Vector3,
  limit: number,
  bindQuat: THREE.Quaternion,
) {
  if (desiredRoot.lengthSq() < 1e-8 || restLocal.lengthSq() < 1e-8) {
    return { quaternion: bindQuat.clone(), clamped: false, clampRadians: 0 };
  }
  root.updateMatrixWorld(true);
  const parentWorld = parent.getWorldQuaternion(new THREE.Quaternion());
  const rootWorld = root.getWorldQuaternion(new THREE.Quaternion());
  const parentInRoot = rootWorld.invert().multiply(parentWorld);
  const dirInParent = desiredRoot.clone().normalize().applyQuaternion(parentInRoot.clone().invert());
  if (dirInParent.lengthSq() < 1e-8) return { quaternion: bindQuat.clone(), clamped: false, clampRadians: 0 };
  const raw = new THREE.Quaternion().setFromUnitVectors(restLocal.clone().normalize(), dirInParent.normalize());
  return clampTowardBind(bindQuat, raw, limit);
}

function applySmoothed(
  bone: THREE.Bone,
  slot: THREE.Quaternion,
  armed: boolean,
  target: THREE.Quaternion,
  dtSeconds: number,
  tauSeconds: number | null,
) {
  if (!armed) slot.identity();
  const alpha = tauSeconds === null ? 1 : dtAlpha(dtSeconds, tauSeconds);
  bone.quaternion.copy(slot).slerp(target, alpha);
  slot.copy(bone.quaternion);
}

export function solveArmChain(input: {
  chain: ArmSideChain;
  bind: ArmLengthBind;
  memory: ArmSolverMemory;
  elbowTarget: THREE.Vector3;
  wristTarget: THREE.Vector3;
  upperRatio: number;
  forearmRatio: number;
  dtSeconds: number;
  solveUpper: boolean;
  solveForearm: boolean;
  bindUpperQuat?: THREE.Quaternion;
  bindForearmQuat?: THREE.Quaternion;
  /**
   * undefined keeps the stacked baseline tau. null snaps to the solved target.
   * A number is an explicit slerp time constant.
   */
  quaternionTau?: number | null;
  /** When false, this frame does not move the bone quaternions. Lengths still update. */
  applyQuaternion?: boolean;
}): ArmSolveResult {
  const { chain, bind, memory } = input;
  const quaternionTau = input.quaternionTau === undefined ? ARM_SOLVER_TAU : input.quaternionTau;
  const applyQuaternion = input.applyQuaternion !== false;
  const lengths = applyArmLengths(chain.forearm, bind, input.upperRatio, input.forearmRatio);
  chain.root.updateMatrixWorld(true);

  const upperOrigin = chain.root.worldToLocal(chain.upper.getWorldPosition(new THREE.Vector3()));
  const upperRay = input.elbowTarget.clone().sub(upperOrigin);
  let upperClamped = false;
  let upperClampRad = 0;
  if (input.solveUpper) {
    const aim = aimInParent(
      chain.shoulder,
      chain.root,
      bind.upperRest,
      upperRay,
      UPPER_ARM_LIMIT,
      input.bindUpperQuat ?? new THREE.Quaternion(),
    );
    upperClamped = aim.clamped;
    upperClampRad = aim.clampRadians;
    if (applyQuaternion) {
      applySmoothed(chain.upper, memory.upper, memory.hasUpper, aim.quaternion, input.dtSeconds, quaternionTau);
      memory.hasUpper = true;
    }
  }

  chain.root.updateMatrixWorld(true);
  const elbowNow = chain.root.worldToLocal(chain.forearm.getWorldPosition(new THREE.Vector3()));
  const forearmRay = input.wristTarget.clone().sub(elbowNow);
  let forearmClamped = false;
  let forearmClampRad = 0;
  if (input.solveForearm) {
    const aim = aimInParent(
      chain.upper,
      chain.root,
      bind.forearmRest,
      forearmRay,
      FOREARM_LIMIT,
      input.bindForearmQuat ?? new THREE.Quaternion(),
    );
    forearmClamped = aim.clamped;
    forearmClampRad = aim.clampRadians;
    if (applyQuaternion) {
      applySmoothed(chain.forearm, memory.forearm, memory.hasForearm, aim.quaternion, input.dtSeconds, quaternionTau);
      memory.hasForearm = true;
    }
  }

  chain.root.updateMatrixWorld(true);
  const upperAfter = chain.root.worldToLocal(chain.upper.getWorldPosition(new THREE.Vector3()));
  const elbow = chain.root.worldToLocal(chain.forearm.getWorldPosition(new THREE.Vector3()));
  const wristLocal = bind.forearmRest.clone().normalize().multiplyScalar(lengths.forearmLength);
  const wrist = chain.root.worldToLocal(chain.forearm.localToWorld(wristLocal));
  const upperClass = classifyArmTarget({
    solved: input.solveUpper,
    clamped: upperClamped,
    rayLength: upperRay.length(),
    lockedLength: lengths.upperLength,
  });
  const forearmClass = classifyArmTarget({
    solved: input.solveForearm,
    clamped: forearmClamped,
    rayLength: forearmRay.length(),
    lockedLength: lengths.forearmLength,
  });
  return {
    elbow,
    wrist,
    upperOrigin: upperAfter,
    upperTarget: lengths.upperLength,
    forearmTarget: lengths.forearmLength,
    upperActual: upperAfter.distanceTo(elbow),
    forearmActual: elbow.distanceTo(wrist),
    upperClass,
    forearmClass,
    sideClass: worseTargetClass(upperClass, forearmClass),
    upperClampRad,
    forearmClampRad,
    upperEndpoint: elbow.distanceTo(input.elbowTarget),
    forearmEndpoint: wrist.distanceTo(input.wristTarget),
    upperDirection: directionError(upperAfter, elbow, upperRay),
    forearmDirection: directionError(elbow, wrist, forearmRay),
  };
}

/** Pixel error from already-projected camera landmarks and skeleton joints. */
export function residualsFromScreenJoints(
  pairs: { label: string; cameraX: number; cameraY: number; modelX: number; modelY: number }[],
  shoulderSpanPx: number,
): ScreenJointResidual[] {
  const span = Math.max(shoulderSpanPx, 1e-4);
  return pairs.map((pair) => {
    const errorPx = Math.hypot(pair.modelX - pair.cameraX, pair.modelY - pair.cameraY);
    return { ...pair, errorPx, errorPct: (errorPx / span) * 100 };
  });
}

/** Distance from the raw observation to the filtered landmark. Held joints stay marked. */
export function filterLayerResiduals(
  pairs: { label: string; rawX: number; rawY: number; filteredX: number; filteredY: number; held: boolean }[],
  shoulderSpanPx: number,
): FilterLayerResidual[] {
  const measured = residualsFromScreenJoints(
    pairs.map((pair) => ({
      label: pair.label,
      cameraX: pair.rawX,
      cameraY: pair.rawY,
      modelX: pair.filteredX,
      modelY: pair.filteredY,
    })),
    shoulderSpanPx,
  );
  return measured.map((item, index) => ({
    label: item.label,
    errorPx: item.errorPx,
    errorPct: item.errorPct,
    held: pairs[index]?.held ?? false,
  }));
}
