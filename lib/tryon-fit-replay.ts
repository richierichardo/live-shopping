import {
  IDENTITY_RATIOS,
  createProportionCalibrator,
  proportionSampleFromPose,
  type ArmLengthReference,
  type ProportionSample,
} from "./tryon-calibration";
import { cloneGarmentPose, type Garment3DRenderer, type GarmentPose } from "./garment-3d";
import { percentileNearestRank, acceptsCalibrationSample } from "./tryon-debug";
import { createLandmarkFilter, smoothAcceptedPose, type FilterableHead, type PosePointKey } from "./tryon-filter";
import type { HeadPoints } from "./tryon-mask";
import { normalizedToMirroredStage } from "./tryon-coords";
import { acceptsFreshCalibration, createTrackMemory, dtAlpha, stepTracking } from "./tryon-track";
import { FIT_BASELINE_CONFIG } from "./tryon-fit-config";
import { filterLayerResiduals, residualsFromScreenJoints, type TargetClass } from "./arm-solver";
import { poseScenarioTags } from "./tryon-fit-target";

/** x, y, z, visibility. Normalized landmarks are unmirrored camera space. */
export type LandmarkTuple = [number, number, number, number];

export type FrozenPoseSample = {
  timeSec: number;
  landmarks: LandmarkTuple[] | null;
  world: LandmarkTuple[] | null;
};

export type FrozenLandmarkFile = {
  version: 1;
  delegate: "GPU" | "CPU";
  displayWidth: number;
  displayHeight: number;
  durationSec: number;
  sampleStepSec: number;
  samples: FrozenPoseSample[];
};

const JOINTS = {
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
} as const;

const HEAD = { nose: 0, leftEar: 7, rightEar: 8 } as const;

const GROUPS = {
  shoulder: ["shoulder.L", "shoulder.R"],
  elbow: ["elbow.L", "elbow.R"],
  wrist: ["wrist.L", "wrist.R"],
} as const;

const FILTER_GROUP: Record<string, keyof typeof GROUPS> = {
  leftShoulder: "shoulder",
  rightShoulder: "shoulder",
  leftElbow: "elbow",
  rightElbow: "elbow",
  leftWrist: "wrist",
  rightWrist: "wrist",
};

export type ResidualStats = {
  medianPx: number;
  p95Px: number;
  medianPct: number;
  p95Pct: number;
  samples: number;
};

export type ResidualChannel = Record<keyof typeof GROUPS, ResidualStats>;

export type FitCoverage = {
  sampled: number;
  compared: number;
  rejected: number;
  reasons: Record<string, number>;
};

export type FitReplayReport = {
  coverage: FitCoverage;
  stillCoverage: FitCoverage;
  frames: {
    timeSec: number;
    compared: boolean;
    reason: string;
    scenarios: string[];
    target?: {
      left: TargetClass;
      right: TargetClass;
      clampRadians: number;
      endpointError: number;
      directionError: number;
      solverMs: number;
    };
    limbs?: Record<"rawFiltered" | "filteredSkeleton" | "rawSkeleton", Record<keyof typeof GROUPS, Pair[]>>;
  }[];
  full: Record<"rawFiltered" | "filteredSkeleton" | "rawSkeleton", ResidualChannel>;
  still: Record<"rawFiltered" | "filteredSkeleton" | "rawSkeleton", ResidualChannel>;
};

type Pair = { px: number; pct: number };

function emptyChannel(): Record<keyof typeof GROUPS, Pair[]> {
  return { shoulder: [], elbow: [], wrist: [] };
}

function stats(pairs: Pair[]): ResidualStats {
  const px = pairs.map((pair) => pair.px).sort((a, b) => a - b);
  const pct = pairs.map((pair) => pair.pct).sort((a, b) => a - b);
  return {
    medianPx: percentileNearestRank(px, 50),
    p95Px: percentileNearestRank(px, 95),
    medianPct: percentileNearestRank(pct, 50),
    p95Pct: percentileNearestRank(pct, 95),
    samples: pairs.length,
  };
}

