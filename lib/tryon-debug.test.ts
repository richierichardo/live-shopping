import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  acceptsCalibrationSample,
  cameraLandmarksFromPose,
  createTryOnDebugMeter,
  emptyDebugSnapshot,
  formatConf,
  formatMs,
  isTryOnDebugQueryEnabled,
  jointConfidenceFromPose,
  measureStageMs,
  nextPoseAcceptedAt,
  noteAcceptedObservation,
  noteSourceFrame,
  observationAgeMs,
  snapshotFromMeter,
  sourceAgeMs,
  TimingWindow,
} from "./tryon-debug";

const samplePose = {
  leftShoulder: { x: 10, y: 20, visibility: 0.9 },
  rightShoulder: { x: 80, y: 22, visibility: 0.85 },
  leftElbow: { x: 8, y: 60, visibility: 0.7 },
  rightElbow: { x: 90, y: 62, visibility: 0.65 },
  leftWrist: { x: 6, y: 100, visibility: 0.5 },
  rightWrist: { x: 95, y: 102, visibility: 0.4 },
  leftHip: { x: 30, y: 140, visibility: 0.8 },
  rightHip: { x: 70, y: 142, visibility: 0.75 },
};

describe("tryon-debug", () => {
  it("builds joint confidence and camera landmarks from a synthetic pose", () => {
    const joints = jointConfidenceFromPose(samplePose);
    expect(joints.leftShoulder).toBeCloseTo(0.9);
    expect(joints.rightWrist).toBeCloseTo(0.4);

    const landmarks = cameraLandmarksFromPose(samplePose);
    expect(landmarks).toHaveLength(8);
    expect(landmarks[0]).toMatchObject({ label: "LS", kind: "camera", x: 10, y: 20 });
  });

  it("snapshots meter fields used by the debug panel", () => {
    const meter = createTryOnDebugMeter();
    meter.delegate = "GPU";
    meter.assetSource = "glb";
    meter.hideReason = "none";
    meter.inferenceMs.push(12);
    meter.compositeMs.push(4);
    meter.renderMs.push(6);
    meter.lastPoseAcceptedAt = 1000;
    meter.joints = jointConfidenceFromPose(samplePose);
    meter.cameraLandmarks = cameraLandmarksFromPose(samplePose);
    meter.modelJoints = [{ x: 1, y: 2, label: "chest", kind: "model" }];
    meter.torsoProjection = { status: "outside_supported_yaw", yaw: 0.7, rawYaw: 1.1, rawRoll: 0, roll: 0, scale: null };

    const snapshot = snapshotFromMeter(meter, 1100);
    expect(snapshot.delegate).toBe("GPU");
    expect(snapshot.assetSource).toBe("glb");
    expect(snapshot.hideReason).toBe("none");
    expect(snapshot.poseAgeMs).toBe(100);
    expect(snapshot.heldJointAges).toEqual([]);
    expect(snapshot.sourceAgeMs).toBe(-1);
    expect(snapshot.inferenceMs).toBeCloseTo(12);
    expect(snapshot.inferenceP95Ms).toBeCloseTo(12);
    expect(snapshot.cameraLandmarks).toHaveLength(8);
    expect(snapshot.modelJoints[0]?.label).toBe("chest");
    expect(snapshot.torsoProjection).toEqual(meter.torsoProjection);
    expect(snapshot.torsoProjection).not.toBe(meter.torsoProjection);
  });

  it("parses tryonDebug query and formats helpers", () => {
    expect(isTryOnDebugQueryEnabled("?tryonDebug=1")).toBe(true);
    expect(isTryOnDebugQueryEnabled("tryonDebug=true")).toBe(true);
    expect(isTryOnDebugQueryEnabled("?tryonDebug=0")).toBe(false);
    expect(formatMs(12.34)).toBe("12.3ms");
    expect(formatConf(0.42)).toBe("42%");
    expect(emptyDebugSnapshot().hideReason).toBe("inactive");
  });

  it("keeps pose age growing while a held frame stays out of calibration", () => {
    expect(nextPoseAcceptedAt(1000, 1800, "none")).toBe(1800);
    expect(nextPoseAcceptedAt(1000, 1800, "pose_held")).toBe(1000);
    expect(nextPoseAcceptedAt(1000, 1800, "low_confidence")).toBe(1000);
    expect(nextPoseAcceptedAt(1000, 1800, "calibration_failed")).toBe(1000);
    expect(acceptsCalibrationSample("none")).toBe(true);
    expect(acceptsCalibrationSample("pose_held")).toBe(false);
    expect(acceptsCalibrationSample("calibration_failed")).toBe(false);
    expect(acceptsCalibrationSample("low_confidence")).toBe(false);

    const meter = createTryOnDebugMeter();
    meter.hideReason = "pose_held";
    meter.jointObservedAt.leftElbow = 1000;
    meter.heldJoints = ["leftElbow"];
    const aged = snapshotFromMeter(meter, 2000);
    expect(aged.poseAgeMs).toBe(-1);
    expect(aged.heldJointAges).toEqual([{ label: "leftElbow", ageMs: 1000 }]);
    meter.lastPoseAcceptedAt = nextPoseAcceptedAt(1000, 1800, "pose_held");
    expect(snapshotFromMeter(meter, 1800).poseAgeMs).toBe(800);
    meter.lastPoseAcceptedAt = nextPoseAcceptedAt(meter.lastPoseAcceptedAt, 2600, "pose_held");
    expect(snapshotFromMeter(meter, 2600).poseAgeMs).toBe(1600);
  });

  it("keeps the source frame when media time repeats and advances it when media time changes", () => {
    const first = noteSourceFrame(null, 1.25, 1000);
    const repeat = noteSourceFrame(first, 1.25, 1400);
    expect(repeat).toBe(first);
    expect(repeat.frameId).toBe(1);
    expect(repeat.capturedAt).toBe(1000);
    expect(sourceAgeMs(repeat, 1400)).toBe(400);

    const next = noteSourceFrame(first, 1.28, 1500);
    expect(next.frameId).toBe(2);
    expect(next.capturedAt).toBe(1500);
    expect(next.mediaTimeSec).toBe(1.28);
    expect(sourceAgeMs(first, 1500)).toBe(500);
  });

  it("advances observation age only when a submitted frame is accepted", () => {
    const accepted = noteAcceptedObservation(null, 2000, true);
    expect(accepted).toBe(2000);
    expect(noteAcceptedObservation(accepted, 2600, false)).toBe(2000);
    expect(observationAgeMs(accepted, 2600)).toBe(600);

    const source = noteSourceFrame(null, 0.5, 1800);
    const rejectedSource = noteSourceFrame(source, 0.54, 2500);
    const stillAccepted = noteAcceptedObservation(accepted, 2500, false);
    expect(rejectedSource.frameId).toBe(2);
    expect(sourceAgeMs(rejectedSource, 2700)).toBe(200);
    expect(stillAccepted).toBe(2000);
    expect(observationAgeMs(stillAccepted, 2700)).toBe(700);

    const replaced = noteAcceptedObservation(stillAccepted, 3000, true);
    expect(replaced).toBe(3000);
    expect(observationAgeMs(replaced, 3000)).toBe(0);
  });

  it("reports nearest-rank median and p95 inside a bounded window", () => {
    const window = new TimingWindow(30);
    window.push(Number.NaN);
    window.push(Number.POSITIVE_INFINITY);
    expect(window.size()).toBe(0);
    expect(window.median()).toBe(0);
    expect(window.p95()).toBe(0);

    for (let value = 1; value <= 31; value += 1) window.push(value);
    expect(window.size()).toBe(30);
    expect(window.median()).toBe(16);
    expect(window.p95()).toBe(30);

    const solverMs = measureStageMs(10, 18);
    const rendererCallMs = measureStageMs(20, 21);
    expect(solverMs).toBe(8);
    expect(rendererCallMs).toBe(1);
    expect(solverMs).not.toBe(rendererCallMs);
  });

  it("times the renderer call apart from joint projection and the arm solver", () => {
    const source = readFileSync(new URL("./garment-3d.ts", import.meta.url), "utf8");
    const renderAt = source.indexOf("const renderStarted = performance.now();");
    const renderBlock = source.slice(renderAt, source.indexOf("hideReason = reason;", renderAt));
    expect(renderBlock).toContain("renderer.render(scene, camera)");
    expect(renderBlock).toContain("measureStageMs(renderStarted, performance.now())");
    expect(renderBlock).not.toContain("collectModelJoints");
    expect(renderBlock).not.toContain("solveSide");

    const solverAt = source.indexOf("const solverStarted = performance.now();");
    const solverBlock = source.slice(solverAt, source.indexOf("wristsReady = true;", solverAt));
    expect(solverBlock).toContain("solveSide(\"L\"");
    expect(solverBlock).toContain("measureStageMs(solverStarted, performance.now())");
    expect(solverBlock).toContain("solverRan = true");
    expect(solverBlock).not.toContain("renderer.render");
  });
});
