/** Relative body proportions for preview alignment. Not a centimeter measurement. */

import { ARM_VIS_MIN, HIP_VIS_MIN } from "./tryon-track";

export const RATIO_MIN = 0.75;
export const RATIO_MAX = 1.35;
export const CALIBRATION_WINDOW_MS = 800;
export const CALIBRATION_MIN_SAMPLES = 8;
export const CALIBRATION_SHOULDER_VIS = 0.55;

/**
 * World arm length runs from the MediaPipe shoulder landmark to the elbow or wrist.
 * The bind length that this ratio scales starts at the upper-arm origin, not that landmark.
 * The socket offset stays on the bone: upper_arm.L is (-0.05, -0.035, 0) from shoulder.L,
 * and upper_arm.R is the mirrored (0.05, -0.035, 0).
 */
export const ARM_LENGTH_REFERENCE_NOTE = "mediapipe-shoulder-landmark to elbow or wrist; bind length starts at upper-arm origin";

export type ArmLengthReference = "torso" | "shoulder";

export type ProportionSample = {
  at: number;
  shoulderPx: number;
  torsoPx: number;
  torsoWorld: number;
  upperWorldL: number;
  upperWorldR: number;
  forearmWorldL: number;
  forearmWorldR: number;
  /** MediaPipe world distance between the shoulder landmarks. */
  shoulderWorld: number;
  /** Segment reasons for lengths left at 0. Median skips those lengths. */
  rejects: string[];
  hipWidthPx: number;
};

export type ModelProportionRef = {
  shoulderWidth: number;
  torsoHeight: number;
  upperArmLengthL: number;
  upperArmLengthR: number;
  forearmLengthL: number;
  forearmLengthR: number;
};

export type ProportionRatios = {
  shoulder: number;
  torso: number;
  upperL: number;
  upperR: number;
  forearmL: number;
  forearmR: number;
  ready: boolean;
  hipWidthPx: number;
};

export const IDENTITY_RATIOS: ProportionRatios = {
  shoulder: 1,
  torso: 1,
  upperL: 1,
  upperR: 1,
  forearmL: 1,
  forearmR: 1,
  ready: false,
  hipWidthPx: 0,
};

export function clampRatio(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.min(RATIO_MAX, Math.max(RATIO_MIN, value));
}

export function median(values: number[]) {
  const sorted = values.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) * 0.5;
}

function column(samples: ProportionSample[], pick: (sample: ProportionSample) => number) {
  return samples.map(pick);
}

export function ratioTouchesClamp(value: number) {
  return value === RATIO_MIN || value === RATIO_MAX;
}

/** Bind length times one ratio times one group scale. No second scale from an anchor. */
export function effectiveArmLength(bindLength: number, ratio: number, groupScale: number) {
  return bindLength * ratio * groupScale;
}

function armRatio(observed: number, observedReference: number, modelLength: number, modelReference: number) {
  const obsRatio = observed / Math.max(observedReference, 1e-4);
  const modelRatio = modelLength / Math.max(modelReference, 1e-4);
  return clampRatio(obsRatio / Math.max(modelRatio, 1e-4));
}

/**
 * Upper and forearm ratios use the shoulder width by default, the same reference as placement.
 * Pass "torso" to keep the 2A-01 baseline formula.
 */
