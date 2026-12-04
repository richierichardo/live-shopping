import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { GARMENT_RIG } from "./garment-rig";
import { createSkeleton, type BoneMap } from "./garment-mesh";
import { bindGarmentSkeleton } from "./garment-3d";
import { products } from "./catalog";
import { PILOT_GLB_PATH, resolveTryOnAsset } from "./tryon-asset";

describe("resolveTryOnAsset", () => {
  it("resolves every catalog product with coverage, template, and anchors", () => {
    for (const product of products) {
      const asset = resolveTryOnAsset(product);
      expect(asset.coverage).toMatch(/longsleeve|tee|jersey/);
      expect(asset.templateId).toMatch(/longsleeve-v1|tee-v1|jersey-v1/);
      expect(asset.anchors.shoulderWidth).toBeGreaterThan(0);
      expect(asset.anchors.torsoHeight).toBeGreaterThan(0);
      expect(asset.src).toBeTruthy();
      expect(asset.sleeveLength).toMatch(/long|short/);
    }
  });

  it("keeps the Retro Racing pilot GLB path", () => {
    const pilot = products.find((item) => item.id === "gl-001");
    expect(pilot).toBeTruthy();
    const asset = resolveTryOnAsset(pilot!);
    expect(asset.glb).toBe(PILOT_GLB_PATH);
    expect(asset.coverage).toBe("longsleeve");
    expect(asset.templateId).toBe("longsleeve-v1");
  });

  it("exposes the pilot GLB file under public/models", () => {
    const filePath = path.join(process.cwd(), "public", PILOT_GLB_PATH.replace(/^\//, ""));
    expect(existsSync(filePath)).toBe(true);
  });

  it("does not require a unique GLB for non-pilot products", () => {
    const tee = products.find((item) => item.id === "gl-003");
    const asset = resolveTryOnAsset(tee!);
    expect(asset.glb).toBeUndefined();
    expect(asset.sleeveLength).toBe("short");
  });

  it("matches actual pilot GLB joints and repairs exported inverse binds through the runtime helper", async () => {
    const filePath = path.join(process.cwd(), "public", PILOT_GLB_PATH.replace(/^\//, ""));
    const bytes = new Uint8Array(readFileSync(filePath));
    const gltf = await new GLTFLoader().parseAsync(bytes.buffer, "");
    const reference = new THREE.Group();
    const built = createSkeleton(reference);
    reference.updateMatrixWorld(true);
    gltf.scene.updateMatrixWorld(true);
    const meshes: THREE.SkinnedMesh[] = [];
    gltf.scene.traverse((node) => { if (node instanceof THREE.SkinnedMesh) meshes.push(node); });
    expect(meshes.length).toBeGreaterThan(0);
    for (const mesh of meshes) {
      expect(mesh.skeleton.bones.map((bone) => bone.name)).toEqual(GARMENT_RIG.bones.map((name) => name.replaceAll(".", "")));
    }
    const bones: BoneMap = new Map(GARMENT_RIG.bones.map((name, index) => [name, meshes[0].skeleton.bones[index]]));
    const skeleton = bindGarmentSkeleton(gltf.scene, bones, meshes);
    for (const mesh of meshes) {
      expect(mesh.skeleton.bones.length).toBe(GARMENT_RIG.bones.length);
      for (const [index, name] of GARMENT_RIG.bones.entries()) {
        const bone = mesh.skeleton.bones[index];
        // GLTFLoader sanitizes dotted names; the runtime restores contract names.
        expect(bone.name).toBe(name.replaceAll(".", ""));
        const actual = bone.getWorldPosition(new THREE.Vector3());
        const expected = built.bones.get(name)!.getWorldPosition(new THREE.Vector3());
        expect(actual.distanceTo(expected)).toBeLessThan(1e-6); // model units, GLB Float32
        if (name !== "root") expect(bone.parent!.name).toBe(built.bones.get(name)!.parent!.name.replaceAll(".", ""));
        const bindIdentity = bone.matrixWorld.clone().multiply(mesh.skeleton.boneInverses[index]);
        bindIdentity.elements.forEach((value, element) => {
          expect(Math.abs(value - new THREE.Matrix4().elements[element])).toBeLessThan(1e-6);
        });
      }
      const indices = mesh.geometry.getAttribute("skinIndex");
      const weights = mesh.geometry.getAttribute("skinWeight");
      for (let vertex = 0; vertex < indices.count; vertex += 1) {
        const jointIndices = [indices.getX(vertex), indices.getY(vertex), indices.getZ(vertex), indices.getW(vertex)];
        expect(jointIndices.every((index) => Number.isInteger(index) && index >= 0 && index < GARMENT_RIG.bones.length)).toBe(true);
        const sum = weights.getX(vertex) + weights.getY(vertex) + weights.getZ(vertex) + weights.getW(vertex);
        expect(Math.abs(sum - 1)).toBeLessThan(1e-6);
      }
    }
    meshes.forEach((mesh) => {
      mesh.geometry.dispose();
      (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach((material) => material.dispose());
    });
    skeleton.dispose();
  });
});
