// 兼容原引擎导入路径：W05.2 的 GLB 资源池/lease 已迁入 @oh-agent/asset-runtime
// （资产生命周期的单一归属），与 scene-runtime / generator-version 的既定
// re-export 模式一致。不要让池子出现第二份实现。
export { GltfAssetPool, type GltfInstance, type GltfPoolStats } from "@oh-agent/asset-runtime";
