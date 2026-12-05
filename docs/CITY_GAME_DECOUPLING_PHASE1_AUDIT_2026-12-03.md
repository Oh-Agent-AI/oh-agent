# City/Game 解耦第一阶段：依赖审计与执行计划（2026-12-03）

基线 `dev@3928ee49`（origin/dev 同步）。本文档是解耦第一阶段（P0）的交付物：
依赖关系图、迁移执行计划更新、第一阶段实际代码与自动化回归证据、后续 PR 清单与阻塞项。
它**不取代**两份 2026-11-19 SPEC 与 RFC v1.1，而是把它们的第一批任务落手并补上依赖事实。

## 0. 结论摘要

- 解耦最大主体已量化：审计时 creator-studio → agent-city 有 26 条源码级 import 边（不含已消除的
  ModelView 边），集中消费 CityEngine / planPatch / CityViewport / worldSceneCandidateLayer /
  worldSceneReconciler / planRoadRules；候选 DTO、布局/单位、拾取、生成器版本、视口基线 port、补丁契约、桥接宿主 port、提交场景契约与泛型保真链正式化后**现存 8 条**（其中 3 条为测试 fixture、2 条 planner 前置、1 条渲染绑定、1 条 localStorage 偏好、1 条桌面测试）。
- `apps/agent-city/ui` 对 `city-game-sdk` / `city-game-runtime` 的真实依赖面原为 **61 条深路径边**，
  其中多条在 package.json **未声明依赖**——`npm ls` 与审计工具对此完全失明（本文 §5.2 有实证）；
  现已改为声明依赖 + 公开入口，仅保留 5 条带论证留债。
- 包间无循环依赖；`games/hello-city`、`tower-defense` 是全仓边界最干净的内容单元。
- 审计发现的两处**语义反向**已处理：`city-game-runtime` 的 Miami 内容迁回应用层（§4.5）；
  desktop 嵌入闸改为从 city-sdk 构建，不再直读 creator-studio（§4.6）。`plugin_host.rs` 的
  Studio 权限/生命周期特判不是构建耦合，仍保留为显式债项。
- 本分支已落地：`@oh-agent/asset-runtime`、ModelView 修复、依赖边界守卫、深路径公开入口化、
  runtime 去 Miami、嵌入闸、候选 DTO、布局/单位/拾取、生成器版本、视口基线 port、补丁契约、桥接宿主 port、提交场景契约与泛型保真链进 city-sdk。守卫账本 **130 → 17 条，0 新增**，并接 CI。

## 1. 依赖审计（对应指令任务 1/2）

### 1.1 五类边（逐类证据见本节表；行号以 `dev@3928ee49` 为准）

**① 应用 → 应用内部源码**

| from → to | 规模 | 代表证据 |
| --- | --- | --- |
| creator-studio → agent-city | 26 条（修复后） | `features/city/CityViewportPanel.tsx:5,6,12`（整个视口组件复用）、`app/useCreatorHostBridge.ts:42-45`、`features/city/citySceneCandidateController.ts:12,13`、`cityPlanPreflight.ts:1-3`、`contentSnapshot.ts:3` |
| desktop → agent-city | 测试 fixture | `src-tauri/tests/remote_gateway_projection_fixture.mjs:3-7`（mecha 五模块规则引擎） |
| desktop → creator-studio | 构建期 | `src-tauri/embedded_city_sdk/build.mjs`（ENTRY 直读 `embeddedGate.ts` + bundle sha256 锁） |
| ~~creator-studio ModelView → agent-city dev/assetStage~~ | 已消除 | 原 `features/preview/ModelView.tsx:2`，本分支改经 `@oh-agent/asset-runtime` |

**② 应用 → 包内部路径（绕过公开入口）**：agent-city 61 条（`useCodeGamePreview.ts:3-6,16`、
`codeGamePreviewV2.ts:2-5`、`cityWorldSource.ts:5,13,14`、`cityInteractionRuntime.ts:2-5`、
`miamiActivityEntries.ts:12`、`mcp/experienceStore.mjs:13`、`mcp/releaseStore.mjs:15` 等）；
creator-studio 测试 2 条（`sdk-validation.test.ts:4,5`，且 `creatorTemplates`/`creatorCapabilities`
未从 city-sdk 公开入口导出）；agent-city MCP 3 条。

**③ 包间循环**：无。实际图为 `city-sdk ← city-game-sdk ← runtime` 与 `city-sdk ← runtime` 的菱形；
`narrative-sdk` 刻意不 import city-sdk（`diagnostics.ts:8-9` 形状对齐注释）。

**④ 反向依赖**：import 级零命中；语义反向两处——`packages/agent-vitals-city-game-runtime/src/
{builtin,adapters}.ts` 固化 Miami 四活动目录与 ornithopter 原型（底层包被应用内容污染）；
desktop 构建消费 creator-studio 源码（跨应用构建耦合）。

**⑤ 兼容/历史桥**：`packages/agent-vitals-python/agent_vitals/compat.py`（完整 re-export 桥）；
runtime `adapters.ts` 的 `createMiamiLegacyRegistry` / `DEPRECATED_GAME_TYPE_IDS_V1`；
mecha legacy 三件（`monsters/legacy.ts` 等，行为适配非纯转发）；
`viewport/CityViewport.tsx:27` 的 `WorldSceneCandidateProps` 转发（供 studio 消费）。

### 1.2 Rust↔TS 双实现契约（import 扫描盲区，登记为债）

`creator_city_patch.rs:430` ↔ `planPatch.ts`（逐字段对应无共享 schema）、
`creator_experience.rs:8` ↔ `mcp/experienceStore.mjs`、`store.rs:87` ↔ `apps/cli/main.rs`、
`city_dream_projection.rs:673` ↔ `"agent-city-display:v1"` 字符串契约、
`plugin_host.rs` 十余处 `"creator-studio"` 硬编码特判。

## 2. 能力归属盘点（对应指令任务 1）

| 能力 | 现址 | 目标归属（规划） | 目标包现状 |
| --- | --- | --- | --- |
| Asset Stage + 隔离渲染器 | ~~`dev/assetStage*.ts`、`dev/modelStageView.ts`~~ | asset-runtime | **本分支已建 `packages/agent-vitals-asset-runtime`** |
| 官方场景模型工厂（含 W02 双翼机） | ~~`engine/assets/*.ts`~~ | asset-runtime | 同上（`createAircraftModel` 696 行 + 工厂链） |
| canvas 原语 renderCanvas | ~~`engine/renderCanvas.ts`~~（13 处引擎共用） | asset-runtime（单一归属） | 同上 |
| GLB 资源池 / lease | `engine/world/gltfAssetPool.ts` 等 | asset-runtime（第二切片） | 未迁 |
| CityEngine 实体管理 | `engine/CityEngine.ts`（单体 3087 行） | city-engine | RFC v1.1 §3.1：依赖消除后 W07 再包化，**禁空壳** |
| Scene Reconciler / Motion | `engine/world/`（W05 已落位） | city-engine（world 子域） | 同上 |
| 拾取/相机/输入 | CityEngine 内嵌 + `cityCameraInteraction.ts` 等 | city-engine | 同上 |
| 道路建筑生成 | `engine/planner/`（58 文件 ~1.3 万行） | city-engine | 同上 |
| Flight / Driving / Mecha / Cinema 四游戏 | `game/`（flight ~1.4k、driving ~7k、mecha ~1.9k、cinema 在 `engine/cityCinematic*`） | 独立 game 包（迁移 SPEC PR-04~07） | 无独立包 |
| ModelView 入口 | creator-studio `features/preview/ModelView.tsx` | 消费方（包依赖） | 本分支已改 |
| Code Game | `packages/city-game-sdk` + `games/{hello-city,tower-defense}` | 已就位 | 边界最干净 |

四款内置游戏与 Code Game 是两回事：`packages/city-game-sdk` 服务 `games/*`（Agent 写的 TS 源码
游戏），四款 Miami 内置游戏住在 `apps/agent-city/ui/src/{game,engine}`，经
`miamiActivityHost.ts` + runtime 的 `builtin.ts` descriptor 注册。

## 3. 与既有 SPEC/RFC 的对照（对应指令任务 3）

- **两份 2026-11-19 SPEC 整体零落地**（PR-01~09、PR-S、GR-01~04、MG-AC/SP-AC 验收无一达成），
  其「现状描述」部分与代码仍逐点吻合；时序权已被拆仓 SPEC §4/§9 取代。
- **RFC v1.1 实际进度远超其文本头部**：W01（Scene V2）/W02（工厂+Asset Stage）/W04（Motion 核心）
  done；W03/W05/W06 partial（数据面与接线已通，真机 E2E 与 golden 冻结未闭合）；W00 partial；
  W07/W08 not-started。
- **唯一实质冲突**：city-engine 包化时序（11-19 SPEC 说 PR-02/03 vs RFC 说 W07 后）——按 RFC §3.1
  执行（与现状一致）：先消除依赖方向，W07 后再形成 `packages/city-engine`，禁空壳。
  本计划的 Asset Stage 抽包不违反该条：`asset-runtime` 首日即承载真实代码（非壳）。
