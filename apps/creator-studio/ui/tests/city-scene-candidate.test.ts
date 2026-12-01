import test from "node:test";
import assert from "node:assert/strict";
import { OFFICIAL_ASSET_FACTORIES_V1, applySceneOperationsV2, computeSceneDigestV2, type SceneDraftV2 } from "@oh-agent/city-sdk";
import type { CityScenePreviewResultV1, CitySceneReadResultV1 } from "../src/features/city/citySceneContracts";
import { buildCitySceneCandidateBundle, changedCitySceneObjectIds } from "../src/features/city/citySceneCandidate";
import { CitySceneCandidateController, scopedCitySceneAssetSource } from "../src/features/city/citySceneCandidateController";
import type { CreatorRequest } from "../src/adapters/creatorHost";

const factory = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
const empty: SceneDraftV2 = { schemaVersion: 2, objects: [], paths: [] };
const operations = [{ op: "scene.object.upsert", object: {
  id: "plane", kind: "model",
  asset: { kind: "factory", id: factory.id, version: factory.version, digest: factory.digest, params: {} },
  transform: { positionMeters: { x: 0, y: 30, z: 0 }, rotationRadians: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  components: { motion: { kind: "orbit", centerMeters: { x: 0, y: 30, z: 0 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true } },
} }];

const applied = applySceneOperationsV2(empty, operations);
if (!applied.ok) throw new Error(applied.diagnostics[0]?.code ?? "scene_apply_failed");
const expectedDigest = computeSceneDigestV2(applied.value);

function preview(candidateRevision: number, digest = expectedDigest): CityScenePreviewResultV1 {
  return {
    cityId: "city-1", candidateId: "candidate-1", baseRevision: 3, candidateRevision,
    sceneDigest: digest, previewId: `preview-${candidateRevision}`,
    diff: { objects: { added: 1, updated: 0, removed: 0 }, paths: { added: 0, updated: 0, removed: 0 },
      changedObjects: [{ id: "plane", action: "added" }] },
    expiresInMs: 300_000, checks: { static: "passed", runtime: "unchecked" },
  };
}

const read = (overlay: CitySceneReadResultV1["sceneOverlay"]): CitySceneReadResultV1 => ({
  cityId: "city-1", revision: 3, sceneOverlay: overlay, runtimeStatus: "not_loaded",
});

test("the Studio builder reconstructs the Host candidate scene and checks its digest", () => {
  const hostPreview = preview(1);
  const bundle = buildCitySceneCandidateBundle({ baseOverlay: null, operations, preview: hostPreview });
  assert.equal(bundle.scene.objects.length, 1);
  assert.equal(computeSceneDigestV2(bundle.scene), hostPreview.sceneDigest);
  assert.throws(() => buildCitySceneCandidateBundle({ baseOverlay: null, operations,
    preview: { ...hostPreview, sceneDigest: `sha256:${"0".repeat(64)}` } }), /city_scene_preview_digest_mismatch/);
});

test("candidate focus excludes unchanged and removed entities", () => {
  const plane = applied.value.objects[0]!;
  const second = { ...plane, id: "second" };
  const base: SceneDraftV2 = { schemaVersion: 2, paths: [], objects: [plane, second] };
  const changed = { ...second, transform: { ...second.transform, positionMeters: { x: 4, y: 30, z: 0 } } };
  const candidate: SceneDraftV2 = { schemaVersion: 2, paths: [], objects: [changed] };
  assert.deepEqual(changedCitySceneObjectIds(base, candidate), ["second"]);
  assert.deepEqual(changedCitySceneObjectIds(base, base), []);
});

test("candidate rendering receives the asset snapshot for its exact City revision", async () => {
  const assets = { schemaVersion: 1 as const, entries: [] };
  const files = new Map<string, Uint8Array>([["model.glb", new Uint8Array([1, 2, 3])]]);
  const calls: Array<[string, number]> = [];
  const request = (async <T,>() => read(null) as T) as CreatorRequest;
  const controller = new CitySceneCandidateController({ request, editorSessionId: "studio",
    assetSource: (cityId, revision) => { calls.push([cityId, revision]); return { assets, files }; },
  });
  const candidate = await controller.begin(preview(1), operations);
  assert.deepEqual(calls, [["city-1", 3]]);
  assert.equal(candidate.assets, assets);
  assert.equal(candidate.files, files);
  const source = { cityId: "city-1", revision: 3, world: { assets, files } };
  assert.equal(scopedCitySceneAssetSource(source, "city-1", 3), source.world);
  assert.equal(scopedCitySceneAssetSource(source, "other-city", 3), null);
  assert.equal(scopedCitySceneAssetSource(source, "city-1", 4), null);
});

test("the controller keeps a stable candidate scope while Host previewId changes per revision", async () => {
  const received: CityScenePreviewResultV1[] = [];
  const request = (async <T,>(method: string, payload: Record<string, unknown>) => {
    if (method !== "creator.city.scene.read") throw new Error("unexpected_method");
    assert.equal(payload.cityId, "city-1");
    return read(null) as T;
  }) as CreatorRequest;
  const controller = new CitySceneCandidateController({ request, editorSessionId: "studio-session",
    onChange: candidate => { if (candidate) received.push(preview(candidate.candidateRevision)); } });
  const first = preview(1);
  const second = preview(2);
  const candidate = await controller.begin(first, operations);
  assert.equal(candidate.scope.previewId, "candidate-1");
  assert.equal(candidate.scope.editorSessionId, "studio-session");
  assert.equal(candidate.definition.objects.length, 1);
  assert.equal(candidate.hostPreviewId, "preview-1");
  assert.equal(controller.receipt, null);
  candidate.onReceipt?.({ cityId: "city-1", previewId: "renderer-preview", candidateRevision: 1,
    sceneDigest: candidate.sceneDigest, generation: 1, frameId: 7, status: "rendered", errors: [] });
  assert.equal(controller.receipt?.previewId, "preview-1");
  const revised = await controller.begin(second, operations);
  assert.equal(revised.scope.previewId, "candidate-1");
  assert.equal(revised.candidateRevision, 2);
  assert.equal(controller.receipt, null);
  revised.onReceipt?.({ cityId: "city-1", previewId: "renderer-preview-2", candidateRevision: 2,
    sceneDigest: revised.sceneDigest, generation: 2, frameId: 9, status: "rendered", errors: [] });
  assert.equal(controller.receipt?.previewId, "preview-2");
  revised.onStatus?.("failed");
  assert.equal(controller.receipt, null);
  controller.clear();
  assert.equal(controller.candidate, null);
});

test("successive deltas use the previous candidate and revoke old receipts on a failed update", async () => {
  const request = (async <T,>() => read(null) as T) as CreatorRequest;
  const controller = new CitySceneCandidateController({ request, editorSessionId: "studio-session" });
  const first = await controller.begin(preview(1), operations);
  first.onReceipt?.({ cityId: "city-1", previewId: "renderer", candidateRevision: 1,
    sceneDigest: first.sceneDigest, generation: 1, frameId: 7, status: "rendered", errors: [] });
  assert.ok(controller.receipt);
  const delta = [{ op: "scene.object.upsert", object: { ...operations[0]!.object, id: "plane-two" } }];
  const updatedScene = applySceneOperationsV2(applied.value, delta);
  assert.ok(updatedScene.ok);
  const second = await controller.begin(preview(2, computeSceneDigestV2(updatedScene.value)), delta);
  assert.equal(second.definition.objects.length, 2);
  assert.equal(controller.receipt, null);
  first.onReceipt?.({ cityId: "city-1", previewId: "renderer", candidateRevision: 1,
    sceneDigest: first.sceneDigest, generation: 2, frameId: 8, status: "rendered", errors: [] });
  assert.equal(controller.receipt, null);
  second.onReceipt?.({ cityId: "city-1", previewId: "renderer", candidateRevision: 2,
    sceneDigest: second.sceneDigest, generation: 3, frameId: 9, status: "rendered", errors: [] });
  assert.ok(controller.receipt);
  await assert.rejects(controller.begin(preview(4), operations), /city_scene_candidate_history_unavailable/);
  assert.equal(controller.receipt, null);
  second.onReceipt?.({ cityId: "city-1", previewId: "renderer", candidateRevision: 2,
    sceneDigest: second.sceneDigest, generation: 4, frameId: 10, status: "rendered", errors: [] });
  assert.equal(controller.receipt, null);
});
