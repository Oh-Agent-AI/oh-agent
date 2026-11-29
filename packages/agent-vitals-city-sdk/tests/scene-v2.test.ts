import assert from "node:assert/strict";
import test from "node:test";
import {
  applySceneOperationsV2, computeSceneDigestV2, migrateSceneDraftV1, SCENE_V2_LIMITS, validateSceneDraftV2,
  type SceneDraftV2, type SceneModelObjectV2, type ScenePathV1,
} from "../src/sceneV2";
import type { Result } from "../src/types";
import { validateSceneDraft } from "../src/validate";
import { OFFICIAL_ASSET_FACTORIES_V1, resolveSceneAssetFactoryV1, validateSceneFactoryBindingsV2, type CreatorAssetFactoryV1 } from "../src/creatorAssetFactories";
import { CREATOR_LIMITS_V1 } from "../src/creatorCapabilities";

const transform = {
  positionMeters: { x: 0, y: 50, z: 0 }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
};
const path: ScenePathV1 = {
  id: "coast-tour", interpolation: "polyline", closed: true,
  pointsMeters: [{ x: -0.0000001, y: 50, z: 0 }, { x: 70.5, y: 55, z: 0 }, { x: 0, y: 50, z: 80 }],
};
const airplane: SceneModelObjectV2 = {
  id: "scenic-airplane", kind: "model",
  asset: { kind: "factory", id: "official.aircraft.biplane", version: "1.0.0", digest: "sha256:" + "b".repeat(64),
    params: { color: "朱红🛩", radiusMeters: 1.75 } },
  transform,
  components: { placement: { kind: "air", minClearanceMeters: 15 },
    motion: { kind: "path-follow", pathId: path.id, speedMetersPerSecond: 27.25, loop: true, orientToPath: true, phase01: 0.125 },
    animation: { id: "propeller", version: "1", enabled: true } },
};
const empty: SceneDraftV2 = { schemaVersion: 2, objects: [], paths: [] };
const duringFlight: SceneDraftV2 = { schemaVersion: 2, objects: [airplane], paths: [path] };

function expectValue<T>(result: Result<T>): T {
  if (!result.ok) assert.fail(JSON.stringify(result.diagnostics));
  return result.value;
}

function expectCode(result: Result<unknown>, code: string): void {
  assert.equal(result.ok, false);
  assert.equal(result.diagnostics[0]?.code, code);
}

test("migrates every V1 object without changing model pins, geometry, or implicit absolute placement", () => {
  const legacy = {
    schemaVersion: 1,
    objects: [
      { id: "tree", kind: "model", asset: {
        package: { kind: "city-world", id: "park", version: "v1 build", digest: "legacy-package-digest" },
        assetId: "oak", digest: "sha256:" + "a".repeat(64),
      }, transform },
      { id: "start", kind: "anchor", anchor: { id: "start", kind: "spawn", capabilities: ["fly"], geometryRef: "airfield" }, transform },
      { id: "fence", kind: "collider", shape: "box", sizeMeters: { x: 4, y: 2, z: 3 }, transform },
    ],
  };
  const original = expectValue(validateSceneDraft(legacy));
  const migrated = expectValue(migrateSceneDraftV1(legacy));
  assert.deepEqual(migrated.paths, []);
  assert.deepEqual(migrated.objects.map(object => object.kind === "model" && object.asset.kind === "model"
    ? { ...object, asset: object.asset.ref } : object), original.objects);
  assert.ok(migrated.objects[0]?.kind === "model" && migrated.objects[0].components === undefined);
  expectCode(validateSceneDraft(migrated), "scene_invalid_shape");
  expectCode(validateSceneDraftV2(legacy), "scene_v2_invalid_shape");
});