- 流程约束沿用：迁移 SPEC §9「防回归测试先落库，初始为红，绿一个删一处」；RFC §10.2 交付记录
  HEAD/触点/命令/证据 digest；「失败保留原记录，修复后换新构建编号重跑」。

## 4. 第一阶段已落地代码（本分支 `claude/city-game-decouple-phase1`）

1. **`packages/agent-vitals-asset-runtime`（新包，任务 04）**：原样迁出 `assetStage` /
   `assetStageLoader` / `modelStageView` / `sceneAssetFactories` / `biplaneSceneFactory` /
   `createAircraftModel` / `renderCanvas`（渲染行为不变；W02 factory digest 契约不变）。
   构建 mirror city-sdk（tsc declarations + esbuild，`packages: "external"` 保持 three
   单例与 city-sdk 共享）。消费方全部改走包公开入口：
   - agent-city：`dev/assetStagePreview.ts`、`dev/{car,mecha}ModelPreview.ts`、
     `engine/world/assetSources.ts`、`game/FlightVisuals.ts`、引擎 13 处 renderCanvas 引用、
     两个 world 测试；
   - creator-studio：`ModelView.tsx`（同时修复生命周期，见下）。
   - `scripts/verify-asset-stage.mjs` 的浏览器动态 import 改指向包 dist。
2. **ModelView 修复（任务 07）**：资产来源改经包公开入口（City/Candidate 来源逻辑
   `modelViewSource.ts` 不变：city 走 `validateCityInstanceWithSceneOverlay`，candidate 走
   scene.objects）；renderer 生命周期修复——WebGL 上下文与 GLB 资源归挂载期所有，不再随
   「切换模型下拉框 / scene 变化」整体销毁重建（资产读取经 `sceneRef` 取最新 scene）。
   行为差异：切换模型时旧模型保持显示直至新模型加载完成（原实现闪空屏）；其余渲染行为不变。
3. **依赖边界守卫（任务 05）**：`scripts/verify-decoupling-boundaries.mjs` +
   `scripts/decoupling-boundaries.baseline.json` + verify.yml `city_guards` 接线。
   规则：app→app / app→package-internal / app→package-undeclared / package→package-* /
   game→package-* 五类越界入册（**只减不增**）；package→app、game→app、app→game、
   package→game 为硬红线（不允许 baseline，`--update` 拒绝写入）。
   已知债登记：130 条现存越界（唯一键 125）＝ agent-city 深路径 61、跨应用 29
   （studio 26 + desktop 3）、runtime 包间深路径 24、包未声明依赖 2、games 4。
   ModelView 的 `dev/assetStage` 边已从 app→app 中消除。
   范围外（守卫不扫，登记为债）：scripts/ 顶层验证脚本（工具层）、Rust↔TS 双实现契约
   （§1.2）、`src-tauri/code-game/` 内嵌拷贝（vendored）。
4. **agent-city 深路径改声明依赖（PR-4，SPEC PR-02 §8.4）**：61 条 `city-game-sdk` /
   `city-game-runtime` / `city-sdk` 深路径 import 全部改走公开入口
   （`@oh-agent/city-game-sdk[/host|/protocol|/testing]`、`@agent-vitals/city-game-runtime`、
   `@oh-agent/city-sdk[/contracts]`），package.json 补声明 `@agent-vitals/city-game-runtime`
   与 `@oh-agent/city-game-sdk` 两个 file: 依赖——`npm ls` 首次能看见真实依赖面（此前
   agent-city 的 typecheck 要靠 city-game-sdk 自己的 node_modules 才能过，见 §6 首轮失败）。
   两个 SDK **零新增导出**（既有 exports 已覆盖全部消费符号）。`file:` 依赖为符号链接，
   dist 改动实时生效；prepare-desktop-bundle 的 gameSdk 块补 `npm run build`（此前 vite
   编源码、不需要 dist，切公开入口后必须先建 dist）。留债 5 条（不计入收缩目标）：
   `mcp/*.mjs` 3 条——bare specifier 解析需要 node_modules 祖先而 `apps/agent-city/mcp`
   没有（app 级 package.json 或目录迁移后另清）；`ui/scripts/prepare-code-game-preview.ts`
   1 条——city-game-sdk `files` 白名单不含 scripts/，无法经包入口导入；
   `tests/city-building-objects.test.ts` 1 条——app-sdk 的 index 依赖 node 环境下必须存在
   的生成产物 `src/generated/contracts.js`（相对 import 是 `.js` 后缀风格，ts-hook 不映射
   packages/ 下的 `.js`→`.ts`），走公开入口会在干净检出挂，等 app-sdk 生成产物进构建序后再改。
   守卫顺带修复一处分类 bug：bare 子路径 `/host` 与 exports 键 `./host` 未归一，公开子路径
   被误判 internal。台账 130 → 59 条（app→package-internal 66 → 5）。
5. **runtime 去 Miami 化（PR-5，迁移 SPEC PR-08 前置）**：`MIAMI_ACTIVITY_CATALOG_V1`、
   `ORNITHOPTER_GAME_TYPE_V1`、`ORNITHOPTER_PROTOTYPE_GAME_TYPE_V1`、`DEPRECATED_GAME_TYPE_IDS_V1`、
   `createMiamiLegacyRegistry` / `createMiamiLegacyRuntime` / `MiamiActivityIdV1` 等全部从
   `@agent-vitals/city-game-runtime` 迁回应用侧——`builtinActivityCatalog.ts` + `miamiLegacyAdapters.ts`
   （原 builtin.ts / adapters.ts 经 git mv 迁入 agent-city 的 `game/runtime/`）。runtime 包内
   只保留 `BUILTIN_ACTIVITY_TEMPLATE_IDS`（模板 allowlist 常量，registry 校验仍需）与
   `FLIGHT_CHECKPOINT_GAME_TYPE_V1`（Creator 平台游戏类型）。runtime 包内 src/tests 对
   city-sdk / city-game-sdk 的深路径全部改走公开入口（`@oh-agent/city-sdk[/contracts]`、
   `@oh-agent/city-game-sdk/protocol`）。games/ 测试对 city-game-sdk 的深路径同样改走公开
   入口（`@oh-agent/city-game-sdk[/testing]`）。games/tower-defense 补 `package.json`（与
   hello-city 同构：file: 依赖 city-game-sdk + build/test 脚本），此前无 package.json 导致
   bare specifier 在 node 解析中不可达。守卫台账 59 → 39 条（package→package-internal
   24 → 2，game→package-internal 3 → 0，game→package-undeclared 1 → 0）。
6. **desktop 构建期解耦（PR-6，第四批）**：`embeddedGate.ts` / `sdkValidation.ts` /
   `cityWorldOperations.ts`（共 417 行，只有 city-sdk 依赖，无 React/引擎依赖）迁入
   `packages/agent-vitals-city-sdk`，Studio 与桌面嵌入构建共用同一份包源码。新增两个
   公开子路径：`@oh-agent/city-sdk/gate` 只导出 Creator 校验与世界操作，不带全局副作用；
   `@oh-agent/city-sdk/embedded-gate` 才是注册 `globalThis.citySdkGate` 的 QuickJS 桥——
   避免 Studio 业务导入顺带改变全局状态。桌面 `embedded_city_sdk/build.mjs` 的 ENTRY
   与三份源文件摘要改指 city-sdk，不再直读 `apps/creator-studio`；IIFE 与 lockfile 按
   既有机制重生成。`plugin_host.rs` 的 `"creator-studio"` 特判是宿主权限/生命周期契约，
   **不在本轮参数化**，保留为显式后续债项。构建脚本的路径字符串不属于 import 扫描，
   因此守卫 import 账本维持 39 条（app→app 29，未以计数变化冒充本项解耦证据）。
7. **候选场景中立 DTO 正式化（PR-2 第一刀，第五批）**：新增
   `@oh-agent/city-sdk/scene-runtime`，单源定义 `ViewRole` / `SceneRuntimeScope` /
   `ReconcileRequest` / `SceneDiagnostic` / `SceneRenderReceipt` /
   `WorldSceneCandidateProps`（含 `WorldSceneCandidateStatus`）。这些全是可序列化或
   回调引用的纯契约，Three.js、资产池与 Reconciler 仍留 agent-city；`ReconcileResult`
   因含引擎私有 `DiffSummary` 未强行下沉。`worldSceneReconciler.ts` 重导出同一份 SDK
   类型，`worldSceneCandidateLayer.ts` 的 props 只是 SDK 类型别名，没有第二套 Scene
   定义。Studio 的 `CreatorStudioApp` / `citySceneCandidateController` /
   `committedCityScene` 共 4 条跨应用类型边改走包公开入口。守卫台账 39 → 35 条
   （app→app 29 → 25）。`committed-city-scene.test.ts` 仍有 3 条对真实渲染实现的
   集成测试引用，留待 PR-3 的引擎宿主包边界处理，不以类型迁移冒充渲染解耦。
