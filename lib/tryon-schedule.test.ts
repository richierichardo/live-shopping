import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cloneGarmentPose } from "./garment-3d";
import { claimDetect, createInferenceSchedule, finishDetect, poseAfterComplete } from "./tryon-schedule";

describe("raw pose copy", () => {
  it("keeps the raw screen and world points when the filtered pose is smoothed", () => {
    const raw = cloneGarmentPose({
      leftShoulder: { x: 10, y: 20, visibility: 0.9 },
      rightShoulder: { x: 110, y: 20, visibility: 0.9 },
      leftElbow: { x: 8, y: 70, visibility: 0.8 },
      rightElbow: { x: 112, y: 70, visibility: 0.8 },
      leftWrist: { x: 6, y: 120, visibility: 0.7 },
      rightWrist: { x: 114, y: 120, visibility: 0.7 },
      leftHip: { x: 30, y: 160, visibility: 0.8 },
      rightHip: { x: 90, y: 160, visibility: 0.8 },
      world: {
        leftShoulder: { x: -0.2, y: 0.4, z: -0.1, visibility: 0.9 },
        rightShoulder: { x: 0.2, y: 0.4, z: 0.1, visibility: 0.9 },
        leftElbow: { x: -0.3, y: 0.1, z: -0.2, visibility: 0.8 },
        rightElbow: { x: 0.3, y: 0.1, z: 0.2, visibility: 0.8 },
        leftWrist: { x: -0.4, y: -0.2, z: -0.3, visibility: 0.7 },
        rightWrist: { x: 0.4, y: -0.2, z: 0.3, visibility: 0.7 },
        leftHip: { x: -0.1, y: -0.4, z: 0, visibility: 0.8 },
        rightHip: { x: 0.1, y: -0.4, z: 0, visibility: 0.8 },
      },
    });
    raw.leftElbow.x = 40;
    raw.world.leftElbow.z = 0.5;
    const copy = cloneGarmentPose(raw);
    raw.leftElbow.x = 80;
    raw.world.leftElbow.z = -1;
    expect(copy.leftElbow.x).toBe(40);
    expect(copy.world.leftElbow.z).toBe(0.5);
  });
});

describe("inference schedule", () => {
  it("keeps only the latest waiting frame while one inference is running", () => {
    const schedule = createInferenceSchedule();
    expect(schedule.submit({ frameId: 1, mediaTimeSec: 0.1 })).toEqual({ status: "started", droppedFrameId: null });
    expect(schedule.submit({ frameId: 2, mediaTimeSec: 0.2 })).toEqual({ status: "queued", droppedFrameId: null });
    expect(schedule.submit({ frameId: 3, mediaTimeSec: 0.3 })).toEqual({ status: "queued", droppedFrameId: 2 });
    expect(schedule.complete({ sessionId: schedule.sessionId(), frameId: 1 })).toEqual({
      apply: true,
      next: { frameId: 3, mediaTimeSec: 0.3 },
    });
  });

  it("ignores an older frame after a newer frame was applied, and an old session after stop", () => {
    const schedule = createInferenceSchedule();
    schedule.submit({ frameId: 4, mediaTimeSec: 0.4 });
    expect(schedule.complete({ sessionId: 1, frameId: 4 }).apply).toBe(true);
    expect(schedule.complete({ sessionId: 1, frameId: 3 })).toEqual({ apply: false, next: null });

    schedule.submit({ frameId: 5, mediaTimeSec: 0.5 });
    const sessionBeforeStop = schedule.sessionId();
    schedule.stop();
    expect(schedule.sessionId()).toBe(sessionBeforeStop + 1);
    expect(schedule.complete({ sessionId: sessionBeforeStop, frameId: 5 })).toEqual({ apply: false, next: null });
    expect(schedule.submit({ frameId: 1, mediaTimeSec: 0 })).toEqual({ status: "started", droppedFrameId: null });
    expect(schedule.complete({ sessionId: sessionBeforeStop, frameId: 5 })).toEqual({ apply: false, next: null });
    expect(schedule.complete({ sessionId: schedule.sessionId(), frameId: 1 }).apply).toBe(true);
  });

  it("does not schedule the same media time twice", () => {
    const schedule = createInferenceSchedule();
    expect(schedule.submit({ frameId: 1, mediaTimeSec: 1.25 }).status).toBe("started");
    expect(schedule.submit({ frameId: 2, mediaTimeSec: 1.25 })).toEqual({ status: "ignored", droppedFrameId: null });
    schedule.complete({ sessionId: 1, frameId: 1 });
    expect(schedule.submit({ frameId: 3, mediaTimeSec: 1.25 })).toEqual({ status: "ignored", droppedFrameId: null });
  });
});

