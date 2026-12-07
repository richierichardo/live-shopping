/** Live try-on debug instrumentation — metrics only, no frame upload. */

import { emptyJointObservedAt, type HeldJoint, type JointObservedAt } from "./tryon-track";
import type { TorsoProjectionDiagnostic } from "./tryon-camera";

export type TryOnHideReason =
  | "none"
  | "null_pose"
  | "low_confidence"
  | "calibration_failed"
  | "unsupported_orientation"
  | "tracking_lost"
  | "pose_held"
  | "inactive";

/** A fresh solve replaces the accepted time. A held pose keeps the previous time so age keeps growing. */
export function nextPoseAcceptedAt(previous: number | null, now: number, hideReason: TryOnHideReason) {
  return hideReason === "none" ? now : previous;
}

/**
 * One submitted video frame. `capturedAt` is the monotonic clock when the new
 * media time was noticed. It is not `video.currentTime` and not motion-to-photon.
 */
export type SourceFrame = {
  frameId: number;
  mediaTimeSec: number;
  capturedAt: number;
};

/** Same media time keeps the record. A different media time mints the next frame id. */
export function noteSourceFrame(previous: SourceFrame | null, mediaTimeSec: number, now: number): SourceFrame {
  if (previous && previous.mediaTimeSec === mediaTimeSec) return previous;
  return {
    frameId: (previous?.frameId ?? 0) + 1,
    mediaTimeSec,
    capturedAt: now,
  };
}

/** A rejected or repeated frame keeps the previous accept time. */
export function noteAcceptedObservation(previous: number | null, now: number, accepted: boolean): number | null {
  return accepted ? now : previous;
}

export function sourceAgeMs(frame: SourceFrame | null, now: number) {
  if (!frame) return -1;
  return Math.max(0, now - frame.capturedAt);
}

export function observationAgeMs(acceptedAt: number | null, now: number) {
  if (acceptedAt == null) return -1;
  return Math.max(0, now - acceptedAt);
}

/** Difference of two monotonic readings, in milliseconds. */
export function measureStageMs(startedAt: number, endedAt: number) {
  return endedAt - startedAt;
}

/** Held, lost, and rejected frames stay out of proportion calibration. */
export function acceptsCalibrationSample(hideReason: TryOnHideReason) {
  return hideReason === "none";
}

export type TryOnAssetSource = "glb" | "procedural";

export type TryOnDelegate = "GPU" | "CPU" | "unknown";

export type TryOnTrackingState = "acquiring" | "tracking" | "degraded" | "lost";

export type JointConfidenceMap = {
  leftShoulder: number;
  rightShoulder: number;
  leftElbow: number;
  rightElbow: number;
  leftWrist: number;
  rightWrist: number;
  leftHip: number;
  rightHip: number;
};

export type DebugScreenJoint = {
  x: number;
  y: number;
  label: string;
  kind: "raw" | "camera" | "model";
};

export type FilterGapResidual = {
  label: string;
  errorPx: number;
  errorPct: number;
  held: boolean;
};

export type DebugAnchorResidual = {
  label: string;
  errorPx: number;
  errorPct: number;
};

export type SegmentLengthSample = { target: number; actual: number };

export type SegmentLengthReport = {
  upperL: SegmentLengthSample;
  upperR: SegmentLengthSample;
  forearmL: SegmentLengthSample;
  forearmR: SegmentLengthSample;
};

export const EMPTY_SEGMENT_LENGTHS: SegmentLengthReport = {
  upperL: { target: 0, actual: 0 },
  upperR: { target: 0, actual: 0 },
  forearmL: { target: 0, actual: 0 },
  forearmR: { target: 0, actual: 0 },
};

