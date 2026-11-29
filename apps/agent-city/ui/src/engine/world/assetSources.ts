/**
 * W05.2 — 把 W02 的 factory 与本地 GLB 池接成统一资产来源。
 *
 * Reconciler 只认识 `AssetInstance`（root / 动画绑定 / 可选的 applyParameters / release）。
 * 这里不复制 FlightVisuals，也不重新定义资产目录：factory 仍走 W02 的
 * `createSceneFactoryModel`，GLB 仍走项目资产快照的 catalog + files。
 */
import type { CityProjectAssetCatalogV1, SceneAssetRefV2 } from "@oh-agent/city-sdk";
import { createSceneFactoryModel, type SceneFactoryModel } from "../assets/sceneAssetFactories";
import type { AssetInstance, SceneAssetParameters } from "./assetInstanceManager";
import { GltfAssetPool } from "./gltfAssetPool";

type FactoryRef = Extract<SceneAssetRefV2, { kind: "factory" }>;

export type WorldAssetSources = Readonly<{
  gltf?: GltfAssetPool;
  /** 测试/特殊 scope 注入；生产路径默认走 W02 的 official factory 目录。 */
  factory?: (ref: FactoryRef) => SceneFactoryModel | Promise<SceneFactoryModel>;
}>;

const factoryInstance = (model: SceneFactoryModel): AssetInstance => ({
  root: model.root,
  animations: model.animations,
  ...(model.canApplyParameters ? { canApplyParameters: (params: SceneAssetParameters) => model.canApplyParameters!(params) } : {}),
  ...(model.applyParameters ? { applyParameters: (params: SceneAssetParameters) => model.applyParameters!(params) } : {}),
  release: () => model.dispose(),
});

/**
 * 生成 `AssetInstanceManager` 需要的 resolver。工厂创建是同步的，但统一返回
 * Promise，让 GLB 的异步 parse 与 factory 走同一条 stage 流程。
 */
export function createAssetResolver(sources: WorldAssetSources): (ref: SceneAssetRefV2, params: SceneAssetParameters) => Promise<AssetInstance> {
  return async (ref) => {
    if (ref.kind === "factory") {
      if (sources.factory) return factoryInstance(await sources.factory(ref));
      const created = createSceneFactoryModel(ref);
      if (!created.ok) throw new Error(created.diagnostics[0]?.code ?? "scene_v2_factory_unavailable");
      return factoryInstance(created.value);
    }
    if (!sources.gltf) throw new Error("scene_asset_source_unavailable");
    const instance = await sources.gltf.acquire(ref.ref);
    return { root: instance.root, materials: instance.materials, release: () => instance.release() };
  };
}

/** 一个 City/候选 scope 的资产来源：同一份 snapshot 内共享 GLB 缓存。 */
export function createProjectAssetSources(
  catalog: CityProjectAssetCatalogV1,
  files: ReadonlyMap<string, Uint8Array>,
  factory?: WorldAssetSources["factory"],
): Readonly<{ gltf: GltfAssetPool; factory?: WorldAssetSources["factory"] }> {
  return Object.freeze({ gltf: new GltfAssetPool(catalog, files), ...(factory ? { factory } : {}) });
}