describe("one detect per render callback", () => {
  it("keeps the applied pose when the media time does not change", () => {
    const schedule = createInferenceSchedule();
    const first = claimDetect(schedule, { frameId: 1, mediaTimeSec: 0.1 }, null);
    expect(first.run?.frameId).toBe(1);
    const applied = finishDetect(schedule, { sessionId: schedule.sessionId(), frameId: 1 }, null);
    let pose = poseAfterComplete("none", applied.apply, "pose-1");
    const idle = claimDetect(schedule, null, null);
    expect(idle.run).toBeNull();
    pose = poseAfterComplete(pose, false, "other");
    expect(pose).toBe("pose-1");
  });

  it("defers a frame that arrives after the one detect in this callback", () => {
    const schedule = createInferenceSchedule();
    const first = claimDetect(schedule, { frameId: 1, mediaTimeSec: 0.1 }, null);
    expect(first.run?.frameId).toBe(1);
    const finished = finishDetect(
      schedule,
      { sessionId: schedule.sessionId(), frameId: 1 },
      { frameId: 2, mediaTimeSec: 0.2 },
    );
    expect(finished.apply).toBe(true);
    expect(finished.deferred).toEqual({ frameId: 2, mediaTimeSec: 0.2 });
    const sameCallback = claimDetect(schedule, null, null);
    expect(sameCallback.run).toBeNull();
    const nextCallback = claimDetect(schedule, null, finished.deferred);
    expect(nextCallback.run).toEqual({ frameId: 2, mediaTimeSec: 0.2 });
  });

  it("does not replace the applied pose for an old session or an older frame", () => {
    const schedule = createInferenceSchedule();
    claimDetect(schedule, { frameId: 4, mediaTimeSec: 0.4 }, null);
    const applied = finishDetect(schedule, { sessionId: 1, frameId: 4 }, null);
    let pose = poseAfterComplete("none", applied.apply, "pose-4");
    const stale = finishDetect(schedule, { sessionId: 1, frameId: 3 }, null);
    pose = poseAfterComplete(pose, stale.apply, "pose-3");
    expect(pose).toBe("pose-4");
    const session = schedule.sessionId();
    schedule.stop();
    const oldSession = finishDetect(schedule, { sessionId: session, frameId: 4 }, null);
    pose = poseAfterComplete(pose, oldSession.apply, "pose-old");
    expect(pose).toBe("pose-4");
    expect(oldSession.deferred).toBeNull();
  });
});

describe("overlay wiring", () => {
  it("draws the three colors and both gaps and schedules inference on the main thread", () => {
    const modal = readFileSync(new URL("../components/try-on-modal.tsx", import.meta.url), "utf8");
    expect(modal).toContain('"#7aa2ff"');
    expect(modal).toContain('"#6cf2d1"');
    expect(modal).toContain('"#ff7a59"');
    expect(modal).toContain('"#c4b5fd"');
    expect(modal).toContain('"#f2d56e"');
    expect(modal).toContain("raw–filtered");
    expect(modal).toContain("filtered–model");
    expect(modal).toContain("tryon-schedule");
    expect(modal).toContain("main-thread blocking");
    expect(modal).toContain("cloneGarmentPose");
    const stopStart = modal.indexOf("const stopCamera");
    const stop = modal.slice(stopStart, modal.indexOf("useEffect", stopStart));
    expect(stop.indexOf("scheduleRef.current.stop()")).toBeGreaterThan(-1);
    expect(stop.indexOf("scheduleRef.current.stop()")).toBeLessThan(stop.indexOf("landmarkerRef.current?.close()"));
  });
});