8. **布局转换与单位纯计算口（PR-3 第一刀，第六批）**：新增
   `@oh-agent/city-sdk/layout-adapter`（原 `engine/sdk/cityLayoutAdapter.ts` 的
   `createCityLayoutSdkView` / `createCreatorLayoutSnapshot` /
   `createScopedCreatorLayoutSnapshot` / `selectCheckpointRaceCourse` 及 DTO）与
   `@oh-agent/city-sdk/scale`（仅 `METERS_PER_UNIT` / `m` / `toMeters` /
   `METER_MODEL_SCALE`）。`CityRoadNodeV1` / `CityRoadEdgeV1` 是最小可序列化投影，
   不含 planner 状态。`createSdkViewForCityLayout(CityLayout)` 因依赖 Terrain 留引擎；
   `REAL` / `VISUAL_BOOST` / `SIZE_POLICY` 视觉政策也留引擎。`hashSeed` 的 FNV-1a
   单源迁入 city-sdk 根导出，`cityModel` 保持同名导出。Studio 的 layoutAdapter 与
   worldScale 两条边改走公开包入口；账本 35 → 33（app→app 25 → 23）。
9. **Studio 引擎宿主小端口（PR-3b 第一刀，第七批）**：`nearestRoadTarget`、
   `cityRoadDistanceToPolyline` 与 `cityRoadEdgeLocked` 下沉 `layout-adapter`，
   `planRoadRules` / `planGeometry` 重导出同一实现；道路拾取仍按 6 单位节点优先、
   路面带半宽 + 3、桥面锁定，行为不变。Studio 新增两个结构化 port：
   `SceneTargetEnginePort`（`currentLayout` / `setCursor` / `setRepairHook`）与
   `ColliderViewportEnginePort`（`addOverlay` / `removeOverlay` / `focusPoint`），
   真实 CityEngine 由 TypeScript 结构兼容直接满足，无 `unknown`、无第二套引擎适配器。
   Picker 的道路规则与引擎类型、Collider 的引擎类型三条边消除；账本 33 → 30
   （app→app 23 → 20）。
10. **生成器版本契约下沉（PR-3c 第一刀，第八批）**：`CITY_GENERATOR_VERSION` 从
   `engine/generatorVersion.ts` 迁入 city-sdk 并公开 `@oh-agent/city-sdk/generator-version`。
   `planPatch` 与 Studio 的 contentSnapshot / useCreatorHostBridge / content-snapshot.test
   改走公开入口；`PlanPatchV1` 类型与 planner 仍留引擎。生成器身份脚本继续以原引擎路径
   为摘要标签、读取 city-sdk 中同一文件字节，`generatorIdentity.generated.ts --check` 不变；
   `city-kit` 只新增 `packages/` 路径解析，规划基线/地表/浏览器守卫改为读取包内版本源。
   `readCityAppearancePreference` 依赖 localStorage 与主题表，明确留引擎。
   账本 30 → 27（app→app 20 → 17）。
11. **视口基线泛型 port 与选择 DTO（PR-3d 第一刀，第九批）**：`scenePreview` 的
   `SceneBaselineEngine<Model, Layout, Backdrop>` 以泛型保留真实 CityModel/CityLayout/
   BackdropMode，替代 `Pick<CityEngine, …>`，不用 `unknown`。`PreviewEntityScene` 与
   `CityEntitySelection` 单源迁入 `scene-runtime`，`CityEngine` / `previewEntityRegistry`
   保持原导出，Studio 的 `CreatorStudioApp` / `CityViewportPanel` 改从 SDK 引用选择类型。
   `scenePreview` 的一条引擎边消除；账本 27 → 26（app→app 17 → 16）。
   `CityViewportPanel` 的 `copyOrbitViewFrom` 小 port 在 setter 参数逆变上不能同时保住
   父组件完整引擎类型，已撤回而未强用类型断言；真实视口宿主接口留待后续 PR。
12. **补丁契约与桥接宿主 port（PR-3e 第一刀，第十批）**：`PlanPatchV1` 与 `RoadOp` /
   `HighwayOp` / `SiteOp` / `TerrainOp`（含 Pad/Ramp）、`PatchStaleEntry`、
   `PLAN_PATCH_VERSION` 单源迁入 city-sdk `plan-patch`（类型与注释逐字搬运，`Vec2`
   以同形结构声明）；`planPatch.ts` / `planSites.ts` / `terrainOps.ts` 改为 re-export，
   套用/宽容校验/重定位实现不动。`CaptureCameraRequest` / `CaptureFrameResult` 与
   `ViewportEngine` 中立宿主 port（currentLayout / focusEntity / inspectScene /
   inspectGroundContact / getCitySdkLayoutView / captureFrame / copyOrbitViewFrom，
   方法签名双变允许真实引擎继续满足契约）进 city-sdk `viewport-engine`；
   `useCreatorHostBridge` 的三个引擎 ref 改走 port。`CreatorStudioApp` /
   `CityViewportPanel` 的两条 `CityEngine` 边**保留**：预览基线（`PreparedCityBase`
   派生自引擎索引类型）、`SceneTargetPicker` 拾取 face 与 collider overlay 需要真实
   CityLayout/CityModel 保真，不用 `unknown` 伪造；后续把这两处 face 泛型化后再收。
   city-sdk 入口枚举测试同步登记新入口。账本 26 → 22（app→app 16 → 13）。
13. **视口宿主 port 第二刀（PR-3e 第二刀，第十一批，并行代理）**：`ViewportEngine` 扩为
   `ViewportEngine<Layout extends { readonly seed: number }, Model, Backdrop, SceneNode>`，
   补 `currentSeed/currentModel/currentBackdrop/focusPoint/setCursor/setRepairHook` 与
   `addOverlay/removeOverlay(object: SceneNode)`（仍零运行时导出）；`PreparedCityBase`
   以引擎索引类型为默认实例泛型化，`PreparedCityBase["layout"/"model"/"backdrop"]`
   成为 Studio 取真实引擎类型的通道——`readScenePreviewBaseline` 的泛型推断直接吃
   port 实例化，全程无 unknown/断言。panel 新增 `StudioViewportEngine` 具化别名，
   app/panel 删除两条 `CityEngine` 导入；`SceneTargetPicker` 的本地 face 被结构满足，
   `useColliderViewport` 零改动。账本 22 → 20（app→app 13 → 11）。
14. **提交场景契约下沉与 SPEC 状态收口（第十一批，并行代理）**：核实
   `committedCityScene`/`selectCityScene` 为纯函数（import 闭包仅 city-sdk 公开入口）后
   单源下沉 `committed-scene` 入口，Studio 原路径 re-export；集成测试拆分——契约半场
   留 Studio，渲染半场迁 `apps/agent-city/ui/tests/`（契约从 SDK 读取，无反向边）。
   同时按执行顺序 03 在两份 11-19 SPEC 与 RFC v1.1 末尾追加带日期的状态对照
   （落地事实、planPatch 876 行等勘误、阻塞项、三条既有守卫问题），原文零删改。
   合并后账本 **22 → 17（app→app 13 → 8）**，`--update` 由合并者执行。
15. **GLB 资源池第二切片、PROC-01 契约与 WORKSPACE RFC 导入（第十二批，三个并行代理）**：
   ① `engine/world/gltfAssetPool.ts`（188 行）逐行迁入 asset-runtime（import 闭包仅
   three + city-sdk 已声明依赖，无需注入改造；池内 crypto.subtle 异步 SHA-256 助手改为
   复用 city-sdk 同步 `sha256Bytes`，逐字节同结果），两个池子用例随迁包内测试，原路径
   re-export，审计 §2 归属表 Asset Runtime 两片全部落位；② 按 PROC RFC §3/§11（可独立
   实现）落地 `city-sdk/asset-recipe` 入口：`ProceduralAssetRecipeV1` /
   `BuiltAssetManifestV1`（buildDigest 实算不落字段）/ `PartDescriptorV1` /
   `GeneratorRegistryV1`（排序无关 digest、同 id+version 冲突受控）与
   `validateProceduralAssetRecipeV1` 受控拒绝链，工厂引用↔配方双向回写（seed≠0 拒绝
   不静默丢、GLB 不谎称可逆），city-sdk 189 → 194 项；③ 用户提供的
   `OH_AGENT_LOCAL_CODING_WORKSPACE_WATCHER_ARCHITECTURE_RFC_2026-11-30.md`（基线
   `5f688dac`）逐字入库并追加状态对照：§1 代码事实（watcher 去抖参数/拓扑校验/CAS
   候选/ACP proposal-only）在当前 HEAD 全部成立，唯一语义演进是 COMM-02.1 tool-driven
   模式已落地（默认仍 proposal），全仓零 WORKSPACE 实现痕迹，PR WS01 边界可照做。
   本批边界账本不变（17 条 = baseline，0 新增）；GLB 池迁移同时是 Engine Core 包化
   （RFC W07 门槛）的依赖消除前置。
