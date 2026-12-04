import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { GarmentPose, Garment3DRenderer } from "./garment-3d";
import { computeAnchorFit } from "./tryon-anchors";
import * as cameraFunctions from "./tryon-camera";
import {
  FOV_BASELINE,
  FOV_DECISION,
  ORIENTATION_BASELINE_CONTEXT as baseline,
  TURN_BASELINE,
  TURN_AFTER,
  TURN_WITH_EXISTING_ROLL,
} from "./tryon-orientation-baseline";
import {
  createTurnFixture,
  decideFov,
  FOV_SWEEP_DEG,
  measureLockedFov,
  measureFovSweep,
  measureTurn,
  ORIENTATION_FIXTURE,
  pixelDistance,
  projectShoulders,
  TURN_ANGLES_DEG,
  worldShoulders,
  ARM_SCENARIOS,
  skeletonPoseFixture,
  type FovMeasurement,
} from "./tryon-orientation-fixture";

const PIXEL_TOLERANCE = 0.001;
const SCALE_TOLERANCE = 0.000001;
const WORLD_TOLERANCE = 0.000001; // renderer units
const ANGLE_TOLERANCE = 0.000001; // radians

// Keep real Three.js transforms and skeleton. Only the GPU/drawing boundary is
// stubbed so updatePose itself can be exercised in Node without a webcam/WebGL.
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
    return { root, bones: built.bones, skeleton: built.skeleton, meshes: [], textures: [],
      collar: new three.Mesh(new three.BufferGeometry(), new three.MeshStandardMaterial()) };
  } };
});

function close(actual: number, expected: number, tolerance: number) {
  expect(Number.isFinite(actual)).toBe(true);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
}

function closeArray(actual: readonly number[], expected: readonly number[], tolerance: number) {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, index) => close(value, expected[index], tolerance));
}

function hierarchySnapshot(group: THREE.Group) {
  group.updateMatrixWorld(true);
  const transforms: number[][] = [];
  group.traverse((node) => transforms.push([
    ...node.position.toArray(), ...node.quaternion.toArray(), ...node.scale.toArray(), ...node.matrixWorld.elements,
  ]));
  return transforms;
}

function expectFovRow(actual: FovMeasurement, stored: FovMeasurement) {
  expect(actual.fovDeg).toBe(stored.fovDeg);
  for (const key of ["leftErrorPx", "rightErrorPx", "maxErrorPx"] as const) {
    close(actual[key], stored[key], PIXEL_TOLERANCE);
  }
  close(actual.maxErrorPx, Math.max(actual.leftErrorPx, actual.rightErrorPx), PIXEL_TOLERANCE);
  close(actual.leftErrorPctFrontal, stored.leftErrorPctFrontal, 100 * PIXEL_TOLERANCE / 120);
  close(actual.rightErrorPctFrontal, stored.rightErrorPctFrontal, 100 * PIXEL_TOLERANCE / 120);
}

