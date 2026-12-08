import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { applyArmLengths, captureArmLengthBind, createArmSolverMemory, solveArmChain } from "./arm-solver";
import { bindGarmentSkeleton } from "./garment-3d";
import { worldLength } from "./tryon-calibration";
import { createSkeleton, type BoneMap } from "./garment-mesh";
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

export const WRIST_ANCHOR = "wrist bone";
export const CUFF_MESH_USED = true;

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

/** Same rename + shared rebind path the live renderer uses before measuring mesh. */
function prepareGlbForRuntimeMetrics(root: THREE.Object3D) {
  renameExportBones(root);
  const bones: BoneMap = new Map();
  for (const name of GARMENT_RIG.bones) {
    const bone = findBone(root, name);
    if (!bone) throw new Error(`GLB missing required bone: ${name}`);
    bones.set(name, bone);
  }
  const meshes: THREE.SkinnedMesh[] = [];
  root.traverse((object) => {
    if (object instanceof THREE.SkinnedMesh) meshes.push(object);
  });
  bindGarmentSkeleton(root, bones, meshes);
  root.updateMatrixWorld(true);
  return { bones, meshes };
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
  prepareGlbForRuntimeMetrics(gltf.scene);
  const left = findBone(gltf.scene, "upper_arm.L");
  const right = findBone(gltf.scene, "upper_arm.R");
  if (!left || !right) throw new Error("GLB is missing an upper arm bone");
  return {
    source: "glb" as const,
    left: offsetOf(left),
    right: offsetOf(right),
  };
}

/** Rest-pose sizes from the shipped GLB after the runtime bone rename + rebind. */
export async function measureGlbRestMetrics(filePath: string) {
  const gltf = await loadGlbScene(filePath);
  prepareGlbForRuntimeMetrics(gltf.scene);
  gltf.scene.updateMatrixWorld(true);
  const shoulderL = boneWorld(gltf.scene, "shoulder.L");
  const shoulderR = boneWorld(gltf.scene, "shoulder.R");
  const upperL = boneWorld(gltf.scene, "upper_arm.L");
  const elbowL = boneWorld(gltf.scene, "forearm.L");
  const forearm = findBone(gltf.scene, "forearm.L")!;
  const wristBone = findBone(gltf.scene, "wrist.L");
  const bind = captureArmLengthBind(forearm);
  const wristL = wristBone
    ? wristBone.getWorldPosition(new THREE.Vector3())
    : forearm.localToWorld(bind.forearmRest.clone().normalize().multiplyScalar(bind.forearmLength));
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
    hasWristBone: Boolean(wristBone),
    torsoBox: torso ? meshWorldBox(torso) : null,
    sleeveLBox: sleeveL ? meshWorldBox(sleeveL) : null,
    sleeveRBox: sleeveR ? meshWorldBox(sleeveR) : null,
    wristTipL: { x: wristL.x, y: wristL.y, z: wristL.z },
  };
}

function skinLaneIndex(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, vertex: number, lane: 0 | 1 | 2 | 3) {
  return lane === 0 ? attr.getX(vertex)
    : lane === 1 ? attr.getY(vertex)
      : lane === 2 ? attr.getZ(vertex)
        : attr.getW(vertex);
}

/**
 * World-space centroid of sleeve vertices that weight primarily to the wrist bone.
 * `SkinnedMesh.getVertexPosition` returns skinned positions in mesh-local space;
 * convert with `localToWorld` before comparing to a wrist bone world position.
 */
export function cuffCentroidWorld(sleeve: THREE.SkinnedMesh, wristBoneIndex: number) {
  sleeve.updateWorldMatrix(true, false);
  const skinIndex = sleeve.geometry.getAttribute("skinIndex");
  const skinWeight = sleeve.geometry.getAttribute("skinWeight");
  const sum = new THREE.Vector3();
  const skinnedLocal = new THREE.Vector3();
  let count = 0;
  for (let i = 0; i < skinIndex.count; i += 1) {
    let wristWeight = 0;
    for (const lane of [0, 1, 2, 3] as const) {
      if (skinLaneIndex(skinIndex, i, lane) === wristBoneIndex) {
        wristWeight += skinLaneIndex(skinWeight, i, lane);
      }
    }
    if (wristWeight < 0.7) continue;
    sleeve.getVertexPosition(i, skinnedLocal);
    sleeve.localToWorld(skinnedLocal);
    sum.add(skinnedLocal);
    count += 1;
  }
  if (count === 0) return null;
  return { centroid: sum.multiplyScalar(1 / count), samples: count };
}

/**
 * Controlled arm ratios on the real GLB (runtime bone rename path).
 * Forearm ratio moves the wrist bone; cuff follow uses wrist-weighted vertices, not AABB alone.
 */
