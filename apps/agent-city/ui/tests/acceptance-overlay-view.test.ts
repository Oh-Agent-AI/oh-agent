import assert from "node:assert/strict";
import { test } from "node:test";
import { computeSceneDigestV2, OFFICIAL_ASSET_FACTORIES_V1, type SceneDraftV2 } from "@oh-agent/city-sdk";
import { acceptanceEnabled, parseAcceptanceCityScene, pickFocusEntity } from "../src/acceptance/acceptanceOverlayView";

const factory = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
const object = (id: string, x: number, z: number) => ({
  id, kind: "model" as const,
  asset: { kind: "factory" as const, id: factory.id, version: factory.version, digest: factory.digest, params: {} },
  transform: { positionMeters: { x, y: 60, z }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 10, y: 10, z: 10 } },
  components: { placement: { kind: "air" as const, minClearanceMeters: 10 } },
});
const scene: SceneDraftV2 = { schemaVersion: 2, paths: [], objects: [object("far", 300, 300), object("near", 0, 0)] };
const sceneDigest = computeSceneDigestV2(scene);

test("acceptanceEnabled is false unless the host injected true", () => {
  assert.equal(acceptanceEnabled({} as Window), false);
  assert.equal(acceptanceEnabled({ __OH_AGENT_ACCEPTANCE__: "1" } as never), false);
  assert.equal(acceptanceEnabled({ __OH_AGENT_ACCEPTANCE__: true } as never), true);
});

test("parseAcceptanceCityScene builds a base-layer candidate and picks the entity nearest the origin", () => {
  const parsed = parseAcceptanceCityScene({
    cityId: "city:one", revision: 4, seed: 7, profile: null,
    sceneOverlay: { schemaVersion: 1, sceneDigest, scene },
  });
  assert.ok(parsed);
  assert.equal(parsed!.sceneDigest, sceneDigest);
  assert.equal(parsed!.candidate!.scope.viewRole, "base");
  assert.equal(parsed!.focusEntityId, "near");
  assert.equal(pickFocusEntity([]), null);
});

test("parseAcceptanceCityScene drops a tampered overlay digest and tolerates no overlay", () => {
  const tampered = parseAcceptanceCityScene({
    cityId: "city:one", revision: 4, seed: 7, profile: null,
    sceneOverlay: { schemaVersion: 1, sceneDigest: "sha256:" + "0".repeat(64), scene },
  });
  assert.equal(tampered!.candidate, null);
  const legacy = parseAcceptanceCityScene({ cityId: "city:one", revision: 0, seed: 7, profile: null, sceneOverlay: null });
  assert.equal(legacy!.candidate, null);
  assert.equal(parseAcceptanceCityScene(null), null);
});
