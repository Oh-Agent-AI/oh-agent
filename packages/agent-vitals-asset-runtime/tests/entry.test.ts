// 包入口冒烟：dist 产物可被纯 Node 加载、导出面完整。渲染类（AssetStage /
// GLTFLoader）无法在无 DOM 环境实例化，这里只断言模块图可解析、符号类型正确——
// 真实渲染行为由 scripts/verify-asset-stage.mjs（headless Chromium）与
// apps/agent-city/ui 的 world-factory-appearance 测试覆盖。
import assert from "node:assert/strict";
import {
  AssetStage, loadStageAsset, inspectStageGlb, createModelStageView,
  createSceneFactoryModel, createAircraftModel,
  createRenderCanvas, renderContext2D,
} from "../src/index.ts";

assert.equal(typeof AssetStage, "function");
assert.equal(typeof loadStageAsset, "function");
assert.equal(typeof inspectStageGlb, "function");
assert.equal(typeof createModelStageView, "function");
assert.equal(typeof createSceneFactoryModel, "function");
assert.equal(typeof createAircraftModel, "function");
assert.equal(typeof createRenderCanvas, "function");
assert.equal(typeof renderContext2D, "function");
