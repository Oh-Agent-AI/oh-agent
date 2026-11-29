import test from "node:test";
import assert from "node:assert/strict";
import { validateCityInstanceWithSceneOverlay } from "../src/citySceneOverlay";
import { computeSceneDigestV2 } from "../src/sceneV2";
import { validateCityInstance } from "../src/validate";

const city = { schemaVersion: 1, cityId: "city-a", revision: 2, name: "City", seed: 42,
  profile: { schemaVersion: 1, id: "desert", version: 1, biome: "arid", geography: { generator: "arid-dunes-v1",
    parameters: { dunes: { duneScale: 190, duneAmplitude: 11, orientationDeg: 18 } } }, visuals: { themeId: "desert" } } };
const scene = { schemaVersion: 2 as const, objects: [], paths: [] };
const overlay = { schemaVersion: 1, sceneDigest: computeSceneDigestV2(scene), scene };

test("overlay-aware reads preserve legacy data and reject silent old-client downgrade", () => {
  assert.deepEqual(validateCityInstanceWithSceneOverlay(city), validateCityInstance(city));
  const saved = { ...city, sceneOverlay: overlay };
  assert.equal(validateCityInstance(saved).ok, false);
  const restored = validateCityInstanceWithSceneOverlay(saved);
  assert.ok(restored.ok);
  assert.deepEqual(restored.value.sceneOverlay, overlay);
  assert.ok(Object.isFrozen(restored.value.sceneOverlay?.scene));
});

test("overlay reads reject changed content, unknown fields and malformed graphs", () => {
  for (const candidate of [
    { ...overlay, sceneDigest: `sha256:${"0".repeat(64)}` },
    { ...overlay, schemaVersion: 2 }, { ...overlay, unexpected: true },
    { ...overlay, scene: { ...scene, paths: [{ id: "route", interpolation: "polyline", closed: false, pointsMeters: [] }] } },
  ]) assert.equal(validateCityInstanceWithSceneOverlay({ ...city, sceneOverlay: candidate }).ok, false);
  assert.equal(validateCityInstanceWithSceneOverlay({ ...city, sceneOverlay: undefined }).ok, false);
  assert.equal(validateCityInstanceWithSceneOverlay({ ...city, sceneOverlay: overlay, unknown: 1 }).ok, false);
});
