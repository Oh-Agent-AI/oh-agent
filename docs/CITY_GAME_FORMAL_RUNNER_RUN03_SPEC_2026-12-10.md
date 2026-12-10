# City Game 正式玩法第三阶段（RUN-03）实施 SPEC

> 版本：v0.1（草案）· 2026-12-10
> 状态：**实施规格草案。RUN-02 已收口（`dev@be7d99f7`）；本文“已核事实”是对该 commit 与当前工作树的静态代码核查，本文未执行任何构建、真机或测试。**
> 基线：`dev@be7d99f7`（工作树另有未提交改动：`apps/desktop/src-tauri/src/city_run_window.rs`、`city_runtime.rs`、`games/miami-flight/src/{courseSafety,run}.ts`、`games/miami-flight/tests/flight-run-real-world.test.ts`、`scripts/prepare-code-game-builder.mjs`；**本 SPEC 不修改这些文件**。）
> 关联：[RUN-01 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN01_SPEC_2026-12-06.md)、[RUN-01 验收记录](RUN01_ACCEPTANCE_RECORD_2026-12-09.md)、[RUN-02 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN02_SPEC_2026-12-09.md)、[预置桥 RUN-01b SPEC](CITY_GAME_PRESET_BRIDGE_RUN01B_SPEC_2026-12-06.md)、[解耦执行 SPEC](CITY_GAME_DECOUPLING_EXECUTION_SPEC_2026-12-05.md)、[共享游戏基础设施 SPEC](CITY_SHARED_GAME_FOUNDATION_SPEC.md)。
> 编号约定：本文的事实/缺口/约束/不变量/决策/风险编号一律带 `3` 后缀（F3-xx / G3-xx / C3-xx / I3-xx / D3-xx / R3-xx），工作包用 `W3-x`，提交序列用 `A3-x`。引用 RUN-02 的 F-xx / G-xx / I-xx 时一律写明“RUN-02 F-xx”，避免跨文档混淆。
> 范围：RUN-01 交付“玩家入口 → 原生确认 → 冻结字节 → 隔离 Runner → 释放”的授权链；RUN-02 交付“Flight 在该 Runner 里真的可玩”（真实世界、真实碰撞、可信结束、通用能力沉淀）；**RUN-03 交付“第二个游戏走同一条通路”**——解耦驾驶游戏，并把“第二个游戏逼出来”的通用能力上收 SDK。**重复的机制复用一套，驾驶专属的留在包里。**

---

## 1. 目标与完成定义

RUN-03 完成需同时满足：

1. **驾驶游戏在正式 Runner 中可玩**：`miami.driving` 有正式 Run 入口（不是改名壳）。玩家在 Runner 窗口里真的开车：撞楼、压路缘、掉出可行驶区域即失败、能在限定时间内抵达目标点。
2. **可行驶支撑面是公开能力**：驾驶能在正式 Run 里查询“哪里能开”——路面区域、区域边界、层、坡度。**这不是驾驶专属实现**，而是第二个游戏逼出来的 SDK 能力，Flight / Mecha / Tower Defense 后续都能消费。
3. **重复机制只留一套**：驾驶不再自建固体编译路径（legacy 与 versioned 双轨）、不再自建滑动求解、不自建单位换算边界。RUN-02 已建成的 `physics` / `camera` / 语义输入 / 运行钟 / 冻结世界，驾驶直接消费。
4. **既有行为不退化**：RUN-02 的 Flight 正式入口、Preview 路径、授权与释放语义、GR-04 digest 基线、RUN-01 的确认框语义全部不破。
5. **城市产品能力不污染 SDK**：道路审计链、开放图发布、派生出生点算法留在 City 侧产品面；只把“跨游戏契约”上收。
6. **不承诺的范围写明**：本轮不承诺跨平台真机（由 RUN-01 #77 跟踪），不承诺 Mecha / Cinema 同时接入，不承诺第三方代码沙箱。

“入口打开了”“Run 行变 active”“构建成功”都不等于可玩（同 RUN-01 §1、RUN-02 §1）。

---

## 2. 已核事实与缺口

### 2.1 事实表

#### A. 驾驶包当前形态

| # | 事实 | 位置 |
|---|---|---|
| F3-01 | `miami.driving` 的 manifest **只有一个入口** `driving-preview`（`export:"default"`），`permissions` 为 `world.read` / `roads.read` / `input.read` / `ui.hud` / `audio.play.assets`，`requiredCapabilities` 为 `world.snapshot` + `roads.graph`，`limits.maxEntities:1`，`assets:[]` | `games/miami-driving/game.manifest.json:10-19` |
| F3-02 | 默认导出是**诚实收束的预览壳**：`onStart` 里立即 `finish("success", "driving_preview_shell: …")`，不冒充驾驶行为 | `games/miami-driving/src/index.ts:34-42` |
| F3-03 | 宿主启动门只认“id 不以 preview 结尾且 presentation 含 exclusive”的入口；没有则报 `game_entry_preview_only`（“缺少正式入口”）。driving 唯一入口 id 以 preview 结尾 → **必然被拒** | `apps/agent-city/ui/src/game/codeGameHost/launchBlockers.ts:47-52`、`:11` |
| F3-04 | sealed 注册表里的 driving 同样只有 `driving-preview`（sealed 产物是特定 revision 的快照，不随源 manifest 自动重生成） | `apps/agent-city/ui/src/game/runtime/builtin-games.json:203-211` |
| F3-05 | 对照 Flight：两个入口（`flight-preview` + `flight-run`，后者 `export:"flightRun"`），权限含 `entities.write.owned` / `terrain.sample` / `camera.control`，有 `plane.glb` / `ring.glb` 资产 | `games/miami-flight/game.manifest.json` |

#### B. 解耦与单源现状（本轮最重要的好消息）

