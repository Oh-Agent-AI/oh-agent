/**
 * W03 — Studio-side Host adapter for City scene candidates.
 *
 * This module only forwards typed requests. It never decides that a candidate is
 * committed: the Host re-validates the candidate, the renderer receipt and the City
 * revision in one transaction. UI code must pass a receipt produced by the live
 * W05 renderer and may not synthesize `confirmed`.
 */
import type { CreatorRequest } from "../../adapters/creatorHost";
import type {
  CitySceneCandidateRefV1,
  CitySceneCommitResultV1,
  CityScenePreviewResultV1,
  CitySceneReadResultV1,
  CitySceneRenderReceiptV1,
} from "./citySceneContracts";
import { assertCitySceneReceipt } from "./citySceneContracts";

export async function previewCitySceneCandidate(
  request: CreatorRequest,
  input: Readonly<{
    cityId: string;
    baseRevision: number;
    operations: readonly Readonly<Record<string, unknown>>[];
    candidateId?: string;
    candidateRevision?: number;
  }>,
): Promise<CityScenePreviewResultV1> {
  return request<CityScenePreviewResultV1>("creator.city.scene.preview", {
    cityId: input.cityId,
    baseRevision: input.baseRevision,
    operations: input.operations,
    ...(input.candidateId !== undefined ? { candidateId: input.candidateId } : {}),
    ...(input.candidateRevision !== undefined ? { candidateRevision: input.candidateRevision } : {}),
  });
}

export async function commitCitySceneCandidate(
  request: CreatorRequest,
  input: Readonly<{
    candidate: CitySceneCandidateRefV1;
    previewId: string;
    operationId: string;
    confirmed: boolean;
    receipt: CitySceneRenderReceiptV1;
  }>,
): Promise<CitySceneCommitResultV1> {
  assertCitySceneReceipt(input.candidate, input.receipt);
  return request<CitySceneCommitResultV1>("creator.city.scene.commit", {
    cityId: input.candidate.cityId,
    candidateId: input.candidate.candidateId,
    candidateRevision: input.candidate.candidateRevision,
    sceneDigest: input.candidate.sceneDigest,
    previewId: input.previewId,
    expectedRevision: input.candidate.baseRevision,
    operationId: input.operationId,
    confirmed: input.confirmed,
    receipt: input.receipt,
  });
}

export async function discardCitySceneCandidate(
  request: CreatorRequest,
  input: Readonly<{ cityId: string; candidateId: string }>,
): Promise<Readonly<{ discarded: boolean }>> {
  return request<Readonly<{ discarded: boolean }>>("creator.city.scene.discard", input);
}

export async function readCityScene(
  request: CreatorRequest,
  input: Readonly<{ cityId: string; revision?: number }>,
): Promise<CitySceneReadResultV1> {
  return request<CitySceneReadResultV1>("creator.city.scene.read", input);
}