export async function measureGlbSleeveFollowsForearm(filePath: string, forearmRatio = 1.2, upperRatio = 1.2) {
  const gltf = await loadGlbScene(filePath);
  prepareGlbForRuntimeMetrics(gltf.scene);
  const forearm = findBone(gltf.scene, "forearm.L");
  const wristBone = findBone(gltf.scene, "wrist.L");
  const sleeve = meshByName(gltf.scene, "sleeve_L");
  if (!forearm || !sleeve) throw new Error("GLB is missing forearm.L or sleeve_L");
  if (!(sleeve instanceof THREE.SkinnedMesh)) throw new Error("sleeve_L is not skinned");
  const bind = captureArmLengthBind(forearm);
  const wristIndex = wristBone ? sleeve.skeleton.bones.indexOf(wristBone) : -1;
  const sample = (upper: number, fore: number) => {
    applyArmLengths(forearm, bind, upper, fore);
    gltf.scene.updateMatrixWorld(true);
    sleeve.skeleton.update();
    sleeve.computeBoundingBox();
    const tip = wristBone
      ? wristBone.getWorldPosition(new THREE.Vector3())
      : forearm.localToWorld(bind.forearmRest.clone().normalize().multiplyScalar(bind.forearmLength * fore));
    const elbow = forearm.getWorldPosition(new THREE.Vector3());
    const box = new THREE.Box3().setFromObject(sleeve);
    const cuff = wristIndex >= 0 ? cuffCentroidWorld(sleeve, wristIndex) : null;
    return {
      tip,
      elbow,
      box,
      cuff: cuff?.centroid ?? null,
      cuffSamples: cuff?.samples ?? 0,
      cuffToWrist: cuff ? cuff.centroid.distanceTo(tip) : null,
    };
  };
  const base = sample(1, 1);
  const forearmOnly = sample(1, forearmRatio);
  const upperOnly = sample(upperRatio, 1);
  const tipDeltaForearm = base.tip.distanceTo(forearmOnly.tip);
  const tipDeltaUpper = base.tip.distanceTo(upperOnly.tip);
  const cuffDeltaForearm = base.cuff && forearmOnly.cuff ? base.cuff.distanceTo(forearmOnly.cuff) : 0;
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
    cuffDeltaForearm,
    cuffToWristBind: base.cuffToWrist,
    cuffToWristForearmScaled: forearmOnly.cuffToWrist,
    elbowDeltaUpper: base.elbow.distanceTo(upperOnly.elbow),
    wristAnchor: WRIST_ANCHOR,
    cuffVerticesUsed: CUFF_MESH_USED && wristIndex >= 0,
    /** Cuff centroid (or sleeve AABB fallback) follows forearm length change. */
    sleeveFollowsForearmTip: cuffDeltaForearm > tipDeltaForearm * 0.25
      || sleeveDeltaForearm > tipDeltaForearm * 0.25,
    /** Upper ratio moves the elbow bone; skinned sleeve should move if weights bind to the chain. */
    sleeveFollowsUpperLength: sleeveDeltaUpper > tipDeltaUpper * 0.25,
  };
}

export type CuffParentTransform = {
  position?: THREE.Vector3;
  quaternion?: THREE.Quaternion;
  scale?: number;
};

/**
 * Cuff↔wrist distance on the shipped GLB after runtime rebind, with an optional
 * rigid parent transform. Independent check: wrist bone world vs skinned cuff
 * centroid converted local→world (not a replay of the production expected value).
 */
export async function measureGlbCuffToWrist(
  filePath: string,
  options: { side?: "L" | "R"; forearmRatio?: number; parent?: CuffParentTransform } = {},
) {
  const side = options.side ?? "L";
  const forearmRatio = options.forearmRatio ?? 1;
  const gltf = await loadGlbScene(filePath);
  const holder = new THREE.Group();
  holder.name = "cuff_measure_parent";
  holder.add(gltf.scene);
  if (options.parent?.position) holder.position.copy(options.parent.position);
  if (options.parent?.quaternion) holder.quaternion.copy(options.parent.quaternion);
  if (options.parent?.scale !== undefined) holder.scale.setScalar(options.parent.scale);
  prepareGlbForRuntimeMetrics(gltf.scene);
  const forearm = findBone(gltf.scene, `forearm.${side}`);
  const wristBone = findBone(gltf.scene, `wrist.${side}`);
  const sleeve = meshByName(gltf.scene, side === "L" ? "sleeve_L" : "sleeve_R");
  if (!forearm || !wristBone || !(sleeve instanceof THREE.SkinnedMesh)) {
    throw new Error(`GLB missing forearm/wrist/sleeve for side ${side}`);
  }
  const bind = captureArmLengthBind(forearm);
  applyArmLengths(forearm, bind, 1, forearmRatio);
  holder.updateMatrixWorld(true);
  sleeve.skeleton.update();
  const wristIndex = sleeve.skeleton.bones.indexOf(wristBone);
  if (wristIndex < 0) throw new Error("wrist bone is not in the rebound skeleton");
  const cuff = cuffCentroidWorld(sleeve, wristIndex);
  if (!cuff) throw new Error("no wrist-weighted cuff vertices");
  const tip = wristBone.getWorldPosition(new THREE.Vector3());
  // Independent mesh-local tip: bind wrist offset transformed by forearm only (no cuff path).
  const tipFromBind = forearm.localToWorld(
    bind.forearmRest.clone().normalize().multiplyScalar(bind.forearmLength * forearmRatio),
  );
  return {
    side,
    forearmRatio,
    parentScale: options.parent?.scale ?? 1,
    cuffSamples: cuff.samples,
    cuffToWristWorld: cuff.centroid.distanceTo(tip),
    wristBoneToBindTip: tip.distanceTo(tipFromBind),
    unit: "world" as const,
  };
}

