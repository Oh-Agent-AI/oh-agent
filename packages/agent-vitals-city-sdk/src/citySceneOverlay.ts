import { validateCityInstance } from "./validate";
import { validateSceneFactoryBindingsV2 } from "./creatorAssetFactories";
import { computeSceneDigestV2, validateSceneDraftV2, type SceneDraftV2 } from "./sceneV2";
import type { CityInstanceV1, Result } from "./types";

export interface CitySceneOverlayV1 {
  readonly schemaVersion: 1;
  readonly sceneDigest: string;
  readonly scene: SceneDraftV2;
}

export type CityInstanceWithSceneOverlayV1 = CityInstanceV1 & Readonly<{ sceneOverlay?: CitySceneOverlayV1 }>;

const invalid = (message: string): Result<never> => ({ ok: false,
  diagnostics: [{ code: "city_scene_overlay_invalid", path: "sceneOverlay", severity: "error", message }] });

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Reflect.ownKeys(value).every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return typeof key === "string" && !!descriptor?.enumerable && "value" in descriptor && descriptor.value !== undefined;
  });
}

/** Explicit overlay-aware read. Legacy V1 validation continues to reject unknown fields. */
export function validateCityInstanceWithSceneOverlay(value: unknown): Result<CityInstanceWithSceneOverlayV1> {
  if (!plainRecord(value)) return invalid("City must be a plain data object.");
  const { sceneOverlay: raw, ...base } = value;
  const city = validateCityInstance(base);
  if (!city.ok) return city;
  if (!Object.hasOwn(value, "sceneOverlay")) return { ok: true, value: city.value, diagnostics: [] };
  if (!plainRecord(raw) || Object.keys(raw).length !== 3 || !["schemaVersion", "sceneDigest", "scene"].every(key => Object.hasOwn(raw, key))
    || raw.schemaVersion !== 1 || typeof raw.sceneDigest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(raw.sceneDigest))
    return invalid("Overlay requires a supported version, scene and exact digest.");
  const checked = validateSceneDraftV2(raw.scene);
  if (!checked.ok) return checked;
  const bindings = validateSceneFactoryBindingsV2(checked.value);
  if (!bindings.ok) return bindings;
  if (computeSceneDigestV2(checked.value) !== raw.sceneDigest) return invalid("Overlay digest does not match its scene.");
  const sceneOverlay = Object.freeze({ schemaVersion: 1 as const, sceneDigest: raw.sceneDigest, scene: checked.value });
  return { ok: true, value: Object.freeze({ ...city.value, sceneOverlay }), diagnostics: [] };
}
