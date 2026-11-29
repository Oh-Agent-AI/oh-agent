import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { OFFICIAL_ASSET_FACTORIES_V1, type SceneDraftV2 } from "@oh-agent/city-sdk";
import { AssetInstanceManager } from "../src/engine/world/assetInstanceManager";
import { normalizeWorldScene } from "../src/engine/world/sceneDefinition";
import { WorldPreviewSession } from "../src/engine/world/worldPreviewSession";
import type { ReconcileRequest, SceneRenderReceipt, SceneRuntimeScope } from "../src/engine/world/worldSceneReconciler";

const factory = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
const scene: SceneDraftV2 = { schemaVersion: 2, paths: [], objects: [{ id: "plane", kind: "model",
  asset: { kind: "factory", id: factory.id, version: factory.version, digest: factory.digest, params: {} },
  transform: { positionMeters: { x: 0, y: 30, z: 0 }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  components: { motion: { kind: "orbit", centerMeters: { x: 0, y: 30, z: 0 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true } } }] };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
function request(scope: SceneRuntimeScope): ReconcileRequest {
  return { scope, baseRevision: "base", candidateRevision: "candidate", sceneDigest: normalizeWorldScene(scene).sceneDigest, definition: scene };
}
function create(scope: SceneRuntimeScope) {
  const assets: THREE.Group[] = [];
  const manager = new AssetInstanceManager(async () => {
    const root = new THREE.Group(); assets.push(root);
    return { root, release: () => root.removeFromParent() };
  });
  const root = new THREE.Group();
  const receipts: SceneRenderReceipt[] = [];
  const session = new WorldPreviewSession({ root, scope, assets: manager, onReceipt: receipt => receipts.push(receipt) });
  return { session, root, assets, manager, receipts };
}

test("isolated preview sessions reconcile, advance, pause and dispose independently", async () => {
  const aScope = { cityId: "city-a", editorSessionId: "edit", viewRole: "candidate" as const, previewId: "a" };
  const bScope = { ...aScope, cityId: "city-b", previewId: "b" };
  const a = create(aScope), b = create(bScope);
  const pendingA = a.session.reconcile(request(aScope)), pendingB = b.session.reconcile(request(bScope));
  await flush();
  a.session.renderFrame(0, () => {}); b.session.renderFrame(0, () => {});
  await flush();
  assert.equal(a.receipts.length, 0);
  a.session.renderFrame(0, () => {}); b.session.renderFrame(0, () => {});
  assert.equal((await pendingA).status, "rendered");
  assert.equal((await pendingB).status, "rendered");
  a.session.setPaused(true);
  const before = a.assets[0]!.getWorldPosition(new THREE.Vector3());
  a.session.renderFrame(2, () => {}); b.session.renderFrame(2, () => {});
  assert.ok(a.assets[0]!.getWorldPosition(new THREE.Vector3()).distanceTo(before) < 1e-8);
  assert.ok(b.assets[0]!.getWorldPosition(new THREE.Vector3()).distanceTo(before) > 0.1);
  a.session.dispose();
  assert.equal(a.manager.stats().live, 0);
  assert.equal(b.manager.stats().live, 1);
  b.session.dispose();
  assert.equal(b.manager.stats().live, 0);
});

test("a failed draw rejects the pending observation instead of issuing a receipt", async () => {
  const scope = { cityId: "city-a", editorSessionId: "edit", viewRole: "candidate" as const, previewId: "a" };
  const preview = create(scope);
  const result = preview.session.reconcile(request(scope));
  await flush();
  preview.session.renderFrame(0, () => {});
  await flush();
  assert.throws(() => preview.session.renderFrame(0, () => { throw new Error("draw failed"); }), /draw failed/);
  assert.equal((await result).status, "failed");
  assert.equal(preview.receipts.length, 0);
  preview.session.dispose();
  assert.equal(preview.manager.stats().live, 0);
});

test("engine-owned tick and presented drive the same receipt path without a draw callback", async () => {
  const scope = { cityId: "city-a", editorSessionId: "edit", viewRole: "candidate" as const, previewId: "frame" };
  const preview = create(scope);
  const pending = preview.session.reconcile(request(scope));
  await flush();
  preview.session.tick(0);
  preview.session.presented();
  await flush();
  preview.session.tick(0);
  preview.session.presented();
  const result = await pending;
  assert.equal(result.status, "rendered");
  assert.equal(preview.receipts.length, 1);
  const before = preview.assets[0]!.getWorldPosition(new THREE.Vector3());
  preview.session.tick(2);
  assert.ok(preview.assets[0]!.getWorldPosition(new THREE.Vector3()).distanceTo(before) > 0.1);
  preview.session.setPaused(true);
  const paused = preview.assets[0]!.getWorldPosition(new THREE.Vector3());
  preview.session.tick(2);
  assert.ok(preview.assets[0]!.getWorldPosition(new THREE.Vector3()).distanceTo(paused) < 1e-8);
  preview.session.dispose();
  assert.doesNotThrow(() => preview.session.presented());
  assert.equal(preview.manager.stats().live, 0);
});
