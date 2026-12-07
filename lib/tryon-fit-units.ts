import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { applyArmLengths, captureArmLengthBind, createArmSolverMemory, solveArmChain } from "./arm-solver";
import { worldLength } from "./tryon-calibration";
import { createSkeleton } from "./garment-mesh";
import { GARMENT_RIG } from "./garment-rig";

/** Units from a MediaPipe world landmark through the rendered bone length. */
export const FIT_UNIT_CHAIN = [
  { step: "world landmark", unit: "MediaPipe world meters" },
  { step: "proportion sample", unit: "screen pixels and MediaPipe world meters" },
  { step: "ratio against shoulder width", unit: "unitless ratio of world segment over world shoulder width, clamped 0.75 to 1.35" },
  { step: "bind length", unit: "bind skeleton units, upper-arm origin to elbow" },
  { step: "group scale", unit: "renderer units per bind unit, from shoulder placement" },
  { step: "effective length", unit: "renderer units after group.scale" },
] as const;

export const WRIST_ANCHOR = "forearm offset tip";
export const CUFF_MESH_USED = false;

/** Live stage path used by the try-on modal and the frozen replay config. */
export const FIT_COORDINATE_CHAIN = [
  { step: "source video", note: "fixture or webcam frame; VID_20261204 display 1080x1920 after matrix 270" },
  { step: "CSS video", note: "object-fit cover on a 4:3 stage; video element mirrored with scaleX(-1)" },
  { step: "landmarks", note: "normalized unmirrored camera space; mapPose applies cover crop and one selfie mirror" },
  { step: "camera", note: "PerspectiveCamera vertical FOV 55°, origin looking down -Z; torso plane z = -1.6" },
  { step: "group scale", note: "perspectiveShoulderPlacement.scale on garmentGroup; not calibration S/T ratios" },
  { step: "arm ratios", note: "calibration upper/forearm ratios enter solveArmChain as segmentScales only" },
] as const;

function loadGlbScene(filePath: string) {
  const bytes = readFileSync(filePath);
  const loader = new GLTFLoader();
  return new Promise<GLTF>((resolve, reject) => {
    loader.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "", resolve, reject);
  });
}

function boneWorld(root: THREE.Object3D, name: string) {
  const bone = findBone(root, name);
  if (!bone) throw new Error(`missing bone ${name}`);
  root.updateMatrixWorld(true);
  return bone.getWorldPosition(new THREE.Vector3());
}

function meshByName(root: THREE.Object3D, name: string): THREE.Mesh | THREE.SkinnedMesh | null {
  let found: THREE.Mesh | THREE.SkinnedMesh | null = null;
  root.traverse((object) => {
    if ((object instanceof THREE.Mesh || object instanceof THREE.SkinnedMesh) && object.name === name) {
      found = object;
    }
  });
  return found;
}

function meshWorldBox(mesh: THREE.Mesh | THREE.SkinnedMesh) {
  mesh.updateWorldMatrix(true, true);
  if (mesh instanceof THREE.SkinnedMesh) {
    mesh.skeleton.update();
    mesh.computeBoundingBox();
  }
  const box = new THREE.Box3().setFromObject(mesh);
  return {
    min: { x: box.min.x, y: box.min.y, z: box.min.z },
    max: { x: box.max.x, y: box.max.y, z: box.max.z },
    size: { x: box.max.x - box.min.x, y: box.max.y - box.min.y, z: box.max.z - box.min.z },
  };
}

export type SocketOffset = { x: number; y: number; z: number; parent: string };

function offsetOf(upper: THREE.Bone): SocketOffset {
  return {
    x: upper.position.x,
    y: upper.position.y,
    z: upper.position.z,
    parent: upper.parent?.name ?? "",
  };
}

function renameExportBones(root: THREE.Object3D) {
  const names = GARMENT_RIG.bones as readonly string[];
  root.traverse((object) => {
    if (!(object instanceof THREE.Bone)) return;
    if (names.includes(object.name)) return;
    const match = /^(.*)([LR])$/.exec(object.name);
    if (!match) return;
    const dotted = `${match[1]}.${match[2]}`;
    if (names.includes(dotted)) object.name = dotted;
  });
}

