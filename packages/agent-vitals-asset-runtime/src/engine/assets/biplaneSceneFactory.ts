import { createAircraftModel } from "./createAircraftModel";
import type { SceneFactoryModel } from "./sceneAssetFactories";

export function createBiplaneSceneModel(params: Readonly<Record<string, unknown>>): SceneFactoryModel | undefined {
  const { radiusMeters, color } = params;
  if (typeof radiusMeters !== "number" || typeof color !== "string") return undefined;
  const aircraft = createAircraftModel(radiusMeters, color);
  return {
    root: aircraft.group,
    animations: new Map([["propeller/1", dt => aircraft.advancePropeller(dt, 32)]]),
    // 颜色是涂装纹理参数，换色不重建几何；半径是构造参数，必须由 Reconciler 走
    // REPLACE_ASSET（先 stage 新实例再 swap），不能在这里假装成功。
    canApplyParameters: (next) => typeof next.radiusMeters === "number" && next.radiusMeters === radiusMeters
      && typeof next.color === "string",
    applyParameters: (next) => typeof next.radiusMeters === "number" && next.radiusMeters === radiusMeters
      && typeof next.color === "string" && aircraft.setColor(next.color),
    dispose: () => aircraft.dispose(),
  };
}
