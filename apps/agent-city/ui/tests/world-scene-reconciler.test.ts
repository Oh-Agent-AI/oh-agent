import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { SceneDraftV2, SceneModelObjectV2, SceneObjectV2 } from "@oh-agent/city-sdk";
import { normalizeWorldScene } from "../src/engine/world/sceneDefinition";
import { AssetInstanceManager, type AssetInstance, type SceneAssetParameters } from "../src/engine/world/assetInstanceManager";
import { WorldBehaviorAdapter } from "../src/engine/world/worldBehaviorAdapter";
import { RenderFrameObserver } from "../src/engine/world/renderFrameObserver";
import { m } from "../src/engine/worldScale";
import {
  WorldSceneReconciler, type BehaviorAdapter, type BehaviorContext, type PickAdapter, type ReconcileRequest, type SceneRenderReceipt,
} from "../src/engine/world/worldSceneReconciler";

const BI_PLANE_DIGEST = "sha256:8ea07e4ab470da8cc5be6527e8b2737fe96f5b7490f8572ea2fe1d39b8715404";
const transform = (x = 0, y = 20, z = 0) => ({
  positionMeters: { x, y, z }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
});

function plane(id: string, color = "#c8452c", radiusMeters = 1, x = 0): SceneModelObjectV2 {
  return {
    id, kind: "model",
    asset: { kind: "factory", id: "official.aircraft.biplane", version: "1.0.0", digest: BI_PLANE_DIGEST,
      params: { color, radiusMeters } },
    transform: transform(x),
  };
}

const scene = (objects: readonly SceneObjectV2[]): SceneDraftV2 => ({ schemaVersion: 2, objects, paths: [] });

function modelGate(id: string, digest: string, x = 0): SceneModelObjectV2 {
  return {
    id, kind: "model",
    asset: { kind: "model", ref: {
      package: { kind: "city-world", id: "desert", version: "1", digest: "sha256:package" },
      assetId: "gate", digest,
    } },
    transform: transform(x),
  };
}

const scope = { cityId: "city-1", editorSessionId: "session-1", viewRole: "candidate" as const, previewId: "preview-1" };

function request(definition: SceneDraftV2, revision = "rev-1", requestScope = scope): ReconcileRequest {
  return {
    scope: requestScope, baseRevision: "base-1", candidateRevision: revision,
    sceneDigest: normalizeWorldScene(definition).sceneDigest, definition,
  };
}

type FakeAsset = AssetInstance & Readonly<{ releases: number; color(): string; content: THREE.Mesh }>;

function fakeAsset(params: SceneAssetParameters, animationsAvailable = true): FakeAsset {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: String(params.color) }));
  root.add(mesh);
  const radius = params.radiusMeters;
  let releases = 0;
  return {
    root,
    animations: new Map(animationsAvailable ? [["propeller/1", (delta: number) => { mesh.rotation.x += delta; }]] : []),
    get releases() { return releases; },
    color: () => `#${(mesh.material as THREE.MeshStandardMaterial).color.getHexString()}`,
    content: mesh,
    canApplyParameters: next => next.radiusMeters === radius,
    applyParameters: next => {
      if (next.radiusMeters !== radius) return false;
      (mesh.material as THREE.MeshStandardMaterial).color.set(String(next.color));
      return true;
    },
    release: () => { releases += 1; root.removeFromParent(); },
  };
}

type Harness = Readonly<{
  scope: typeof scope;
  reconciler: WorldSceneReconciler;
  root: THREE.Group;
  manager: AssetInstanceManager;
  assets: FakeAsset[];
  pick: PickAdapter & Readonly<{ roots: Map<string, THREE.Object3D>; registers: number; unregisters: number }>;
  behavior: BehaviorAdapter & Readonly<{ events: string[] }>;
  behaviorContexts: BehaviorContext[];
  receipts: SceneRenderReceipt[];
  frames: FrameQueue;
}>;

class FrameQueue {
  private pending: Array<(frameId: number) => void> = [];
  private id = 0;