16. **三条既有红守卫收口与两个真实产品缺陷修复（第十三批，代理配额中断后由合并者接手）**：
   ① `verify-city-game-session` 沙箱补 TextEncoder/TextDecoder（city-sdk 摘要助手经
   asset-runtime 传递进 bundle，同类先例见守卫内 m4a 注记）；② 地表守卫 fixture 戳随
   生成器版本更新；③ `verify-city-baseline` 30/30 blocks 归因铁证——1bfe2219 有意恢复
   coastal 分区输入但未递增版本，重生成的 plan digest 与 aa9e110b^（泛化前）逐字节一致，
   按守卫自身契约递增 **CITY_GENERATOR_VERSION = 8**（账务补记）并同 commit `--update`，
   同步身份文件/miami pin/迁移基线文档/SDK 入口测试 pin；④ PR-03 的必填注入揭出六个
   city-kit harness 直构点未接线（tsc 盲区），全部改用真实 `CITY_ENGINE_PORTS`，场景
   golden 逐字节不变；⑤ **两个真实产品缺陷**：工作流预览视口塌缩到内容高度（1440×900
   实测 43px，导出按钮被视口头部遮挡不可点）与 savebar 定位锚点缺失，均以几何探针取证
   后修复（`.viewport` 补定位上下文 + 工作流视口显式填满）。`verify-creator-city-navigation`
   因此从遮挡卡点推进到审批深处的下一道门：合成宿主流中 `agentCityPreview` 为 null
   （区域提示「无法显示该城市修改：请打开对应项目、等待基准布局就绪…」），三维预览
   状态机需要单独调试，守卫在该门仍为红——如实记录，不以断言掩盖。

## 5. 更新后的迁移执行计划（后续 PR 清单与阻塞项）

与既有 SPEC 的关系：本节是 **迁移 SPEC PR-02 §8.4（creator-studio 解耦 + 深路径改包依赖）与
拆仓 SPEC S1 的分批落手**，时序按拆仓 SPEC（PR-01~03 → PR-S → 游戏外置），city-engine 包化
按 RFC 推迟到 W07 后。

**PR-2/3 范围勘误（2026-12-03 代码核实）**：`planPatch.ts` 是 876 行规划补丁引擎，
与 `cityPlan` / `cityLayout` / `planGeometry` / `planSites` / surface 规则耦合，**不能**按早稿
「薄词表下沉」处理；`worldSceneCandidateLayer` / `worldSceneReconciler` 含渲染职责，也不能
直接放进 data-only city-sdk。后续 PR-2/3 按迁移 SPEC PR-02 §6.1 先落
`GameScenePortV2` / `CameraPolicyV1` / `CameraLeaseV1` 等中立契约和宿主实现，只迁移经评审的
纯 DTO/纯函数；planner 与候选引擎本体留在 agent-city，引擎包化仍按 RFC W07 的依赖门槛执行。

| # | PR | 内容 | 前置 | 验收 |
| --- | --- | --- | --- | --- |
| PR-1 | 本分支 | asset-runtime 包 + ModelView 修复 + 边界守卫 + 本文档 | 无 | §6 全绿 |
| PR-2 ✅ 第一刀已落地 | 候选场景中立 DTO 正式化（本分支第五批，§4.7；planner 本体不搬） | `SceneRuntimeScope` / `SceneRenderReceipt` / `WorldSceneCandidateProps` 等纯类型进入 city-sdk `scene-runtime`，Studio 改走包入口 | city-sdk 导出面评审 | app→app 29 → 25；city golden 四组不变 |
| PR-3 ✅ 第一刀已落地 | 布局转换与单位纯计算口（本分支第六批，§4.8；渲染接口不搬） | `cityLayoutAdapter` 的路网投影/快照/赛道选择下沉 city-sdk `layout-adapter`；通用单位换算进 `scale`；`createSdkViewForCityLayout` 与视觉政策留引擎 | RFC §3.1 依赖方向核对 | app→app 25 → 23；布局适配器测试 + golden |
| PR-3b ✅ 第一刀已落地 | Studio 引擎宿主小端口（本分支第七批，§4.9） | `nearestRoadTarget` 及距离/锁定谓词进 `layout-adapter`；Picker/Collider 改结构化 port，真实 CityEngine 直接满足 | PR-3 | app→app 23 → 20；道路规则守卫 + 候选渲染证据 |
| PR-3c ✅ 第一刀已落地 | 生成器版本契约下沉（本分支第八批，§4.10） | `CITY_GENERATOR_VERSION` 进 city-sdk `generator-version`；原路径摘要标签与字节不变，规划身份不漂移 | PR-3b | app→app 20 → 17；生成器身份/规划基线/地表/Studio 浏览器守卫 |
| PR-3d ✅ 第一刀已落地 | 视口基线泛型 port 与选择 DTO（本分支第九批，§4.11） | `SceneBaselineEngine` 泛型保留真实模型/布局/背景类型；`PreviewEntityScene` / `CityEntitySelection` 进 `scene-runtime`；panel 的 copyOrbitViewFrom 小 port 因 setter 逆变撤回 | PR-3c | app→app 17 → 16；Studio 测试 + 候选渲染证据 |
| PR-3e ✅ 全部落地 | 补丁契约、桥接宿主 port 与泛型保真链（第十批 §4.12 + 第十一批 §4.13/§4.14） | `plan-patch` / `viewport-engine` / `committed-scene` 三入口；bridge + app + panel 全部走 port（`StudioViewportEngine` 具化保留真实类型）；`PreparedCityBase` 泛型化；`PreparedCityBase` / 拾取 face 保真经泛型成立，未用 `unknown`；渲染绑定边保留 | PR-3d | app→app 13 → 8（账本 22 → 17）；全链见 §6 |
| PR-4 ✅ 已落地 | agent-city 深路径改声明依赖（本分支第二批，§4.4；既有 exports 全覆盖、零新增导出） | 61 条 `city-game-sdk` / `city-game-runtime` 深路径 → package.json 声明 + 公开入口（city-game-sdk 需补导出 `host/api/protocol` 内 agent-city 实际使用的符号） | PR-2 无关，可并行 | `npm ls` 可见真实依赖；边界 app→package-internal 66 → 5（余为论证留债） |
| PR-5 ✅ 已落地 | runtime 去 Miami 化（本分支第三批，§4.5；Miami 内容迁回应用侧） | `builtin.ts` / `adapters.ts` 的 Miami 目录与 ornithopter 原型迁回应用侧注册（迁移 SPEC PR-08 的前置） | PR-4 | runtime 零 Miami 内容描述符（GR-03 等价） |
| PR-6 ✅ 已落地 | desktop 构建期解耦（本分支第四批，§4.6；宿主 `"creator-studio"` 权限特判保留为后续债项） | embedded gate 三源文件迁入 city-sdk，新增 `gate` / `embedded-gate` 公开入口；桌面不再直读 Studio 源码 | PR-3 | QuickJS 9/9 + 34 向量逐字节一致；桌面发布契约 + 嵌入锁步全绿 |
| PR-7+ | SPEC PR-03（引擎剪 `../game/*`）→ PR-04~07（四游戏外置）→ PR-08（预置安装+删 Miami）→ PR-S（拆仓） | 按既有 SPEC | 各自 SPEC 前置 | GR-01~04 先落库（初始红），逐项转绿 |

**阻塞项（不在解耦 PR 内解决，但影响排期）**：
G 组 golden 冻结待产品/视觉复核（`verify-city-scene-baseline.mjs` 已由 `1bfe2219` 修复回归，
golden 未动）；W00 真机门禁（B01-B04）未闭合；拆仓 SPEC R4a：relay 资产渠道解耦前 relay 不迁移；
R5：在途 preview 隔离 PR 先合入。

## 6. 验证记录（本分支）

- `packages/agent-vitals-asset-runtime`：build + `tests/entry.test.ts` 冒烟 ✅
- `apps/agent-city/ui` typecheck；`apps/creator-studio/ui` typecheck
- `tests/world-motion.test.ts` + `tests/world-factory-appearance.test.ts`（工厂 digest 契约）
- `apps/creator-studio/ui` 全量测试；两应用 vite build（含 fightWorker chunk）
- `embedded_city_sdk/build.mjs --check`（嵌入锁步）
- `scripts/verify-asset-stage.mjs`（headless Chromium WebGL：五视角/确定性截图/授权 GLB/资源释放）
- `scripts/verify-decoupling-boundaries.mjs`：0 新增 ✅
- CI：verify.yml `city_guards` 新增「解耦边界守卫」步骤

2026-12-03 本机（Node 22.23.1 / Python 3.9.6）执行结果：以上全部通过 ✅。另两项补充验证：
`scripts/verify-city-scene-baseline.mjs`（**本分支**）——四组整城场景图（380/1600 × 日/夜）与
`golden/city-scene-baseline.json` 逐字节一致，是「渲染行为不变」的结构性证据；
`scripts/verify-city-suite.mjs fast`（本分支）与 `scripts/verify-city-game-session.mjs`
（W00 飞行基线守卫）通过——后者不在 fast 套件内，靠陈旧引用扫描抓出其对已迁走工厂源文件的
两处 `load("engine/assets/…")`（910e7308 修复，load() 对 `packages/` 前缀路径改按仓根解析）。
过程中两次链路失败
如实记录：① 首轮 agent-city typecheck 报 `@oh-agent/city-sdk` TS2307——city-game-sdk 的
node_modules 未安装即被 tsc 顺着深路径跟进，恰是 §1.1② 「未声明依赖」脆弱性的实证；②
renderCanvas 批量改写的第一版模式漏掉 `./` 与 `../../` 两种相对形式、且当时的残留检查用了同一
缺陷模式而未报，改为覆盖全部形式的模式后以穷举 grep 复验归零。

