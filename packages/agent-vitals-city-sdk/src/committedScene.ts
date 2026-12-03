/**
 * 已提交 City 场景的共享合同口：已提交 overlay → 候选场景投影（committedCityScene）
 * 与基线/候选选择规则（selectCityScene）单源在此，Studio 与宿主/引擎共用同一份实现，
 * 禁止在应用之间互相 import。这里只有纯函数——校验、投影与选择不触碰 Three.js、
 * 渲染器、资产池或任何引擎内部。
 */
import { validateCityInstanceWithSceneOverlay } from "./citySceneOverlay";
import type { CityProjectAssetCatalogV1 } from "./types";
import type { WorldSceneCandidateProps } from "./sceneRuntime";

const emptyAssets: CityProjectAssetCatalogV1 = { schemaVersion: 1, entries: [] };
const emptyFiles: ReadonlyMap<string, Uint8Array> = new Map();

/** A committed overlay is City-owned; it never carries an approval receipt. */
export function committedCityScene(city: unknown, source?: Readonly<{
  assets: CityProjectAssetCatalogV1; files: ReadonlyMap<string, Uint8Array>;
}> | null): WorldSceneCandidateProps | undefined {
  const checked = validateCityInstanceWithSceneOverlay(city);
  if (!checked.ok) throw new Error("city_scene_overlay_invalid");
  const overlay = checked.value.sceneOverlay;
  if (!overlay) return undefined;
  return {
    scope: { cityId: checked.value.cityId, editorSessionId: "committed-city", viewRole: "base" },
    definition: overlay.scene, sceneDigest: overlay.sceneDigest,
    baseRevision: checked.value.revision, candidateRevision: checked.value.revision,
    assets: source?.assets ?? emptyAssets, files: source?.files ?? emptyFiles,
  };
}

/** A draft from another City or baseline must never replace the saved world. */
export function selectCityScene(city: { cityId: string; revision: number },
  committed: WorldSceneCandidateProps | undefined, candidate?: WorldSceneCandidateProps | null): WorldSceneCandidateProps | undefined {
  return candidate?.scope.cityId === city.cityId && candidate.baseRevision === city.revision ? candidate : committed;
}