| # | 事实 | 位置 |
|---|---|---|
| F3-06 | 应用侧 `apps/agent-city/ui/src/game/driving/*` 的 17 个同名文件**全部是 2 行 re-export 桩**（指向 `@oh-agent/miami-driving`），实现唯一在包内 → **行为漂移 = 0** | 例：`apps/agent-city/ui/src/game/driving/DrivingKernel.ts:2`、`CollisionIndex.ts:2`、`audit/contracts.ts:2` |
| F3-07 | 引擎侧 `apps/agent-city/ui/src/engine/surface/{surfaceRegions,SurfaceIndex,collisionIndex,staticSolidContracts,types}.ts` 同样**全部是转发桩**（指向 `@oh-agent/city-game-sdk/surface`）→ 几何规则单源在 SDK | 例：`apps/agent-city/ui/src/engine/surface/surfaceRegions.ts:2` |
| F3-08 | 碰撞几何单源：`CollisionIndex`（`collisionIndex.ts:140`）、保守推进 `sweep`（`:149`）、版本化构建 `buildVersionedCollisionIndex`（`:361`） | `packages/city-game-sdk/src/surface/collisionIndex.ts` |
| F3-09 | 静态固体契约单源（`CITY_SOLID_COMPILER_VERSION`、`MOUNTABLE_POLICY_VERSION`、`conservativeVehicleVerticalRadius`） | `packages/city-game-sdk/src/surface/staticSolidContracts.ts:3,6,25` |
| F3-10 | 追尾相机核心单源（飞行与驾驶共用），净空契约单源在 SDK surface | `packages/agent-vitals-camera-runtime/src/VehicleChaseCamera.ts:72`；`packages/city-game-sdk/src/surface/cameraClearance.ts:7-16` |
| F3-11 | 米↔单位换算单源（`METERS_PER_UNIT = 2`、`m()`、`toMeters()`）；SDK 薄适配显式声明“这里不硬编码比例” | `packages/agent-vitals-city-sdk/src/scale.ts:7,10,13`；`packages/city-game-sdk/src/surface/metersAdapter.ts:16-22` |
| F3-12 | driving 包**零 DOM / React / WebAudio / localStorage 依赖**（检索 0 命中）；唯一的非 SDK 依赖是渲染件用的 `three` | `games/miami-driving/src/**` |

#### C. RUN-02 已建成、驾驶可直接复用的机制

| # | 事实 | 位置 |
|---|---|---|
| F3-13 | **冻结世界**（已提交 Scene Overlay + 资产包）由 Runner 按 Run 绑定的 cityRevision 冻结，经两个只读窄面下发，损坏 fail-closed | RUN-02 F-37…F-40；`apps/desktop/src-tauri/src/city_run_window.rs`（`city.game.run.world.read` / `.asset`） |
| F3-14 | **physics 面**：公开米制、索引内部布局单位、单层薄适配（`createMetersPhysicsApi`）；宿主装配 `compileRunPhysics`（同一次租约捕获、绝不二次 acquire、失败即显式不可用） | `packages/city-game-sdk/src/surface/metersAdapter.ts:118`；`apps/agent-city/ui/src/game/codeGameHost/runPhysics.ts`（文件头三条纪律） |
| F3-15 | **camera 面已落地**：宿主 `threeRenderPort.ts` 实现 `follow/release/lookAt`，经 `CodeGameRenderV1.camera` 条件注入 `CodeGameHostV2`；Rust 支持集已放行 `camera.control` | `apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts`；`codeGameSessionV2.ts:273-275`；`apps/desktop/src-tauri/src/city_run_window.rs:40-42`（支持集 7 项） |
| F3-16 | **语义动作表已存在并注入**：宿主表 `RUN_SEMANTIC_ACTION_MAP_V1`，动作名 `throttle` / `steer` / `pitch` / `brake` / `reset`，键盘 + 手柄双绑定；正式 Run 与 Preview 共用 | `apps/agent-city/ui/src/game/input/semanticActionMap.ts:14`；`codeGameSessionV2.ts:276` |
| F3-17 | **运行钟**：SDK 已导出 `clock.activeRunMs()`（单调、按真实墙间隔推进）；宿主实现存在，但**正式 Run 未注入 `runClock` 端口**，当前回落墙钟推导 | `packages/city-game-sdk/src/api/types.ts:145`；`packages/city-game-sdk/src/host/codeGameHost.ts:427-431`；`codeGameSessionV2.ts:260-280`（构造实参无 `runClock`） |
| F3-18 | **权限与能力词表已有导航词汇**：`navigation.query`（权限）↔ `navigation.surface` / `navigation.volume`（能力）；`surface.read` / `scene.attach` / `scene.camera` 亦在 V2 词表内 | `packages/city-game-sdk/src/protocol/permissions.ts:31-32,47-49,55,97,104` |
| F3-19 | **快照能力集当前 7 项**：`world.snapshot` / `roads.graph` / `objects.indexed` / `volumes.indexed` / `places.registry` / `residents.registry` / `terrain.heightfield`——**不含 `navigation.surface`** | `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts:96` |
| F3-20 | **SDK 公开面无支撑面**：`GameContextV2` 成员为 `world` / `signal` / `launch?` / `dialogue?` / `storage?` / `physics?` / `camera?` / `cityTime?` / `story?` / `actors?` + 继承面；**没有任何“可行驶区域 / 支撑面”面** | `packages/city-game-sdk/src/api/v2.ts:136-158` |
| F3-21 | `WorldAPIV2.roads()` 只有**中心线**：`RoadEdgeDtoV2` = id / kind / fromAnchorId / toAnchorId / directed / travelModes / centerline，**无路宽、无路面多边形、无可行驶性、无边界**；`bounds` 过滤只是中心线点落在盒内 | `packages/agent-vitals-city-sdk/src/contracts.ts:112-119`；`packages/city-game-sdk/src/host/snapshotWorld.ts:61,194-198` |

#### D. 驾驶侧真正的债

