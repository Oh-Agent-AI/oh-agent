# City Game 正式玩法第三阶段（RUN-03）实施 SPEC

> 版本：v1.0（架构评审后定稿）· 2026-12-11（v0.1 草案 · 2026-12-10）
> 状态：**架构评审通过，裁决 keep-narrow。本版只提交规格修订，不开始实现**（评审指令第 8 条）。
> 评审：2026-12-11 架构评审——方向 95 / 公共能力复用 95 / 模块职责划分 90 / 接口合同完整性 75 / 实施范围控制 70 / 验收标准 80 / 综合 84（主观评分，非代码完成率）。
> 基线：**RUN-03 baseline commit 待锁**。远端 `dev` 当前为 `78a90cbf`；`be7d99f7` / `452be88e` 是 PR #81 分支 `feat/run02-closeout` 上的提交，**不是 dev**（v0.1 的基线描述有误，本版更正）。本文事实核验在 `feat/run02-closeout@452be88e` 上做，并逐条标注该事实属于 `dev` 还是 `PR#81 分支`（§2.1 provenance 列）。**启动门禁见 §1.1：门禁满足后重新锁定 baseline commit 并回填本文 §0。**
> **基线更正（2026-12-11，RUN-02 最终审核修复轮）**：PR #81 已以 merge commit `1420bf6c` **合入 `dev`**，因此上面「远端 `dev` 当前为 `78a90cbf`」与 §1.1 的 GATE-1「⛔ 未合入」**均已过时**。§2.1 的 provenance 列是**写作时**的事实记录，本轮**不回改**（回改等于伪造核验记录）；重新锁定 baseline commit 时须逐条复核这些行。**文档边界**：本文与 RUN-04 SPEC、Driving 重封产物同处 `feat/run02-closeout` 分支，但**不属于 RUN-02 最终审核修复的评审与验收范围**，应作为独立评审范围处理。
> 关联：[RUN-01 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN01_SPEC_2026-12-06.md)、[RUN-01 验收记录](RUN01_ACCEPTANCE_RECORD_2026-12-09.md)、[RUN-02 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN02_SPEC_2026-12-09.md)、[RUN-04 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN04_SPEC_2026-12-11.md)、[预置桥 RUN-01b SPEC](CITY_GAME_PRESET_BRIDGE_RUN01B_SPEC_2026-12-06.md)、[解耦执行 SPEC](CITY_GAME_DECOUPLING_EXECUTION_SPEC_2026-12-05.md)、[共享游戏基础设施 SPEC](CITY_SHARED_GAME_FOUNDATION_SPEC.md)。
> 编号约定：本文的事实/缺口/约束/不变量/决策/风险编号一律带 `3` 后缀（F3-xx / G3-xx / C3-xx / I3-xx / D3-xx / R3-xx），工作包用 `W3-x`，提交序列用 `A3-x`。引用 RUN-02 的 F-xx / G-xx / I-xx 时一律写明“RUN-02 F-xx”。
> 范围：RUN-01 建立可信运行机制（安装 → 授权 → 冻结 → 运行 → 释放）；RUN-02 验证第一个独立游戏（Flight）；**RUN-03 验证公共能力的可复用性**（Driving + 支撑面 + 滑动求解 + 第二个独立游戏）。RUN-03 的成功标准不是“汽车能开”，而是**开发第二个游戏时不需要再造第二套引擎**。
> **发布定位**：RUN-03 **不阻塞首次 Alpha 发布**。产品发布主线仍是 RUN-02 → W00 → W06 / COMM-02 → Alpha；RUN-03 属平台演进主线，可在独立分支并行。

---

## 0. 本版修订（对 2026-12-11 架构评审的逐条回应）

| # | 评审要求 | 本版落点 |
|---|---|---|
| 1 | 修正基线：`be7d99f7` 并非当前 dev；RUN-02 合入并验收后重新锁 baseline | 文首基线段、§1.1 门禁、§2.1 provenance 列、F3-29 |
| 2 | Navigation 改通用 SupportSurface 语义；本轮只实现 vehicle 模式 | §5.1 合同、§6.3 C3-02 |
| 3 | 补多层查询、参考高度、支撑层连续性、车辆足迹判定；复用已有 SurfaceIndex | §5.1、§6.3 C3-03…C3-06、§7 I3-14/I3-17 |
| 4 | 能力声明必须绑定实际编译结果；surfaceRevision 关联冻结世界身份 | §5.2、§6.3 C3-07/C3-08、§7 I3-15/I3-16 |
| 5 | W3-A 消除 legacy/versioned 双轨、mountableHeight 全链透传、保留 GR-04 基线 | §6.1 W3-A、§6.3 C3-01、§9 A3-04 |
| 6 | W3-D 只上收纯几何滑动求解，不扩大 Physics API | §6.1 W3-D、§11 D3-03 |
| 7 | W3-F 拆 F1 Run Clock / F2 Storage / F3 Audio；本轮仅 F1 强制；未实现权限从正式 manifest 移除 | §6.1 W3-F1/F2/F3、§5.6、§11 D3-06 |
| 8 | VehicleProfileV1 延后，不作为完成条件 | §1.2 非目标、§6.1、§11 D3-08 |
| 9 | W3-H 只上收通用入场凭据合同；审计/开放图/出生派生留 City 产品层 | §6.1 W3-H、§6.3 C3-16 |
| 10 | 修正 C3-01 单位描述：位置与高度用米，角度用弧度，法线为无量纲单位向量 | §5.5、§6.3 C3-01 |
| 11 | 增加高架/隧道、多层支撑面、部分越界、编译失败、世界身份不一致、Host 结算拒绝验收用例 | §9 A3-13…A3-18 |
| 12 | 增加真人成功抵达目标验收项 | §9 A3-19 |
| 13 | Cinema 继续作为 City 通用创作能力演进，不默认归类为正式游戏 | §3.2 |
| 14 | RUN-03 不阻塞 Alpha；保持现有分层，不建额外引擎，不物理拆仓 | 文首发布定位、§3、§12 |

---

## 1. 目标与完成定义

### 1.1 启动门禁（规格可先行，实现须等门禁满足）

| # | 门禁 | 现状 |
|---|---|---|
| GATE-1 | RUN-02 代码正式合入 `dev`（PR #81） | ⛔ 未合入：`dev@78a90cbf`，PR #81 头为 `452be88e` |
| GATE-2 | Host 可信结算闭环完成（身份面 + 降级判定 + 落库） | 🟡 部分（PR #81 分支有身份面与降级判定，规则证据复算未做） |
| GATE-3 | Flight 真机通关验收完成（§9 A1–A13） | ⛔ 未执行：一次完整穿环通关都没有 |
| GATE-4 | 锁定 RUN-03 baseline commit 并回填本文 | ⛔ 待 GATE-1…GATE-3 |

**不在未稳定的 Runner 基础上继续叠加 Driving。** 规格设计、合同评审与回归护栏可以提前；实现按 §6.2 路线在门禁后启动。

### 1.2 完成定义

RUN-03 完成需同时满足：

