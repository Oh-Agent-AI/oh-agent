import test from "node:test";
import assert from "node:assert/strict";
import { citySceneCandidateMatches, createCitySceneCandidate, restoreCitySceneCandidate, reviseCitySceneCandidate, revertCitySceneCandidate } from "../src/citySceneCandidate";
import { OFFICIAL_ASSET_FACTORIES_V1 } from "../src/creatorAssetFactories";

const empty = { schemaVersion: 2, objects: [], paths: [] };
const factory = OFFICIAL_ASSET_FACTORIES_V1[0];
const model = { id: "one", kind: "model", asset: { kind: "factory", id: factory.id, version: factory.version, digest: factory.digest, params: {} },
  transform: { positionMeters: { x: 0, y: 20, z: 0 }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  components: { motion: { kind: "path-follow", pathId: "route", speedMetersPerSecond: 2, loop: false, orientToPath: true, phase01: 0 } } };
const path = { id: "route", interpolation: "polyline", closed: false, pointsMeters: [{ x: 0, y: 20, z: 0 }, { x: 5, y: 20, z: 0 }] };

test("candidate revisions atomically apply forward references and isolate old snapshots", () => {
  const start = createCitySceneCandidate({ cityId: "city-a", candidateId: "candidate-1", baseRevision: 3, scene: empty });
  assert.ok(start.ok);
  const next = reviseCitySceneCandidate(start.value, start.value, [{ op: "scene.object.upsert", object: model }, { op: "scene.path.upsert", path }]);
  assert.ok(next.ok);
  assert.equal(next.value.candidateRevision, 1);
  assert.notEqual(next.value.sceneDigest, start.value.sceneDigest);
  assert.equal(start.value.scene.objects.length, 0);
  assert.ok(Object.isFrozen(next.value.scene.objects[0]));
  assert.equal(citySceneCandidateMatches(next.value, start.value), false);
  assert.equal(reviseCitySceneCandidate(next.value, start.value, [{ op: "scene.path.remove", pathId: "route" }]).ok, false);
  assert.equal(reviseCitySceneCandidate(next.value, next.value, [{ op: "scene.path.remove", pathId: "route" }]).ok, false);
  assert.equal(next.value.scene.paths.length, 1);
});

test("candidate checks prevent cross-city, forged content and untrusted factory edits", () => {
  const start = createCitySceneCandidate({ cityId: "city-a", candidateId: "candidate-1", baseRevision: 3, scene: empty });
  assert.ok(start.ok);
  const remove = [{ op: "scene.object.remove", objectId: "one" }];
  assert.equal(reviseCitySceneCandidate(start.value, { ...start.value, cityId: "city-b" }, remove).ok, false);
  assert.equal(reviseCitySceneCandidate({ ...start.value, scene: { ...empty, paths: [path] } }, start.value, remove).ok, false);
  const bad = { ...model, asset: { ...model.asset, digest: `sha256:${"0".repeat(64)}` }, components: {} };
  assert.equal(reviseCitySceneCandidate(start.value, start.value, [{ op: "scene.object.upsert", object: bad }]).ok, false);
  assert.equal(createCitySceneCandidate({ cityId: "city-a", candidateId: "candidate-1", baseRevision: Number.MAX_SAFE_INTEGER + 1, scene: empty }).ok, false);
});

test("restore validates the exact persisted identity and content before returning a detached snapshot", () => {
  const initial = createCitySceneCandidate({ cityId: "city-a", candidateId: "candidate-1", baseRevision: 3, scene: empty });
  assert.ok(initial.ok);
  const edited = reviseCitySceneCandidate(initial.value, initial.value, [{ op: "scene.object.upsert", object: model }, { op: "scene.path.upsert", path }]);
  assert.ok(edited.ok);
  const stored = JSON.parse(JSON.stringify(edited.value));
  const restored = restoreCitySceneCandidate(stored, edited.value);
  assert.ok(restored.ok);
  stored.scene.paths[0].pointsMeters[0].y = 999;
  assert.equal(restored.value.scene.paths[0]!.pointsMeters[0]!.y, 20);
  assert.equal(restoreCitySceneCandidate(stored, edited.value).ok, false);
  assert.equal(restoreCitySceneCandidate(edited.value, { ...edited.value, cityId: "city-b" }).ok, false);
  assert.equal(restoreCitySceneCandidate({ ...edited.value, extra: true }, edited.value).ok, false);
  assert.equal(restoreCitySceneCandidate({ ...edited.value, candidateRevision: Number.MAX_SAFE_INTEGER + 1 }, edited.value).ok, false);
});

test("undo and redo create new revisions and reject stale or foreign history", () => {
  const initial = createCitySceneCandidate({ cityId: "city-a", candidateId: "candidate-1", baseRevision: 3, scene: empty });
  assert.ok(initial.ok);
  const edited = reviseCitySceneCandidate(initial.value, initial.value, [{ op: "scene.object.upsert", object: model }, { op: "scene.path.upsert", path }]);
  assert.ok(edited.ok);
  const undone = revertCitySceneCandidate(edited.value, edited.value, initial.value, initial.value);
  assert.ok(undone.ok);
  assert.equal(undone.value.candidateRevision, 2);
  assert.equal(undone.value.sceneDigest, initial.value.sceneDigest);
  const redone = revertCitySceneCandidate(undone.value, undone.value, edited.value, edited.value);
  assert.ok(redone.ok);
  assert.equal(redone.value.candidateRevision, 3);
  assert.equal(redone.value.sceneDigest, edited.value.sceneDigest);
  assert.equal(revertCitySceneCandidate(undone.value, edited.value, initial.value, initial.value).ok, false);
  const foreign = createCitySceneCandidate({ cityId: "city-b", candidateId: "candidate-1", baseRevision: 3, scene: empty });
  assert.ok(foreign.ok);
  assert.equal(revertCitySceneCandidate(edited.value, edited.value, foreign.value, foreign.value).ok, false);
  assert.equal(revertCitySceneCandidate(edited.value, edited.value, edited.value, edited.value).ok, false);
  assert.equal(revertCitySceneCandidate(edited.value, edited.value, { ...initial.value, scene: edited.value.scene }, initial.value).ok, false);
  assert.equal(edited.value.scene.objects.length, 1);
});
