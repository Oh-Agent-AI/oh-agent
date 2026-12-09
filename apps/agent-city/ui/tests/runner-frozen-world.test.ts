import assert from "node:assert/strict";
import { test } from "node:test";
import { computeSceneDigestV2, OFFICIAL_ASSET_FACTORIES_V1, type SceneDraftV2 } from "@oh-agent/city-sdk";
import * as THREE from "three";
import { AssetInstanceManager } from "../src/engine/world/assetInstanceManager";
import { WorldSceneCandidateLayer } from "../src/viewport/worldSceneCandidateLayer";
import type { WorldPreviewSession } from "../src/engine/world/worldPreviewSession";
import { parseRunnerFrozenWorld } from "../src/run/runnerFrozenWorld";
import type { CodeRunBoot } from "../src/run/boot";
import { MIAMI_CITY_WORLD_V1 } from "../src/engine/cityWorldProfile";

const factory = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
const scene: SceneDraftV2 = {
  schemaVersion: 2, paths: [],
  objects: [{
    id: "scenic-plane", kind: "model",
    asset: { kind: "factory", id: factory.id, version: factory.version, digest: factory.digest, params: {} },
    transform: {
      positionMeters: { x: 30, y: 50, z: 0 },
      rotationRadians: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    components: {
      placement: { kind: "air", minClearanceMeters: 10 },
      motion: {
        kind: "orbit", centerMeters: { x: 0, y: 50, z: 0 }, radiusMeters: 30,
        speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true,
      },
    },
  }],
};
const sceneDigest = computeSceneDigestV2(scene);

const boot: Pick<CodeRunBoot, "cityId" | "cityRevision" | "source"> = {
  cityId: "city:one",
  cityRevision: 1,
  source: {
    cityId: "city:one", cityRevision: 1, seed: 42,
    profile: MIAMI_CITY_WORLD_V1, planPatch: null, sceneDigest, worldPackage: null,
  },
};

test("parseRunnerFrozenWorld accepts empty overlay for legacy cities", () => {
  const parsed = parseRunnerFrozenWorld({
    cityId: "city:one", cityRevision: 1, sceneDigest: null, sceneOverlay: null,
    worldPackage: null, assets: null,
  }, { ...boot, source: { ...boot.source, sceneDigest: null } });
  assert.equal(parsed.candidate, null);
  assert.equal(parsed.sceneDigest, null);
});

test("parseRunnerFrozenWorld projects overlay and rejects identity mismatch", () => {
  const parsed = parseRunnerFrozenWorld({
    cityId: "city:one", cityRevision: 1, sceneDigest,
    sceneOverlay: { schemaVersion: 1, sceneDigest, scene },
    worldPackage: null, assets: { schemaVersion: 1, entries: [] },
  }, boot);
  assert.ok(parsed.candidate);
  assert.equal(parsed.candidate!.sceneDigest, sceneDigest);
  assert.equal(parsed.candidate!.definition.objects[0]?.id, "scenic-plane");
  assert.equal(parsed.candidate!.scope.viewRole, "base");
  assert.throws(() => parseRunnerFrozenWorld({
    cityId: "city:other", cityRevision: 1, sceneDigest,
    sceneOverlay: { schemaVersion: 1, sceneDigest, scene },
    worldPackage: null, assets: null,
  }, boot), /run_city_scene_mismatch/);
  assert.throws(() => parseRunnerFrozenWorld({
    cityId: "city:one", cityRevision: 1, sceneDigest: `sha256:${"00".repeat(32)}`,
    sceneOverlay: { schemaVersion: 1, sceneDigest, scene },
    worldPackage: null, assets: null,
  }, boot), /run_city_scene_invalid/);
});

test("runner frozen overlay mounts via WorldSceneCandidateLayer and disposes cleanly", async () => {
  const parsed = parseRunnerFrozenWorld({
    cityId: "city:one", cityRevision: 1, sceneDigest,
    sceneOverlay: { schemaVersion: 1, sceneDigest, scene },
    worldPackage: null, assets: { schemaVersion: 1, entries: [] },
  }, boot);
  assert.ok(parsed.candidate);
  const root = new THREE.Group();
  let session: WorldPreviewSession | undefined;
  const manager = new AssetInstanceManager(async () => {
    const model = new THREE.Group();
    return { root: model, release: () => model.removeFromParent() };
  });
  const layer = new WorldSceneCandidateLayer(
    {
      addOverlay: object => root.add(object),
      removeOverlay: object => root.remove(object),
      attachWorldPreviewSession: value => { session = value; return () => { session = undefined; }; },
    },
    parsed.candidate!.assets,
    parsed.candidate!.files,
    { scope: parsed.candidate!.scope, createManager: () => manager },
  );
  const pending = layer.reconcile({
    baseRevision: parsed.candidate!.baseRevision,
    candidateRevision: parsed.candidate!.candidateRevision,
    sceneDigest: parsed.candidate!.sceneDigest,
    definition: parsed.candidate!.definition,
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  session!.tick(0); session!.presented();
  await new Promise(resolve => setTimeout(resolve, 0));
  session!.tick(0); session!.presented();
  assert.equal((await pending).status, "rendered");
  assert.equal(manager.stats().live, 1);
  layer.dispose();
  assert.equal(root.children.length, 0);
  assert.equal(manager.stats().live, 0);
});