1. **Driving 在正式 Runner 中可玩**：有正式 Run 入口（不是改名壳）。玩家能真的开车：撞楼、压路缘、掉出可行驶区域即失败、**能在限定时间内抵达目标点**。
2. **支撑面是公共能力**：Driving 能查询“哪里能走”——支撑区域、边界、层、坡度，且**同一套合同**已被 Flight 侧确认为可用（Flight 只需要跑道/着陆面这类子集）。这不是驾驶专属实现。
3. **重复机制只留一套**：驾驶不再自建固体编译路径（legacy / versioned 双轨）、不再自建滑动求解、不自建单位换算边界。RUN-02 已建成的 `physics` / `camera` / 语义输入 / 运行钟 / 冻结世界，驾驶直接消费。
4. **多层结构不出错**：高架、隧道、匝道多层并存时，车辆**不静默吸附到别的层**，越界与层间关系显式判定。
5. **既有行为不退化**：Flight 正式入口、Preview 路径、授权与释放语义、GR-04 digest 基线、RUN-01 确认框语义全部不破。
6. **城市产品能力不污染 SDK**：道路审计链、开放图发布、出生点派生算法留 City 侧产品面；只把跨游戏契约上收。

### 1.3 非目标（本轮明确不做）

- **VehicleProfileV1 / 声明式载具**：延后，待 Flight 与 Driving 两个消费者都验收完成后再抽象（RUN-02 W-H 不作为 RUN-03 完成条件）。
- **游戏存档（storage.game）**：拆为独立任务 W3-F2（P1），本轮不阻塞。
- **游戏音频（audio.play.assets）**：延后为 W3-F3（P2）；**未实现的权限从 driving 正式 manifest 移除**，而不是先放开授权。
- **其余通行模式**（`pedestrian` / `ground-unit` / `landing`）：本轮只实现 `vehicle`，其余只保留词表位。
- **跨平台真机**（RUN-01 #77 跟踪）、**第三方代码沙箱**（Runner 仍是同 Realm）、**Cinema 接入正式 Run 通路**。
- **不新建引擎、不做物理拆仓**：保持 SDK / Runtime / Living World Engine 的现有分层。

“入口打开了”“Run 行变 active”“构建成功”都不等于可玩（同 RUN-01 §1、RUN-02 §1）。

---

## 2. 已核事实与缺口

> **provenance 列含义**：`dev` = 远端 `dev@78a90cbf` 上已成立；`PR#81` = 仅在 `feat/run02-closeout@452be88e` 上成立，**合入 dev 后才成为 dev 的事实**。本轮实现基线在门禁后锁定，届时需重新核对这些行。

### 2.1 事实表

#### A. 驾驶包当前形态（dev 与 PR#81 一致）

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-01 | `miami.driving` 的 manifest **只有一个入口** `driving-preview`（`export:"default"`），`permissions` 为 `world.read` / `roads.read` / `input.read` / `ui.hud` / `audio.play.assets`，`requiredCapabilities` 为 `world.snapshot` + `roads.graph`，`limits.maxEntities:1`，`assets:[]` | dev | `games/miami-driving/game.manifest.json:10-19` |
| F3-02 | 默认导出是**诚实收束的预览壳**：`onStart` 里立即 `finish("success", "driving_preview_shell: …")`，不冒充驾驶行为 | dev | `games/miami-driving/src/index.ts:34-42` |
| F3-03 | 宿主启动门只认“id 不以 preview 结尾且 presentation 含 exclusive”的入口；没有则报 `game_entry_preview_only`。driving 唯一入口 id 以 preview 结尾 → **必然被拒** | dev | `apps/agent-city/ui/src/game/codeGameHost/launchBlockers.ts:47-52`、`:11` |
| F3-04 | sealed 注册表里的 driving 同样只有 `driving-preview`（sealed 产物是特定 revision 的快照，不随源 manifest 自动重生成） | dev | `apps/agent-city/ui/src/game/runtime/builtin-games.json:203-211` |
| F3-05 | 对照 Flight：两个入口（`flight-preview` + `flight-run`，后者 `export:"flightRun"`），权限含 `entities.write.owned` / `terrain.sample` / `camera.control`，有 `plane.glb` / `ring.glb` 资产 | dev | `games/miami-flight/game.manifest.json` |

#### B. 解耦与单源现状（本轮最重要的好消息）

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-06 | 应用侧 `apps/agent-city/ui/src/game/driving/*` 的 17 个同名文件**全部是 2 行 re-export 桩**（指向 `@oh-agent/miami-driving`），实现唯一在包内 → **行为漂移 = 0** | dev | 例：`apps/agent-city/ui/src/game/driving/DrivingKernel.ts:2`、`CollisionIndex.ts:2` |
| F3-07 | 引擎侧 `apps/agent-city/ui/src/engine/surface/{surfaceRegions,SurfaceIndex,collisionIndex,staticSolidContracts,types}.ts` 同样**全部是转发桩**（指向 `@oh-agent/city-game-sdk/surface`）→ 几何规则单源在 SDK | dev | 例：`apps/agent-city/ui/src/engine/surface/surfaceRegions.ts:2` |
| F3-08 | 碰撞几何单源：`CollisionIndex`（`collisionIndex.ts:140`）、保守推进 `sweep`（`:149`）、版本化构建 `buildVersionedCollisionIndex`（`:361`） | dev | `packages/city-game-sdk/src/surface/collisionIndex.ts` |
| F3-09 | 静态固体契约单源（`CITY_SOLID_COMPILER_VERSION`、`MOUNTABLE_POLICY_VERSION`、`conservativeVehicleVerticalRadius`） | dev | `packages/city-game-sdk/src/surface/staticSolidContracts.ts:3,6,25` |
| F3-10 | 追尾相机核心单源（飞行与驾驶共用），净空契约单源在 SDK surface | dev | `packages/agent-vitals-camera-runtime/src/VehicleChaseCamera.ts:72`；`packages/city-game-sdk/src/surface/cameraClearance.ts:7-16` |
| F3-11 | 米↔单位换算单源（`METERS_PER_UNIT = 2`、`m()`、`toMeters()`）；SDK 薄适配显式声明“这里不硬编码比例” | dev | `packages/agent-vitals-city-sdk/src/scale.ts:7,10,13`；`packages/city-game-sdk/src/surface/metersAdapter.ts:16-22` |
| F3-12 | driving 包**零 DOM / React / WebAudio / localStorage 依赖**（检索 0 命中）；唯一的非 SDK 依赖是渲染件用的 `three` | dev | `games/miami-driving/src/**` |