PR-4（第二批）链路：typecheck×2、codeGameHost/runtime 全部消费方测试（13 个测试文件）、
Studio 全量测试、双 vite 构建、嵌入闸 `--check`、city fast 守卫、四组整城场景 golden
（逐字节一致）、`verify-city-game-session`、`verify-asset-stage`、边界守卫（59 条账本，
0 新增）全绿 ✅。过程中一次失败如实记录：`city-building-objects.test.ts` 改走 app-sdk
公开入口后挂于 `src/generated/contracts.js` 缺失（干净检出无该生成产物，ts-hook 不映射
packages/ 下 `.js`→`.ts`），回退为深路径留债（§4.4）。

PR-5（第三批）链路：runtime 包 typecheck+test（16/16）、agent-city typecheck、creator-studio
typecheck、agent-city 全部 runtime/game 消费方测试（15 个测试文件）、Studio 全量测试、
双 vite 构建、嵌入闸 `--check`、city fast 守卫、四组整城场景 golden（逐字节一致）、
`verify-city-game-session`、`verify-asset-stage`、games/hello-city + tower-defense 纵向切片
（4/4）、city-game-sdk 全量测试（87/87）、边界守卫（39 条账本，0 新增）全绿 ✅。
过程中三次失败如实记录：① registry.test.ts 的 `const descriptor` 遮蔽外层变量（TDZ）；②
miamiLegacyAdapters.ts 的 `GameRuntimeRegistryV1` 重复导入；③ hello-city/tower-defense 的
bare specifier 在 node 解析中不可达——hello-city 有 package.json 但 node_modules 未安装、
tower-defense 无 package.json，均补齐后通过。

PR-6（第四批）链路：city-sdk 全量测试 **186/186**、Studio **167/167**、Rust
`embedded_city_sdk` QuickJS 测试 **9/9**（含 34 个向量逐字节重放）、city-sdk/Studio/agent-city
typecheck、双 vite 构建、嵌入闸 `--check`、city fast 守卫、四组整城场景 golden（逐字节一致）、
`verify-city-game-session`、`verify-asset-stage`、games 纵向切片、边界守卫（39 条账本，
0 新增）。新增 `tests/gate-side-effects.test.ts` 钉住「`gate` 无全局注册、`embedded-gate`
独占 `citySdkGate`」。34 条锁步向量重生成前后 SHA 完全一致（`b6ae5b56…`）。
过程中失败如实记录：新增公开入口后 `shared-contracts.test.ts` 的 exports 清单先红，随测试
补齐 `./gate` / `./embedded-gate` 断言；桌面 Rust 测试先因干净 worktree 缺 `code-game` 与
CLI 资源被 Tauri 构建脚本挡住，分别运行 `prepare-code-game-builder.mjs`、提供 worktree 的
`target/release/agent-vitals` 后重跑通过，非产品语义失败。

PR-2 第一刀（第五批）链路：city-sdk 全量测试 **187/187**（含 `scene-runtime` 契约与公开入口
断言）、candidate/reconciler/world 测试 **46/46**、Studio **167/167**、agent-city/Studio
typecheck、双 vite 构建、嵌入闸 `--check`、city fast 守卫、四组整城场景 golden（逐字节一致）、
`verify-city-game-session`、`verify-asset-stage`、边界守卫（35 条账本，0 新增）全绿 ✅。
迁移中途 `ReconcileRequest` 只重导出未本地导入造成一次 typecheck 失败，补齐后复跑通过。
`npm pack --dry-run` 已含 `dist/sceneRuntime.js` 与声明文件。

PR-3 第一刀（第六批）链路：city-sdk **187/187**、布局/检查点/Creator/世界/战棋等直接消费方
测试 **98/98**、Studio **167/167**、agent-city/Studio typecheck、双 vite 构建、嵌入闸 `--check`、
city fast 守卫、四组整城场景 golden（逐字节一致）、`verify-city-game-session`、
`verify-asset-stage`、games 纵向切片 **4/4**、边界守卫（33 条账本，0 新增）全绿 ✅。
`npm pack --dry-run` 已含 `layoutAdapter` / `scale` 及声明文件。迁移中途 cityModel 的 `hashSeed`
由函数改为只重导出、缺少本地引用造成一次 typecheck 失败，改为顶部 import + 同名导出后复跑通过；
`hashSeed("abc")` 的既有 FNV-1a 数值由 `shared-contracts.test.ts` 钉住。

PR-3b 第一刀（第七批）链路：city-sdk **188/188**（含直接 SDK `nearestRoadTarget` 契约测试）、
道路规则守卫 `verify-plan-road-rules.mjs`、布局/检查点/Creator/世界等直接消费方测试 **93/93**、
Studio **167/167**、agent-city/Studio typecheck（结构化 port 直接接受真实 CityEngine）、
双 vite 构建、嵌入闸 `--check`、city fast 守卫、四组整城场景 golden（逐字节一致）、
`verify-city-game-session`、`verify-asset-stage`、games 纵向切片 **4/4**、边界守卫
（30 条账本，0 新增）全绿 ✅。迁移中途 SDK 的 RoadNode/RoadEdge 本地别名被新 DTO 块覆盖，
首次构建报缺失，补回别名后复跑通过；`npm pack --dry-run` 通过。

PR-3c 第一刀（第八批）补充对照：`generatorIdentity.generated.ts --check` 通过（原路径标签 +
同字节，身份未漂移）；city-sdk **188/188**。三条额外守卫均以独立 worktree 在原始
`dev@3928ee49` 上对照复跑，**均为既有问题而非本 PR 引入**：`verify-city-baseline.mjs`
在原始 dev 与当前分支都报 30/30 `blocks`；`verify-city-ground-surface.mjs` 两边都报
`CITY_GENERATOR_VERSION 7 ≠ fixture 6`；`verify-creator-city-navigation.mjs` 两边都因
「关联场景对象」按钮遮挡「导出城市源码…」而点击超时。未改 golden、未改 fixture、未改
浏览器点击逻辑。常规全量链路：typecheck×2、city-sdk **188/188**、直接消费方测试 **97/97**、
Studio **167/167**、双 vite 构建、嵌入闸 `--check`、city fast 守卫、四组整城场景 golden
（逐字节一致）、`verify-city-game-session`、`verify-asset-stage`、games 纵向切片 **4/4**、
边界守卫（27 条账本，0 新增）全绿 ✅。

PR-3d 第一刀（第九批）链路：city-sdk **189/189**（含选择 DTO）、直接消费方测试 **93/93**、
Studio **167/167**、agent-city/Studio typecheck（泛型 `SceneBaselineEngine` 接受真实 CityEngine）、
双 vite 构建、嵌入闸 `--check`、city fast 守卫、四组整城场景 golden（逐字节一致）、
`verify-city-game-session`、`verify-asset-stage`、games 纵向切片 **4/4**、边界守卫
（26 条账本，0 新增）全绿 ✅。`copyOrbitViewFrom` 小 port 的逆变失败已撤回，不以类型断言
掩盖；`npm pack --dry-run` 通过。

PR-3e 第一刀（第十批）链路：city-sdk **189/189**（入口枚举测试同步登记 `plan-patch` /
`viewport-engine`，`viewport-engine` 为纯类型入口断言零运行时导出）、Studio **167/167**、
agent-city world 系列测试 **13/13**、agent-city/Studio typecheck（port 方法签名双变接受
真实引擎；app/panel 保真链路保留 `CityEngine`）、双 vite 构建、嵌入闸 `--check`、
city fast 守卫（34 项）、四组整城场景 golden（逐字节一致）、`verify-city-game-session`、
`verify-asset-stage`、边界守卫（22 条账本，0 新增）、`npm pack --dry-run` 全绿 ✅。

第十一批（PR-3e 第二刀 + committed-scene 下沉 + SPEC 状态收口，三个隔离工作树并行实现、
串行合并）定向链路全部通过：city-sdk **189/189**、消费方 runtime **12/12** /
city-game-sdk **87/87** / asset-runtime **1/1**、Studio **166/166**（渲染用例迁出后 -1）、
agent-city 定向 **14/14**（world 13 + 迁入的渲染半场 1）、双 typecheck。合并后由合并者
串行跑完整链路：city fast（34 项）、四组整城 golden（逐字节一致）、嵌入闸 `--check`、
`verify-city-game-session`、`verify-asset-stage`（WebGL 五视角）、双 vite 构建、
`npm pack --dry-run`、边界守卫（**17 条账本，0 新增**）全绿 ✅。
三个并行分支的账本/baseline/审计文档均未越权修改（diff 复核），合并顺序 A → C → B，
`--update` 与本文档回填由合并者一次完成。

