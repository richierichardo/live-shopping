/**
 * Parent-then-child arm solve shared by the live renderer and the skeleton tests.
 *
 * Spaces used here:
 * - Targets are garment-root local (+Y up, +Z forward), the same space as root.worldToLocal.
 * - Upper-arm rest is the bind forearm.position (the outgoing upper segment).
 * - Forearm rest is the wrist bone local offset (or the legacy virtual tip equal to upperRest).
 *   When wrist.L/R exist, applyArmLengths writes forearm length onto that bone.
 * - Length is the root-local distance after ancestor bone transforms. bone.scale stays
 *   (1, 1, 1), so a parent scale cannot multiply the forearm a second time.
 *   The garment group's screen scale is outside this length.
 *
 * Reachability is the wrist distance from the upper-arm origin against L1+L2 and |L1-L2|.
 * A per-segment ray-vs-locked length gap is a quality metric, not the reach label.
 */

import * as THREE from "three";
import { dtAlpha } from "./tryon-track";

export const ARM_SOLVER_TAU = 0.08;
export const UPPER_ARM_LIMIT = 2.4;
export const FOREARM_LIMIT = 2.2;
/** Quality flag only: relative gap between a segment ray and its locked length. */
export const ARM_SEGMENT_GAP_RATIO = 0.08;
/** @deprecated Use ARM_SEGMENT_GAP_RATIO. Kept so older imports keep compiling during the rename. */
export const ARM_REACH_RATIO = ARM_SEGMENT_GAP_RATIO;
/**
 * Hint component perpendicular to shoulder→wrist below this fraction of L1 is
 * treated as ambiguous (use continuity / fallback instead of the raw sign).
 */
export const BEND_HINT_AMBIGUOUS_RATIO = 1e-4;
/**
 * To flip bend side relative to the previous plane, the perpendicular hint
 * must reach at least this fraction of L1. Blocks noise flips (~0.001 L1)
 * while still allowing a clear intentional side change (~0.05+ L1).
 */
export const BEND_FLIP_STRENGTH_RATIO = 0.05;

export type BendPlaneSource = "hint" | "memory" | "fallback";

export type TargetClass = "reachable" | "too_far" | "too_close" | "clamped" | "low_confidence";
export type ChainReachClass = "reachable" | "too_far" | "too_close";

/**
 * The screen ray supplies direction. Locked length stays put.
 * MediaPipe world Z is smaller when the joint is closer to the camera.
 * That Z only moves the existing depth plane. No extra depth is added to shrink pixels.
 * Wrist targets outside L1+L2 or inside |L1-L2| are projected onto the valid sphere first.
 */
export const ARM_TARGET_RULE = "ray direction, locked length, chain reach clamp, existing depth plane";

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
  /** Unit bend-plane direction in root space (perp to origin→wrist). Continuity across frames. */
  bendPlane: THREE.Vector3;
  hasBendPlane: boolean;
};

export type ArmSolveResult = {
  elbow: THREE.Vector3;
  wrist: THREE.Vector3;
  upperOrigin: THREE.Vector3;
  upperTarget: number;
  forearmTarget: number;
  upperActual: number;
  forearmActual: number;
  /** Aim status for the upper segment (confidence / rotation clamp). */
  upperClass: TargetClass;
  /** Aim status for the forearm segment (confidence / rotation clamp). */
  forearmClass: TargetClass;
  /** Chain reach for the wrist, with rotation clamp taking priority when present. */
  sideClass: TargetClass;
  reachClass: ChainReachClass;
  /** Radians removed by the existing rotation limit. Separate from screen residual. */
  upperClampRad: number;
  forearmClampRad: number;
  /** Root-local distance from the actual joint to the (possibly projected) aim target. */
  upperEndpoint: number;
  forearmEndpoint: number;
  /** Radians between the solved segment and the ray direction. */
  upperDirection: number;
  forearmDirection: number;
  /** |ray - locked| / locked for each segment. Quality only. */
  upperSegmentGap: number;
  forearmSegmentGap: number;
  /**
   * True when the wrist aim point differs from the caller's wrist target
   * (chain-reach projection or degenerate zero-direction replacement).
   * Separate from reachClass: reachable + aimReplaced means geometry allows
   * a fold but the original target direction was undefined.
   */
  wristAimReplaced: boolean;
  /** How the bend plane was chosen for this frame. */
  bendPlaneSource: BendPlaneSource;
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
    bendPlane: new THREE.Vector3(0, 0, 1),
    hasBendPlane: false,
  };
}