#### C. RUN-02 已建成、驾驶可复用的机制

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-13 | **冻结世界**（已提交 Scene Overlay + 资产包）由 Runner 按 Run 绑定的 cityRevision 冻结，经两个只读窄面下发，损坏 fail-closed | dev | RUN-02 F-37…F-40；`apps/desktop/src-tauri/src/city_run_window.rs` |
| F3-14 | **physics 合同层**：`PhysicsAPIV1` / `PhysicsQueryV1` / `CollisionResultV1`（米制公开面）+ `createMetersPhysicsApi` 薄适配 + `buildVersionedCollisionIndex` 版本化索引，全在 SDK | dev | `packages/city-game-sdk/src/api/types.ts`、`src/surface/metersAdapter.ts:118`、`src/surface/collisionIndex.ts:361` |
| F3-15 | **宿主 physics 装配**：`compileRunPhysics`（同一次租约捕获、绝不二次 acquire、失败即显式不可用）注入 `context.physics` | dev | `apps/agent-city/ui/src/game/codeGameHost/runPhysics.ts`（文件头三条纪律）、`codeGameSessionV2.ts:244-247` |
| F3-16 | **camera 合同层已在 SDK**（`CameraAPIV1`：follow / release / lookAt），**宿主实现与 Rust 放行只在 PR#81**：宿主 `threeRenderPort.ts` + `CodeGameRenderV1.camera` 注入 + `camera.control` 进支持集（7 项） | 合同 dev / 接线 PR#81 | `packages/city-game-sdk/src/api/types.ts`；`apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts`；`codeGameSessionV2.ts:273-275`；`apps/desktop/src-tauri/src/city_run_window.rs:40-42` |
| F3-17 | **语义输入合同层已在 SDK**（`action()` / `onAction()` / `DEFAULT_SEMANTIC_ACTION_MAP_V1`），**宿主动作表与注入只在 PR#81**（`RUN_SEMANTIC_ACTION_MAP_V1`：throttle / steer / pitch / brake / reset） | 合同 dev / 接线 PR#81 | `packages/city-game-sdk/src/api/actions.ts:40-47`、`src/api/types.ts:105-121`；`apps/agent-city/ui/src/game/input/semanticActionMap.ts:14`；`codeGameSessionV2.ts:276` |
| F3-18 | **运行钟**：`ClockAPIV1.activeRunMs()`（单调、按真实墙间隔推进）与宿主实现已在 SDK；**正式 Run 未注入 `runClock` 端口**，当前回落墙钟推导 | dev | `packages/city-game-sdk/src/api/types.ts:145`；`src/host/codeGameHost.ts:427-431`；`codeGameSessionV2.ts:260-280`（构造实参无 `runClock`） |
| F3-19 | **权限与能力词表已有导航词汇**：`navigation.query`（权限）↔ `navigation.surface` / `navigation.volume`（能力）；`surface.read` / `scene.attach` / `scene.camera` 亦在 V2 词表内 | dev | `packages/city-game-sdk/src/protocol/permissions.ts:31-32,47-49,55,97,104` |
| F3-20 | **快照能力集 7 项**，**不含 `navigation.surface`** | dev | `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts:96` |
| F3-21 | **SDK 公开面无支撑面**：`GameContextV2` 成员为 `world` / `signal` / `launch?` / `dialogue?` / `storage?` / `physics?` / `camera?` / `cityTime?` / `story?` / `actors?` + 继承面；**没有任何支撑面面** | dev | `packages/city-game-sdk/src/api/v2.ts:136-158` |
| F3-22 | `WorldAPIV2.roads()` 只有**中心线**：`RoadEdgeDtoV2` = id / kind / fromAnchorId / toAnchorId / directed / travelModes / centerline，**无路宽、无路面多边形、无可行驶性、无边界** | dev | `packages/agent-vitals-city-sdk/src/contracts.ts:112-119`；`packages/city-game-sdk/src/host/snapshotWorld.ts:61,194-198` |
| F3-23 | **区域编译器与三角索引已在 SDK**（`buildSurfaceRegions` / `buildSurfaceIndex`，规则版本 4），但其输入是引擎 CPU 三角缓冲产物（`CompiledCitySurface`） | dev | `packages/city-game-sdk/src/surface/surfaceRegions.ts:30,172`、`src/surface/SurfaceIndex.ts:91` |

#### D. 驾驶侧真正的债

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-24 | **固体路径双轨**：driving 自建 `cityCollisionIndex` 走 **legacy unversioned** `buildCollisionIndex`，而引擎 / RUN-02 走 **versioned** `buildVersionedCollisionIndex`；且 driving 的 `structureSolids` **不透传 `mountableHeight`**——引擎侧显式透传并注明“任何一环丢弃都会让真实会话里桥头台阶变成撞不破的墙” | dev | `games/miami-driving/src/driving/citySolids.ts:8-15`；对照 `apps/agent-city/ui/src/engine/surface/compileCitySolidInputs.ts:30-35` |
| F3-25 | **滑动求解留在包内**：`resolveDrivingCollision`（TOI + 滑动，`maxSlides` 默认 4 / 上限 16）；SDK surface 侧无滑动 | dev | `games/miami-driving/src/driving/DrivingCollisionSolver.ts:15-17,27` |
| F3-26 | **单位边界缺失**：driving 全包零 `@oh-agent/city-sdk/scale` import，工作在布局单位且无换算边界；Flight 有同形边界文件 | dev | `games/miami-driving/src/**`（0 命中）；对照 `games/miami-flight/src/units.ts:10` |
| F3-27 | **包依赖缺口**：`games/miami-driving/package.json` 无 `@oh-agent/city-sdk` 依赖，manifest 却声明了 pin（Flight 有） | dev | `games/miami-driving/package.json`；`game.manifest.json:9` |
| F3-28 | **支撑面只在 app 侧编译**：`buildSurfaceRegions` 的调用点全部在 City 应用内，**正式 Run 路径零次** | dev | `apps/agent-city/ui/src/game/runtime/createCityCarSession.ts:156`；`RoadAuditWorker.ts:24`；`driving/spawnPoints.ts:164`；`engine/CityEngine.ts:2368` |
| F3-29 | **dev 与 PR#81 的事实差异**：dev 的 Runner 支持集是 **6 项**（无 `camera.control`）、**无 `threeRenderPort.ts`**、**无宿主语义动作表**；dev 的 RUN-02 SPEC 是 **v0.3**（无 §15 实施记录）；dev 上无 RUN-03 SPEC | — | `origin/dev@78a90cbf` vs `feat/run02-closeout@452be88e` |

### 2.2 由事实得到的缺口

| 缺口 | 结论 |
|---|---|
| G3-01 | **缺正式入口，不是缺内核**。驾驶内核是真的，缺的是具名导出入口 + manifest 条目（F3-01…F3-04） |
| G3-02 | **支撑面没有公开面，也没有宿主注入通道**。区域编译器已在 SDK（F3-23），但正式 Run 路径零次编译（F3-28）；游戏包在正式 Run 里拿不到“哪里能开”。**这是 RUN-03 唯一的硬新增** |
| G3-03 | **入口一加就会被权限门拦下**：driving 已声明 `audio.play.assets`，Runner 支持集没有它 → 越权在**弹确认框之前**即被拒（F3-01、F3-29）。**解法是移除未实现权限，不是放开授权** |
| G3-04 | **固体实体集两套**：driving 走 legacy unversioned 且丢 `mountableHeight`（F3-24） |
| G3-05 | **滑动求解两套**：包内一份、SDK `physics` 面一份语义（F3-25） |
| G3-06 | **单位边界缺失**：驾驶内核在布局单位、公开面在米，中间没有换算层（F3-11、F3-26） |
| G3-07 | **出生凭据与入场授权契约在 app 私有**：第二个游戏无法复用“派生 → 校验 → 确认 → 入场”这条链（F3-27 的 app 侧部分） |
| G3-08 | **宿主面接线未完成**：camera 与语义动作的**宿主实现**只在 PR#81；`runClock` 端口两边都没接（F3-16、F3-17、F3-18） |
| G3-09 | **多层支撑面语义缺失**：现有查询只按平面坐标 + 可选 layerId，多层结构下会吸附到错误层（F3-21、F3-23） |
| G3-10 | **车辆足迹判定在包内**：中心点语义不够，但驾驶内核的既有支撑/越界判定必须保留（F3-25 的包内依赖） |

---

## 3. 目标架构与分层

### 3.1 目标架构

```text
内容层 · 独立游戏包
  Flight          飞行规则、穿环、任务
  Driving         驾驶规则、车辆、比赛
  Mecha           战斗规则、AI、关卡
  Tower Defense   波次、经济、攻防

City Game SDK
  World  Physics  Camera  Input  Clock  Entity  HUD
  Navigation  ← RUN-03 新增（SupportSurface 通用语义）
  Sliding     ← RUN-03 新增（纯几何滑动求解上收）

Living World Engine
  Scene  Terrain  Assets  Surface Index  Collision Index  Motion

Native Host
  授权 · 冻结世界 · 生命周期 · 可信结算
```