test("validates a detached scene and hashes content with canonical keys and original array order", () => {
  const input = structuredClone(duringFlight);
  const scene = expectValue(validateSceneDraftV2(input));
  const digest = computeSceneDigestV2(scene);
  assert.match(digest, /^sha256:[a-f0-9]{64}$/);
  (input.paths[0]!.pointsMeters[0] as { y: number }).y = 55;
  assert.equal(scene.paths[0]!.pointsMeters[0]!.y, 50);
  assert.ok(Object.isFrozen(scene.paths[0]!.pointsMeters[0]));

  const reordered = expectValue(validateSceneDraftV2({
    paths: [path], objects: [{ ...airplane, transform: { ...transform, positionMeters: { z: 0, y: 50, x: -0 } } }], schemaVersion: 2,
  }));
  assert.equal(computeSceneDigestV2(reordered), digest);
  assert.notEqual(computeSceneDigestV2(expectValue(validateSceneDraftV2({
    ...duringFlight, paths: [{ ...path, pointsMeters: [...path.pointsMeters].reverse() }],
  }))), digest);
});

test("rejects unknown fields, non-JSON values, duplicate IDs, unsafe paths, and collection budget overflows", () => {
  const sceneWith = (object: unknown) => ({ ...duringFlight, objects: [object] });
  expectCode(validateSceneDraftV2({ objects: [], paths: [] }), "scene_v2_invalid_shape");
  expectCode(validateSceneDraftV2(sceneWith({ ...airplane, scripts: [] })), "scene_object_invalid");
  expectCode(validateSceneDraftV2(sceneWith({ ...airplane, asset: { ...airplane.asset, digest: "latest" } })), "scene_asset_ref_invalid");
  expectCode(validateSceneDraftV2(sceneWith({ ...airplane, asset: { ...airplane.asset, params: { tint: ["red"] } } })), "scene_asset_ref_invalid");
  expectCode(validateSceneDraftV2(sceneWith({ ...airplane, transform: { ...transform, positionMeters: { x: NaN, y: 50, z: 0 } } })), "scene_transform_invalid");
  expectCode(validateSceneDraftV2(sceneWith({ ...airplane, components: { motion: { kind: "script" } } })), "scene_v2_motion_invalid");
  expectCode(validateSceneDraftV2({ ...duringFlight, objects: [airplane, airplane] }), "scene_object_duplicate_id");
  expectCode(validateSceneDraftV2({ ...duringFlight, paths: [path, path] }), "scene_v2_path_duplicate_id");
  expectCode(validateSceneDraftV2({ ...duringFlight, paths: [] }), "scene_v2_motion_path_invalid");
  expectCode(validateSceneDraftV2({ ...duringFlight, paths: [{ ...path, closed: false }] }), "scene_v2_motion_path_invalid");
  expectCode(validateSceneDraftV2({ ...duringFlight, paths: [{ ...path, pointsMeters: [...path.pointsMeters, path.pointsMeters[0]!] }] }), "scene_v2_path_invalid");
  expectCode(validateSceneDraftV2({ ...empty, paths: Array(SCENE_V2_LIMITS.paths + 1).fill(path) }), "scene_v2_collection_invalid");
  expectCode(validateSceneDraftV2({ ...empty, objects: new Array(1) }), "scene_v2_collection_invalid");
  const points = Array.from({ length: SCENE_V2_LIMITS.pointsPerPath }, (_, x) => ({ x, y: 50, z: 0 }));
  const paths = Array.from({ length: SCENE_V2_LIMITS.totalPoints / points.length + 1 },
    (_, index) => ({ ...path, id: `path-${index}`, pointsMeters: points }));
  expectCode(validateSceneDraftV2({ ...empty, paths }), "scene_v2_path_budget_exceeded");
});