export type TryOnDebugSnapshot = {
  inferenceFps: number;
  renderFps: number;
  frameId: number;
  appliedFrameId: number;
  handoffMs: number;
  handoffP95Ms: number;
  inferenceMs: number;
  inferenceP95Ms: number;
  bitmapMs: number;
  bitmapP95Ms: number;
  trackingMs: number;
  trackingP95Ms: number;
  solverMs: number;
  solverP95Ms: number;
  compositeMs: number;
  compositeP95Ms: number;
  renderMs: number;
  renderP95Ms: number;
  /** Age of the latest submitted source frame. Not motion-to-photon. */
  sourceAgeMs: number;
  /** Age of the last accepted pose. Repeated renders do not reset it. */
  poseAgeMs: number;
  /** Age of held joints from their own last valid observation, not the frame clock. */
  heldJointAges: { label: string; ageMs: number }[];
  joints: JointConfidenceMap;
  inferencePath: "main-thread blocking" | "worker";
  inferenceFallbackReason: string | null;
  delegate: TryOnDelegate;
  assetSource: TryOnAssetSource;
  assetFallbackReason: string | null;
  hideReason: TryOnHideReason;
  cameraLandmarks: DebugScreenJoint[];
  rawLandmarks: DebugScreenJoint[];
  modelJoints: DebugScreenJoint[];
  skeletonOnly: boolean;
  videoSource: "live" | "target" | "failed" | "vid20261204";
  anchorResiduals: DebugAnchorResidual[];
  filterResiduals: FilterGapResidual[];
  trackingState: TryOnTrackingState;
  trackingReasons: string[];
  shoulderRatio: number;
  torsoRatio: number;
  upperArmRatio: number;
  calibrationLabel: string;
  armTargetLabel: string;
  groupScale: number;
  segmentLengths: SegmentLengthReport;
  cameraProjection: string;
  torsoProjection: TorsoProjectionDiagnostic | null;
};

export const EMPTY_JOINT_CONFIDENCE: JointConfidenceMap = {
  leftShoulder: 0,
  rightShoulder: 0,
  leftElbow: 0,
  rightElbow: 0,
  leftWrist: 0,
  rightWrist: 0,
  leftHip: 0,
  rightHip: 0,
};

export function emptyDebugSnapshot(partial?: Partial<TryOnDebugSnapshot>): TryOnDebugSnapshot {
  return {
    inferenceFps: 0,
    renderFps: 0,
    frameId: 0,
    appliedFrameId: 0,
    handoffMs: 0,
    handoffP95Ms: 0,
    inferenceMs: 0,
    inferenceP95Ms: 0,
    bitmapMs: 0,
    bitmapP95Ms: 0,
    trackingMs: 0,
    trackingP95Ms: 0,
    solverMs: 0,
    solverP95Ms: 0,
    compositeMs: 0,
    compositeP95Ms: 0,
    renderMs: 0,
    renderP95Ms: 0,
    sourceAgeMs: -1,
    poseAgeMs: -1,
    heldJointAges: [],
    joints: { ...EMPTY_JOINT_CONFIDENCE },
    inferencePath: "main-thread blocking",
    inferenceFallbackReason: null,
    delegate: "unknown",
    assetSource: "procedural",
    assetFallbackReason: null,
    hideReason: "inactive",
    cameraLandmarks: [],
    rawLandmarks: [],
    modelJoints: [],
    skeletonOnly: false,
    videoSource: "live",
    anchorResiduals: [],
    filterResiduals: [],
    trackingState: "acquiring",
    trackingReasons: [],
    shoulderRatio: 1,
    torsoRatio: 1,
    upperArmRatio: 1,
    calibrationLabel: "reset",
    armTargetLabel: "—",
    groupScale: 1,
    segmentLengths: {
      upperL: { target: 0, actual: 0 },
      upperR: { target: 0, actual: 0 },
      forearmL: { target: 0, actual: 0 },
      forearmR: { target: 0, actual: 0 },
    },
    cameraProjection: "perspective 55°",
    torsoProjection: null,
    ...partial,
  };
}

/** Nearest-rank percentile. `p` is 0–100. An empty sample returns 0. */
export function percentileNearestRank(sorted: readonly number[], p: number) {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index]!;
}

/** Rolling window for millisecond timings. Capacity stays bounded. */
export class TimingWindow {
  private values: number[] = [];
  constructor(private readonly capacity = 30) {}

  push(ms: number) {
    if (!Number.isFinite(ms)) return;
    this.values.push(ms);
    if (this.values.length > this.capacity) this.values.shift();
  }

  size() {
    return this.values.length;
  }

  average() {
    if (this.values.length === 0) return 0;
    let sum = 0;
    for (const value of this.values) sum += value;
    return sum / this.values.length;
  }

  median() {
    return percentileNearestRank([...this.values].sort((a, b) => a - b), 50);
  }

  p95() {
    return percentileNearestRank([...this.values].sort((a, b) => a - b), 95);
  }

  last() {
    return this.values.length === 0 ? 0 : this.values[this.values.length - 1]!;
  }
}

/** Separate inference vs render FPS from wall-clock marks. */
export class FpsCounter {
  private marks: number[] = [];

  mark(now = performance.now()) {
    this.marks.push(now);
    const cutoff = now - 1000;
    while (this.marks.length > 0 && this.marks[0]! < cutoff) this.marks.shift();
  }

