import type { Vector3 } from "three";
import { ARM_TARGET_RULE } from "./arm-solver";
import type { GarmentDebugFrame, GarmentPose } from "./garment-3d";

export type RayChainGap = {
  unit: "garment-root local";
  /** MediaPipe world Z and the camera plane that follows it. */
  zSign: string;
  rule: typeof ARM_TARGET_RULE;
  rayLength: number;
  chainLength: number;
  endpointGap: number;
  lengthGap: number;
  keptLength: number;
};

/** Compare one screen ray with one MediaPipe world-chain point. Length is not retargeted. */
export function rayAgainstWorldChain(input: {
  origin: Vector3;
  rayTarget: Vector3;
  chainPoint: Vector3;
  lockedLength: number;
}): RayChainGap {
  const rayLength = input.origin.distanceTo(input.rayTarget);
  const chainLength = input.origin.distanceTo(input.chainPoint);
  return {
    unit: "garment-root local",
    zSign: "smaller MediaPipe world Z is closer to the camera; the existing plane follows that sign",
    rule: ARM_TARGET_RULE,
    rayLength,
    chainLength,
    endpointGap: input.rayTarget.distanceTo(input.chainPoint),
    lengthGap: rayLength - input.lockedLength,
    keptLength: input.lockedLength,
  };
}

export function formatArmTargetLabel(targets: GarmentDebugFrame["armTargets"]) {
  return `L ${targets.left} · R ${targets.right} · dir ${targets.directionError.toFixed(2)} · end ${targets.endpointError.toFixed(2)} · clamp ${targets.clampRadians.toFixed(2)} · gap ${targets.segmentGap.toFixed(2)}`;
}

function elbowBendDegrees(pose: GarmentPose, side: "left" | "right") {
  const shoulder = pose.world[`${side}Shoulder`];
  const elbow = pose.world[`${side}Elbow`];
  const wrist = pose.world[`${side}Wrist`];
  const upper = { x: shoulder.x - elbow.x, y: shoulder.y - elbow.y, z: shoulder.z - elbow.z };
  const fore = { x: wrist.x - elbow.x, y: wrist.y - elbow.y, z: wrist.z - elbow.z };
  const upperLen = Math.hypot(upper.x, upper.y, upper.z);
  const foreLen = Math.hypot(fore.x, fore.y, fore.z);
  if (upperLen < 1e-4 || foreLen < 1e-4) return 180;
  const dot = (upper.x * fore.x + upper.y * fore.y + upper.z * fore.z) / (upperLen * foreLen);
  return (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;
}

/** Tags a compared pose. A tag is omitted when the pose does not match; absence is unmeasured. */
export function poseScenarioTags(pose: GarmentPose, motion: { speedPxPerSec: number; reversed: boolean }) {
  const tags: string[] = [];
  if (pose.leftWrist.y > pose.leftElbow.y + 12 && pose.rightWrist.y > pose.rightElbow.y + 12) tags.push("arm_down");
  if (elbowBendDegrees(pose, "left") < 140 || elbowBendDegrees(pose, "right") < 140) tags.push("bent_elbow");
  if (
    pose.world.leftWrist.z < pose.world.leftShoulder.z - 0.08
    || pose.world.rightWrist.z < pose.world.rightShoulder.z - 0.08
  ) tags.push("hand_forward");
  const mid = (pose.leftShoulder.x + pose.rightShoulder.x) / 2;
  if (pose.leftWrist.x > mid && pose.rightWrist.x < mid) tags.push("arms_crossed");
  if (pose.leftWrist.y + 15 < pose.leftShoulder.y || pose.rightWrist.y + 15 < pose.rightShoulder.y) tags.push("raised");
  const shoulderDepth = Math.abs(pose.world.leftShoulder.z - pose.world.rightShoulder.z);
  if (shoulderDepth > 0.02 && shoulderDepth < 0.2) tags.push("small_turn");
  if (motion.speedPxPerSec >= 40 && motion.speedPxPerSec < 120) tags.push("normal");
  if (motion.speedPxPerSec >= 120) tags.push("fast");
  if (motion.reversed) tags.push("reverse");
  return tags;
}