以后 Agent 开发新游戏，**不需要重新理解 City 的内部实现**，也不需要自行编写碰撞检测、地形采样、相机系统。

### 3.2 职责边界

| 层 | 负责 | 不负责 |
|---|---|---|
| **SDK 公共面**（`city-game-sdk`） | 版本化合同、权限、支撑面查询合同、碰撞与滑动纯几何、单位薄适配、相机 / 输入 / 时钟契约 | 绑定 Miami 内容、读宿主私有数据、提供玩法规则 |
| **宿主**（Rust + City TS） | 冻结与编译（支撑面编译产物、versioned 实体集）、能力声明与 revision、权限门、注入端口、场景租约 | 实现驾驶玩法、渲染路面语义 |
| **驾驶包**（`games/miami-driving`） | 驾驶玩法规则、车辆参数、VTOL、**支撑与越界判定算法**、出生与安全恢复的算法、玩法专属 HUD | 自建碰撞几何、单位换算、世界查询 |
| **City 产品面**（`apps/agent-city/ui`） | 道路开放图生产与发布、审计链编排与证据仓、审计 UI、Studio 确认流程 | 冒充游戏能力、复制 SDK 几何 |
| **Cinema** | **继续作为 City 通用创作能力演进**，不默认归类为正式游戏 | — |

**判定沿用 RUN-02 §4.2**：每个新增能力先问“第二个游戏（Driving / Tower Defense / Mecha）是否也要用”——要则进 SDK，不则留包或留 City 产品面。

---

## 4. 复用裁决：RUN-02 机制 ↔ 驾驶需求

| RUN-02 机制 | 驾驶要不要 | 处置 | 代价 |
|---|---|---|---|
| 冻结世界（Overlay + 资产下发，RUN-02A） | 要（用户造物要能撞、能看见） | **完全复用**，零新增 | 无 |
| `physics` 米制面（碰撞查询） | 要（撞楼、撞护栏） | **复用**；先切到 versioned 冻结实体集（W3-A） | 消除 legacy 双轨 |
| 滑动求解（TOI + 滑动） | 要（沿墙擦过） | **上收到 SDK surface**（纯几何）；**不扩大 Physics API**（D3-03） | SDK surface 多一块 |
| `camera` 面（follow / release / lookAt） | 要（跟车 + 近裁面） | **完全复用**合同；宿主接线随 PR #81 进入基线 | 无 |
| 净空契约（`cameraClearance`） | 要 | **完全复用**（F3-10） | 无 |
| 语义输入（`throttle/steer/brake/reset`） | 要 | **复用**；`handbrake` 属玩法专属（D3-04） | 无或一处映射 |
| 运行钟 `activeRunMs()` | 要（计时一致） | **复用**；本轮补宿主 `runClock` 注入（W3-F1） | 一处 |
| `terrain.sample` | 要（地形高度） | **完全复用** | 无 |
| 冻结 Overlay 显式 collider 并入实体集 | 要 | **完全复用**（RUN-02 D-15 口径） | 无 |
| **支撑面（区域 / 边界 / 层 / 坡度 / 足迹）** | **Driving 要，Flight 后续要子集** | **新建公共面**（W3-B / W3-C），语义按 SupportSurface 通用化 | SDK 新面 + 宿主编译注入 |
| `storage.game` / `audio.play.assets` | 本轮不要 | **拆出本轮范围**；driving 正式 manifest **移除未实现权限**（W3-F2 / W3-F3） | 无（本轮不阻塞） |
| 结局回执与身份面 | 部分要 | **复用** `code-game.state` 窄面 | 无 |
| 道路审计链 / 开放图发布 | 不要（城市产品能力） | **留 City 产品面**，只共享契约类型 | 边界纪律 |

---

## 5. 合同

### 5.1 支撑面公共合同（SupportSurface）

**动机**：F3-22 / F3-23 / F3-28——`WorldAPIV2.roads()` 只有中心线；区域编译器已在 SDK，但正式 Run 路径零次编译。支撑面不是驾驶专属：Driving（道路、桥梁、坡道、停车场）、Mecha（地面、平台、建筑楼层）、Tower Defense（单位通行、塔位）、Flight（跑道、停机坪、着陆面）都需要它。

**因此合同以通用 SupportSurface 语义命名，用通行模式区分用途；本轮只实现 `vehicle`。**

```ts
/** 通行模式：决定哪一类表面在查询中算“可通行”。本轮只实现 "vehicle"，
 *  其余仅保留词表位，不提前实现。 */
export type TraversalMode = "vehicle" | "pedestrian" | "ground-unit" | "landing";

export interface SurfaceQueryV1 {
  /** 平面坐标（米）。 */
  readonly x: number;
  readonly z: number;
  /** 参考高度（米）：多层结构下从哪个高度开始找支撑面。缺省 = 上一帧支撑面高度。 */
  readonly referenceHeightMeters?: number;
  /** 上一帧的支撑面 ID：用于支撑层连续性判定（防止跳层吸附）。 */
  readonly previousSupportId?: string;
  /** 已知层时直接限定；缺省由参考高度与连续性推导。 */
  readonly layerId?: string;
  /** 通行模式。 */
  readonly mode: TraversalMode;
}

/** 宿主冻结的支撑面。公开单位一律米（RUN-02 D-13 同款裁定）；
 *  内部区域索引保持引擎原生的布局单位，换算只有一层薄适配。 */
export interface SupportSurfaceV1 {
  /** 解析某点的支撑面。 */
  resolve(query: SurfaceQueryV1): SupportSampleV1;
  /** 列出与范围相交的支撑区域（有界、分页）。 */
  regions(query: Readonly<{ x: number; z: number; radiusMeters?: number; limit?: number; mode: TraversalMode }>): readonly SupportRegionV1[];
  /** 足迹采样：给定车身足印，返回其覆盖范围内的支撑面分段。
   *  供游戏包做支撑与越界判定；**判定规则留在游戏包，公共面只提供数据**。 */
  footprint(query: FootprintQueryV1): readonly SupportSegmentV1[];
}

export type SupportSampleV1 =
  | Readonly<{
      status: "supported";
      supportId: string;
      layerId: string;
      heightMeters: number;       // 米
      slopeRadians: number;       // 弧度
      normal: Vec3V1;             // 无量纲单位向量
      /** 与 previousSupportId 是否同一支撑层连续。 */
      continuous: boolean;
      /** 相对参考高度的变化（米）；超出规则允许值时该支撑面不被接受。 */
      heightDeltaMeters: number;
    }>
  /** 不可通行 / 未解析：游戏必须 fail-closed，不得当成“平地可开”。 */
  | Readonly<{ status: "unsupported" | "unresolved"; reason: string }>;
```

**规则**：

1. **几何单源**：区域编译与规则仍在 `packages/city-game-sdk/src/surface/surfaceRegions.ts`（规则版本 4），**复用已有 `SurfaceIndex` 与支撑面算法，不新建支撑面系统**（评审第 3 条）。宿主只提供输入（`CompiledCitySurface`）。
2. **通行模式只实现一种**：本轮 `vehicle` 生效；`pedestrian` / `ground-unit` / `landing` 属词表位，查询时显式返回 `unsupported`，**不得**退化为按 vehicle 放行。
3. **多层连续性**：跨层必须经 portal；`referenceHeightMeters` + `previousSupportId` + `layerId` 共同决定候选层；超出规则允许的高度变化即不接受该支撑面，**禁止静默吸附到别的层**。
4. **足迹而非中心点**：公共面提供 `footprint` 采样；**驾驶内核既有的支撑 / 越界判定行为保留**（`surfaceFootprint.ts` 的 `footprintSupport` / `validateMotion`），不得为了接口简洁牺牲既有驾驶体验。
5. **查询式而非整图下发**：不暴露全城支撑拓扑，只提供有界查询（RUN-02 R-5 同款理由）。
6. **不可用即显式**：编译失败（预算 / 非法输入）→ 整个面显式不可用；`unresolved` 不得被当成 `supported` 或“没有障碍”。
7. **同一次捕获**：宿主复用 prepare 阶段租约的冻结静态世界，绝不二次 acquire（RUN-02 C-13 同款纪律）。

