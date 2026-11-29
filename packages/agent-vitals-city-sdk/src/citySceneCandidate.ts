import { validateSceneFactoryBindingsV2 } from "./creatorAssetFactories";
import { applySceneOperationsV2, computeSceneDigestV2, validateSceneDraftV2, type SceneDraftV2 } from "./sceneV2";
import type { Result } from "./types";

/** Pure candidate data. Host storage, authorization, evidence and commit remain authoritative. */
export interface CitySceneCandidateV1 {
  readonly cityId: string;
  readonly candidateId: string;
  readonly baseRevision: number;
  readonly candidateRevision: number;
  readonly sceneDigest: string;
  readonly scene: SceneDraftV2;
}

export interface CitySceneCandidateIdentityV1 {
  readonly cityId: string;
  readonly candidateId: string;
  readonly baseRevision: number;
  readonly candidateRevision: number;
  readonly sceneDigest: string;
}

const validId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id);
const revision = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const failure = (code: string, message: string): Result<never> => ({ ok: false,
  diagnostics: [{ code, severity: "error", path: "$", message }] });

/** Start from a detached saved overlay. The host must resolve model permissions separately. */
export function createCitySceneCandidate(input: {
  cityId: string; candidateId: string; baseRevision: number; scene: unknown;
}): Result<CitySceneCandidateV1> {
  if (!validId(input.cityId) || !validId(input.candidateId) || !revision(input.baseRevision))
    return failure("city_scene_identity_invalid", "Candidate requires valid scoped IDs and a safe base revision.");
  const parsed = validateSceneDraftV2(input.scene);
  if (!parsed.ok) return parsed;
  const bindings = validateSceneFactoryBindingsV2(parsed.value);
  if (!bindings.ok) return bindings;
  return { ok: true, diagnostics: [], value: Object.freeze({ cityId: input.cityId, candidateId: input.candidateId,
    baseRevision: input.baseRevision, candidateRevision: 0, sceneDigest: computeSceneDigestV2(parsed.value), scene: parsed.value }) };
}

/** Apply one atomic edit only to the exact candidate revision the caller observed. */
export function reviseCitySceneCandidate(candidate: CitySceneCandidateV1, expected: CitySceneCandidateIdentityV1,
  operations: unknown): Result<CitySceneCandidateV1> {
  if (!citySceneCandidateMatches(candidate, expected))
    return failure("city_scene_candidate_stale", "Candidate scope, revision or digest does not match.");
  if (!revision(candidate.candidateRevision) || candidate.candidateRevision === Number.MAX_SAFE_INTEGER)
    return failure("city_scene_revision_exhausted", "Candidate revision cannot advance.");
  const checked = validateSceneDraftV2(candidate.scene);
  if (!checked.ok || computeSceneDigestV2(checked.value) !== candidate.sceneDigest)
    return failure("city_scene_candidate_invalid", "Candidate scene does not match its digest.");
  const edited = applySceneOperationsV2(checked.value, operations);
  if (!edited.ok) return edited;
  const bindings = validateSceneFactoryBindingsV2(edited.value);
  if (!bindings.ok) return bindings;
  return { ok: true, diagnostics: [], value: Object.freeze({ ...candidate, candidateRevision: candidate.candidateRevision + 1,
    sceneDigest: computeSceneDigestV2(edited.value), scene: edited.value }) };
}

/** Identity comparison alone is not authorization, a renderer receipt or a commit. */
export function citySceneCandidateMatches(candidate: CitySceneCandidateV1, expected: CitySceneCandidateIdentityV1): boolean {
  return validId(candidate.cityId) && validId(candidate.candidateId) && revision(candidate.baseRevision) && revision(candidate.candidateRevision)
    && candidate.cityId === expected.cityId && candidate.candidateId === expected.candidateId
    && candidate.baseRevision === expected.baseRevision && candidate.candidateRevision === expected.candidateRevision
    && /^sha256:[a-f0-9]{64}$/.test(candidate.sceneDigest) && candidate.sceneDigest === expected.sceneDigest;
}
