import test from "node:test";
import assert from "node:assert/strict";
import { computeSceneDigestV2, OFFICIAL_ASSET_FACTORIES_V1, type SceneDraftV2 } from "@oh-agent/city-sdk";
import { committedCityScene, selectCityScene } from "../src/features/city/committedCityScene";

// 契约半场：已提交场景投影与基线/候选选择是纯函数（单源 @oh-agent/city-sdk/committed-scene，
// Studio 本地路径 re-export 保持兼容），纯数据断言留在 Studio。渲染半场（资产实例管理器 /
// 候选场景层 / 世界预览会话）已迁 agent-city/ui/tests/committed-city-scene-render.test.ts，
// 本文件不再引用引擎实现。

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