### 5.2 能力声明与编译结果绑定

**能力不得因为“代码支持”而自动声明**。正确链路：

```text
冻结世界 + Overlay
  → 编译 Support Surface（复用 SDK 区域编译器）
  → 校验预算 / 版本 / 数据完整性
  → 生成 surfaceRevision
  → （仅成功时）声明 navigation.surface 可用
  → 注入游戏 Context
```

- 编译失败、超预算或数据损坏 → **不声明该能力**，并向游戏侧显式不可用；不得“先声明再失败”。
- `surfaceRevision` 与冻结世界身份绑定（`cityRevision` + `snapshotDigest` + 实体集 revision），避免 Driving 使用与渲染场景不一致的支撑面。
- 快照能力集当前 7 项（F3-20），`navigation.surface` 只在编译成功时出现。

### 5.3 碰撞面复用与滑动求解

- 驾驶**不再**自建实体集：停用 `cityCollisionIndex` 的 legacy 路径，改消费 RUN-02 的 versioned 冻结实体集（W3-A）。**`mountableHeight` 必须透传**（F3-24 的引擎侧注释就是这条的理由）。
- 滑动求解上收到 `city-game-sdk/src/surface/`：它是载具无关纯几何（只吃 `Solid[]` + 车身半长）。**不扩大 `PhysicsAPIV1` 的公开形状**（D3-03）；游戏包通过 SDK surface 实现调用，**不得**保留第二套滑动实现。
- 驾驶专属保留：`carBody`、`DRIVING_FOOTPRINT` / `GAMEPLAY_COLLISION_INSET`、坡度与侧倾、VTOL 物理、玩法规则、支撑与越界判定。

### 5.4 相机 / 输入 / 时钟

- **相机**：`context.camera` 合同已在 SDK（F3-16），宿主接线随 PR #81 进入基线。驾驶用 `follow(entityId, { mode: "chase" })` 显式跟随，`onDispose` 里 `release()`；**不得直接操纵 THREE.Camera**。
- **输入**：`throttle`（W+ / S−）/ `steer`（D / A，方向键）/ `brake`（空格）/ `reset`（R）在宿主表（F3-17）。`handbrake` 属**玩法专属动作**：保留在游戏包（读原始键码，`actions()` 仍可读），但**支持未来宿主自定义映射**（D3-04）。
- **时钟**（W3-F1）：补宿主 `runClock` 注入，使 `activeRunMs()` 由宿主策略决定暂停 / 挂起语义，而不是墙钟推导；驾驶计时与飞行同一口径。

### 5.5 单位与时间契约

| 维度 | 契约 |
|---|---|
| 长度（位置、高度、距离、半长半宽半高） | SDK 公开面一律**米**；索引 / 区域内部保持**布局单位**（1 单位 = 2 米，`scale.ts` 单源）；两者之间只有一层薄适配 |
| 角度（朝向、俯仰、横滚、坡度） | **弧度** |
| 法线 | **无量纲单位向量**（不是米、不是布局单位） |
| 模拟时间 | 固定步 `context.clock.fixedDtSeconds` |
| 运行时间 | `context.clock.activeRunMs()`；`nowMs()` 不得参与胜负判定 |
| 驾驶内部 | 驾驶内核继续用布局单位（GR-04 基线钉死，**不改内核**）；**调用公开面之前折算一次**（`m()` / `toMeters()` 在 IEEE754 双精度下精确无损） |

**新增约束（C3-01）**：driving 包必须新增与 `games/miami-flight/src/units.ts` 同形的边界换算文件，**只允许一个**换算入口；包内其余位置不得出现比例常量。

### 5.6 权限与能力面

| 权限 | 用途 | 现状 | 本轮处置 |
|---|---|---|---|
| `navigation.query` | 读支撑面 | 词表已有（F3-19），Runner 支持集无 | **先实现后放开**：面落地 → Rust 支持集放行 → 确认框补人话说明 |
| `surface.read` | 备选名 | 词表已有，未接线 | **不接线、暂不废弃**（D3-05） |
| `audio.play.assets` | 音效 | 词表有，Runner 支持集无；宿主无音频端口 | **本轮不做**：W3-F3 延后（P2）；**driving 正式 manifest 移除该权限**（D3-06） |
| `storage.game` | 成绩档案 | 词表有，Runner 支持集无 | **本轮不做**：W3-F2 独立任务（P1）；manifest 移除该权限 |
| `entities.write.owned` | 驾驶写自有实体 | Flight 已用 | driving 按实际需求**最小授权**（D3-07），不照搬 Flight 的 16 |

**原则不变**（RUN-01 §5.2 步 3c）：声明了未实现的权限 → 弹确认框之前以 `game_permission_unsupported` 拒绝。**先实现、后放开**；本轮选择“**移除未实现的权限**”而不是“扩大 Runner 授权范围”。

---

## 6. 工作包与路线

### 6.1 工作包

| 工作包 | 内容 | 前置 | 验收目标 |
|---|---|---|---|
| **W3-A** | **固体路径单一化**：停用 legacy `buildCollisionIndex` 路径，改消费 versioned 冻结实体集；`mountableHeight` 全链透传；**保留 GR-04 行为基线** | RUN-02 W-C | 同一建筑在 Flight 与 Driving 命中**同一 obstacleId**；桥头台阶仍可越；GR-04 基线不破 |
| **W3-B** | **支撑面 SDK 面**：`SupportSurfaceV1` 合同 + 米制薄适配 + 有界查询 + 足迹采样 + 显式不可用；权限门复用 `navigation.query` | W3-A | 合同只给米制 / 弧度 / 无量纲法线；`unresolved` 不被当 `supported`；不暴露全城拓扑 |
| **W3-C** | **宿主支撑面注入**：正式 Run 路径编译支撑面（复用 SDK 编译器 + 引擎输入）；**能力声明绑定编译结果** + `surfaceRevision` 关联冻结世界身份；冻结时机晚于 Overlay 挂载 | W3-B | Runner 里的驾驶能开；编译失败**不声明能力**；世界身份不一致时显式拒绝 |
| **W3-D** | **滑动求解上收**：纯几何滑动求解入 SDK surface；**不扩大 Physics API**；包内不保留第二套 | W3-A | 同一碰撞序列在 SDK 与游戏包命中同一结果；GR-04 基线不破 |
| **W3-E** | **单位边界**：driving 新增唯一边界换算文件；公开面调用前折算一次 | W3-B | 包内除该文件外零比例常量；米制查询与索引空间命中同一 id |
| **W3-F1** | **Host Run Clock**（P0，本轮强制） | W3-B | `activeRunMs()` 由宿主策略决定；暂停 / 挂起语义与 Flight 一致 |
| **W3-F2** | **Storage**（P1，独立任务，本轮不阻塞） | — | 本轮**不做**；driving manifest 移除 `storage.game` |
| **W3-F3** | **Audio**（P2，延后） | — | 本轮**不做**；driving manifest 移除 `audio.play.assets` |
| **W3-G** | **Driving 正式入口**：`driving-run` 具名导出 + manifest 条目 + 权限对齐 + `maxEntities` 最小授权 + sealed 重生成 | W3-C / W3-E / W3-F1 | `pickLaunchEntry` 选得到；启动 → 驾驶 → 抵达目标 → 结算 → 退出闭环 |
| **W3-H** | **归属固化**：**只上收通用入场凭据合同**；道路审计链、开放图发布、出生点派生算法留 City 产品层；`@oh-agent/city-sdk` 依赖补齐 | W3-G | SDK 里没有城市产品规则；第二个游戏可复用“入场授权凭据”契约 |

