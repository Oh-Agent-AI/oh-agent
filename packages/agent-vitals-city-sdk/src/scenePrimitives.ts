import type { ModelAssetRefV1, SceneTransformV1 } from "./types";

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

export const validSceneVector = (raw: unknown, bounds: readonly [number, number]): raw is { x: number; y: number; z: number } =>
  isObject(raw) && exactKeys(raw, ["x", "y", "z"]) && [raw.x, raw.y, raw.z].every(number => typeof number === "number" && Number.isFinite(number) && number >= bounds[0] && number <= bounds[1]);
export const validSceneModelRef = (raw: unknown): raw is ModelAssetRefV1 => isObject(raw) && exactKeys(raw, ["package", "assetId", "digest"])
  && isObject(raw.package) && exactKeys(raw.package, ["kind", "id", "version", "digest"])
  && typeof raw.package.kind === "string" && ["city-layout", "city-skin", "city-minigame", "city-world"].includes(raw.package.kind)
  && typeof raw.package.id === "string" && identifier.test(raw.package.id)
  && typeof raw.package.version === "string" && raw.package.version.length > 0 && raw.package.version.length <= 64
  && typeof raw.package.digest === "string" && raw.package.digest.length > 0 && raw.package.digest.length <= 256
  && typeof raw.assetId === "string" && identifier.test(raw.assetId)
  && typeof raw.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(raw.digest);
export function normalizeSceneTransform(raw: unknown): SceneTransformV1 | undefined {
  if (!isObject(raw) || !exactKeys(raw, ["positionMeters", "rotationRadians", "scale"])
    || !validSceneVector(raw.positionMeters, [-100_000, 100_000])
    || !validSceneVector(raw.rotationRadians, [-6_283, 6_283])
    || !validSceneVector(raw.scale, [0.001, 100])) return undefined;
  return Object.freeze({ positionMeters: Object.freeze({ ...raw.positionMeters }), rotationRadians: Object.freeze({ ...raw.rotationRadians }), scale: Object.freeze({ ...raw.scale }) });
}

export function freezeSceneModelRef(ref: ModelAssetRefV1): ModelAssetRefV1 {
  return Object.freeze({ package: Object.freeze({ ...ref.package }), assetId: ref.assetId, digest: ref.digest });
}