第十二批（GLB 池 + PROC-01 + WORKSPACE RFC 导入，三个隔离工作树并行实现、串行合并）
链路：city-sdk **194/194**（含 asset-recipe 5 项）、消费方 city-game-sdk **87/87** /
runtime **12/12**、asset-runtime **3/3**、Studio **166/166**、agent-city 定向 **18/18**
（world 13 + lifecycle 2 + 迁入渲染半场 1 + factory 2 归并计数）、双 typecheck、双 vite
构建、city fast（34 项）、四组整城 golden（逐字节一致）、嵌入闸 `--check`、
`verify-city-game-session`、`verify-asset-stage`（WebGL 五视角）、`npm pack --dry-run`、
边界守卫（17 条账本不变，0 新增）全绿 ✅。第二批代理因账号 5 小时用量上限中断一次
（WORKSPACE RFC 状态对照由合并者接手完成），其余两代理与全链未受影响。
PROC-02（内核 MVP）依赖本批契约；PR WS01（WorkspaceRegistry + 只读 git status）按
WORKSPACE RFC §10/§14 可作为独立实现分支启动。

第十三批（守卫收口，合并者串行接手）链路：city fast（34 项）、四组整城 golden
（逐字节一致）、`verify-city-ground-surface` / `verify-city-baseline`（版本 8 账务后
双双转绿）、`verify-city-game-session`（沙箱修复后转绿）、六个 city-kit harness 接线
后 `verify-city-scene-baseline`（golden 逐字节不变）/ site-registry-scene /
empty-window / culdesac-bulbs / driving-world-browser（真实 WebGL）/ surface-host-browser
全部转绿；city-sdk **194/194**、asset-runtime **16/16**、agent-city 定向 **22/22**、
Studio **166/166**、双 typecheck、双 vite 构建、`npm pack --dry-run` 全绿 ✅。
`verify-creator-city-navigation` 仍红于「agent 三维预览在合成宿主流未构建」一节
（证据已记录于 §4.16⑤），两道真实布局缺陷已修复并有几何取证。
第十四波补记：`verify-creator-city-navigation` 已于第十四波全绿（见 §4.17①）。

第十五波（PR-05 mecha，54 模块迁移）链路：games/miami-mecha **11/11**（GR-04 digest
+ manifest V2 + GLB 预算 + storage port）、既有 mecha 套件 **1034/1034**（453+251+88+
77+165）、world 系列 **96/96**、双 typecheck、Studio **166/166**、边界守卫（17 条不变，
0 新增）、飞行会话守卫、city fast（34 项）、四组整城 golden（逐字节一致）、
Asset Stage WebGL、双 vite 构建、导航守卫全绿、city-sdk 194 / asset-runtime 16 /
city-game-sdk 87 / runtime 12 不退化全绿 ✅。合并后需在应用侧补一次 npm install
生成包链接（克隆早于包创建的工作树共性，非代码问题）。

第十七波（PR-07 driving）链路：games/miami-driving **9/9**（三段 GR-04 digest +
manifest + 预算/端口）、city-game-sdk **88/88**（surface 新入口）、city-sdk
**194/194**、asset-runtime **16/16**、runtime **12/12**、双 typecheck、双 vite 构建、
city fast（34 项）、四组整城 golden（逐字节一致）、**驾驶守卫族全过**（continuous/
camera-collision-query/driving/architecture/collision/surface/vtol + browser 真实
WebGL 953 网格）、flight/race/world-scale/session/navigation 守卫全绿、
Asset Stage WebGL、`verify:mecha` **453/453**、agent-city 定向 **28/28**、
`npm pack --dry-run`、边界守卫（17 条不变，0 新增）全绿 ✅。三条预存红守卫
（driving-entry / bridge-crossing / city-game-mcp）已用 clean 基线 worktree 对照，
非本刀引入，留单独修复波。

第十八波（PR-08 第一波：storage.game 宿主 + buildGame 修复 + 两红守卫 +
streetLights 随包）合并后全链：Rust storage **7/7**、city fast（34 项）、四组整城
golden（逐字节一致——streetLights 迁移硬底线）、session/flight/race/world-scale/
navigation 守卫全绿、**driving / driving-browser（真实 WebGL 953 网格）/
continuous / camera-collision-query / sfx** 全绿、六游戏包 `npm run build` 全过、
flight **3/3** / mecha **11/11** / cinema **5/5** / driving **9/9**、city-sdk
**194/194** / city-game-sdk **88/88** / asset-runtime **16/16** / runtime **12/12**、
双 typecheck、双 vite 构建、Asset Stage WebGL、`npm pack --dry-run`、边界守卫
（17 条不变，0 新增）全绿 ✅。红守卫余额：`city-game-mcp` 6 例（留单独波）。
环境注记同 §4.21②③。

第十九波（PR-08 主体：registry/sealed + preset install，两并行代理）合并后全链：
registry 测试 **10/10**（含六包 digest 钉死与幂等重生成）、六游戏包 `npm run build`
全过、Rust preset_games **六场景全绿**、city fast（34 项）、四组整城 golden（逐字节
一致）、session/flight/race/world-scale/navigation/driving/driving-browser（真实
WebGL 953 网格）/Asset Stage WebGL 守卫全绿、flight **3/3** / mecha **11/11** /
cinema **5/5** / driving **9/9**、`verify:mecha` **433/433**、双 typecheck、双 vite
构建、`npm pack --dry-run`、边界守卫（17 条不变，0 新增）全绿 ✅。红守卫余额：
`city-game-mcp` 6 例（留单独波）。合并冲突解决原则：buildGame 保留基线
packageSourcePaths 通用实现、三包 index.ts 保留诚实 defineGameV2 预览壳。

## 7. 基线全量回归（指令任务 01，独立于本分支）

第十六波（PR-06 flight，合并者接手）链路：games/miami-flight **3/3**（GR-04 digest
+ manifest V2 + profile port）、city-sdk **194/194**（det-math 入口登记）、
`verify-city-game-flight` / `verify-city-game-race` / `verify-city-game-session` /
`verify-city-world-scale` / `verify-creator-city-navigation` 五守卫全绿、
`verify-mecha` **453/453**、Studio **166/166**、双 typecheck、双 vite 构建、city fast
（34 项）、四组整城 golden（逐字节一致）、Asset Stage WebGL、边界守卫（17 条不变，
0 新增）全绿 ✅。合并后需重建 city-sdk dist + 应用侧补 npm install（工作树克隆共性）。

## 7. 基线全量回归（指令任务 01，独立于本分支）

第十四波（PR-04 + 导航守卫全闭）链路：`verify-creator-city-navigation` **全绿**
（四段走查含模型页签）、games/miami-cinema **5/5**、agent-city 迁移与守卫定向
**25/25**（parity + 内容源 + world 系列迁入用例）、city-sdk **194/194**、
asset-runtime **16/16**、city-game-sdk **87/87**、runtime **12/12**、Studio **166/166**、
双 typecheck、双 vite 构建、city fast（34 项）、四组整城 golden（逐字节一致）、
飞行会话守卫、Asset Stage WebGL、`npm pack --dry-run`、边界守卫（17 条不变，
0 新增）全绿 ✅。一条环境失效模式入册：应用打包的 city-sdk dist 落后源码时，
依赖版本常量的守卫会以「预览未构建」形态误红——复跑守卫族前先重建 SDK dist。

## 7. 基线全量回归（指令任务 01，独立于本分支）
17. **PR-04 miami-cinema 包迁移与导航守卫全闭（第十四波，两个并行代理，B 完成后合并者
   接手 A 的收尾）**：① **`verify-creator-city-navigation` 全绿**——临时 instrumentation
   实测 `agentCityPreview` memo 全部条件为否，此前老红门是环境陈旧依赖（应用打包的
   city-sdk 落后于源码版本 8，`validateWorldPlanPatch` 必然失败）；真正过期的是守卫的
   四页签断言（模型视图 08edadef 后为五页签），改为按名断言五页签并新增「模型」页签
   走查，产品零改动（763e2d15）。② **PR-04 落地**：`games/miami-cinema` 包
   （hello-city 形态，manifest V2，5 项测试钉 canonical 内容 digest）；引擎侧
   `cityCinematicData` 纯数据 leaf（昼夜区间/速度剖面/短切节奏/字卡文案，与
   cityWorldProfileData 同模式），`CityEngine` 昼夜区间与 `cityCinematic` 短切节奏改从
   leaf 取数（机制与插值留引擎），GR-04 等价性以固定城市+固定步的 `planCinematic`
   完整输出 digest 钉住 `12a8a397` 前引擎（65a7f05e；字卡文案含「 tokens」结尾逐字节
   保持）。剩余接线（sealed build / HUD 通道取数）按 SPEC 归 PR-08，登记于包 README。
   `verify-creator-city-navigation`、边界守卫（17 条不变）、city fast、四组 golden、
   双构建、WebGL、city-sdk 194 / asset-runtime 16 / city-game-sdk 87 / runtime 12 全绿。
   三个官方游戏包（PR-05 mecha / PR-06 flight / PR-07 driving）前置已全部就绪。
