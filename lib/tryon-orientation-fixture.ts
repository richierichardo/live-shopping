/**
 * Phase 2 measurement fixture, not imported by the live renderer.
 * Targets are already selfie-stage pixels: no second crop or mirror.
 * Skeleton/renderer units and synthetic MediaPipe meters are kept separate.
 */
import * as THREE from "three";
import { createSkeleton } from "./garment-mesh";
import { captureArmLengthBind } from "./arm-solver";
import type { GarmentPose } from "./garment-3d";
import {
  createTryOnCamera,
  perspectiveShoulderPlacement,
  projectWorldToStage,
  stageToWorldOnPlane,
  trackedGroupYaw,
} from "./tryon-camera";

// Pinned experiment inputs, deliberately independent of runtime camera constants.
export const ORIENTATION_FIXTURE = {
  stageWidth: 400,
  stageHeight: 360,
  verticalFovDeg: 55,
  shoulderPlaneZ: -1.6,
  frontalMidX: 220,
  frontalMidY: 150,
  frontalSpanPx: 120,
  syntheticShoulderMeters: 0.4,
} as const;
export const TURN_ANGLES_DEG = [0, -15, 15, -30, 30] as const;
export const FOV_SWEEP_DEG = [50, 55, 60] as const;

export type ScreenPoint = { x: number; y: number };
type Pair<T> = { left: T; right: T };

export type TurnMeasurement = {
  yawDeg: number;
  trackedYawRad: number;
  scale: number;
  scaleRatio: number;
  targetSpanPx: number;
  modelSpanPx: number;
  leftErrorPx: number;
  rightErrorPx: number;
  leftErrorPctFrontal: number;
  rightErrorPctFrontal: number;
};
export type FovMeasurement = {
  fovDeg: number;
  leftErrorPx: number;
  rightErrorPx: number;
  maxErrorPx: number;
  leftErrorPctFrontal: number;
  rightErrorPctFrontal: number;
};

function createRig() {
  const group = new THREE.Group();
  const root = new THREE.Group();
  group.add(root);
  const skeleton = createSkeleton(root);
  group.updateMatrixWorld(true);
  const left = group.worldToLocal(skeleton.bones.get("shoulder.L")!.getWorldPosition(new THREE.Vector3()));
  const right = group.worldToLocal(skeleton.bones.get("shoulder.R")!.getWorldPosition(new THREE.Vector3()));
  return {
    group,
    root,
    ...skeleton,
    shoulderLocal: left.clone().add(right).multiplyScalar(0.5),
    bindShoulderSpan: right.clone().sub(left),
    modelShoulderWidth: left.distanceTo(right),
  };
}
type Rig = ReturnType<typeof createRig>;

export function worldShoulders(rig: Rig): Pair<THREE.Vector3> {
  rig.group.updateMatrixWorld(true);
  return {
    left: rig.bones.get("shoulder.L")!.getWorldPosition(new THREE.Vector3()),
    right: rig.bones.get("shoulder.R")!.getWorldPosition(new THREE.Vector3()),
  };
}

export function projectShoulders(rig: Rig, camera: THREE.PerspectiveCamera): Pair<ScreenPoint> {
  const world = worldShoulders(rig);
  const { stageWidth, stageHeight } = ORIENTATION_FIXTURE;
  return {
    left: projectWorldToStage(camera, world.left, stageWidth, stageHeight),
    right: projectWorldToStage(camera, world.right, stageWidth, stageHeight),
  };
}

