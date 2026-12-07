import { SCREEN_ONE_EURO, WORLD_XY_ONE_EURO, WORLD_Z_ONE_EURO } from "./tryon-filter";
import { CALIBRATION_MIN_SAMPLES, CALIBRATION_SHOULDER_VIS, CALIBRATION_WINDOW_MS, RATIO_MAX, RATIO_MIN } from "./tryon-calibration";
import { HIP_VIS_MIN, HOLD_LIMIT_MS, SHOULDER_VIS_MIN } from "./tryon-track";

/** Frozen inputs for the 2A limb-length baseline. Not an INBook benchmark. */
export const FIT_BASELINE_CONFIG = {
  commit: "68b0b2ff920ffef116d6671d5e1b26f94be16793",
  poseModel: "pose_landmarker_lite/float16/1",
  sdk: "@mediapipe/tasks-vision@1.2.2",
  wasm: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm",
  modelUrl: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
  stageWidth: 640,
  stageHeight: 480,
  crop: "cover",
  mirror: "once",
  fovDeg: 55,
  sampleStepSec: 0.1,
  stillSec: [6, 9] as const,
  display: {
    codedWidth: 1920,
    codedHeight: 1080,
    rotationDegrees: 270 as const,
    displayWidth: 1080,
    displayHeight: 1920,
  },
  filter: {
    screen: SCREEN_ONE_EURO,
    worldXy: WORLD_XY_ONE_EURO,
    worldZ: WORLD_Z_ONE_EURO,
    quaternionTau: null,
  },
  confidence: {
    calibrationShoulder: CALIBRATION_SHOULDER_VIS,
    hip: HIP_VIS_MIN,
    trackShoulder: SHOULDER_VIS_MIN,
    hideBelow: 0.18,
  },
  calibration: {
    minSamples: CALIBRATION_MIN_SAMPLES,
    windowMs: CALIBRATION_WINDOW_MS,
    ratioMin: RATIO_MIN,
    ratioMax: RATIO_MAX,
    reset: "locks after the window; further samples are ignored until reset",
  },
  holdLimitMs: HOLD_LIMIT_MS,
  skeleton: "procedural diagnostic bind in the node replay",
  extraction: {
    delegate: "GPU",
    runningMode: "IMAGE",
    playback: "1080x1920",
    samples: 369,
    durationSec: 36.857944,
  },
  reviewReference: {
    stage: "640x480",
    rateHz: 10,
    pipeline: "MediaPipe Pose Landmarker Lite via CPU/Python",
    shoulderPct: 1.5,
    elbowPct: [16, 18],
    wristPct: [33, 34],
    stillSec: [6, 9],
    stillElbowPct: [10, 13],
    stillWristPct: [23, 35],
    role: "reproduction reference, not a pass gate and not an INBook result",
  },
} as const;

export const FIT_LANDMARK_FILE = "public/fixtures/VID_20261204_114431.landmarks.json";