describe("Phase 2 Plan 01: frozen before-change turn baseline", () => {
  it("pins camera, stage, bind anchors and independent frontal target geometry", () => {
    const fixture = createTurnFixture(0);
    for (const key of Object.keys(ORIENTATION_FIXTURE) as (keyof typeof ORIENTATION_FIXTURE)[]) {
      expect(ORIENTATION_FIXTURE[key]).toBe(baseline[key]);
    }
    expect(fixture.camera.fov).toBe(baseline.verticalFovDeg);
    expect(fixture.camera.aspect).toBe(400 / 360);
    expect(fixture.camera.near).toBe(baseline.cameraNear);
    expect(fixture.camera.far).toBe(baseline.cameraFar);
    close(fixture.rig.modelShoulderWidth, baseline.modelShoulderWidth, WORLD_TOLERANCE);
    closeArray(fixture.rig.shoulderLocal.toArray(), baseline.shoulderLocal, WORLD_TOLERANCE);
    close(fixture.referenceScale, baseline.frontalScale, SCALE_TOLERANCE);
    closeArray(fixture.rig.group.position.toArray(), baseline.frontalPosition, WORLD_TOLERANCE);
    closeArray(fixture.rig.group.quaternion.toArray(), baseline.frontalQuaternion, ANGLE_TOLERANCE);
    close(pixelDistance(fixture.target.left, { x: 160, y: 150 }), 0, PIXEL_TOLERANCE);
    close(pixelDistance(fixture.target.right, { x: 280, y: 150 }), 0, PIXEL_TOLERANCE);
  });

  it.each(TURN_ANGLES_DEG)("keeps reference body width, scale and shoulder pivot fixed at %s degrees", (yaw) => {
    const fixture = createTurnFixture(yaw);
    const world = worldShoulders(fixture.reference);
    const mid = world.left.clone().add(world.right).multiplyScalar(0.5);
    close(mid.distanceTo(fixture.pivot), 0, WORLD_TOLERANCE);
    close(mid.z, -1.6, WORLD_TOLERANCE);
    close(world.left.distanceTo(world.right), baseline.modelShoulderWidth * baseline.frontalScale, WORLD_TOLERANCE);
    closeArray(fixture.reference.group.scale.toArray(), Array(3).fill(baseline.frontalScale), SCALE_TOLERANCE);
    const desiredRotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(yaw));
    close(fixture.reference.group.quaternion.angleTo(desiredRotation), 0, ANGLE_TOLERANCE);

    // Independent pinhole check of both actual reference joints; no placement helper.
    const focal = 360 / (2 * Math.tan(55 * Math.PI / 360));
    for (const side of ["left", "right"] as const) {
      close(fixture.target[side].x, 200 + focal * world[side].x / -world[side].z, PIXEL_TOLERANCE);
      close(fixture.target[side].y, 180 - focal * world[side].y / -world[side].z, PIXEL_TOLERANCE);
    }
  });

  it.each(TURN_BASELINE)("reproduces scale and actual joint residuals at $yawDeg degrees", (stored) => {
    const fixture = createTurnFixture(stored.yawDeg);
    const actual = measureTurn(fixture);
    expect(actual.yawDeg).toBe(stored.yawDeg);
    close(actual.scale, stored.scale, SCALE_TOLERANCE);
    close(actual.scaleRatio, stored.scaleRatio, SCALE_TOLERANCE);
    close(actual.trackedYawRad, stored.trackedYawRad, ANGLE_TOLERANCE);
    for (const key of ["targetSpanPx", "modelSpanPx", "leftErrorPx", "rightErrorPx"] as const) {
      close(actual[key], stored[key], PIXEL_TOLERANCE);
    }
    for (const key of ["leftErrorPctFrontal", "rightErrorPctFrontal"] as const) {
      close(actual[key], stored[key], 100 * PIXEL_TOLERANCE / 120);
    }
    close(actual.leftErrorPctFrontal, 100 * actual.leftErrorPx / 120, SCALE_TOLERANCE);
    close(actual.rightErrorPctFrontal, 100 * actual.rightErrorPx / 120, SCALE_TOLERANCE);
    const projected = projectShoulders(fixture.rig, fixture.camera);
    close(actual.leftErrorPx, pixelDistance(projected.left, fixture.target.left), PIXEL_TOLERANCE);
    close(actual.rightErrorPx, pixelDistance(projected.right, fixture.target.right), PIXEL_TOLERANCE);
    if (stored.yawDeg === 0) {
      expect(actual.leftErrorPx).toBeLessThan(1);
      expect(actual.rightErrorPx).toBeLessThan(1);
    }
    if (Math.abs(stored.yawDeg) === 30) {
      expect(actual.scaleRatio).toBeLessThan(1);
      expect(actual.modelSpanPx).toBeLessThan(actual.targetSpanPx);
    }
    // Placement uses known yaw, not the measured gain output (a different quantity).
    close(fixture.rig.group.rotation.y, THREE.MathUtils.degToRad(stored.yawDeg), ANGLE_TOLERANCE);
  });

  it("keeps the MediaPipe depth convention and synthetic meter width explicit", () => {
    for (const yaw of [-30, 0, 30]) {
      const fixture = createTurnFixture(yaw);
      const { left, right } = fixture.mediaWorld;
      close(left.distanceTo(right), 0.4, 1e-6); // synthetic estimated meters
      close(left.clone().add(right).length(), 0, 1e-6);
      const world = worldShoulders(fixture.reference);
      const expectedZDelta = -(world.left.z - world.right.z) / world.left.distanceTo(world.right) * 0.4;
      close(left.z - right.z, expectedZDelta, 1e-6);
      close(measureTurn(fixture).trackedYawRad, -0.4 * Math.sin(THREE.MathUtils.degToRad(yaw)) * 1.2, ANGLE_TOLERANCE);
    }
  });

  it("measures moved actual shoulder bones rather than reusing desired landmarks", () => {
    const fixture = createTurnFixture(0);
    const targets = structuredClone(fixture.target);
    fixture.rig.bones.get("shoulder.L")!.position.y += 0.05;
    const changed = measureTurn(fixture);
    expect(changed.leftErrorPx).toBeGreaterThan(5);
    expect(changed.rightErrorPx).toBeLessThan(0.001);
    expect(fixture.target).toEqual(targets);
  });
});