export function pixelDistance(a: ScreenPoint, b: ScreenPoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function createTurnFixture(yawDeg: number, mode: "before" | "known-yaw" | "tracked" = "before", rollDeg = 0) {
  const config = ORIENTATION_FIXTURE;
  const camera = createTryOnCamera(config.stageWidth, config.stageHeight);
  const reference = createRig();
  // Independent pinhole construction: do not use the placement under test to
  // generate its own target. Reference scale stays fixed at every yaw.
  const focalLengthPx = config.stageHeight / (2 * Math.tan(THREE.MathUtils.degToRad(config.verticalFovDeg) / 2));
  const referenceScale = config.frontalSpanPx * -config.shoulderPlaneZ
    / (focalLengthPx * reference.modelShoulderWidth);
  const pivot = new THREE.Vector3().copy(stageToWorldOnPlane(
    camera, config.frontalMidX, config.frontalMidY,
    config.stageWidth, config.stageHeight, config.shoulderPlaneZ,
  ));
  reference.group.scale.setScalar(referenceScale);
  reference.group.rotation.set(0, THREE.MathUtils.degToRad(yawDeg), THREE.MathUtils.degToRad(rollDeg));
  reference.group.position.copy(pivot).sub(
    reference.shoulderLocal.clone().multiplyScalar(referenceScale).applyQuaternion(reference.group.quaternion),
  );
  const target = projectShoulders(reference, camera);
  const shoulders = worldShoulders(reference);
  const worldDirection = shoulders.right.clone().sub(shoulders.left).normalize();
  // X is already mirrored. Renderer up-positive Y and near-positive Z become
  // MediaPipe down-positive Y and near-negative Z, respectively.
  const mediaDirection = new THREE.Vector3(worldDirection.x, -worldDirection.y, -worldDirection.z);
  const mediaWorld = {
    left: mediaDirection.clone().multiplyScalar(-config.syntheticShoulderMeters / 2),
    right: mediaDirection.clone().multiplyScalar(config.syntheticShoulderMeters / 2),
  };
  const heading = trackedGroupYaw(mediaWorld.left, mediaWorld.right);
  const appliedYaw = mode === "tracked" ? heading.yaw : THREE.MathUtils.degToRad(yawDeg);
  const appliedRoll = mode === "tracked" ? heading.roll : THREE.MathUtils.degToRad(rollDeg);
  const rig = createRig();
  const placementInput = {
    camera,
    stageWidth: config.stageWidth,
    stageHeight: config.stageHeight,
    shoulderMidX: (target.left.x + target.right.x) / 2,
    shoulderMidY: (target.left.y + target.right.y) / 2,
    shoulderSpanPx: pixelDistance(target.left, target.right),
    modelShoulderWidth: rig.modelShoulderWidth,
    shoulderLocal: rig.shoulderLocal,
  };
  const placement = mode === "before" ? perspectiveShoulderPlacement(placementInput) : perspectiveShoulderPlacement({
    ...placementInput,
    orientation: {
      left: target.left, right: target.right,
      quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, appliedYaw, appliedRoll)),
      bindShoulderSpan: rig.bindShoulderSpan,
    },
  });
  if (!placement) throw new Error("synthetic shoulder projection is not representable");
  rig.group.position.copy(placement.position);
  rig.group.scale.setScalar(placement.scale);
  // Known yaw isolates placement. This does not claim to reproduce updatePose's roll/lean.
  rig.group.rotation.set(0, appliedYaw, appliedRoll);
  rig.group.updateMatrixWorld(true);

  return { yawDeg, mode, camera, reference, referenceScale, pivot, target, rig, placement, mediaWorld, heading };
}
export type TurnFixture = ReturnType<typeof createTurnFixture>;

export const ARM_SCENARIOS = ["rest", "extended", "bent", "raised", "hand-to-chest"] as const;
export type ArmScenario = (typeof ARM_SCENARIOS)[number];

/** Independent ground truth: pose the real reference bones directly, then
 * project their updated world positions. No call to solveArmChain generates
 * these targets. MediaPipe meters are estimated and centered on the shoulders.
 */
export function skeletonPoseFixture(fixture: TurnFixture, scenario: ArmScenario, upperRatio = 1.15, forearmRatio = 0.8) {
  const { reference, camera } = fixture;
  const wrists: Record<string, THREE.Vector3> = {};
  for (const side of ["L", "R"] as const) {
    const sign = side === "L" ? -1 : 1;
    const upper = reference.bones.get(`upper_arm.${side}`)!;
    const forearm = reference.bones.get(`forearm.${side}`)!;
    const bind = captureArmLengthBind(forearm);
    forearm.position.copy(bind.upperRest).multiplyScalar(upperRatio);
    let desired = bind.upperRest.clone();
    if (scenario === "extended") desired.set(sign, 0, 0);
    if (scenario === "raised") desired.set(sign * 0.3, 0.9, 0.15);
    if (scenario === "hand-to-chest") desired.set(sign * 0.5, -0.6, 0.3);
    upper.quaternion.setFromUnitVectors(bind.upperRest.clone().normalize(), desired.normalize());
    forearm.quaternion.identity();
    if (scenario === "bent") forearm.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), sign * 0.9);
    if (scenario === "hand-to-chest") {
      const forearmDirection = new THREE.Vector3(-sign * 0.5, 0.15, 0.8).normalize()
        .applyQuaternion(upper.quaternion.clone().invert());
      forearm.quaternion.setFromUnitVectors(bind.forearmRest.clone().normalize(), forearmDirection);
    }
    reference.group.updateMatrixWorld(true);
    wrists[side] = forearm.localToWorld(bind.forearmRest.clone().multiplyScalar(forearmRatio));
  }
  const shoulders = worldShoulders(reference);
  const center = shoulders.left.clone().add(shoulders.right).multiplyScalar(0.5);
  const unitsPerMeter = shoulders.left.distanceTo(shoulders.right) / ORIENTATION_FIXTURE.syntheticShoulderMeters;
  const points = {
    leftShoulder: shoulders.left, rightShoulder: shoulders.right,
    leftElbow: reference.bones.get("forearm.L")!.getWorldPosition(new THREE.Vector3()),
    rightElbow: reference.bones.get("forearm.R")!.getWorldPosition(new THREE.Vector3()),
    leftWrist: wrists.L, rightWrist: wrists.R,
    leftHip: reference.root.localToWorld(new THREE.Vector3(-0.2, -0.44, 0)),
    rightHip: reference.root.localToWorld(new THREE.Vector3(0.2, -0.44, 0)),
  };
  const world: GarmentPose["world"] = {} as GarmentPose["world"];
  const screen = {} as Omit<GarmentPose, "world">;
  for (const key of Object.keys(points) as (keyof typeof points)[]) {
    const relative = points[key].clone().sub(center).divideScalar(unitsPerMeter);
    world[key] = { x: relative.x, y: -relative.y, z: -relative.z, visibility: 1 };
    screen[key] = { ...projectWorldToStage(camera, points[key], 400, 360), visibility: 1 };
  }
  return { pose: { ...screen, world } satisfies GarmentPose,
    segmentScales: { upperL: upperRatio, upperR: upperRatio, forearmL: forearmRatio, forearmR: forearmRatio } };
}