| # | 事实 | 位置 |
|---|---|---|
| F3-22 | **固体路径双轨**：driving 自建 `cityCollisionIndex` 走 **legacy unversioned** `buildCollisionIndex`，而引擎 / RUN-02 走 **versioned** `buildVersionedCollisionIndex`；且 driving 的 `structureSolids` **不透传 `mountableHeight`**——引擎侧显式透传并注明“任何一环丢弃都会让真实会话里桥头台阶变成撞不破的墙” | `games/miami-driving/src/driving/citySolids.ts:8-15`；对照 `apps/agent-city/ui/src/engine/surface/compileCitySolidInputs.ts:30-35` |
| F3-23 | **滑动求解留在包内**：`resolveDrivingCollision`（TOI + 滑动，`maxSlides` 默认 4 / 上限 16）；SDK surface 侧无滑动 | `games/miami-driving/src/driving/DrivingCollisionSolver.ts:15-17,27` |
| F3-24 | **单位边界缺失**：driving 全包零 `@oh-agent/city-sdk/scale` import，工作在布局单位且无换算边界；Flight 有同形边界文件 | `games/miami-driving/src/**`（0 命中）；对照 `games/miami-flight/src/units.ts:10` |
| F3-25 | **包依赖缺口**：`games/miami-driving/package.json` 无 `@oh-agent/city-sdk` 依赖，manifest 却声明了 pin（Flight 有） | `games/miami-driving/package.json`；`games/miami-driving/game.manifest.json:9` |
| F3-26 | **支撑面只在 app 侧编译**：`buildSurfaceRegions` 的调用点全部在 City 应用内（正式驾驶会话 / 道路审计 worker / 出生点派生 / CityEngine），**正式 Run 路径零次** | `apps/agent-city/ui/src/game/runtime/createCityCarSession.ts:156`；`apps/agent-city/ui/src/game/RoadAuditWorker.ts:24`；`apps/agent-city/ui/src/game/driving/spawnPoints.ts:164`；`apps/agent-city/ui/src/engine/CityEngine.ts:2368` |
| F3-27 | **只在 app 侧的 14 个文件**：道路审计链 11 个（`RoadPassabilityAudit` / `RoadAuditPlanner` / `AuditEvidenceStore` / `ReleasedDrivingGraph` / `DrivingRouteRunner` / `AuditIdentity` / `AuditReleasePolicy` / `AuditScheduler` / `FinalSurfaceBoundary` / `GateAuditObserver` / `RoutePilot`）+ `spawnPoints.ts` + `SpawnConfirmation.ts` + `DrivingSfx.ts`；包的 `audit/contracts.ts` 只搬走了**契约类型** | `apps/agent-city/ui/src/game/driving/`；`games/miami-driving/src/driving/audit/contracts.ts` |
| F3-28 | **存档与音频仍未落地**：`storage.game` 与 `audio.play.assets` 不在 Runner 支持集（7 项），且正式 Run 起点类型只带 `dialogue?` | `apps/desktop/src-tauri/src/city_run_window.rs:38,42`；`apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts:25-40` |

### 2.2 由事实得到的缺口

| 缺口 | 结论 |
|---|---|
| G3-01 | **缺正式入口，不是缺内核**。驾驶内核是真的（确定性物理、连续碰撞、VTOL、相机安全核心都在包内），缺的是具名导出入口 + manifest 条目（F3-01…F3-04） |
| G3-02 | **支撑面没有公开面，也没有宿主注入通道**。SDK 里有区域编译器（`buildSurfaceRegions`），但它的输入是引擎 CPU 三角缓冲产物，只在 app 侧编译（F3-20、F3-26）；游戏包在正式 Run 里拿不到“哪里能开”。**这是 RUN-03 唯一的硬新增** |
| G3-03 | **入口一加就会被权限门拦下**：driving 已声明 `audio.play.assets`，Runner 支持集没有它 → 声明越权在**弹确认框之前**即以 `game_permission_unsupported` 拒绝（F3-01、F3-28） |
| G3-04 | **固体实体集两套**：driving 走 legacy unversioned 且丢 `mountableHeight`，与 RUN-02 的 versioned 冻结实体集不一致（F3-22） |
| G3-05 | **滑动求解两套**：包内一份、SDK `physics` 面一份语义（F3-23） |
| G3-06 | **单位边界缺失**：驾驶内核在布局单位、公开面在米，中间没有换算层（F3-11、F3-24） |
| G3-07 | **出生凭据与入场授权契约在 app 私有**：`spawnPoints` / `SpawnConfirmation` 不在公共合同里，第二个游戏无法复用“派生 → 校验 → 确认 → 入场”这条链（F3-27） |
| G3-08 | **存档与音频未落地**（RUN-02 W-G 遗留），两个游戏同时被挡（F3-28） |
| G3-09 | **载具声明式只覆盖机**：`VehicleProfileV1` 只在内核侧（`vehicleFlightParams`），正式入口不消费、无 VTOL preset（RUN-02 G-12 / W-H 未落）；驾驶没有对应 profile |

---

## 3. 边界与分层（谁负责什么）

| 层 | 负责 | 不负责 |
|---|---|---|
| **SDK 公共面**（`city-game-sdk`） | 版本化合同、权限、可行驶支撑面查询、碰撞与滑动纯几何、单位薄适配、相机 / 输入 / 时钟契约 | 绑定 Miami 内容、读宿主私有数据、提供玩法规则 |
| **宿主**（Rust + City TS） | 冻结与编译（支撑面编译产物、versioned 实体集）、权限门、注入端口、相机与运行钟实现、场景租约 | 实现驾驶玩法、渲染路面语义 |
| **驾驶包**（`games/miami-driving`） | 驾驶玩法规则、车辆参数、VTOL、出生与安全恢复的**算法**、玩法专属 HUD | 自建碰撞几何、单位换算、世界查询 |
| **City 产品面**（`apps/agent-city/ui`） | 道路开放图生产与发布、审计链编排与证据仓、审计 UI、Studio 确认流程 | 冒充游戏能力、复制 SDK 几何 |

**判定沿用 RUN-02 §4.2**：每个新增能力先问“第二个游戏（Driving / Tower Defense / Mecha）是否也要用”——要则进 SDK，不则留包或留 City 产品面。

---

## 4. 复用裁决：RUN-02 机制 ↔ 驾驶需求

> 这是本 SPEC 的核心表。**“复用”= 不新写一套，改为消费 RUN-02 已建成的合同与实现。**