function finish(channel: Record<keyof typeof GROUPS, Pair[]>): ResidualChannel {
  return {
    shoulder: stats(channel.shoulder),
    elbow: stats(channel.elbow),
    wrist: stats(channel.wrist),
  };
}

function tupleAt(list: LandmarkTuple[] | null, index: number): LandmarkTuple | null {
  const value = list?.[index];
  if (!value) return null;
  return value;
}

function mapSample(sample: FrozenPoseSample, displayWidth: number, displayHeight: number): { pose: GarmentPose; head: HeadPoints } | null {
  const landmarks = sample.landmarks;
  const world = sample.world ?? landmarks;
  if (!landmarks || !world || landmarks.length <= 24 || world.length <= 24) return null;
  const stageW = FIT_BASELINE_CONFIG.stageWidth;
  const stageH = FIT_BASELINE_CONFIG.stageHeight;
  const screenOf = (index: number) => {
    const landmark = tupleAt(landmarks, index) ?? [0, 0, 0, 0] as LandmarkTuple;
    return normalizedToMirroredStage(
      { x: landmark[0], y: landmark[1], visibility: landmark[3] },
      displayWidth,
      displayHeight,
      stageW,
      stageH,
    );
  };
  const worldOf = (index: number) => {
    const point = tupleAt(world, index) ?? tupleAt(landmarks, index) ?? [0, 0, 0, 0] as LandmarkTuple;
    return { x: -point[0], y: point[1], z: point[2], visibility: point[3] };
  };
  const pose = {} as GarmentPose;
  for (const key of Object.keys(JOINTS) as (keyof typeof JOINTS)[]) {
    pose[key] = screenOf(JOINTS[key]);
  }
  pose.world = {
    leftShoulder: worldOf(JOINTS.leftShoulder),
    rightShoulder: worldOf(JOINTS.rightShoulder),
    leftElbow: worldOf(JOINTS.leftElbow),
    rightElbow: worldOf(JOINTS.rightElbow),
    leftWrist: worldOf(JOINTS.leftWrist),
    rightWrist: worldOf(JOINTS.rightWrist),
    leftHip: worldOf(JOINTS.leftHip),
    rightHip: worldOf(JOINTS.rightHip),
  };
  return {
    pose,
    head: {
      nose: screenOf(HEAD.nose),
      leftEar: screenOf(HEAD.leftEar),
      rightEar: screenOf(HEAD.rightEar),
    },
  };
}

function calibrationSample(raw: GarmentPose, at: number, segmentGate: boolean): ProportionSample | null {
  return proportionSampleFromPose(raw, at, { segmentGate }).sample;
}

function inStill(timeSec: number) {
  return timeSec >= FIT_BASELINE_CONFIG.stillSec[0] && timeSec <= FIT_BASELINE_CONFIG.stillSec[1];
}

function summarizeFrames(frames: FitReplayReport["frames"]): FitCoverage {
  const reasons: Record<string, number> = {};
  let compared = 0;
  for (const frame of frames) {
    reasons[frame.reason] = (reasons[frame.reason] ?? 0) + 1;
    if (frame.compared) compared += 1;
  }
  return {
    sampled: frames.length,
    compared,
    rejected: frames.length - compared,
    reasons,
  };
}

/**
 * Replay one frozen landmark list through the live filter, tracker, calibration, and renderer.
 * `clock` sets the monotonic time used by hold before each pose update.
 */
export type FitReplayOptions = {
  /** "torso" reproduces the 2A-01 baseline. "shoulder" is the live 2A ratio. */
  reference?: ArmLengthReference;
  /** Dim elbows and wrists stay in the torso baseline and drop out of the shoulder replay. */
  segmentGate?: boolean;
};

