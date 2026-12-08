import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  BEND_FLIP_STRENGTH_RATIO,
  classifyChainReach,
  createArmSolverMemory,
  projectWristToChainReach,
  resolveBendPlane,
  solveTwoBoneElbow,
} from "./arm-solver";

/**
 * Bend-plane continuity for analytical two-bone IK.
 * Units: root-local skeleton units (same as L1/L2). Jump tolerances are absolute
 * distances in that space, not screen pixels.
 */

describe("bend-plane continuity (QA 11e942e)", () => {
  it("does not flip elbow when a tiny hint changes sign across the axis", () => {
    // QA finding A: origin=(0,0,0), wrist=(1.4,0,0), L1=L2=1, hint y ±0.001.
    // Pre-fix jump was ~1.43 units. Continuity must keep the same side.
    const origin = new THREE.Vector3(0, 0, 0);
    const wrist = new THREE.Vector3(1.4, 0, 0);
    const memory = createArmSolverMemory();
    const first = solveTwoBoneElbow(origin, wrist, new THREE.Vector3(0.5, 0.001, 0), 1, 1, memory);
    const second = solveTwoBoneElbow(origin, wrist, new THREE.Vector3(0.5, -0.001, 0), 1, 1, memory);
    const jump = first.elbow.distanceTo(second.elbow);
    expect(first.elbow.y).toBeGreaterThan(0);
    expect(second.elbow.y).toBeGreaterThan(0);
    expect(second.bendPlaneSource).toBe("memory");
    // Proportional to noise: ±0.001 tip change must not move the elbow by ~L1.
    expect(jump).toBeLessThan(0.05);
    expect(first.elbow.distanceTo(origin)).toBeCloseTo(1, 5);
    expect(second.elbow.distanceTo(origin)).toBeCloseTo(1, 5);
    expect(first.elbow.distanceTo(wrist)).toBeCloseTo(1, 5);
    expect(second.elbow.distanceTo(wrist)).toBeCloseTo(1, 5);
  });

  it("allows an intentional bend-side change once the hint is strong enough", () => {
    const origin = new THREE.Vector3(0, 0, 0);
    const wrist = new THREE.Vector3(1.4, 0, 0);
    const memory = createArmSolverMemory();
    const start = solveTwoBoneElbow(origin, wrist, new THREE.Vector3(0.5, 0.4, 0), 1, 1, memory);
    expect(start.elbow.y).toBeGreaterThan(0);

    // Gradual opposite hints below flip strength stay on the old side.
    const weak = solveTwoBoneElbow(origin, wrist, new THREE.Vector3(0.5, -0.02, 0), 1, 1, memory);
    expect(weak.elbow.y).toBeGreaterThan(0);
    expect(weak.bendPlaneSource).toBe("memory");

    // Clear opposite hint at/above BEND_FLIP_STRENGTH_RATIO * L1 flips.
    const flipStrength = BEND_FLIP_STRENGTH_RATIO * 1;
    const strong = solveTwoBoneElbow(
      origin,
      wrist,
      new THREE.Vector3(0.5, -(flipStrength + 0.01), 0),
      1,
      1,
      memory,
    );
    expect(strong.elbow.y).toBeLessThan(0);
    expect(strong.bendPlaneSource).toBe("hint");
    expect(strong.elbow.distanceTo(origin)).toBeCloseTo(1, 5);
    expect(strong.elbow.distanceTo(wrist)).toBeCloseTo(1, 5);
  });

  it("re-projects memory onto the new axis when the hint is ambiguous", () => {
    // QA finding B: axis rotates from +X to +Y; old plane was +Y and would be
    // parallel to the new axis if copied raw.
    const origin = new THREE.Vector3(0, 0, 0);
    const memory = createArmSolverMemory();
    const first = solveTwoBoneElbow(origin, new THREE.Vector3(1.4, 0, 0), new THREE.Vector3(0.7, 0.5, 0), 1, 1, memory);
    expect(first.plane.y).toBeGreaterThan(0.9);

    const second = solveTwoBoneElbow(
      origin,
      new THREE.Vector3(0, 1.4, 0),
      new THREE.Vector3(0, 0.7, 0),
      1,
      1,
      memory,
    );
    expect(Math.abs(second.plane.dot(second.axis))).toBeLessThan(1e-6);
    expect(second.elbow.distanceTo(origin)).toBeCloseTo(1, 5);
    expect(second.elbow.distanceTo(new THREE.Vector3(0, 1.4, 0))).toBeCloseTo(1, 5);
    expect(Number.isFinite(second.elbow.x + second.elbow.y + second.elbow.z)).toBe(true);
  });

  it("keeps geometric reachability when L1=L2 and wrist is at the origin, with aimReplaced", () => {
    // QA finding C: distance 0 with equal lengths is reachable, but direction is
    // undefined so the aim point is replaced.
    const origin = new THREE.Vector3(0, 0, 0);
    expect(classifyChainReach(0, 1, 1)).toBe("reachable");
    const projected = projectWristToChainReach(origin, origin.clone(), 1, 1);
    expect(projected.reachClass).toBe("reachable");
    expect(projected.aimReplaced).toBe(true);
    expect(projected.point.distanceTo(origin)).toBeGreaterThan(0.1);
    expect(Number.isFinite(projected.point.x)).toBe(true);
  });

  it("resolveBendPlane rejects a weak opposite hint and accepts a strong one", () => {
    const axis = new THREE.Vector3(1, 0, 0);
    const memory = { bendPlane: new THREE.Vector3(0, 1, 0), hasBendPlane: true };
    const weak = resolveBendPlane(axis, new THREE.Vector3(0.5, -0.001, 0), 1, memory);
    expect(weak.source).toBe("memory");
    expect(weak.plane.y).toBeGreaterThan(0);
    const strong = resolveBendPlane(axis, new THREE.Vector3(0.5, -0.08, 0), 1, memory);
    expect(strong.source).toBe("hint");
    expect(strong.plane.y).toBeLessThan(0);
  });
});
