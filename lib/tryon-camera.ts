/**
 * Live try-on camera.
 *
 * Spaces, applied in this order:
 * 1. Source video pixels.
 * 2. Cover crop.
 * 3. One selfie mirror.
 * 4. Stage pixels, y down.
 * 5. MediaPipe world landmarks.
 * 6. Body frame (right, up, forward).
 * 7. Skeleton-local / garment-root space, +Y up, +Z toward the camera when frontal.
 * 8. Renderer world. The camera sits at the origin and looks down −Z.
 * 9. Perspective NDC.
 * 10. Stage pixels again.
 *
 * Vertical FOV is a fixed laptop-webcam assumption, not a measured calibration.
 * The root plane stays at z = −D. The oriented path solves the two shoulder
 * rays against a fixed bind width, compensating foreshortening and perspective.
 * The frontal span-only path is retained for the frozen pre-change comparison.
 * Wrist depth is not an input: a hand moving forward does not refit the shoulders.
 */

import * as THREE from "three";
import type { Vec3 } from "./tryon-coords";
import { HOLD_LIMIT_MS } from "./tryon-track";

export const WEBCAM_VERTICAL_FOV_DEG = 55;
export const TORSO_PLANE_DISTANCE = 1.6;
export const PERSPECTIVE_CAMERA_LABEL = "perspective 55°";

export type PerspectivePlacement = {
  position: Vec3;
  scale: number;
};

export function createTryOnCamera(stageWidth: number, stageHeight: number) {
  const camera = new THREE.PerspectiveCamera(
    WEBCAM_VERTICAL_FOV_DEG,
    Math.max(stageWidth, 1) / Math.max(stageHeight, 1),
    0.01,
    20,
  );
  camera.position.set(0, 0, 0);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0, -1);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

