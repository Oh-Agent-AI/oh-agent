# City/Game 集成大文件、重复实现与引擎层沉淀审计

- 日期：2026-12-05
- 分支：`claude/city-game-decouple-phase1`（原 `codex/city-game-integration@d8b4db71` 已并入）
- 统计基准：`0de28300`。行数为 `wc -l`，体积按 1 MB = 10⁶ 字节换算；换提交后数字需重测。
- 范围：`apps/agent-city/ui/src`、`games/miami-*`、`packages/*`，并补充 Host/CLI/MCP/Data 与桌面前端的大文件
- 方法：tracked 文件规模统计 + 只读源码/依赖审计；未修改实现代码，未把生成物当作拆分源

## 1. 执行摘要

当前最大的维护性问题不是 GLB、音频或 sealed 构建产物，而是少数多职责实现文件：

- `CityEngine.ts` 3,087 行，混合渲染、帧循环、相机、租约、录制、修复和拾取。
- 全仓最大的手写文件在 Host 一侧：`apps/desktop/src-tauri/ui/workbench.js` 9,952 行（桌面工作台前端），应在 Host 层内拆分，见 2.2。
- `cityLayout.ts`、`cityParts.ts`、`planner/connect.ts`、`surface/structureCompiler.ts` 含有可复用的城市机制，但也混有城市内容策略。
- `games/miami-mecha/src/board.ts` 虽然很大，但属于机甲确定性规则内核，不应因体积整体搬进引擎。
- 大量同名文件已是 re-export shim，不能重复计算为重复实现。

真正值得继续沉淀的是：**单位边界、Code Game 生命周期、资源所有权、几何/路径基础能力**。不应把 Host IPC、React 页面、DTO、游戏规则、内容资产或生成物机械搬进 `city-engine`。

## 2. 超大实现文件

### 2.1 City/Game 手写源码

| 文件 | 行数 | 性质 | 建议归属/拆分 |
|---|---:|---|---|
| `apps/agent-city/ui/src/engine/CityEngine.ts` | 3,087 | 渲染、帧循环、相机、租约、录制、修复、拾取混合 | **最高优先级拆分**；保留 facade，先拆 frame/quality、camera/lease、film/photo、repair/picking、session overlay |
| `games/miami-mecha/src/board.ts` | 1,763 | 机甲规则与关卡内容 | 留在 mecha 包；可在包内拆 types/content/pathfinding/corrode |
| `apps/agent-city/ui/src/game/CityMechaWorld.tsx` | 1,660 | 机甲 Three.js/React 呈现与交互 | 留 UI；只抽通用渲染生命周期、marker/grid 和资源释放 |
| `apps/agent-city/ui/src/engine/cityParts.ts` | 1,435 | 静态城缓存、instancing、场景系统编排 | 拆 static cache、scene build、dispose；Miami 地标和美术内容留下 |
| `apps/agent-city/ui/src/engine/cityLayout.ts` | 1,416 | 布局、缓存、放置算法 | 通用 placement/cache/site validation 可下沉；城市内容策略留下 |
| `apps/agent-city/ui/src/CityApp.tsx` | 1,197 | React 组合、Host IPC、游戏入口 | 不进引擎；按 bootstrap、provider/host、catalog、game dialog 拆 app 模块 |
| `packages/agent-vitals-app-sdk/src/typed-data.ts` | 1,129 | 会话/费用/来源等 typed-data 字段联合与 DTO 类型目录（手写，非生成） | 是 App SDK 的中立合同，不进 city-engine；可在包内按 session/cost/source 分域拆 |
| `apps/agent-city/ui/src/engine/planner/connect.ts` | 1,078 | 道路连接、A*、桥梁、环岛规划 | **适合引擎层**；按 direct/detour/A*/bridge/roundabout 拆纯策略 |
| `apps/agent-city/ui/src/game/mecha/controller.ts` | 1,005 | 机甲战棋控制器：纯 TS 的回合编排、草稿与目标选择 | 留 mecha 应用层；可按 draft/targets/planning 在包内拆 |
| `apps/agent-city/ui/src/data/typedCitySessionAdapter.ts` | 1,004 | 把 typed session DTO 投影为 City 视图的可信适配器 | 留应用侧适配层；按投影种类拆，不进引擎 |
| `apps/agent-city/ui/src/engine/surface/structureCompiler.ts` | 1,002 | 道路、桥梁、高架表面编译 | **适合引擎层**；拆 bridge/ramp/ribbon/cul-de-sac，保持渲染与驾驶共用编译结果 |
| `apps/agent-city/ui/src/game/mecha/citySite.ts` | 990 | 把 10×10 战棋盘落到真实城市窗口（一格 = 2×LOT.width × 2×LOT.depth） | 机甲内容与选址策略，留 mecha |
| `apps/agent-city/ui/src/engine/systems/buildingSystem.ts` | 960 | 会话楼系统：instancing 容量、运行时构建、施工与吊机动画（自 `cityParts.ts` 原样搬出） | 通用 instancing 容量/生命周期可评估下沉；施工表现留 City 引擎 |
| `apps/agent-city/ui/src/engine/cityPlan.ts` | 895 | 城市生成、biome、地标组合 | 通用 shape/network/calibration 可下沉；内容策略留下 |
| `apps/agent-city/ui/src/data/provider.ts` | 861 | City 数据 provider：typed 协议、投影校验、Host 调用、楼宇覆盖 | 应用侧 Host 数据适配，不进引擎 |
| `apps/agent-city/ui/src/planRepair/controller.ts` | 856 | 规划修复交互状态机（纯逻辑，依赖经 `RepairDeps` 注入） | 通用道路规格/校验可随 `planPatch.ts` 一并评估下沉；交互反馈留应用 |
| `packages/agent-vitals-city-sdk/bin/oh-agent-sdk.mjs` | 833 | city-sdk 的 Node CLI（脚手架与校验） | SDK 工具入口，留 city-sdk；按子命令拆 |
| `apps/agent-city/ui/src/engine/planPatch.ts` | 822 | patch 校验、hash、道路 replay、几何 | 通用 road op/replay/fillet 可下沉；不得改变 hash、版本、stale 语义 |
| `apps/agent-city/ui/src/game/GameSession.ts` | 801 | 应用侧飞行会话生命周期 | 留在应用/game host；不要把整个会话类搬入 city-engine |

