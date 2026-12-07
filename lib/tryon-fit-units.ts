import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { captureArmLengthBind, createArmSolverMemory, solveArmChain } from "./arm-solver";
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

function findBone(root: THREE.Object3D, name: string) {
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
  const bytes = readFileSync(filePath);
  const loader = new GLTFLoader();
  const gltf = await new Promise<GLTF>((resolve, reject) => {
    loader.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "", resolve, reject);
  });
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