describe("Phase 2 Plan 02: locked-placement FOV sweep", () => {
  it.each(FOV_SWEEP_DEG)("changes only the test camera FOV to %s degrees", (fov) => {
    const fixture = createTurnFixture(0);
    const before = hierarchySnapshot(fixture.rig.group);
    const targets = structuredClone(fixture.target);
    const camera = fixture.camera.clone();
    camera.fov = fov;
    camera.updateProjectionMatrix();
    expect(camera.position.toArray()).toEqual(fixture.camera.position.toArray());
    expect(camera.quaternion.toArray()).toEqual(fixture.camera.quaternion.toArray());
    expect([camera.aspect, camera.near, camera.far, camera.zoom]).toEqual([
      fixture.camera.aspect, baseline.cameraNear, baseline.cameraFar, fixture.camera.zoom,
    ]);
    const placementSpy = vi.spyOn(cameraFunctions, "perspectiveShoulderPlacement");
    try {
      const row = measureLockedFov(fixture, camera);
      expect(placementSpy).not.toHaveBeenCalled();
      expectFovRow(row, FOV_BASELINE.find((stored) => stored.fovDeg === fov)!);
    } finally {
      placementSpy.mockRestore();
    }
    expect(hierarchySnapshot(fixture.rig.group)).toEqual(before);
    expect(fixture.target).toEqual(targets);
    expect(fixture.camera.fov).toBe(55);
    close(fixture.rig.group.scale.x, baseline.frontalScale, SCALE_TOLERANCE);
    closeArray(fixture.rig.root.position.toArray(), baseline.rootPosition, WORLD_TOLERANCE);
    closeArray(fixture.rig.root.quaternion.toArray(), baseline.rootQuaternion, ANGLE_TOLERANCE);
    closeArray(fixture.rig.root.scale.toArray(), baseline.rootScale, SCALE_TOLERANCE);
  });

  it("reproduces all frozen FOV rows and the synthetic keep-55 decision without refitting", () => {
    const fixture = createTurnFixture(0);
    const before = hierarchySnapshot(fixture.rig.group);
    const placementSpy = vi.spyOn(cameraFunctions, "perspectiveShoulderPlacement");
    let rows: FovMeasurement[];
    try {
      rows = measureFovSweep(fixture);
      expect(placementSpy).not.toHaveBeenCalled();
    } finally {
      placementSpy.mockRestore();
    }
    expect(rows.length).toBe(3);
    rows.forEach((row, index) => expectFovRow(row, FOV_BASELINE[index]));
    expect(hierarchySnapshot(fixture.rig.group)).toEqual(before);
    const frontal = rows.find((row) => row.fovDeg === 55)!;
    expect(frontal.leftErrorPx).toBeLessThan(1);
    expect(frontal.rightErrorPx).toBeLessThan(1);
    for (const row of rows.filter((row) => row.fovDeg !== 55)) {
      expect(row.maxErrorPx - frontal.maxErrorPx).toBeGreaterThan(PIXEL_TOLERANCE);
    }
    expect(decideFov(rows)).toBe(FOV_DECISION.status);
    expect(FOV_DECISION.runtimeVerticalFovDeg).toBe(fixture.camera.fov);
    expect(FOV_DECISION.deviceIntrinsicsVerified).toBe(false);
  });

  it("requests investigation for a frontal failure, invalid residual or incomplete sweep", () => {
    for (const side of ["leftErrorPx", "rightErrorPx"] as const) {
      const rows = FOV_BASELINE.map((row) => ({ ...row }));
      rows[1][side] = 1; // acceptance is strictly below 1 px for each shoulder
      expect(decideFov(rows)).toBe("investigate");
      rows[1][side] = NaN;
      expect(decideFov(rows)).toBe("investigate");
    }
    expect(decideFov(FOV_BASELINE.filter((row) => row.fovDeg !== 55))).toBe("investigate");
    expect(decideFov([FOV_BASELINE[1]])).toBe("investigate");
  });
});