| RUN-02 机制 | 驾驶要不要 | 处置 | 代价 |
|---|---|---|---|
| 冻结世界（Overlay + 资产下发，RUN-02A） | 要（用户造物要能撞、能看见） | **完全复用**，零新增 | 无 |
| `physics` 米制面（碰撞查询） | 要（撞楼、撞护栏） | **复用**；但必须先切到 versioned 冻结实体集（W3-A） | 消除 legacy 双轨 |
| 滑动求解（TOI + 滑动） | 要（沿墙擦过） | **上收到 SDK surface**（载具无关纯几何），对外是否扩公开面待裁（D3-03） | SDK surface 多一块 |
| `camera` 面（follow / release / lookAt） | 要（跟车 + 近裁面） | **完全复用**（已落地，F3-15）；驾驶改用显式 `follow` | 无 |
| 净空契约（`cameraClearance`） | 要 | **完全复用**（F3-10） | 无 |
| 语义输入（`throttle/steer/brake/reset`） | 要 | **复用**；缺 `handbrake`（玩法专属，待裁 D3-04） | 无或一处映射 |
| 运行钟 `activeRunMs()` | 要（计时一致） | **复用**；本轮补宿主 `runClock` 注入（W3-6） | 一处 |
| `terrain.sample` | 要（地形高度） | **完全复用**（F3-15 支持集含） | 无 |
| 冻结 Overlay 显式 collider 并入实体集 | 要 | **完全复用**（RUN-02 D-15 口径） | 无 |
| `storage.game` / `audio.play.assets` | 要（成绩 / 音效） | **本轮落地并放开**（W3-F）；先实现后放开 | 宿主端口 + Rust 支持集 |
| **可行驶支撑面（区域 / 边界 / 层 / 坡度）** | **只有驾驶要** | **新建公开面**（W3-B / W3-C），权限 `navigation.query`、能力 `navigation.surface` | SDK 新面 + 宿主编译注入 |
| 结局回执与身份面 | 部分要 | **复用** `code-game.state` 窄面；驾驶的“证据”是道路审计（语义不同，见 W3-H） | 无 |
| 道路审计链 / 开放图发布 | 不要（城市产品能力） | **留 City 产品面**，只共享契约类型 | 边界纪律 |

---

## 5. 合同

### 5.1 支撑面（新增公开面）

**动机**：F3-21 / F3-26——`WorldAPIV2.roads()` 只有中心线，区域编译器只在 app 侧。第二个游戏（以及塔防、战棋）都需要“哪里能走、边界在哪、哪一层”。

**命名与归属**：走**已有词表**，不新造权限——权限 `navigation.query`（F3-18），能力 `navigation.surface`（F3-18）；快照能力集需补 `navigation.surface`（F3-19）。

```ts
/** 宿主冻结的可行驶支撑面。公开单位一律米（RUN-02 D-13 同款裁定）；
 *  内部区域索引保持引擎原生的布局单位，换算只有一层薄适配。 */
export interface NavigationAPIV1 {
  /** 在某点采样支撑面。返回该点的可行驶区域、支撑高度、坡度与法线。 */
  sample(query: Readonly<{ x: number; z: number; layerId?: string }>): SurfaceSampleV1;
  /** 列出与给定点 / 范围相交的可行驶区域（有界、分页）。 */
  regions(query: Readonly<{ x: number; z: number; radiusMeters?: number; limit?: number }>): readonly DrivableRegionV1[];
}

export type SurfaceSampleV1 =
  | Readonly<{ status: "drivable"; regionId: string; layerId: string; heightMeters: number; slopeRadians: number; normal: Vec3V1 }>
  /** 不可行驶 / 未解析：游戏必须 fail-closed，不得当成“平地可开”。 */
  | Readonly<{ status: "not-drivable" | "unresolved"; reason: string }>;
```

**规则**：

1. **几何单源**：区域编译与规则仍在 `packages/city-game-sdk/src/surface/surfaceRegions.ts`（`SURFACE_REGION_RULES_VERSION = 4`），宿主只提供输入（`CompiledCitySurface`），不复制规则。
2. **单位**：公开面米制；内部区域索引保持布局单位；换算层与 `metersAdapter` 同构、同比例单源（`scale.ts`），**不得**在 SDK / 宿主 / 游戏包三处硬编码 2 或 0.5。
3. **查询式而非整图下发**：公开面**不**暴露全城区域拓扑，只提供有界查询。理由同 RUN-02 R-5（游戏能查询全城几何 = 攻击面扩大）。
4. **不可用即显式**：编译失败（预算 / 非法输入）→ 整个面显式不可用；`unresolved` 不得被当成 `drivable` 或“没有障碍”。
5. **冻结时机**：支撑面必须在 **Overlay 挂载完成之后**冻结（RUN-02 C-6 同款约束），否则索引不含用户造物；运行期 Overlay 再变更 → 该面置为显式不可用，不静默使用过期实体集。
6. **同一次捕获**：宿主复用 prepare 阶段租约的冻结静态世界，**绝不二次 acquire**（RUN-02 C-13 / F3-14 同款纪律）。

### 5.2 碰撞面复用与滑动求解

- 驾驶**不再**自建实体集：停用 `cityCollisionIndex` 的 legacy 路径，改消费 RUN-02 的 versioned 冻结实体集（W3-A）。**`mountableHeight` 必须透传**（F3-22 的引擎侧注释就是这条的理由）。
- 滑动求解上收到 `city-game-sdk/surface`：它是载具无关纯几何（只吃 `Solid[]` + 车身半长），与 `collisionIndex` 同源。**是否扩展 `PhysicsAPIV1` 的公开形状**留作决策点 D3-03；无论裁定如何，**不得**在游戏包里保留第二套滑动实现。
- 驾驶专属保留：`carBody`（整车有向盒构造）、`DRIVING_FOOTPRINT` / `GAMEPLAY_COLLISION_INSET`（车尺寸）、坡度与侧倾、VTOL 物理、玩法规则。

### 5.3 相机 / 输入 / 时钟

