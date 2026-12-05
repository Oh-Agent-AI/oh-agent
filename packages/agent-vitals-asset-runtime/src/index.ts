// @oh-agent/asset-runtime 公开入口：资产舞台（隔离渲染器 + 授权 GLB 读取）、
// W05.2 的 GLB 资源池/lease 与官方场景模型工厂。消费方：apps/agent-city（引擎
// 工厂链 / dev 预览页）、apps/creator-studio（ModelView）。渲染行为与抽出前一致
// （W02/Asset Stage 验收基线不变）；three 与 @oh-agent/city-sdk 由宿主应用提供，
// 不在包内打包。
export { AssetStage, type AssetStageView } from "./dev/assetStage";
export {
  loadStageAsset, inspectStageGlb,
  type AuthorizedStageGlb, type ReadAuthorizedStageGlb,
} from "./dev/assetStageLoader";
export { GltfAssetPool, type GltfInstance, type GltfPoolStats } from "./gltfAssetPool";
export { createModelStageView } from "./dev/modelStageView";
export { createSceneFactoryModel, type SceneFactoryModel } from "./engine/assets/sceneAssetFactories";
export { createBiplaneSceneModel } from "./engine/assets/biplaneSceneFactory";
export { createAircraftModel } from "./engine/assets/createAircraftModel";
export { createRenderCanvas, renderContext2D, type RenderCanvas, type RenderContext2D } from "./engine/renderCanvas";
// PROC-02 程序化建模内核（RFC §11 PROC-02）：确定性 Build + 原语/受限 sweep/loft +
// 邮轮样例生成器。内核是纯数学数据层（不建 three 对象）；three 桥接单列在 threeAdapter。
// 这里按文件显式导出（./procedural 目录 barrel 供直接消费方使用）。
export {
  PROCEDURAL_KERNEL_V1_LIMITS, geometryDigestV1, linearArrayV1, mergeMeshesV1,
  transformMeshV1, translateMeshV1,
  type ProceduralMeshV1, type ProceduralTransformV1,
} from "./procedural/mesh";
export {
  boxMeshV1, cylinderMeshV1, loftMeshV1, planeMeshV1, sweepMeshV1,
  type ProceduralLoftSpecV1, type ProceduralProfileV1, type ProceduralSweepSpecV1,
} from "./procedural/primitives";
export {
  PROCEDURAL_BUILDER_VERSION_V1, buildProceduralAssetV1, derivePartKeyV1,
  type ProceduralAssetBuildV1, type ProceduralBuildContextV1, type ProceduralBuiltPartV1,
  type ProceduralBuildFunctionV1, type ProceduralPartSpecV1,
} from "./procedural/kernel";
export {
  CRUISE_SHIP_GENERATOR_ID_V2, CRUISE_SHIP_GENERATOR_SOURCE_DIGEST_V2,
  CRUISE_SHIP_GENERATOR_V2, CRUISE_SHIP_GENERATOR_VERSION_V2, CRUISE_SHIP_RECIPE_ASSET_ID_V2,
  CRUISE_SHIP_RECIPE_SEED_V2, buildCruiseShipV2, cruiseShipRecipeV2,
} from "./procedural/generators/cruiseShip";
export { meshToBufferGeometryV1 } from "./procedural/threeAdapter";
