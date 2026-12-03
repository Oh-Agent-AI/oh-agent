// @oh-agent/asset-runtime 公开入口：资产舞台（隔离渲染器 + 授权 GLB 读取）、
// W05.2 的 GLB 资源池/lease 与官方场景模型工厂。消费方：apps/agent-city（引擎
// 工厂链 / dev 预览页）、apps/creator-studio（ModelView）。渲染行为与抽出前一致
// （W02/Asset Stage 验收基线不变）；three 与 @oh-agent/city-sdk 由宿主应用提供，
// 不在包内打包。
export { AssetStage, type AssetStageView } from "./assetStage";
export {
  loadStageAsset, inspectStageGlb,
  type AuthorizedStageGlb, type ReadAuthorizedStageGlb,
} from "./assetStageLoader";
export { GltfAssetPool, type GltfInstance, type GltfPoolStats } from "./gltfAssetPool";
export { createModelStageView } from "./modelStageView";
export { createSceneFactoryModel, type SceneFactoryModel } from "./sceneAssetFactories";
export { createBiplaneSceneModel } from "./biplaneSceneFactory";
export { createAircraftModel } from "./createAircraftModel";
export { createRenderCanvas, renderContext2D, type RenderCanvas, type RenderContext2D } from "./renderCanvas";
