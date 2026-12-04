import { dtAlpha } from "./tryon-track";

/** Landmark exponential copied from the live path before it was replaced. */
export const LANDMARK_TAU_SEC = 0.08;

export const SCREEN_ONE_EURO = { minCutoffHz: 1, beta: 0.01, dCutoffHz: 1 };
export const WORLD_XY_ONE_EURO = { minCutoffHz: 1, beta: 0.5, dCutoffHz: 1 };
export const WORLD_Z_ONE_EURO = { minCutoffHz: 1.7, beta: 0.3, dCutoffHz: 1 };

/** Rest time constant of the screen One Euro. A kept quaternion slerp must be shorter. */
export const SCREEN_POSITION_TAU_SEC = 1 / (2 * Math.PI * SCREEN_ONE_EURO.minCutoffHz);

/** Used only when a direct quaternion is still noisier than the stacked baseline. */
export const SHORT_QUATERNION_TAU_SEC = 0.04;

export type OneEuroParams = { minCutoffHz: number; beta: number; dCutoffHz: number };

export type OneEuroState = {
  ready: boolean;
  value: number;
  raw: number;
  dx: number;
  timeSec: number;
};

export type MotionPattern = "still" | "slow" | "fast" | "reverse";

export type SeriesMetrics = {
  pattern: MotionPattern;
  dtSeconds: number;
  settleMs: number;
  peakLagPx: number;
  stillStdPx: number;
  errorAt50Ms: number;
  tailMs: number;
};

export const FILTER_DELTAS_SEC = [0.016, 0.05] as const;
export const FILTER_PATTERNS: MotionPattern[] = ["still", "slow", "fast", "reverse"];

const STEP_AT_SEC = 0.2;
const REVERSE_AT_SEC = 0.6;
const SERIES_END_SEC = 1.4;
const SLOW_STEP_PX = 24;
const FAST_STEP_PX = 160;
const REVERSE_PX = 80;
const STILL_CENTER_PX = 100;
const TAIL_BAND_PX = 8;
/** Startup from the first sample is not still jitter. Deviation is measured after this. */
export const STILL_WARMUP_SEC = 0.4;

export function createOneEuroState(): OneEuroState {
  return { ready: false, value: 0, raw: 0, dx: 0, timeSec: 0 };
}

export function resetOneEuroState(state: OneEuroState) {
  state.ready = false;
  state.value = 0;
  state.raw = 0;
  state.dx = 0;
  state.timeSec = 0;
}

export function oneEuroAlpha(cutoffHz: number, dtSeconds: number) {
  const tau = 1 / (2 * Math.PI * Math.max(cutoffHz, 1e-4));
  return 1 / (1 + tau / Math.max(dtSeconds, 1e-6));
}

/**
 * One Euro on one scalar. The derivative is taken from the previous raw sample.
 * `reset` snaps memory, which is how a new session or a large jump starts clean.
 */
export function stepOneEuro(
  state: OneEuroState,
  sample: number,
  timeSec: number,
  params: OneEuroParams,
  reset = false,
) {
  const dt = timeSec - state.timeSec;
  if (!state.ready || reset) {
    state.ready = true;
    state.value = sample;
    state.raw = sample;
    state.dx = 0;
    state.timeSec = timeSec;
    return sample;
  }
  if (!Number.isFinite(dt) || dt <= 0) return state.value;
  const rawDx = (sample - state.raw) / dt;
  const dAlpha = oneEuroAlpha(params.dCutoffHz, dt);
  state.dx += (rawDx - state.dx) * dAlpha;
  const cutoff = params.minCutoffHz + params.beta * Math.abs(state.dx);
  const alpha = oneEuroAlpha(cutoff, dt);
  state.value += (sample - state.value) * alpha;
  state.raw = sample;
  state.timeSec = timeSec;
  return state.value;
}

