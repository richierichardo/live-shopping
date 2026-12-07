import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { Garment3DRenderer } from "./garment-3d";
import { FIT_2A_ON_BASELINE, FIT_2B_ON_2A } from "./tryon-fit-comparison";
import { FIT_LANDMARK_SHA256, FIT_REPLAY_BASELINE } from "./tryon-fit-baseline";
import { FIT_BASELINE_CONFIG } from "./tryon-fit-config";
import { replayFrozenFit, residualsOnTimes, summarizeReplayTargets, type FitReplayOptions, type FrozenLandmarkFile, type FrozenPoseSample, type LandmarkTuple } from "./tryon-fit-replay";

vi.mock("three", async (original) => {
  const actual = await original<typeof import("three")>();
  return { ...actual, WebGLRenderer: class {
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    render(scene: THREE.Scene) { scene.updateMatrixWorld(true); }
    dispose() {}
  } };
});

vi.mock("./garment-mesh", async (original) => {
  const actual = await original<typeof import("./garment-mesh")>();
  const three = await import("three");
  return { ...actual, buildGarment: () => {
    const root = new three.Group();
    const built = actual.createSkeleton(root);
    return {
      root,
      bones: built.bones,
      skeleton: built.skeleton,
      meshes: [],
      textures: [],
      collar: new three.Mesh(new three.BufferGeometry(), new three.MeshStandardMaterial()),
    };
  } };
});

const LANDMARKS = new URL("../public/fixtures/VID_20261204_114431.landmarks.json", import.meta.url);

function blank(): LandmarkTuple[] {
  return Array.from({ length: 33 }, () => [0.5, 0.45, 0, 1] as LandmarkTuple);
}

function frontal(timeSec: number): FrozenPoseSample {
  const landmarks = blank();
  const world = blank();
  const put = (list: LandmarkTuple[], index: number, x: number, y: number, z: number) => {
    list[index] = [x, y, z, 1];
  };
  put(landmarks, 11, 0.62, 0.4, 0);
  put(landmarks, 12, 0.38, 0.4, 0);
  put(landmarks, 13, 0.68, 0.5, 0);
  put(landmarks, 14, 0.32, 0.5, 0);
  put(landmarks, 15, 0.7, 0.58, 0);
  put(landmarks, 16, 0.3, 0.58, 0);
  put(landmarks, 23, 0.58, 0.62, 0);
  put(landmarks, 24, 0.42, 0.62, 0);
  put(landmarks, 0, 0.5, 0.3, 0);
  put(landmarks, 7, 0.56, 0.32, 0);
  put(landmarks, 8, 0.44, 0.32, 0);
  put(world, 11, 0.18, 0, 0);
  put(world, 12, -0.18, 0, 0);
  put(world, 13, 0.28, -0.25, 0.02);
  put(world, 14, -0.28, -0.25, 0.02);
  put(world, 15, 0.32, -0.48, 0.04);
  put(world, 16, -0.32, -0.48, 0.04);
  put(world, 23, 0.1, -0.5, 0);
  put(world, 24, -0.1, -0.5, 0);
  return { timeSec, landmarks, world };
}

function clocked(file: FrozenLandmarkFile, renderer: Garment3DRenderer, options?: FitReplayOptions) {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  return replayFrozenFit(file, renderer, (mediaMs) => {
    now = mediaMs;
  }, options);
}

async function renderer() {
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  const { createGarment3DRenderer } = await import("./garment-3d");
  return createGarment3DRenderer({} as HTMLCanvasElement, { productName: "fit-baseline", color: "#171715" });
}

