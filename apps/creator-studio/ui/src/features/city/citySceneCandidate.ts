/**
 * W05.4 — Studio-side producer for a City Scene candidate.
 *
 * The Host is authoritative: preview already applied the operations and returned
 * candidateRevision + sceneDigest. This builder only reconstructs the exact
 * Scene V2 used for rendering from the committed overlay + the same operations,
 * and refuses to render if its local digest disagrees with the Host. It never
 * writes a City or a candidate.
 */
import { applySceneOperationsV2, canonicalJson, computeSceneDigestV2, type SceneDraftV2 } from "@oh-agent/city-sdk";
import type { CityScenePreviewResultV1, CitySceneReadResultV1 } from "./citySceneContracts";

export type CitySceneCandidateBundle = Readonly<{
  preview: CityScenePreviewResultV1;
  scene: SceneDraftV2;
}>;

/** Only surviving added or changed objects can be focused in the candidate. */
export function changedCitySceneObjectIds(base: SceneDraftV2 | undefined, candidate: SceneDraftV2): string[] {
  const previous = new Map((base?.objects ?? []).map(object => [object.id, canonicalJson(object)]));
  return candidate.objects.filter(object => previous.get(object.id) !== canonicalJson(object)).map(object => object.id);
}

export function buildCitySceneCandidateBundle(input: Readonly<{
  baseOverlay: CitySceneReadResultV1["sceneOverlay"];
  operations: readonly Readonly<Record<string, unknown>>[];
  preview: CityScenePreviewResultV1;
}>): CitySceneCandidateBundle {
  const base: SceneDraftV2 = input.baseOverlay
    ? input.baseOverlay.scene as SceneDraftV2
    : { schemaVersion: 2, objects: [], paths: [] };
  const applied = applySceneOperationsV2(base, input.operations);
  if (!applied.ok) throw new Error(applied.diagnostics[0]?.code ?? "city_scene_preview_invalid");
  const sceneDigest = computeSceneDigestV2(applied.value);
  if (sceneDigest !== input.preview.sceneDigest) throw new Error("city_scene_preview_digest_mismatch");
  return Object.freeze({ preview: input.preview, scene: applied.value });
}