function refitOriented(fixture: ReturnType<typeof createTurnFixture>) {
  const { rig, camera, target } = fixture;
  const placement = cameraFunctions.perspectiveShoulderPlacement({
    camera, stageWidth: 400, stageHeight: 360,
    shoulderMidX: (target.left.x + target.right.x) / 2,
    shoulderMidY: (target.left.y + target.right.y) / 2,
    shoulderSpanPx: pixelDistance(target.left, target.right),
    shoulderLocal: rig.shoulderLocal, modelShoulderWidth: rig.modelShoulderWidth,
    orientation: { left: target.left, right: target.right,
      quaternion: rig.group.quaternion, bindShoulderSpan: rig.bindShoulderSpan },
  });
  if (placement) {
    rig.group.position.copy(placement.position);
    rig.group.scale.setScalar(placement.scale);
    rig.group.updateMatrixWorld(true);
  }
  return placement;
}

describe("Phase 2 Plan 03-04: scale compensation and vector yaw", () => {
  it.each(TURN_ANGLES_DEG)("keeps fixed body scale with known yaw %s degrees", (angle) => {
    const fixture = createTurnFixture(angle, "known-yaw");
    const measured = measureTurn(fixture);
    // Exact synthetic geometry: much tighter than the 1% supported-turn gate.
    close(measured.scale, baseline.frontalScale, SCALE_TOLERANCE);
    close(measured.scaleRatio, 1, SCALE_TOLERANCE);
    expect(measured.leftErrorPx).toBeLessThan(PIXEL_TOLERANCE);
    expect(measured.rightErrorPx).toBeLessThan(PIXEL_TOLERANCE);
  });

  it.each(TURN_ANGLES_DEG)("uses tracked vector yaw exactly once at %s degrees", (angle) => {
    const fixture = createTurnFixture(angle, "tracked");
    const measured = measureTurn(fixture);
    expect(fixture.heading.status).toBe("supported");
    close(measured.trackedYawRad, THREE.MathUtils.degToRad(angle), ANGLE_TOLERANCE);
    close(measured.scaleRatio, 1, SCALE_TOLERANCE);
    expect(measured.leftErrorPx).toBeLessThan(PIXEL_TOLERANCE);
    expect(measured.rightErrorPx).toBeLessThan(PIXEL_TOLERANCE);
    if (angle !== 0) expect(measured.modelSpanPx).toBeLessThan(120);
  });

  it("shows that the old gain/sign still misses after scale has been stabilized", () => {
    for (const stored of TURN_BASELINE.filter((row) => Math.abs(row.yawDeg) === 30)) {
      const fixture = createTurnFixture(stored.yawDeg, "tracked");
      fixture.rig.group.rotation.set(0, stored.trackedYawRad, 0);
      const wrong = measureTurn(fixture);
      expect(Math.max(wrong.leftErrorPx, wrong.rightErrorPx)).toBeGreaterThan(3);
    }
  });

  it("follows camera distance and sideways motion rather than locking apparent size", () => {
    for (const angle of [-30, 0, 30]) {
      const fixture = createTurnFixture(angle, "tracked");
      // Translate the real reference body, then project new observations.
      fixture.reference.group.position.x += 0.185090506863;
      fixture.target = projectShoulders(fixture.reference, fixture.camera);
      const shifted = refitOriented(fixture)!;
      close(shifted.scale, fixture.referenceScale, SCALE_TOLERANCE);
      const joints = projectShoulders(fixture.rig, fixture.camera);
      expect(pixelDistance(joints.left, fixture.target.left)).toBeLessThan(PIXEL_TOLERANCE);
      expect(pixelDistance(joints.right, fixture.target.right)).toBeLessThan(PIXEL_TOLERANCE);
      fixture.reference.group.position.z -= 0.4; // -1.6 -> -2.0, same physical body
      fixture.target = projectShoulders(fixture.reference, fixture.camera);
      const farther = refitOriented(fixture)!;
      close(farther.scale / shifted.scale, 0.8, SCALE_TOLERANCE);
    }
  });

  it("accounts for a nonzero rotated root offset without a second scale factor", () => {
    const fixture = createTurnFixture(30, "tracked");
    for (const rig of [fixture.reference, fixture.rig]) {
      rig.root.position.set(0.02, -0.04, 0.03);
      rig.shoulderLocal.add(rig.root.position);
    }
    fixture.reference.group.position.copy(fixture.pivot).sub(
      fixture.reference.shoulderLocal.clone().multiplyScalar(fixture.referenceScale)
        .applyQuaternion(fixture.reference.group.quaternion),
    );
    // The runtime fixes ROOT z, not shoulder-midpoint z. A nonzero rotated
    // midpoint changes shoulder depth; keep this reference representable.
    fixture.reference.group.position.z = ORIENTATION_FIXTURE.shoulderPlaneZ;
    fixture.target = projectShoulders(fixture.reference, fixture.camera);
    const result = refitOriented(fixture)!;
    close(result.scale, fixture.referenceScale, SCALE_TOLERANCE);
    const actual = projectShoulders(fixture.rig, fixture.camera);
    expect(pixelDistance(actual.left, fixture.target.left)).toBeLessThan(PIXEL_TOLERANCE);
    expect(pixelDistance(actual.right, fixture.target.right)).toBeLessThan(PIXEL_TOLERANCE);
  });

  it("is independent of estimated world shoulder width and rejects invalid geometry", () => {
    for (const width of [0.25, 0.4, 0.6]) {
      const fixture = createTurnFixture(30, "tracked");
      const yaw = cameraFunctions.trackedGroupYaw(
        fixture.mediaWorld.left.clone().multiplyScalar(width / 0.4),
        fixture.mediaWorld.right.clone().multiplyScalar(width / 0.4),
      );
      close(yaw.yaw, Math.PI / 6, ANGLE_TOLERANCE);
    }
    expect(cameraFunctions.trackedGroupYaw({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }).status).toBe("invalid_shoulders");
    expect(cameraFunctions.trackedGroupYaw({ x: NaN, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }).status).toBe("invalid_shoulders");
    const invalid = createTurnFixture(0, "tracked");
    invalid.target.right.x = invalid.target.left.x;
    invalid.target.right.y = invalid.target.left.y;
    expect(refitOriented(invalid)).toBeNull();
  });

  it.each(TURN_AFTER)("reproduces the stored post-change row at $yawDeg degrees", (stored) => {
    const actual = measureTurn(createTurnFixture(stored.yawDeg, "tracked"));
    close(actual.trackedYawRad, stored.trackedYawRad, ANGLE_TOLERANCE);
    close(actual.scale, stored.scale, SCALE_TOLERANCE);
    close(actual.scaleRatio, stored.scaleRatio, SCALE_TOLERANCE);
    for (const key of ["targetSpanPx", "modelSpanPx", "leftErrorPx", "rightErrorPx"] as const) {
      close(actual[key], stored[key], PIXEL_TOLERANCE);
    }
    close(actual.leftErrorPctFrontal, stored.leftErrorPctFrontal, 100 * PIXEL_TOLERANCE / 120);
    close(actual.rightErrorPctFrontal, stored.rightErrorPctFrontal, 100 * PIXEL_TOLERANCE / 120);
  });
});

