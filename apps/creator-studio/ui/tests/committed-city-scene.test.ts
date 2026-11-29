import test from "node:test";
import assert from "node:assert/strict";
import { computeSceneDigestV2, OFFICIAL_ASSET_FACTORIES_V1, type SceneDraftV2 } from "@oh-agent/city-sdk";
import { committedCityScene, selectCityScene } from "../src/features/city/committedCityScene";
import * as THREE from "three";
import { AssetInstanceManager } from "../../../agent-city/ui/src/engine/world/assetInstanceManager";
import { WorldSceneCandidateLayer } from "../../../agent-city/ui/src/viewport/worldSceneCandidateLayer";
import type { WorldPreviewSession } from "../../../agent-city/ui/src/engine/world/worldPreviewSession";

const factory = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
const scene: SceneDraftV2 = { schemaVersion: 2, paths: [], objects: [0, 1, 2].map(index => ({
  id: `plane-${index}`, kind: "model" as const,
  asset: { kind: "factory" as const, id: factory.id, version: factory.version, digest: factory.digest, params: {} },
  transform: { positionMeters: { x: index * 10, y: 30, z: 0 }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  components: { motion: { kind: "orbit" as const, centerMeters: { x: index * 10, y: 30, z: 0 }, radiusMeters: 5,
    speedMetersPerSecond: 2, phaseRadians: 0, orientToPath: true } },
})) };
const city = { schemaVersion: 1, cityId: "city-desert", revision: 2, name: "沙海之门", seed: 42,
  profile: { schemaVersion: 1, id: "egypt-desert", version: 1, biome: "arid",
    geography: { generator: "arid-dunes-v1", parameters: { dunes: { duneScale: 190, duneAmplitude: 11, orientationDeg: 18 } } }, visuals: { themeId: "desert" } },
  sceneOverlay: { schemaVersion: 1, sceneDigest: computeSceneDigestV2(scene), scene } };

test("reopening restores the exact validated City-owned scene and isolates stale candidates", () => {
  const restored = committedCityScene(JSON.parse(JSON.stringify(city)));
  assert.ok(restored);
  assert.equal(restored.scope.cityId, city.cityId);
  assert.equal(restored.scope.viewRole, "base");
  assert.equal(restored.definition.objects.length, 3);
  assert.equal(restored.sceneDigest, city.sceneOverlay.sceneDigest);
  const candidate = { ...restored, scope: { ...restored.scope, viewRole: "candidate" as const }, candidateRevision: 1 };
  assert.equal(selectCityScene(city, restored, candidate), candidate);
  assert.equal(selectCityScene(city, restored, { ...candidate, baseRevision: 1 }), restored);
  assert.equal(selectCityScene(city, restored, { ...candidate, scope: { ...candidate.scope, cityId: "other" } }), restored);
  const corrupt = { ...city, sceneOverlay: { ...city.sceneOverlay, sceneDigest: `sha256:${"0".repeat(64)}` } };
  assert.throws(() => committedCityScene(corrupt), /city_scene_overlay_invalid/);
  const { sceneOverlay: _, ...legacy } = city;
  assert.equal(committedCityScene(legacy), undefined);
});

test("restored entities attach to the world frame loop and continue without a game", async () => {
  const restored = committedCityScene(JSON.parse(JSON.stringify(city)))!;
  const root = new THREE.Group();
  const models: THREE.Group[] = [];
  let session: WorldPreviewSession | undefined;
  const manager = new AssetInstanceManager(async () => {
    const model = new THREE.Group(); models.push(model);
    return { root: model, release: () => model.removeFromParent() };
  });
  const layer = new WorldSceneCandidateLayer({ addOverlay: object => root.add(object), removeOverlay: object => root.remove(object),
    attachWorldPreviewSession: value => { session = value; return () => { session = undefined; }; } }, restored.assets, restored.files,
  { scope: restored.scope, createManager: () => manager });
  const pending = layer.reconcile(restored);
  await new Promise(resolve => setTimeout(resolve, 0));
  session!.tick(0); session!.presented();
  await new Promise(resolve => setTimeout(resolve, 0));
  session!.tick(0); session!.presented();
  assert.equal((await pending).status, "rendered");
  assert.equal(manager.stats().live, 3);
  const before = models.map(model => model.getWorldPosition(new THREE.Vector3()).clone());
  session!.tick(1); session!.presented();
  assert.ok(models.every((model, index) => model.getWorldPosition(new THREE.Vector3()).distanceTo(before[index]!) > 0.1));
  layer.dispose();
  assert.equal(root.children.length, 0);
  assert.equal(manager.stats().live, 0);
});
