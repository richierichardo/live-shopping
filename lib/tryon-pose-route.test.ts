import { describe, expect, it } from "vitest";
import {
  closePoseResources,
  MAIN_THREAD_INFERENCE_PATH,
  routeAfterWorkerAttempt,
  settlePoseTransfer,
  WORKER_INFERENCE_PATH,
} from "./tryon-pose-route";

function closer() {
  const calls: string[] = [];
  return {
    calls,
    bitmap: { close: () => calls.push("bitmap") },
    mask: { close: () => calls.push("mask") },
  };
}

describe("pose transfer lifecycle", () => {
  it("closes the bitmap and mask on success, error, and stop", () => {
    for (const outcome of ["done", "error", "stop"] as const) {
      const held = closer();
      expect(settlePoseTransfer(outcome, [held.bitmap, held.mask])).toBe(outcome);
      expect(held.calls).toEqual(["bitmap", "mask"]);
    }
  });

  it("still closes the remaining resource when one close throws", () => {
    const calls: string[] = [];
    closePoseResources([
      { close: () => { throw new Error("transferred"); } },
      { close: () => calls.push("mask") },
    ]);
    expect(calls).toEqual(["mask"]);
  });
});

describe("worker route", () => {
  it("keeps a failed worker off the live path and names the blocking fallback", () => {
    const route = routeAfterWorkerAttempt({
      started: false,
      delegate: null,
      reason: "worker failed to start",
    });
    expect(route.path).toBe(MAIN_THREAD_INFERENCE_PATH);
    expect(route.workerAlive).toBe(false);
    expect(route.reason).toBe("worker failed to start");
    expect(route.delegate).toBeNull();
  });

  it("records a GPU to CPU handoff without pretending the worker is stopped", () => {
    const route = routeAfterWorkerAttempt({
      started: true,
      delegate: "CPU",
      reason: "GPU delegate failed, using CPU",
    });
    expect(route.path).toBe(WORKER_INFERENCE_PATH);
    expect(route.workerAlive).toBe(true);
    expect(route.delegate).toBe("CPU");
    expect(route.reason).toBe("GPU delegate failed, using CPU");
  });
});
