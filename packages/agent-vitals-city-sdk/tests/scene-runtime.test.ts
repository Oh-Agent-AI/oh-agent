import test from "node:test";
import assert from "node:assert/strict";
import type { SceneRenderReceipt, WorldSceneCandidateProps } from "../src/sceneRuntime";
import { OFFICIAL_ASSET_FACTORIES_V1 } from "../src/index";

// 契约消费形状钉住：Studio 与引擎共享的 candidate DTO 不再各自声明。
test("scene-runtime candidate DTOs compose with the existing city-sdk asset contracts", () => {
  const factory = OFFICIAL_ASSET_FACTORIES_V1[0]!;
  const props: WorldSceneCandidateProps = {
    scope: { cityId: "city-contract", editorSessionId: "studio-test", viewRole: "candidate", previewId: "preview-1" },
    definition: { schemaVersion: 2, objects: [], paths: [] },
    sceneDigest: "sha256:contract",
    baseRevision: 2,
    candidateRevision: 3,
    assets: { schemaVersion: 1, entries: [] },
    files: new Map(),
    onStatus: status => assert.equal(status, "rendered"),
  };
  props.onStatus?.("rendered");
  const receipt: SceneRenderReceipt = {
    cityId: props.scope.cityId, previewId: "preview-1", baseRevision: "2", candidateRevision: "3",
    sceneDigest: props.sceneDigest, generation: 1, frameId: 1, status: "rendered",
    renderedEntityIds: [factory.id], errors: [],
  };
  assert.equal(receipt.renderedEntityIds[0], factory.id);
});