function poseFor(fixture: ReturnType<typeof createTurnFixture>): GarmentPose {
  const point = (p: { x: number; y: number }) => ({ ...p, visibility: 1 });
  const { target, mediaWorld } = fixture;
  const world = (p: THREE.Vector3, y: number) => ({ x: p.x, y: p.y + y, z: p.z, visibility: 1 });
  return {
    leftShoulder: point(target.left), rightShoulder: point(target.right),
    leftElbow: point({ x: target.left.x - 20, y: 210 }), rightElbow: point({ x: target.right.x + 20, y: 210 }),
    leftWrist: point({ x: target.left.x - 10, y: 270 }), rightWrist: point({ x: target.right.x + 10, y: 270 }),
    leftHip: point({ x: 180, y: 270 }), rightHip: point({ x: 260, y: 270 }),
    world: {
      leftShoulder: world(mediaWorld.left, 0), rightShoulder: world(mediaWorld.right, 0),
      leftElbow: world(mediaWorld.left, 0.3), rightElbow: world(mediaWorld.right, 0.3),
      leftWrist: world(mediaWorld.left, 0.6), rightWrist: world(mediaWorld.right, 0.6),
      leftHip: world(mediaWorld.left, 0.6), rightHip: world(mediaWorld.right, 0.6),
    },
  };
}

