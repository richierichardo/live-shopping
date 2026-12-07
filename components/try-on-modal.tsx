"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Product } from "@/lib/catalog";
import { cloneGarmentPose, type Garment3DRenderer, type GarmentPose, type PoseUpdateOptions, type ScreenPoint, type WorldPoint } from "@/lib/garment-3d";
import { resolveTryOnAsset, type TryOnResolved } from "@/lib/tryon-asset";
import { confidenceToOpacity } from "@/lib/tryon-body";
import {
  createProportionCalibrator,
  formatCalibrationStatus,
  proportionSampleFromPose,
  type ProportionRatios,
  type ProportionSample,
  IDENTITY_RATIOS,
} from "@/lib/tryon-calibration";
import {
  acceptsFreshCalibration,
  createTrackMemory,
  dtAlpha,
  emptyJointObservedAt,
  stepTracking,
  type HeldJoint,
  type TrackMemory,
  type TrackingState,
} from "@/lib/tryon-track";
import { createLandmarkFilter, resetLandmarkFilter, smoothAcceptedPose, type LandmarkFilter } from "@/lib/tryon-filter";
import { filterLayerResiduals } from "@/lib/arm-solver";
import { formatArmTargetLabel } from "@/lib/tryon-fit-target";
import { closePoseResources, MAIN_THREAD_INFERENCE_PATH, routeAfterWorkerAttempt } from "@/lib/tryon-pose-route";
import { createPoseWorker } from "@/lib/tryon-pose-worker";
import { claimDetect, createInferenceSchedule, finishDetect, type ScheduledFrame } from "@/lib/tryon-schedule";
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
  noteAcceptedObservation,
  noteSourceFrame,
  rawLandmarkIsFresh,
  snapshotFromMeter,
  type TryOnDebugSnapshot,
  type TryOnDelegate,
} from "@/lib/tryon-debug";
import {
  drawMirroredCover,
  fixtureUrlForSource,
  normalizedToMirroredStage,
  type TryOnVideoSource,
} from "@/lib/tryon-coords";
import { drawHandsMask, drawHeadMask, type HeadPoints } from "@/lib/tryon-mask";

/** Camera constraints — keep in sync with privacy tests (local only, no frame upload). */
export const TRYON_CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
  audio: false,
};

type Status = "intro" | "starting" | "active" | "camera-error" | "tracking-error";
type Landmark = { x: number; y: number; z?: number; visibility?: number };
type PoseResult = { landmarks?: Landmark[][]; worldLandmarks?: Landmark[][]; segmentationMasks?: SegmentationMask[] };
type SegmentationMask = {
  canvas?: HTMLCanvasElement | OffscreenCanvas;
  width: number;
  height: number;
  getAsFloat32Array: () => Float32Array;
  close?: () => void;
};
type PoseLandmarker = { detectForVideo: (video: HTMLVideoElement, timestamp: number) => PoseResult; close: () => void };
type GarmentRenderer = Garment3DRenderer;

const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm";
const JOINTS = { leftShoulder: 11, rightShoulder: 12, leftElbow: 13, rightElbow: 14, leftWrist: 15, rightWrist: 16, leftHip: 23, rightHip: 24 } as const;
const HEAD_JOINTS = { nose: 0, leftEar: 7, rightEar: 8 } as const;
const pointKeys = Object.keys(JOINTS) as (keyof typeof JOINTS)[];
const CLAIM_NOTE = "Live 3D garment preview only — not a size recommendation, not a fitting-room replacement, and not photoreal clothing swap.";
const DEBUG_UI_INTERVAL_MS = 200;

