import { test } from "node:test";
import assert from "node:assert/strict";
import { modelViewSource } from "../src/features/preview/modelViewSource.ts";

const asset = { package: { kind: "city-layout", id: "layout", version: "1", digest: "layout-digest" }, assetId: "helmet", digest: "sha256:abc" };
const scene = { scene: { schemaVersion: 1, objects: [{ id: "helmet-instance", kind: "model", asset }] }, assets: { schemaVersion: 1, entries: [] }, files: new Map() } as any;

test("model view never falls back to project assets when a city scope is present", () => {
  assert.equal(modelViewSource(null, scene)[0]?.id, "helmet-instance");
  assert.deepEqual(modelViewSource({ invalid: true }, scene), []);
  assert.deepEqual(modelViewSource(null, null), []);
});

test("valid city scope selects its factory model and an empty city never shows project models", async () => {
  const { computeSceneDigestV2, OFFICIAL_ASSET_FACTORIES_V1 } = await import("@oh-agent/city-sdk");
  const factory = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
  const cityScene = { schemaVersion: 2 as const, paths: [], objects: [{ id: "plane", kind: "model" as const, asset: { kind: "factory" as const, id: factory.id, version: factory.version, digest: factory.digest, params: {} }, transform: { positionMeters: { x: 0, y: 30, z: 0 }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } }, components: {} }] };
  const city = { schemaVersion: 1, cityId: "city-desert", revision: 2, name: "沙海之门", seed: 42, profile: { schemaVersion: 1, id: "egypt-desert", version: 1, biome: "arid", geography: { generator: "arid-dunes-v1", parameters: { dunes: { duneScale: 190, duneAmplitude: 11, orientationDeg: 18 } } }, visuals: { themeId: "desert" } } };
  assert.deepEqual(modelViewSource(city, scene), []);
  assert.deepEqual(modelViewSource({ ...city, sceneOverlay: { schemaVersion: 1, sceneDigest: computeSceneDigestV2(cityScene), scene: cityScene } }, scene).map(item => item.id), ["plane"]);
});