### 6.2 阶段路线与工期（收窄范围后的工程估算）

| 阶段 | 内容 | 估算 |
|---|---|---|
| **RUN-03.0 · 前置收口** | 合入 #81、Flight 真机验收、锁定 baseline、SPEC v1.0 回填 | 前置（不在估算内） |
| **RUN-03.1 · 公共几何能力** | W3-A / W3-D / W3-E：碰撞单源、滑动求解、单位边界 | 1–2 天 |
| **RUN-03.2 · Navigation** | W3-B / W3-C：支撑面合同、冻结编译、能力声明与权限注入 | 2–3 天 |
| **RUN-03.3 · Driving 正式入口** | W3-F1 / W3-G：时钟、车辆、输入、相机、HUD、结算 | 1–2 天 |
| **RUN-03.4 · 真机验收** | 桥梁、坡道、碰撞、越界、抵达目标、退出 + Flight 回归 | 1–2 天 |
| **RUN-03.5 · 架构收口** | 依赖检查、契约固化、封存构建与开发文档 | 0.5–1 天 |

**预计 RUN-02 验收完成后，RUN-03 需约 6–10 个有效开发日。** 该估算不包含未知的跨平台故障，也不含 RUN-03.0 的前置收口。

### 6.3 实施约束

| # | 约束 | 依据 |
|---|---|---|
| C3-01 | **单位**：位置与高度用**米**；角度用**弧度**；法线为**无量纲单位向量**；内部索引保持布局单位，换算只有一层薄适配；比例只取 `scale.ts` 单源 | 评审第 10 条；RUN-02 D-13 / C-1…C-3 |
| C3-02 | **通行模式只实现 `vehicle`**：其余模式显式 `unsupported`，不得按 vehicle 放行 | 评审第 2 条 |
| C3-03 | **复用已有算法**：支撑面走既有 `SurfaceIndex` 与区域规则，**不新建道路吸附系统** | 评审第 3 条；F3-07、F3-23 |
| C3-04 | **多层连续性**：跨层必须经 portal；候选层由参考高度 + 上一帧支撑面 ID + 层共同决定；超出允许高度变化即不接受 | 评审第 3 条 |
| C3-05 | **禁止静默吸附**：无法判定层时返回 `unsupported` / `unresolved`，不得就近选一层 | 评审第 3 条 |
| C3-06 | **足迹语义**：公共面提供足迹采样数据；**判定规则留在驾驶内核**，既有支撑 / 越界行为不得退化 | 评审第 4 条 |
| C3-07 | **能力声明绑定编译结果**：编译失败 / 超预算 / 数据损坏 → 不声明 `navigation.surface` | 评审第 4 条 |
| C3-08 | **surfaceRevision 关联冻结世界身份**：`cityRevision` + `snapshotDigest` + 实体集 revision | 评审第 4 条 |
| C3-09 | **不暴露全城拓扑**：只提供有界查询 | RUN-02 R-5 |
| C3-10 | **冻结时机晚于 Overlay 挂载**；运行期 Overlay 变更 → 该面显式不可用 | RUN-02 C-6 / C-14 |
| C3-11 | **同一次捕获**：复用 prepare 阶段租约的冻结静态世界，绝不二次 acquire | RUN-02 C-13 |
| C3-12 | **单位边界唯一入口**：driving 包内只允许一个换算文件 | F3-26 |
| C3-13 | **滑动求解单源且不扩 Physics API**：只上收纯几何实现 | 评审第 6 条；D3-03 |
| C3-14 | **实体集单源**：`mountableHeight` 全链透传，legacy / versioned 双轨消除 | 评审第 5 条；F3-24 |
| C3-15 | **GR-04 行为基线不破**：内核不改；W3-A / W3-D 改动须跑既有 digest 基线 | 评审第 5 条 |
| C3-16 | **归属边界**：只上收入场凭据合同；审计链、开放图发布、出生派生留 City 产品层 | 评审第 9 条 |

---

## 7. 不变量与竞态

| # | 不变量 |
|---|---|
| I3-01 | **RUN-02 不退化**：Flight 正式入口、Preview 路径、授权 / 释放语义、GR-04 digest 基线、RUN-01 确认框语义全部保持 |
| I3-02 | **实体集单源**：驾驶与飞行命中**同一** versioned 冻结实体集；同一 obstacleId |
| I3-03 | **`mountableHeight` 全链透传**：任一环丢弃即视为缺陷 |
| I3-04 | **单位显式且唯一**：公开面米 / 弧度 / 无量纲法线；内部布局单位；driving 包内零硬编码比例 |
| I3-05 | **不可用即显式**：支撑面 / 碰撞面不可用时显式不可用，**不得**退化为“没有障碍”或“到处都能开” |
| I3-06 | **`unresolved` 不得当成功**：碰撞与支撑面同款 |
| I3-07 | **相机由 Host 拥有**：游戏只能请求跟随与受限注视；Run 结束时相机必然归还 |
| I3-08 | **任务计时只经 `activeRunMs()`**；`nowMs()` 不参与胜负判定 |
| I3-09 | **权限先实现后放开**：声明了未实现权限的包在确认框之前被拒；本轮不声明未实现权限 |
| I3-10 | **原始键码兼容**：既有 `flightInputFrom` 与驾驶既有键位行为不破 |
| I3-11 | **玩法规则不入 SDK**：驾驶规则、审计判定、道路开放策略不进公共合同 |
| I3-12 | **冻结世界绑定 Run**：驾驶消费的世界必须与 Run 绑定的同一 cityRevision 的已提交内容；损坏即 fail-closed |
| I3-13 | **验收叠层默认关闭**：`OH_AGENT_ACCEPTANCE` 未置 `1` 时页面行为逐位不变 |
| I3-14 | **支撑层连续性**：跨层必须经 portal；禁止静默吸附到错误层 |
| I3-15 | **能力声明绑定编译结果**：编译失败不得声明能力可用 |
| I3-16 | **surfaceRevision 与冻结世界身份绑定**：支撑面与渲染场景必须同源 |
| I3-17 | **足迹判定留在内核**：公共面只提供数据；既有驾驶支撑 / 越界行为不得因接口简化而退化 |
| I3-18 | **本轮范围封口**：不含 VehicleProfile、storage、audio；不含 Alpha 发布依赖 |

---

## 8. 实现清单

### 8.1 TypeScript