async function withRenderer(work: (renderer: Garment3DRenderer, setNow: (at: number) => void) => void | Promise<void>) {
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  const { createGarment3DRenderer } = await import("./garment-3d");
  const renderer = await createGarment3DRenderer({} as HTMLCanvasElement, { productName: "test", color: "#111111" });
  try { await work(renderer, (at) => { clock.mockReturnValue(at); }); }
  finally { renderer.dispose(); clock.mockRestore(); vi.unstubAllGlobals(); }
}

describe("live updatePose integration with real skeleton transforms", () => {
  it("runs vector yaw and projection, reports unsupported turns, expires hold and recovers", () => withRenderer((renderer, setNow) => {
      for (const stored of TURN_AFTER) {
        const angle = stored.yawDeg;
        const pose = poseFor(createTurnFixture(angle));
        renderer.updatePose(pose, 400, 360, { confidence: 1, trackingState: "tracking" });
        const frame = renderer.getDebugFrame();
        const shoulderErrors = ["L", "R"].map((side) => pixelDistance(
            frame.modelJoints.find((joint) => joint.label === `shoulder.${side}`)!,
            side === "L" ? pose.leftShoulder : pose.rightShoulder,
          ));
        closeArray(shoulderErrors, [stored.leftErrorPx, stored.rightErrorPx], PIXEL_TOLERANCE);
        close(frame.torsoProjection!.scale!, stored.scale, SCALE_TOLERANCE);
        close(frame.torsoProjection!.roll, 0, ANGLE_TOLERANCE);
        const previous = TURN_WITH_EXISTING_ROLL.find((row) => row.angle === angle)!;
        if (angle !== 0) expect(Math.max(...shoulderErrors)).toBeLessThan(Math.max(...previous.shoulderErrors));
        for (const side of ["L", "R"]) {
          const residual = frame.anchorResiduals.find((row) => row.label === `shoulder.${side}`)!;
          const socket = frame.modelJoints.find((joint) => joint.label === `shoulder.${side}`)!;
          const origin = frame.modelJoints.find((joint) => joint.label === `upper_arm.${side}`)!;
          expect(pixelDistance(socket, origin)).toBeGreaterThan(1);
          close(residual.modelX, socket.x, PIXEL_TOLERANCE);
          close(residual.modelY, socket.y, PIXEL_TOLERANCE);
          close(residual.errorPx, shoulderErrors[side === "L" ? 0 : 1], PIXEL_TOLERANCE);
          close(residual.errorPct, 100 * residual.errorPx / pixelDistance(pose.leftShoulder, pose.rightShoulder), SCALE_TOLERANCE);
        }
        expect(frame.hideReason).toBe("none");
        expect(frame.torsoProjection?.status).toBe("supported");
        close(frame.torsoProjection!.yaw, THREE.MathUtils.degToRad(angle), ANGLE_TOLERANCE);
        expect(Math.abs(frame.torsoProjection!.scale! / baseline.frontalScale - 1)).toBeLessThan(0.01);
        for (const segment of Object.values(frame.segmentLengths)) {
          close(segment.actual, segment.target, 0.001); // skeleton-local units
        }
      }
      const model = renderer.getDebugFrame().modelAnchors!;
      const frontalPose = poseFor(createTurnFixture(0));
      const anchors = (hemY: number) => ({ shoulderWidth: model.shoulderWidth, torsoHeight: model.torsoHeight, hemY });
      renderer.updatePose(frontalPose, 400, 360, { confidence: 1, anchors: anchors(-0.9) });
      const first = renderer.getDebugFrame();
      renderer.updatePose(frontalPose, 400, 360, { confidence: 1, anchors: anchors(-0.2) });
      const second = renderer.getDebugFrame();
      close(second.torsoProjection!.scale!, first.torsoProjection!.scale!, SCALE_TOLERANCE);
      for (const label of ["shoulder.L", "shoulder.R", "pelvis"]) {
        expect(pixelDistance(first.modelJoints.find((joint) => joint.label === label)!,
          second.modelJoints.find((joint) => joint.label === label)!)).toBeLessThan(PIXEL_TOLERANCE);
      }
      setNow(1100);
      renderer.updatePose(poseFor(createTurnFixture(70)), 400, 360, { confidence: 1 });
      expect(renderer.getDebugFrame().hideReason).toBe("pose_held");
      expect(renderer.getDebugFrame().torsoProjection?.status).toBe("outside_supported_yaw");
      setNow(1501);
      renderer.updatePose(poseFor(createTurnFixture(70)), 400, 360, { confidence: 1 });
      expect(renderer.getDebugFrame().hideReason).toBe("unsupported_orientation");
      expect(renderer.getDebugFrame().modelJoints).toEqual([]);
      setNow(1600);
      renderer.updatePose(poseFor(createTurnFixture(0)), 400, 360, { confidence: 1 });
      expect(renderer.getDebugFrame().hideReason).toBe("none");
      const weak = poseFor(createTurnFixture(0));
      weak.world.leftShoulder.visibility = 0.2;
      setNow(2200);
      renderer.updatePose(weak, 400, 360, { confidence: 1 });
      expect(renderer.getDebugFrame().hideReason).toBe("low_confidence");
      expect(renderer.getDebugFrame().torsoProjection).toBeNull();
      weak.world.leftShoulder.visibility = NaN;
      renderer.updatePose(weak, 400, 360, { confidence: 1 });
      expect(renderer.getDebugFrame().hideReason).toBe("low_confidence");
  }));

  it.each(TURN_ANGLES_DEG.flatMap((yaw) => [-10, 0, 10].map((roll) => ({ yaw, roll }))))(
    "keeps physical roll $roll degrees independent of yaw $yaw degrees", ({ yaw, roll }) => withRenderer((renderer) => {
      const fixture = createTurnFixture(yaw, "tracked", roll);
      // Pin the SAME root plane and torso root offset as updatePose. Keeping
      // shoulder-midpoint Z fixed instead would move the root when rolling,
      // a different depth experiment with a legitimately different scale.
      const offset = computeAnchorFit(poseFor(fixture), renderer.getDebugFrame().modelAnchors!, 400, 360)!.rootOffset;
      fixture.reference.root.position.copy(offset);
      fixture.reference.group.position.copy(fixture.pivot).sub(
        fixture.reference.shoulderLocal.clone().add(new THREE.Vector3(offset.x, offset.y, offset.z))
          .multiplyScalar(fixture.referenceScale).applyQuaternion(fixture.reference.group.quaternion),
      );
      fixture.reference.group.position.z = ORIENTATION_FIXTURE.shoulderPlaneZ;
      fixture.target = projectShoulders(fixture.reference, fixture.camera);
      renderer.updatePose(poseFor(fixture), 400, 360, { confidence: 1 });
      const frame = renderer.getDebugFrame();
      expect(frame.hideReason).toBe("none");
      close(frame.torsoProjection!.yaw, THREE.MathUtils.degToRad(yaw), ANGLE_TOLERANCE);
      close(frame.torsoProjection!.roll, THREE.MathUtils.degToRad(roll), ANGLE_TOLERANCE);
      close(frame.torsoProjection!.scale!, baseline.frontalScale, SCALE_TOLERANCE);
      for (const residual of frame.anchorResiduals.filter((row) => row.label.startsWith("shoulder"))) {
        expect(residual.errorPx).toBeLessThan(PIXEL_TOLERANCE);
      }
    }),
  );

  it.each(ARM_SCENARIOS.flatMap((scenario) => TURN_ANGLES_DEG.map((yaw) => ({ scenario, yaw }))))(
    "preserves exact $scenario arm joints at yaw $yaw with real parent transforms", ({ scenario, yaw }) => withRenderer((renderer) => {
      const roll = yaw === 0 ? 8 : -6;
      const fixture = createTurnFixture(yaw, "tracked", roll);
      const { pose, segmentScales } = skeletonPoseFixture(fixture, scenario);
      for (const dtSeconds of [0.016, 0.05, 0.033]) {
        renderer.updatePose(pose, 400, 360, { confidence: 1, segmentScales, dtSeconds });
        const frame = renderer.getDebugFrame();
        expect(frame.hideReason).toBe("none");
        close(frame.torsoProjection!.roll, THREE.MathUtils.degToRad(roll), ANGLE_TOLERANCE);
        for (const residual of frame.anchorResiduals) {
          expect(residual.errorPx, `${scenario} ${yaw} ${residual.label}`).toBeLessThan(PIXEL_TOLERANCE);
          const bone = residual.label.replace("elbow", "forearm");
          const actual = frame.modelJoints.find((joint) => joint.label === bone)!;
          close(residual.modelX, actual.x, PIXEL_TOLERANCE);
          close(residual.modelY, actual.y, PIXEL_TOLERANCE);
        }
        for (const segment of Object.values(frame.segmentLengths)) {
          close(segment.actual, segment.target, WORLD_TOLERANCE);
        }
      }
    }),
  );

  it("bounds true roll and brief tracking loss without freezing indefinitely", () => withRenderer((renderer, setNow) => {
    const frontal = poseFor(createTurnFixture(0));
    renderer.updatePose(frontal, 400, 360, { confidence: 1 });
    setNow(1100);
    renderer.updatePose(poseFor(createTurnFixture(0, "tracked", 40)), 400, 360, { confidence: 1 });
    expect(renderer.getDebugFrame().torsoProjection?.status).toBe("outside_supported_roll");
    expect(renderer.getDebugFrame().hideReason).toBe("pose_held");
    setNow(1501);
    renderer.updatePose(null, 400, 360, { trackingState: "lost" });
    expect(renderer.getDebugFrame().hideReason).toBe("tracking_lost");
    expect(renderer.getDebugFrame().modelJoints).toEqual([]);
    setNow(1600);
    renderer.updatePose(frontal, 400, 360, { confidence: 1 });
    expect(renderer.getDebugFrame().hideReason).toBe("none");
  }));
});