18. **PR-05 miami-mecha 包迁移（第十五波，并行代理，54 模块一刀完成）**：战棋规则内核
   （board/combat/rules/deployment/planning/ai、v1.5 命令流回合状态机、contracts、
   monsters 契约与目录、技能/单位/状态纯模块）逐字节迁入 `games/miami-mecha`
   （59 个显式 exports 子路径，依赖仅 city-game-sdk）；应用侧 45 个 re-export shim
   保住约 150 个消费文件相对路径不变，9 个 internal-only 文件删除。**GR-04**：固定
   配置 + 14 步固定命令脚本（含 1 条故意非法命令）经 SequentialController 逐 tick +
   plan 评价双 doctrine + 证据恢复与整档案重放，29 个观测点 canonical JSON sha256
   硬等于基线（基线抽自 `git show a26312ae:` 原实现）。**远程对战全家按 SPEC 留宿主**；
   storage 以 port/注入表达（CheckpointBackend + parseCheckpoint fail-closed，
   plugin.state 适配器留应用侧）；GLB 预算按 R4 定案方案二（7 件共 6,124,829 字节超宿主
   预览预算 5,000,000 → GLB 为安装期按需资产，预览 build 只带规则内核）并以清单==实际
   字节的测试钉住。既有 mecha 套件 **1034 项全绿**（verify:mecha 453 + monsters 251 +
   clarity 88 + m3 77 + m456 165），verify-mecha-layers「内核只 import 自身」不变量按
   新坐标等强度改写。环境注记：合并后需在 apps/agent-city/ui 补 `npm install` 生成
   `@oh-agent/miami-mecha` 链接（工作树克隆早于包创建）；`games/*` 的 buildGame 存在
   预存 extensionless 解析失败（hello-city 同样，非本刀引入）。剩余接线（storage.game
   宿主实现、GLB 安装资产、UI 组件闭包删除、远程外置 RFC）登记于包 README，均属
   PR-08 / R1 / R5 范畴。
19. **PR-06 miami-flight 包迁移（第十六波，代理配额中断后由合并者接手）**：确定性飞行
   物理内核（FlightSimulation/FlightCollision/RaceCourse/RaceMission 四模块逐字节
   迁入 `games/miami-flight`，GR-04：固定参数 + 6 相位输入脚本 + dt=1/60×900 tick 的
   30 采样行 sha256 `cd12142d…` 实测等于 `git show cd1e954a:` 原件）；**det-math
   下沉 city-sdk**（engine/detMath 改 shim，新公开入口 `./det-math`）；FlightWorld
   port 数据（FlightWorldPortV1/ObstacleBox/FlightBounds）与 ProfilePort 契约
   （§6.3：parseProfile fail-closed / mergeRecord 三级降级契约）单源入包，真实
   FlightWorld 类与 plugin.state 适配器留应用侧；ornithopter 原型按 §7.2 留应用侧
   legacy adapter（PR-08 降级 planned 或 Creator 重建，包内零 Miami 别名，README 登记）。
   app 四文件改 re-export shim；`verify-city-world-scale` 守卫改经
   `CITY_PARKED_VEHICLES` 注入消费（PR-03 连带，与 §4.16 同类）。SDK 入口测试登记
   `./det-math`。剩余接线同前（storage.game 宿主/安装资产/闭包删除随 PR-08/R5）。
   环境注记：工作树克隆漏拷 `apps/desktop/ui-dev/node_modules`（esbuild）导致 W00
   守卫假红，补拷后全绿——克隆校验需按包逐一核对。
21. **PR-08 第一波：storage.game 宿主、打包阻塞清障与 streetLights 随包（第十八波，
   三并行代理 + 合并者收尾）**：
   ① **storage.game 宿主落地（§6.3/R5 首片）**：Rust 游戏作用域 KV
   （installationId+playerScope+gameId，get/put/compareAndSet revision CAS/delete/
   listKeys 前缀过滤，单值/键数/总大小预算 fail-closed），暴露
   `plugin.storage.game.get/put/cas/delete/listKeys`；flight ProfilePort 原生 tier
   切换至该 KV（旧 `flight-profile:v1` stateKey 一次性迁移读取），mecha
   replay-library 指针同切、checkpoint 后端消费包 port。Rust 测试 **7/7**
   （CAS 往返+冲突/作用域隔离/预算/删除语义/损坏自愈/未知字段拒绝）。修复代理
   遗留的两处测试断言（Result 未 unwrap + 括号失配）与「extra」payload 未含
   真多余字段的问题。**待真机**：desktop runtime 贯通验证。
   ② **六游戏包 `npm run build` 全数修复**（buildGame extensionless 解析，原
   hello-city 起全数失败）——PR-08 sealed build 流水线的直接阻塞解除。
   ③ **两条长期红守卫修复**：`verify-city-driving-entry`（断言跟上
   `startMiamiActivity` 演进）与 `verify-city-driving-bridge-crossing`（悬索桥远端
   自 590c8b30 落在歌剧院可行驶平台，旧「断头端护栏」前提失效——新断言改为更强的
   满跨连续性验证：flush 落地/全程支撑/保持动量/无高度跳变）。`city-game-mcp`
   6 例失败集留单独波（产品/宿主深度，未动）。
   ④ **drivingStreetLights 随包完成**（修正 PR-07 的诚实偏差）：通道迁入
   `games/miami-driving/src/StreetLights.ts`（含 CarVisuals 同刀随包），引擎收敛为
   `DrivingStreetLightChannel` port（gamePort），消费方只调接口，宿主经
   `CITY_ENGINE_PORTS.streetLights` 注入。**整城 golden 逐字节不变** +
   driving-browser 真实 WebGL 953 网格绿 + sfx/driving/边界守卫绿。
   环境注记：① tauri app crate 构建依赖三类未入库工件（`code-game`/`ui-react-dist`
   vendored 资源与 `target/release/agent-vitals`），fresh 工作树需从主工作树拷贝；
   ② 磁盘 98% 满时出现瞬时 ENOENT/目录解析失败（工作树克隆漏项与假红的根源之一），
   诸项检查均带重试；③ 外部空间回收行为曾删除工作树内 node_modules 片段，复验前
   以整树重拷恢复。
20. **PR-07 miami-driving 包迁移（第十七波，并行代理，四游戏外置完成）**：~2,428 行
   迁入 `games/miami-driving`（固定步物理内核 + 连续内核 C + VTOL + 相机
   VehicleChaseCamera/CarCamera + SafeRecovery + audit contracts；依赖仅
   city-game-sdk/surface + three，§7.2 明文模型工厂 three 随包）；**§6.2 首片下沉
   city-game-sdk `surface` 入口**（collisionIndex/staticSolidContracts/SurfaceIndex/
   surfaceRegions/相机净空契约，引擎 5 文件改 shim，引擎与包同字节）；**GR-04 三段
   digest**（physics 900 tick / continuous 600 tick / camera 600 帧，harness 与
   `git show 7be23ce7:` 抽出的 21 个原文件实测逐字节一致）。**诚实偏差**：
   `drivingStreetLights` 本刀**未随包**——它是引擎材质 shader 注入通道（被
   roadSurfaceSystem/terrainSystem/nightLighting/cityParts 四处消费），随包需引擎
   渲染管线改造（scene.attach 自渲染），登记为 PR-08 前置；CarVisuals 因消费该
   GLSL 同步留应用。RoadAudit 工具层/spawnPoints 管线留应用（§6.2 整体下沉后随动）。
   驾驶守卫族（architecture/collision/collision-differential/continuous/mountable/
   release-graph/spawns/structure-world/surface/vtol/expressway/event-log/calibration/
   camera-collision-query + browser 真实 WebGL 953 网格）全过；**三条预存红守卫如实
   对照**（clean 基线同样失败，非本刀引入）：driving-entry（入口文本断言）、
   bridge-crossing（no-ground vs aligned）、city-game-mcp（同 6 例）。剩余接线登记
   包 README（streetLights 随包、§6.2 整体下沉、sealed build、flight 相机壳 game-kit
   上移）。**四游戏外置至此完成**，PR-08（预置安装+删 Miami+storage.game 宿主）的
   前置全部就绪。

## 7. 基线全量回归（指令任务 01，独立于本分支）

对 `dev@3928ee49` 干净 worktree 的全量回归（镜像 verify.yml 全部本机 job + 上次被中断的
两种子 heavy guard road-report/layout，账本
`/Users/Admin/projects/regression-3928ee49-ledger.log`）在独立基线 worktree 进行，
不与本分支混合。结果以账本为准，未跑的 job（Windows 交叉、真机桌面 E2E、GitHub Checks——
verify.yml 的 push 触发分支不含 dev，最新 HEAD 本来就不会有 Checks）如实记录。

2026-12-03 结果：**City 侧全绿**——含上次被中断的两种子 heavy guard
（`CITY_GUARDS_EXHAUSTIVE=1` 的 road-report / layout，均 0）与完整 City 生产构建
（fightWorker chunk 在场）；Python 全套 + 双 golden + 降级 + 假宿主 + catalog/桌面发布契约
全绿。**Rust 侧**：cargo build / clippy 绿；`cargo test` 首个失败停止——
`agent-vitals-probe` 的 `l0::tests::direct_arm_scrubs_inherited_relay_env` 失败（断言子进程
看不到继承 ANTHROPIC_*，实测 8 个；本回归运行所在的 agent shell 环境恰好注入 8 个
ANTHROPIC_* 变量，CI 环境无此变量，是否为环境触发用干净 env 复跑判定）；后续差分作业
（rust_golden / code_game_loop / code_game_publish / stubs_rust）首轮因回归脚本自身缺陷失败
（共享 CARGO_TARGET_DIR 后 BIN 路径仍指向 worktree 本地 target，FileNotFoundError×23），
修正路径后重跑；`--no-fail-fast` 全量枚举补跑。以上复跑结果见同目录回归账本追加段。