export function resetArmSolverMemory(memory: ArmSolverMemory) {
  memory.upper.identity();
  memory.forearm.identity();
  memory.hasUpper = false;
  memory.hasForearm = false;
  memory.bendPlane.set(0, 0, 1);
  memory.hasBendPlane = false;
}

/** Wrist bone child of a forearm, if the rig includes one. */
export function findWristBone(forearm: THREE.Bone): THREE.Bone | null {
  for (const child of forearm.children) {
    if (child instanceof THREE.Bone && /^wrist\.[LR]$/.test(child.name)) return child;
  }
  return null;
}

/** Read bind lengths before any pose overwrites the bone positions. */
export function captureArmLengthBind(forearm: THREE.Bone): ArmLengthBind {
  const upperRest = forearm.position.clone();
  const upperLength = Math.max(upperRest.length(), 1e-4);
  const wrist = findWristBone(forearm);
  if (wrist) {
    const forearmRest = wrist.position.clone();
    return {
      upperRest,
      forearmRest,
      upperLength,
      forearmLength: Math.max(forearmRest.length(), 1e-4),
    };
  }
  // Legacy: no wrist bone — tip was the forearm outgoing offset equal to the upper rest.
  return {
    upperRest,
    forearmRest: upperRest.clone(),
    upperLength,
    forearmLength: upperLength,
  };
}

/**
 * Set the upper length on the elbow offset and the forearm length on the wrist bone (or virtual tip).
 * Parent scale is forced back to 1 so it cannot stack onto the child.
 */
export function applyArmLengths(forearm: THREE.Bone, bind: ArmLengthBind, upperRatio: number, forearmRatio: number) {
  forearm.parent?.scale.set(1, 1, 1);
  forearm.scale.set(1, 1, 1);
  const upperLength = bind.upperLength * upperRatio;
  const forearmLength = bind.forearmLength * forearmRatio;
  forearm.position.copy(bind.upperRest).normalize().multiplyScalar(upperLength);
  const wrist = findWristBone(forearm);
  if (wrist) {
    wrist.scale.set(1, 1, 1);
    wrist.position.copy(bind.forearmRest).normalize().multiplyScalar(forearmLength);
  }
  return { upperLength, forearmLength };
}

function clampTowardBind(bind: THREE.Quaternion, target: THREE.Quaternion, limit: number) {
  const angle = bind.angleTo(target);
  if (angle <= limit) return { quaternion: target, clamped: false, clampRadians: 0 };
  const t = limit / Math.max(angle, 1e-5);
  return { quaternion: bind.clone().slerp(target, t), clamped: true, clampRadians: angle - limit };
}

export function segmentLengthGap(rayLength: number, lockedLength: number) {
  return Math.abs(rayLength - lockedLength) / Math.max(lockedLength, 1e-4);
}

export function classifyChainReach(distance: number, upperLength: number, forearmLength: number): ChainReachClass {
  const maxR = upperLength + forearmLength;
  const minR = Math.abs(upperLength - forearmLength);
  const eps = 1e-4 * Math.max(maxR, 1e-4);
  if (distance > maxR + eps) return "too_far";
  if (distance < minR - eps) return "too_close";
  return "reachable";
}

