import test from "node:test";
import assert from "node:assert/strict";
import { resolveProjectCity } from "../src/projectCityScope.ts";
import { computeSceneDigestV2 } from "@oh-agent/city-sdk";
import { gateApplyWorldEdit } from "@oh-agent/city-sdk/embedded-gate";

test("independent projects only render their exact City identity, revision and seed", () => {
  const city = { schemaVersion: 1, cityId: "city-desert", revision: 2, name: "沙海之门", seed: 42,
    profile: { schemaVersion: 1, id: "egypt-desert", version: 1, biome: "arid",
      geography: { generator: "arid-dunes-v1", parameters: { dunes: { duneScale: 190, duneAmplitude: 11, orientationDeg: 18 } } }, visuals: { themeId: "desert" } } };
  const binding = { cityId: "city-desert", cityRevision: 2, seed: 42 };
  assert.equal(resolveProjectCity(city, binding)?.cityId, binding.cityId);
  assert.equal(resolveProjectCity(city, { ...binding, cityId: "city-miami" }), null);
  assert.equal(resolveProjectCity(city, { ...binding, cityRevision: 1 }), null);
  assert.equal(resolveProjectCity(city, { ...binding, seed: 43 }), null);
  assert.equal(resolveProjectCity(null, binding), null);
});

test("a saved scene overlay remains readable and editable only when its digest is valid", () => {
  const scene = { schemaVersion: 2 as const, objects: [], paths: [] };
  const city = { schemaVersion: 1, cityId: "city-desert", revision: 2, name: "沙海之门", seed: 42,
    profile: { schemaVersion: 1, id: "egypt-desert", version: 1, biome: "arid",
      geography: { generator: "arid-dunes-v1", parameters: { dunes: { duneScale: 190, duneAmplitude: 11, orientationDeg: 18 } } }, visuals: { themeId: "desert" } },
    sceneOverlay: { schemaVersion: 1, sceneDigest: computeSceneDigestV2(scene), scene } };
  const binding = { cityId: city.cityId, cityRevision: city.revision, seed: city.seed };
  assert.ok(resolveProjectCity(city, binding));
  const operations = [{ op: "world.set", params: { "shape.family": "lobed" } }];
  assert.equal(gateApplyWorldEdit(city, 2, operations).ok, true);
  const corrupt = { ...city, sceneOverlay: { ...city.sceneOverlay, sceneDigest: `sha256:${"0".repeat(64)}` } };
  assert.equal(resolveProjectCity(corrupt, binding), null);
  assert.equal(gateApplyWorldEdit(corrupt, 2, operations).ok, false);
});
