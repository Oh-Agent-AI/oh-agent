import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { OFFICIAL_ASSET_FACTORIES_V1, type SceneDraftV2 } from "@oh-agent/city-sdk";
import { AssetInstanceManager } from "../src/engine/world/assetInstanceManager";
import { normalizeWorldScene } from "../src/engine/world/sceneDefinition";
import { WorldSceneCandidateLayer, type WorldSceneFrameHost } from "../src/viewport/worldSceneCandidateLayer";
import type { WorldPreviewSession } from "../src/engine/world/worldPreviewSession";
import type { SceneRenderReceipt } from "../src/engine/world/worldSceneReconciler";
import { markPreviewEntityObject, PreviewEntityRegistry } from "../src/engine/previewEntityRegistry";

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
  readonly picked = new Map<string, Readonly<{ root: THREE.Object3D; kind?: string }>>();
  detached = 0;
  addOverlay(object: THREE.Object3D): void { this.added.push(object); }
  removeOverlay(object: THREE.Object3D): void { this.removed.push(object); }
  attachWorldPreviewSession(session: WorldPreviewSession): () => void {
    this.sessions.push(session);
    return () => { this.detached += 1; };
  }
  registerPreviewEntity(entityId: string, root: THREE.Object3D, kind?: string): void {
    this.picked.set(entityId, { root, kind });
  }
  unregisterPreviewEntity(root: THREE.Object3D): void {
    for (const [entityId, value] of this.picked) if (value.root === root) this.picked.delete(entityId);
  }
}

async function settle(layer: WorldSceneCandidateLayer, host: FakeHost, definition: SceneDraftV2, candidateRevision: number,
  hostPreviewId?: string) {
  const pending = layer.reconcile({ baseRevision: 0, candidateRevision,
    sceneDigest: normalizeWorldScene(definition).sceneDigest, definition, ...(hostPreviewId ? { hostPreviewId } : {}) });
  await flush();
  host.sessions[0]!.tick(0);
  host.sessions[0]!.presented();
  await flush();
  host.sessions[0]!.tick(0);
  host.sessions[0]!.presented();
  return pending;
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

test("disposing a committed base layer does not report a load failure", () => {
  const statuses: string[] = [];
  const scope = { cityId: "city-a", editorSessionId: "committed-city", viewRole: "base" as const };
  const host = new FakeHost();
  const layer = new WorldSceneCandidateLayer(host, { schemaVersion: 1, entries: [] }, new Map(), {
    scope, onStatus: status => statuses.push(status),
  });
  host.sessions[0]!.suspend();
  assert.deepEqual(statuses, ["failed"]);
  layer.dispose();
  assert.deepEqual(statuses, ["failed"]);
});

test("a failed reconcile exposes the diagnostic code to its owner", async () => {
  const events: Array<[string, string | undefined]> = [];
  const layer = new WorldSceneCandidateLayer(new FakeHost(), { schemaVersion: 1, entries: [] }, new Map(), {
    scope: { cityId: "city-a", editorSessionId: "edit", viewRole: "base" },
    onStatus: (status, code) => events.push([status, code]),
  });
  const result = await layer.reconcile({ baseRevision: 1, candidateRevision: 1,
    sceneDigest: `sha256:${"0".repeat(64)}`, definition: scene });
  assert.equal(result.status, "failed");
  assert.deepEqual(events, [["failed", "scene_digest_mismatch"]]);
  layer.dispose();
});

test("reconcile requests actual host frames before and after installing a scene", async () => {
  const host = new FakeHost();
  let requested = 0;
  const layer = new WorldSceneCandidateLayer({
    addOverlay: root => host.addOverlay(root), removeOverlay: root => host.removeOverlay(root),
    attachWorldPreviewSession: session => host.attachWorldPreviewSession(session),
    requestWorldPreviewFrame: () => { requested += 1; setTimeout(() => host.sessions[0]!.presented(), 0); },
  }, { schemaVersion: 1, entries: [] }, new Map(), {
    scope: { cityId: "city-a", editorSessionId: "edit", viewRole: "base" },
    createManager: () => new AssetInstanceManager(async () => ({ root: new THREE.Group(), release: () => {} })),
  });
  const result = await layer.reconcile({ baseRevision: 1, candidateRevision: 1,
    sceneDigest: normalizeWorldScene(scene).sceneDigest, definition: scene });
  assert.equal(result.status, "rendered");
  assert.equal(requested, 2);
  layer.dispose();
});


test("candidate entities are registered for pointer picking and removed with the render", async () => {
  const scope = { cityId: "city-a", editorSessionId: "edit", viewRole: "candidate" as const, previewId: "preview-1" };
  const host = new FakeHost();
  const manager = new AssetInstanceManager(async () => ({ root: new THREE.Group(), release: () => {} }));
  const layer = new WorldSceneCandidateLayer(host, { schemaVersion: 1, entries: [] }, new Map(), {
    scope, hostPreviewId: "host-preview-1", createManager: () => manager,
  });
  const first = await settle(layer, host, scene, 1);
  assert.equal(first.status, "rendered");
  const entry = host.picked.get("plane");
  assert.ok(entry, "the live candidate entity must be pickable");
  const picked = entry?.root;
  assert.equal(entry?.kind, "model");
  assert.equal(picked?.parent, layer.group);
  const metadata = picked?.userData.__ohAgentPreviewEntity as { entityId?: string; scene?: unknown; pickId?: string } | undefined;
  assert.equal(metadata?.entityId, "plane");
  assert.deepEqual(metadata?.scene, { viewRole: "candidate", candidateId: "preview-1", candidateRevision: 1, baseRevision: 0, hostPreviewId: "host-preview-1" });
  assert.equal(metadata?.pickId, "candidate:city-a:edit:preview-1:plane");
  assert.equal(host.picked.size, 1);

  const raised: SceneDraftV2 = { ...scene, objects: [{ ...scene.objects[0]!,
    transform: { ...scene.objects[0]!.transform, positionMeters: { x: 0, y: 40, z: 0 } } }] };
  const revised = await settle(layer, host, raised, 2, "host-preview-2");
  assert.equal(revised.status, "rendered");
  assert.equal(host.picked.get("plane")?.root, picked, "an in-place update must keep the same pick root");
  assert.deepEqual((picked?.userData.__ohAgentPreviewEntity as { scene?: unknown }).scene,
    { viewRole: "candidate", candidateId: "preview-1", candidateRevision: 2, baseRevision: 0, hostPreviewId: "host-preview-2" });

  const empty: SceneDraftV2 = { schemaVersion: 2, objects: [], paths: [] };
  const removed = await settle(layer, host, empty, 3);
  assert.equal(removed.status, "rendered");
  assert.equal(host.picked.size, 0);

  layer.dispose();
  assert.equal(host.picked.size, 0);
  assert.equal(manager.stats().live, 0);
});