表内为该范围内 800 行以上的全部手写实现文件（不含测试、生成物、`dist/` 与 `scripts/`）。

### 2.2 不应搬进 City 引擎的大文件

以下文件同样需要模块化，但职责属于 Host、CLI、MCP 或数据面：

- `apps/desktop/src-tauri/ui/workbench.js`：9,952 行，桌面工作台主窗口前端（纯 HTML/CSS/JS，由 `workbench.html` 加载，手写而非打包产物）。
- `apps/desktop/src-tauri/src/lib.rs`：8,168 行，Tauri/Host 启动与 IPC。
- `apps/desktop/src-tauri/src/creator_projects.rs`：6,151 行，宿主项目服务。
- `apps/cli/src/main.rs`：5,821 行，CLI 子命令编排。
- `crates/agent-vitals-data/src/authority.rs`：7,454 行，数据权威库。
- `crates/agent-vitals-data/src/authority_query.rs`：3,940 行，查询与聚合。
- `crates/agent-vitals-mcp/src/mcp/creator_session.rs`：4,819 行，MCP 工具面。
- `apps/desktop/ui-dev/react/src/lib/tauri.ts`：3,808 行，桌面工作台 React 前端（`agent-vitals-workbench-dev`）的 Tauri 事件与命令桥接层。
- `apps/desktop/src-tauri/src/plugin_host.rs`：3,759 行，插件 Host、权限与生命周期。

以上为 Host/CLI/MCP/Data 与桌面前端中超过 3,700 行的实现文件（不含测试）。这些文件应在各自层内拆分，不应借“引擎化”转移到 city-engine。

## 3. 大二进制与生成物