- **相机**：`context.camera` 已可用（F3-15）。驾驶用 `follow(entityId, { mode: "chase" })` 显式跟随，`onDispose` 里 `release()`；近裁面安全由宿主净空查询保证（`cameraClearance` 契约，F3-10）。**驾驶不得直接操纵 THREE.Camera。**
- **输入**：`throttle`（W+ / S−）/ `steer`（D / A，方向键）/ `brake`（空格）/ `reset`（R）已在宿主表（F3-16）；**`handbrake` 不在表内**——它属玩法专属动作，默认由游戏包读原始键码（`actions()` 仍可读）实现；若要进宿主表需走 D3-04。
- **时钟**：本轮补宿主 `runClock` 注入（F3-17），使 `activeRunMs()` 由宿主策略决定暂停 / 挂起语义，而不是墙钟推导；驾驶计时与飞行同一口径。

### 5.4 单位与时间契约

沿用 RUN-02 D-13 / I-2，**一字不改**：

| 维度 | 契约 |
|---|---|
| 长度 | SDK 公开面一律**米**；索引 / 区域内部保持**布局单位**（1 单位 = 2 米，`scale.ts` 单源）；两者之间只有一层薄适配 |
| 角度 | 弧度，heading 0 = +X，右手系，y-up |
| 模拟时间 | 固定步 `context.clock.fixedDtSeconds` |
| 运行时间 | `context.clock.activeRunMs()`；`nowMs()` 不得参与胜负判定 |
| 驾驶内部 | 驾驶内核继续用布局单位（GR-04 基线钉死，**不改内核**）；**调用公开面之前折算一次**（`m()` / `toMeters()` 在 IEEE754 双精度下精确无损） |

**新增约束（C3-12）**：driving 包必须新增与 `games/miami-flight/src/units.ts` 同形的边界换算文件，**只允许一个**换算入口；包内其余位置不得出现比例常量。

### 5.5 权限与能力面

| 权限 | 用途 | 现状 | 本轮处置 |
|---|---|---|---|
| `navigation.query` | 读可行驶支撑面 | 词表已有（F3-18），**Runner 支持集无** | **先实现后放开**：面落地 → Rust 支持集放行 → 确认框补人话说明 |
| `surface.read` | 备选名（地表通行数据） | 词表已有，未接线 | **不使用**（与 `navigation.query` 语义重叠）；保留词表不动，待 D3-05 裁定是否废弃 |
| `audio.play.assets` | 音效 | 词表有，Runner 支持集无；宿主无音频端口 | **本轮落地宿主音频端口**再放开；否则 driving 正式入口声明必须摘掉该权限（D3-06） |
| `storage.game` | 成绩档案 | 词表有，Runner 支持集无；正式 Run 起点不传 storage | **本轮落地宿主 storage 端口 + 作用域语义**再放开 |
| `entities.write.owned` | 驾驶写自有实体 | Flight 已用 | driving 可用（`maxEntities` 需相应上调，D3-07） |

**原则不变**（RUN-01 §5.2 步 3c）：声明了未实现的权限 → 弹确认框之前以 `game_permission_unsupported` 拒绝。**先实现、后放开**，不允许先放开再补实现。

---

## 6. 工作包与依赖

| 工作包 | 内容 | 前置 | 验收目标 |
|---|---|---|---|
| **W3-A** | **固体路径单一化**：driving 停用 legacy `buildCollisionIndex` 路径，改消费 versioned 冻结实体集；`mountableHeight` 全链透传 | RUN-02 W-C | 同一座建筑在 Flight 与 Driving 命中**同一 obstacleId**；桥头台阶仍可越（F3-22 的回归） |
| **W3-B** | **支撑面 SDK 面**：`NavigationAPIV1` + 米制薄适配 + 有界查询 + 显式不可用 | W3-A | 公开面只给米制；`unresolved` 不被当 `drivable`；不暴露全城拓扑 |
| **W3-C** | **宿主支撑面注入**：正式 Run 路径编译支撑面（复用 SDK 编译器 + 引擎输入），冻结时机晚于 Overlay 挂载，失败 fail-closed | W3-B | Runner 里的驾驶能开；Overlay 造物在支撑面里可见（同 Overlay 显式 collider 进碰撞实体集的口径） |
| **W3-D** | **滑动求解上收**：`DrivingCollisionSolver` 的滑动解算入 SDK surface；包内不再保留第二套 | W3-A | 同一碰撞序列在 SDK 与游戏包命中同一结果；GR-04 基线不破 |
| **W3-E** | **单位边界**：driving 新增边界换算文件；公开面调用前折算一次 | W3-B | 驾驶包内除该文件外零比例常量；米制查询与索引空间命中同一 id（同 RUN-02 C-10） |
| **W3-F** | **宿主面补齐**：`runClock` 注入；宿主 storage 端口 + 作用域语义；宿主音频端口 | W3-B | `activeRunMs()` 由宿主策略决定；成绩可落盘可读回；音效走宿主通道 |
| **W3-G** | **正式入口**：`driving-run` 具名导出 + manifest 条目 + 权限对齐（越权先摘）+ `maxEntities` + sealed 重生成 | W3-C / W3-E / W3-F | `pickLaunchEntry` 选得到；启动 → 驾驶 → 结束 → 落库闭环；越权声明仍在确认框前被拒 |
| **W3-H** | **归属与边界固化**：审计链与开放图发布留 City 产品面；出生凭据契约上收到 SDK / 宿主；`@oh-agent/city-sdk` 依赖补齐 | W3-G | SDK 里没有城市产品规则；第二个游戏可复用“入场授权凭据”契约 |

### 6.1 W3-B / W3-C 实施约束