  fps() {
    return this.marks.length;
  }
}

export type TryOnDebugMeterState = {
  handoffMs: TimingWindow;
  inferenceMs: TimingWindow;
  trackingMs: TimingWindow;
  solverMs: TimingWindow;
  compositeMs: TimingWindow;
  renderMs: TimingWindow;
  inferenceFps: FpsCounter;
  renderFps: FpsCounter;
  sourceFrame: SourceFrame | null;
  lastPoseAcceptedAt: number | null;
  appliedFrameId: number;
  bitmapMs: TimingWindow;
  inferencePath: "main-thread blocking" | "worker";
  inferenceFallbackReason: string | null;
  delegate: TryOnDelegate;
  assetSource: TryOnAssetSource;
  assetFallbackReason: string | null;
  hideReason: TryOnHideReason;
  joints: JointConfidenceMap;
  cameraLandmarks: DebugScreenJoint[];
  rawLandmarks: DebugScreenJoint[];
  modelJoints: DebugScreenJoint[];
  skeletonOnly: boolean;
  videoSource: "live" | "target" | "failed" | "vid20261204";
  anchorResiduals: DebugAnchorResidual[];
  filterResiduals: FilterGapResidual[];
  trackingState: TryOnTrackingState;
  trackingReasons: string[];
  heldJoints: HeldJoint[];
  jointObservedAt: JointObservedAt;
  shoulderRatio: number;
  torsoRatio: number;
  upperArmRatio: number;
  calibrationLabel: string;
  armTargetLabel: string;
  groupScale: number;
  segmentLengths: SegmentLengthReport;
  cameraProjection: string;
  torsoProjection: TorsoProjectionDiagnostic | null;
};

export function createTryOnDebugMeter(): TryOnDebugMeterState {
  return {
    handoffMs: new TimingWindow(),
    inferenceMs: new TimingWindow(),
    trackingMs: new TimingWindow(),
    solverMs: new TimingWindow(),
    compositeMs: new TimingWindow(),
    renderMs: new TimingWindow(),
    inferenceFps: new FpsCounter(),
    renderFps: new FpsCounter(),
    sourceFrame: null,
    lastPoseAcceptedAt: null,
    appliedFrameId: 0,
    bitmapMs: new TimingWindow(),
    inferencePath: "main-thread blocking",
    inferenceFallbackReason: null,
    delegate: "unknown",
    assetSource: "procedural",
    assetFallbackReason: null,
    hideReason: "inactive",
    joints: { ...EMPTY_JOINT_CONFIDENCE },
    cameraLandmarks: [],
    rawLandmarks: [],
    modelJoints: [],
    skeletonOnly: false,
    videoSource: "live",
    anchorResiduals: [],
    filterResiduals: [],
    trackingState: "acquiring",
    trackingReasons: [],
    heldJoints: [],
    jointObservedAt: emptyJointObservedAt(),
    shoulderRatio: 1,
    torsoRatio: 1,
    upperArmRatio: 1,
    calibrationLabel: "reset",
    armTargetLabel: "—",
    groupScale: 1,
    segmentLengths: {
      upperL: { target: 0, actual: 0 },
      upperR: { target: 0, actual: 0 },
      forearmL: { target: 0, actual: 0 },
      forearmR: { target: 0, actual: 0 },
    },
    cameraProjection: "perspective 55°",
    torsoProjection: null,
  };
}