/** The landmark exponential that was live: dtAlpha(dt, 0.08) times visibility. */
export function stepVisibilityEma(
  previous: number,
  sample: number,
  dtSeconds: number,
  visibility: number,
  tauSeconds = LANDMARK_TAU_SEC,
) {
  const alpha = dtAlpha(dtSeconds, tauSeconds) * Math.max(0.35, Math.min(1, visibility));
  return previous + (sample - previous) * alpha;
}

/** Deterministic still-pose noise, range -5..5 px, not a pure alternating square wave. */
export function stillNoisePx(index: number) {
  return ((index * 17) % 11) - 5;
}

export function motionSample(pattern: MotionPattern, timeSec: number, index: number) {
  if (pattern === "still") return STILL_CENTER_PX + stillNoisePx(index);
  if (pattern === "slow") return timeSec + 1e-9 >= STEP_AT_SEC ? SLOW_STEP_PX : 0;
  if (pattern === "fast") return timeSec + 1e-9 >= STEP_AT_SEC ? FAST_STEP_PX : 0;
  if (timeSec + 1e-9 < STEP_AT_SEC) return 0;
  if (timeSec + 1e-9 < REVERSE_AT_SEC) return REVERSE_PX;
  return 0;
}

export type ScalarFilter = {
  reset: () => void;
  step: (sample: number, timeSec: number) => number;
};

export function emaScalarFilter(visibility = 1): ScalarFilter {
  let previous: number | null = null;
  let lastTime: number | null = null;
  return {
    reset() {
      previous = null;
      lastTime = null;
    },
    step(sample, timeSec) {
      if (previous === null || lastTime === null) {
        previous = sample;
        lastTime = timeSec;
        return sample;
      }
      const next = stepVisibilityEma(previous, sample, timeSec - lastTime, visibility);
      previous = next;
      lastTime = timeSec;
      return next;
    },
  };
}

export function oneEuroScalarFilter(params: OneEuroParams = SCREEN_ONE_EURO): ScalarFilter {
  const state = createOneEuroState();
  return {
    reset() {
      resetOneEuroState(state);
    },
    step(sample, timeSec) {
      return stepOneEuro(state, sample, timeSec, params, false);
    },
  };
}

