import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";
import { closePoseResources } from "../lib/tryon-pose-route";

type Scope = {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

const scope = globalThis as unknown as Scope;

type Landmark = { x: number; y: number; z?: number; visibility?: number };
type MaskLike = { width: number; height: number; getAsFloat32Array: () => Float32Array; close?: () => void };

let landmarker: PoseLandmarker | null = null;

function plainLandmarks(rows: Landmark[][] | undefined): Landmark[] {
  return (rows?.[0] ?? []).map((point) => ({
    x: point.x,
    y: point.y,
    z: point.z,
    visibility: point.visibility,
  }));
}

function copyMask(mask: MaskLike | undefined) {
  if (!mask) return null;
  const values = new Float32Array(mask.getAsFloat32Array());
  return { width: mask.width, height: mask.height, values: values.buffer };
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "pose worker failed";
}

scope.onmessage = (event: MessageEvent) => {
  const data = event.data as {
    type?: string;
    wasmUrl?: string;
    modelUrl?: string;
    bitmap?: ImageBitmap;
    sessionId?: number;
    frameId?: number;
    mediaTimeSec?: number;
  };
  if (data.type === "init") {
    void (async () => {
      try {
        const fileset = await FilesetResolver.forVisionTasks(data.wasmUrl ?? "");
        const options = {
          runningMode: "IMAGE" as const,
          numPoses: 1,
          outputSegmentationMasks: true,
        };
        try {
          landmarker = await PoseLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: data.modelUrl ?? "", delegate: "GPU" },
            ...options,
          });
          scope.postMessage({ type: "ready", delegate: "GPU", reason: null });
        } catch {
          landmarker = await PoseLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: data.modelUrl ?? "", delegate: "CPU" },
            ...options,
          });
          scope.postMessage({ type: "ready", delegate: "CPU", reason: "GPU delegate failed, using CPU" });
        }
      } catch (error) {
        scope.postMessage({ type: "failed", reason: errorText(error) });
      }
    })();
    return;
  }
  if (data.type === "stop") {
    closePoseResources([landmarker]);
    landmarker = null;
    return;
  }
  if (data.type !== "detect" || !data.bitmap) return;
  const bitmap = data.bitmap;
  try {
    if (!landmarker) throw new Error("pose landmarker is not ready");
    const detectStarted = performance.now();
    const result = landmarker.detect(bitmap);
    const detectMs = performance.now() - detectStarted;
    const landmarks = plainLandmarks(result.landmarks as Landmark[][]);
    const worldLandmarks = plainLandmarks(result.worldLandmarks as Landmark[][]);
    let mask: { width: number; height: number; values: ArrayBuffer } | null = null;
    try {
      mask = copyMask(result.segmentationMasks?.[0] as MaskLike | undefined);
    } catch (error) {
      closePoseResources([bitmap, ...(result.segmentationMasks ?? [])]);
      try { result.close(); } catch { /* mask already closed */ }
      scope.postMessage({
        type: "mask-failed",
        sessionId: data.sessionId,
        frameId: data.frameId,
        mediaTimeSec: data.mediaTimeSec,
        reason: errorText(error),
      });
      return;
    }
    closePoseResources([bitmap, ...(result.segmentationMasks ?? [])]);
    try { result.close(); } catch { /* mask already closed */ }
    const transfer: Transferable[] = mask ? [mask.values] : [];
    scope.postMessage({
      type: "result",
      sessionId: data.sessionId,
      frameId: data.frameId,
      mediaTimeSec: data.mediaTimeSec,
      detectMs,
      landmarks,
      worldLandmarks,
      mask,
    }, transfer);
  } catch (error) {
    closePoseResources([bitmap]);
    scope.postMessage({
      type: "detect-failed",
      sessionId: data.sessionId,
      frameId: data.frameId,
      mediaTimeSec: data.mediaTimeSec,
      reason: errorText(error),
    });
  }
};
