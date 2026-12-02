import { validateCityInstanceWithSceneOverlay, type SceneAssetRefV2 } from "@oh-agent/city-sdk";
import type { ProjectSceneView } from "./projectSceneView";

export function modelViewSource(city: unknown, scene: ProjectSceneView | null): { id: string; ref: SceneAssetRefV2 }[] {
  if (city != null) {
    const checked = validateCityInstanceWithSceneOverlay(city);
    return checked.ok ? checked.value.sceneOverlay?.scene.objects.filter(object => object.kind === "model").map(object => ({ id: object.id, ref: object.asset })) ?? [] : [];
  }
  return scene?.scene.objects.filter(object => object.kind === "model").map(object => ({ id: object.id, ref: { kind: "model", ref: object.asset } })) ?? [];
}