/**
 * Solve a bent pose on the shipped GLB (runtime rebind) and report skeleton
 * residuals plus cuff↔wrist mesh error. Separates type-B (skeleton vs target)
 * from type-C (cuff mesh vs wrist bone).
 */
export async function measureGlbArmSolveAndCuff(
  filePath: string,
  options: {
    side?: "L" | "R";
    parent?: CuffParentTransform;
    /** When true, elbow hint disagrees with the reachable wrist. */
    inconsistentElbow?: boolean;
  } = {},
) {
  const side = options.side ?? "L";
  const gltf = await loadGlbScene(filePath);
  const holder = new THREE.Group();
  holder.add(gltf.scene);
  if (options.parent?.position) holder.position.copy(options.parent.position);
  if (options.parent?.quaternion) holder.quaternion.copy(options.parent.quaternion);
  if (options.parent?.scale !== undefined) holder.scale.setScalar(options.parent.scale);
  const { bones } = prepareGlbForRuntimeMetrics(gltf.scene);
  const shoulder = bones.get(`shoulder.${side}`)!;
  const upper = bones.get(`upper_arm.${side}`)!;
  const forearm = bones.get(`forearm.${side}`)!;
  const wristBone = bones.get(`wrist.${side}`)!;
  const sleeve = meshByName(gltf.scene, side === "L" ? "sleeve_L" : "sleeve_R");
  if (!(sleeve instanceof THREE.SkinnedMesh)) throw new Error("sleeve mesh missing");
  const root = bones.get("root") ?? gltf.scene;
  const bind = captureArmLengthBind(forearm);
  holder.updateMatrixWorld(true);
  const origin = root.worldToLocal(upper.getWorldPosition(new THREE.Vector3()));
  const out = side === "L" ? new THREE.Vector3(-1, -0.4, 0.2) : new THREE.Vector3(1, -0.4, 0.2);
  const fore = new THREE.Vector3(0, -0.3, 1);
  const elbowTarget = origin.clone().add(out.clone().normalize().multiplyScalar(bind.upperLength));
  const wristTarget = elbowTarget.clone().add(fore.clone().normalize().multiplyScalar(bind.forearmLength));
  const elbowHint = options.inconsistentElbow
    ? origin.clone().add(new THREE.Vector3(side === "L" ? -1 : 1, 0, 0).multiplyScalar(bind.upperLength))
    : elbowTarget;
  const solved = solveArmChain({
    chain: { root: root as THREE.Bone, shoulder, upper, forearm },
    bind,
    memory: createArmSolverMemory(),
    elbowTarget: elbowHint,
    wristTarget,
    upperRatio: 1,
    forearmRatio: 1,
    dtSeconds: 1,
    quaternionTau: null,
    solveUpper: true,
    solveForearm: true,
  });
  holder.updateMatrixWorld(true);
  sleeve.skeleton.update();
  const wristIndex = sleeve.skeleton.bones.indexOf(wristBone);
  const cuff = cuffCentroidWorld(sleeve, wristIndex);
  const tip = wristBone.getWorldPosition(new THREE.Vector3());
  return {
    side,
    reachClass: solved.reachClass,
    sideClass: solved.sideClass,
    wristResidual: solved.wrist.distanceTo(wristTarget),
    elbowResidual: solved.elbow.distanceTo(elbowHint),
    cuffToWristWorld: cuff ? cuff.centroid.distanceTo(tip) : null,
    cuffSamples: cuff?.samples ?? 0,
    upperActual: solved.upperActual,
    forearmActual: solved.forearmActual,
    unit: "root-local / world" as const,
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
