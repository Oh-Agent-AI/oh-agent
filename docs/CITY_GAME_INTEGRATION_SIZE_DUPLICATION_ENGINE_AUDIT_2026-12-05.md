# City/Game 集成大文件、重复实现与引擎层沉淀审计

- 日期：2026-12-05
- 分支：`codex/city-game-integration`
- 范围：`apps/agent-city/ui/src`、`games/miami-*`、`packages/*`，并补充 Host/CLI/MCP/Data 大文件
- 方法：tracked 文件规模统计 + 只读源码/依赖审计；未修改实现代码，未把生成物当作拆分源

## 1. 执行摘要

当前最大的维护性问题不是 GLB、音频或 sealed 构建产物，而是少数多职责实现文件：

- `CityEngine.ts` 3,076 行，混合渲染、帧循环、相机、租约、录制、修复和拾取。
- `cityLayout.ts`、`cityParts.ts`、`planner/connect.ts`、`surface/structureCompiler.ts` 含有可复用的城市机制，但也混有城市内容策略。
- `games/miami-mecha/src/board.ts` 虽然很大，但属于机甲确定性规则内核，不应因体积整体搬进引擎。
- 大量同名文件已是 re-export shim，不能重复计算为重复实现。

真正值得继续沉淀的是：**单位边界、Code Game 生命周期、资源所有权、几何/路径基础能力**。不应把 Host IPC、React 页面、DTO、游戏规则、内容资产或生成物机械搬进 `city-engine`。

## 2. 超大实现文件

### 2.1 City/Game 手写源码

| 文件 | 行数 | 性质 | 建议归属/拆分 |
|---|---:|---|---|
| `apps/agent-city/ui/src/engine/CityEngine.ts` | 3,076 | 渲染、帧循环、相机、租约、录制、修复、拾取混合 | **最高优先级拆分**；保留 facade，先拆 frame/quality、camera/lease、film/photo、repair/picking、session overlay |
| `games/miami-mecha/src/board.ts` | 1,763 | 机甲规则与关卡内容 | 留在 mecha 包；可在包内拆 types/content/pathfinding/corrode |
| `apps/agent-city/ui/src/game/CityMechaWorld.tsx` | 1,660 | 机甲 Three.js/React 呈现与交互 | 留 UI；只抽通用渲染生命周期、marker/grid 和资源释放 |
| `apps/agent-city/ui/src/engine/cityParts.ts` | 1,435 | 静态城缓存、instancing、场景系统编排 | 拆 static cache、scene build、dispose；Miami 地标和美术内容留下 |
| `apps/agent-city/ui/src/engine/cityLayout.ts` | 1,416 | 布局、缓存、放置算法 | 通用 placement/cache/site validation 可下沉；城市内容策略留下 |
| `apps/agent-city/ui/src/CityApp.tsx` | 1,197 | React 组合、Host IPC、游戏入口 | 不进引擎；按 bootstrap、provider/host、catalog、game dialog 拆 app 模块 |
| `apps/agent-city/ui/src/engine/planner/connect.ts` | 1,078 | 道路连接、A*、桥梁、环岛规划 | **适合引擎层**；按 direct/detour/A*/bridge/roundabout 拆纯策略 |
| `apps/agent-city/ui/src/engine/surface/structureCompiler.ts` | 1,002 | 道路、桥梁、高架表面编译 | **适合引擎层**；拆 bridge/ramp/ribbon/cul-de-sac，保持渲染与驾驶共用编译结果 |
| `apps/agent-city/ui/src/engine/cityPlan.ts` | 895 | 城市生成、biome、地标组合 | 通用 shape/network/calibration 可下沉；内容策略留下 |
| `apps/agent-city/ui/src/engine/planPatch.ts` | 822 | patch 校验、hash、道路 replay、几何 | 通用 road op/replay/fillet 可下沉；不得改变 hash、版本、stale 语义 |
| `apps/agent-city/ui/src/game/GameSession.ts` | 801 | 应用侧飞行会话生命周期 | 留在应用/game host；不要把整个会话类搬入 city-engine |

### 2.2 不应搬进 City 引擎的大文件

以下文件同样需要模块化，但职责属于 Host、CLI、MCP 或数据面：