export function replayFrozenFit(
  file: FrozenLandmarkFile,
  renderer: Garment3DRenderer,
  clock: (mediaTimeMs: number) => void = () => {},
  options: FitReplayOptions = {},
): FitReplayReport {
  if (file.displayWidth > file.displayHeight) {
    throw new Error("sideways display frame refused");
  }
  const reference = options.reference ?? "torso";
  const segmentGate = options.segmentGate ?? reference === "shoulder";
  const filter = createLandmarkFilter();
  const calibrator = createProportionCalibrator(reference);
  let memory = createTrackMemory();
  let ratios = { ...IDENTITY_RATIOS };
  let smoothed: GarmentPose | null = null;
  let smoothedHead: HeadPoints | null = null;
  let confidence = 0;
  let lastMediaMs = -1;
  let pending: ProportionSample | null = null;
  const full = { rawFiltered: emptyChannel(), filteredSkeleton: emptyChannel(), rawSkeleton: emptyChannel() };
  const still = { rawFiltered: emptyChannel(), filteredSkeleton: emptyChannel(), rawSkeleton: emptyChannel() };
  const frames: FitReplayReport["frames"] = [];
  let previousWrist: { x: number; y: number } | null = null;
  let previousSpeed = 0;

  for (const sample of file.samples) {
    const mediaMs = sample.timeSec * 1000;
    clock(mediaMs);
    const mapped = mapSample(sample, file.displayWidth, file.displayHeight);
    const raw = mapped ? cloneGarmentPose(mapped.pose) : null;
    const head = mapped?.head ?? null;
    const tracked = stepTracking(memory, mediaMs, raw, ratios.ready);
    memory = tracked.memory;
    const built = raw ? calibrationSample(raw, mediaMs, segmentGate) : null;
    pending = built && acceptsFreshCalibration(tracked.state, tracked.reasons) ? built : null;
    const anchors = renderer.getDebugFrame().modelAnchors;
    ratios = anchors ? calibrator.current(anchors, mediaMs) : { ...IDENTITY_RATIOS };
    const pose: GarmentPose | null = tracked.state === "lost" ? smoothed : tracked.pose;
    const dtSeconds = lastMediaMs >= 0 ? Math.min(0.1, (mediaMs - lastMediaMs) / 1000) : 1 / 30;
    lastMediaMs = mediaMs;
    const instant = pose
      ? Math.min(
        pose.leftShoulder.visibility ?? 0,
        pose.rightShoulder.visibility ?? 0,
        Math.max(pose.leftHip.visibility ?? 0, pose.rightHip.visibility ?? 0),
      )
      : 0;
    if (pose && tracked.state !== "lost" && head) {
      smoothAcceptedPose(filter, pose, head as FilterableHead, sample.timeSec, tracked.heldJoints);
    }
    const alpha = dtAlpha(dtSeconds, 0.12);
    confidence = pose && tracked.state !== "lost"
      ? confidence + (instant - confidence) * alpha
      : confidence * (1 - alpha * 0.5);
    if (tracked.state !== "lost") {
      smoothed = pose;
      smoothedHead = head ?? smoothedHead;
    }
    renderer.updatePose(smoothed, FIT_BASELINE_CONFIG.stageWidth, FIT_BASELINE_CONFIG.stageHeight, {
      head: smoothedHead,
      confidence,
      skeletonOnly: true,
      hideGarment: false,
      trackingState: tracked.state,
      dtSeconds,
      segmentScales: {
        upperL: ratios.upperL,
        upperR: ratios.upperR,
        forearmL: ratios.forearmL,
        forearmR: ratios.forearmR,
      },
    });
    const debug = renderer.getDebugFrame();
    if (acceptsCalibrationSample(debug.hideReason) && pending) calibrator.push(pending);
    pending = null;
    const reason = raw ? debug.hideReason : "no_landmarks";
    const compared = Boolean(raw && pose && tracked.state !== "lost" && debug.solverRan && debug.hideReason === "none");
    const wrist = pose ? { x: (pose.leftWrist.x + pose.rightWrist.x) / 2, y: (pose.leftWrist.y + pose.rightWrist.y) / 2 } : null;
    const speed = wrist && previousWrist && dtSeconds > 0
      ? Math.hypot(wrist.x - previousWrist.x, wrist.y - previousWrist.y) / dtSeconds
      : 0;
    const reversed = previousWrist !== null && previousSpeed > 20 && speed > 20
      && wrist !== null
      && Math.sign(wrist.x - previousWrist.x) !== 0
      && Math.sign(previousSpeed) !== Math.sign(wrist.x - previousWrist.x);
    const scenarios = pose && compared ? poseScenarioTags(pose, { speedPxPerSec: speed, reversed }) : [];
    if (compared && sample.timeSec >= FIT_BASELINE_CONFIG.stillSec[0] && sample.timeSec <= FIT_BASELINE_CONFIG.stillSec[1]) {
      scenarios.push("still");
    }
    if (wrist) {
      previousSpeed = wrist && previousWrist ? wrist.x - previousWrist.x : 0;
      previousWrist = wrist;
    }
    const limbs = { rawFiltered: emptyChannel(), filteredSkeleton: emptyChannel(), rawSkeleton: emptyChannel() };
    frames.push({
      timeSec: sample.timeSec,
      compared,
      reason,
      scenarios,
      target: debug.solverRan
        ? {
          left: debug.armTargets.left,
          right: debug.armTargets.right,
          clampRadians: debug.armTargets.clampRadians,
          endpointError: debug.armTargets.endpointError,
          directionError: debug.armTargets.directionError,
          solverMs: debug.lastSolverMs,
        }
        : undefined,
      limbs: compared ? limbs : undefined,
    });
    if (!compared || !raw || !pose) continue;
    const span = Math.hypot(pose.rightShoulder.x - pose.leftShoulder.x, pose.rightShoulder.y - pose.leftShoulder.y);
    const rawSpan = Math.hypot(raw.rightShoulder.x - raw.leftShoulder.x, raw.rightShoulder.y - raw.leftShoulder.y);
    const filterResiduals = filterLayerResiduals(
      (Object.keys(FILTER_GROUP) as PosePointKey[]).map((key) => ({
        label: key,
        rawX: raw[key].x,
        rawY: raw[key].y,
        filteredX: pose[key].x,
        filteredY: pose[key].y,
        held: tracked.heldJoints.includes(key),
      })),
      span,
    );
    const model = new Map(debug.modelJoints.map((joint) => [joint.label, joint]));
    const rawPairs = [
      { label: "shoulder.L", raw: raw.leftShoulder },
      { label: "elbow.L", raw: raw.leftElbow },
      { label: "wrist.L", raw: raw.leftWrist },
      { label: "shoulder.R", raw: raw.rightShoulder },
      { label: "elbow.R", raw: raw.rightElbow },
      { label: "wrist.R", raw: raw.rightWrist },
    ];
    const rawSkeleton = residualsFromScreenJoints(rawPairs.flatMap((pair) => {
      const actual = model.get(pair.label === "elbow.L" ? "forearm.L" : pair.label === "elbow.R" ? "forearm.R" : pair.label);
      if (!actual) return [];
      return [{ label: pair.label, cameraX: pair.raw.x, cameraY: pair.raw.y, modelX: actual.x, modelY: actual.y }];
    }), rawSpan);
    const buckets = inStill(sample.timeSec) ? [full, still, limbs] : [full, limbs];
    for (const bucket of buckets) {
      for (const item of filterResiduals) {
        const group = FILTER_GROUP[item.label];
        if (group) bucket.rawFiltered[group].push({ px: item.errorPx, pct: item.errorPct });
      }
      for (const item of debug.anchorResiduals) {
        const group = item.label.startsWith("shoulder") ? "shoulder" : item.label.startsWith("elbow") ? "elbow" : item.label.startsWith("wrist") ? "wrist" : null;
        if (group) bucket.filteredSkeleton[group].push({ px: item.errorPx, pct: item.errorPct });
      }
      for (const item of rawSkeleton) {
        const group = item.label.startsWith("shoulder") ? "shoulder" : item.label.startsWith("elbow") ? "elbow" : item.label.startsWith("wrist") ? "wrist" : null;
        if (group) bucket.rawSkeleton[group].push({ px: item.errorPx, pct: item.errorPct });
      }
    }
  }

  const coverage = summarizeFrames(frames);
  const stillFrames = frames.filter((frame) => inStill(frame.timeSec));
  return {
    coverage,
    stillCoverage: summarizeFrames(stillFrames),
    frames,
    full: {
      rawFiltered: finish(full.rawFiltered),
      filteredSkeleton: finish(full.filteredSkeleton),
      rawSkeleton: finish(full.rawSkeleton),
    },
    still: {
      rawFiltered: finish(still.rawFiltered),
      filteredSkeleton: finish(still.filteredSkeleton),
      rawSkeleton: finish(still.rawSkeleton),
    },
  };
}