| 文件 | 改动 | 工作包 | 本轮 |
|---|---|---|---|
| `packages/city-game-sdk/src/api/types.ts`（或新建 `support.ts`） | `SupportSurfaceV1` / `SurfaceQueryV1` / `SupportSampleV1` / `SupportRegionV1` / `SupportSegmentV1` / `FootprintQueryV1` / `TraversalMode` | W3-B | ✅ |
| `packages/city-game-sdk/src/api/v2.ts` | `GameContextV2` 加 `support?`（可选；宿主未注入即缺席，游戏必须 feature-detect） | W3-B | ✅ |
| `packages/city-game-sdk/src/surface/metersSupportAdapter.ts`（新） | 米制薄适配（与 `metersAdapter.ts` 同构：薄层、不重建几何、不硬编码比例） | W3-B | ✅ |
| `packages/city-game-sdk/src/surface/slidingContact.ts`（新） | 纯几何滑动求解上收（**不改 `PhysicsAPIV1`**） | W3-D | ✅ |
| `packages/city-game-sdk/src/host/codeGameHostV2.ts` | 加 `support?: SupportProviderV1` 端口；权限门复用 `navigation.query` | W3-B | ✅ |
| `packages/city-game-sdk/src/host/codeGameHost.ts` | 装配 `createSupportApi`（每次查询重查权限） | W3-B | ✅ |
| `apps/agent-city/ui/src/game/codeGameHost/runSupport.ts`（新） | 正式 Run 的支撑面装配：同一次捕获 → 编译 → 校验 → 生成 `surfaceRevision` → 成功才声明能力 → 注入；失败即显式不可用（纪律照 `runPhysics.ts`） | W3-C | ✅ |
| `apps/agent-city/ui/src/game/codeGameHost/codeGameSessionV2.ts` | 注入 `support` / `runClock` | W3-C / W3-F1 | ✅ |
| `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts` | 快照能力集**按编译结果**补 `navigation.surface`（不是无条件加） | W3-C | ✅ |
| `apps/agent-city/ui/src/game/driving/spawnPoints.ts` + `SpawnConfirmation.ts` | 只保留**算法**；签发的“入场授权凭据”改走公共契约 | W3-H | ✅ |
| `games/miami-driving/src/driving/citySolids.ts` | 停用 legacy `buildCollisionIndex` 路径，改消费宿主注入的 versioned 实体集 | W3-A | ✅ |
| `games/miami-driving/src/driving/DrivingCollisionSolver.ts` | 滑动求解改为消费 SDK surface 实现，保留薄封装 | W3-D | ✅ |
| `games/miami-driving/src/driving/surfaceFootprint.ts` | 改为消费公共支撑面数据；**判定规则与既有行为保留** | W3-B / W3-C | ✅ |
| `games/miami-driving/src/units.ts`（新） | 米↔布局单位边界换算（与 Flight 同形，唯一入口） | W3-E | ✅ |
| `games/miami-driving/src/run.ts`（新） | `driving-run` 具名导出：读支撑面与碰撞面、显式跟随相机、`activeRunMs()` 计时、HUD、`finish` | W3-G | ✅ |
| `games/miami-driving/src/index.ts` | 保留 preview 壳（诚实收束），新增正式入口导出 | W3-G | ✅ |
| `games/miami-driving/game.manifest.json` | 加 `driving-run`；`requiredCapabilities` 加 `navigation.surface`；**移除 `audio.play.assets`**（未实现）；`maxEntities` 最小授权 | W3-G | ✅ |
| `games/miami-driving/package.json` | 补 `@oh-agent/city-sdk` 依赖（F3-27） | W3-H | ✅ |
| 宿主 storage 端口 / 音频端口 / 成绩档案 | — | W3-F2 / W3-F3 | ❌ 本轮不做 |
| `VehicleProfileV1` → 正式入口、VTOL preset | — | RUN-02 W-H | ❌ 延后 |

### 8.2 Rust

| 文件 | 改动 | 工作包 | 本轮 |
|---|---|---|---|
| `apps/desktop/src-tauri/src/city_run_window.rs` | `SUPPORTED_RUN_PERMISSIONS` **+1**（`navigation.query`），且**只在支撑面落地后**放行；`storage.game` / `audio.play.assets` 本轮不动 | W3-C | ✅ |
| `apps/desktop/src-tauri/src/run_confirm_dialog.rs` | 为新放行权限补人话说明（审批清单必须显式列出） | W3-C | ✅ |
| `apps/desktop/src-tauri/src/city_runtime.rs` | Host 结算拒绝路径的显式判定（与 RUN-02 降级判定同规则，不扩大授权） | W3-C | ✅ |

### 8.3 打包与 sealed

- `scripts/build-builtin-games-registry.mjs` / `seal-builtin-games.mjs`：manifest 变更后必须**重生成 sealed 产物**（F3-04）。
- `apps/agent-city/ui/src/game/runtime/builtin-games.json`：同步后需包含 `driving-run` 条目与新能力声明。

---

## 9. 验收

| # | 项 | 口径 |
|---|---|---|
| A3-01 | 入口可达 | 宿主选得到 `driving-run`；preview 仍能装但仍被 `pickLaunchEntry` 排除 |
| A3-02 | 权限门 | 声明未实现权限的包**在确认框之前**被拒；`navigation.query` 有对应人话说明 |
| A3-03 | 支撑面可用 | 驾驶在 Runner 里能开到真实路面；`unresolved` 路径 fail-closed |
| A3-04 | 实体集一致 + GR-04 | 同一建筑在 Flight 与 Driving 命中同一 obstacleId；GR-04 digest 基线不破 |
| A3-05 | 单位自洽 | 驾驶包内除边界文件外零比例常量；米制查询命中同一 id |
| A3-06 | 相机归还 | Run 结束 / 窗口关闭后相机必然归还，City 主窗口视角恢复 |
| A3-07 | 计时一致 | 慢帧 / 暂停下计时与宿主一致（`activeRunMs`） |
| A3-08 | 越界 fail-closed | 开出可行驶区域 → 显式失败，不“贴着走” |
| A3-09 | 结局落库 | 成功 / 失败 / 超时 / 撤销四类结局落 `city_game_run_outcomes`，带世界指纹 |
| A3-10 | 不退化 | RUN-02 的 Flight 全部回归 + RUN-01 确认框回归 |
| A3-11 | 真机 | 同一构建完成 City → 启动驾驶 → 开 → 撞 → 出界 → 结束 → 回到 City；证据入账本 |
| A3-12 | sealed 一致 | sealed 产物含 `driving-run`，digest 与源 manifest 一致 |
| **A3-13** | **高架桥 / 隧道** | 高架桥面与地面同时存在时，车辆按参考高度命中正确层；隧道段不误吸附到桥面 |
| **A3-14** | **多层支撑面** | 匝道 / 上下层交叉处不出现跳层吸附；跨层只能经 portal |
| **A3-15** | **车辆部分越界** | 中心点在路内、车身已越界时判为越界（足迹语义生效），不靠中心点放行 |
| **A3-16** | **支撑面编译失败** | 编译超预算 / 数据损坏 → 能力**不声明**、面显式不可用、启动前给出可读原因 |
| **A3-17** | **世界身份不一致** | `surfaceRevision` 与冻结世界身份不匹配 → 显式拒绝，不使用过期支撑面 |
| **A3-18** | **Host 结算拒绝** | Host 拒绝结算（身份不符 / 降级 / 撤销）时，面板与回执按既定规则呈现，不记为 win |
| **A3-19** | **真人成功抵达目标** | **真人**在 Runner 里完成一次“启动 → 驾驶 → 抵达目标 → 结算成功 → 退出”闭环；不得仅用碰撞 / 越界 / 失败退出来证明可玩 |
| A3-20 | 契约固化 | SDK 合同与权限词表一致性检查通过；依赖边界无反向引用 |

**未承诺**：跨平台真机（RUN-01 #77 跟踪）；Mecha / Cinema 接入正式 Run 通路；第三方代码沙箱（Runner 仍是同 Realm）。