function findBone(root: THREE.Object3D, name: string): THREE.Bone | null {
  let found: THREE.Bone | null = null;
  root.traverse((object) => {
    if (object instanceof THREE.Bone && object.name === name) found = object;
  });
  return found;
}

/** Socket-to-upper-arm offset on the procedural diagnostic skeleton. */
export function measureProceduralSockets() {
  const root = new THREE.Group();
  const built = createSkeleton(root);
  return {
    source: "procedural" as const,
    left: offsetOf(built.bones.get("upper_arm.L")!),
    right: offsetOf(built.bones.get("upper_arm.R")!),
  };
}

/** Socket-to-upper-arm offset on the shipped GLB, after the same dot-name restore the renderer uses. */
export async function measureGlbSockets(filePath: string) {
  const gltf = await loadGlbScene(filePath);
  renameExportBones(gltf.scene);
  const left = findBone(gltf.scene, "upper_arm.L");
  const right = findBone(gltf.scene, "upper_arm.R");
  if (!left || !right) throw new Error("GLB is missing an upper arm bone");
  return {
    source: "glb" as const,
    left: offsetOf(left),
    right: offsetOf(right),
  };
}

/** Rest-pose sizes from the shipped GLB after the runtime bone rename. */
export async function measureGlbRestMetrics(filePath: string) {
  const gltf = await loadGlbScene(filePath);
  renameExportBones(gltf.scene);
  gltf.scene.updateMatrixWorld(true);
  const shoulderL = boneWorld(gltf.scene, "shoulder.L");
  const shoulderR = boneWorld(gltf.scene, "shoulder.R");
  const upperL = boneWorld(gltf.scene, "upper_arm.L");
  const elbowL = boneWorld(gltf.scene, "forearm.L");
  const forearm = findBone(gltf.scene, "forearm.L")!;
  const bind = captureArmLengthBind(forearm);
  const wristL = forearm.localToWorld(bind.forearmRest.clone().normalize().multiplyScalar(bind.forearmLength));
  const torso = meshByName(gltf.scene, "torso");
  const sleeveL = meshByName(gltf.scene, "sleeve_L");
  const sleeveR = meshByName(gltf.scene, "sleeve_R");
  const whole = new THREE.Box3().setFromObject(gltf.scene);
  return {
    source: "glb" as const,
    whole: {
      size: { x: whole.max.x - whole.min.x, y: whole.max.y - whole.min.y, z: whole.max.z - whole.min.z },
    },
    shoulderWidth: shoulderL.distanceTo(shoulderR),
    upperArmLengthL: upperL.distanceTo(elbowL),
    forearmLengthL: bind.forearmLength,
    wristAnchor: WRIST_ANCHOR,
    torsoBox: torso ? meshWorldBox(torso) : null,
    sleeveLBox: sleeveL ? meshWorldBox(sleeveL) : null,
    sleeveRBox: sleeveR ? meshWorldBox(sleeveR) : null,
    wristTipL: { x: wristL.x, y: wristL.y, z: wristL.z },
  };
}

/**
 * Controlled arm ratios on the real GLB.
 * Forearm ratio only moves the virtual tip (no wrist bone). Upper ratio moves forearm.position.
 * Sleeve follow is judged from the skinned sleeve_L world bounds.
 */