| 文件 | 大小/性质 | 处理原则 |
|---|---|---|
| `games/miami-driving/dist/5a6f5b5d.../game.js.map` | 约 5.67 MB，sealed source map（`build.json` 的 `sourceMapDigest` 覆盖） | 不手改；source map 参与构建摘要，不能直接删除 |
| `games/miami-driving/dist/5a6f5b5d.../game.js` | 约 1.41 MB / 32,634 行，bundle | 从源码重建，不反向拆 bundle |
| `apps/agent-city/ui/src/assets/mecha/assault.glb` | 约 1.17 MB，内容资产 | 保留 manifest/hash 与注册关系 |
| `apps/agent-city/ui/src/assets/mecha/gunner.glb` | 约 1.16 MB，内容资产 | 同上 |
| `apps/agent-city/ui/src/game/leonida-nights.m4a` | 约 1.25 MB，音频资产 | 可评估懒加载/独立内容包，不属于引擎逻辑 |
| `apps/agent-city/ui/src/assets/mecha/assault-connected-candidate.glb` | 约 1.06 MB，内容资产（同目录其余 GLB 均更小） | 同 assault/gunner |
| `apps/desktop/src-tauri/embedded_city_sdk/city-sdk-gate.iife.js` | 约 110 KB / 1,807 行，生成物：`embedded_city_sdk/build.mjs` 从 `packages/agent-vitals-city-sdk/src`（入口 `embeddedGate.ts`）打包 | 只改源或 `build.mjs` 后重建；摘要由 `bundle.lock.json` 锁定、`scripts/test-city-sdk-link-prep.mjs` 校验，勿手改 |
| `apps/agent-city/ui/src/game/runtime/builtin-games.json` | 生成的 sealed 注册表 | 由生成器重建，勿手改 |
| `packages/agent-vitals-city-sdk/src/creatorCodeTemplates.generated.ts` | 生成模板目录 | 由生成器重建，勿手改 |
| 各包 `package-lock.json`、golden、fixture、GLB/纹理 | 构建或测试输入 | 保留，不作为引擎拆分对象 |

`games/*/dist/` 下其余目录是本机被 gitignore 的构建输出，不属于 tracked 统计。

生成物修复只改源或生成器，并在合并后的源码树重跑 `--check`，不能选择任一侧旧字节掩盖漂移。

## 4. 已经共享，不应再抽第二份

以下机制已有明确单源：

1. **相机**：`packages/agent-vitals-camera-runtime/src/VehicleChaseCamera.ts` 与 `cameraCollisionQuery.ts`（包内 `./clearance` 子路径指向后者，`FlightWorld.ts` 从这里取 `createCameraCollisionQuery` 与 `combineCameraClearance`）。
2. **通用固体碰撞**：`packages/city-game-sdk/src/surface/collisionIndex.ts`。
3. **GLB/模型/Scene factory**：`packages/agent-vitals-asset-runtime/`。
4. **比例尺、Scene overlay、layout/校验合同**：`packages/agent-vitals-city-sdk/`。
5. **游戏内核**：`games/miami-flight`、`games/miami-driving`、`games/miami-mecha`；UI 中大量同名文件只是 re-export shim。
6. **Cinema 内容**：City 与 Cinema 游戏包共享同一份内容源 `@agent-vitals/miami-content/cinema`（`apps/agent-city/ui/src/engine/cityCinematicData.ts` 与 `games/miami-cinema/src/content.ts` 都只是 re-export）。
7. **Motion 实现**：Scene Motion 仍在 `apps/agent-city/ui/src/engine/world/motion.ts`，不是另一套城市内容副本。

例如：

- `apps/agent-city/ui/src/game/driving/CollisionIndex.ts` 只是 driving 包 shim。
- `apps/agent-city/ui/src/game/mecha/board.ts` 只是 mecha 包 shim。
- `apps/agent-city/ui/src/engine/world/gltfAssetPool.ts` 只有 re-export。

这些文件不是需要继续搬运的重复实现。

## 5. 仍重复或近重复的实现

### P0：Code Game 单位/坐标口径分叉

比例尺合同只有一份：`packages/agent-vitals-city-sdk/src/scale.ts` 规定 1 世界单位 = 2 米，City 布局坐标本身是世界单位。面向 Code Game 的合同注释却写的是米：`packages/city-game-sdk/src/api/types.ts` 把 `RouteV1.points` 与 `WorldBoundsV1` 标注为 “world metres”。

同一份 City 布局经三条世界数据路径给出不同的数值：

| 路径 | 位置 | 坐标口径 | 现状 |
|---|---|---|---|
| V1 实时布局 | `apps/agent-city/ui/src/game/codeGameHost/cityEngineWorldSource.ts` | 原样透传，**世界单位** | 在用；地形法线用有限差分计算 |
| V1 快照 | `apps/agent-city/ui/src/game/codeGameHost/cityWorldSource.ts` | 取 v3 快照的 `positionMeters`，**米** | 目前只有测试引用，无生产调用方 |
| V2 快照 | `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts`（由 `codeGamePreviewV2.ts` 装配） | 锚点、道路、方块经 `toMeters`，**米** | 在用 |

V1 实时与 V2 共用同一个渲染端口 `apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts`，它不做任何换算。分流点在 `useCodeGamePreview.ts`：`manifest.schemaVersion === 2` 走 V2，否则走 V1 实时布局。当前入口是 dev-only 的 `?codeGame=`（`CityApp.tsx`）与独立预览入口 `preview.html`（`preview/PreviewApp.tsx`）。

