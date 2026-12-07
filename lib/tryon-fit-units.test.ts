import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createSkeleton } from "./garment-mesh";
import { compareArmLengthStarts, CUFF_MESH_USED, FIT_UNIT_CHAIN, measureGlbSockets, measureProceduralSockets, WRIST_ANCHOR } from "./tryon-fit-units";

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
    expect(WRIST_ANCHOR).toBe("forearm offset tip");
    expect(CUFF_MESH_USED).toBe(false);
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
    expect(compared.cuffVerticesUsed).toBe(false);
  });
});