| # | 约束 | 依据 |
|---|---|---|
| C3-01 | **公开单位 = 米**：`sample` / `regions` 的入参与返回高度、坡度、法线全是米 | RUN-02 C-1；F3-21 |
| C3-02 | **内部空间 = 布局单位**：不重建区域规则、不复制几何；换算发生在 SDK surface 之上的薄适配 | F3-07、F3-11；RUN-02 C-2 |
| C3-03 | **比例单一来源**：只取 `@oh-agent/city-sdk/scale` 的 `METERS_PER_UNIT` / `m()` / `toMeters()` | F3-11；RUN-02 C-3 |
| C3-04 | **缩放集合有穷举**：折算位置、高度、半长、坡度相关长度；**不折算**角度、`regionId`、`layerId`、状态与 reason | RUN-02 C-4 |
| C3-05 | **不暴露全城拓扑**：公开面只提供有界查询；不提供“列出所有区域”的全图接口 | RUN-02 R-5 |
| C3-06 | **冻结时机晚于 Overlay 挂载**：支撑面冻结必须发生在 Overlay 挂载完成之后；运行期 Overlay 变更 → 该面置为显式不可用 | RUN-02 C-6、C-14 |
| C3-07 | **fail-closed 语义不变**：编译失败 → 整个面不可用；`unresolved` 不得当 `drivable`；不得退化成“到处都能开” | RUN-02 C-7、I-3、I-4 |
| C3-08 | **同一次捕获**：宿主复用 prepare 阶段租约的冻结静态世界，绝不二次 acquire | RUN-02 C-13；F3-14 |
| C3-09 | **权限复用 `navigation.query`**：不新增权限词条；Rust 支持集在面落地后才放行 | F3-18；§5.5 |
| C3-10 | **快照能力补 `navigation.surface`**：driving manifest 的 `requiredCapabilities` 同步声明；能力缺失 → 启动前显式拒绝，不静默降级 | F3-19；RUN-02 I-12 同款纪律 |
| C3-11 | **驾驶专属留包内**：区域规则、坡度、侧倾、VTOL、玩法规则不进 SDK | §3；RUN-02 I-11 |
| C3-12 | **单位边界唯一入口**：driving 包内只允许一个换算文件，其余位置零比例常量 | F3-24；§5.4 |
| C3-13 | **滑动求解单源**：包内不得保留第二套滑动实现；判定行为以 SDK surface 为准 | F3-23 |
| C3-14 | **审计链不外泄**：道路审计链、开放图发布、审计证据仓留在 City 产品面；SDK 只接受“入场授权凭据”这一契约 | F3-27；§3 |

---

## 7. 不变量与竞态

| # | 不变量 |
|---|---|
| I3-01 | **RUN-02 不退化**：Flight 正式入口、Preview 路径、授权 / 释放语义、GR-04 digest 基线、RUN-01 确认框语义全部保持 |
| I3-02 | **实体集单源**：驾驶与飞行命中**同一** versioned 冻结实体集；同一 obstacleId；不得出现 legacy 与 versioned 双轨 |
| I3-03 | **`mountableHeight` 全链透传**：任一环丢弃即视为缺陷（引擎侧已有明确注释说明后果） |
| I3-04 | **单位显式且唯一**：公开面米、内部布局单位、单层薄适配；driving 包内零硬编码比例 |
| I3-05 | **不可用即显式**：支撑面 / 碰撞面不可用时显式不可用，**不得**退化为“没有障碍”或“到处都能开” |
| I3-06 | **`unresolved` 不得当成功**：碰撞与支撑面同款 |
| I3-07 | **相机由 Host 拥有**：游戏只能请求跟随与受限注视；Run 结束时相机必然归还 |
| I3-08 | **任务计时只经 `activeRunMs()`**；`nowMs()` 不参与胜负判定 |
| I3-09 | **权限先实现后放开**：声明了未实现权限的包在确认框之前被拒 |
| I3-10 | **原始键码兼容**：既有 `flightInputFrom` 与驾驶既有键位行为不破（RUN-02 I-8 同款） |
| I3-11 | **玩法规则不入 SDK**：驾驶规则、审计判定、道路开放策略不进公共合同 |
| I3-12 | **冻结世界绑定 Run**：驾驶消费的世界必须与 Run 绑定的同一 cityRevision 的已提交内容；损坏即 fail-closed，不降级成空世界冒充成功 |
| I3-13 | **验收叠层默认关闭**：`OH_AGENT_ACCEPTANCE` 未置 `1` 时不注入任何脚本、页面行为逐位不变（RUN-02 I-13 同款） |

---

## 8. 实现清单

### 8.1 TypeScript

| 文件 | 改动 | 工作包 |
|---|---|---|
| `packages/city-game-sdk/src/api/v2.ts` | `GameContextV2` 加 `navigation?`（可选；宿主未注入即缺席，游戏必须 feature-detect） | W3-B |
| `packages/city-game-sdk/src/api/types.ts`（或新建 `navigation.ts`） | `NavigationAPIV1` / `SurfaceSampleV1` / `DrivableRegionV1` | W3-B |
| `packages/city-game-sdk/src/surface/metersNavigationAdapter.ts`（新） | 米制薄适配（与 `metersAdapter.ts` 同构：薄层、不重建几何、不硬编码比例） | W3-B |
| `packages/city-game-sdk/src/surface/slidingContact.ts`（新） | 滑动求解（载具无关纯几何）上收 | W3-D |
| `packages/city-game-sdk/src/host/codeGameHostV2.ts` | 加 `navigation?: NavigationProviderV1` 端口；权限门复用 `navigation.query` | W3-B |
| `packages/city-game-sdk/src/host/codeGameHost.ts` | 装配 `createNavigationApi`（每次查询重查权限） | W3-B |
| `apps/agent-city/ui/src/game/codeGameHost/runSurface.ts`（新） | 正式 Run 的支撑面装配：同一次捕获 → 编译 → 注入；失败即显式不可用（纪律照 `runPhysics.ts`） | W3-C |
| `apps/agent-city/ui/src/game/codeGameHost/codeGameSessionV2.ts` | 注入 `navigation` / `runClock`；storage / audio 端口透传 | W3-C / W3-F |
| `apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts` | 正式 Run 起点类型加 `storage?` / `audio?`；把支撑面输入接到 `runSurface` | W3-C / W3-F |
| `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts` | 快照能力集补 `navigation.surface`（F3-19） | W3-C |
| `apps/agent-city/ui/src/game/driving/spawnPoints.ts` + `SpawnConfirmation.ts` | 只保留**算法**；签发的“入场授权凭据”改走公共契约 | W3-H |
| `games/miami-driving/src/driving/citySolids.ts` | 停用 legacy `buildCollisionIndex` 路径，改消费宿主注入的 versioned 实体集 | W3-A |
| `games/miami-driving/src/driving/DrivingCollisionSolver.ts` | 滑动求解改为消费 SDK surface 实现，保留薄封装 | W3-D |
| `games/miami-driving/src/units.ts`（新） | 米↔布局单位边界换算（与 Flight 同形，唯一入口） | W3-E |
| `games/miami-driving/src/run.ts`（新） | `driving-run` 具名导出：读导航面与碰撞面、显式跟随相机、`activeRunMs()` 计时、HUD、`finish` | W3-G |
| `games/miami-driving/src/index.ts` | 保留 preview 壳（诚实收束），新增正式入口导出 | W3-G |
| `games/miami-driving/game.manifest.json` | 加 `driving-run` 条目；`requiredCapabilities` 加 `navigation.surface`；权限对齐（越权先摘）；`maxEntities` 上调 | W3-G |
| `games/miami-driving/package.json` | 补 `@oh-agent/city-sdk` 依赖（F3-25） | W3-H |

