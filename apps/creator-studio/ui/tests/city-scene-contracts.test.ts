import test from "node:test";
import assert from "node:assert/strict";
import { assertCitySceneReceipt, type CitySceneCandidateRefV1, type CitySceneRenderReceiptV1 } from "../src/features/city/citySceneContracts";

const candidate: CitySceneCandidateRefV1 = {
  cityId: "city-1", candidateId: "candidate-1", baseRevision: 3, candidateRevision: 2,
  sceneDigest: `sha256:${"a".repeat(64)}`,
};

const receipt = (overrides: Partial<CitySceneRenderReceiptV1> = {}): CitySceneRenderReceiptV1 => ({
  cityId: "city-1", previewId: "preview-1", candidateId: "candidate-1", baseRevision: 3, candidateRevision: 2,
  sceneDigest: candidate.sceneDigest, generation: 4, frameId: 120, status: "rendered",
  renderedEntityIds: ["plane-1"], errors: [], ...overrides,
});

test("a receipt passes only when every identity field matches the candidate", () => {
  assert.doesNotThrow(() => assertCitySceneReceipt(candidate, receipt()));
  for (const broken of [
    receipt({ cityId: "city-2" }), receipt({ previewId: "" }), receipt({ candidateRevision: 1 }),
    receipt({ sceneDigest: `sha256:${"b".repeat(64)}` }), receipt({ candidateId: "candidate-2" }),
    receipt({ candidateId: undefined }), receipt({ baseRevision: undefined }),
  ]) assert.throws(() => assertCitySceneReceipt(candidate, broken), /city_scene_receipt_mismatch/);
});

test("a receipt with no frame, no generation, failed status or errors is not evidence", () => {
  for (const broken of [
    receipt({ frameId: 0 }), receipt({ generation: 0 }), receipt({ status: "failed" as unknown as "rendered" }),
    receipt({ errors: ["scene_stage_missing"] }), receipt({ errors: undefined }),
  ]) assert.throws(() => assertCitySceneReceipt(candidate, broken), /city_scene_receipt_(invalid|errors)/);
});
