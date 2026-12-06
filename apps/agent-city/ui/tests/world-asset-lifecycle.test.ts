import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createHash } from "node:crypto";
import type { CityProjectAssetCatalogV1, SceneAssetRefV2 } from "@oh-agent/city-sdk";
import { AssetInstanceManager, type AssetInstance } from "../src/engine/world/assetInstanceManager";
import { GltfAssetPool } from "../src/engine/world/gltfAssetPool";
import { createAssetResolver } from "../src/engine/world/assetSources";

const factoryRef = {
  kind: "factory" as const,
  id: "official.aircraft.biplane", version: "1.0.0",
  digest: "sha256:8ea07e4ab470da8cc5be6527e8b2737fe96f5b7490f8572ea2fe1d39b8715404",
  params: { color: "#c8452c", radiusMeters: 1 },
};

function fakeInstance(releases: { count: number }, name = "asset"): AssetInstance {
  const root = new THREE.Group();
  root.name = name;
  return { root, release: () => { releases.count += 1; root.removeFromParent(); } };
}

function tinyGlb(): { bytes: Uint8Array; digest: string } {
  const document = { asset: { version: "2.0" }, buffers: [{ byteLength: 12 }], bufferViews: [{ buffer: 0, byteLength: 12 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: "VEC3", min: [0, 0, 0], max: [0, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0 };
  const json = Buffer.from(JSON.stringify(document));
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 0x20); json.copy(padded);
  const bytes = Buffer.alloc(12 + 8 + padded.length + 8 + 12);
  bytes.writeUInt32LE(0x46546c67, 0); bytes.writeUInt32LE(2, 4); bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(padded.length, 12); bytes.writeUInt32LE(0x4e4f534a, 16); padded.copy(bytes, 20);
  bytes.writeUInt32LE(12, 20 + padded.length); bytes.writeUInt32LE(0x004e4942, 24 + padded.length);
  return { bytes, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}` };
}

type FakeGltf = Awaited<ReturnType<import("three/addons/loaders/GLTFLoader.js")["GLTFLoader"]["parseAsync"]>>;

function fakeGltf(): { gltf: FakeGltf; geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial; texture: THREE.Texture } {
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const texture = new THREE.Texture();
  const material = new THREE.MeshStandardMaterial({ map: texture });
  const scene = new THREE.Group();
  scene.add(new THREE.Mesh(geometry, material), new THREE.Mesh(geometry, material));
  const gltf = { scene, animations: [], scenes: [scene], cameras: [], asset: { version: "2.0" }, parser: {}, userData: {} } as unknown as FakeGltf;
  return { gltf, geometry, material, texture };
}

const modelRef = (digest: string): Extract<SceneAssetRefV2, { kind: "model" }> => ({
  kind: "model",
  ref: { package: { kind: "city-world", id: "desert", version: "1", digest: "sha256:package" }, assetId: "gate", digest },
});

test("100 add/remove/replace cycles return the lease ledger to baseline", async () => {
  const releases = { count: 0 };
  const manager = new AssetInstanceManager(async () => fakeInstance(releases));
  let previous = await manager.acquire(factoryRef, factoryRef.params, "k:1");
  for (let index = 0; index < 100; index += 1) {
    const next = await manager.acquire(factoryRef, factoryRef.params, `k:${index}`);
    previous.release();
    previous = next;
  }
  assert.deepEqual(manager.stats(), { created: 101, released: 100, failed: 0, pending: 0, live: 1, disposed: false });
  previous.release();
  previous.release();
  assert.deepEqual(manager.stats(), { created: 101, released: 101, failed: 0, pending: 0, live: 0, disposed: false });
  assert.equal(releases.count, 101);
});

test("a failed acquire does not leave a lease behind and can be retried", async () => {
  let attempts = 0;
  const releases = { count: 0 };
  const manager = new AssetInstanceManager(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("creator_scene_asset_ref_invalid");
    return fakeInstance(releases);
  });
  await assert.rejects(manager.acquire(factoryRef, factoryRef.params, "k"), /creator_scene_asset_ref_invalid/);
  assert.deepEqual(manager.stats(), { created: 0, released: 0, failed: 1, pending: 0, live: 0, disposed: false });
  const lease = await manager.acquire(factoryRef, factoryRef.params, "k");
  assert.equal(manager.stats().live, 1);
  lease.release();
  assert.equal(manager.stats().released, 1);
});

test("scope disposal releases every live lease exactly once", async () => {
  const releases = { count: 0 };
  const manager = new AssetInstanceManager(async () => fakeInstance(releases));
  const first = await manager.acquire(factoryRef, factoryRef.params, "a");
  const second = await manager.acquire(factoryRef, factoryRef.params, "b");
  manager.dispose();
  assert.deepEqual(manager.stats(), { created: 2, released: 2, failed: 0, pending: 0, live: 0, disposed: true });
  first.release();
  second.release();
  assert.equal(releases.count, 2);
  assert.equal(manager.stats().released, 2);
});

test("the asset resolver exposes factory appearance updates without rebuilding the instance", async () => {
  const root = new THREE.Group();
  let applied: unknown = null;
  const resolve = createAssetResolver({
    factory: () => ({
      root,
      animations: new Map(),
      applyParameters: params => { applied = params; return true; },
      dispose: () => root.removeFromParent(),
    }),
  });
  const instance = await resolve(factoryRef, factoryRef.params);
  assert.equal(instance.root, root);
  assert.equal(instance.applyParameters?.({ ...factoryRef.params, color: "#ffffff" }), true);
  assert.deepEqual(applied, { ...factoryRef.params, color: "#ffffff" });
});

test("two entities sharing one GLB get isolated materials but shared geometry and texture", async () => {
  const { bytes, digest } = tinyGlb();
  const catalog: CityProjectAssetCatalogV1 = { schemaVersion: 1, entries: [
    { assetId: "gate", relativePath: "assets/gate.glb", sha256: digest, byteLength: bytes.length, format: "glb-v2" },
  ] };
  const fabricated = fakeGltf();
  let parses = 0;
  const pool = new GltfAssetPool(catalog, new Map([["assets/gate.glb", bytes]]), async () => {
    parses += 1;
    return fabricated.gltf;
  });
  const [first, second] = await Promise.all([pool.acquire(modelRef(digest).ref), pool.acquire(modelRef(digest).ref)]);
  await assert.rejects(pool.acquire({ ...modelRef(digest).ref, assetId: "unregistered" }), /creator_scene_asset_ref_invalid/);
  assert.equal(parses, 1);
  assert.equal(pool.stats().loadedAssets, 1);
  assert.equal(pool.stats().activeLeases, 2);

  const firstMesh = first.root.children[0] as THREE.Mesh;
  const secondMesh = second.root.children[0] as THREE.Mesh;
  assert.notEqual(firstMesh.material, secondMesh.material);
  assert.notEqual(firstMesh.material, fabricated.material);
  assert.equal((firstMesh.material as THREE.MeshStandardMaterial).map, fabricated.texture);
  assert.equal((secondMesh.material as THREE.MeshStandardMaterial).map, fabricated.texture);
  assert.equal(firstMesh.geometry, fabricated.geometry);
  assert.equal(secondMesh.geometry, fabricated.geometry);

  (firstMesh.material as THREE.MeshStandardMaterial).color.set("#00ff00");
  assert.notEqual((firstMesh.material as THREE.MeshStandardMaterial).color.getHex(),
    (secondMesh.material as THREE.MeshStandardMaterial).color.getHex());

  let materialDisposals = 0;
  let geometryDisposals = 0;
  let textureDisposals = 0;
  first.materials[0]!.dispose = () => { materialDisposals += 1; };
  fabricated.geometry.dispose = () => { geometryDisposals += 1; };
  fabricated.texture.dispose = () => { textureDisposals += 1; };

  first.release();
  assert.equal(pool.stats().cachedAssets, 1);
  assert.equal(geometryDisposals, 0);
  assert.equal(textureDisposals, 0);
  assert.equal(materialDisposals, 1);
  second.release();
  assert.equal(pool.stats().cachedAssets, 0);
  assert.equal(pool.stats().activeLeases, 0);
  assert.equal(geometryDisposals, 1);
  assert.equal(textureDisposals, 1);
  first.release();
  assert.equal(materialDisposals, 1);
});

test("a corrupt GLB is rejected before any cache entry exists", async () => {
  const { bytes } = tinyGlb();
  const corrupt = Uint8Array.from(bytes);
  corrupt[corrupt.length - 1] = 1;
  const digest = `sha256:${"0".repeat(64)}`;
  const catalog: CityProjectAssetCatalogV1 = { schemaVersion: 1, entries: [
    { assetId: "gate", relativePath: "assets/gate.glb", sha256: digest, byteLength: corrupt.length, format: "glb-v2" },
  ] };
  const pool = new GltfAssetPool(catalog, new Map([["assets/gate.glb", corrupt]]), async () => fakeGltf().gltf);
  await assert.rejects(pool.acquire(modelRef(digest).ref), /creator_scene_asset_ref_invalid/);
  assert.deepEqual(pool.stats(), { cachedAssets: 0, activeLeases: 0, pendingLoads: 0, loadedAssets: 0 });
});