/** Project the wrist onto the valid two-bone sphere. Lengths stay locked. */
export function projectWristToChainReach(
  origin: THREE.Vector3,
  wristTarget: THREE.Vector3,
  upperLength: number,
  forearmLength: number,
) {
  const maxR = upperLength + forearmLength;
  const minR = Math.abs(upperLength - forearmLength);
  const delta = wristTarget.clone().sub(origin);
  const distance = delta.length();
  const reachClass = classifyChainReach(distance, upperLength, forearmLength);
  if (distance < 1e-8) {
    // Zero direction is ambiguous, but equal L1/L2 at the origin is still
    // geometrically reachable (|L1-L2|=0). Keep that class; only force a
    // fallback aim point so the solver stays finite. Callers must treat
    // aimReplaced separately from "original target reached".
    const fallbackLen = Math.max(minR, maxR * 0.5, 1e-4);
    const fallback = new THREE.Vector3(0, -1, 0).multiplyScalar(fallbackLen);
    return {
      point: origin.clone().add(fallback),
      reachClass,
      distance: 0,
      aimReplaced: true,
    };
  }
  const dir = delta.multiplyScalar(1 / distance);
  if (reachClass === "too_far") {
    return {
      point: origin.clone().add(dir.clone().multiplyScalar(maxR)),
      reachClass,
      distance,
      aimReplaced: true,
    };
  }
  if (reachClass === "too_close") {
    return {
      point: origin.clone().add(dir.clone().multiplyScalar(Math.max(minR, 1e-4))),
      reachClass,
      distance,
      aimReplaced: true,
    };
  }
  return { point: wristTarget.clone(), reachClass, distance, aimReplaced: false };
}

/** Component of `vector` orthogonal to a unit `axis`. */
export function projectOrthogonalToAxis(vector: THREE.Vector3, axis: THREE.Vector3) {
  return vector.clone().sub(axis.clone().multiplyScalar(vector.dot(axis)));
}

/** Deterministic unit vector perpendicular to a unit axis. */
export function fallbackBendAxis(axis: THREE.Vector3) {
  const helper = Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const plane = projectOrthogonalToAxis(helper, axis);
  if (plane.lengthSq() < 1e-8) plane.set(0, 0, 1);
  return plane.normalize();
}

/**
 * Resolve the bend-plane direction for two-bone IK.
 * - Strong same-side hint → follow the hint.
 * - Opposite-side hint below flip strength → keep continuity (blocks noise flips).
 * - Opposite-side hint at/above flip strength → allow intentional side change.
 * - Memory is always re-projected onto the *current* shoulder→wrist axis.
 */
export function resolveBendPlane(
  axis: THREE.Vector3,
  elbowHintFromOrigin: THREE.Vector3,
  upperLength: number,
  memory?: Pick<ArmSolverMemory, "bendPlane" | "hasBendPlane">,
): { plane: THREE.Vector3; source: BendPlaneSource; hintStrength: number } {
  const scale = Math.max(upperLength, 1e-4);
  const ambiguous = BEND_HINT_AMBIGUOUS_RATIO * scale;
  const flipMin = BEND_FLIP_STRENGTH_RATIO * scale;

  const hintPlane = projectOrthogonalToAxis(elbowHintFromOrigin, axis);
  const hintStrength = hintPlane.length();

  let memPlane: THREE.Vector3 | null = null;
  if (memory?.hasBendPlane) {
    memPlane = projectOrthogonalToAxis(memory.bendPlane, axis);
    if (memPlane.lengthSq() < 1e-8) memPlane = null;
    else memPlane.normalize();
  }

  if (hintStrength >= ambiguous) {
    const hintDir = hintPlane.normalize();
    if (!memPlane) {
      return { plane: hintDir, source: "hint", hintStrength };
    }
    if (hintDir.dot(memPlane) >= 0) {
      return { plane: hintDir, source: "hint", hintStrength };
    }
    if (hintStrength >= flipMin) {
      return { plane: hintDir, source: "hint", hintStrength };
    }
    return { plane: memPlane, source: "memory", hintStrength };
  }

  if (memPlane) {
    return { plane: memPlane, source: "memory", hintStrength };
  }
  return { plane: fallbackBendAxis(axis), source: "fallback", hintStrength };
}

/**
 * Analytical two-bone elbow in root space.
 * Wrist aim is already on the reachable sphere. Elbow hint is a pole only —
 * when it disagrees with locked lengths, the elbow moves onto the valid circle
 * so the forearm can still reach the wrist.
 *
 * Bend continuity: memory.bendPlane is re-projected onto the current axis
 * before use. Tiny opposite-side hints are rejected until BEND_FLIP_STRENGTH_RATIO.
 */