export function resizeTryOnCamera(camera: THREE.PerspectiveCamera, stageWidth: number, stageHeight: number) {
  camera.aspect = Math.max(stageWidth, 1) / Math.max(stageHeight, 1);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

/** Visible world height on the plane z = −D. */
export function torsoPlaneHeight(distance = TORSO_PLANE_DISTANCE) {
  const fovRad = THREE.MathUtils.degToRad(WEBCAM_VERTICAL_FOV_DEG);
  return 2 * distance * Math.tan(fovRad / 2);
}

export function projectWorldToStage(
  camera: THREE.PerspectiveCamera,
  world: Vec3,
  stageWidth: number,
  stageHeight: number,
) {
  camera.updateMatrixWorld(true);
  const projected = new THREE.Vector3(world.x, world.y, world.z).project(camera);
  return {
    x: (projected.x * 0.5 + 0.5) * stageWidth,
    y: (-projected.y * 0.5 + 0.5) * stageHeight,
  };
}

/** Intersect the pixel ray with a constant-z plane. The camera looks down −Z. */
export function stageToWorldOnPlane(
  camera: THREE.PerspectiveCamera,
  screenX: number,
  screenY: number,
  stageWidth: number,
  stageHeight: number,
  planeZ: number,
): Vec3 {
  camera.updateMatrixWorld(true);
  const ndc = new THREE.Vector3(
    (screenX / stageWidth) * 2 - 1,
    1 - (screenY / stageHeight) * 2,
    0.5,
  );
  ndc.unproject(camera);
  const direction = planeZ / ndc.z;
  return { x: ndc.x * direction, y: ndc.y * direction, z: planeZ };
}

type ShoulderPlacementInput = {
  camera: THREE.PerspectiveCamera;
  stageWidth: number;
  stageHeight: number;
  shoulderMidX: number;
  shoulderMidY: number;
  shoulderSpanPx: number;
  modelShoulderWidth: number;
  /** Shoulder midpoint in group space before the group position and scale. */
  shoulderLocal: Vec3;
};
type ShoulderProjection = {
  left: { x: number; y: number };
  right: { x: number; y: number };
  /** Actual right-minus-left bind shoulder sockets, in group-local units. */
  bindShoulderSpan: Vec3;
  /** The SAME group quaternion that will be applied by the renderer. */
  quaternion: THREE.Quaternion;
};

export function perspectiveShoulderPlacement(input: ShoulderPlacementInput & { orientation: ShoulderProjection }): PerspectivePlacement | null;
export function perspectiveShoulderPlacement(input: ShoulderPlacementInput): PerspectivePlacement;
export function perspectiveShoulderPlacement(input: ShoulderPlacementInput & { orientation?: ShoulderProjection }): PerspectivePlacement | null {
  if (input.orientation) {
    const { left, right, quaternion, bindShoulderSpan } = input.orientation;
    if (![left.x, left.y, right.x, right.y, input.modelShoulderWidth,
      input.stageWidth, input.stageHeight, ...quaternion.toArray(),
      bindShoulderSpan.x, bindShoulderSpan.y, bindShoulderSpan.z,
      input.shoulderLocal.x, input.shoulderLocal.y, input.shoulderLocal.z].every(Number.isFinite)
      || input.stageWidth <= 0 || input.stageHeight <= 0 || input.modelShoulderWidth <= 1e-4
      || Math.hypot(right.x - left.x, right.y - left.y) < 1) return null;

    // Rays have z = -1. For shoulder separation s*b and rotated midpoint s*m,
    // endpoint depths are D - s*m.z +/- s*b.z/2. Eliminating the unknown XY
    // midpoint gives D*deltaRay.xy = s*(b.xy + m.z*deltaRay.xy + b.z*meanRay.xy).
    // Least squares in both image axes avoids a horizontal-only division.
    const ray = (point: { x: number; y: number }) => new THREE.Vector3().copy(stageToWorldOnPlane(
      input.camera, point.x, point.y, input.stageWidth, input.stageHeight, -1,
    ));
    const leftRay = ray(left);
    const rightRay = ray(right);
    const delta = rightRay.clone().sub(leftRay);
    const mean = rightRay.clone().add(leftRay).multiplyScalar(0.5);
    const bindSpan = new THREE.Vector3(bindShoulderSpan.x, bindShoulderSpan.y, bindShoulderSpan.z);
    if (bindSpan.lengthSq() < 1e-10) return null;
    bindSpan.normalize().multiplyScalar(input.modelShoulderWidth).applyQuaternion(quaternion);
    const localMid = new THREE.Vector3(input.shoulderLocal.x, input.shoulderLocal.y, input.shoulderLocal.z).applyQuaternion(quaternion);
    const coefficient = new THREE.Vector2(
      bindSpan.x + localMid.z * delta.x + bindSpan.z * mean.x,
      bindSpan.y + localMid.z * delta.y + bindSpan.z * mean.y,
    );
    if (coefficient.lengthSq() < 1e-10) return null;
    const scale = TORSO_PLANE_DISTANCE * (delta.x * coefficient.x + delta.y * coefficient.y) / coefficient.lengthSq();
    const midDepth = TORSO_PLANE_DISTANCE - scale * localMid.z;
    if (!Number.isFinite(scale) || scale <= 0 || midDepth - Math.abs(scale * bindSpan.z / 2) <= input.camera.near) return null;
    const mid = mean.multiplyScalar(midDepth).addScaledVector(delta, -scale * bindSpan.z / 4);
    const position = mid.sub(localMid.multiplyScalar(scale));
    position.z = -TORSO_PLANE_DISTANCE;
    return { position: { x: position.x, y: position.y, z: position.z }, scale };
  }
  const visibleHeight = torsoPlaneHeight();
  const scale = (input.shoulderSpanPx / Math.max(input.stageHeight, 1))
    * visibleHeight
    / Math.max(input.modelShoulderWidth, 1e-4);
  const shoulderZ = -TORSO_PLANE_DISTANCE + input.shoulderLocal.z * scale;
  const worldMid = stageToWorldOnPlane(
    input.camera,
    input.shoulderMidX,
    input.shoulderMidY,
    input.stageWidth,
    input.stageHeight,
    shoulderZ,
  );
  return {
    position: {
      x: worldMid.x - input.shoulderLocal.x * scale,
      y: worldMid.y - input.shoulderLocal.y * scale,
      z: -TORSO_PLANE_DISTANCE,
    },
    scale,
  };
}

export function groupLocalToWorld(placement: PerspectivePlacement, local: Vec3): Vec3 {
  return {
    x: placement.position.x + local.x * placement.scale,
    y: placement.position.y + local.y * placement.scale,
    z: placement.position.z + local.z * placement.scale,
  };
}

/**
 * Camera-world Z for an elbow or wrist.
 * MediaPipe world Z is smaller when the joint is closer to the camera.
 * The torso plane stays put; only this joint's plane moves.
 */
export function armJointPlaneZ(input: {
  torsoPlaneZ: number;
  shoulderWorldZ: number;
  jointWorldZ: number;
  worldShoulderMeters: number;
  modelShoulderWidth: number;
  groupScale: number;
}) {
  const unitsPerMeter = (input.modelShoulderWidth * input.groupScale) / Math.max(input.worldShoulderMeters, 1e-4);
  const closerToCamera = input.shoulderWorldZ - input.jointWorldZ;
  const planeZ = input.torsoPlaneZ + closerToCamera * unitsPerMeter;
  return Math.min(-0.05, Math.max(-8, planeZ));
}

/**
 * Screen pixel at planeZ, expressed in garment-root local space after the group
 * position, rotation, and scale. The group rotation is removed here so the arm
 * solver does not apply it a second time.
 */
export function screenPointToRootLocal(
  camera: THREE.PerspectiveCamera,
  screenX: number,
  screenY: number,
  stageWidth: number,
  stageHeight: number,
  planeZ: number,
  group: { position: Vec3; quaternion: THREE.Quaternion; scale: number },
  rootOffset: Vec3,
): Vec3 {
  const world = stageToWorldOnPlane(camera, screenX, screenY, stageWidth, stageHeight, planeZ);
  const relative = new THREE.Vector3(world.x, world.y, world.z).sub(
    new THREE.Vector3(group.position.x, group.position.y, group.position.z),
  );
  relative.applyQuaternion(group.quaternion.clone().invert());
  relative.divideScalar(group.scale);
  return {
    x: relative.x - rootOffset.x,
    y: relative.y - rootOffset.y,
    z: relative.z - rootOffset.z,
  };
}

/** 0.70 rad is about 40 degrees; side/back are reported, never accepted as a clamped frontal pose. */
export const TRACKED_YAW_LIMIT = 0.7;
export const TRACKED_ROLL_LIMIT = 0.4;

export type TrackedYaw = {
  status: "supported" | "outside_supported_yaw" | "outside_supported_roll" | "invalid_shoulders";
  rawYaw: number | null;
  yaw: number;
  rawRoll: number | null;
  roll: number;
};
export type TorsoProjectionDiagnostic = TrackedYaw & { scale: number | null };

/**
 * Input is the modal's once-mirrored MediaPipe world: +X right, near-negative Z.
 * A right-minus-left vector becomes renderer (dx, -dy, -dz); hence renderer
 * Y rotation is atan2(dz, dx), and roll is atan2(-dy, hypot(dx,dz)). With
 * Euler XYZ (pitch=0), qY*qZ maps the bind shoulder X axis onto that direction.
 * World Y, not screen Y, keeps pure yaw from inventing roll through perspective.
 */
export function trackedGroupYaw(left: Vec3, right: Vec3): TrackedYaw {
  const dx = right.x - left.x;
  const dy = right.y - left.y;
  const dz = right.z - left.z;
  if (![left.x, left.y, left.z, right.x, right.y, right.z].every(Number.isFinite)
    || Math.hypot(dx, dz) < 1e-5) return { status: "invalid_shoulders", rawYaw: null, yaw: 0, rawRoll: null, roll: 0 };
  const rawYaw = Math.atan2(dz, dx);
  const rawRoll = Math.atan2(-dy, Math.hypot(dx, dz));
  return {
    rawYaw,
    yaw: THREE.MathUtils.clamp(rawYaw, -TRACKED_YAW_LIMIT, TRACKED_YAW_LIMIT),
    rawRoll,
    roll: THREE.MathUtils.clamp(rawRoll, -TRACKED_ROLL_LIMIT, TRACKED_ROLL_LIMIT),
    status: Math.abs(rawYaw) > TRACKED_YAW_LIMIT ? "outside_supported_yaw"
      : Math.abs(rawRoll) > TRACKED_ROLL_LIMIT ? "outside_supported_roll" : "supported",
  };
}

export type HeldProjectionJoint = { label: string; x: number; y: number };

/**
 * Last successfully projected joints. Lost tracking, low confidence, and a failed
 * anchor fit read this same pose until HOLD_LIMIT_MS. After that the garment
 * is hidden instead of staying frozen. A new accept replaces it. Clear drops it.
 */
export function createHeldProjection() {
  let saved: { joints: HeldProjectionJoint[]; at: number } | null = null;
  return {
    accept(joints: HeldProjectionJoint[], at: number) {
      saved = { joints: joints.map((joint) => ({ ...joint })), at };
    },
    project(at: number) {
      if (!saved) return null;
      const ageMs = at - saved.at;
      if (ageMs > HOLD_LIMIT_MS) return null;
      return {
        joints: saved.joints.map((joint) => ({ ...joint })),
        reason: "pose_held" as const,
        ageMs,
      };
    },
    clear() {
      saved = null;
    },
  };
}