describe("frozen fit replay", () => {
  it("refuses a sideways display", async () => {
    const file: FrozenLandmarkFile = {
      version: 1,
      delegate: "CPU",
      displayWidth: 1920,
      displayHeight: 1080,
      durationSec: 0,
      sampleStepSec: 0.1,
      samples: [],
    };
    const view = await renderer();
    try {
      expect(() => clocked(file, view)).toThrow(/sideways/);
    } finally {
      view.dispose();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("keeps a rejected frame in coverage", async () => {
    const samples = [frontal(0), { timeSec: 0.1, landmarks: null, world: null }, frontal(0.2)];
    const file: FrozenLandmarkFile = {
      version: 1,
      delegate: "CPU",
      displayWidth: FIT_BASELINE_CONFIG.display.displayWidth,
      displayHeight: FIT_BASELINE_CONFIG.display.displayHeight,
      durationSec: 0.2,
      sampleStepSec: 0.1,
      samples,
    };
    const view = await renderer();
    try {
      const report = clocked(file, view);
      expect(report.coverage.sampled).toBe(3);
      expect(report.coverage.rejected + report.coverage.compared).toBe(3);
      expect(report.frames).toHaveLength(3);
      expect(report.frames[1]).toMatchObject({ timeSec: 0.1, compared: false, reason: "no_landmarks" });
      expect(report.coverage.reasons.no_landmarks).toBe(1);
    } finally {
      view.dispose();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("repeats the frozen VID_20261204 residuals", async () => {
    const bytes = readFileSync(fileURLToPath(LANDMARKS));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(FIT_LANDMARK_SHA256);
    const file = JSON.parse(bytes.toString("utf8")) as FrozenLandmarkFile;
    expect(file.displayWidth).toBe(1080);
    expect(file.displayHeight).toBe(1920);
    expect(file.sampleStepSec).toBe(0.1);
    const firstView = await renderer();
    const secondView = await renderer();
    try {
      const first = clocked(file, firstView);
      const second = clocked(file, secondView);
      expect(second).toEqual(first);
      expect({
        delegate: file.delegate,
        coverage: first.coverage,
        stillCoverage: first.stillCoverage,
        full: first.full,
        still: first.still,
      }).toEqual(FIT_REPLAY_BASELINE);
      expect(first.coverage.sampled).toBe(file.samples.length);
      expect(first.coverage.rejected + first.coverage.compared).toBe(first.coverage.sampled);
      expect(first.frames).toHaveLength(file.samples.length);
      expect(first.coverage.compared).toBeGreaterThan(0);
      const stillFrames = file.samples.filter((sample) => sample.timeSec >= 6 && sample.timeSec <= 9);
      expect(first.stillCoverage.sampled).toBe(stillFrames.length);
      expect(first.stillCoverage.rejected + first.stillCoverage.compared).toBe(first.stillCoverage.sampled);
      if (first.stillCoverage.compared > 0) {
        expect(first.still.filteredSkeleton.elbow.samples).toBeGreaterThan(0);
      }
    } finally {
      firstView.dispose();
      secondView.dispose();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("measures the shoulder formula on the baseline compared frames", async () => {
    const file = JSON.parse(readFileSync(fileURLToPath(LANDMARKS), "utf8")) as FrozenLandmarkFile;
    const torsoView = await renderer();
    const shoulderView = await renderer();
    try {
      const torso = clocked(file, torsoView, { reference: "torso", segmentGate: false });
      const shoulder = clocked(file, shoulderView, { reference: "shoulder", segmentGate: true });
      expect({
        delegate: file.delegate,
        coverage: torso.coverage,
        stillCoverage: torso.stillCoverage,
        full: torso.full,
        still: torso.still,
      }).toEqual(FIT_REPLAY_BASELINE);
      const times = new Set(torso.frames.filter((frame) => frame.compared).map((frame) => frame.timeSec));
      const same = residualsOnTimes(shoulder, times);
      const stillTimes = new Set([...times].filter((timeSec) => timeSec >= 6 && timeSec <= 9));
      const stillSame = residualsOnTimes(shoulder, stillTimes);
      expect(same.used + same.missing).toBe(times.size);
      expect(torso.coverage.sampled).toBe(shoulder.coverage.sampled);
      expect(torso.coverage.rejected + torso.coverage.compared).toBe(torso.coverage.sampled);
      expect(shoulder.coverage.rejected + shoulder.coverage.compared).toBe(shoulder.coverage.sampled);
      expect({
        sampled: shoulder.coverage.sampled,
        compared: shoulder.coverage.compared,
        rejected: shoulder.coverage.rejected,
        sharedUsed: same.used,
        sharedMissing: same.missing,
        stillUsed: stillSame.used,
        stillMissing: stillSame.missing,
        filteredSkeleton: same.full.filteredSkeleton,
        stillFilteredSkeleton: stillSame.full.filteredSkeleton,
      }).toEqual(FIT_2A_ON_BASELINE);
    } finally {
      torsoView.dispose();
      shoulderView.dispose();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("keeps the shoulder residuals after classifying the same video frames", async () => {
    const file = JSON.parse(readFileSync(fileURLToPath(LANDMARKS), "utf8")) as FrozenLandmarkFile;
    const view = await renderer();
    try {
      const shoulder = clocked(file, view, { reference: "shoulder", segmentGate: true });
      const times = new Set(shoulder.frames.filter((frame) => frame.compared).map((frame) => frame.timeSec));
      const same = residualsOnTimes(shoulder, times);
      expect(shoulder.coverage.sampled).toBe(FIT_2A_ON_BASELINE.sampled);
      expect(shoulder.coverage.compared).toBe(FIT_2A_ON_BASELINE.compared);
      expect(same.missing).toBe(0);
      const stillTimes = new Set([...times].filter((timeSec) => timeSec >= 6 && timeSec <= 9));
      const stillSame = residualsOnTimes(shoulder, stillTimes);
      expect(same.full.filteredSkeleton).toEqual(FIT_2A_ON_BASELINE.filteredSkeleton);
      expect(stillSame.full.filteredSkeleton).toEqual(FIT_2A_ON_BASELINE.stillFilteredSkeleton);
      expect(summarizeReplayTargets(shoulder)).toEqual(FIT_2B_ON_2A);
    } finally {
      view.dispose();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