已核实的口径不一致：

1. **V1 实时给世界单位，V2 给米**：同一 City 在两条路径下的坐标数值相差 2 倍，而实体最终都贴进同一个以世界单位绘制的 City 场景。
2. **V2 路径内部不自洽**：`codeGamePreviewV2.ts` 的地形回调返回未换算的 `layout.terrain.height(x, z)`，法线硬编码为 `[0, 1, 0]`；同一快照里锚点与道路的高度却已经过 `toMeters`。SDK 的 `createSnapshotWorldAPIV2`（`packages/city-game-sdk/src/host/snapshotWorld.ts`）只透传该回调。
3. **竖向余量未随比例尺换算**：`citySnapshot.ts` 与 `cityEngineWorldSource.ts` 用同一组字面量 `y - 1` / `y + 8`，前者处在米制坐标里，后者处在世界单位里。
4. **GLB 与默认几何按 1:1 载入**：render port 直接写入 `entity.transform`，相机跟随偏移 `(10, 7, 10)` 未标单位。City 其它米制模型路径统一乘 `METER_MODEL_SCALE`（如 `game/activity/creatorSceneModels.ts`、`engine/world/worldSceneReconciler.ts`），机甲走 `render/mecha/glbModels.ts` 的 `instantiateMechaGlb`（包装节点缩放 `1 / metersPerUnit`）。
5. **比例尺常量有第二份字面定义**：`apps/agent-city/ui/src/render/mecha/models.ts` 自带 `MECHA_METERS_PER_UNIT = 2` 与私有 `m()`，与 city-sdk 的取值相等仅由 `apps/agent-city/ui/scripts/verify-mecha-models.ts` 断言。

**归属建议**：

- `city-game-sdk`：先把世界坐标的单位写成明确合同，让类型注释、校验与实现一致；这是其余各步的前提。
- `city-sdk`：继续只拥有 `METERS_PER_UNIT`、`m`、`toMeters`、`METER_MODEL_SCALE`；`render/mecha/models.ts` 改为引用而不是重写常量。
- `city-engine`：统一 V1 实时、V1 快照与 V2 三条 WorldSource、terrain provider 和 City 边界投影，竖向余量随比例尺换算。
- `asset-runtime`：提供显式单位/轴向的 Object3D transform helper 和 GLB 实例缩放策略。
- 增加同一 layout 跨 V1 实时 / V1 快照 / V2 的等价测试，不靠复制转换函数修补。

### P1：Code Game V1/V2 会话与固定步时钟近重复

重点位置：

- `apps/agent-city/ui/src/game/codeGameHost/codeGameSession.ts`
- `apps/agent-city/ui/src/game/codeGameHost/codeGameSessionV2.ts`
- `apps/agent-city/ui/src/game/runtime/FixedStepClock.ts`

重复包括 activity/scene acquire、host prepare、逆序清理、固定步推进、lease 失效处理。已核对的结构：V1 `codeGameSession.ts`（`dispose` 165 行起、`start` 233 行起）与 V2 `codeGameSessionV2.ts`（`stopInternal` 70 行起、`startInternal` 117 行起）按同一顺序获取、逆序释放，各自 `new FixedStepClock(…, 10, 1)` 并用 `this.clock.advance(frameSeconds, false, () => this.host.step())` 推进。`FixedStepClock.ts` 本身只有 26 行且是单源，近重复的是会话编排而不是时钟；V2 另有异步 stop、`launchId` 去重和 prepare 超时。

**归属建议**：下沉到 `game-sdk/host` 或 `city-game-runtime`，提供中立 `FixedStepClock`、run-session 编排和 lease/token 原语。保留 V2 的异步 stop 和 `launchId` 去重语义，不能简单退回 V1。City 的 React/Three 绑定和文案留应用层。

### P1：GLB 加载、实例化与 GPU 释放仍有多套实现

重点位置：

- `apps/agent-city/ui/src/game/activity/creatorSceneModels.ts`
- `apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts`
- `apps/agent-city/ui/src/render/mecha/glbModels.ts`
- `packages/agent-vitals-asset-runtime/src/dev/assetStageLoader.ts`