function errors(actual: Pair<ScreenPoint>, target: Pair<ScreenPoint>) {
  const leftErrorPx = pixelDistance(actual.left, target.left);
  const rightErrorPx = pixelDistance(actual.right, target.right);
  return {
    leftErrorPx,
    rightErrorPx,
    leftErrorPctFrontal: 100 * leftErrorPx / ORIENTATION_FIXTURE.frontalSpanPx,
    rightErrorPctFrontal: 100 * rightErrorPx / ORIENTATION_FIXTURE.frontalSpanPx,
  };
}

export function measureTurn(fixture: TurnFixture): TurnMeasurement {
  const actual = projectShoulders(fixture.rig, fixture.camera);
  return {
    yawDeg: fixture.yawDeg,
    // Frozen pre-change formula exists only in this historical experiment.
    // Keeping it here preserves Plan 01 evidence without a legacy live solver.
    trackedYawRad: fixture.mode === "before"
      ? THREE.MathUtils.clamp((fixture.mediaWorld.left.z - fixture.mediaWorld.right.z) * 1.2, -0.7, 0.7)
      : fixture.heading.yaw,
    scale: fixture.rig.group.scale.x,
    // On the frontal reference, independent pinhole scale equals runtime scale.
    scaleRatio: fixture.rig.group.scale.x / fixture.referenceScale,
    targetSpanPx: pixelDistance(fixture.target.left, fixture.target.right),
    modelSpanPx: pixelDistance(actual.left, actual.right),
    ...errors(actual, fixture.target),
  };
}

/** Projects only: no placement/refit, root transform, target, or scale mutation. */
export function measureLockedFov(fixture: TurnFixture, camera: THREE.PerspectiveCamera): FovMeasurement {
  const residuals = errors(projectShoulders(fixture.rig, camera), fixture.target);
  return {
    fovDeg: camera.fov,
    ...residuals,
    maxErrorPx: Math.max(residuals.leftErrorPx, residuals.rightErrorPx),
  };
}

export function measureFovSweep(fixture: TurnFixture): FovMeasurement[] {
  return FOV_SWEEP_DEG.map((fov) => {
    const camera = fixture.camera.clone();
    camera.fov = fov;
    camera.updateProjectionMatrix();
    return measureLockedFov(fixture, camera);
  });
}

/** A synthetic consistency decision, never a device-FOV estimate. */
export function decideFov(rows: readonly FovMeasurement[]): "keep-55" | "investigate" {
  if (rows.length !== FOV_SWEEP_DEG.length || !FOV_SWEEP_DEG.every((fov) =>
    rows.filter((row) => row.fovDeg === fov).length === 1,
  ) || rows.some((row) =>
    !Number.isFinite(row.leftErrorPx) || !Number.isFinite(row.rightErrorPx)
    || row.leftErrorPx < 0 || row.rightErrorPx < 0,
  )) return "investigate";
  const frontal = rows.find((row) => row.fovDeg === 55);
  return frontal && frontal.leftErrorPx < 1 && frontal.rightErrorPx < 1
    ? "keep-55" : "investigate";
}