- `apps/desktop/src-tauri/src/lib.rs`：8,166 行，Tauri/Host 启动与 IPC。
- `apps/desktop/src-tauri/src/creator_projects.rs`：6,147 行，宿主项目服务。
- `apps/cli/src/main.rs`：5,821 行，CLI 子命令编排。
- `crates/agent-vitals-data/src/authority.rs`：7,454 行，数据权威库。
- `crates/agent-vitals-data/src/authority_query.rs`：3,940 行，查询与聚合。
- `crates/agent-vitals-mcp/src/mcp/creator_session.rs`：4,819 行，MCP 工具面。
- `apps/desktop/src-tauri/src/plugin_host.rs`：3,755 行，插件 Host、权限与生命周期。

这些文件应在各自层内拆分，不应借“引擎化”转移到 city-engine。

## 3. 大二进制与生成物

| 文件 | 大小/性质 | 处理原则 |
|---|---|---|
| `games/miami-driving/dist/.../game.js.map` | 约 3.16 MB，sealed source map | 不手改；source map 参与构建摘要，不能直接删除 |
| `games/miami-driving/dist/.../game.js` | 约 949 KB / 22,333 行，bundle | 从源码重建，不反向拆 bundle |
| `apps/agent-city/ui/src/assets/mecha/assault.glb` | 约 1.17 MB，内容资产 | 保留 manifest/hash 与注册关系 |
| `apps/agent-city/ui/src/assets/mecha/gunner.glb` | 约 1.16 MB，内容资产 | 同上 |
| `apps/agent-city/ui/src/game/leonida-nights.m4a` | 约 1.25 MB，音频资产 | 可评估懒加载/独立内容包，不属于引擎逻辑 |
| `apps/agent-city/ui/src/game/runtime/builtin-games.json` | 生成的 sealed 注册表 | 由生成器重建，勿手改 |
| `packages/agent-vitals-city-sdk/src/creatorCodeTemplates.generated.ts` | 生成模板目录 | 由生成器重建，勿手改 |
| 各包 `package-lock.json`、golden、fixture、GLB/纹理 | 构建或测试输入 | 保留，不作为引擎拆分对象 |

生成物修复只改源或生成器，并在合并后的源码树重跑 `--check`，不能选择任一侧旧字节掩盖漂移。

## 4. 已经共享，不应再抽第二份

以下机制已有明确单源：

1. **相机**：`packages/agent-vitals-camera-runtime/src/VehicleChaseCamera.ts` 与 `cameraCollisionQuery.ts`。
2. **通用固体碰撞**：`packages/city-game-sdk/src/surface/collisionIndex.ts`。
3. **GLB/模型/Scene factory**：`packages/agent-vitals-asset-runtime/`。
4. **比例尺、Scene overlay、layout/校验合同**：`packages/agent-vitals-city-sdk/`。
5. **游戏内核**：`games/miami-flight`、`games/miami-driving`、`games/miami-mecha`；UI 中大量同名文件只是 re-export shim。
6. **Cinema 内容**：City 与 `miami-content/cinema` 共享同一份内容源。
7. **Motion 实现**：Scene Motion 仍在 `apps/agent-city/ui/src/engine/world/motion.ts`，不是另一套城市内容副本。

例如：

- `apps/agent-city/ui/src/game/driving/CollisionIndex.ts` 只是 driving 包 shim。
- `apps/agent-city/ui/src/game/mecha/board.ts` 只是 mecha 包 shim。
- `apps/agent-city/ui/src/engine/world/gltfAssetPool.ts` 只有 re-export。

这些文件不是需要继续搬运的重复实现。

## 5. 仍重复或近重复的实现

### P0：Code Game 单位/坐标口径分叉

重点位置：

- `apps/agent-city/ui/src/game/codeGameHost/cityEngineWorldSource.ts`
- `apps/agent-city/ui/src/game/codeGameHost/codeGamePreviewV2.ts`
- `apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts`
- `apps/agent-city/ui/src/render/mecha/models.ts`

V1 live layout、V2 snapshot、terrain callback 和 Three render port 对米/世界单位的处理不完全一致，存在跨路径口径漂移风险。

**归属建议**：

- `city-sdk`：继续只拥有 `m`、`toMeters`、`METER_MODEL_SCALE`。
- `city-engine`：统一 V1/V2 WorldSource、terrain provider 和 City 边界投影。
- `asset-runtime`：提供显式单位/轴向的 Object3D transform helper。
- 增加同一 layout 跨 V1/V2 的等价测试，不靠复制转换函数修补。

### P1：Code Game V1/V2 会话与固定步时钟近重复

重点位置：

