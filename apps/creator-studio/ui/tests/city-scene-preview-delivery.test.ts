import test from "node:test";
import assert from "node:assert/strict";
import { deliverCityScenePreview } from "../src/features/city/cityScenePreviewDelivery";
import type { CityScenePreviewResultV1 } from "../src/features/city/citySceneContracts";

const preview: CityScenePreviewResultV1 = { cityId: "city-1", candidateId: "candidate-1", baseRevision: 2,
  candidateRevision: 1, previewId: "preview-1", sceneDigest: `sha256:${"a".repeat(64)}`,
  diff: { objects: { added: 1, updated: 0, removed: 0 }, paths: { added: 0, updated: 0, removed: 0 }, changedObjects: [] },
  expiresInMs: 300_000, checks: { static: "passed", runtime: "unchecked" } };

test("delivery waits for reconstruction and does not claim rendering", async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let returned = false;
  const result = deliverCityScenePreview(preview, [], async () => pending).then(value => { returned = true; return value; });
  await Promise.resolve();
  assert.equal(returned, false);
  release();
  const delivered = await result;
  assert.equal(delivered.studioPreview.status, "prepared");
  assert.equal(delivered.checks.runtime, "unchecked");
  assert.equal(delivered.candidateId, preview.candidateId);
});

test("failure preserves the Host candidate identity and does not expose arbitrary errors", async () => {
  const known = await deliverCityScenePreview(preview, [], async () => { throw new Error("city_scene_preview_digest_mismatch"); });
  assert.deepEqual(known.studioPreview, { status: "failed", code: "city_scene_preview_digest_mismatch" });
  assert.equal(known.previewId, preview.previewId);
  assert.equal(known.sceneDigest, preview.sceneDigest);
  const unknown = await deliverCityScenePreview(preview, [], async () => { throw new Error("private diagnostic"); });
  assert.deepEqual(unknown.studioPreview, { status: "failed", code: "city_scene_preview_failed" });
});