export function ratiosFromSamples(
  samples: ProportionSample[],
  model: ModelProportionRef,
  now: number,
  reference: ArmLengthReference = "shoulder",
): ProportionRatios {
  if (samples.length === 0) return { ...IDENTITY_RATIOS };
  const span = samples[samples.length - 1]!.at - samples[0]!.at;
  const ready = samples.length >= CALIBRATION_MIN_SAMPLES && span >= CALIBRATION_WINDOW_MS && now >= samples[0]!.at + CALIBRATION_WINDOW_MS;
  const shoulderPx = median(column(samples, (sample) => sample.shoulderPx));
  const torsoPx = median(column(samples, (sample) => sample.torsoPx));
  const torsoWorld = median(column(samples, (sample) => sample.torsoWorld));
  const shoulderWorld = median(column(samples, (sample) => sample.shoulderWorld));
  const modelShoulderToTorso = model.shoulderWidth / Math.max(model.torsoHeight, 1e-4);
  const obsShoulderToTorso = shoulderPx / Math.max(torsoPx, 1e-4);
  const shoulder = clampRatio(obsShoulderToTorso / Math.max(modelShoulderToTorso, 1e-4));
  const torso = clampRatio((torsoPx / Math.max(shoulderPx, 1e-4)) / Math.max(model.torsoHeight / Math.max(model.shoulderWidth, 1e-4), 1e-4));
  const observedReference = reference === "shoulder" ? shoulderWorld : torsoWorld;
  const modelReference = reference === "shoulder" ? model.shoulderWidth : model.torsoHeight;
  const arm = (observed: number, modelLength: number) => armRatio(observed, observedReference, modelLength, modelReference);

  return {
    shoulder,
    torso,
    upperL: arm(median(column(samples, (sample) => sample.upperWorldL)), model.upperArmLengthL),
    upperR: arm(median(column(samples, (sample) => sample.upperWorldR)), model.upperArmLengthR),
    forearmL: arm(median(column(samples, (sample) => sample.forearmWorldL)), model.forearmLengthL),
    forearmR: arm(median(column(samples, (sample) => sample.forearmWorldR)), model.forearmLengthR),
    ready,
    hipWidthPx: median(column(samples, (sample) => sample.hipWidthPx)),
  };
}

export type CalibrationPhase = "reset" | "collecting" | "rejected" | "locked";

export type CalibrationStatus = {
  phase: CalibrationPhase;
  rejects: string[];
  clamped: boolean;
  ratios: ProportionRatios;
};

export type ProportionCalibrator = {
  push: (sample: ProportionSample) => void;
  noteReject: (reasons: string[]) => void;
  current: (model: ModelProportionRef, now: number) => ProportionRatios;
  status: (model: ModelProportionRef, now: number) => CalibrationStatus;
  reset: () => void;
};

export function formatCalibrationStatus(status: CalibrationStatus) {
  const reasons = status.phase === "locked" ? "" : status.rejects.join(" ");
  const clamp = status.clamped ? "clamp" : "";
  return [status.phase, reasons, clamp].filter(Boolean).join(" ");
}

export function createProportionCalibrator(reference: ArmLengthReference = "shoulder"): ProportionCalibrator {
  let samples: ProportionSample[] = [];
  let locked: ProportionRatios | null = null;
  let phase: CalibrationPhase = "reset";
  let rejects: string[] = [];

  const ratiosNow = (model: ModelProportionRef, now: number) => {
    if (locked) return locked;
    const ratios = ratiosFromSamples(samples, model, now, reference);
    if (!ratios.ready) return { ...IDENTITY_RATIOS, hipWidthPx: ratios.hipWidthPx };
    locked = ratios;
    phase = "locked";
    return locked;
  };

  return {
    push(sample) {
      if (locked) return;
      if (sample.shoulderPx < 12 || sample.torsoPx < 14 || sample.torsoWorld < 1e-4 || sample.shoulderWorld < 1e-4) {
        phase = "rejected";
        rejects = [
          sample.shoulderPx < 12 ? "shoulder_span" : "",
          sample.torsoPx < 14 ? "torso_span" : "",
          sample.torsoWorld < 1e-4 ? "torso_world" : "",
          sample.shoulderWorld < 1e-4 ? "shoulder_world" : "",
        ].filter(Boolean);
        return;
      }
      samples.push(sample);
      rejects = sample.rejects.slice();
      phase = "collecting";
      const newest = sample.at;
      samples = samples.filter((item) => newest - item.at <= CALIBRATION_WINDOW_MS + 200);
    },
    noteReject(reasons) {
      if (locked) return;
      phase = "rejected";
      rejects = reasons.slice();
    },
    current: ratiosNow,
    status(model, now) {
      const ratios = ratiosNow(model, now);
      const clamped = [ratios.upperL, ratios.upperR, ratios.forearmL, ratios.forearmR].some(ratioTouchesClamp);
      return { phase, rejects: rejects.slice(), clamped, ratios };
    },
    reset() {
      samples = [];
      locked = null;
      phase = "reset";
      rejects = [];
    },
  };
}

