import { validateCityInstanceWithSceneOverlay, type CityProjectAssetCatalogV1 } from "@oh-agent/city-sdk";
import type { WorldSceneCandidateProps } from "../../../../../agent-city/ui/src/viewport/worldSceneCandidateLayer";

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