  request = (): Promise<number> => new Promise(resolve => { this.pending.push(resolve); });

  get waiting(): number { return this.pending.length; }

  present(): boolean {
    const resolve = this.pending.shift();
    if (!resolve) return false;
    resolve(++this.id);
    return true;
  }
}

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

function harness(runtimeScope = scope, delegate?: BehaviorAdapter, animationsAvailable = true,
  configureAsset?: (asset: FakeAsset) => void): Harness {
  const root = new THREE.Group();
  const assets: FakeAsset[] = [];
  const manager = new AssetInstanceManager(async (_ref, params) => {
    const asset = fakeAsset(params, animationsAvailable);
    configureAsset?.(asset);
    assets.push(asset);
    return asset;
  });
  const roots = new Map<string, THREE.Object3D>();
  let registers = 0;
  let unregisters = 0;
  const pick = {
    roots,
    get registers() { return registers; },
    get unregisters() { return unregisters; },
    register: (id: string, object: THREE.Object3D) => { registers += 1; roots.set(id, object); },
    unregister: (id: string) => { unregisters += 1; roots.delete(id); },
  };
  const events: string[] = [];
  const behaviorContexts: BehaviorContext[] = [];
  const behavior: BehaviorAdapter & Readonly<{ events: string[] }> = {
    events,
    validate: (id, object, root, context) => delegate?.validate?.(id, object, root, context),
    attach: (id, object, root, context) => { events.push(`attach:${id}`); behaviorContexts.push(context); delegate?.attach(id, object, root, context); },
    update: (id, object, root, previous, context) => { events.push(`update:${id}`); behaviorContexts.push(context); delegate?.update?.(id, object, root, previous, context); },
    detach: (id: string) => { events.push(`detach:${id}`); delegate?.detach(id); },
  };
  const receipts: SceneRenderReceipt[] = [];
  const frames = new FrameQueue();
  const reconciler = new WorldSceneReconciler({
    root, scope: runtimeScope, assets: manager, pick, behavior, requestFrame: frames.request,
    onReceipt: receipt => { receipts.push(receipt); },
  });
  return { scope: runtimeScope, reconciler, root, manager, assets, pick, behavior, behaviorContexts, receipts, frames };
}

