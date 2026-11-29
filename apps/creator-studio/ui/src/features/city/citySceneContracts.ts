/**
 * W03 — City scene candidate wire contracts shared by the Studio adapter and tests.
 *
 * The Host is authoritative: these types describe what the Host returns and what a
 * renderer receipt must bind. They do not grant a commit; the Host independently
 * re-checks the candidate, receipt and City revision.
 */

export type CitySceneCandidateRefV1 = Readonly<{
  cityId: string;
  candidateId: string;
  baseRevision: number;
  candidateRevision: number;
  sceneDigest: string;
}>;

export type CitySceneDiffV1 = Readonly<{
  objects: Readonly<{ added: number; updated: number; removed: number }>;
  paths: Readonly<{ added: number; updated: number; removed: number }>;
  changedObjects: readonly Readonly<{ id: string; action: "added" | "updated" | "removed" }>[];
}>;

export type CityScenePreviewResultV1 = CitySceneCandidateRefV1 & Readonly<{
  previewId: string;
  diff: CitySceneDiffV1;
  expiresInMs: number;
  checks: Readonly<{ static: "passed"; runtime: "unchecked" }>;
}>;

export type CitySceneRenderReceiptV1 = Readonly<{
  cityId: string;
  previewId: string;
  candidateId?: string;
  baseRevision?: number;
  candidateRevision: number;
  sceneDigest: string;
  generation: number;
  frameId: number;
  status: "rendered";
  renderedEntityIds?: readonly string[];
  errors?: readonly string[];
}>;

export type CitySceneCommitResultV1 = Readonly<{
  cityId: string;
  revision: number;
  sceneDigest: string;
  runtimeStatus: "rendered" | "not_loaded";
  receipt?: CitySceneRenderReceiptV1;
}>;

export type CitySceneReadResultV1 = Readonly<{
  cityId: string;
  revision: number;
  sceneOverlay: Readonly<{ schemaVersion: 1; sceneDigest: string; scene: unknown }> | null;
  runtimeStatus: "not_loaded";
}>;

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/**
 * A receipt is evidence only for the exact candidate revision it names. Call this
 * before sending `confirmed: true`; the Host performs the same checks again.
 */
export function assertCitySceneReceipt(candidate: CitySceneCandidateRefV1, receipt: CitySceneRenderReceiptV1): void {
  if (!positive(receipt.generation) || !positive(receipt.frameId) || receipt.status !== "rendered") {
    throw new Error("city_scene_receipt_invalid");
  }
  if (!Array.isArray(receipt.errors)) throw new Error("city_scene_receipt_invalid");
  if (receipt.errors.length) throw new Error("city_scene_receipt_errors");
  if (receipt.cityId !== candidate.cityId || receipt.previewId.length === 0
    || receipt.candidateRevision !== candidate.candidateRevision
    || receipt.sceneDigest !== candidate.sceneDigest || !digestPattern.test(receipt.sceneDigest)
    || receipt.candidateId !== candidate.candidateId || receipt.baseRevision !== candidate.baseRevision) {
    throw new Error("city_scene_receipt_mismatch");
  }
}