export function summarizeReplayTargets(report: FitReplayReport) {
  const classes: Record<string, number> = {};
  const solverMs: number[] = [];
  const clampFrames = { compared: 0, clamped: 0, tooFar: 0, tooClose: 0, low: 0 };
  const scenarioPairs: Record<string, { shoulder: number[]; elbow: number[]; wrist: number[] }> = {};
  for (const frame of report.frames) {
    if (!frame.compared || !frame.target || !frame.limbs) continue;
    clampFrames.compared += 1;
    for (const side of [frame.target.left, frame.target.right]) {
      classes[side] = (classes[side] ?? 0) + 1;
      if (side === "clamped") clampFrames.clamped += 1;
      if (side === "too_far") clampFrames.tooFar += 1;
      if (side === "too_close") clampFrames.tooClose += 1;
      if (side === "low_confidence") clampFrames.low += 1;
    }
    solverMs.push(frame.target.solverMs);
    for (const tag of frame.scenarios) {
      const bucket = scenarioPairs[tag] ?? { shoulder: [], elbow: [], wrist: [] };
      bucket.shoulder.push(...frame.limbs.filteredSkeleton.shoulder.map((pair) => pair.pct));
      bucket.elbow.push(...frame.limbs.filteredSkeleton.elbow.map((pair) => pair.pct));
      bucket.wrist.push(...frame.limbs.filteredSkeleton.wrist.map((pair) => pair.pct));
      scenarioPairs[tag] = bucket;
    }
  }
  const sorted = solverMs.slice().sort((a, b) => a - b);
  const scenario = Object.fromEntries(Object.entries(scenarioPairs).map(([tag, pairs]) => {
    const elbow = pairs.elbow.slice().sort((a, b) => a - b);
    const wrist = pairs.wrist.slice().sort((a, b) => a - b);
    const shoulder = pairs.shoulder.slice().sort((a, b) => a - b);
    return [tag, {
      frames: pairs.elbow.length / 2,
      shoulderMedianPct: percentileNearestRank(shoulder, 50),
      elbowMedianPct: percentileNearestRank(elbow, 50),
      elbowP95Pct: percentileNearestRank(elbow, 95),
      wristMedianPct: percentileNearestRank(wrist, 50),
      wristP95Pct: percentileNearestRank(wrist, 95),
    }];
  }));
  return {
    classes,
    clampFrames,
    solverMedianMs: percentileNearestRank(sorted, 50),
    solverP95Ms: percentileNearestRank(sorted, 95),
    scenario,
  };
}

/** Residuals for an explicit frame list. Frames the replay did not compare stay in `missing`. */
export function residualsOnTimes(report: FitReplayReport, times: ReadonlySet<number>) {
  const combined = {
    rawFiltered: emptyChannel(),
    filteredSkeleton: emptyChannel(),
    rawSkeleton: emptyChannel(),
  };
  let used = 0;
  let missing = 0;
  for (const timeSec of times) {
    const frame = report.frames.find((item) => item.timeSec === timeSec);
    if (!frame?.compared || !frame.limbs) {
      missing += 1;
      continue;
    }
    used += 1;
    for (const channel of ["rawFiltered", "filteredSkeleton", "rawSkeleton"] as const) {
      for (const group of ["shoulder", "elbow", "wrist"] as const) {
        combined[channel][group].push(...frame.limbs[channel][group]);
      }
    }
  }
  return {
    used,
    missing,
    full: {
      rawFiltered: finish(combined.rawFiltered),
      filteredSkeleton: finish(combined.filteredSkeleton),
      rawSkeleton: finish(combined.rawSkeleton),
    },
  };
}