export function snapshotFromMeter(meter: TryOnDebugMeterState, now = performance.now()): TryOnDebugSnapshot {
  return {
    inferenceFps: meter.inferenceFps.fps(),
    renderFps: meter.renderFps.fps(),
    frameId: meter.sourceFrame?.frameId ?? 0,
    appliedFrameId: meter.appliedFrameId,
    handoffMs: meter.handoffMs.median(),
    handoffP95Ms: meter.handoffMs.p95(),
    inferenceMs: meter.inferenceMs.median(),
    inferenceP95Ms: meter.inferenceMs.p95(),
    bitmapMs: meter.bitmapMs.median(),
    bitmapP95Ms: meter.bitmapMs.p95(),
    trackingMs: meter.trackingMs.median(),
    trackingP95Ms: meter.trackingMs.p95(),
    solverMs: meter.solverMs.median(),
    solverP95Ms: meter.solverMs.p95(),
    compositeMs: meter.compositeMs.median(),
    compositeP95Ms: meter.compositeMs.p95(),
    renderMs: meter.renderMs.median(),
    renderP95Ms: meter.renderMs.p95(),
    sourceAgeMs: sourceAgeMs(meter.sourceFrame, now),
    poseAgeMs: observationAgeMs(meter.lastPoseAcceptedAt, now),
    heldJointAges: meter.heldJoints.flatMap((joint) => {
      const observedAt = meter.jointObservedAt[joint];
      if (observedAt == null) return [];
      return [{ label: joint, ageMs: Math.max(0, now - observedAt) }];
    }),
    joints: { ...meter.joints },
    inferencePath: meter.inferencePath,
    inferenceFallbackReason: meter.inferenceFallbackReason,
    delegate: meter.delegate,
    assetSource: meter.assetSource,
    assetFallbackReason: meter.assetFallbackReason,
    hideReason: meter.hideReason,
    cameraLandmarks: meter.cameraLandmarks.slice(),
    rawLandmarks: meter.rawLandmarks.slice(),
    modelJoints: meter.modelJoints.slice(),
    skeletonOnly: meter.skeletonOnly,
    videoSource: meter.videoSource,
    anchorResiduals: meter.anchorResiduals.slice(),
    filterResiduals: meter.filterResiduals.slice(),
    trackingState: meter.trackingState,
    trackingReasons: meter.trackingReasons.slice(),
    shoulderRatio: meter.shoulderRatio,
    torsoRatio: meter.torsoRatio,
    upperArmRatio: meter.upperArmRatio,
    calibrationLabel: meter.calibrationLabel,
    armTargetLabel: meter.armTargetLabel,
    groupScale: meter.groupScale,
    segmentLengths: {
      upperL: { ...meter.segmentLengths.upperL },
      upperR: { ...meter.segmentLengths.upperR },
      forearmL: { ...meter.segmentLengths.forearmL },
      forearmR: { ...meter.segmentLengths.forearmR },
    },
    cameraProjection: meter.cameraProjection,
    torsoProjection: meter.torsoProjection ? { ...meter.torsoProjection } : null,
  };
}

export function jointConfidenceFromPose(pose: {
  leftShoulder: { visibility?: number };
  rightShoulder: { visibility?: number };
  leftElbow: { visibility?: number };
  rightElbow: { visibility?: number };
  leftWrist: { visibility?: number };
  rightWrist: { visibility?: number };
  leftHip: { visibility?: number };
  rightHip: { visibility?: number };
} | null): JointConfidenceMap {
  if (!pose) return { ...EMPTY_JOINT_CONFIDENCE };
  return {
    leftShoulder: pose.leftShoulder.visibility ?? 0,
    rightShoulder: pose.rightShoulder.visibility ?? 0,
    leftElbow: pose.leftElbow.visibility ?? 0,
    rightElbow: pose.rightElbow.visibility ?? 0,
    leftWrist: pose.leftWrist.visibility ?? 0,
    rightWrist: pose.rightWrist.visibility ?? 0,
    leftHip: pose.leftHip.visibility ?? 0,
    rightHip: pose.rightHip.visibility ?? 0,
  };
}

export function cameraLandmarksFromPose(pose: {
  leftShoulder: { x: number; y: number };
  rightShoulder: { x: number; y: number };
  leftElbow: { x: number; y: number };
  rightElbow: { x: number; y: number };
  leftWrist: { x: number; y: number };
  rightWrist: { x: number; y: number };
  leftHip: { x: number; y: number };
  rightHip: { x: number; y: number };
} | null): DebugScreenJoint[] {
  if (!pose) return [];
  const entries: [string, { x: number; y: number }][] = [
    ["LS", pose.leftShoulder],
    ["RS", pose.rightShoulder],
    ["LE", pose.leftElbow],
    ["RE", pose.rightElbow],
    ["LW", pose.leftWrist],
    ["RW", pose.rightWrist],
    ["LH", pose.leftHip],
    ["RH", pose.rightHip],
  ];
  return entries.map(([label, point]) => ({
    x: point.x,
    y: point.y,
    label,
    kind: "camera" as const,
  }));
}

/** A held joint is an empty marker. It is not a new raw observation. */
export function rawLandmarkIsFresh(held: boolean): boolean {
  return !held;
}

export function isTryOnDebugQueryEnabled(search: string | null | undefined): boolean {
  if (!search) return false;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const value = params.get("tryonDebug");
  return value === "1" || value === "true";
}

export function formatMs(ms: number) {
  return `${ms.toFixed(1)}ms`;
}

export function formatConf(value: number) {
  return `${Math.round(value * 100)}%`;
}