export function solveTwoBoneElbow(
  origin: THREE.Vector3,
  wristAim: THREE.Vector3,
  elbowHint: THREE.Vector3,
  upperLength: number,
  forearmLength: number,
  memory?: Pick<ArmSolverMemory, "bendPlane" | "hasBendPlane">,
) {
  const axisVec = wristAim.clone().sub(origin);
  const d = Math.max(axisVec.length(), 1e-6);
  const axis = axisVec.multiplyScalar(1 / d);
  const along = THREE.MathUtils.clamp(
    (upperLength * upperLength - forearmLength * forearmLength + d * d) / (2 * d),
    -upperLength,
    upperLength,
  );
  const height = Math.sqrt(Math.max(upperLength * upperLength - along * along, 0));

  const hint = elbowHint.clone().sub(origin);
  const resolved = resolveBendPlane(axis, hint, upperLength, memory);
  const plane = resolved.plane;
  if (memory) {
    memory.bendPlane.copy(plane);
    memory.hasBendPlane = true;
  }

  const elbow = origin.clone().addScaledVector(axis, along).addScaledVector(plane, height);
  return {
    elbow,
    plane,
    along,
    height,
    axis,
    bendPlaneSource: resolved.source,
    hintStrength: resolved.hintStrength,
  };
}

/** Segment aim label: confidence and rotation clamp only. Not chain reach. */
export function classifySegmentAim(input: { solved: boolean; clamped: boolean }): TargetClass {
  if (!input.solved) return "low_confidence";
  if (input.clamped) return "clamped";
  return "reachable";
}

/**
 * @deprecated Prefer classifyChainReach / classifySegmentAim.
 * Kept as a thin wrapper so older call sites compile until updated.
 */
export function classifyArmTarget(input: { solved: boolean; clamped: boolean; rayLength: number; lockedLength: number }): TargetClass {
  return classifySegmentAim({ solved: input.solved, clamped: input.clamped });
}

export function worseTargetClass(left: TargetClass, right: TargetClass): TargetClass {
  const rank: Record<TargetClass, number> = {
    clamped: 4,
    too_far: 3,
    too_close: 3,
    low_confidence: 1,
    reachable: 0,
  };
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
  const projected = projectWristToChainReach(
    upperOrigin,
    input.wristTarget,
    lengths.upperLength,
    lengths.forearmLength,
  );
  const wristAim = projected.point;
  const reachClass = projected.reachClass;
  const wristAimReplaced = projected.aimReplaced;
  // Elbow hint is a pole. Analytical two-bone place puts the elbow on the
  // valid circle so a reachable wrist is not abandoned for an inconsistent hint.
  const twoBone = solveTwoBoneElbow(
    upperOrigin,
    wristAim,
    input.elbowTarget,
    lengths.upperLength,
    lengths.forearmLength,
    memory,
  );
  const elbowSolve = twoBone.elbow;
  const upperRay = elbowSolve.clone().sub(upperOrigin);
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
  const forearmRay = wristAim.clone().sub(elbowNow);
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
  const wristBone = findWristBone(chain.forearm);
  const wrist = wristBone
    ? chain.root.worldToLocal(wristBone.getWorldPosition(new THREE.Vector3()))
    : chain.root.worldToLocal(
      chain.forearm.localToWorld(bind.forearmRest.clone().normalize().multiplyScalar(lengths.forearmLength)),
    );
  const upperClass = classifySegmentAim({ solved: input.solveUpper, clamped: upperClamped });
  const forearmClass = classifySegmentAim({ solved: input.solveForearm, clamped: forearmClamped });
  const sideClass = !input.solveUpper && !input.solveForearm
    ? "low_confidence"
    : worseTargetClass(reachClass, worseTargetClass(upperClass, forearmClass));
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
    sideClass,
    reachClass,
    upperClampRad,
    forearmClampRad,
    // Residuals against the caller's targets (elbow hint may disagree with the solved elbow).
    upperEndpoint: elbow.distanceTo(input.elbowTarget),
    forearmEndpoint: wrist.distanceTo(input.wristTarget),
    upperDirection: directionError(upperAfter, elbow, upperRay),
    forearmDirection: directionError(elbow, wrist, forearmRay),
    upperSegmentGap: segmentLengthGap(upperRay.length(), lengths.upperLength),
    forearmSegmentGap: segmentLengthGap(forearmRay.length(), lengths.forearmLength),
    wristAimReplaced,
    bendPlaneSource: twoBone.bendPlaneSource,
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
