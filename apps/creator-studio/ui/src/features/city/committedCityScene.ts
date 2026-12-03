// 已提交场景的投影与选择规则单源自 city-sdk/committed-scene，这里 re-export 保持兼容；
// 渲染半场（候选层/资产实例/预览会话）仍归 City Engine，见 city-sdk 的入口纪律。
export { committedCityScene, selectCityScene } from "@oh-agent/city-sdk/committed-scene";