function standardDeviation(values: number[]) {
  if (values.length === 0) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

export function measureSeries(pattern: MotionPattern, dtSeconds: number, filter: ScalarFilter): SeriesMetrics {
  filter.reset();
  const rows: { t: number; x: number; y: number }[] = [];
  const count = Math.round(SERIES_END_SEC / dtSeconds);
  for (let index = 0; index <= count; index += 1) {
    const t = index * dtSeconds;
    const x = motionSample(pattern, t, index);
    rows.push({ t, x, y: filter.step(x, t) });
  }
  const afterStep = rows.filter((row) => row.t + 1e-9 >= STEP_AT_SEC);
  const target = pattern === "slow" ? SLOW_STEP_PX : pattern === "fast" ? FAST_STEP_PX : 0;
  const goal = target * 0.63;
  const settled = afterStep.find((row) => (target >= 0 ? row.y >= goal - 1e-6 : row.y <= goal + 1e-6));
  const settleMs = pattern === "slow" || pattern === "fast"
    ? settled
      ? (settled.t - STEP_AT_SEC) * 1000
      : Number.POSITIVE_INFINITY
    : 0;
  const afterReverse = rows.filter((row) => row.t + 1e-9 >= REVERSE_AT_SEC);
  const peakLagPx = pattern === "reverse"
    ? afterReverse.reduce((peak, row) => Math.max(peak, Math.abs(row.y - row.x)), 0)
    : 0;
  const stillErrors = rows.filter((row) => row.t + 1e-9 >= STILL_WARMUP_SEC).map((row) => row.y - STILL_CENTER_PX);
  const stillStdPx = pattern === "still" ? standardDeviation(stillErrors) : 0;
  const mark = rows.find((row) => row.t + 1e-9 >= STEP_AT_SEC + 0.05);
  const errorAt50Ms = pattern === "fast" && mark ? Math.abs(mark.y - mark.x) : 0;
  const recovered = afterReverse.find((row) => Math.abs(row.y - row.x) <= TAIL_BAND_PX);
  const tailMs = pattern === "reverse"
    ? recovered
      ? (recovered.t - REVERSE_AT_SEC) * 1000
      : (SERIES_END_SEC - REVERSE_AT_SEC) * 1000
    : 0;
  return { pattern, dtSeconds, settleMs, peakLagPx, stillStdPx, errorAt50Ms, tailMs };
}

export function roundMetric(value: number) {
  return Math.round(value * 1000) / 1000;
}

export type Point2 = { x: number; y: number };
export type Point3 = { x: number; y: number; z: number };

/** A discontinuity reset must match the new sample within this many accepted frames. */
export const RECOVERY_BLEND_FRAMES = 3;

export function shouldResetPoint(previous: Point2 | null, next: Point2, shoulderSpan: number) {
  if (!previous || !Number.isFinite(shoulderSpan) || shoulderSpan <= 1e-4) return false;
  const distance = Math.hypot(next.x - previous.x, next.y - previous.y);
  return distance > shoulderSpan * 0.5;
}

export function shouldResetWorld(previous: Point3 | null, next: Point3, shoulderSpan: number) {
  if (!previous || !Number.isFinite(shoulderSpan) || shoulderSpan <= 1e-4) return false;
  const distance = Math.hypot(next.x - previous.x, next.y - previous.y, next.z - previous.z);
  return distance > shoulderSpan * 0.5;
}

export type AxisPair = { x: OneEuroState; y: OneEuroState };
export type AxisTriple = { x: OneEuroState; y: OneEuroState; z: OneEuroState };

export function createAxisPair(): AxisPair {
  return { x: createOneEuroState(), y: createOneEuroState() };
}

export function createAxisTriple(): AxisTriple {
  return { x: createOneEuroState(), y: createOneEuroState(), z: createOneEuroState() };
}

export function resetAxisPair(pair: AxisPair) {
  resetOneEuroState(pair.x);
  resetOneEuroState(pair.y);
}

export function resetAxisTriple(triple: AxisTriple) {
  resetOneEuroState(triple.x);
  resetOneEuroState(triple.y);
  resetOneEuroState(triple.z);
}

export function filterScreenPoint(
  state: AxisPair,
  sample: Point2,
  timeSec: number,
  reset: boolean,
) {
  return {
    x: stepOneEuro(state.x, sample.x, timeSec, SCREEN_ONE_EURO, reset),
    y: stepOneEuro(state.y, sample.y, timeSec, SCREEN_ONE_EURO, reset),
  };
}

export function filterWorldPoint(
  state: AxisTriple,
  sample: Point3,
  timeSec: number,
  reset: boolean,
) {
  return {
    x: stepOneEuro(state.x, sample.x, timeSec, WORLD_XY_ONE_EURO, reset),
    y: stepOneEuro(state.y, sample.y, timeSec, WORLD_XY_ONE_EURO, reset),
    z: stepOneEuro(state.z, sample.z, timeSec, WORLD_Z_ONE_EURO, reset),
  };
}

/**
 * Direct quaternion stays when its still-bone deviation is no larger than the
 * stacked baseline. A shorter slerp is kept only when it is still worse.
 */
export function quaternionTauAfterBaseline(baselineBoneStd: number, directBoneStd: number) {
  if (directBoneStd > baselineBoneStd) return SHORT_QUATERNION_TAU_SEC;
  return null;
}

export const POSE_POINT_KEYS = [
  "leftShoulder",
  "rightShoulder",
  "leftElbow",
  "rightElbow",
  "leftWrist",
  "rightWrist",
  "leftHip",
  "rightHip",
] as const;

export const HEAD_POINT_KEYS = ["nose", "leftEar", "rightEar"] as const;

export type PosePointKey = (typeof POSE_POINT_KEYS)[number];
export type HeadPointKey = (typeof HEAD_POINT_KEYS)[number];

export type FilterablePoint = Point2 & { visibility?: number };
export type FilterableWorld = Point3 & { visibility?: number };

export type FilterablePose = {
  [key in PosePointKey]: FilterablePoint;
} & {
  world: { [key in PosePointKey]: FilterableWorld };
};

export type FilterableHead = {
  [key in HeadPointKey]: FilterablePoint;
};

export type LandmarkFilter = {
  screen: Record<PosePointKey, AxisPair>;
  world: Record<PosePointKey, AxisTriple>;
  head: Record<HeadPointKey, AxisPair>;
  lastScreen: Record<PosePointKey, Point2 | null>;
  lastWorld: Record<PosePointKey, Point3 | null>;
  lastHead: Record<HeadPointKey, Point2 | null>;
};

function emptyRecord<Key extends string, Value>(keys: readonly Key[], value: () => Value): Record<Key, Value> {
  return Object.fromEntries(keys.map((key) => [key, value()])) as Record<Key, Value>;
}

export function createLandmarkFilter(): LandmarkFilter {
  return {
    screen: emptyRecord(POSE_POINT_KEYS, createAxisPair),
    world: emptyRecord(POSE_POINT_KEYS, createAxisTriple),
    head: emptyRecord(HEAD_POINT_KEYS, createAxisPair),
    lastScreen: emptyRecord(POSE_POINT_KEYS, () => null),
    lastWorld: emptyRecord(POSE_POINT_KEYS, () => null),
    lastHead: emptyRecord(HEAD_POINT_KEYS, () => null),
  };
}

export function resetLandmarkFilter(filter: LandmarkFilter) {
  for (const key of POSE_POINT_KEYS) {
    resetAxisPair(filter.screen[key]);
    resetAxisTriple(filter.world[key]);
    filter.lastScreen[key] = null;
    filter.lastWorld[key] = null;
  }
  for (const key of HEAD_POINT_KEYS) {
    resetAxisPair(filter.head[key]);
    filter.lastHead[key] = null;
  }
}

/**
 * One Euro on an accepted pose. Held joints are left as copied and do not
 * become a new sample. Visibility is not an extra alpha.
 */
export function smoothAcceptedPose(
  filter: LandmarkFilter,
  pose: FilterablePose,
  head: FilterableHead | null,
  timeSec: number,
  held: readonly string[] = [],
) {
  const screenSpan = Math.hypot(
    pose.rightShoulder.x - pose.leftShoulder.x,
    pose.rightShoulder.y - pose.leftShoulder.y,
  );
  const worldSpan = Math.hypot(
    pose.world.rightShoulder.x - pose.world.leftShoulder.x,
    pose.world.rightShoulder.y - pose.world.leftShoulder.y,
    pose.world.rightShoulder.z - pose.world.leftShoulder.z,
  );
  for (const key of POSE_POINT_KEYS) {
    if (held.includes(key)) continue;
    const rawScreen = { x: pose[key].x, y: pose[key].y };
    const filteredScreen = filterScreenPoint(
      filter.screen[key],
      rawScreen,
      timeSec,
      shouldResetPoint(filter.lastScreen[key], rawScreen, screenSpan),
    );
    filter.lastScreen[key] = rawScreen;
    pose[key].x = filteredScreen.x;
    pose[key].y = filteredScreen.y;
    const rawWorld = { x: pose.world[key].x, y: pose.world[key].y, z: pose.world[key].z };
    const filteredWorld = filterWorldPoint(
      filter.world[key],
      rawWorld,
      timeSec,
      shouldResetWorld(filter.lastWorld[key], rawWorld, worldSpan),
    );
    filter.lastWorld[key] = rawWorld;
    pose.world[key].x = filteredWorld.x;
    pose.world[key].y = filteredWorld.y;
    pose.world[key].z = filteredWorld.z;
  }
  if (!head) return;
  for (const key of HEAD_POINT_KEYS) {
    const raw = { x: head[key].x, y: head[key].y };
    const filtered = filterScreenPoint(
      filter.head[key],
      raw,
      timeSec,
      shouldResetPoint(filter.lastHead[key], raw, screenSpan),
    );
    filter.lastHead[key] = raw;
    head[key].x = filtered.x;
    head[key].y = filtered.y;
  }
}