- `apps/agent-city/ui/src/game/codeGameHost/codeGameSession.ts`
- `apps/agent-city/ui/src/game/codeGameHost/codeGameSessionV2.ts`
- `apps/agent-city/ui/src/game/runtime/FixedStepClock.ts`

重复包括 activity/scene acquire、host prepare、逆序清理、固定步推进、lease 失效处理。

**归属建议**：下沉到 `game-sdk/host` 或 `city-game-runtime`，提供中立 `FixedStepClock`、run-session 编排和 lease/token 原语。保留 V2 的异步 stop 和 `launchId` 去重语义，不能简单退回 V1。City 的 React/Three 绑定和文案留应用层。

### P1：GLB 加载、实例化与 GPU 释放仍有多套实现

重点位置：

- `apps/agent-city/ui/src/game/activity/creatorSceneModels.ts`
- `apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts`
- `apps/agent-city/ui/src/render/mecha/glbModels.ts`
- `packages/agent-vitals-asset-runtime/src/dev/assetStageLoader.ts`

这些路径分别实现加载、缓存、克隆、材质共享和 disposal，所有权语义并不完全一致。

**归属建议**：在 `asset-runtime` 增加 bytes/URL 统一来源的 GLB lease、`Owned/Shared` 所有权策略、去重资源收集与实例释放，并支持普通 clone 与 SkeletonUtils。不要用一个无策略的全局 `disposeObject` 强行统一。

`city-engine` 保留 Scene V2 reconciler、pick/behavior attach 和 scope 事务。

### P1：碰撞数学与空间索引重复

重点位置：

- `games/miami-flight/src/FlightCollision.ts`
- `apps/agent-city/ui/src/game/FlightWorld.ts`
- `games/miami-driving/src/driving/DrivingCollision.ts`
- `packages/city-game-sdk/src/surface/collisionIndex.ts`

Flight 两处都有 AABB slab sweep；FlightWorld 另有空间网格。Driving 与 game-sdk 都有 BVH/SAT/CCD 相关实现，但数值策略不同，不能直接删除其中一套。

**归属建议**：先将 AABB sweep/grid/BVH、通用向量与凸体基础抽到 `game-sdk/surface`；保留 driving 的 `carBody`、footprint、support fitting，以及两种 CCD 的语义差异。合并算法前必须有固定轨迹等价测试。

### P2：折线采样与 transform helper

重点位置：

- `games/miami-flight/src/RaceCourse.ts`
- `apps/agent-city/ui/src/game/driving/spawnPoints.ts`
- `apps/agent-city/ui/src/engine/world/motion.ts`
- `apps/agent-city/ui/src/engine/cityCinematic.ts`

可在 `game-sdk/geometry` 或 `game-sdk/path` 提供无 Three 依赖的 `PreparedPolyline`：累计长度、按距离采样、切线、clamp/loop、二分查找。

`CarVisuals`、`FlightVisuals` 和 Scene transform 可在 `asset-runtime` 提供基础姿态应用 helper，但必须显式声明单位、前向轴、模型缩放和是否保留 authored rotation。赛道生成、Cinema 镜头内容和城市选点仍留游戏/内容层。

### P2：lease 与夜灯 port 类型

`modeLease`、activity lease、scene lease、asset lease 的 token 检查、幂等 release 相似，但不是同一层语义。

建议只抽底层 token、防旧 release、幂等计数，**不要合成一个大 lease 类**。

夜灯的 `StreetLampFeed/Budget` 类型可移到 `game-sdk/ports`；灯位规划、预算和 Miami 光度学实现不合并。

## 6. 推荐沉淀顺序

1. **先修 Code Game 单位边界**：统一 V1/V2 WorldSource、terrain 和 Three render transform，并加等价测试。
2. **拆 `CityEngine.ts` 内部职责**：保留 facade，先拆 frame/quality、camera/lease、film/photo、repair/picking。
3. **下沉固定步时钟与 V1/V2 会话公共部分**：到 `game-sdk`/`city-game-runtime`，保留 V2 异步清理语义。
4. **统一 `asset-runtime` 资源所有权**：GLB lease、Owned/Shared、去重释放和实例策略。
5. **抽 `game-sdk/surface` 几何基础**：AABB/BVH/向量，再评估 CCD 算法合并。
6. **抽纯折线路径与 Object3D transform helper**。
7. **最后处理网格合并、夜灯 port 类型和低收益样板代码**。
8. Host/CLI/MCP/Data 大文件在各自层内拆，不搬到 city-engine。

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
