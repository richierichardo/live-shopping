import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createSkeleton } from "./garment-mesh";
import {
  compareArmLengthStarts,
  CUFF_MESH_USED,
  FIT_COORDINATE_CHAIN,
  FIT_UNIT_CHAIN,
  measureGlbArmSolveAndCuff,
  measureGlbCuffToWrist,
  measureGlbRestMetrics,
  measureGlbSleeveFollowsForearm,
  measureGlbSockets,
  measureProceduralSockets,
  WRIST_ANCHOR,
} from "./tryon-fit-units";

const GLB = new URL("../public/models/longsleeve-racing.glb", import.meta.url);

describe("fit unit map", () => {
  it("names each step from world landmarks to the scaled bone", () => {
    expect(FIT_UNIT_CHAIN.map((step) => step.unit)).toEqual([
      "MediaPipe world meters",
      "screen pixels and MediaPipe world meters",
      "unitless ratio of world segment over world shoulder width, clamped 0.75 to 1.35",
      "bind skeleton units, upper-arm origin to elbow",
      "renderer units per bind unit, from shoulder placement",
      "renderer units after group.scale",
    ]);
    expect(WRIST_ANCHOR).toBe("wrist bone");
    expect(CUFF_MESH_USED).toBe(true);
  });

  it("reports the procedural socket offset from the bind bone", () => {
    const measured = measureProceduralSockets();
    const root = new THREE.Group();
    const built = createSkeleton(root);
    const left = built.bones.get("upper_arm.L")!;
    const right = built.bones.get("upper_arm.R")!;
    expect(measured.left).toEqual({ x: left.position.x, y: left.position.y, z: left.position.z, parent: left.parent?.name });
    expect(measured.right).toEqual({ x: right.position.x, y: right.position.y, z: right.position.z, parent: right.parent?.name });
    expect(measured.left).toEqual({ x: -0.05, y: -0.035, z: 0, parent: "shoulder.L" });
    expect(measured.right).toEqual({ x: 0.05, y: -0.035, z: 0, parent: "shoulder.R" });
  });

  it("reports the shipped GLB socket offset from that asset's bind bone", async () => {
    const measured = await measureGlbSockets(fileURLToPath(GLB));
    expect(measured.left).toEqual({ x: -0.05, y: -0.035, z: 0, parent: "shoulder.L" });
    expect(measured.right).toEqual({ x: 0.05, y: -0.035, z: 0, parent: "shoulder.R" });
  });

  it("names different starts for the calibration length and the skeleton length", () => {
    const compared = compareArmLengthStarts();
    expect(compared.calibration.start).toBe("mediapipe-shoulder-landmark");
    expect(compared.solverTarget.start).toBe("upper-arm-origin");
    expect(compared.skeleton.start).toBe("upper-arm-origin");
    expect(compared.calibration.unit).not.toBe(compared.solverTarget.unit);
    expect(compared.socket).toEqual({ x: -0.05, y: -0.035, z: 0, parent: "shoulder.L" });
    expect(compared.solverTarget.length).toBeGreaterThan(0);
    expect(compared.skeleton.length).toBeCloseTo(compared.solverTarget.length, 3);
    expect(compared.effective.length).toBeCloseTo(compared.skeleton.length * compared.effective.groupScale, 6);
    expect(compared.cuffVerticesUsed).toBe(true);
  });

  it("documents the live crop, mirror, FOV, and group-scale path", () => {
    expect(FIT_COORDINATE_CHAIN.map((step) => step.step)).toEqual([
      "source video",
      "CSS video",
      "landmarks",
      "camera",
      "group scale",
      "arm ratios",
    ]);
    expect(FIT_COORDINATE_CHAIN.find((step) => step.step === "group scale")?.note).toContain("not calibration S/T");
  });

  it("measures rest GLB torso and sleeve bounds against the bind arm lengths", async () => {
    const measured = await measureGlbRestMetrics(fileURLToPath(GLB));
    expect(measured.shoulderWidth).toBeGreaterThan(0.5);
    expect(measured.upperArmLengthL).toBeGreaterThan(0.1);
    expect(measured.forearmLengthL).toBeGreaterThan(0.1);
    expect(measured.torsoBox?.size.y).toBeGreaterThan(0.4);
    const sleeve = measured.sleeveLBox;
    expect(sleeve).not.toBeNull();
    expect(sleeve!.size.x + sleeve!.size.y + sleeve!.size.z).toBeGreaterThan(0.2);
    expect(measured.wristAnchor).toBe("wrist bone");
    expect(measured.hasWristBone).toBe(true);
    // Bind units, not screen px. Shoulder bones stay fixed; torso mesh widened in 3B.
    expect(measured.whole.size.y).toBeGreaterThan(measured.torsoBox!.size.y);
    expect(measured.shoulderWidth).toBeCloseTo(0.74, 2);
    // Profile radii are half-widths; 3B chest radius 0.49 → span ~> 0.95 (was ~0.86).
    expect(measured.torsoBox!.size.x).toBeGreaterThan(0.9);
    expect(measured.torsoBox!.size.z).toBeGreaterThan(0.38);
  });

  it("checks whether the GLB sleeve surface moves when arm ratios change", async () => {
    const measured = await measureGlbSleeveFollowsForearm(fileURLToPath(GLB), 1.2, 1.2);
    expect(measured.tipDeltaForearm).toBeGreaterThan(0.02);
    expect(measured.elbowDeltaUpper).toBeGreaterThan(0.02);
    expect(measured.wristAnchor).toBe("wrist bone");
    expect(measured.cuffVerticesUsed).toBe(true);
    expect(measured.sleeveFollowsForearmTip).toBe(true);
    expect(measured.cuffDeltaForearm).toBeGreaterThan(0.02);
    // Design offset: cuff ring radius ~0.09; centroid stays near the wrist bone tip.
    expect(measured.cuffToWristBind!).toBeLessThan(0.12);
    expect(measured.cuffToWristForearmScaled!).toBeLessThan(0.12);
    expect(measured.sleeveFollowsUpperLength).toBe(true);
    expect(measured.sleeveDeltaUpper).toBeGreaterThan(0.02);
  });

  it("keeps cuff–wrist world distance stable under rigid parent transforms", async () => {
    const path = fileURLToPath(GLB);
    const identity = await measureGlbCuffToWrist(path, { side: "L", forearmRatio: 1 });
    const translated = await measureGlbCuffToWrist(path, {
      side: "L",
      forearmRatio: 1,
      parent: { position: new THREE.Vector3(1.5, -0.7, 0.4) },
    });
    const rotated = await measureGlbCuffToWrist(path, {
      side: "L",
      forearmRatio: 1,
      parent: { quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -0.6, 0.25)) },
    });
    const scaled = await measureGlbCuffToWrist(path, {
      side: "L",
      forearmRatio: 1,
      parent: { scale: 2 },
    });
    const combined = await measureGlbCuffToWrist(path, {
      side: "R",
      forearmRatio: 1.2,
      parent: {
        position: new THREE.Vector3(-0.8, 0.3, 1.1),
        quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, 0.5, 0.1)),
        scale: 1.5,
      },
    });
    // Design offset stays small in world units at scale 1 (QA: ~0.03–0.04 class).
    expect(identity.cuffToWristWorld).toBeGreaterThan(0.01);
    expect(identity.cuffToWristWorld).toBeLessThan(0.12);
    expect(translated.cuffToWristWorld).toBeCloseTo(identity.cuffToWristWorld, 3);
    expect(rotated.cuffToWristWorld).toBeCloseTo(identity.cuffToWristWorld, 3);
    // Uniform parent scale multiplies world distance.
    expect(scaled.cuffToWristWorld).toBeCloseTo(identity.cuffToWristWorld * 2, 2);
    expect(combined.cuffToWristWorld).toBeGreaterThan(0.01);
    expect(combined.cuffToWristWorld).toBeLessThan(0.12 * 1.5 + 0.02);
    expect(combined.cuffSamples).toBeGreaterThan(10);
    // Independent wrist tip check: bone tip matches bind forearm offset.
    expect(identity.wristBoneToBindTip).toBeLessThan(1e-4);
  });

  it("solves bent and inconsistent poses on the shipped GLB with cuff tracking", async () => {
    const path = fileURLToPath(GLB);
    for (const side of ["L", "R"] as const) {
      const consistent = await measureGlbArmSolveAndCuff(path, { side });
      expect(consistent.reachClass).toBe("reachable");
      expect(consistent.wristResidual).toBeLessThan(0.02);
      expect(consistent.cuffToWristWorld!).toBeLessThan(0.12);
      expect(consistent.cuffSamples).toBeGreaterThan(10);

      const inconsistent = await measureGlbArmSolveAndCuff(path, {
        side,
        inconsistentElbow: true,
        parent: {
          position: new THREE.Vector3(0.5, -0.2, 0.3),
          quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, -0.3, 0.1)),
          scale: 1.25,
        },
      });
      expect(inconsistent.reachClass).toBe("reachable");
      expect(inconsistent.wristResidual).toBeLessThan(0.05);
      // Elbow hint residual is expected when the landmark elbow disagrees with L1+L2.
      expect(inconsistent.elbowResidual).toBeGreaterThan(0.05);
      // Parent scale multiplies world cuff distance; local design offset stays small.
      expect(inconsistent.cuffToWristWorld!).toBeLessThan(0.12 * 1.25 + 0.02);
    }
  });
});