这些路径分别实现加载、缓存、克隆、材质共享和 disposal，所有权语义并不完全一致：`creatorSceneModels.ts` 既持有 `GltfAssetPool` 租约，又自带 `GLTFLoader` 缓存与去重释放；`threeRenderPort.ts` 自带 `loadGlb`/`loadGlbBytes`，克隆体共享模板资源、整体 dispose 时才释放；`render/mecha/glbModels.ts` 用 `SkeletonUtils.clone` 并自带 `disposeMechaGlbAsset`；`assetStageLoader.ts` 是 asset-runtime 内的又一份 `parseAsync` 加载与去重释放。

**归属建议**：在 `asset-runtime` 增加 bytes/URL 统一来源的 GLB lease、`Owned/Shared` 所有权策略、去重资源收集与实例释放，并支持普通 clone 与 SkeletonUtils。不要用一个无策略的全局 `disposeObject` 强行统一。

`city-engine` 保留 Scene V2 reconciler、pick/behavior attach 和 scope 事务。

### P1：碰撞数学与空间索引重复

重点位置：

- `games/miami-flight/src/FlightCollision.ts`
- `apps/agent-city/ui/src/game/FlightWorld.ts`
- `games/miami-driving/src/driving/DrivingCollision.ts`
- `packages/city-game-sdk/src/surface/collisionIndex.ts`

Flight 有两份手写的线段–AABB slab 测试：`FlightCollision.ts` 的 `segmentBox`（20–42 行，飞机机体对楼体）与 `FlightWorld.ts` 的 `queryLocalCameraSweep`（248–272 行，追机相机对楼体）。两份的零位移判定（`delta === 0` 对 `< 1e-12`）、数学库（`FlightCollision.ts` 用全局 `Math`，`FlightWorld.ts` 用 `DetMath`）和返回形态（`t ∈ [0, 1]` 或 `1e9`，对 `status`/`safeFraction`）都不同。`FlightWorld.ts` 另有一套均匀网格（`GRID_CELL = 48`），game-sdk 的 `StaticCollisionIndex` 也有一套（`cellSize: 8`）。

Driving 与 game-sdk 都有 BVH、SAT 分离与保守式 CCD，但数值策略不同，不能直接删除其中一套：`DrivingCollision.ts` 是区间 SAT 解析 TOI 加旋转细分（`DRIVING_COLLISION_VERSION = 7`，skin `1e-4`、`maxTests` 200,000），`collisionIndex.ts` 是保守推进（`COLLISION_RULES_VERSION = 2`，skin `1e-5`、`maxTests` 1,000,000、`maxIterations` 512）；两者共用 `staticSolidContracts`。

**归属建议**：先将 AABB sweep/grid/BVH、通用向量与凸体基础抽到 `game-sdk/surface`；保留 driving 的 `carBody`、footprint、support fitting，以及两种 CCD 的语义差异。合并算法前必须有固定轨迹等价测试。

### P2：折线采样与 transform helper

重点位置：

- `games/miami-flight/src/RaceCourse.ts`
- `apps/agent-city/ui/src/game/driving/spawnPoints.ts`
- `apps/agent-city/ui/src/engine/world/motion.ts`
- `apps/agent-city/ui/src/engine/cityCinematic.ts`

已核对：`RaceCourse.ts`（285–311 行）与 `spawnPoints.ts`（85–94 行）各有一份几乎相同的累计长度采样器（线性前向扫描，`span` 与 `t` 的公式逐字一致）；`engine/world/motion.ts` 的 `prepareMotionPath` 是第三份（以米命名）；`engine/cityCinematic.ts` 则依赖 Three 的 `Curve.getLengths()`。

可在 `game-sdk/geometry` 或 `game-sdk/path` 提供无 Three 依赖的 `PreparedPolyline`：累计长度、按距离采样、切线、clamp/loop、二分查找。

`CarVisuals`、`FlightVisuals` 和 Scene transform 可在 `asset-runtime` 提供基础姿态应用 helper，但必须显式声明单位、前向轴、模型缩放和是否保留 authored rotation。赛道生成、Cinema 镜头内容和城市选点仍留游戏/内容层。

### P2：lease 与夜灯 port 类型

`modeLease`（`engine/CityEngine.ts`、`engine/modeLease.ts`）、activity lease、scene lease（`engine/gamePort.ts`）、asset lease 的 token 检查、幂等 release 相似，但不是同一层语义。

建议只抽底层 token、防旧 release、幂等计数，**不要合成一个大 lease 类**。

