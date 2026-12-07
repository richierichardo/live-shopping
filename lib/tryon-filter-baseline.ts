import type { MotionPattern } from "./tryon-filter";

/**
 * Measured on the shared synthetic fixture. Still deviation is the standard
 * deviation in pixels after 0.4 s, so the first sample is not counted as jitter.
 * The webcam on the INBook was not part of this measurement.
 */
export type FilterMeasurement = {
  pattern: MotionPattern;
  dtSeconds: number;
  /** Milliseconds from the step until the filter has moved 63 percent of the way. */
  settleMs: number;
  /** Peak absolute error in pixels after the direction reversal. */
  peakLagPx: number;
  /** Settled deviation of the still-plus-noise input, in pixels. */
  stillStdPx: number;
  /** Absolute error in pixels 50 ms after the fast step. */
  errorAt50Ms: number;
  /** Milliseconds from the reversal until the error is within 8 px. */
  tailMs: number;
};

/** EMA tau 0.08, then quaternion slerp tau 0.08 on the bone comparison below. */
export const FILTER_BEFORE: FilterMeasurement[] = [
  { pattern: "still", dtSeconds: 0.016, settleMs: 0, peakLagPx: 0, stillStdPx: 0.548, errorAt50Ms: 0, tailMs: 0 },
  { pattern: "still", dtSeconds: 0.05, settleMs: 0, peakLagPx: 0, stillStdPx: 1.357, errorAt50Ms: 0, tailMs: 0 },
  { pattern: "slow", dtSeconds: 0.016, settleMs: 72, peakLagPx: 0, stillStdPx: 0, errorAt50Ms: 0, tailMs: 0 },
  { pattern: "slow", dtSeconds: 0.05, settleMs: 50, peakLagPx: 0, stillStdPx: 0, errorAt50Ms: 0, tailMs: 0 },
  { pattern: "fast", dtSeconds: 0.016, settleMs: 72, peakLagPx: 0, stillStdPx: 0, errorAt50Ms: 71.893, tailMs: 0 },
  { pattern: "fast", dtSeconds: 0.05, settleMs: 50, peakLagPx: 0, stillStdPx: 0, errorAt50Ms: 45.841, tailMs: 0 },
  { pattern: "reverse", dtSeconds: 0.016, settleMs: 0, peakLagPx: 65.057, stillStdPx: 0, errorAt50Ms: 0, tailMs: 184 },
  { pattern: "reverse", dtSeconds: 0.05, settleMs: 0, peakLagPx: 42.532, stillStdPx: 0, errorAt50Ms: 0, tailMs: 150 },
];

/** Screen One Euro on the same fixture. Slow steps stay slower; the gates are still, fast, and reversal. */
export const FILTER_AFTER: FilterMeasurement[] = [
  { pattern: "still", dtSeconds: 0.016, settleMs: 0, peakLagPx: 0, stillStdPx: 0.352, errorAt50Ms: 0, tailMs: 0 },
  { pattern: "still", dtSeconds: 0.05, settleMs: 0, peakLagPx: 0, stillStdPx: 0.842, errorAt50Ms: 0, tailMs: 0 },
  { pattern: "slow", dtSeconds: 0.016, settleMs: 88, peakLagPx: 0, stillStdPx: 0, errorAt50Ms: 0, tailMs: 0 },
  { pattern: "slow", dtSeconds: 0.05, settleMs: 100, peakLagPx: 0, stillStdPx: 0, errorAt50Ms: 0, tailMs: 0 },
  { pattern: "fast", dtSeconds: 0.016, settleMs: 24, peakLagPx: 0, stillStdPx: 0, errorAt50Ms: 12.314, tailMs: 0 },
  { pattern: "fast", dtSeconds: 0.05, settleMs: 0, peakLagPx: 0, stillStdPx: 0, errorAt50Ms: 13.695, tailMs: 0 },
  { pattern: "reverse", dtSeconds: 0.016, settleMs: 0, peakLagPx: 52.592, stillStdPx: 0, errorAt50Ms: 0, tailMs: 104 },
  { pattern: "reverse", dtSeconds: 0.05, settleMs: 0, peakLagPx: 33.352, stillStdPx: 0, errorAt50Ms: 0, tailMs: 150 },
];

/**
 * Standard deviation of the actual wrist x, in garment-root units, on the still fixture
 * after 0.4 s. Direct is One Euro plus a quaternion snap. It is quieter at both deltas,
 * so the live path does not keep a quaternion slerp.
 */
// Re-pinned after 2B chain-reach projection in solveArmChain (still quieter than stacked slerp).
export const BONE_STILL_STD = [
  { dtSeconds: 0.016, baseline: 0.0021666561143367786, direct: 0.0018584110665029363 },
  { dtSeconds: 0.05, baseline: 0.008303365263806378, direct: 0.00444026099089978 },
] as const;

/** null snaps the solved quaternion. A number would be a shorter slerp, used only while the target changes. */
export const LIVE_QUATERNION_TAU: number | null = null;
