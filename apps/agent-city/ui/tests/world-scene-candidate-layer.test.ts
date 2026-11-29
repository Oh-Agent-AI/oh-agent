import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { OFFICIAL_ASSET_FACTORIES_V1, type SceneDraftV2 } from "@oh-agent/city-sdk";
import { AssetInstanceManager } from "../src/engine/world/assetInstanceManager";
import { normalizeWorldScene } from "../src/engine/world/sceneDefinition";
import { WorldSceneCandidateLayer, type WorldSceneFrameHost } from "../src/viewport/worldSceneCandidateLayer";
import type { WorldPreviewSession } from "../src/engine/world/worldPreviewSession";
import type { SceneRenderReceipt } from "../src/engine/world/worldSceneReconciler";

const factory = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
const scene: SceneDraftV2 = { schemaVersion: 2, paths: [], objects: [{ id: "plane", kind: "model",
  asset: { kind: "factory", id: factory.id, version: factory.version, digest: factory.digest, params: {} },
  transform: { positionMeters: { x: 0, y: 30, z: 0 }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  components: { motion: { kind: "orbit", centerMeters: { x: 0, y: 30, z: 0 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true } } }] };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

class FakeHost implements WorldSceneFrameHost {
  readonly added: THREE.Object3D[] = [];
  readonly removed: THREE.Object3D[] = [];
  readonly sessions: WorldPreviewSession[] = [];
  detached = 0;
  addOverlay(object: THREE.Object3D): void { this.added.push(object); }
  removeOverlay(object: THREE.Object3D): void { this.removed.push(object); }
  attachWorldPreviewSession(session: WorldPreviewSession): () => void {
    this.sessions.push(session);
    return () => { this.detached += 1; };
  }
}

test("the City viewport layer owns one stable root, frame session and asset leases", async () => {
  const scope = { cityId: "city-a", editorSessionId: "edit", viewRole: "candidate" as const, previewId: "preview-1" };
  const host = new FakeHost();
  const manager = new AssetInstanceManager(async () => {
    const root = new THREE.Group();
    return { root, release: () => root.removeFromParent() };
  });
  const receipts: SceneRenderReceipt[] = [];
  const statuses: string[] = [];
  const layer = new WorldSceneCandidateLayer(host, { schemaVersion: 1, entries: [] }, new Map(), {
    scope, createManager: () => manager,
    onReceipt: receipt => receipts.push(receipt),
    onStatus: status => statuses.push(status),
  });
  assert.equal(host.added.length, 1);
  assert.equal(host.added[0], layer.group);
  assert.equal(host.sessions.length, 1);

  const pending = layer.reconcile({ baseRevision: 0, candidateRevision: 1,
    sceneDigest: normalizeWorldScene(scene).sceneDigest, definition: scene });
  await flush();
  host.sessions[0]!.tick(0);
  host.sessions[0]!.presented();
  await flush();
  host.sessions[0]!.tick(0);
  host.sessions[0]!.presented();
  const result = await pending;
  assert.equal(result.status, "rendered");
  assert.deepEqual(statuses, ["rendered"]);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0]!.previewId, "preview-1");
  assert.equal(manager.stats().live, 1);

  host.sessions[0]!.suspend();
  assert.deepEqual(statuses, ["rendered", "failed"]);

  layer.dispose();
  assert.deepEqual(statuses, ["rendered", "failed", "failed"]);
  assert.equal(host.removed[0], layer.group);
  assert.equal(host.detached, 1);
  assert.equal(manager.stats().live, 0);
});

test("a disposed layer rejects new reconciles and does not double-release", async () => {
  const scope = { cityId: "city-a", editorSessionId: "edit", viewRole: "candidate" as const, previewId: "preview-1" };
  const manager = new AssetInstanceManager(async () => ({ root: new THREE.Group(), release: () => {} }));
  const layer = new WorldSceneCandidateLayer(new FakeHost(), { schemaVersion: 1, entries: [] }, new Map(), {
    scope, createManager: () => manager,
  });
  layer.dispose();
  layer.dispose();
  await assert.rejects(layer.reconcile({ baseRevision: 0, candidateRevision: 1,
    sceneDigest: normalizeWorldScene(scene).sceneDigest, definition: scene }), /scene_scope_disposed/);
  assert.equal(manager.stats().live, 0);
});
