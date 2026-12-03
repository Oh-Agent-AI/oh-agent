import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { AssetInstanceManager, type AssetInstance } from "../src/engine/world/assetInstanceManager";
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