test("motion preserves the asset's own root transform and releases it", async () => {
  const runtime = new WorldBehaviorAdapter("city-1/asset-transform");
  const h = harness(scope, runtime, true, asset => {
    asset.root.position.set(2, 3, 4);
    asset.root.rotation.set(0.1, 0.2, 0.3);
    asset.root.scale.set(2, 3, 4);
  });
  const object = { ...plane("a"), components: { motion: { kind: "orbit" as const,
    centerMeters: { x: 30, y: 50, z: 0 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true } } };
  await apply(h, scene([object]));
  const asset = h.assets[0]!;
  const position = asset.root.position.clone();
  const rotation = asset.root.quaternion.clone();
  const scale = asset.root.scale.clone();
  runtime.tick(1, false);
  assert.ok(asset.root.position.equals(position));
  assert.ok(asset.root.quaternion.equals(rotation));
  assert.ok(asset.root.scale.equals(scale));
  await apply(h, scene([plane("a")]), "rev-2");
  assert.ok(asset.root.position.equals(position));
  assert.ok(asset.root.quaternion.equals(rotation));
  h.reconciler.dispose();
  runtime.dispose();
  assert.equal(asset.releases, 1);
});

async function apply(h: Harness, definition: SceneDraftV2, revision = "rev-1") {
  const promise = h.reconciler.stageAndApply(request(definition, revision, h.scope));
  await flush();
  assert.equal(h.frames.waiting, 1, "reconciler must wait for a swap frame");
  h.frames.present();
  await flush();
  assert.equal(h.frames.waiting, 1, "reconciler must observe a frame after swap");
  h.frames.present();
  await flush();
  return promise;
}

test("behavior receives current candidate path and instance-owned animation bindings", async () => {
  const h = harness();
  const object = { ...plane("a"), components: { motion: { kind: "path-follow" as const, pathId: "route",
    speedMetersPerSecond: 5, loop: false, orientToPath: true, phase01: 0 } } };
  const path = { id: "route", interpolation: "polyline" as const, closed: false,
    pointsMeters: [{ x: 0, y: 20, z: 0 }, { x: 10, y: 20, z: 0 }] };
  await apply(h, { schemaVersion: 2, objects: [object], paths: [path] });
  assert.deepEqual(h.behaviorContexts[0]?.path, path);
  assert.equal(h.behaviorContexts[0]?.animations, h.assets[0]?.animations);
  const updated = { ...path, pointsMeters: [{ x: 0, y: 20, z: 0 }, { x: 30, y: 20, z: 0 }] };
  await apply(h, { schemaVersion: 2, objects: [object], paths: [updated] }, "rev-2");
  assert.deepEqual(h.behaviorContexts[1]?.path, updated);
  assert.equal(h.behaviorContexts[1]?.animations, h.assets[0]?.animations);
  assert.deepEqual(h.behavior.events, ["attach:a", "update:a"]);
  assert.equal(h.assets.length, 1);
  h.reconciler.dispose();
});

test("reconciler drives independent motion in world coordinates and preserves phase on speed edit", async () => {
  const runtime = new WorldBehaviorAdapter("city-1/session-1");
  const h = harness(scope, runtime);
  const orbit = { kind: "orbit" as const, centerMeters: { x: 30, y: 50, z: 0 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true };
  const make = (id: string, speed: number) => ({ ...plane(id, "#c8452c", 1, 10), components: {
    motion: { ...orbit, speedMetersPerSecond: speed }, animation: { id: "propeller", version: "1", enabled: true } } });
  await apply(h, scene([make("a", 5), make("b", 5)]));
  runtime.tick(1, false);
  const first = h.assets[0]!.root.getWorldPosition(new THREE.Vector3());
  assert.ok(Math.abs(first.x - m(30 + 10 * Math.cos(0.5))) < 1e-8);
  assert.ok(Math.abs(first.y - m(50)) < 1e-8);
  assert.equal(h.assets[0]!.content.rotation.x, 1);
  const before = first.clone();
  await apply(h, scene([make("a", 10), make("b", 5)]), "rev-2");
  runtime.tick(0, false);
  assert.ok(h.assets[0]!.root.getWorldPosition(new THREE.Vector3()).distanceTo(before) < 1e-8);
  runtime.tick(1, false);
  const a = h.assets[0]!.root.getWorldPosition(new THREE.Vector3());
  const b = h.assets[1]!.root.getWorldPosition(new THREE.Vector3());
  assert.ok(a.distanceTo(b) > 0.1);
  const paused = a.clone();
  runtime.tick(10, true);
  assert.ok(h.assets[0]!.root.getWorldPosition(new THREE.Vector3()).distanceTo(paused) < 1e-8);
  const bBefore = h.assets[1]!.root.getWorldPosition(new THREE.Vector3()).clone();
  await apply(h, scene([plane("a", "#c8452c", 1, 10), make("b", 5)]), "rev-3");
  assert.deepEqual(h.assets[0]!.root.position.toArray(), [0, 0, 0]);
  assert.ok(h.assets[1]!.root.getWorldPosition(new THREE.Vector3()).distanceTo(bBefore) < 1e-8);
  h.reconciler.dispose();
  runtime.dispose();
});

test("resetting motion updates only the selected entity on the next paused frame", async () => {
  const runtime = new WorldBehaviorAdapter("city-1/reset");
  const h = harness(scope, runtime);
  const motion = { kind: "orbit" as const, centerMeters: { x: 0, y: 50, z: 0 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true };
  const make = (id: string) => ({ ...plane(id), components: { motion } });
  await apply(h, scene([make("a"), make("b")]));
  runtime.tick(0, true);
  const initial = h.assets[0]!.root.getWorldPosition(new THREE.Vector3());
  runtime.tick(2, false);
  const other = h.assets[1]!.root.getWorldPosition(new THREE.Vector3());
  runtime.resetMotion("a");
  runtime.tick(0, true);
  assert.ok(h.assets[0]!.root.getWorldPosition(new THREE.Vector3()).distanceTo(initial) < 1e-8);
  assert.ok(h.assets[1]!.root.getWorldPosition(new THREE.Vector3()).distanceTo(other) < 1e-8);
  h.reconciler.dispose(); runtime.dispose();
});

test("failed behavior preflight leaves the previously rendered scene and lease unchanged", async () => {
  const runtime = new WorldBehaviorAdapter("city-1/session-1");
  const h = harness(scope, runtime, false);
  const original = plane("a");
  await apply(h, scene([original]));
  const previousRoot = h.pick.roots.get("a");
  const candidate = { ...original, components: { animation: { id: "propeller", version: "1", enabled: true } } };
  const result = await h.reconciler.stageAndApply(request(scene([candidate, plane("b")]), "rev-2"));
  assert.equal(result.status, "failed");
  assert.equal(result.diagnostics[0]?.code, "scene_behavior_stage_failed");
  assert.equal(h.pick.roots.get("a"), previousRoot);
  assert.equal(h.pick.roots.has("b"), false);
  assert.equal(h.assets[0]!.releases, 0);
  assert.equal(h.assets[1]!.releases, 1);
  assert.deepEqual(h.behavior.events, ["attach:a"]);
  h.reconciler.dispose();
  runtime.dispose();
});

test("initial reconcile stages assets, attaches authored transforms and binds pick/behavior once", async () => {
  const h = harness();
  const result = await apply(h, scene([plane("a", "#c8452c", 1, 10), plane("b", "#c8452c", 1, 20)]));
  assert.equal(result.status, "rendered");
  assert.deepEqual(result.diff, {
    added: 2, removed: 0, replacedAssets: 0, transforms: 0, appearances: 0, behaviors: 0, unchanged: 0,
  });
  assert.deepEqual(result.receipt!.renderedEntityIds, ["a", "b"]);
  assert.equal(result.receipt!.generation, 1);
  assert.equal(h.root.children.length, 2);
  assert.equal(h.pick.roots.size, 2);
  assert.equal(h.manager.stats().live, 2);
  const container = h.root.children[0]!;
  assert.equal(container.position.x, 5); // 10 m / 2
  assert.equal(container.position.y, 10); // 20 m / 2
  const content = container.children[0]!;
  assert.equal(content.scale.x, 0.5);
  assert.equal(h.behavior.events.filter(event => event === "attach:a").length, 1);
});

test("a colour change updates the existing instance in place and never re-acquires the asset", async () => {
  const h = harness();
  await apply(h, scene([plane("a")]), "rev-1");
  const before = h.assets[0]!;
  const result = await apply(h, scene([plane("a", "#ffffff")]), "rev-2");
  assert.equal(result.status, "rendered");
  assert.deepEqual(result.diff, {
    added: 0, removed: 0, replacedAssets: 0, transforms: 0, appearances: 1, behaviors: 0, unchanged: 0,
  });
  assert.equal(h.assets.length, 1);
  assert.equal(h.manager.stats().created, 1);
  assert.equal(h.root.children.length, 1);
  assert.equal(h.root.children[0]!.children[0]!.children[0], before.root);
  assert.equal(before.color(), "#ffffff");
  assert.equal(h.reconciler.stats().applied.appearancesInPlace, 1);
  assert.equal(h.reconciler.stats().applied.assetReplacements, 0);
  assert.equal(h.pick.unregisters, 0);
  // Appearance-only edits must not detach/rebind behavior; that is what keeps W04 phase.
  assert.deepEqual(h.behavior.events, ["attach:a"]);
});

test("an updater without a capability check stages a replacement", async () => {
  const h = harness(scope, undefined, true, asset => { delete asset.canApplyParameters; });
  await apply(h, scene([plane("a")]));
  const original = h.assets[0]!;
  const result = await apply(h, scene([plane("a", "#0000ff")]), "rev-2");
  assert.equal(result.status, "rendered");
  assert.equal(h.assets.length, 2);
  assert.equal(original.releases, 1);
  assert.equal(h.assets[1]!.color(), "#0000ff");
  assert.equal(h.manager.stats().live, 1);
  h.reconciler.dispose();
});

test("a rejected in-place edit restores all prior appearances before any scene changes", async () => {
  const h = harness();
  const base = scene([plane("a"), plane("b")]);
  await apply(h, base);
  const failing = h.assets[1]!;
  const applyOriginal = failing.applyParameters!;
  failing.applyParameters = params => {
    const result = applyOriginal(params);
    return params.color === "#0000ff" ? false : result;
  };
  const failed = h.reconciler.stageAndApply(request(scene([plane("a", "#00ff00"), plane("b", "#0000ff"), plane("c")]), "rev-2"));
  await flush();
  h.frames.present();
  const result = await failed;
  assert.equal(result.status, "failed");
  assert.equal(result.diagnostics[0]!.code, "scene_appearance_not_applied");
  assert.equal(h.assets[0]!.color(), "#c8452c");
  assert.equal(h.assets[1]!.color(), "#c8452c");
  assert.equal(h.assets[2]!.releases, 1);
  assert.equal(h.root.children.length, 2);
  assert.equal(h.reconciler.renderedDefinition!.sceneDigest, normalizeWorldScene(base).sceneDigest);
  assert.equal(h.receipts.length, 1);
  h.reconciler.dispose();
});

test("an unrestoreable appearance invalidates the scope rather than certifying a false scene", async () => {
  const h = harness();
  await apply(h, scene([plane("a")]));
  h.assets[0]!.applyParameters = () => false;
  const failed = h.reconciler.stageAndApply(request(scene([plane("a", "#0000ff")]), "rev-2"));
  await flush();
  h.frames.present();
  const result = await failed;
  assert.equal(result.status, "failed");
  assert.equal(result.diagnostics[0]!.code, "scene_appearance_restore_failed");
  assert.equal(h.reconciler.renderedDefinition, null);
  assert.equal(h.root.children.length, 0);
  assert.equal(h.manager.stats().live, 0);
  assert.equal(h.receipts.length, 1);
  h.reconciler.dispose();
});

test("an exception during swap clears partial entities and staged leases without a receipt", async () => {
  const behavior: BehaviorAdapter = { attach: id => { if (id === "b") throw new Error("binding failed"); }, detach: () => {} };
  const h = harness(scope, behavior);
  await apply(h, scene([plane("a")]));
  const foreign = new THREE.Group();
  h.root.add(foreign);
  const failed = h.reconciler.stageAndApply(request(scene([plane("a"), plane("b"), plane("c")]), "rev-2"));
  await flush();
  h.frames.present();
  const result = await failed;
  assert.equal(result.status, "failed");
  assert.equal(result.diagnostics[0]!.code, "scene_swap_failed");
  assert.equal(h.reconciler.renderedDefinition, null);
  assert.deepEqual(h.root.children, [foreign]);
  assert.equal(h.manager.stats().live, 0);
  assert.equal(h.pick.roots.size, 0);
  assert.equal(h.receipts.length, 1);
  h.reconciler.dispose();
});

test("a structural factory parameter change stages a new instance before swapping the old one", async () => {
  const h = harness();
  await apply(h, scene([plane("a", "#c8452c", 1)]), "rev-1");
  const old = h.assets[0]!;
  const result = await apply(h, scene([plane("a", "#c8452c", 2)]), "rev-2");
  assert.equal(result.status, "rendered");
  assert.equal(h.assets.length, 2);
  assert.equal(h.manager.stats().created, 2);
  assert.equal(h.manager.stats().live, 1);
  assert.equal(old.releases, 1);
  assert.equal(h.root.children.length, 1);
  assert.equal(h.root.children[0]!.children[0]!.children[0], h.assets[1]!.root);
  assert.equal(h.pick.roots.size, 1);
  assert.equal(h.pick.registers, 2);
  assert.equal(h.pick.unregisters, 1);
  assert.equal(h.reconciler.stats().applied.assetReplacements, 1);
  assert.equal(h.reconciler.stats().applied.appearancesInPlace, 0);
  assert.deepEqual(h.behavior.events, ["attach:a", "detach:a", "attach:a"]);
});

test("A/B/C submitted before staging completes: only C writes runtime and produces a receipt", async () => {
  const root = new THREE.Group();
  const manager = new AssetInstanceManager(async (_ref, params) => {
    await new Promise(resolve => setTimeout(resolve, 0));
    return fakeAsset(params);
  });
  const receipts: SceneRenderReceipt[] = [];
  const frames = new FrameQueue();
  // Immediate frames keep the test focused on generation ordering; observation still
  // waits for a real callback rather than synthesising `rendered`.
  let immediateFrame = 0;
  frames.request = () => Promise.resolve(++immediateFrame);
  const reconciler = new WorldSceneReconciler({
    root, scope, assets: manager, requestFrame: frames.request,
    onReceipt: receipt => { receipts.push(receipt); },
  });
  const first = reconciler.stageAndApply(request(scene([plane("a", "#ff0000")]), "rev-a"));
  const second = reconciler.stageAndApply(request(scene([plane("a", "#00ff00")]), "rev-b"));
  const third = reconciler.stageAndApply(request(scene([plane("a", "#0000ff")]), "rev-c"));
  const results = await Promise.all([first, second, third]);
  assert.deepEqual(results.map(result => result.status), ["stale", "stale", "rendered"]);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0]!.candidateRevision, "rev-c");
  assert.equal(root.children.length, 1);
  assert.equal(manager.stats().live, 1);
  assert.equal(manager.stats().released, 2);
  const material = (root.children[0]!.children[0]!.children[0]!.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial;
  assert.equal(material.color.getHexString(), "0000ff");
});

test("an older generation cannot emit a receipt after a newer candidate starts", async () => {
  const h = harness();
  await apply(h, scene([plane("a")]), "rev-0");
  const first = h.reconciler.stageAndApply(request(scene([plane("a", "#ffffff")]), "rev-1"));
  await flush();
  h.frames.present(); // first swap
  await flush();
  assert.equal(h.frames.waiting, 1, "first candidate is waiting for its observation frame");
  const second = h.reconciler.stageAndApply(request(scene([plane("a", "#00ff00")]), "rev-2"));
  await flush();
  h.frames.present(); // resolves the stale candidate's observation
  await flush();
  assert.equal((await first).status, "stale");
  assert.equal(h.receipts.length, 1, "only the initial apply has a receipt so far");
  h.frames.present(); // second swap
  await flush();
  h.frames.present(); // second observation
  await flush();
  const result = await second;
  assert.equal(result.status, "rendered");
  assert.equal(result.receipt!.candidateRevision, "rev-2");
  assert.equal(h.receipts.length, 2);
  assert.equal(h.receipts[1]!.candidateRevision, "rev-2");
});

test("a failed stage leaves the previously rendered scene untouched", async () => {
  const h = harness();
  await apply(h, scene([plane("a")]), "rev-1");
  const before = h.root.children[0]!;
  const manager = h.manager;
  // Force the next acquire to fail without replacing the manager used by the harness.
  const original = (manager as unknown as { resolve: (ref: unknown, params: unknown) => Promise<AssetInstance> }).resolve;
  (manager as unknown as { resolve: (ref: unknown, params: unknown) => Promise<AssetInstance> }).resolve = async () => {
    throw new Error("creator_scene_asset_ref_invalid");
  };
  const result = await h.reconciler.stageAndApply(request(scene([plane("a"), plane("b")]), "rev-2"));
  assert.equal(result.status, "failed");
  assert.equal(result.diagnostics[0]!.code, "scene_asset_stage_failed");
  assert.equal(h.root.children.length, 1);
  assert.equal(h.root.children[0], before);
  assert.equal(manager.stats().live, 1);
  assert.equal(h.receipts.length, 1);
  (manager as unknown as { resolve: unknown }).resolve = original;
});

test("scope and digest mismatches fail before any scene mutation", async () => {
  const h = harness();
  const foreign = { ...request(scene([plane("a")])), scope: { ...scope, cityId: "other" } };
  const scopeResult = await h.reconciler.stageAndApply(foreign);
  assert.equal(scopeResult.status, "failed");
  assert.equal(scopeResult.diagnostics[0]!.code, "scene_scope_mismatch");
  assert.equal(h.root.children.length, 0);

  const mismatch = { ...request(scene([plane("a")])), sceneDigest: `sha256:${"0".repeat(64)}` };
  const digestResult = await h.reconciler.stageAndApply(mismatch);
  assert.equal(digestResult.status, "failed");
  assert.equal(digestResult.diagnostics[0]!.code, "scene_digest_mismatch");
  assert.equal(h.root.children.length, 0);
  assert.equal(h.manager.stats().created, 0);
});

test("reconciling the same definition does not reset runtime pose or rebuild the scene", async () => {
  const h = harness();
  await apply(h, scene([plane("a")]), "rev-1");
  const content = h.root.children[0]!.children[0]!;
  content.position.set(123, 45, 6);
  const result = await apply(h, scene([plane("a")]), "rev-2");
  assert.equal(result.status, "rendered");
  assert.equal(result.diff!.unchanged, 1);
  assert.deepEqual(result.receipt!.renderedEntityIds, ["a"]);
  assert.deepEqual([content.position.x, content.position.y, content.position.z], [123, 45, 6]);
  assert.equal(h.manager.stats().created, 1);
});

test("dispose releases every entity lease and rejects later requests", async () => {
  const h = harness();
  await apply(h, scene([plane("a"), plane("b")]), "rev-1");
  h.reconciler.dispose();
  assert.equal(h.root.children.length, 0);
  assert.equal(h.manager.stats().live, 0);
  assert.equal(h.manager.stats().released, 2);
  assert.equal(h.pick.roots.size, 0);
  assert.deepEqual(h.behavior.events.filter(event => event.startsWith("detach")), ["detach:a", "detach:b"]);
  const rejected = await h.reconciler.stageAndApply(request(scene([plane("a")]), "rev-2"));
  assert.equal(rejected.status, "failed");
  assert.equal(rejected.diagnostics[0]!.code, "scene_scope_disposed");
});

test("a frame that never presents fails the reconcile instead of fabricating rendered", async () => {
  const h = harness();
  const failing = new WorldSceneReconciler({
    root: new THREE.Group(), scope, assets: h.manager,
    requestFrame: async () => { throw new Error("context_lost"); },
  });
  const result = await failing.stageAndApply(request(scene([plane("a")]), "rev-1"));
  assert.equal(result.status, "failed");
  assert.equal(result.diagnostics[0]!.code, "scene_frame_unavailable");
  assert.equal(result.receipt, undefined);
  failing.dispose();
});

test("a renderer observer is mandatory and repeated or invalid frame IDs produce no receipt", async () => {
  const h = harness();
  assert.throws(() => new WorldSceneReconciler({ root: new THREE.Group(), scope, assets: h.manager } as never),
    /scene_frame_observer_required/);
  for (const frames of [[NaN], [4, 4], [4, 3], [4, Infinity]]) {
    const receipts: SceneRenderReceipt[] = [];
    const reconciler = new WorldSceneReconciler({ root: new THREE.Group(), scope, assets: h.manager,
      requestFrame: async () => frames.shift()!, onReceipt: receipt => receipts.push(receipt) });
    const result = await reconciler.stageAndApply(request(scene([plane("a")])));
    assert.equal(result.status, "failed");
    assert.equal(result.diagnostics[0]!.code, "scene_frame_unavailable");
    assert.equal(receipts.length, 0);
    reconciler.dispose();
  }
  assert.equal(h.manager.stats().live, 0);
});

test("a scene receipt waits for a completed frame after the swap", async () => {
  const frames = new RenderFrameObserver();
  const manager = new AssetInstanceManager(async (_ref, params) => fakeAsset(params));
  const root = new THREE.Group();
  const receipts: SceneRenderReceipt[] = [];
  const reconciler = new WorldSceneReconciler({ root, scope, assets: manager, requestFrame: frames.requestFrame,
    onReceipt: receipt => receipts.push(receipt) });
  const result = reconciler.stageAndApply(request(scene([plane("a")])));
  await flush();
  assert.equal(root.children.length, 0);
  frames.presented();
  await flush();
  assert.equal(root.children.length, 1);
  assert.equal(receipts.length, 0);
  frames.presented();
  assert.equal((await result).receipt?.frameId, 2);
  assert.equal(receipts.length, 1);
  reconciler.dispose(); frames.dispose();
  assert.equal(manager.stats().live, 0);
});

test("a failed structural replacement keeps the old instance visible and releases only the stage", async () => {
  const h = harness();
  await apply(h, scene([plane("a", "#c8452c", 1)]), "rev-1");
  const oldContent = h.root.children[0]!.children[0]!;
  const manager = h.manager;
  const original = (manager as unknown as { resolve: (ref: unknown, params: unknown) => Promise<AssetInstance> }).resolve;
  (manager as unknown as { resolve: (ref: unknown, params: unknown) => Promise<AssetInstance> }).resolve = async () => {
    throw new Error("creator_scene_asset_ref_invalid");
  };
  const result = await h.reconciler.stageAndApply(request(scene([plane("a", "#c8452c", 2)]), "rev-2"));
  assert.equal(result.status, "failed");
  assert.equal(h.root.children.length, 1);
  assert.equal(h.root.children[0]!.children[0], oldContent);
  assert.equal(oldContent.parent, h.root.children[0]);
  assert.equal(manager.stats().live, 1);
  assert.equal(h.receipts.length, 1);
  (manager as unknown as { resolve: unknown }).resolve = original;
});

test("Base and Candidate reconcilers own separate roots, leases and pick registries", async () => {
  const base = harness({ ...scope, viewRole: "base", previewId: undefined });
  const candidate = harness({ ...scope, viewRole: "candidate", previewId: "preview-1" });
  await apply(base, scene([plane("a", "#ff0000")]), "base-1");
  await apply(candidate, scene([plane("a", "#0000ff")]), "candidate-1");
  assert.notEqual(base.root, candidate.root);
  assert.equal(base.pick.roots.size, 1);
  assert.equal(candidate.pick.roots.size, 1);
  assert.notEqual(base.root.children[0]!.children[0], candidate.root.children[0]!.children[0]);
  candidate.reconciler.dispose();
  assert.equal(base.root.children.length, 1);
  assert.equal(base.manager.stats().live, 1);
});

test("replacing an asset and moving the entity in the same revision applies the new authored transform", async () => {
  const h = harness();
  await apply(h, scene([modelGate("gate", `sha256:${"a".repeat(64)}`, 0)]), "rev-1");
  const oldContent = h.root.children[0]!.children[0]!;
  const result = await apply(h, scene([modelGate("gate", `sha256:${"b".repeat(64)}`, 20)]), "rev-2");
  assert.equal(result.status, "rendered");
  assert.equal(result.diff!.replacedAssets, 1);
  assert.equal(h.root.children[0]!.position.x, 10);
  assert.notEqual(h.root.children[0]!.children[0], oldContent);
  assert.equal(h.root.children[0]!.children[0]!.children[0], h.assets[1]!.root);
  assert.equal(h.manager.stats().live, 1);
});