---

## 10. 提交序列与检查

### 10.1 提交序列

| # | 提交 | 内容 |
|---|---|---|
| A3-1 | 本 SPEC v1.0 | 架构评审后定稿（**本轮唯一交付**） |
| A3-2 | W3-A | 固体路径单一化 + `mountableHeight` 透传 + GR-04 守门 |
| A3-3 | W3-D | 滑动求解上收（不改 Physics API） |
| A3-4 | W3-E | 单位边界 |
| A3-5 | W3-B | 支撑面 SDK 面（合同 + 米制适配 + 权限门） |
| A3-6 | W3-C | 宿主支撑面注入 + 能力声明绑定 + surfaceRevision |
| A3-7 | W3-F1 | Host Run Clock |
| A3-8 | W3-G | 正式入口 + manifest（移除未实现权限）+ sealed 重生成 |
| A3-9 | W3-H | 入场凭据合同上收 + 依赖补齐 + SPEC 回填 |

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

## 11. 决策点（2026-12-11 架构评审已裁定）

| # | 决策 | 裁定 | 理由与代价 |
|---|---|---|---|
| D3-01 | 支撑面公开形状 | **窄面，补充多层与足迹语义**（§5.1） | 宽面等于把全城拓扑交给游戏；窄面 + 足迹 + 多层已够本轮验证 |
| D3-02 | 权限命名 | **复用 `navigation.query`** | 词表已有且已映射能力，不新造权限 |
| D3-03 | 滑动求解 | **上收 SDK surface，不扩大 Physics API** | 公开面每加一个方法都是攻击面与兼容负担 |
| D3-04 | `handbrake` | **保留游戏专属动作，支持未来自定义映射** | 纯玩法概念，不进宿主默认表 |
| D3-05 | `surface.read` | **暂时保留，不接线** | 废弃属 SDK 合同变更，另立 |
| D3-06 | 音频 | **摘除未实现权限，延后**（W3-F3，P2） | 移除未实现权限比扩大 Runner 授权范围更合理 |
| D3-07 | `maxEntities` | **按实际需求最小授权**，不照搬 Flight 的 16 | 上限影响实体开销与授权说明 |
| D3-08 | VehicleProfile | **延后**，待 Flight 与 Driving 两个消费者验收完成后再抽象 | 先验证真实共同需求，再抽象；本轮不作为完成条件 |
| D3-09 | 道路审计链 | **保留 City 产品层** | 城市产品能力不是玩法 |
| D3-10 | 出生凭据 | **仅上收通用合同，不搬迁派生算法** | 第二个游戏复用入场链，但不接管城市道路发布策略 |

---

## 12. 已知缺口与后续队列

| 项 | 内容 | 归属 |
|---|---|---|
| **VehicleProfileV1 / 声明式载具** | 飞机制造与车制造统一参数化；VTOL preset | 延后（D3-08），待两消费者验收完成 |
| **Storage / 成绩档案** | 宿主 storage 端口 + 作用域语义 + `storage.game` 放行 | W3-F2（P1），独立任务 |
| **Audio** | 宿主音频端口 + `audio.play.assets` 放行 | W3-F3（P2），延后 |
| 道路开放图与审计的宿主面 | 生产最终护栏 / 关闭边界、最终重放证据生产者、密封发布 | City 产品面（RUN-02 引用的 S3 未闭合项） |
| 其余通行模式 | `pedestrian` / `ground-unit` / `landing` | 词表已留位，按真实消费者再实现 |
| Mecha / Cinema 接入同一 Runner 通路 | Mecha 是正式游戏候选；**Cinema 继续按 City 通用创作能力演进** | 后续 |
| 塔防 / 战棋的空间查询 | 复用 `world.volumes` + `physics` + 本轮 `support` | 后续 |
| 玩家自制 GLB 的完整下载与预算 | RUN-02 §12 遗留 | 宿主面（后续） |
| 通用 raycast / mesh 碰撞 | 本轮不提供（RUN-02 C-8 同款） | 若确有需求另立 SPEC |
| 第三方代码沙箱 | Runner 仍是同 Realm | 后续（RUN-01 §5.6 已声明） |
| 边沿事件 `onAction` 与手柄映射 | RUN-02 W-F 未接线项 | 后续 |

---

## 13. 风险

| # | 风险 | 应对 |
|---|---|---|
| R3-01 | **基线漂移**：RUN-02 未合入 dev，事实可能随合入变化（F3-29） | 门禁 GATE-4 锁 baseline 后重新核对 §2.1 provenance 列并回填 |
| R3-02 | **多层歧义**：立交、隧道、匝道并存时吸附到错误层 | 参考高度 + 上一帧支撑面 + portal + 高度变化上限；A3-13/A3-14 |
| R3-03 | **足迹判定退化**：公共面简化导致中心点放行 | 公共面只给数据、判定留在内核；A3-15 + 既有驾驶回归 |
| R3-04 | **能力误声明**：代码支持就宣称可用 | 能力声明绑定编译结果；A3-16/A3-17 |
| R3-05 | 支撑面编译在真实城市上超预算 → 整面不可用 | 预算与 `unresolved` 语义已有；真机记录覆盖率 |
| R3-06 | 单位混用导致碰撞盒差 2 倍 | I3-04 + 米制 / 索引空间互验（RUN-02 C-10 同款） |
| R3-07 | 换实体集路径改坏驾驶手感或桥头通行 | W3-A 独立成 PR + GR-04 守门 + `mountableHeight` 专项断言 |
| R3-08 | 权限一次放开过多，用户被要求批准未实现能力 | I3-09；本轮只放开已实现的 `navigation.query` |
| R3-09 | driving 入口加了但跑不起来 | 验收走真机闭环，A3-19 是硬项 |
| R3-10 | sealed 产物未重生成 → 改了等于没改 | A3-12；改 manifest 必须连带 reseal |
| R3-11 | 审计链被误搬进 SDK | C3-16 + I3-11；SPEC 回填时复核 |
| R3-12 | **范围再度膨胀**（W3-F2/F3、W-H 被顺手拉进来） | I3-18；本轮范围封口，F2/F3 独立立项 |
| R3-13 | 与用户工作树中的未提交改动冲突 | 实施前重新比较 HEAD；不把未提交改动混入本轮 PR |

---

## 14. 验收状态与下一步

> **本文是 v1.0 架构评审定稿。本轮只提交规格修订，不开始实现。**

- 已完成：对 `feat/run02-closeout@452be88e` 与 `origin/dev@78a90cbf` 的**静态**事实核验（§2.1，29 条带位置的事实 + provenance 标注）、缺口推导（§2.2，10 条）、目标架构与分层（§3）、复用裁决（§4）、合同（§5）、工作包与路线（§6）、不变量（§7）、实现清单（§8）、验收（§9）、决策裁定（§11）、风险（§13）。
- 已裁定：D3-01…D3-10（2026-12-11 架构评审）。
- **未完成**：门禁 GATE-1…GATE-4；W3-A…W3-H 的实现；真机验收。
- **下一步**：① 合入 PR #81 → ② Flight 真机通关验收 → ③ 锁定 baseline commit 并回填本文 §0 与 §2.1 provenance → ④ 按 §6.2 路线启动 RUN-03.1。
- **发布定位**：RUN-03 **不阻塞首次 Alpha 发布**。产品发布主线仍是 RUN-02 → W00 → W06 / COMM-02 → Alpha；RUN-03 属平台演进主线，可在独立分支并行推进。
