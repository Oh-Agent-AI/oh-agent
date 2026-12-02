# @oh-agent/asset-runtime

City/Game 解耦第一阶段的共享资产运行时（对应 `docs/CITY_GAME_DECOUPLING_PHASE1_AUDIT_2026-12-03.md` 任务 04）。

承载三块从 `apps/agent-city/ui/src` 原样迁出的能力（渲染行为不变）：

- **Asset Stage**（`assetStage.ts` / `assetStageLoader.ts` / `modelStageView.ts`）：隔离的
  模型预览渲染器、五视角取景、授权 GLB 读取（引用永不成为 URL）、确定性截图证据。
- **官方场景模型工厂**（`sceneAssetFactories.ts` / `biplaneSceneFactory.ts` /
  `createAircraftModel.ts`）：`createSceneFactoryModel` 工厂链，官方双翼机程序化模型，
  W02 验收的 factory digest 契约不变。
- **canvas 原语**（`renderCanvas.ts`）：DOM-free canvas 创建。它原被 city 引擎
  texture 烘焙（13 处）与飞机工厂共用；单一归属在本包，city 引擎经包导入。

边界约定：本包**不得** import 任何 `apps/*`（依赖边界守卫
`scripts/verify-decoupling-boundaries.mjs` 强制）；`three` 与 `@oh-agent/city-sdk`
保持 external，由宿主应用提供（three 每应用单例）。