type SamplePoint = { x: number; y: number; visibility?: number };
type SampleWorld = { x: number; y: number; z: number; visibility?: number };

export type ProportionPose = {
  leftShoulder: SamplePoint;
  rightShoulder: SamplePoint;
  leftElbow: SamplePoint;
  rightElbow: SamplePoint;
  leftWrist: SamplePoint;
  rightWrist: SamplePoint;
  leftHip: SamplePoint;
  rightHip: SamplePoint;
  world: {
    leftShoulder: SampleWorld;
    rightShoulder: SampleWorld;
    leftElbow: SampleWorld;
    rightElbow: SampleWorld;
    leftWrist: SampleWorld;
    rightWrist: SampleWorld;
    leftHip: SampleWorld;
    rightHip: SampleWorld;
  };
};

function vis(point: { visibility?: number }) {
  return point.visibility ?? 0;
}

/**
 * Torso still requires both shoulders and both hips.
 * With segmentGate, a dim elbow drops that upper arm and a dim wrist drops that forearm.
 */
export function proportionSampleFromPose(
  pose: ProportionPose,
  at: number,
  options?: { segmentGate?: boolean },
): { sample: ProportionSample | null; rejects: string[] } {
  const rejects: string[] = [];
  const shoulderVis = Math.min(vis(pose.leftShoulder), vis(pose.rightShoulder));
  if (shoulderVis < CALIBRATION_SHOULDER_VIS) rejects.push("shoulder_low");
  if (!(pose.leftShoulder.x < pose.rightShoulder.x)) rejects.push("shoulder_order");
  if (vis(pose.leftHip) < HIP_VIS_MIN || vis(pose.rightHip) < HIP_VIS_MIN) rejects.push("hip_low");
  const shoulderPx = Math.hypot(pose.rightShoulder.x - pose.leftShoulder.x, pose.rightShoulder.y - pose.leftShoulder.y);
  const torsoPx = Math.hypot(
    (pose.leftShoulder.x + pose.rightShoulder.x) * 0.5 - (pose.leftHip.x + pose.rightHip.x) * 0.5,
    (pose.leftShoulder.y + pose.rightShoulder.y) * 0.5 - (pose.leftHip.y + pose.rightHip.y) * 0.5,
  );
  const torsoWorld = worldLength(pose.world.leftShoulder, pose.world.leftHip);
  const shoulderWorld = worldLength(pose.world.leftShoulder, pose.world.rightShoulder);
  if (shoulderPx < 12) rejects.push("shoulder_span");
  if (torsoPx < 14) rejects.push("torso_span");
  if (torsoWorld < 1e-4) rejects.push("torso_world");
  if (shoulderWorld < 1e-4) rejects.push("shoulder_world");
  const torsoRejects = rejects.filter((reason) => !reason.startsWith("elbow") && !reason.startsWith("wrist"));
  if (torsoRejects.length > 0) return { sample: null, rejects: torsoRejects };

  const segmentGate = options?.segmentGate ?? true;
  const lengthOrReject = (side: "l" | "r", joint: "elbow" | "wrist", point: SamplePoint, length: number) => {
    if (segmentGate && vis(point) < ARM_VIS_MIN) {
      rejects.push(`${joint}_low_${side}`);
      return 0;
    }
    return length;
  };
  return {
    sample: {
      at,
      shoulderPx,
      torsoPx,
      torsoWorld,
      shoulderWorld,
      upperWorldL: lengthOrReject("l", "elbow", pose.leftElbow, worldLength(pose.world.leftShoulder, pose.world.leftElbow)),
      upperWorldR: lengthOrReject("r", "elbow", pose.rightElbow, worldLength(pose.world.rightShoulder, pose.world.rightElbow)),
      forearmWorldL: lengthOrReject("l", "wrist", pose.leftWrist, worldLength(pose.world.leftElbow, pose.world.leftWrist)),
      forearmWorldR: lengthOrReject("r", "wrist", pose.rightWrist, worldLength(pose.world.rightElbow, pose.world.rightWrist)),
      rejects: rejects.slice(),
      hipWidthPx: Math.abs(pose.rightHip.x - pose.leftHip.x),
    },
    rejects,
  };
}

export function worldLength(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