**复核判定**：四个差分作业修正脚本路径后全绿；`--no-fail-fast` 确认 Rust 唯一失败即
probe 的 env 清洗缺陷——直连臂按 4 个固定名摘除，父 shell 的 `ANTHROPIC_DEFAULT_*_MODEL`
等 8 个变量漏进子进程，CI 无 ANTHROPIC_* 变量故恒绿（假绿）。属真缺陷而非基线回归，已按
「遗留缺陷走独立 bugfix」纪律在分支 `fix/probe-env-scrub`（f83c9c5b）改为按前缀摘除，
probe 16/16 绿（在与泄漏同构的环境里复跑验证）。**基线结论：City/Python 全绿 + Rust 除该
已修缺陷外全绿**。

21. **PR-08 主体：registry/sealed + preset install（第十九波，两并行代理 + 合并冲突
   解决）**：① `builtin-games.json` 注册表 + 生成脚本（六包 manifest/build 元数据
   canonical 聚合，幂等重生成逐字节一致）；② `seal-builtin-games.mjs` 封存流水线
   （六包 build → digest 锁定，**六包 build 全过**——buildGame extensionless 阻塞
   已于第十八波解除）；③ `builtinActivityCatalog` 四条 runtime 绑定改读注册表（缺失条目显式
   planned 降级，旧硬编码双轨留存待下一刀删）；④ **Rust 首启预置安装**
   （preset_games.rs：注册表逐条 sealed digest 核验 → staging 原子改名进 CAS →
   city_preset_games 注册表落行；幂等不重装、digest 不匹配 fail-closed 拒装、
   用户已装绝不覆盖、注册表缺失=无预置、损坏=拒装上报；plugin.preset_games.
   install/status 方法面 + lib.rs setup 首启接线）。**Rust preset_games 六场景
   全绿**：首启幂等不重装/digest 拒装/损坏 CAS 不覆盖/缺失注册表不装/用户已装
   不覆盖注册/损坏 CAS 报告不覆盖。**待真机**：desktop runtime 贯通。

## 8. PR-08 清理与命名收口（2026-12-05）

- 旧 runtime 适配器与双轨入口已删除；`CityApp` 改为直接实践入口。`miamiCatalog.ts` 改为
  `builtinActivityCatalog.ts`，runtime registry 对 builtin 活动 fail-closed；`gameTypeCatalog`
  与能力目录改为 sealed/preset 语义。
- 工厂 digest 通过按原目录结构迁移恢复 `sha256:8ea07e4ab470…`，未改测试 pin。
- `enterVehiclePractice` 返回明确成功/失败结果，扑翼入口不再在失败时显示已进入；新增
  `ornithopter-entry.test.ts` 覆盖成功与拒绝路径。
- 验证通过：runtime 12/12、city-sdk 194/194、asset-runtime 16/16、受影响测试 107/107、
  Studio 166/166、City fast 34 项、四组整城 golden（逐字节一致）、飞行会话、Asset Stage WebGL、
  games 纵向切片 4/4、嵌入闸 `--check`、边界守卫 0 新增。
- 本次清理的**代码范围验证通过**，但仍需与 `codex/city-game-integration` 合并后重跑 Host/
  预置/发现测试。真实桌面、正式游戏可玩性与 Living World 卸载隔离仍未验收，不据此宣布整个
  PR-08 产品目标完成。

## 9. 分支指针对齐 + GR-01 收尾（2026-12-05，第二十波后半）

- **分支指针对齐**：`codex/city-game-integration`（已在自身分支并入 `5bafe7db` 形成超集
  并完成全链验证）经 `d4dad5cd` 并回 `claude/city-game-decouple-phase1`；合并树与已验证的
  `d8b4db71` 逐字节一致，验证声明直接继承，无需重跑全链。
- **GR-01 收尾**：游戏侧命名空间残留清零——`city-game-sdk/src/surface` 两处、engine
  `gamePort/cityLightBudget/cityCinematic/CityEngine` 六处注释改为中性表述（「driving/
  航拍游戏包」）；`game_storage.rs` 测试夹具 `miami-flight/miami-mecha` 改名
  `fixture-flight/fixture-mecha`；runtime `registry.test.ts` 反例 id 改中性。
  **GR-01 扫描测试落库**：`apps/agent-city/ui/tests/gr01-zero-content-branch.test.ts`
  逐 token 扫描 engine/src-tauri/packages 三域，允许清单 =（1）从 `builtin-games.json`
  派生的注册表命名空间（gameId、kebab、-v1 描述符、packageDir 路径——SPEC 白名单）+
  （2）精确枚举的默认城市内容标识（MIAMI_CITY_WORLD_V1、miami-coastal、miami-vice、
  MIAMI_CINEMA_CONTENT_V1、@agent-vitals/miami-content、viceMiami、fixedInMiami 等）。
  默认城市即 Miami，为城市改名属产品决策，不在游戏解耦 SPEC 范围，清单在测试头注释与
  本节登记（SPEC GR-01「允许清单为空」按此修订为「注册表白名单 + 登记的城市内容精确
  枚举」，任何新标识符都会使测试失败）。
- **registry 刷新（预期内）**：注释改动经 sourcemap `sourcesContent`（内嵌源码字节）进入
  driving bundle 身份——driving 封存身份由 `d0e1a59c…` 刷新为 `5a6f5b5d…`，`game.js` 逐字节
  不变，仅 sourcemap 变化；其余五包身份不变。seal 流水线 `ok:true`，registry 重生成幂等。
- 验证通过：GR-01 扫描测试、runtime 12/12、受影响 UI 测试 23/23（registry/host/ornithopter/
  template-catalog/cinematic-parity/cinema-content-source）、driving 包 14/14（含 GR-04
  物理/碰撞/相机 digest——注释不影响行为 digest）、flight 3/3、UI typecheck 0 错、UI vite
  构建、`cargo test --lib game_storage` 7/7（改名夹具）、city fast 34/34。
- 环境遗留（不影响验证结论）：新 worktree 需重建 node_modules 链接与包 dist（本波已在
  decouple worktree 装配完整；构建脚本对未跟踪资源 `code-game/`、`builtin-game-resources/`、
  `target/release/agent-vitals` 的依赖遵循既有 worktree 协议）。
## 10. 桌面探针根因 + PR-09 演练（2026-12-05，第二十波收尾）

- **穿环入口「未完成场地准备」根因与修复（de225256）**：flight 准备链唯一的无界 await
  是 `gameScenePort.acquireResult` 内的 `host.capture`——永不落定即 preparing 无限停留，
  与桌面探针观测吻合。修复：capture 看门狗（缺省 60s，`captureTimeoutMs` 可注入），
  超时以 `unavailable/capture-timeout` 显式失败并归还预留；迟到的 ready capture 走既有
  已释放路径归还资源。测试 `game-scene-capture-watchdog.test.ts` 3/3（永不落定→显式失败
  且预留归还、迟到 capture 资源归还、正常路径不受影响）；visitor port 4/4、UI typecheck
  0 错回归。工具注记：`--experimental-transform-types` 纯类型擦除对泛型实参内 `as const`
  擦除不干净，竞速结果用具名类型。
- **机甲「设置入口超时」根因（未改行为，登记）**：可用性只由 `MechaBoard` 挂载后上报
  （`mechaAvailability` 首次打开前恒 unknown），工具栏在 unknown 时启用——桌面探针盲点
  禁用工具或模型未就绪时点击即无操作超时。探针规程修正：等工具栏 enabled 状态或调
  `city.mecha` 命令读错误（`mecha_unavailable`）；「打开前预禁用+可见原因」属产品决策，
  待桌面验收后定。
- **PR-09 预置链演练（rehearse-pr09-preset-chain.mjs）**：守卫产品选择恒空；负面腿对六
  真实封存包收集显式拒绝（flight/mecha/cinema=preview_only、driving=unsafe_file[map
  5.67MB 超 2MB 单文件上限，总量 7.08MB 亦超 5MB——SPEC §7.1/§13 R4 已登记]、两社区包=
  manifest_invalid）；正面腿以合成夹具（临时根，同配方重算摘要/buildId）走通
  resolve→prepare→staging 换装→逐字节复核全链。**演练发现并修复一个 fail-closed 缺口**：
  V1 封存 manifest（社区样例，entries 空）曾绕过 entries/preview 检查被预置门接受——
  会安装无法启动的游戏；现按 SPEC §7.1 收紧为 V2-only（`preset_manifest_invalid`），
  门测试 5/5（含新钉子）。
- **预置安装的产品阻塞（登记，未变）**：四官方包仍是 `*-preview` 预览壳（玩法接线/
  预览壳替换未落），两社区包无 entries——当前没有任何包可合法进入预置选择；R4 尺寸
  预算决策未落。真实桌面验收与预置列表填充待桌面会话。