export async function measureGlbSleeveFollowsForearm(filePath: string, forearmRatio = 1.2, upperRatio = 1.2) {
  const gltf = await loadGlbScene(filePath);
  renameExportBones(gltf.scene);
  const forearm = findBone(gltf.scene, "forearm.L");
  const sleeve = meshByName(gltf.scene, "sleeve_L");
  if (!forearm || !sleeve) throw new Error("GLB is missing forearm.L or sleeve_L");
  const bind = captureArmLengthBind(forearm);
  const sample = (upper: number, fore: number) => {
    applyArmLengths(forearm, bind, upper, fore);
    gltf.scene.updateMatrixWorld(true);
    if (sleeve instanceof THREE.SkinnedMesh) {
      sleeve.skeleton.update();
      sleeve.computeBoundingBox();
    }
    const tip = forearm.localToWorld(bind.forearmRest.clone().normalize().multiplyScalar(bind.forearmLength * fore));
    const elbow = forearm.getWorldPosition(new THREE.Vector3());
    const box = new THREE.Box3().setFromObject(sleeve);
    return { tip, elbow, box };
  };
  const base = sample(1, 1);
  const forearmOnly = sample(1, forearmRatio);
  const upperOnly = sample(upperRatio, 1);
  const tipDeltaForearm = base.tip.distanceTo(forearmOnly.tip);
  const tipDeltaUpper = base.tip.distanceTo(upperOnly.tip);
  const sleeveDelta = (from: typeof base, to: typeof base) => Math.max(
    from.box.min.distanceTo(to.box.min),
    from.box.max.distanceTo(to.box.max),
  );
  const sleeveDeltaForearm = sleeveDelta(base, forearmOnly);
  const sleeveDeltaUpper = sleeveDelta(base, upperOnly);
  return {
    source: "glb" as const,
    forearmRatio,
    upperRatio,
    tipDeltaForearm,
    tipDeltaUpper,
    sleeveDeltaForearm,
    sleeveDeltaUpper,
    elbowDeltaUpper: base.elbow.distanceTo(upperOnly.elbow),
    wristAnchor: WRIST_ANCHOR,
    cuffVerticesUsed: CUFF_MESH_USED,
    /** Forearm ratio has no wrist bone; mesh need not grow with the virtual tip. */
    sleeveFollowsForearmTip: sleeveDeltaForearm > tipDeltaForearm * 0.25,
    /** Upper ratio moves the elbow bone; skinned sleeve should move if weights bind to the chain. */
    sleeveFollowsUpperLength: sleeveDeltaUpper > tipDeltaUpper * 0.25,
  };
}

/**
 * One reachable pose. Calibration length starts at the MediaPipe shoulder landmark.
 * The solver target and the skeleton length start at the upper-arm origin.
 */
export function compareArmLengthStarts() {
  const root = new THREE.Group();
  const built = createSkeleton(root);
  root.updateMatrixWorld(true);
  const shoulder = built.bones.get("shoulder.L")!;
  const upper = built.bones.get("upper_arm.L")!;
  const forearm = built.bones.get("forearm.L")!;
  const bind = captureArmLengthBind(forearm);
  const socket = offsetOf(upper);
  const mediaShoulder = { x: 0.18, y: 0.05, z: -0.02 };
  const mediaElbow = { x: 0.2, y: -0.22, z: 0.03 };
  const calibrationLength = worldLength(mediaShoulder, mediaElbow);
  root.updateMatrixWorld(true);
  const origin = root.worldToLocal(upper.getWorldPosition(new THREE.Vector3()));
  const elbow = origin.clone().add(bind.upperRest.clone().normalize().multiplyScalar(bind.upperLength));
  const wrist = elbow.clone().add(new THREE.Vector3(-0.05, -bind.forearmLength, 0));
  const solved = solveArmChain({
    chain: { root: built.rootBone, shoulder, upper, forearm },
    bind,
    memory: createArmSolverMemory(),
    elbowTarget: elbow,
    wristTarget: wrist,
    upperRatio: 1,
    forearmRatio: 1,
    dtSeconds: 1 / 30,
    quaternionTau: null,
    solveUpper: true,
    solveForearm: true,
  });
  const groupScale = 1;
  return {
    socket,
    wristAnchor: WRIST_ANCHOR,
    cuffVerticesUsed: CUFF_MESH_USED,
    calibration: {
      start: "mediapipe-shoulder-landmark",
      unit: "mediapipe-world",
      length: calibrationLength,
    },
    solverTarget: {
      start: "upper-arm-origin",
      unit: "bind-skeleton",
      length: solved.upperTarget,
    },
    skeleton: {
      start: "upper-arm-origin",
      unit: "bind-skeleton",
      length: solved.upperActual,
    },
    effective: {
      start: "upper-arm-origin",
      unit: "renderer-after-group-scale",
      groupScale,
      length: solved.upperActual * groupScale,
    },
  };
}
