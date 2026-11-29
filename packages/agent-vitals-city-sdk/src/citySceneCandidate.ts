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

/** Revalidate untrusted serialized candidate data before an authorized host restores it. */
export function restoreCitySceneCandidate(value: unknown, expected: CitySceneCandidateIdentityV1): Result<CitySceneCandidateV1> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return failure("city_scene_candidate_invalid", "Stored candidate must be a data object.");
  const record = value as Record<string, unknown>;
  const keys = ["cityId", "candidateId", "baseRevision", "candidateRevision", "sceneDigest", "scene"];
  const proto = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || Reflect.ownKeys(value).length !== keys.length
    || !keys.every(key => { const property = Object.getOwnPropertyDescriptor(value, key); return !!property?.enumerable && "value" in property; })
    || !validId(record.cityId) || !validId(record.candidateId) || !revision(record.baseRevision)
    || !revision(record.candidateRevision) || typeof record.sceneDigest !== "string")
    return failure("city_scene_candidate_invalid", "Stored candidate fields are malformed.");
  const parsed = validateSceneDraftV2(record.scene);
  if (!parsed.ok) return parsed;
  const bindings = validateSceneFactoryBindingsV2(parsed.value);
  if (!bindings.ok) return bindings;
  const restored = Object.freeze({ cityId: record.cityId, candidateId: record.candidateId, baseRevision: record.baseRevision,
    candidateRevision: record.candidateRevision, sceneDigest: record.sceneDigest, scene: parsed.value });
  if (computeSceneDigestV2(restored.scene) !== restored.sceneDigest || !citySceneCandidateMatches(restored, expected))
    return failure("city_scene_candidate_stale", "Stored candidate identity or digest does not match.");
  return { ok: true, value: restored, diagnostics: [] };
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

/**
 * Produce a new candidate revision from an authorized historical snapshot.
 * The caller must obtain `historicalIdentity` and snapshot from the Host's
 * scoped history; this pure operation does not authenticate either input.
 */
export function revertCitySceneCandidate(candidate: CitySceneCandidateV1, expected: CitySceneCandidateIdentityV1,
  historical: unknown, historicalIdentity: CitySceneCandidateIdentityV1): Result<CitySceneCandidateV1> {
  const current = restoreCitySceneCandidate(candidate, expected);
  if (!current.ok) return current;
  if (current.value.candidateRevision === Number.MAX_SAFE_INTEGER)
    return failure("city_scene_revision_exhausted", "Candidate revision cannot advance.");
  const previous = restoreCitySceneCandidate(historical, historicalIdentity);
  if (!previous.ok) return previous;
  if (previous.value.cityId !== current.value.cityId || previous.value.candidateId !== current.value.candidateId
    || previous.value.baseRevision !== current.value.baseRevision || previous.value.candidateRevision >= current.value.candidateRevision)
    return failure("city_scene_history_mismatch", "Historical snapshot must belong to an earlier revision of this candidate.");
  return { ok: true, diagnostics: [], value: Object.freeze({ ...current.value,
    candidateRevision: current.value.candidateRevision + 1, sceneDigest: previous.value.sceneDigest, scene: previous.value.scene }) };
}

/** Identity comparison alone is not authorization, a renderer receipt or a commit. */
export function citySceneCandidateMatches(candidate: CitySceneCandidateV1, expected: CitySceneCandidateIdentityV1): boolean {
  return validId(candidate.cityId) && validId(candidate.candidateId) && revision(candidate.baseRevision) && revision(candidate.candidateRevision)
    && candidate.cityId === expected.cityId && candidate.candidateId === expected.candidateId
    && candidate.baseRevision === expected.baseRevision && candidate.candidateRevision === expected.candidateRevision
    && /^sha256:[a-f0-9]{64}$/.test(candidate.sceneDigest) && candidate.sceneDigest === expected.sceneDigest;
}