### 8.2 Rust

| 文件 | 改动 | 工作包 |
|---|---|---|
| `apps/desktop/src-tauri/src/city_run_window.rs` | `SUPPORTED_RUN_PERMISSIONS` 7 → 8 项，放行 `navigation.query`（**面落地后**）；`storage.game` / `audio.play.assets` 待 W3-F 落地后再议 | W3-C / W3-F |
| `apps/desktop/src-tauri/src/run_confirm_dialog.rs` | 为新放行权限补人话说明（审批清单必须显式列出） | W3-C / W3-F |
| `apps/desktop/src-tauri/src/city_runtime.rs` | 结局落库：驾驶结局原因枚举与世界指纹（承接 RUN-02 W-G 遗留） | W3-F |

### 8.3 打包与 sealed

- `scripts/build-builtin-games-registry.mjs` / `seal-builtin-games.mjs`：manifest 变更后必须**重生成 sealed 产物**（F3-04：sealed 是 revision 快照，不随源变更自动更新）。
- `apps/agent-city/ui/src/game/runtime/builtin-games.json`：同步后需包含 `driving-run` 条目与新权限。

---

## 9. 验收

| # | 项 | 口径 |
|---|---|---|
| A3-01 | 入口可达 | 宿主选得到 `driving-run`；preview 仍能装但仍被 `pickLaunchEntry` 排除 |
| A3-02 | 权限门 | 声明未实现权限的包**在确认框之前**被拒；`navigation.query` 有对应人话说明 |
| A3-03 | 支撑面可用 | 驾驶在 Runner 里能开到真实路面；`unresolved` 路径 fail-closed |
| A3-04 | 实体集一致 | 同一建筑在 Flight 与 Driving 命中同一 obstacleId（米制与索引空间互验） |
| A3-05 | 单位自洽 | 驾驶包内除边界文件外零比例常量；米制查询命中同一 id |
| A3-06 | 相机归还 | Run 结束 / 窗口关闭后相机必然归还，City 主窗口视角恢复 |
| A3-07 | 计时一致 | 慢帧 / 暂停下计时与宿主一致（`activeRunMs`） |
| A3-08 | 越界 fail-closed | 开出可行驶区域 → 显式失败，不“贴着走” |
| A3-09 | 结局落库 | 成功 / 失败 / 超时 / 撤销四类结局落 `city_game_run_outcomes`，带世界指纹 |
| A3-10 | 不退化 | RUN-02 的 Flight 全部回归 + RUN-01 确认框回归 + GR-04 digest 基线全绿 |
| A3-11 | 真机 | 同一构建完成：City → 启动驾驶 → 开 → 撞 → 出界 → 结束 → 回到 City；证据（截图 / 回执 / 日志）入账本 |
| A3-12 | sealed 一致 | sealed 产物含 `driving-run`，digest 与源 manifest 一致 |

**未承诺**：跨平台真机（RUN-01 #77 跟踪）；Mecha / Cinema 同时接入；第三方代码沙箱（Runner 仍是同 Realm）。

---

## 10. 提交序列与检查

### 10.1 提交序列

| # | 提交 | 内容 |
|---|---|---|
| A3-1 | 本 SPEC | 草案，评审后修订为 v1.0 |
| A3-2 | W3-A | 固体路径单一化 + `mountableHeight` 透传 |
| A3-3 | W3-B | 支撑面 SDK 面（合同 + 米制薄适配 + 权限门） |
| A3-4 | W3-C | 宿主支撑面注入 + 快照能力 + Rust 放行 |
| A3-5 | W3-D | 滑动求解上收 |
| A3-6 | W3-E | 单位边界 |
| A3-7 | W3-F | 宿主面补齐（runClock / storage / audio） |
| A3-8 | W3-G | 正式入口 + manifest + sealed 重生成 |
| A3-9 | W3-H | 归属固化 + 依赖补齐 + SPEC 回填 |

每个 PR 描述必须写明：旧合同 → 新合同、依赖、实际执行的命令与结果（成功与失败都记）、未覆盖范围、回滚方法、涉及的 schema / 生成文件 / golden / 资源变化、单位与时间契约是否变动的明确声明。

### 10.2 检查