夜灯的 `StreetLampFeed` 与 `StreetLampBudget` 目前有两份字段相同的定义：`apps/agent-city/ui/src/engine/gamePort.ts`（368、382 行，后者名为 `StreetLampBudgetFeed`）与 `games/miami-driving/src/StreetLights.ts`（51、64 行），靠宿主装配处的结构标注对齐。两份类型可移到 `game-sdk/ports`；灯位规划、预算和 Miami 光度学实现不合并。

## 6. 推荐沉淀顺序

1. **先修 Code Game 单位边界**：统一 V1/V2 WorldSource、terrain 和 Three render transform，并加等价测试。
2. **拆 `CityEngine.ts` 内部职责**：保留 facade，先拆 frame/quality、camera/lease、film/photo、repair/picking。
3. **下沉固定步时钟与 V1/V2 会话公共部分**：到 `game-sdk`/`city-game-runtime`，保留 V2 异步清理语义。
4. **统一 `asset-runtime` 资源所有权**：GLB lease、Owned/Shared、去重释放和实例策略。
5. **抽 `game-sdk/surface` 几何基础**：AABB/BVH/向量，再评估 CCD 算法合并。
6. **抽纯折线路径与 Object3D transform helper**。
7. **最后处理网格合并、夜灯 port 类型和低收益样板代码**。
8. Host/CLI/MCP/Data 大文件在各自层内拆，不搬到 city-engine。

步骤之间的文件重叠点：

- 步骤 1 与步骤 3 都会改 `useCodeGamePreview.ts`：前者改世界装配（V2 地形回调、V1 世界源构造），后者改会话启动段。先完成 1 再做 3；并行时约定 3 不碰世界装配段。
- 步骤 2 与步骤 3 在场景租约上相遇：合同在 `apps/agent-city/ui/src/engine/gamePort.ts`，实现在 `CityEngine.ts` 的 `gameScenePort`。步骤 2 只拆 `CityEngine.ts` 内部并把合同当冻结输入；确需改合同时单独成一个提交。
- 步骤 1 所需的最小 transform helper（显式单位、前向轴、缩放）随步骤 1 落进 `asset-runtime`；步骤 6 只做向 `CarVisuals`/`FlightVisuals` 的推广，避免同一个 helper 被两步各定义一次。
- 步骤 8 的对象包含 2.2 节新增的 `workbench.js` 与 `ui-dev/react/src/lib/tauri.ts`。

## 7. 非目标与验收约束

- 不新建空壳 `packages/city-engine`，先有真实共享机制和消费者。
- 不把 `city-sdk` 变成 Three/React 运行时包；它继续承载中立合同、校验和比例尺。
- 不把 mecha 战棋规则、车辆 footprint、赛道内容、Cinema 镜头内容上移为通用引擎。
- 不改变既有 digest、golden、DTO wire schema、Scene overlay、hash/stale 语义。
- 不把 re-export shim 误报为重复实现。
- 不用生成物、截图或 Host 单测替代真实桌面游戏验收。

## 8. 当前结论

本阶段最合理的目标不是“再建一个更大的引擎包”，而是：

> **先修共享边界，再拆 CityEngine 内部职责；把已证明跨消费者的纯机制沉淀到 city-sdk、game-sdk、asset-runtime、camera-runtime，游戏内容和 Host/UI 组合保持原位。**

当前 City/Game 的真实独立安装启动验收仍未完成，因此本审计文档不等同于 PR-08 或整个 City/Game 产品目标完成。

## 9. 修订记录

- 2026-12-05 晚，基准 `0de28300`：文档随集成分支并入 `claude/city-game-decouple-phase1` 后逐节复核。
  - 2.1/2.2 行数全部重测（原文数字取自 `6ca7da56`、`024d1b48` 之前的树）；补录 2.1 遗漏的 8 个范围内文件，以及 2.2 遗漏的 `workbench.js` 与 `ui-dev/react/src/lib/tauri.ts`。
  - 第 3 节按刷新后的 Driving sealed 构建（`5a6f5b5d...`）更新体积，补录 `assault-connected-candidate.glb` 与 Host 内生成的 `city-sdk-gate.iife.js`。
  - P0 重写：原列的 `codeGamePreviewV2.ts`、`threeRenderPort.ts` 自身不含换算，换算发生在 `citySnapshot.ts` 与 `city-game-sdk` 合同层；改为逐条列出已核实的口径不一致，并补上原未列的 `cityWorldSource.ts` 与 `citySnapshot.ts`。
  - 碰撞、GLB、折线、夜灯各条补充函数名与行号；第 6 节补充步骤之间的文件重叠点。