function maskCanvas(mask: SegmentationMask, canvas: HTMLCanvasElement) {
  if (mask.canvas) return mask.canvas;
  const context = canvas.getContext("2d");
  if (!context) return null;
  canvas.width = mask.width;
  canvas.height = mask.height;
  const values = mask.getAsFloat32Array();
  const image = context.createImageData(mask.width, mask.height);
  for (let i = 0; i < values.length; i += 1) {
    const alpha = Math.round(Math.max(0, Math.min(1, values[i])) * 255);
    const offset = i * 4;
    image.data[offset] = 255;
    image.data[offset + 1] = 255;
    image.data[offset + 2] = 255;
    image.data[offset + 3] = alpha;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

export function TryOnModal({ product, onClose }: { product: Product; onClose: () => void }) {
  const [status, setStatus] = useState<Status>("intro");
  const [statusText, setStatusText] = useState("Rotate the 3D model before starting the camera.");
  const [fps, setFps] = useState(0);
  const [showPoseOverlay, setShowPoseOverlay] = useState(false);
  const [debugPanelOpen, setDebugPanelOpen] = useState(false);
  const [skeletonOnly, setSkeletonOnly] = useState(false);
  const [videoSource, setVideoSource] = useState<TryOnVideoSource>("live");
  const [debugSnapshot, setDebugSnapshot] = useState<TryOnDebugSnapshot>(() => emptyDebugSnapshot());
  const [poseLost, setPoseLost] = useState(true);
  const [modelError, setModelError] = useState(false);
  const [assetFallbackBanner, setAssetFallbackBanner] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const garmentCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const maskScratchRef = useRef<HTMLCanvasElement | null>(null);
  const zoneMaskRef = useRef<HTMLCanvasElement | null>(null);
  const tryOnAssetRef = useRef<TryOnResolved>(resolveTryOnAsset(product));
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const garmentRendererRef = useRef<GarmentRenderer | null>(null);
  const smoothedPoseRef = useRef<GarmentPose | null>(null);
  const rawPoseRef = useRef<GarmentPose | null>(null);
  const smoothedHeadRef = useRef<HeadPoints | null>(null);
  const frameRef = useRef<number | null>(null);
  const lastTimeRef = useRef(0);
  const fpsCountRef = useRef({ frames: 0, start: 0 });
  const lastFpsRef = useRef(30);
  const poseConfidenceRef = useRef(0);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const debugMeterRef = useRef(createTryOnDebugMeter());
  const scheduleRef = useRef(createInferenceSchedule());
  const deferredRef = useRef<ScheduledFrame | null>(null);
  const appliedFrameIdRef = useRef(0);
  const awaitingAcceptRef = useRef(false);
  const personMaskRef = useRef<HTMLCanvasElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const workerAliveRef = useRef(false);
  const workerBusyRef = useRef(false);
  const inFlightRef = useRef<ScheduledFrame | null>(null);
  const onWorkerMessageRef = useRef<(event: MessageEvent) => void>(() => {});
  const lastDebugUiAtRef = useRef(0);
  const calibratorRef = useRef(createProportionCalibrator());
  const trackMemoryRef = useRef<TrackMemory>(createTrackMemory());
  const trackingStateRef = useRef<TrackingState>("acquiring");
  const heldJointsRef = useRef<HeldJoint[]>([]);
  const ratiosRef = useRef<ProportionRatios>({ ...IDENTITY_RATIOS });
  const lastSmoothAtRef = useRef(0);
  const landmarkFilterRef = useRef<LandmarkFilter>(createLandmarkFilter());
  const lastRenderAtRef = useRef(0);
  const pendingCalibrationRef = useRef<ProportionSample | null>(null);
  const pendingCalibrationRejectRef = useRef<string[] | null>(null);
  const showPoseOverlayRef = useRef(showPoseOverlay);
  const debugPanelOpenRef = useRef(debugPanelOpen);
  const skeletonOnlyRef = useRef(skeletonOnly);
  const videoSourceRef = useRef(videoSource);
  showPoseOverlayRef.current = showPoseOverlay;
  debugPanelOpenRef.current = debugPanelOpen;
  skeletonOnlyRef.current = skeletonOnly;
  videoSourceRef.current = videoSource;
  debugMeterRef.current.skeletonOnly = skeletonOnly;
  debugMeterRef.current.videoSource = videoSource;

  const qualityTier = (width: number) => {
    const narrow = width < 520 || (typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches);
    const highDpr = typeof window !== "undefined" && (window.devicePixelRatio || 1) > 2;
    const lowFps = lastFpsRef.current > 0 && lastFpsRef.current < 18;
    const low = narrow || highDpr || lowFps;
    return {
      dpr: low ? 1 : Math.min(window.devicePixelRatio || 1, 1.5),
    };
  };

  const applyLayerOpacity = (opacity: number) => {
    const value = String(Math.max(0, Math.min(1, opacity)));
    garmentCanvasRef.current?.style.setProperty("opacity", value);
  };

  tryOnAssetRef.current = resolveTryOnAsset(product);

  const stopCamera = useCallback(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    scheduleRef.current.stop();
    deferredRef.current = null;
    awaitingAcceptRef.current = false;
    appliedFrameIdRef.current = 0;
    personMaskRef.current = null;
    workerBusyRef.current = false;
    inFlightRef.current = null;
    workerAliveRef.current = false;
    const worker = workerRef.current;
    workerRef.current = null;
    try { worker?.postMessage({ type: "stop" }); } catch { /* worker already stopped */ }
    worker?.terminate();
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
    smoothedPoseRef.current = null;
    rawPoseRef.current = null;
    smoothedHeadRef.current = null;
    calibratorRef.current.reset();
    trackMemoryRef.current = createTrackMemory();
    trackingStateRef.current = "acquiring";
    debugMeterRef.current.heldJoints = [];
    debugMeterRef.current.jointObservedAt = emptyJointObservedAt();
    ratiosRef.current = { ...IDENTITY_RATIOS };
    lastSmoothAtRef.current = 0;
    resetLandmarkFilter(landmarkFilterRef.current);
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute("src");
      videoRef.current.srcObject = null;
      videoRef.current.load();
    }
    for (const canvas of [overlayCanvasRef.current]) {
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    const garment = garmentCanvasRef.current;
    if (garment) garment.style.removeProperty("opacity");
    garmentRendererRef.current?.setHideGarment(false);
    poseConfidenceRef.current = 0;
    debugMeterRef.current.sourceFrame = null;
    debugMeterRef.current.lastPoseAcceptedAt = null;
    debugMeterRef.current.rawLandmarks = [];
    debugMeterRef.current.torsoProjection = null;
    debugMeterRef.current.filterResiduals = [];
    lastTimeRef.current = -1;
    const renderer = garmentRendererRef.current;
    const bounds = stageRef.current?.getBoundingClientRect();
    if (renderer && bounds) renderer.inspect(bounds.width, bounds.height);
  }, []);

  useEffect(() => {
    let mounted = true;
    const canvas = garmentCanvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    let renderer: GarmentRenderer | null = null;
    import("@/lib/garment-3d").then(async ({ createGarment3DRenderer }) => {
      if (!mounted) return;
      try {
        const asset = resolveTryOnAsset(product);
        tryOnAssetRef.current = asset;
        renderer = await createGarment3DRenderer(canvas, {
          productName: product.name,
          color: product.colors[0]?.hex ?? "#171715",
          glbUrl: asset.glb,
          sleeveLength: asset.sleeveLength,
          anchors: asset.anchors,
        });
        if (!mounted) {
          renderer.dispose();
          return;
        }
        garmentRendererRef.current = renderer;
        const assetInfo = renderer.getAssetInfo();
        debugMeterRef.current.assetSource = assetInfo.source;
        debugMeterRef.current.assetFallbackReason = assetInfo.fallbackReason;
        if (assetInfo.source === "procedural" && asset.glb) {
          setAssetFallbackBanner(
            assetInfo.fallbackReason
              ? `GLB failed — procedural fallback (${assetInfo.fallbackReason})`
              : "GLB failed — procedural fallback",
          );
        } else {
          setAssetFallbackBanner(null);
        }
        renderer.setSkeletonOnly(skeletonOnlyRef.current);
        const bounds = stage.getBoundingClientRect();
        renderer.inspect(bounds.width, bounds.height);
      } catch {
        if (mounted) {
          setModelError(true);
          setStatusText("The local 3D model could not be rendered in this browser.");
        }
      }
    }).catch(() => {
      if (mounted) setModelError(true);
    });
    const observer = new ResizeObserver(() => {
      const bounds = stage.getBoundingClientRect();
      if (status === "active") renderer?.updatePose(smoothedPoseRef.current, bounds.width, bounds.height);
      else renderer?.inspect(bounds.width, bounds.height);
    });
    observer.observe(stage);
    return () => {
      mounted = false;
      observer.disconnect();
      stopCamera();
      renderer?.dispose();
      garmentRendererRef.current = null;
    };
    // Initialize one renderer per modal/product. Status is intentionally not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product, stopCamera]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (isTryOnDebugQueryEnabled(window.location.search)) {
      setDebugPanelOpen(true);
      setShowPoseOverlay(true);
    }
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key === "d" || event.key === "D") {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
        event.preventDefault();
        setDebugPanelOpen((open) => {
          const next = !open;
          if (next) setShowPoseOverlay(true);
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    garmentRendererRef.current?.setSkeletonOnly(skeletonOnly);
  }, [skeletonOnly]);

  /**
   * MediaPipe landmarks are in unmirrored camera space; the video element is CSS-mirrored.
   * Convert once into selfie-mirrored screen pixels for garment + occlusion.
   */
  const mapPose = (landmarks: Landmark[], world: Landmark[], width: number, height: number, video: HTMLVideoElement): { pose: GarmentPose; head: HeadPoints } => {
    const screen: Partial<Record<keyof typeof JOINTS, ScreenPoint>> = {};
    const worldPoints: Partial<Record<keyof typeof JOINTS, WorldPoint>> = {};
    const mapScreen = (landmark: Landmark) =>
      normalizedToMirroredStage(landmark, video.videoWidth, video.videoHeight, width, height);
    for (const key of pointKeys) {
      const index = JOINTS[key];
      const landmark = landmarks[index];
      const worldPoint = world[index] ?? landmark;
      screen[key] = mapScreen(landmark);
      worldPoints[key] = {
        x: -(worldPoint.x ?? 0),
        y: worldPoint.y ?? 0,
        z: worldPoint.z ?? 0,
        visibility: worldPoint.visibility,
      };
    }
    const head: HeadPoints = {
      nose: mapScreen(landmarks[HEAD_JOINTS.nose] ?? landmarks[0]),
      leftEar: mapScreen(landmarks[HEAD_JOINTS.leftEar] ?? landmarks[0]),
      rightEar: mapScreen(landmarks[HEAD_JOINTS.rightEar] ?? landmarks[0]),
    };
    return {
      pose: {
        leftShoulder: screen.leftShoulder!, rightShoulder: screen.rightShoulder!,
        leftElbow: screen.leftElbow!, rightElbow: screen.rightElbow!,
        leftWrist: screen.leftWrist!, rightWrist: screen.rightWrist!,
        leftHip: screen.leftHip!, rightHip: screen.rightHip!,
        world: {
          leftShoulder: worldPoints.leftShoulder!, rightShoulder: worldPoints.rightShoulder!,
          leftElbow: worldPoints.leftElbow!, rightElbow: worldPoints.rightElbow!,
          leftWrist: worldPoints.leftWrist!, rightWrist: worldPoints.rightWrist!,
          leftHip: worldPoints.leftHip!, rightHip: worldPoints.rightHip!,
        },
      },
      head,
    };
  };

  const syncCanvasSize = (canvas: HTMLCanvasElement, width: number, height: number, dpr: number) => {
    const nextW = Math.round(width * dpr);
    const nextH = Math.round(height * dpr);
    if (canvas.width !== nextW || canvas.height !== nextH) {
      canvas.width = nextW;
      canvas.height = nextH;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
  };

  const publishDebugSnapshot = (now = performance.now()) => {
    if (now - lastDebugUiAtRef.current < DEBUG_UI_INTERVAL_MS) return;
    lastDebugUiAtRef.current = now;
    setDebugSnapshot(snapshotFromMeter(debugMeterRef.current, now));
  };

  const paintModelSkeletonOverlay = (width: number, height: number) => {
    const overlay = overlayCanvasRef.current;
    const overCtx = overlay?.getContext("2d");
    const debugFrame = garmentRendererRef.current?.getDebugFrame();
    const modelJoints = debugFrame?.modelJoints ?? [];
    if (!overlay || !overCtx) return;
    const quality = qualityTier(width);
    syncCanvasSize(overlay, width, height, quality.dpr);
    overCtx.setTransform(quality.dpr, 0, 0, quality.dpr, 0, 0);
    if (modelJoints.length > 0) {
      overCtx.strokeStyle = "#ff7a59";
      overCtx.fillStyle = "#ff7a59";
      overCtx.lineWidth = 1.5;
      const byLabel = new Map(modelJoints.map((joint) => [joint.label, joint]));
      const modelPairs: [string, string][] = [
        ["shoulder.L", "upper_arm.L"], ["upper_arm.L", "forearm.L"], ["forearm.L", "wrist.L"],
        ["shoulder.R", "upper_arm.R"], ["upper_arm.R", "forearm.R"], ["forearm.R", "wrist.R"],
        ["shoulder.L", "shoulder.R"], ["pelvis", "spine"], ["spine", "chest"], ["chest", "neck"],
      ];
      for (const [aName, bName] of modelPairs) {
        const a = byLabel.get(aName);
        const b = byLabel.get(bName);
        if (!a || !b) continue;
        overCtx.beginPath();
        overCtx.moveTo(a.x, a.y);
        overCtx.lineTo(b.x, b.y);
        overCtx.stroke();
      }
      for (const joint of modelJoints) {
        overCtx.beginPath();
        overCtx.arc(joint.x, joint.y, 3.5, 0, Math.PI * 2);
        overCtx.fill();
      }
    }
    const residuals = debugFrame?.anchorResiduals ?? [];
    if (residuals.length > 0) {
      overCtx.strokeStyle = "#f2d56e";
      overCtx.fillStyle = "#f2d56e";
      overCtx.lineWidth = 1;
      overCtx.font = "700 9px Arial";
      for (const residual of residuals) {
        overCtx.beginPath();
        overCtx.moveTo(residual.cameraX, residual.cameraY);
        overCtx.lineTo(residual.modelX, residual.modelY);
        overCtx.stroke();
        overCtx.fillText(
          `${residual.label} ${residual.errorPx.toFixed(0)}px ${residual.errorPct.toFixed(0)}%`,
          residual.modelX + 6,
          residual.modelY - 6,
        );
      }
    }
  };

  const drawComposite = (pose: GarmentPose | null, head: HeadPoints | null, width: number, height: number, video: HTMLVideoElement, confidence: number) => {
    const compositeStarted = performance.now();
    const overlay = overlayCanvasRef.current;
    const overCtx = overlay?.getContext("2d");
    if (!overlay || !overCtx) return;

    const quality = qualityTier(width);
    const dpr = quality.dpr;
    syncCanvasSize(overlay, width, height, dpr);
    overCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    overCtx.clearRect(0, 0, width, height);

    const layerOpacity = confidenceToOpacity(confidence);
    applyLayerOpacity(layerOpacity);

    if (!pose || layerOpacity < 0.04) {
      if (pose) {
        paintRawLandmarks(overCtx, rawPoseRef.current, heldJointsRef.current);
        paintFilterGap(overCtx, rawPoseRef.current, pose);
        paintCameraLandmarks(overCtx, pose, confidence);
      }
      debugMeterRef.current.compositeMs.push(performance.now() - compositeStarted);
      return;
    }

    const personMask = personMaskRef.current;

    // Head and hands from the live video sit in front of the single 3D garment.
    const zone = zoneMaskRef.current ?? document.createElement("canvas");
    zoneMaskRef.current = zone;
    const zoneCtx = zone.getContext("2d");
    if (zoneCtx) {
      syncCanvasSize(zone, width, height, 1);
      zoneCtx.setTransform(1, 0, 0, 1, 0, 0);
      zoneCtx.clearRect(0, 0, width, height);
      zoneCtx.fillStyle = "#fff";
      zoneCtx.strokeStyle = "#fff";
      if (head) drawHeadMask(zoneCtx, head, width, height);
      drawHandsMask(zoneCtx, pose, width);
    }
    overCtx.save();
    drawMirroredCover(overCtx, video, video.videoWidth, video.videoHeight, width, height);
    if (personMask) {
      overCtx.globalCompositeOperation = "destination-in";
      drawMirroredCover(overCtx, personMask, personMask.width, personMask.height, width, height);
    }
    overCtx.globalCompositeOperation = "destination-in";
    overCtx.drawImage(zone, 0, 0, width, height);
    overCtx.restore();

    paintRawLandmarks(overCtx, rawPoseRef.current, heldJointsRef.current);
    paintFilterGap(overCtx, rawPoseRef.current, pose);
    paintCameraLandmarks(overCtx, pose, confidence);
    debugMeterRef.current.compositeMs.push(performance.now() - compositeStarted);
  };

  const paintRawLandmarks = (overCtx: CanvasRenderingContext2D, pose: GarmentPose | null, heldJoints: HeldJoint[]) => {
    if (!pose) return;
    const held = new Set(heldJoints);
    overCtx.lineWidth = 1.5;
    overCtx.strokeStyle = "#7aa2ff";
    overCtx.fillStyle = "#7aa2ff";
    for (const key of pointKeys) {
      const point = pose[key];
      const isHeld = held.has(key);
      overCtx.beginPath();
      overCtx.arc(point.x, point.y, rawLandmarkIsFresh(isHeld) ? 3 : 6, 0, Math.PI * 2);
      if (rawLandmarkIsFresh(isHeld)) overCtx.fill();
      else overCtx.stroke();
    }
  };

  const paintFilterGap = (
    overCtx: CanvasRenderingContext2D,
    raw: GarmentPose | null,
    filtered: GarmentPose | null,
  ) => {
    if (!raw || !filtered) return;
    overCtx.strokeStyle = "#c4b5fd";
    overCtx.lineWidth = 1;
    for (const key of pointKeys) {
      overCtx.beginPath();
      overCtx.moveTo(raw[key].x, raw[key].y);
      overCtx.lineTo(filtered[key].x, filtered[key].y);
      overCtx.stroke();
    }
  };

  const paintCameraLandmarks = (overCtx: CanvasRenderingContext2D, pose: GarmentPose, confidence: number) => {
    const held = new Set(heldJointsRef.current);
    overCtx.lineWidth = 2;
    overCtx.strokeStyle = "#6cf2d1";
    overCtx.fillStyle = "#6cf2d1";
    const pairs: [ScreenPoint, ScreenPoint][] = [
      [pose.leftShoulder, pose.leftElbow], [pose.leftElbow, pose.leftWrist],
      [pose.rightShoulder, pose.rightElbow], [pose.rightElbow, pose.rightWrist],
      [pose.leftShoulder, pose.rightShoulder], [pose.leftHip, pose.rightHip],
      [pose.leftShoulder, pose.leftHip], [pose.rightShoulder, pose.rightHip],
    ];
    for (const [a, b] of pairs) {
      overCtx.beginPath();
      overCtx.moveTo(a.x, a.y);
      overCtx.lineTo(b.x, b.y);
      overCtx.stroke();
    }
    overCtx.font = "700 9px Arial";
    for (const key of pointKeys) {
      const point = pose[key];
      const isHeld = held.has(key);
      overCtx.beginPath();
      overCtx.arc(point.x, point.y, isHeld ? 6 : 4, 0, Math.PI * 2);
      if (isHeld) overCtx.stroke();
      else overCtx.fill();
      if (isHeld) overCtx.fillText("held", point.x + 8, point.y - 6);
    }
    overCtx.fillText("L", pose.leftShoulder.x - 8, pose.leftShoulder.y - 9);
    overCtx.fillText("R", pose.rightShoulder.x + 4, pose.rightShoulder.y - 9);
    overCtx.fillText(`conf ${(confidence * 100).toFixed(0)}%`, 10, 18);
  };

  const retainPersonMask = (result: PoseResult) => {
    const seg = result.segmentationMasks?.[0];
    if (!seg) {
      personMaskRef.current = null;
      closePoseResources(result.segmentationMasks ?? []);
      return;
    }
    const held = document.createElement("canvas");
    const source = maskCanvas(seg, held);
    if (source && source !== held) {
      held.width = seg.width;
      held.height = seg.height;
      held.getContext("2d")?.drawImage(source, 0, 0);
    }
    personMaskRef.current = held.width > 0 ? held : null;
    closePoseResources(result.segmentationMasks ?? []);
  };

  const paintAppliedFrame = (bounds: DOMRect, now: number) => {
    const video = videoRef.current;
    const renderer = garmentRendererRef.current;
    const meter = debugMeterRef.current;
    if (!video || !renderer) return;
    const holdingShirt = Boolean(smoothedPoseRef.current) && (trackingStateRef.current === "lost" || poseConfidenceRef.current < 0.18);
    drawComposite(
      smoothedPoseRef.current,
      smoothedHeadRef.current,
      bounds.width,
      bounds.height,
      video,
      holdingShirt ? 1 : poseConfidenceRef.current,
    );
    const ratios = ratiosRef.current;
    const renderDt = lastRenderAtRef.current > 0 ? Math.min(0.1, (now - lastRenderAtRef.current) / 1000) : 1 / 30;
    lastRenderAtRef.current = now;
    renderer.updatePose(smoothedPoseRef.current, bounds.width, bounds.height, {
      head: smoothedHeadRef.current,
      confidence: poseConfidenceRef.current,
      anchors: tryOnAssetRef.current.anchors,
      skeletonOnly: skeletonOnlyRef.current,
      hideGarment: false,
      trackingState: trackingStateRef.current,
      dtSeconds: renderDt,
      segmentScales: {
        upperL: ratios.upperL,
        upperR: ratios.upperR,
        forearmL: ratios.forearmL,
        forearmR: ratios.forearmR,
      },
    });
    const debugFrame = renderer.getDebugFrame();
    meter.renderMs.push(debugFrame.lastRenderMs);
    meter.groupScale = debugFrame.groupScale;
    if (debugFrame.solverRan) {
      meter.solverMs.push(debugFrame.lastSolverMs);
      meter.armTargetLabel = formatArmTargetLabel(debugFrame.armTargets);
    }
    meter.renderFps.mark(now);
    meter.appliedFrameId = appliedFrameIdRef.current;
    meter.hideReason = debugFrame.hideReason === "none" && !smoothedPoseRef.current
      ? "tracking_lost"
      : debugFrame.hideReason;
    const ageReason = meter.hideReason === "none" && meter.trackingReasons.includes("torso_held")
      ? "pose_held"
      : meter.hideReason;
    if (awaitingAcceptRef.current) {
      awaitingAcceptRef.current = false;
      meter.lastPoseAcceptedAt = noteAcceptedObservation(
        meter.lastPoseAcceptedAt,
        performance.now(),
        ageReason === "none",
      );
    }
    if (acceptsCalibrationSample(meter.hideReason) && pendingCalibrationRef.current) {
      calibratorRef.current.push(pendingCalibrationRef.current);
    } else if (acceptsCalibrationSample(meter.hideReason) && pendingCalibrationRejectRef.current?.length) {
      calibratorRef.current.noteReject(pendingCalibrationRejectRef.current);
    }
    pendingCalibrationRef.current = null;
    pendingCalibrationRejectRef.current = null;
    const calibrationAnchors = renderer.getDebugFrame().modelAnchors;
    if (calibrationAnchors) {
      meter.calibrationLabel = formatCalibrationStatus(calibratorRef.current.status(calibrationAnchors, now));
    }
    meter.modelJoints = debugFrame.modelJoints;
    meter.assetSource = debugFrame.asset.source;
    meter.assetFallbackReason = debugFrame.asset.fallbackReason;
    meter.anchorResiduals = debugFrame.anchorResiduals.map((item) => ({
      label: item.label,
      errorPx: item.errorPx,
      errorPct: item.errorPct,
    }));
    meter.segmentLengths = {
      upperL: { ...debugFrame.segmentLengths.upperL },
      upperR: { ...debugFrame.segmentLengths.upperR },
      forearmL: { ...debugFrame.segmentLengths.forearmL },
      forearmR: { ...debugFrame.segmentLengths.forearmR },
    };
    meter.cameraProjection = debugFrame.cameraProjection;
    meter.torsoProjection = debugFrame.torsoProjection;
    meter.videoSource = videoSourceRef.current;
    paintModelSkeletonOverlay(bounds.width, bounds.height);
    publishDebugSnapshot(now);
    const sample = fpsCountRef.current;
    sample.frames += 1;
    if (now - sample.start > 900) {
      const nextFps = Math.round((sample.frames * 1000) / (now - sample.start));
      lastFpsRef.current = nextFps;
      setFps(nextFps);
      fpsCountRef.current = { frames: 0, start: now };
    }
  };

  const noticeLaterFrame = (video: HTMLVideoElement, detectedMediaTime: number): ScheduledFrame | null => {
    if (video.currentTime === detectedMediaTime || video.currentTime === lastTimeRef.current) return null;
    const seenAt = performance.now();
    const source = noteSourceFrame(debugMeterRef.current.sourceFrame, video.currentTime, seenAt);
    debugMeterRef.current.sourceFrame = source;
    lastTimeRef.current = video.currentTime;
    return { frameId: source.frameId, mediaTimeSec: video.currentTime };
  };

  const absorbDetection = (result: PoseResult, bounds: DOMRect, now: number, video: HTMLVideoElement) => {
    const meter = debugMeterRef.current;
    const renderer = garmentRendererRef.current;
    const landmarks = result.landmarks?.[0];
    const world = result.worldLandmarks?.[0] ?? landmarks;
    let rawPose: GarmentPose | null = null;
    let head: HeadPoints | null = null;
    let calibrationSample: ProportionSample | null = null;
    pendingCalibrationRejectRef.current = null;
    if (landmarks && world && landmarks.length > 24 && world.length > 24) {
      const mapped = mapPose(landmarks, world, bounds.width, bounds.height, video);
      rawPose = mapped.pose;
      head = mapped.head;
      const built = proportionSampleFromPose(rawPose, now, { segmentGate: true });
      calibrationSample = built.sample;
      pendingCalibrationRejectRef.current = built.sample ? null : built.rejects;
    }
    const trackingStarted = performance.now();
    rawPoseRef.current = rawPose ? cloneGarmentPose(rawPose) : null;
    const tracked = stepTracking(trackMemoryRef.current, now, rawPose, ratiosRef.current.ready);
    pendingCalibrationRef.current = calibrationSample && acceptsFreshCalibration(tracked.state, tracked.reasons)
      ? calibrationSample
      : null;
    if (!pendingCalibrationRef.current) {
      pendingCalibrationRejectRef.current = acceptsFreshCalibration(tracked.state, tracked.reasons)
        ? pendingCalibrationRejectRef.current
        : null;
    }
    const modelAnchors = renderer?.getDebugFrame().modelAnchors;
    const ratios = modelAnchors
      ? calibratorRef.current.current(modelAnchors, now)
      : { ...IDENTITY_RATIOS };
    ratiosRef.current = ratios;
    trackMemoryRef.current = tracked.memory;
    trackingStateRef.current = tracked.state;
    heldJointsRef.current = tracked.heldJoints;
    const pose = tracked.state === "lost" ? smoothedPoseRef.current : tracked.pose;
    const dtSeconds = lastSmoothAtRef.current > 0 ? (now - lastSmoothAtRef.current) / 1000 : 1 / 30;
    lastSmoothAtRef.current = now;
    const confidence = pose
      ? Math.min(
        pose.leftShoulder.visibility ?? 0,
        pose.rightShoulder.visibility ?? 0,
        Math.max(pose.leftHip.visibility ?? 0, pose.rightHip.visibility ?? 0),
      )
      : 0;
    if (pose && tracked.state !== "lost") {
      smoothAcceptedPose(landmarkFilterRef.current, pose, head, now / 1000, tracked.heldJoints);
    }
    meter.trackingMs.push(measureStageMs(trackingStarted, performance.now()));
    const confidenceAlpha = dtAlpha(dtSeconds, 0.12);
    poseConfidenceRef.current = pose && tracked.state !== "lost"
      ? poseConfidenceRef.current + (confidence - poseConfidenceRef.current) * confidenceAlpha
      : poseConfidenceRef.current * (1 - confidenceAlpha * 0.5);
    if (tracked.state !== "lost") {
      smoothedPoseRef.current = pose;
      smoothedHeadRef.current = head ?? smoothedHeadRef.current;
    }
    meter.joints = jointConfidenceFromPose(pose);
    meter.cameraLandmarks = cameraLandmarksFromPose(pose);
    const rawSnapshot = rawPoseRef.current;
    meter.rawLandmarks = rawSnapshot
      ? pointKeys.map((key) => ({ x: rawSnapshot[key].x, y: rawSnapshot[key].y, label: key, kind: "raw" as const }))
      : [];
    meter.filterResiduals = rawSnapshot && pose && tracked.state !== "lost"
      ? filterLayerResiduals(
        pointKeys.map((key) => ({
          label: key,
          rawX: rawSnapshot[key].x,
          rawY: rawSnapshot[key].y,
          filteredX: pose[key].x,
          filteredY: pose[key].y,
          held: tracked.heldJoints.includes(key),
        })),
        Math.hypot(pose.rightShoulder.x - pose.leftShoulder.x, pose.rightShoulder.y - pose.leftShoulder.y),
      )
      : [];
    meter.trackingState = tracked.state;
    meter.trackingReasons = tracked.reasons;
    meter.heldJoints = tracked.heldJoints.slice();
    meter.jointObservedAt = { ...tracked.jointObservedAt };
    meter.shoulderRatio = ratios.shoulder;
    meter.torsoRatio = ratios.torso;
    meter.upperArmRatio = (ratios.upperL + ratios.upperR) * 0.5;
    if (tracked.state === "lost") meter.hideReason = "tracking_lost";
    setPoseLost(tracked.state === "lost" || tracked.reasons.includes("no_shoulders"));
  };

  const acceptDetection = (frame: ScheduledFrame, sessionId: number, result: PoseResult | null, noticedAfter: ScheduledFrame | null) => {
    if (inFlightRef.current?.frameId === frame.frameId) inFlightRef.current = null;
    const outcome = finishDetect(scheduleRef.current, { sessionId, frameId: frame.frameId }, noticedAfter);
    if (outcome.deferred) deferredRef.current = outcome.deferred;
    const video = videoRef.current;
    const stage = stageRef.current;
    if (!outcome.apply || !result || !video || !stage) {
      closePoseResources(result?.segmentationMasks ?? []);
      return;
    }
    absorbDetection(result, stage.getBoundingClientRect(), performance.now(), video);
    retainPersonMask(result);
    appliedFrameIdRef.current = frame.frameId;
    awaitingAcceptRef.current = true;
  };

  const runBlockingDetect = (frame: ScheduledFrame, callbackStarted: number) => {
    const video = videoRef.current;
    const landmarker = landmarkerRef.current;
    const sessionId = scheduleRef.current.sessionId();
    if (!video || !landmarker) {
      acceptDetection(frame, sessionId, null, null);
      return;
    }
    const inferenceStarted = performance.now();
    const meter = debugMeterRef.current;
    meter.handoffMs.push(measureStageMs(callbackStarted, inferenceStarted));
    let result: PoseResult | null = null;
    try {
      result = landmarker.detectForVideo(video, inferenceStarted);
      meter.inferenceMs.push(measureStageMs(inferenceStarted, performance.now()));
      meter.inferenceFps.mark(inferenceStarted);
    } catch {
      result = null;
    }
    acceptDetection(frame, sessionId, result, noticeLaterFrame(video, frame.mediaTimeSec));
  };

  const useMainThread = async (reason: string) => {
    workerAliveRef.current = false;
    workerBusyRef.current = false;
    const worker = workerRef.current;
    workerRef.current = null;
    try { worker?.postMessage({ type: "stop" }); } catch { /* already stopped */ }
    worker?.terminate();
    const meter = debugMeterRef.current;
    meter.inferencePath = MAIN_THREAD_INFERENCE_PATH;
    meter.inferenceFallbackReason = reason;
    try {
      meter.delegate = await ensureLandmarker();
    } catch {
      meter.delegate = "unknown";
    }
  };

  const runWorkerDetect = async (frame: ScheduledFrame, callbackStarted: number) => {
    const worker = workerRef.current;
    const video = videoRef.current;
    const sessionId = scheduleRef.current.sessionId();
    if (!worker || !video || !workerAliveRef.current) {
      await useMainThread(debugMeterRef.current.inferenceFallbackReason ?? "worker unavailable");
      runBlockingDetect(frame, callbackStarted);
      return;
    }
    workerBusyRef.current = true;
    const bitmapStarted = performance.now();
    debugMeterRef.current.handoffMs.push(measureStageMs(callbackStarted, bitmapStarted));
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(video);
    } catch (error) {
      workerBusyRef.current = false;
      await useMainThread(error instanceof Error ? error.message : "createImageBitmap failed");
      runBlockingDetect(frame, callbackStarted);
      return;
    }
    debugMeterRef.current.bitmapMs.push(measureStageMs(bitmapStarted, performance.now()));
    if (sessionId !== scheduleRef.current.sessionId() || workerRef.current !== worker) {
      closePoseResources([bitmap]);
      workerBusyRef.current = false;
      if (inFlightRef.current?.frameId === frame.frameId) inFlightRef.current = null;
      return;
    }
    try {
      worker.postMessage(
        { type: "detect", bitmap, sessionId, frameId: frame.frameId, mediaTimeSec: frame.mediaTimeSec },
        [bitmap],
      );
    } catch (error) {
      closePoseResources([bitmap]);
      workerBusyRef.current = false;
      await useMainThread(error instanceof Error ? error.message : "worker post failed");
      runBlockingDetect(frame, callbackStarted);
      return;
    }
    closePoseResources([bitmap]);
  };

  const maskFromTransfer = (mask: { width: number; height: number; values: ArrayBuffer }): SegmentationMask => {
    const values = new Float32Array(mask.values);
    return {
      width: mask.width,
      height: mask.height,
      getAsFloat32Array: () => values,
      close: () => undefined,
    };
  };

  onWorkerMessageRef.current = (event: MessageEvent) => {
    const data = event.data as {
      type?: string;
      reason?: string;
      sessionId?: number;
      frameId?: number;
      mediaTimeSec?: number;
      detectMs?: number;
      landmarks?: Landmark[];
      worldLandmarks?: Landmark[];
      mask?: { width: number; height: number; values: ArrayBuffer } | null;
    };
    if (data.type === "mask-failed" || data.type === "detect-failed") {
      workerBusyRef.current = false;
      const frame = { frameId: data.frameId ?? 0, mediaTimeSec: data.mediaTimeSec ?? 0 };
      void useMainThread(data.reason ?? "worker detect failed").then(() => {
        if (data.sessionId === scheduleRef.current.sessionId()) runBlockingDetect(frame, performance.now());
      });
      return;
    }
    if (data.type !== "result" || data.sessionId === undefined || data.frameId === undefined) return;
    workerBusyRef.current = false;
    const meter = debugMeterRef.current;
    if (typeof data.detectMs === "number") {
      meter.inferenceMs.push(data.detectMs);
      meter.inferenceFps.mark(performance.now());
    }
    const mask = data.mask ? maskFromTransfer(data.mask) : undefined;
    const result: PoseResult = {
      landmarks: data.landmarks ? [data.landmarks] : undefined,
      worldLandmarks: data.worldLandmarks ? [data.worldLandmarks] : undefined,
      segmentationMasks: mask ? [mask] : undefined,
    };
    const video = videoRef.current;
    const noticed = video ? noticeLaterFrame(video, data.mediaTimeSec ?? 0) : null;
    acceptDetection(
      { frameId: data.frameId, mediaTimeSec: data.mediaTimeSec ?? 0 },
      data.sessionId,
      result,
      noticed,
    );
  };

  const renderFrame = () => {
    const video = videoRef.current;
    const renderer = garmentRendererRef.current;
    const stage = stageRef.current;
    if (!video || !renderer || !stage || video.readyState < 2) {
      frameRef.current = requestAnimationFrame(renderFrame);
      return;
    }
    const callbackStarted = performance.now();
    const bounds = stage.getBoundingClientRect();
    paintAppliedFrame(bounds, callbackStarted);
    if (landmarkerRef.current || workerAliveRef.current) {
      const meter = debugMeterRef.current;
      let incoming: ScheduledFrame | null = null;
      if (video.currentTime !== lastTimeRef.current) {
        const seenAt = performance.now();
        meter.sourceFrame = noteSourceFrame(meter.sourceFrame, video.currentTime, seenAt);
        lastTimeRef.current = video.currentTime;
        incoming = { frameId: meter.sourceFrame.frameId, mediaTimeSec: video.currentTime };
      }
      if (workerBusyRef.current) {
        if (incoming) {
          const submitted = scheduleRef.current.submit(incoming);
          if (submitted.status === "started") deferredRef.current = incoming;
        }
      } else {
        const claim = claimDetect(scheduleRef.current, incoming, deferredRef.current);
        deferredRef.current = null;
        if (claim.run) {
          inFlightRef.current = claim.run;
          if (workerAliveRef.current && workerRef.current) void runWorkerDetect(claim.run, callbackStarted);
          else runBlockingDetect(claim.run, callbackStarted);
        }
      }
    }
    frameRef.current = requestAnimationFrame(renderFrame);
  };

  const ensureLandmarker = async (): Promise<TryOnDelegate> => {
    if (landmarkerRef.current) return debugMeterRef.current.delegate;
    const vision = await import("@mediapipe/tasks-vision");
    const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
    try {
      landmarkerRef.current = await vision.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
        runningMode: "VIDEO", numPoses: 1, outputSegmentationMasks: true,
      });
      return "GPU";
    } catch {
      landmarkerRef.current = await vision.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: "CPU" },
        runningMode: "VIDEO", numPoses: 1, outputSegmentationMasks: true,
      });
      return "CPU";
    }
  };

  const bindVideoElement = async (source: TryOnVideoSource) => {
    const video = videoRef.current;
    if (!video) throw new Error("Camera preview unavailable");
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    video.pause();
    video.removeAttribute("src");
    video.srcObject = null;
    video.loop = source !== "live";
    video.muted = true;
    video.playsInline = true;

    if (source === "live") {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera API unavailable");
      const stream = await navigator.mediaDevices.getUserMedia(TRYON_CAMERA_CONSTRAINTS);
      streamRef.current = stream;
      video.srcObject = stream;
    } else {
      const url = fixtureUrlForSource(source);
      if (!url) throw new Error("Fixture unavailable");
      video.src = url;
    }
    await video.play();
  };

  const openPoseWorker = () => new Promise<{
    started: boolean;
    worker: Worker | null;
    delegate: "GPU" | "CPU" | null;
    reason: string | null;
  }>((resolve) => {
    let worker: Worker;
    try {
      worker = createPoseWorker();
    } catch (error) {
      resolve({
        started: false,
        worker: null,
        delegate: null,
        reason: error instanceof Error ? error.message : "worker failed to start",
      });
      return;
    }
    let settled = false;
    const finish = (value: { started: boolean; worker: Worker | null; delegate: "GPU" | "CPU" | null; reason: string | null }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    const timer = window.setTimeout(() => {
      worker.terminate();
      finish({ started: false, worker: null, delegate: null, reason: "worker init timed out" });
    }, 8000);
    worker.onerror = () => {
      worker.terminate();
      finish({ started: false, worker: null, delegate: null, reason: "worker failed to start" });
    };
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; delegate?: string; reason?: string | null };
      if (data.type === "ready" && (data.delegate === "GPU" || data.delegate === "CPU")) {
        finish({ started: true, worker, delegate: data.delegate, reason: data.reason ?? null });
        return;
      }
      if (data.type === "failed") {
        worker.terminate();
        finish({ started: false, worker: null, delegate: null, reason: data.reason ?? "worker failed to start" });
      }
    };
    worker.postMessage({ type: "init", wasmUrl: WASM_URL, modelUrl: MODEL_URL });
  });

  const beginTrackingSession = async (source: TryOnVideoSource) => {
    setStatus("starting");
    setStatusText(source === "live"
      ? "Starting camera and loading pose tracking…"
      : `Loading fixture (${source}) and pose tracking…`);
    try {
      await bindVideoElement(source);
      scheduleRef.current.stop();
      deferredRef.current = null;
      awaitingAcceptRef.current = false;
      appliedFrameIdRef.current = 0;
      personMaskRef.current = null;
      workerBusyRef.current = false;
      inFlightRef.current = null;
      workerAliveRef.current = false;
      const previousWorker = workerRef.current;
      workerRef.current = null;
      try { previousWorker?.postMessage({ type: "stop" }); } catch { /* already stopped */ }
      previousWorker?.terminate();
      const attempt = await openPoseWorker();
      const route = routeAfterWorkerAttempt(attempt);
      const meter = createTryOnDebugMeter();
      if (route.workerAlive && attempt.worker && route.delegate) {
        workerRef.current = attempt.worker;
        workerAliveRef.current = true;
        attempt.worker.onmessage = (event) => onWorkerMessageRef.current(event);
        attempt.worker.onerror = () => {
          const frame = inFlightRef.current;
          void useMainThread("worker failed to start").then(() => {
            if (frame && inFlightRef.current?.frameId === frame.frameId) runBlockingDetect(frame, performance.now());
          });
        };
        meter.inferencePath = route.path;
        meter.inferenceFallbackReason = route.reason;
        meter.delegate = route.delegate;
      } else {
        const delegate = await ensureLandmarker();
        meter.inferencePath = MAIN_THREAD_INFERENCE_PATH;
        meter.inferenceFallbackReason = route.reason;
        meter.delegate = delegate;
      }
      meter.skeletonOnly = skeletonOnlyRef.current;
      meter.videoSource = source;
      const assetInfo = garmentRendererRef.current?.getAssetInfo();
      if (assetInfo) {
        meter.assetSource = assetInfo.source;
        meter.assetFallbackReason = assetInfo.fallbackReason;
      }
      debugMeterRef.current = meter;
      garmentRendererRef.current?.setHideGarment(false);
      setVideoSource(source);
      videoSourceRef.current = source;
      smoothedPoseRef.current = null;
      rawPoseRef.current = null;
      smoothedHeadRef.current = null;
      lastTimeRef.current = -1;
      lastSmoothAtRef.current = 0;
      resetLandmarkFilter(landmarkFilterRef.current);
      calibratorRef.current.reset();
      trackMemoryRef.current = createTrackMemory();
      trackingStateRef.current = "acquiring";
      ratiosRef.current = { ...IDENTITY_RATIOS };
      setPoseLost(true);
      fpsCountRef.current = { frames: 0, start: performance.now() };
      setStatus("active");
      setStatusText(source === "live"
        ? "Pose tracking active · video and processing stay on this device."
        : `Fixture replay (${source}) · MediaPipe stays on this device.`);
      if (frameRef.current === null) renderFrame();
    } catch (error) {
      const cameraStarted = Boolean(streamRef.current) || source !== "live";
      stopCamera();
      setVideoSource("live");
      const message = error instanceof Error ? error.message.toLowerCase() : "";
      if (cameraStarted && (message.includes("mediapipe") || message.includes("fetch") || message.includes("wasm") || message.includes("model"))) {
        setStatus("tracking-error");
        setStatusText("Pose model could not load. The 3D model remains available to inspect.");
      } else if (source !== "live") {
        setStatus("tracking-error");
        setStatusText("Fixture video could not be played. Check public/fixtures and try again.");
      } else {
        setStatus("camera-error");
        setStatusText("Camera permission was denied or no camera is available. The 3D model remains available to inspect.");
      }
    }
  };

  const startCamera = async () => {
    await beginTrackingSession("live");
  };

  const switchVideoSource = async (source: TryOnVideoSource) => {
    if (status !== "active" && status !== "starting") {
      await beginTrackingSession(source);
      return;
    }
    try {
      scheduleRef.current.stop();
      deferredRef.current = null;
      awaitingAcceptRef.current = false;
      appliedFrameIdRef.current = 0;
      inFlightRef.current = null;
      personMaskRef.current = null;
      await bindVideoElement(source);
      setVideoSource(source);
      videoSourceRef.current = source;
      debugMeterRef.current.videoSource = source;
      debugMeterRef.current.sourceFrame = null;
      debugMeterRef.current.lastPoseAcceptedAt = null;
      debugMeterRef.current.appliedFrameId = 0;
      debugMeterRef.current.torsoProjection = null;
      debugMeterRef.current.rawLandmarks = [];
      debugMeterRef.current.filterResiduals = [];
      smoothedPoseRef.current = null;
      rawPoseRef.current = null;
      smoothedHeadRef.current = null;
      lastTimeRef.current = -1;
      lastSmoothAtRef.current = 0;
      resetLandmarkFilter(landmarkFilterRef.current);
      trackMemoryRef.current = createTrackMemory();
      trackingStateRef.current = "acquiring";
      debugMeterRef.current.heldJoints = [];
      debugMeterRef.current.jointObservedAt = emptyJointObservedAt();
      setStatusText(source === "live"
        ? "Pose tracking active · video and processing stay on this device."
        : `Fixture replay (${source}) · MediaPipe stays on this device.`);
    } catch {
      setStatusText("Could not switch video source.");
    }
  };

  const resetCalibration = () => {
    calibratorRef.current.reset();
    ratiosRef.current = { ...IDENTITY_RATIOS };
    debugMeterRef.current.calibrationLabel = "reset";
    debugMeterRef.current.armTargetLabel = "—";
    setDebugSnapshot(snapshotFromMeter(debugMeterRef.current));
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (status !== "intro" && status !== "camera-error" && status !== "tracking-error") return;
    dragRef.current = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current || !garmentRendererRef.current) return;
    garmentRendererRef.current.rotateInspect(event.clientX - dragRef.current.x, event.clientY - dragRef.current.y);
    dragRef.current = { x: event.clientX, y: event.clientY };
    const bounds = stageRef.current?.getBoundingClientRect();
    if (bounds) garmentRendererRef.current.inspect(bounds.width, bounds.height);
  };

  const cameraMode = status === "active" || status === "starting";
  const showPlaceholder = status === "starting" || status === "camera-error" || status === "tracking-error" || modelError;
  return <div className="modal-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="tryon-modal" role="dialog" aria-modal="true" aria-labelledby="tryon-title">
      <div className="tryon-modal-top"><div><p className="eyebrow"><span className="live-dot" /> GOODLUCH / LIVE PREVIEW</p><h2 id="tryon-title">See it <em>move.</em></h2></div><button className="icon-button modal-close" onClick={onClose} aria-label="Close try-on"><CloseIcon /></button></div>
      <div className="tryon-workspace">
        <div className={`camera-stage ${cameraMode ? "is-camera-active" : "is-model-inspect"}`} ref={stageRef}>
          <video ref={videoRef} className="camera-video" playsInline muted aria-label="Mirrored live camera preview" />
          <canvas ref={garmentCanvasRef} className="camera-garment" aria-label="Interactive 3D garment model" />
          <canvas ref={overlayCanvasRef} className="camera-occlusion" aria-hidden="true" />
          {showPlaceholder && <div className="camera-placeholder"><strong>{modelError ? "3D model unavailable" : status === "starting" ? "Getting the camera ready" : "Preview paused"}</strong><p>{modelError ? "WebGL could not initialize in this browser." : statusText}</p></div>}
          <div className="camera-stage-top"><span>CAM / 01</span><span className={status === "active" ? "camera-live" : "camera-idle"}>{status === "active" ? "LIVE SIM" : status === "intro" ? "3D MODEL" : "STANDBY"}</span></div>
          {status === "active" ? <div className="camera-stage-bottom"><span>Move into frame · shoulders visible</span><span>{fps} FPS · inf {debugSnapshot.inferenceFps || "–"} / rnd {debugSnapshot.renderFps || "–"}</span></div> : status === "intro" && <div className="camera-stage-bottom"><span>DRAG TO ROTATE · CAMERA OFF</span><span>LOCAL 3D MESH</span></div>}
          {status === "active" && (
            <div className="landmark-legend">
              <span className="landmark-swatch raw" />
              <span>Mentah</span>
              <span className="landmark-swatch" />
              <span>Filtered</span>
              <span className="landmark-swatch skeleton" />
              <span>Model</span>
              <span className="landmark-swatch filter-gap" />
              <span>Mentah–filtered</span>
              <span className="landmark-swatch error" />
              <span>Filtered–model</span>
              <span className="landmark-held-key">lingkaran kosong = ditahan</span>
            </div>
          )}
          {status === "active" && (
            <aside className="landmark-status" aria-live="polite">
              {debugSnapshot.torsoProjection && debugSnapshot.torsoProjection.status !== "supported" && (
                <p role="status">{debugSnapshot.torsoProjection.status === "outside_supported_yaw"
                  ? "Belokan di luar dukungan ±0,70 rad · kembali menghadap kamera"
                  : debugSnapshot.torsoProjection.status === "outside_supported_roll"
                    ? "Kemiringan di luar dukungan ±0,40 rad · tegakkan bahu"
                  : "Arah bahu tidak valid · perlihatkan kedua bahu"}</p>
              )}
              <p>
                <strong>{debugSnapshot.trackingState}</strong>
                {" · "}
                {debugSnapshot.hideReason === "pose_held"
                  ? "pose_held"
                  : debugSnapshot.trackingReasons.length > 0
                    ? debugSnapshot.trackingReasons.join(", ")
                    : "fresh"}
                {" · "}
                age src {debugSnapshot.sourceAgeMs < 0 ? "—" : formatMs(debugSnapshot.sourceAgeMs)}
                {" · obs "}
                {debugSnapshot.poseAgeMs < 0 ? "—" : formatMs(debugSnapshot.poseAgeMs)}
                {" · held "}
                {debugSnapshot.heldJointAges.length === 0
                  ? "—"
                  : debugSnapshot.heldJointAges.map((item) => `${item.label} ${formatMs(item.ageMs)}`).join(", ")}
                {" · pose "}
                {debugSnapshot.appliedFrameId || "—"}
              </p>
              <p>
                S {formatConf(debugSnapshot.joints.leftShoulder)}/{formatConf(debugSnapshot.joints.rightShoulder)}
                {" · "}E {formatConf(debugSnapshot.joints.leftElbow)}/{formatConf(debugSnapshot.joints.rightElbow)}
                {" · "}W {formatConf(debugSnapshot.joints.leftWrist)}/{formatConf(debugSnapshot.joints.rightWrist)}
                {" · "}H {formatConf(debugSnapshot.joints.leftHip)}/{formatConf(debugSnapshot.joints.rightHip)}
              </p>
              <p>
                UL {formatSegment(debugSnapshot.segmentLengths.upperL)}
                {" · "}UR {formatSegment(debugSnapshot.segmentLengths.upperR)}
                {" · "}FL {formatSegment(debugSnapshot.segmentLengths.forearmL)}
                {" · "}FR {formatSegment(debugSnapshot.segmentLengths.forearmR)}
              </p>
              {debugSnapshot.filterResiduals.length > 0 && (
                <p>
                  raw–filtered {debugSnapshot.filterResiduals.map((item) => `${item.label} ${item.errorPx.toFixed(0)}px ${item.errorPct.toFixed(0)}%${item.held ? " held" : ""}`).join(" · ")}
                </p>
              )}
              {debugSnapshot.anchorResiduals.length > 0 && (
                <p>
                  filtered–model {debugSnapshot.anchorResiduals.map((item) => `${item.label} ${item.errorPx.toFixed(0)}px ${item.errorPct.toFixed(0)}%`).join(" · ")}
                </p>
              )}
              <button type="button" className="debug-toggle" onClick={resetCalibration}>Reset calibration</button>
            </aside>
          )}
          {status === "active" && poseLost && <div className="pose-lost" role="status">Step back into frame · shoulders and hips need to be visible</div>}
          {assetFallbackBanner && <div className="tryon-asset-fallback" role="alert">{assetFallbackBanner}</div>}
          {status === "active" && (
            <div className="tryon-debug-controls">
              <button className="debug-toggle" aria-pressed={showPoseOverlay} onClick={() => setShowPoseOverlay((value) => !value)}>{showPoseOverlay ? "Hide pose" : "Show pose"}</button>
              <button className="debug-toggle" aria-pressed={debugPanelOpen} onClick={() => setDebugPanelOpen((value) => !value)}>{debugPanelOpen ? "Hide meter" : "Debug"}</button>
            </div>
          )}
          {debugPanelOpen && (
            <aside className="tryon-debug-panel" aria-label="Try-on debug metrics">
              <header>
                <strong>TRY-ON DEBUG</strong>
                <span>median / p95 · D</span>
              </header>
              <dl>
                <div><dt>inf FPS</dt><dd>{debugSnapshot.inferenceFps}</dd></div>
                <div><dt>rnd FPS</dt><dd>{debugSnapshot.renderFps}</dd></div>
                <div><dt>handoff</dt><dd>{formatMs(debugSnapshot.handoffMs)} / {formatMs(debugSnapshot.handoffP95Ms)}</dd></div>
                <div><dt>infer</dt><dd>{formatMs(debugSnapshot.inferenceMs)} / {formatMs(debugSnapshot.inferenceP95Ms)}</dd></div>
                <div><dt>bitmap</dt><dd>{formatMs(debugSnapshot.bitmapMs)} / {formatMs(debugSnapshot.bitmapP95Ms)}</dd></div>
                <div><dt>inference</dt><dd>{debugSnapshot.inferencePath === "worker" ? "worker" : "main-thread blocking"}{debugSnapshot.inferenceFallbackReason ? ` · ${debugSnapshot.inferenceFallbackReason}` : ""}</dd></div>
                <div><dt>track</dt><dd>{formatMs(debugSnapshot.trackingMs)} / {formatMs(debugSnapshot.trackingP95Ms)}</dd></div>
                <div><dt>solver</dt><dd>{formatMs(debugSnapshot.solverMs)} / {formatMs(debugSnapshot.solverP95Ms)}</dd></div>
                <div><dt>comp</dt><dd>{formatMs(debugSnapshot.compositeMs)} / {formatMs(debugSnapshot.compositeP95Ms)}</dd></div>
                <div><dt>renderer call</dt><dd>{formatMs(debugSnapshot.renderMs)} / {formatMs(debugSnapshot.renderP95Ms)}</dd></div>
                <div><dt>source age</dt><dd>{debugSnapshot.sourceAgeMs < 0 ? "—" : formatMs(debugSnapshot.sourceAgeMs)}</dd></div>
                <div><dt>obs age</dt><dd>{debugSnapshot.poseAgeMs < 0 ? "—" : formatMs(debugSnapshot.poseAgeMs)}</dd></div>
                <div><dt>held age</dt><dd>{debugSnapshot.heldJointAges.length === 0 ? "—" : debugSnapshot.heldJointAges.map((item) => `${item.label} ${formatMs(item.ageMs)}`).join(", ")}</dd></div>
                <div><dt>camera</dt><dd>{debugSnapshot.cameraProjection}</dd></div>
                <div><dt>yaw / roll / scale</dt><dd>{debugSnapshot.torsoProjection
                  ? `${debugSnapshot.torsoProjection.rawYaw?.toFixed(3) ?? "—"} / ${debugSnapshot.torsoProjection.rawRoll?.toFixed(3) ?? "—"} rad / ${debugSnapshot.torsoProjection.scale?.toFixed(3) ?? "—"} · ${debugSnapshot.torsoProjection.status}`
                  : "—"}</dd></div>
                <div><dt>delegate</dt><dd>{debugSnapshot.delegate}</dd></div>
                <div><dt>asset</dt><dd>{debugSnapshot.assetSource}</dd></div>
                <div><dt>track</dt><dd>{debugSnapshot.trackingState}</dd></div>
                <div><dt>reason</dt><dd>{debugSnapshot.hideReason === "pose_held" ? "pose_held" : debugSnapshot.trackingReasons.length > 0 ? debugSnapshot.trackingReasons.join(", ") : "fresh"}</dd></div>
                <div><dt>hide</dt><dd>{debugSnapshot.hideReason}</dd></div>
              </dl>
              <p className="tryon-debug-joints">
                scale S {debugSnapshot.shoulderRatio.toFixed(2)} · T {debugSnapshot.torsoRatio.toFixed(2)} · arm {debugSnapshot.upperArmRatio.toFixed(2)} · cal {debugSnapshot.calibrationLabel}
              </p>
              <p className="tryon-debug-joints">
                groupScale {debugSnapshot.groupScale.toFixed(3)} (placement, not S/T)
              </p>
              <p className="tryon-debug-joints">
                target {debugSnapshot.armTargetLabel}
              </p>
              {debugSnapshot.assetFallbackReason && (
                <p className="tryon-debug-fallback">fallback: {debugSnapshot.assetFallbackReason}</p>
              )}
              <p className="tryon-debug-joints">
                S {formatConf(debugSnapshot.joints.leftShoulder)}/{formatConf(debugSnapshot.joints.rightShoulder)}
                {" · "}E {formatConf(debugSnapshot.joints.leftElbow)}/{formatConf(debugSnapshot.joints.rightElbow)}
                {" · "}W {formatConf(debugSnapshot.joints.leftWrist)}/{formatConf(debugSnapshot.joints.rightWrist)}
                {" · "}H {formatConf(debugSnapshot.joints.leftHip)}/{formatConf(debugSnapshot.joints.rightHip)}
              </p>
              <label className="tryon-debug-skeleton">
                <input
                  type="checkbox"
                  checked={skeletonOnly}
                  onChange={(event) => setSkeletonOnly(event.target.checked)}
                />
                Skeleton only (hide garment mesh)
              </label>
              <label className="tryon-debug-source">
                Video source
                <select
                  value={videoSource}
                  onChange={(event) => { void switchVideoSource(event.target.value as TryOnVideoSource); }}
                >
                  <option value="live">Live camera</option>
                  <option value="target">Fixture target</option>
                  <option value="failed">Fixture failed</option>
                  <option value="vid20261204">Fixture VID 20261204</option>
                </select>
              </label>
              {debugSnapshot.filterResiduals.length > 0 && (
                <p className="tryon-debug-residuals">
                  raw–filtered{" "}
                  {debugSnapshot.filterResiduals.map((item) => `${item.label}:${item.errorPx.toFixed(0)}px ${item.errorPct.toFixed(0)}%${item.held ? " held" : ""}`).join(" · ")}
                </p>
              )}
              {debugSnapshot.anchorResiduals.length > 0 && (
                <p className="tryon-debug-residuals">
                  filtered–model{" "}
                  {debugSnapshot.anchorResiduals.map((item) => `${item.label}:${item.errorPx.toFixed(0)}px ${item.errorPct.toFixed(0)}%`).join(" · ")}
                </p>
              )}
            </aside>
          )}
          <canvas className="camera-pointer-catcher" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => { dragRef.current = null; }} aria-hidden="true" />
        </div>
        <aside className="tryon-info"><p className="eyebrow">NOW PREVIEWING · LIVE 3D GARMENT PREVIEW · {tryOnAssetRef.current.coverage.toUpperCase()}</p><div className="tryon-product-thumb"><img src={product.images[0]} alt="" /></div><h3>{product.name}</h3><p className="tryon-visual-note">{CLAIM_NOTE} Local pose tracking places one 3D garment on your torso, with your head and hands in front. Frames never leave this device.</p><div className="tryon-steps"><div><span>01</span><p>Drag the model to inspect its volume before camera access.</p></div><div><span>02</span><p>Start camera only when ready; face forward and raise an arm.</p></div><div><span>03</span><p>Close the camera to stop its stream and return to the model.</p></div></div>
          {status === "intro" || status === "camera-error" || status === "tracking-error" ? <button className="button button-dark camera-start" onClick={startCamera} disabled={modelError}>{status === "intro" ? "Allow camera & start" : "Try again"}<span>↗</span></button> : <button className="button button-outline camera-start" disabled={status === "starting"} onClick={() => { stopCamera(); setVideoSource("live"); setStatus("intro"); setStatusText("Rotate the 3D model before starting the camera."); }}>{status === "active" ? "Stop camera" : "Starting…"}</button>}
          <p className="privacy-note">Camera starts only after your click. Frames stay in this browser and are never uploaded.</p>
        </aside>
      </div>
    </section>
  </div>;
}

function formatSegment(sample: { target: number; actual: number }) {
  return `${sample.actual.toFixed(2)}/${sample.target.toFixed(2)}`;
}

function CloseIcon() { return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>; }