| 对象 | 命令 |
|---|---|
| Game SDK 单测 | `npm test --prefix packages/city-game-sdk` |
| Driving 包单测 | `npm test --prefix games/miami-driving` |
| Flight 包单测（不退化） | `npm test --prefix games/miami-flight` |
| City UI 类型检查 | `npm run typecheck --prefix apps/agent-city/ui` |
| 宿主运行时回归 | `npm run verify:game-runtime-host --prefix apps/agent-city/ui` |
| Desktop 单测 | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` |
| Desktop lint | `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` |
| app-sdk 合同 | `npm run verify:contracts --prefix packages/agent-vitals-app-sdk` |

---

## 11. 决策点（待评审裁定）

| # | 决策 | 建议 | 理由与代价 |
|---|---|---|---|
| D3-01 | **支撑面的公开形状**：宽面（区域 + 边界 + portal 全拓扑）还是窄面（只给点采样与有界区域查询） | **窄面**（§5.1 当前写法） | 宽面等于把全城可行驶拓扑交给游戏，攻击面与预算都难控（RUN-02 R-5）；代价：复杂玩法可能需要多轮查询 |
| D3-02 | 支撑面权限用 `navigation.query` 还是新造 `surface.read` | **复用 `navigation.query`** | 词表已有且已映射能力（F3-18）；新造权限会让词表继续膨胀 |
| D3-03 | 滑动求解是否扩展 `PhysicsAPIV1` 公开形状 | **先只上收到 `surface`，公开面暂不变**；确有需求再按 RUN-02 C-8 的纪律另立 | 公开面每加一个方法都是攻击面与兼容负担；代价：驾驶暂用包内薄封装调用 SDK 实现 |
| D3-04 | `handbrake` 进宿主动作表还是留游戏包读原始键码 | **留游戏包** | 语义动作表是宿主资产，但手刹是纯玩法概念；进表会让每个游戏都继承无关动作 |
| D3-05 | `surface.read` 是否废弃 | **暂不动** | 词表已存在且未接线；废弃属 SDK 合同变更，另立 |
| D3-06 | 若 W3-F 的宿主音频端口本轮做不完 | **driving 正式入口先摘掉 `audio.play.assets`**，音效走后续 | 先实现后放开；摘权限比开口子诚实 |
| D3-07 | driving 的 `maxEntities` | 与 Flight 一致的量级（16）或按需下调 | 上限影响实体开销与授权说明 |
| D3-08 | 驾驶的载具是否走 `VehicleProfileV1`（RUN-02 W-H 扩展） | **本轮并行推进**：把 W-H 扩成“机 + 车”的声明式载具 | 第二个游戏的价值就在通用化；代价：W-H 的等价性基线（D-14）需一并补 |
| D3-09 | 道路审计链是否上收 SDK | **不上收**（C3-14） | 城市产品能力不是玩法（RUN-02 I-11 同款纪律） |
| D3-10 | 出生凭据契约的公开形状 | **只公开“入场授权凭据 + fail-closed”**，不公开派生算法与开放图 | 第二个游戏能复用入场链，但不能接管城市道路发布策略 |

---

## 12. 已知缺口与后续队列

| 项 | 内容 | 归属 |
|---|---|---|
| 道路开放图与审计的宿主面 | 生产最终护栏 / 关闭边界、最终重放证据生产者、密封发布 | City 产品面（RUN-02 引用的 S3 未闭合项） |
| Mecha / Cinema 接入同一 Runner 通路 | 同 RUN-03 的方法论，第四、第五个游戏 | 后续 |
| 塔防 / 战棋的空间查询 | 复用 `world.volumes` + `physics` + 本轮 `navigation` | 后续 |
| 玩家自制 GLB 的完整下载与预算 | RUN-02 §12 遗留 | 宿主面（后续） |
| 通用 raycast / mesh 碰撞 | 本轮不提供（RUN-02 C-8 同款） | 若确有需求另立 SPEC |
| 第三方代码沙箱 | Runner 仍是同 Realm | 后续（RUN-01 §5.6 已声明） |
| 边沿事件 `onAction` 与手柄映射 | RUN-02 W-F 未接线项 | 后续（与 D3-04 一并考虑） |

---

## 13. 风险

| # | 风险 | 应对 |
|---|---|---|
| R3-01 | 支撑面编译在真实城市上超预算 → 整面不可用 | 预算与 `unresolved` 语义已有；真机记录覆盖率；不可用即显式 |
| R3-02 | 单位混用导致碰撞盒差 2 倍 | I3-04 + 米制 / 索引空间互验测试（RUN-02 C-10 同款） |
| R3-03 | 换实体集路径改坏驾驶手感或桥头通行 | W3-A 独立成 PR，先跑既有驾驶回归再合入；`mountableHeight` 有专项断言 |
| R3-04 | 支撑面公开面扩大攻击面 | 窄面 + 有界查询 + 不暴露全图（C3-05） |
| R3-05 | 权限一次放开过多，用户被要求批准未实现能力 | I3-09；逐项先实现后放开 |
| R3-06 | driving 入口加了但跑不起来（“窗口打开了” ≠ “玩到了”） | 验收按 §9 走真机闭环；A3-11 是硬项 |
| R3-07 | sealed 产物未重生成 → 改了等于没改 | A3-12；改动 manifest 必须连带 reseal |
| R3-08 | 审计链被误搬进 SDK | C3-14 + I3-11；SPEC 回填时复核 |
| R3-09 | 与用户工作树中的未提交改动冲突（`city_run_window.rs` / `city_runtime.rs` / flight 侧文件） | 实施前重新比较 HEAD；不把未提交改动混入本轮 PR |

---

## 14. 验收状态

> **本文是草案。RUN-03 未开始实现。**

- 已完成：对 `dev@be7d99f7` 与当前工作树的**静态**事实核验（§2.1，28 条带位置的事实）、缺口推导（§2.2，9 条）、复用裁决（§4）、工作包与约束（§6）、不变量（§7）、决策点（§11）。
- 已裁定：**无**（D3-01…D3-10 全部待评审；其中 D3-02 / D3-09 建议明确，可评审时直接确认）。
- 未完成：评审、issue 拆分、W3-A…W3-H 的实现、真机验收。
- 下一阶段顺序：**RUN-03 规格评审 → W3-A → W3-B / W3-C → W3-E → W3-D → W3-F → W3-G → W3-H → 真机验收账本**。W3-D 与 W3-E 可与 W3-B / C 并行（文件不重叠）；W3-F 的 storage / audio 若本轮做不完，按 D3-06 摘权限而不是延期整个 W3-G。
- 基线纪律：本 SPEC 的事实以 `dev@be7d99f7` 为准；**实施前重新比较 HEAD**（工作树已有未提交改动，见文首）。
