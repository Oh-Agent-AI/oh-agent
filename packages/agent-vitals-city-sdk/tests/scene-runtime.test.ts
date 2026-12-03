import test from "node:test";
import assert from "node:assert/strict";
import type { SceneRenderReceipt, WorldSceneCandidateProps, CityEntitySelection } from "../src/sceneRuntime";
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

test("selection DTO keeps base and candidate scene identity without engine imports", () => {
  const selection: CityEntitySelection = {
    entityId: "plane-1", label: "Plane 1", kind: "scene-model",
    pose: { x: 1, y: 2, z: 3, heading: 0.5 },
    scene: { viewRole: "candidate", candidateId: "candidate-1", candidateRevision: 4, baseRevision: 2, hostPreviewId: "preview-1" },
  };
  assert.equal(selection.scene?.viewRole, "candidate");
  assert.equal(selection.scene?.candidateRevision, 4);
});
