import { createAircraftModel } from "./createAircraftModel";
import type { SceneFactoryModel } from "./sceneAssetFactories";

export function createBiplaneSceneModel(params: Readonly<Record<string, unknown>>): SceneFactoryModel | undefined {
  const { radiusMeters, color } = params;
  if (typeof radiusMeters !== "number" || typeof color !== "string") return undefined;
  const aircraft = createAircraftModel(radiusMeters, color);
  return {
    root: aircraft.group,
    animations: new Map([["propeller/1", dt => aircraft.advancePropeller(dt, 32)]]),
    dispose: () => aircraft.dispose(),
  };
}