test("applies batches atomically with forward references and referential deletes", () => {
  const created = expectValue(applySceneOperationsV2(empty, [
    { op: "scene.object.upsert", object: airplane }, { op: "scene.path.upsert", path },
  ]));
  assert.deepEqual(created, duringFlight);
  expectCode(applySceneOperationsV2(created, [{ op: "scene.path.remove", pathId: path.id }]), "scene_v2_motion_path_invalid");
  assert.deepEqual(created, duringFlight);
  assert.deepEqual(expectValue(applySceneOperationsV2(created, [
    { op: "scene.path.remove", pathId: path.id }, { op: "scene.object.remove", objectId: airplane.id },
  ])), empty);
  expectCode(applySceneOperationsV2(empty, [
    { op: "scene.object.upsert", object: { ...airplane, transform: null } },
    { op: "scene.object.remove", objectId: airplane.id },
  ]), "scene_transform_invalid");
  expectCode(applySceneOperationsV2(empty, [{ op: "scene.object.remove", objectId: airplane.id, extra: true }]), "scene_v2_operation_invalid");
});

test("verifies exact factory pins, parameter ranges and asset-bound animation versions", () => {
  const { id, version, digest } = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
  const asset = { kind: "factory", id, version, digest, params: {} } as const;
  assert.deepEqual(expectValue(resolveSceneAssetFactoryV1(asset)).params, { color: "#c8452c", radiusMeters: 1 });
  assert.deepEqual(expectValue(resolveSceneAssetFactoryV1({ ...asset, params: { color: "#4477CC", radiusMeters: 1.5 } })).params,
    { color: "#4477CC", radiusMeters: 1.5 });
  expectCode(resolveSceneAssetFactoryV1({ ...asset, version: "9.0.0" }), "scene_v2_factory_unavailable");
  expectCode(resolveSceneAssetFactoryV1({ ...asset, digest: "sha256:" + "0".repeat(64) }), "scene_v2_factory_unavailable");
  for (const params of [{ radiusMeters: 80 }, { color: "red" }, { url: "file:///tmp/texture" }]) {
    expectCode(resolveSceneAssetFactoryV1({ ...asset, params }), "scene_v2_factory_params_invalid");
  }
  const boundScene = (animation: unknown) => expectValue(validateSceneDraftV2({ ...duringFlight, objects: [
    { ...airplane, asset, components: { ...airplane.components, animation } },
  ] }));
  const valid = { id: "propeller", version: "1", enabled: true };
  assert.ok(validateSceneFactoryBindingsV2(boundScene(valid)).ok);
  expectCode(validateSceneFactoryBindingsV2(boundScene({ ...valid, version: "2" })), "scene_v2_animation_unavailable");
  expectCode(validateSceneFactoryBindingsV2(boundScene({ ...valid, params: { speed: 2 } })), "scene_v2_animation_unavailable");
});

test("resolves a non-aircraft factory with its own typed parameter schema", () => {
  const lantern: CreatorAssetFactoryV1 = {
    ...OFFICIAL_ASSET_FACTORIES_V1[0], id: "test.decor.lantern", name: "Lantern", forwardAxis: "-Z", animations: [],
    parameterSchema: { type: "object", additionalProperties: false, properties: {
      intensity: { type: "number", minimum: 0, maximum: 10 }, lit: { type: "boolean", default: true },
    }, required: ["intensity"] },
  };
  const { id, version, digest } = lantern;
  const ref = { kind: "factory", id, version, digest, params: { intensity: 2 } } as const;
  assert.deepEqual(expectValue(resolveSceneAssetFactoryV1(ref, [lantern])).params, { intensity: 2, lit: true });
  expectCode(resolveSceneAssetFactoryV1({ ...ref, params: { radiusMeters: 1 } }, [lantern]), "scene_v2_factory_params_invalid");
  expectCode(resolveSceneAssetFactoryV1(ref), "scene_v2_factory_unavailable");
});

test("scene operation batches respect the existing Creator preview limit", () => {
  assert.equal(SCENE_V2_LIMITS.operations, 128);
  assert.equal(SCENE_V2_LIMITS.operations, CREATOR_LIMITS_V1.maxOperationsPerPreview);
  const remove = { op: "scene.object.remove", objectId: "missing" };
  assert.deepEqual(expectValue(applySceneOperationsV2(empty, Array(128).fill(remove))), empty);
  expectCode(applySceneOperationsV2(empty, Array(129).fill(remove)), "scene_v2_operations_invalid");
});
