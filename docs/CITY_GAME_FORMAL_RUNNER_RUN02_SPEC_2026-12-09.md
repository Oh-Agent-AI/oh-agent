# City Game 正式玩法第二阶段（RUN-02）实施 SPEC

> 版本：v0.5（草案）· 2026-12-11（相对 v0.4 新增 §16 并回填状态；F-xx / D-x 裁定与口径未改）
> 状态：**实施规格草案。W-A 已由 RUN-02A（PR #80）落地；D-13、D-15 已裁定；W-B / W-C / W-D / W-E / W-F 已实现（W-G / W-H 未开始）；实现记录见 §15（第一轮收口）与 §16（第二轮收口：宿主原子结算 + 结构化回执 + 前端按回执展示），真机验收待做（§9）。**
> 基线：`dev@7ee25948`（Merge PR #80 `feat/run02a-runner-world-snapshot`）。本文"已核事实"是对该 commit 的静态代码核查；本轮（分支 `feat/run02-closeout`）的代码改动与已执行测试记录在 §15 与 §16，**真机验收未做**。
> 关联：[RUN-01 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN01_SPEC_2026-12-06.md)、[RUN-01 验收记录](RUN01_ACCEPTANCE_RECORD_2026-12-09.md)、[解耦执行 SPEC](CITY_GAME_DECOUPLING_EXECUTION_SPEC_2026-12-05.md)、[预置桥 RUN-01b SPEC](CITY_GAME_PRESET_BRIDGE_RUN01B_SPEC_2026-12-06.md)、[RUN-03 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN03_SPEC_2026-12-10.md)。
> 范围：RUN-01 交付的是"玩家入口 → 原生确认 → 冻结字节 → 隔离 Runner → 释放"的授权链。RUN-02 交付的是**Flight 在该 Runner 里真的可玩**：真实世界、真实碰撞、真实通关、可信成绩，并把过程中被证明通用的能力沉淀进 SDK。

---

## 1. 目标与完成定义

RUN-02 完成需同时满足：

1. **Flight 在正式 Runner 中可玩**：`flight-run` 入口不是改名壳。玩家在 Runner 窗口里操纵飞机穿过真实 City 里的障碍赛道，飞机会撞楼、会在低空触地失败、能在限定时间内完成穿环通关。
2. **真实世界**：Runner 消费与 Run 绑定的同一 City revision 的**已提交世界快照、Scene Overlay 与资产引用**（RUN-01 SPEC v1.1 §13 P0-4）。**读取与挂载已由 RUN-02A 落地**（F-37…F-42）；仍未闭合的是"可撞"与"可查"——Overlay 实体进入 3D 场景，但**不进碰撞实体集、也不进 `WorldAPIV2.objects()`**（F-41、G-02）。
3. **真实碰撞**：建筑、桥梁、地标、地形对飞机产生正确碰撞。碰撞判定来自**冻结的确定性固体编译器**输出，不是游戏内的近似几何。
4. **可信结束**：一次运行结束（成功/失败/超时/撤销）产生 Host 侧可核对的运行回执，含结局、结束原因、运行时间与世界指纹。**Host 记录"成功"不等于玩家真的通关**——高可信结论需要可复算的规则证据（§5.5）。
5. **通用能力沉淀**：本轮为 Flight 新增的每一个能力，先问"第二个游戏（Driving / Tower Defense / Mecha）是否也要用"，是则进 SDK，不是则留在游戏包。分层原则见 §4。
6. **既有行为不退化**：物理内核逐位等价（GR-04 基线）、Preview 路径行为不变、RUN-01 的授权与释放语义不变。

"窗口打开了""Run 行变 active""构建成功"都不等于可玩（同 RUN-01 §1）。

## 2. 已核事实与缺口

### 2.1 事实表

#### A. 正式入口现状

| # | 事实 | 位置 |
|---|---|---|
| F-01 | `game.manifest.json` 已含两个入口：`flight-preview`（`export:"default"`）与 `flight-run`（`export:"flightRun"`，`presentation:["exclusive"]`）。`flight-run` 是**具名导出**——`resolveEntryExport` 只认 claim 里的 `entryExport`，不回退 default（回退会把 preview 壳冒充正式入口）。 | `games/miami-flight/game.manifest.json`（`entries`）；`apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts:65-71` |
| F-02 | manifest 声明的权限是 `world.read` / `entities.write.owned` / `input.read` / `ui.hud`——**四项全在 Runner 支持集内**，不再声明 `storage.game`。RUN-01 F-16"声明了未实现权限"在 Flight 上已解决。 | `games/miami-flight/game.manifest.json`（`permissions`）；`apps/desktop/src-tauri/src/city_run_window.rs:33` |
| F-03 | 正式入口自述其限制：**无建筑障碍碰撞、无电影级相机、gate 是占位圆环、地面撞击即失败、任务倒计时走 wall clock**。 | `games/miami-flight/src/run.ts:10-12` |
| F-04 | 相机跟随对象由"首个被 spawn 的 owned entity"隐式决定——代码里显式先 spawn 飞机以避免跟随 gate 0 时飞机在屏幕外。 | `games/miami-flight/src/run.ts:49-53` |
| F-05 | 每 tick 只写 `rotation: [0, -state.heading, 0]`，即**只有偏航，没有俯仰与滚转**。 | `games/miami-flight/src/run.ts:78` |
| F-06 | 任务时钟用 `performance.now()`（游戏进程自己的墙钟），不经 Host。 | `games/miami-flight/src/run.ts:68` |
| F-07 | 赛道是绕 anchor 质心的**确定性环形**，注释明写"deliberately does not read building obstacles"，并预留了"以后用 obstacle-aware 赛道生成器替换 `buildTrialCourse`"的接缝。 | `games/miami-flight/src/trial.ts:7-10`、`:89-90` |
| F-08 | 地面判定是常量 `groundHitY = params.planeRadius * 0.5`——与真实地形无关。 | `games/miami-flight/src/trial.ts:167`、`:193` |

#### B. SDK 已有能力（提案把其中多项误判为"缺失"）

| # | 事实 | 位置 |
|---|---|---|
| F-09 | `GameContextV2` = `Omit<GameContextV1, "world" | "onDispose">` + 自身新增，成员全集是：`entities` / `events` / `input` / `ui` / `audio` / `clock` / `random` / `onFixedUpdate` / `finish`（继承）+ `world` / `signal` / `onStart` / `onDispose` / `launch?` / `dialogue?` / `storage?` / `cityTime?` / `story?` / `actors?` / `onAppearanceChanged?`。**没有 `physics`，也没有 `camera`。** | `packages/city-game-sdk/src/api/v2.ts`（`GameContextV2`） |
| F-10 | `EntityPatchV1` 已含 `rotation?: Vec3V1`——**俯仰与滚转今天就能表达**，只是正式入口没写。 | `packages/city-game-sdk/src/api/types.ts`（`EntityPatchV1`） |
| F-11 | `InputAPIV1.actions()` 返回 `Readonly<Record<string, number \| boolean>>`——模拟量数值已经能表达，缺的是语义动作名与按下/释放边沿。 | `packages/city-game-sdk/src/api/types.ts`（`InputAPIV1`） |
| F-12 | `ClockAPIV1` 有 `fixedDtSeconds`（权威定步）与 `nowMs()`，但 `nowMs` 的注释是"**诊断专用，不可用于胜负判定**"。 | `packages/city-game-sdk/src/api/types.ts`（`ClockAPIV1`） |
| F-13 | `GameEventMapV1` 已含 `"zone.entered"`；但 V2 代码游戏路径里**没有生产发射点**（host 只有 `emit` 方法定义与 `subscribe` 装配，无调用方）。 | `packages/city-game-sdk/src/api/types.ts:95`；`packages/city-game-sdk/src/host/codeGameHost.ts:44`、`:293`、`:330` |
| F-14 | `UiAPIV1.setHud` 存在且已接线（正式入口每 tick 调）。 | `packages/city-game-sdk/src/api/types.ts`（`UiAPIV1`） |
| F-15 | `AudioAPIV1` 有类型且 host 有 `playAudio`/`stopAudio` 实现，但**不在 Runner 的权限支持集内**，正式路径不可用。 | `packages/city-game-sdk/src/api/types.ts`（`AudioAPIV1`）；`apps/desktop/src-tauri/src/city_run_window.rs:33` |
| F-16 | `GameStorageAPIV1` 有完整类型与 host 实现（get / compareAndSet / delete），但依赖宿主注入 `options.storage`；**Runner 不注入**，且 `storage.game` 不在支持集。 | `packages/city-game-sdk/src/api/v2.ts`（`GameStorageAPIV1`）；`packages/city-game-sdk/src/host/codeGameHostV2.ts:195-212` |
| F-17 | `WorldAPIV2` 已实现：`header` / `capabilities` / `supports` / `objects` / `anchors` / `volumes` / `terrainSample` / `roads` / `sites` / `residents` / `places` / `environment` / `appearance` / `openTerrainTile` / `openModel`。 | `packages/city-game-sdk/src/host/snapshotWorld.ts:58-80` |
| F-18 | `WorldObjectDtoV2` = `{id, kind, transform, bounds: Bounds3V1, siteId?, assetDigest?, collision: {kind:"none"\|"box"\|{kind:"mesh",assetDigest}}}`。 | `packages/agent-vitals-city-sdk/src/contracts.ts:91-103` |
| F-19 | `VolumeGeometryV1` 四型：`box` / `sphere` / `convex-prism` / `ring`；`WorldAPIV2.volumes()` 已按 bounds/kinds 分页查询。 | `packages/agent-vitals-city-sdk/src/contracts.ts`（`VolumeGeometryV1`、`WorldVolumeDtoV1`）；`packages/agent-vitals-city-sdk/src/contracts.ts:249-254` |

#### C. 世界数据的真实度（本轮最关键的一组事实）

| # | 事实 | 位置 |
|---|---|---|
| F-20 | 正式 Run 的世界**已经是真实快照**：`startCodeGameRunV2` 用 `createCitySnapshotV4({cityId, cityRevision, layout, view})` + `createSnapshotWorldAPIV2(snapshot, {terrain})` 构造 `WorldAPIV2`。 | `apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts:90-97` |
| F-21 | 该快照的能力集是 `world.snapshot` / `roads.graph` / `objects.indexed` / `volumes.indexed` / `places.registry` / `residents.registry`。 | `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts:96` |
| F-22 | 快照的 `objects` 来自 `layout.blocks`（**地块级**），每个对象是一个 AABB，**高度是写死的 `y + 8`（米）**，不读 `CityModel` 的真实建筑高度。`CityBlock` 本身就没有 height 字段。 | `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts:54-73`；`apps/agent-city/ui/src/engine/cityLayout.ts:66-72` |
| F-23 | 快照的 `volumes` 来自 zone anchor 的球/环几何（`activationRadiusMeters`），不含桥、地标、山体、背景楼。 | `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts`（`createCityZoneVolumesV1`）、`:81` |
| F-24 | 与之相对，应用侧 `FlightWorld` 的碰撞盒是**保守实体集**，有两条来源：优先消费宿主冻结编译器的 `staticSolids`（F-25）；缺省时按 City 模型推导——会话楼（真实 `building.height * display`）、背景楼、聚合楼群、桥梁、城市地标、远山——并带空间网格加速与净空检测。 | `apps/agent-city/ui/src/game/FlightWorld.ts:46`、`:70-71`、`:96-131`、`:130`、`:197`、`:202`、`:275` |
| F-25 | 引擎侧已有**冻结静态固体编译器**：`compileCitySolidInputs` 把结构障碍（`compileStaticStructureObstacles`）+ 场景包围盒代理（`collectSceneSolids`）+ 渲染实体合并，带 build budget，产出 `SolidInput[]`；legacy Flight/Driving 已经在消费它（`GameSession` 把 `compiled.solids` 与 `compiled.collisionIndex` 传给 `FlightWorld`）。**全链路没有任何单位换算**——该文件不 import `scale`/`METERS_PER_UNIT`，`packages/city-game-sdk/src/surface/collisionIndex.ts` 也只 import `./staticSolidContracts`。 | `apps/agent-city/ui/src/engine/surface/compileCitySolidInputs.ts:44`（函数入口）、`:8-11`（imports）、`:50-81`；`apps/agent-city/ui/src/engine/surface/sceneSolids.ts`；`apps/agent-city/ui/src/engine/cityParts.ts:632-643`；`apps/agent-city/ui/src/game/GameSession.ts:236` |
| F-26 | **单位有两套，且边界不在你以为的位置**：快照世界（`world.objects` / `anchors` / `volumes` / `terrainSample` / `routes`）一律经 `toMeters` 换算，是**米**；而冻结实体集、`CollisionIndex`、`FlightWorld` 的盒子、以及飞行内核**全是布局单位**（1 单位 = 2 米），链路上无换算（F-25）。飞行内核自己就是这么写的：`cruiseSpeed` 注释是"单位/秒"、`followDistance`/`heightOffset` 是"世界单位"、`flightParamsFor(diagonal)` 以"布局对角线 D 为尺度"。`api/types.ts` 那句 "world metres … matching City units" 本身自相矛盾，**不能当作单位契约的依据**。 | `packages/agent-vitals-city-sdk/src/scale.ts:7`（`METERS_PER_UNIT = 2`）；`apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts`（`toMeters` 逐项换算）；`apps/agent-city/ui/src/game/FlightWorld.ts:130`；`games/miami-flight/src/FlightSimulation.ts`（`FlightParams` 字段注释）；`packages/city-game-sdk/src/api/types.ts:18` |
| F-27 | 碰撞几何的**单源**已经在 SDK 侧：`packages/city-game-sdk/src/surface/` 是引擎 surface 编译与游戏包共用的确定性纯几何（SAT 分离轴 + 保守推进 CCD + 预算 fail-closed），其注释明写"引擎与游戏包从这里取同一份字节"。相机净空查询也建立在这份索引之上。 | `packages/city-game-sdk/src/surface/collisionIndex.ts`（文件头注释）；`packages/agent-vitals-camera-runtime/README.md` |

#### D. 权限与宿主

| # | 事实 | 位置 |
|---|---|---|
| F-28 | Runner 的权限支持集是 **5 项**：`world.read` / `roads.read` / `input.read` / `ui.hud` / `entities.write.owned`。**不含** `terrain.sample` / `storage.game` / `audio.play.assets`。声明了支持集外的权限 → 弹确认框之前以 `game_permission_unsupported` 拒绝。 | `apps/desktop/src-tauri/src/city_run_window.rs:33`、`:97-101`、`:170` |
| F-29 | SDK 侧的权限词表**允许** `terrain.sample` 与 `audio.play.assets`（`v1Manifest` 的白名单，preview 与 run 共用同一个 `CodeGameHostV2`）；真正造成两条路径权限面不一致的是 **Rust 侧的固定 5 项支持集闸门**，它只在正式 Run 路径生效（`unsupported_run_permissions` 的唯一调用方是 Runner 启动）。 | `packages/city-game-sdk/src/host/codeGameHostV2.ts`（`v1Manifest` 权限白名单，约 `:384`）；`apps/desktop/src-tauri/src/city_run_window.rs:97-101`、`:170` |
| F-30 | Runner 注入的 bootstrap 的 `source` 现为 **7 项**：`{cityId, cityRevision, seed, profile, planPatch, sceneDigest, worldPackage}`——已提交 Scene Overlay 的身份与资产包身份随 bootstrap 下发（本体走 F-37 的窄面读）。**仍不含 grant、权限、字节**。 | `apps/desktop/src-tauri/src/city_run_window.rs`（`runner_bootstrap`）；`apps/agent-city/ui/src/run/boot.ts`（`CodeRunSource`） |
| F-31 | 运行回执的字段面已存在：`GameHeadlessEvidenceV2` 含 `buildId` / `cityId` / `cityRevision` / `worldRevision` / `snapshotDigest` / `interactionRevision` / `runId` / `evidenceId` / `outcome`；正式 Run 结束经 `code-game.state` 窄面把结局交给 Host 落库。 | `packages/city-game-sdk/src/api/v2.ts`（`GameHeadlessEvidenceV2`）；`apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts`（`onStop`） |

#### E. 游戏包内已有的资产

| # | 事实 | 位置 |
|---|---|---|
| F-32 | 物理内核**已经消费 `VehicleProfileV1`**：`vehicleFlightParams(profile)` 是唯一的 profile→物理参数化点，`fixed-wing` 与 `flapping` 走不同气动分支，无 profile 时保持 legacy 行为逐位不变。 | `games/miami-flight/src/FlightSimulation.ts:14`、`:78-84` |
| F-33 | 载具契约 `VehicleProfileV1` 已在 `@oh-agent/city-sdk`（目录 `packages/agent-vitals-city-sdk`）——**不是**游戏包使用的 `@oh-agent/city-game-sdk`：`flightModel` 三型（`fixed-wing` / `flapping` / `vtol`）、逐字段界、跨字段物理可行性界（翼载荷、推重比）、确定性默认相机、性能预估单源。**内置 preset 只有 2 个**（扑翼、固定翼轻型机），**没有 VTOL preset**。 | `packages/agent-vitals-city-sdk/src/vehicleProfile.ts` |
| F-34 | 成绩档案分两层：`games/miami-flight/src/profilePort.ts` 只有**纯形状与宽容校验**（`FlightProfileV1`、记录形状 `{courseId, bestTimeMs, collisions}`、`parseProfile` / `mergeRecord`），文件头明确写"三级降级的适配器留应用侧"；三级降级实现在 `apps/agent-city/ui/src/data/profile.ts`，且**原生 tier 已切到游戏作用域 KV**（`gameStorageGetMigrated` / `gameStorageCas`，作用域 = installationId + playerScope + gameId），`plugin.state` 只剩一次性迁移读的兜底。 | `games/miami-flight/src/profilePort.ts`（纯函数 + 注释）；`apps/agent-city/ui/src/data/profile.ts`（三级降级实现） |
| F-35 | 物理内核行为被 **GR-04 digest 基线**钉死（`cd12142d…`，900 tick × 30 次采样），但**基线只跑 legacy `flightParamsFor(300)` 路径**——`vehicleFlightParams`（profile 驱动、`VEHICLE_PHYSICS_VERSION = 2`）**不在 digest 覆盖内**。因此 W-H 改的正是没有护栏的那条路径，必须另立等价性基线（见 D-14）。 | `games/miami-flight/tests/gr04-equivalence.test.ts`（`runKernel()` 只调 `flightParamsFor`） |
| F-36 | 正式入口已有 V2 宿主测试骨架：`compileWorldFixtureV1` + `CodeGameHostV2` + `createSnapshotWorldAPIV2` + `flightRun` 定义，可直接复用来测宿主接线。 | `games/miami-flight/tests/flight-run.test.ts` |
| #### F. RUN-02A（PR #80）新增事实 |
|
| # | 事实 | 位置 |
|---|---|---|
| F-37 | Runner 窄面新增两个**只读**方法：`city.game.run.world.read`（返回 `{cityId, cityRevision, sceneDigest, sceneOverlay, worldPackage, assets}`）与 `city.game.run.world.asset`（分块读 world-package 内相对路径文件，512 KiB/块、base64）。方法面白名单由 4 项变 6 项，"Runner 无任何 City 写方法"的守卫测试同步更新（伪造 `creator.city.scene.read` 仍得 `run_method_unavailable`，runId 不匹配得 `game_run_mismatch`）。 | `apps/desktop/src-tauri/src/city_run_window.rs`（`run_plugin_request` 两个新分支 + 方法面测试） |
| F-38 | 冻结发生在 **launch 时**，绑定 Run 的 cityRevision：`freeze_city_scene_for_run` 读该 revision 的已提交 `sceneOverlay`，损坏即 fail-closed（`run_city_scene_invalid`），不降级成空世界。旧 City 无 overlay → `overlay: None`，正常放行。 | `apps/desktop/src-tauri/src/city_run_window.rs`（`launch`）；`apps/desktop/src-tauri/src/creator_city_scene_overlay.rs`（`freeze_city_scene_for_run`） |
| F-39 | TS 侧 `parseRunnerFrozenWorld` 用 `validateSceneDraftV2` + `validateCityProjectAssetCatalog` 校验后投影成 W05 `WorldSceneCandidateProps`（`viewRole: "base"`），**不新建世界状态协议**；`useCodeGameRun` 把冻结世界挂进 CityViewport 的 W05 层，并**等 overlay 渲染完成（最长 60 s）才继续启动**，未 rendered 即 `run_city_scene_invalid`。boot 侧对 `sceneDigest` / `worldPackage` 做形状与摘要格式校验，非法即拒绝启动。 | `apps/agent-city/ui/src/run/runnerFrozenWorld.ts`；`apps/agent-city/ui/src/run/useCodeGameRun.ts`；`apps/agent-city/ui/src/run/boot.ts` |
| F-40 | 验收叠层：环境变量 `OH_AGENT_ACCEPTANCE=1` 打开（**默认关闭**，关闭时不写任何东西、页面行为完全不变），Host 在 City 插件窗口与 Runner 窗口的初始化脚本写入 `window.__OH_AGENT_ACCEPTANCE__ = true`；`CityEngine.setAcceptanceView` 把相机固定对准 overlay 实体并提亮（固定曝光 + 点光），HUD 读出同时给 **worldUnits 与 meters（×2）** 两套坐标。 | `apps/desktop/src-tauri/src/acceptance_hooks.rs`；`apps/agent-city/ui/src/engine/CityEngine.ts`（`setAcceptanceView` / `applyAcceptanceView`）；`apps/agent-city/ui/src/acceptance/acceptanceOverlayView.ts`、`apps/agent-city/ui/src/acceptance/AcceptanceOverlayHud.tsx` |
| F-41 | **Overlay 实体只在 3D 场景里可见，既不参与碰撞、也不进 SDK 世界查询**：W05 候选层用独立 `THREE.Group` 经 `CityEngine.addOverlay` 挂到引擎根 `this.scene`，而冻结实体编译器采集的是 `cityParts.group`（`collectSceneSolids(this.group)`）——两者不是同一组，Overlay 实体不在编译输入里；`WorldAPIV2.objects()` 仍只来自 `layout.blocks`（F-22），不含 Overlay。 | `apps/agent-city/ui/src/viewport/worldSceneCandidateLayer.ts:41`、`:97`；`apps/agent-city/ui/src/engine/CityEngine.ts:1942-1949`；`apps/agent-city/ui/src/engine/cityParts.ts:632` |
| F-42 | 世界身份落库：`city_game_runs` 新增 `scene_digest` 列（可空 = 无 overlay），`record_run_scene_digest` 在启动时写入；写失败**不阻断启动**但记日志（不静默丢身份）。 | `apps/desktop/src-tauri/src/city_runtime.rs`（`migrate` / `record_run_scene_digest`） |
| F-44 | **`terrainSample` 是公开世界面里唯一的单位泄漏**：Runner 注入的采样器是 `layout.terrain.height(x, z)` **原样返回（布局单位）**，而同一次快照的 `objects` / `anchors` / `volumes` / `routes` 都经 `toMeters`（米）。**SDK 的公开世界面当前已经单位不一致**，必须由 W-B 修掉，否则 C-1 的"公开面一律米"不成立。 | `apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts:92-95`；`packages/city-game-sdk/src/host/snapshotWorld.ts:80-85` |
| F-45 | **Overlay 侧只有「显式 collider」能当碰撞证据**：Scene V2 原生支持 `kind:"collider"` 对象（每场 ≤256，尺寸 0.1–100 m），reconciler 把它渲染成 `world-collider:<id>` 线框盒；而 `collectSceneSolids` 按**名字白名单**过滤（只收 `city-massing` / `city-landmark-` / `city-shafts-` 等城市族），Overlay 组名 `world-scene-candidate` 不命中 → **直接复用会采出空数组**；改名骗白名单会污染城市代理的 role 语义 | `packages/agent-vitals-city-sdk/src/sceneV2.ts:59, :200-201, :262-263`；`apps/agent-city/ui/src/engine/world/worldSceneReconciler.ts:119-135`；`apps/agent-city/ui/src/engine/surface/sceneSolids.ts:11-16, :40`；同构先例 `apps/agent-city/ui/src/game/activity/creatorSceneColliders.ts:11-36` |
| F-46 | **Overlay 的米→布局单位换算已有两处一致范式**：`m()` 作用于 `positionMeters` 与尺寸，rotation 原样、scale 乘尺寸；半轴用 `halfAxes` 直接表达（`buildVersionedCollisionIndex` 保留 `source.halfAxes`，绕角点往返不丢精度） | `apps/agent-city/ui/src/game/activity/creatorSceneColliders.ts:16-33`；`apps/agent-city/ui/src/engine/world/worldSceneReconciler.ts:137-142`；`packages/city-game-sdk/src/surface/collisionIndex.ts:116-124, :363-366` |
| F-47 | **60,000 的 build 预算已经在城市侧生效**：冻结世界端口在 capture 时就以 `obstacles + sceneSolids > CITY_SOLID_BUILD_BUDGET` 抛 `static-solids-budget`；Overlay solids 并入 `sceneSolids` 通道会占用**同一份**预算 | `apps/agent-city/ui/src/engine/surface/cityStaticWorldPort.ts:85, :142`；`apps/agent-city/ui/src/engine/surface/compileCitySolidInputs.ts:14, :50, :57` |
| F-48 | **冻结源是引用计数，且运行期不可再取**：`acquireStaticSceneSource()` 首次 acquire 时采集并缓存，`release()` 归零才解冻；`gameFrame` 期间 `canAcquire` 直接 busy → 宿主必须复用 prepare 阶段 `gameScenePort.capture` 的产物，**不得二次 acquire**（二次取会长期冻结城市写入） | `apps/agent-city/ui/src/engine/cityParts.ts:622-665`；`apps/agent-city/ui/src/engine/CityEngine.ts:366, :369-400`；`apps/agent-city/ui/src/game/codeGameHost/codeGameSessionV2.ts:211` |
| F-43 | **Scene Overlay 与 Scene V2 的坐标一律是米**：Overlay 对象的变换写作 `positionMeters` / `rotationRadians`，而城市布局与碰撞实体集是布局单位——**两套坐标在同一个 City 里并存已由实现确认**（验收叠层因此必须同时输出 worldUnits 与 meters，F-40）。换算有现成单源：`scale.ts` 的 `m()`（米→单位）与 `toMeters()`（单位→米）。 | `packages/agent-vitals-city-sdk/src/sceneV2.ts:189-190`（`positionMeters`）；`packages/agent-vitals-city-sdk/src/scale.ts:7-16`（`METERS_PER_UNIT` / `m` / `toMeters`） |

### 2.2 由事实得到的缺口

| 缺口 | 结论 |
|---|---|
| G-01 ~~世界来源不含 Scene Overlay~~ | **已由 RUN-02A 落地**（PR #80）：Runner 按 Run 绑定的 revision 冻结已提交 Scene Overlay 与资产包，经只读窄面下发，TS 侧校验后投影成 W05 候选并挂进场景；损坏 fail-closed。复用 W05 Scene Runtime，未新建平行世界状态协议（F-37…F-40）。**剩余**：Overlay 实体不可撞、不可经 SDK 查询（F-41、G-02）。  **本轮状态：✅ 已落地（RUN-02A）**——本轮未改变这一边界：Overlay 实体仍不可撞、不可经 SDK 查询；可撞的部分见 §15 的 W-C 段（只认显式 collider，见 D-15）。 |
| G-02 **快照的碰撞几何不是可用于飞行的几何** | `world.objects` 是地块级 AABB、高度写死 8 m、不含桥/地标/山体/背景楼/会话楼（F-22/F-23）。直接拿它做建筑碰撞，飞机可以穿过 50 m 的塔楼。**权威实体集是引擎的冻结静态固体编译器输出（F-25）**，SDK 应暴露它，而不是让游戏从 `world.objects` 反推。**RUN-02A 没有触及这一项**，且 Overlay 实体也不在其中（F-41）——用户创作的物体目前**看得见但撞不到**。  **本轮状态：⛔ 仍未开始**——`world.objects` 仍是地块级 AABB、高度写死 8 m（F-22/F-23），公开世界面的几何保真度本轮未动；飞行改走宿主冻结编译器的碰撞面（`apps/agent-city/ui/src/game/codeGameHost/runPhysics.ts` 的 `compileRunPhysics`），但公开面仍未暴露可用于飞行的几何。 |
| G-03 **游戏包与宿主之间没有碰撞面** | `GameContextV2` 无 `physics`（F-09）。游戏侧拿不到 `CollisionIndex`，只能自己写几何——这正是 SDK-02 要消除的重复。  **本轮状态：✅ 已落地**——宿主经 `compileRunPhysics`（`apps/agent-city/ui/src/game/codeGameHost/runPhysics.ts`）把冻结静态实体集编译成 `CollisionIndex` 并注入 `context.physics`；游戏侧由 `games/miami-flight/src/collision.ts` 的 `createPhysicsProbe` / `createPhysicsOverlapProbe` 消费。证据：`games/miami-flight/tests/flight-run.test.ts`（宿主未注入碰撞面 → `flight_trial_collision_surface_unavailable`）、`games/miami-flight/tests/flight-run-real-world.test.ts`。 |
| G-04 **没有受控相机面** | 正式入口的相机由"首个生成实体"隐式决定（F-04）。`VehicleChaseCamera` 内核是载具无关的（F-27），但没有面向游戏的受控 API；游戏也不应直接拿到 THREE.Camera 或 CityEngine。  **本轮状态：✅ 已落地**——SDK 的 `CameraAPIV1`（`packages/city-game-sdk/src/api/types.ts`）此前宿主侧零实现；本轮新增宿主实现 `apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts`（`follow` / `release` / `lookAt`，米制选项经 `m()` 换算成布局单位，显式请求优先于旧的隐式跟随），经 `apps/agent-city/ui/src/game/codeGameHost/codeGameSession.ts` 的 `CodeGameRenderV1.camera` 注入 `CodeGameHostV2`；Rust 支持集放行 `camera.control`（`apps/desktop/src-tauri/src/city_run_window.rs:42`）。正式入口显式跟随并在结束时归还（`games/miami-flight/src/run.ts`：`context.camera?.follow(plane, { mode: "chase" })` 与 `onDispose` 里的 `release()`）。 |
| G-05 **姿态只写偏航** | SDK 侧 `rotation` 已能表达俯仰滚转（F-10），正式入口只写 yaw（F-05）。这是**游戏侧一行**，不是 SDK 工作项。  **本轮状态：✅ 已落地**——正式入口每 tick 写完整姿态（`games/miami-flight/src/run.ts` 的 `flightEntityRotation`，定义在 `games/miami-flight/src/attitude.ts`）。证据：`games/miami-flight/tests/flight-run-real-world.test.ts` 的「the entity rotation carries pitch and roll in the host's Euler order」。 |
| G-06 **任务计时用游戏自己的墙钟** | `performance.now()`（F-06）+ `ClockAPIV1.nowMs` 明确标注"不可用于胜负判定"（F-12）。慢帧、后台挂起、Runner 窗口被系统挂起时，任务倒计时会与 Host 视图漂移。  **本轮状态：✅ 已落地**——`games/miami-flight/src/run.ts` 改读宿主运行钟 `context.clock.activeRunMs()`（宿主无 clock 面时才回退本地墙钟）；`games/miami-flight/src/missionClock.ts` 保留记账逻辑但不再读 `performance.now()`。 |
| G-07 **输入没有语义层** | `actions()` 已给数值（F-11），但正式入口基本读原始键码（`KeyW` / `ArrowUp` 等，见 `games/miami-flight/src/run.ts` 的 `flightInputFrom`）。**已有一个 `thrust` 归一化别名**（宿主只转发归一化动作时的 W/Up 兜底，且有测试钉住），但没有语义动作名体系、没有按下/释放边沿事件，换一套键位或手柄仍无玩法。  **本轮状态：✅ 已落地（语义动作名这一半）**——宿主新增语义动作表 `apps/agent-city/ui/src/game/input/semanticActionMap.ts`（`RUN_SEMANTIC_ACTION_MAP_V1`，含方向键转向），由 `apps/agent-city/ui/src/game/codeGameHost/codeGameSessionV2.ts` 注入宿主；游戏侧 `games/miami-flight/src/run.ts` 新增 `flightInputFromActions` 读 `context.input.action("throttle" / "steer" / "pitch")`，语义层沉默时回退 legacy `flightInputFrom`。既有 `flightInputFrom` 的导出与行为未变（I-8 / R-9 保持）。证据：`games/miami-flight/tests/flight-run.test.ts` 的「input mapping keeps ArrowUp as pitch and only lets the thrust alias fall back to throttle」。**边沿事件（`onAction`）与手柄映射本轮未接线。** |
| G-08 **`terrain.sample` 在 Runner 不可用** | 支持集 5 项不含它（F-28），而 Preview 路径允许（F-29）。Flight 正式玩法要读真实地形高度，会在确认框之前被 `game_permission_unsupported` 挡掉。**这是硬阻塞。**  **本轮状态：✅ 已落地**——Runner 权限支持集扩到 7 项（`apps/desktop/src-tauri/src/city_run_window.rs:42`，含 `terrain.sample` 与 `camera.control`）；确认框补了 `terrain.sample` / `camera.control` 的人话说明（`apps/desktop/src-tauri/src/run_confirm_dialog.rs:136-137`）；采样器以米入米出、失败显式抛错（`apps/agent-city/ui/src/game/codeGameHost/terrainSampler.ts` 的 `TerrainSampleError`）。未实现权限仍在确认框之前被拒（`city_run_window.rs:185`）。证据：`apps/agent-city/ui/tests/terrain-sampler.test.ts`（7 个用例）。 |
| G-09 **音效与存档在正式路径不可用** | `audio.play.assets` 与 `storage.game` 均不在 Runner 支持集（F-15/F-16/F-28）。成绩档案与音效是"完整飞行玩法"的一部分，需要连同权限面一起开通。  **本轮状态：⛔ 仍未开始**——`storage.game` 与 `audio.play.assets` 仍不在 Runner 支持集；存档与成绩档案接线、宿主 storage 端口注入本轮均未做。 |
| G-10 **空间触发有类型无发射点** | `zone.entered` 在类型表里（F-13），但 V2 路径没有发射端。仓库自己的 `docs/AGENT_CITY_SDK_API_2026_11_10.md:249` 已写过这条纪律："不能仅凭 schema 可校验就视为运行时已支持"。  **本轮状态：⛔ 仍未开始**——`zone.entered` 仍只有类型，V2 路径没有生产发射点。 |
| G-11 **结束结论缺可复算证据** | 现有回执记录 Host 收到的结局（F-31），但没有规则证据。Host 记录"成功"不证明玩家真的通关——穿环顺序、漏环惩罚、通关条件仍需可复算的判定（§5.5）。  **本轮状态：🟡 部分落地**——身份面已进回执窄面与判定行：`code-game.state` 带 runId / buildId / contentDigest / cityId / cityRevision / worldRevision / snapshotDigest / interactionRevision / collisionRevision（`apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts`；碰撞索引 revision 由 `codeGameSessionV2.ts` 从 `compileRunPhysics` 报告透出），Rust 侧把这些有界身份写进 app.log 判定行（`apps/desktop/src-tauri/src/city_run_window.rs:328-329`）。**规则证据（穿环序列可复算）仍未做**，`city_game_run_outcomes` 表也尚未新增身份列。 |
| G-12 **载具只到内核，没到正式入口** | 内核已消费 `VehicleProfileV1`（F-32），但正式入口不接受 profile、没有 VTOL preset（F-33），`creator` 侧的自定义载具无法进入正式玩法。  **本轮状态：⛔ 仍未开始**——`VehicleProfileV1` 仍只在内核侧（`games/miami-flight/src/FlightSimulation.ts` 的 `vehicleFlightParams`），正式入口不消费；VTOL preset 仍缺。 |

### 2.3 外部评审意见与本 SPEC 的差异（如实记录）

本文档的初稿是一份外部架构建议（"Flight 作为 SDK 第一个真实使用者"）。核验后有 6 处与代码事实不符，本 SPEC 按**代码事实**写，并记录差异，避免后续读者被初稿带偏：

| # | 初稿说法 | 核验结论 |
|---|---|---|
| D-a | "世界快照未接线，SDK-01 需要补真实世界快照接线" | **不成立**。Runner 已构造真实快照（F-20）。真实缺口是 Scene Overlay 未消费（G-01）与碰撞几何保真度（G-02）。 |
| D-b | "补齐 `context.physics.raycast / sweepSphere / overlapBox` 的公开契约" | **不采纳**。现有单源是"车身 OBB 对场景凸多面体集合的保守推进扫掠"（F-27），通用 raycast 需要另一套几何并丢失 fail-closed 预算语义。新增面按 §5.1 现有语义设计。 |
| D-c | "实体姿态（俯仰/滚转）列为 SDK-04" | **归因错误**。SDK 已支持（F-10），是游戏侧一行（G-05）。 |
| D-d | "输入支持语义映射与模拟量" | **半成立**。模拟量已成立（F-11），已有 `thrust` 归一化别名，但缺语义动作名体系与边沿事件（G-07）。 |
| D-e | "事件扩展空间触发" | **半成立**。类型已有（F-13），缺发射端（G-10）。 |
| D-f | "SDK-01…SDK-07 / FLIGHT-02 任务编号" | **不采纳**。仓库用 GitHub issue 号与 SPEC 文档命名，不存在并行编号体系；本 SPEC 用工作包编号 W-x，issue 号待创建后回填（§6.4）。 |

另：初稿的引用链接均为图片托管地址而非可打开的文章页，§四.3 的载具参数表是"概念演示、非现有物理引擎的实际模拟结果"。本 SPEC 不采用这些数值；载具参数的权威来源是 `VEHICLE_PHYSICS_BOUNDS_V1` 与 `estimateVehiclePerformanceV1`（F-33）。

## 3. 非目标

- 不改 Flight 物理内核。GR-04 基线（F-35）必须逐位不变；新增能力一律加在 trial/run 层。
- 不新建平行世界状态协议。Scene Overlay 复用 W05 Scene Runtime（RUN-01 §13 D-6 裁定）。
- 不把飞行空气动力学、赛道生成、穿环规则、评分规则、专属 HUD 排版、飞机 GLB 搬进核心 SDK（分层见 §4）。
- 不做通用 raycast / overlap / mesh 碰撞引擎。新增碰撞面只服务"载具 vs 冻结静态实体集"，几何单源在 `city-game-sdk/surface`。
- 不让游戏拿到 THREE.Camera、CityEngine、DOM 或 `invoke`。相机是受控面。
- 不改 RUN-01 的授权、claim、释放、清扫、所有权锁语义。
- 不做 overlay 入口宿主（RUN-01 D-3 已裁定）。
- 不宣称完整第三方代码沙箱（RUN-01 §5.6 的边界声明继续有效）。
- 不在本 SPEC 内承诺 macOS/Windows 真机验收；跨平台验收仍由 #77 跟踪。

## 4. 架构

### 4.1 三层与归属

```
┌─ 游戏包层 ───────────────────────────────────────────────┐
│ games/miami-flight                                        │
│   · 飞行玩法、穿环赛道生成、任务与评分规则                │
│   · VehicleProfileV1 实例化、专属 HUD 排版、专属音效        │
│   · 内核 FlightSimulation.ts（GR-04 锁死，不改）            │
└───────────────────────▲───────────────────────────────────┘
                        │ 只经 GameContextV2 公开面
┌───────────────────────┴───────────────────────────────────┐
│ SDK 层（packages/city-game-sdk）                           │
│   api/    GameContextV2 合同：world/physics/camera/clock/  │
│           input/events/ui/audio/storage                   │
│   surface/ 冻结静态实体集几何单源（纯 CPU，无 THREE）        │
└───────────────────────▲───────────────────────────────────┘
                        │ 宿主注入
┌───────────────────────┴───────────────────────────────────┐
│ 宿主层（apps/agent-city/ui + apps/desktop/src-tauri）       │
│   · 引擎 surface 编译器 → SolidInput[] → CollisionIndex     │
│   · 相机内核 VehicleChaseCamera + clearance 查询            │
│   · Scene Overlay / 已提交世界快照 / 资产引用（F-25、G-01）   │
│   · Runner 授权面：权限支持集、字节、时钟、回执落库          │
└───────────────────────────────────────────────────────────┘
```

**归属判据**（初稿 §五 的可执行版本）：一个能力进 SDK 的条件是——(a) 第二个游戏也需要；(b) 判定规则与载具/玩法无关；(c) 能在不引入宿主私有状态的前提下表达。满足 (a)(b)(c) 才进 SDK；否则留在游戏包或宿主。

### 4.2 本轮新增能力的三层归属（本 SPEC 的核心产出）

| 能力 | 归属 | 理由 |
|---|---|---|
| 冻结静态实体集 + 碰撞查询 | **SDK**（`surface` + 新 `physics` 面） | Driving / Tower Defense / Mecha 都要；与玩法无关；已有单源 |
| 载具追尾相机（受控面） | **SDK**（新 `camera` 面 + 复用 camera-runtime 内核） | 飞行、驾驶、战棋通用；内核已是载具无关 |
| 语义输入动作映射 | **SDK**（宿主侧映射表） | 所有交互游戏通用 |
| 三种时间契约（模拟/运行/城市） | **SDK**（`clock` 面扩展） | 所有游戏通用 |
| 存储与成绩档案 | **SDK**（已有 `storage` 面 + 权限开通） | 已有合同，只需接线 |
| 空间触发发射 | **SDK**（宿主发射 `zone.entered`） | 穿环、检查点、剧情通用；**判定规则（顺序/惩罚/通关）留游戏包** |
| 障碍感知赛道生成 | **游戏包** | 飞行专属 |
| 飞行气动与载具物理 | **游戏包 + 可选 runtime** | 飞行专属；载具数据面已在 `agent-vitals-city-sdk`（F-33） |
| 穿环顺序、漏环惩罚、通关条件 | **游戏包** | 玩法规则 |
| 飞行专属 HUD 排版 / 音效 / GLB | **游戏包 / 资产包** | 内容 |

### 4.3 数据流（正式 Run）

```
Runner bootstrap (source: seed/profile/planPatch + sceneDigest + worldPackage)   ← RUN-02A 已落地
   → 冻结的已提交 Scene Overlay + 资产目录（city.game.run.world.read / .asset）  ← RUN-02A 已落地
   → W05 WorldSceneCandidateProps（viewRole=base）→ 挂进 CityViewport          ← RUN-02A 已落地
   → 引擎 surface 编译器（冻结）→ SolidInput[] → CollisionIndex    ← G-02 未做
   → CityWorldSnapshotV4 → createSnapshotWorldAPIV2 → WorldAPIV2   ← 已有（不含 Overlay 实体，F-41）
   → GameContextV2 { world, physics, camera, clock, input, … }
   → flightRun.setup()  读取真实世界 → 构建障碍赛道 → 固定步推进
   → finish(outcome, reason) → Host 落 city_game_run_outcomes      ← 已有
```

### 4.4 单位与时间契约（必须显式钉死）

| 维度 | 契约 | 依据 |
|---|---|---|
| 长度 | ✅ **已裁定（D-13）：SDK 公开面一律用米；碰撞索引内部保持引擎原生的布局单位不变，两者之间只有一层薄换算。** 快照世界（`world.objects` / `anchors` / `volumes` / `terrainSample` / `routes`）是米；冻结实体集、`CollisionIndex`、`FlightWorld` 的盒子、飞行内核是布局单位（1 单位 = 2 米）。`physics` 面的公开单位随公开面取**米**，索引内部不动，转换点唯一且缩放集合有穷举（C-1…C-4）。 | F-25、F-26、F-43；§6.2 |
| 角度 | 弧度，heading 0 = +X，右手系，y-up。 | `packages/city-game-sdk/src/surface/collisionIndex.ts`（`body()` 的前向定义） |
| 模拟时间 | 固定步 `context.clock.fixedDtSeconds`；物理、移动、碰撞判定只用它。 | F-12 |
| 运行时间 | 任务倒计时/比赛计时用**新增的** `context.clock.activeRunMs()`：Host 拥有的单调运行钟，慢帧按实际墙间隔推进，暂停/挂起规则由 Host 定义。 | G-06；§5.3 |
| 城市时间 | 昼夜、天气、剧情用 `context.cityTime.now()`，与运行时间无关。 | `packages/city-game-sdk/src/api/v2.ts`（`CityTimeReadAPIV1`） |

## 5. 合同

### 5.1 碰撞面（`GameContextV2.physics`）

新增只读面，游戏不能构造索引、不能读宿主私有数据：

```ts
export interface PhysicsQueryV1 {
  // 以下长度量一律米（D-13 裁定）；索引内部是布局单位，换算在 surface 之上的薄适配完成。
  readonly from: Vec3V1;
  readonly to: Vec3V1;
  readonly heading: number;       // 弧度，载具前向
  readonly pitch: number;
  readonly roll: number;
  readonly halfLength: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
}

export interface PhysicsAPIV1 {
  /** 载具从 from 扫掠到 to 是否与冻结静态实体集相交。
   *  结果与 `city-game-sdk/surface` 的保守推进一致：给出"最后安全比例"，
   *  绝不以端点采样冒充全程安全。 */
  sweep(query: PhysicsQueryV1): CollisionResultV1;
  /** 单点重叠判定（同一套 SAT 与实体集）。 */
  overlap(query: PhysicsQueryV1): CollisionResultV1;
}
```

规则：

- **实体集单源**：宿主用引擎冻结静态编译器产出的 `SolidInput[]` 构建 `CollisionIndex`（F-25），几何算法单源不变（F-27）；构建失败（预算溢出/非法输入）→ `physics` 面整体不可用，游戏读到 `unavailable` 状态而不是空集合。**不得**退化成"没有障碍"。
- **单位（已裁定）**：公开面是**米**——入参 `from` / `to` / `halfLength` / `halfWidth` / `halfHeight` 与返回的 `contact.point` 全是米，与 `WorldAPIV2` 和 SDK 类型注释 "world metres" 一致。索引内部保持布局单位，转换发生在 `surface` 之上的薄适配：只折算位置、体半长与 `contact.point`；`lastSafeFraction` / `toi` / `normal` 不折算，`skin` 与各预算不动。详见 §6.2 C-1…C-4。
- **不可用即显式**：`CollisionResultV1.status` ∈ `clear` / `contact` / `unresolved`，`unresolved` 必须带 `reason`（`budget` / `invalid-input` / `precision`）。游戏不得把 `unresolved` 当作 `clear`。
- **不新增通用 raycast**（D-b）。射线查询若后续确有需求，另立 SPEC。
- **权限**：待 D-3 裁定；**建议复用 `world.read`，不新增权限**（碰撞数据是世界的子集）。
- **不暴露 `mountablePolicy`**：现有 `CollisionIndex.sweep/overlap` 带可越障碍策略（驾驶的路缘/岛缘），飞行不需要，SDK 面不暴露该参数，走默认 `disabled`。

### 5.2 相机面（`GameContextV2.camera`）

```ts
export interface CameraAPIV1 {
  /** 让相机跟随一个 run-owned 实体；相机由 Host 管理，结束时归还。 */
  follow(entityId: EntityIdV1, options?: {
    mode?: "chase" | "orbit" | "first-person";
    distanceMeters?: number;
    heightMeters?: number;
    damping?: number;
    collisionAvoidance?: boolean;
  }): void;
  /** 解除跟随；Host 恢复默认视角。 */
  release(): void;
  /** 可选：把注视点偏到指定实体或相对偏移（受限，不做自由镜头接管）。 */
  lookAt(target: { entityId?: EntityIdV1; offset?: Vec3V1 }): void;
}
```

规则：

- **Host 拥有相机**：游戏拿到的是控制权，不是相机对象。相机权限、生命周期、归还由 Host 管（§4.1）。
- 内核复用 `VehicleChaseCamera` + `./clearance`（F-27），净空判定走同一份 `CollisionIndex`，状态语义沿用 `clear` / `shrunk` / `held` / `unresolved`。
- 现状是"首个生成实体"（F-04）；本轮改为显式 `follow(planeId)`。
- 首帧必须经认证扫掠建立位置，不得信任未经净空校验的初始锚点。

### 5.3 输入与时间面

**输入语义层**（G-07）：宿主在 `actions()` 之外提供语义动作映射。

```ts
export interface InputAPIV1 {
  actions(): Readonly<Record<string, number | boolean>>;   // 既有：原始键码 + 宿主别名
  /** 语义动作：宿主把物理键位/手柄映射为玩法动作名。 */
  action(name: string): number | boolean;                    // 新增
  /** 按下/释放边沿事件（相对上一固定步）。 */
  onAction(name: string, handler: (pressed: boolean, value: number) => void): UnsubscribeV1;
}
```

- 默认动作名（宿主侧可配置）：`throttle`（+1/-1/0）、`steer`（-1..+1）、`pitch`（-1..+1）、`roll`（-1..+1）、`brake`、`reset`。
- 物理键位保持可用并**向后兼容**：现有 `flightInputFrom` 读 `KeyW`/`ArrowUp` 等原始键码的行为不变（`games/miami-flight/src/run.ts` 的 `flightInputFrom` 及其测试不破）。
- 手柄与触摸由宿主映射到同一套语义动作。

**时间**（G-06）：

```ts
export interface ClockAPIV1 {
  readonly fixedDtSeconds: number;
  nowMs(): number;          // 既有：诊断专用
  /** 新增：Host 拥有的单调运行钟（毫秒）。任务倒计时、比赛计时用它。 */
  activeRunMs(): number;
}
```

- `activeRunMs()` 在 Run 生命周期内单调递增；暂停/后台挂起是否继续走由 Host 策略决定并写进本 SPEC 的实现说明（决策点 D-4）。慢帧时按真实墙间隔推进，不按固定步跳变。
- 既有 `nowMs()` 的"不可用于胜负判定"约束**保持不变**，不因为新增 `activeRunMs()` 而放宽。

### 5.4 触发器与玩法边界

- 宿主发射 `zone.entered`（G-10）：实体进入 `WorldAPIV2.volumes()` 描述的空间区域时触发，payload 为 `{zoneId, entityId}`（既有类型，F-13）。发射端放在宿主，SDK 只定义词汇与装配。
- **连续穿越判定属游戏包**：高速移动时"是否跳过检查点"由游戏用连续轨迹与触发面相交判定；SDK 不提供"环穿越"这一玩法概念。
- 圆环通过顺序、漏环惩罚、通关条件**永远在游戏包**（§4.2）。

### 5.5 结束与可信回执

- 游戏结束仍走 `finish(outcome, reason)`；Host 侧回执字段面已有（F-31），本轮补：
  - **结束原因枚举**：至少覆盖 `completed` / `timeout` / `crash` / `out-of-bounds` / `revoked` / `aborted`，并区分"玩法失败"与"宿主撤销"。
  - **世界指纹**：`snapshotDigest` + 实体集 `revision` 进入回执，使一次结局可绑定到具体世界状态。**RUN-02A 已落一半**：`city_game_runs.scene_digest` 记录了启动时冻结的 Overlay 摘要（F-42），可空 = 无 Overlay；尚未落的是"实体集 revision"与"结束原因枚举 + 规则证据复算"。
- **可信度边界（如实声明）**：Host 记录"成功"只证明游戏**声明**了成功。高可信结论需要可复算的规则证据——本轮由游戏侧在固定步上产出**确定性事件序列**（穿环编号、顺序、时间戳），由 Host 复算校验（`zone.entered` 序列必须严格递增且覆盖全部 gate）。校验失败即把结局降级为 `unverified`，并记录原因。**不得**把"Host 收到 success"写成"玩家通关已验证"。

### 5.6 权限面扩展

Runner 支持集当前 5 项（F-28）。本轮需要的扩展：

| 权限 | 用途 | 现状 | 建议 |
|---|---|---|---|
| `terrain.sample` | 真实地形高度 | Preview 允许、Runner 不允许（F-29） | **必须加**，否则 G-02 无解 |
| `physics.read` | 碰撞查询 | 不存在 | 待 D-3 裁定；**建议复用 `world.read`，不新增**（碰撞数据是世界的子集） |
| `camera.control` | 相机跟随 | 不存在 | **新增独立权限**：审批清单必须显式列出，因为它让游戏影响宿主相机 |
| `input.read` | 已有 | 支持 | 语义动作层复用同一权限 |
| `storage.game` | 成绩档案 | 不支持 | 加（宿主注入 `GameStorageAPIV1`） |
| `audio.play.assets` | 音效 | 不支持 | 加（宿主接 `GameAudio`） |

**原则不变**：声明了未实现的权限 → 弹确认框之前以 `game_permission_unsupported` 拒绝，绝不请用户批准没有实现的能力（RUN-01 §5.2 步 3c）。因此**先实现、后放开**，不允许先放开再补实现。

## 6. 实现清单

### 6.1 工作包与依赖

> **编号说明**：本 SPEC 用工作包编号 W-x。**issue 号待创建后回填**（§6.4），不新建与 GitHub issue 并行的编号体系。

| 工作包 | 内容 | 前置 | 验收目标 | 建议 issue 标题 |
|---|---|---|---|---|
| **W-A** | Scene Overlay + 已提交世界快照消费（RUN-01 P0-4） | W05 Scene Runtime | 玩家在 City 里创建的实体在正式 Run 里**可见**；**"可撞"仍未达成**（F-41） **本轮状态：✅ 已落地（RUN-02A）**——本轮未改变这一边界：Overlay 实体仍「看得见但撞不到」。 | ✅ **已落地**：RUN-02A / PR #80（`7ee25948`） |
| **W-B** | Runner 权限面扩展 + **地形采样单位自洽**（`terrain.sample`） | — | `terrain.sample` 在 Runner 真正可用：Rust 支持集放行 + 快照声明 `terrain.heightfield` 能力 + 采样器**以米入、以米出**（F-44、C-11）；未实现项仍然拒绝 **本轮状态：✅ 已落地**——Rust 支持集扩到 7 项（`apps/desktop/src-tauri/src/city_run_window.rs:42`）；采样器以米入米出、失败显式抛错（`apps/agent-city/ui/src/game/codeGameHost/terrainSampler.ts`）；未实现权限仍在确认框之前被拒（`city_run_window.rs:185`）。证据：`apps/agent-city/ui/tests/terrain-sampler.test.ts`。 | `feat(runner): extend supported run permissions and fix terrain unit contract` |
| **W-C** | 碰撞面 `physics`（实体集来自冻结编译器 **+ Overlay 实体**） | W-B；**单位已由 D-13 裁定，实现约束见 §6.1.1** | 飞机撞楼判定正确；Overlay 实体可撞；`unresolved` 不得当 `clear`；米制查询与索引空间命中同一 obstacleId **本轮状态：✅ 已落地**——宿主经 `compileRunPhysics`（`apps/agent-city/ui/src/game/codeGameHost/runPhysics.ts`）把冻结静态实体集编译成 `CollisionIndex` 注入 `context.physics`；游戏侧 `games/miami-flight/src/collision.ts` 的 `createPhysicsProbe` / `createPhysicsOverlapProbe` 只在明确 `clear` 时放行，未知 status → `unresolved`（`physics_status_unknown:<status>`）。Overlay 侧只认显式 collider（D-15）。证据：`games/miami-flight/tests/flight-run.test.ts`、`games/miami-flight/tests/flight-run-real-world.test.ts`（「an unknown collision status is never read as clear」）。 | `feat(city-game-sdk): add physics surface backed by the frozen solid compiler` |
| **W-D** | 受控相机面 `camera` | W-C | 跟随指定实体、避障、退出归还；不再依赖"首个实体" **本轮状态：✅ 已落地**——宿主实现 `apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts`（`follow` / `release` / `lookAt`），经 `codeGameSession.ts` 的 `CodeGameRenderV1.camera` 注入；Rust 支持集放行 `camera.control`（`apps/desktop/src-tauri/src/city_run_window.rs:42`），确认框文案见 `apps/desktop/src-tauri/src/run_confirm_dialog.rs:136`；Flight manifest 声明 `camera.control`（`games/miami-flight/game.manifest.json`）。正式入口显式跟随并归还（`games/miami-flight/src/run.ts`）。 | `feat(city-game-sdk): add controlled camera surface` |
| **W-E** | Flight 正式入口接真实世界 | W-A/W-C/W-D | 障碍感知赛道、建筑碰撞、真实地形触地、俯仰滚转表现、完整穿环通关 **本轮状态：✅ 已落地（代码与契约测试层面）**——碰撞面强制、地形采样显式失败、碰撞状态 fail-closed、赛道安全校验（`games/miami-flight/src/run.ts` / `trial.ts` / `collision.ts` / `courseSafety.ts`）；证据：`games/miami-flight/tests/flight-run.test.ts`、`games/miami-flight/tests/flight-run-real-world.test.ts`。**未达成项**：障碍感知赛道生成器 `generateRaceCourse`（`games/miami-flight/src/RaceCourse.ts`）仍未接入正式入口，正式入口继续用确定性环形赛道 + 碰撞面安全校验（抬升检查点）；**完整穿环通关的真机验收仍未做**（§9 A1–A13 未执行）。 | `feat(flight): run the formal entry against the real City` |
| **W-F** | 输入语义层 + 运行时钟契约 | W-B | 慢帧/挂起/暂停下任务计时一致；键位与手柄走同一套语义动作 **本轮状态：✅ 已落地（语义动作名 + 运行钟）**——语义动作表 `apps/agent-city/ui/src/game/input/semanticActionMap.ts`（`RUN_SEMANTIC_ACTION_MAP_V1`，含方向键转向）由 `codeGameSessionV2.ts` 注入，游戏侧 `games/miami-flight/src/run.ts` 新增 `flightInputFromActions`；任务计时改读宿主 `context.clock.activeRunMs()`（`games/miami-flight/src/missionClock.ts` 保留记账但不再读 `performance.now()`）。既有 `flightInputFrom` 行为未变（I-8）。**未达成项**：边沿事件 `onAction` 与手柄映射本轮未接线，真机 A7 / A8 待做。 | `feat(city-game-sdk): add semantic input actions and an active run clock` |
| **W-G** | 存档与成绩档案接线 + 可信回执 | W-B | 成绩落盘可读回；结局绑定世界指纹；规则证据可复算 **本轮状态：⛔ 未开始（仅身份面部分落地）**——回执身份面已进 `code-game.state` 窄面与 Rust app.log 判定行（`apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts`、`apps/desktop/src-tauri/src/city_run_window.rs:328-329`）；但**存档与成绩档案接线未做、规则证据（穿环序列可复算）未做**，`city_game_run_outcomes` 表也尚未新增身份列（未做表结构迁移）。 | `feat(runner): persist run outcomes with replayable rule evidence` |
| **W-H** | 声明式载具进入正式入口 | W-E | `VehicleProfileV1` 实例可驱动正式玩法；VTOL preset 补齐 **本轮状态：⛔ 未开始**——`VehicleProfileV1` 仍只在内核侧（`games/miami-flight/src/FlightSimulation.ts` 的 `vehicleFlightParams`），正式入口不消费；VTOL preset 仍缺（D-14 的等价性基线也未补）。 | `feat(flight): drive the formal entry from a declared vehicle profile` |

### 6.1.1 W-C 实施约束（D-13 裁定后）

> **裁定（D-13）**：`physics` 面的**公开坐标单位是米**；碰撞索引的**内部空间保持引擎原生的布局单位不变**；两者之间只有**一层薄换算适配**。下面的 C-1…C-14 是 W-C 的实现约束，验收与测试计划都按它们写。

| # | 约束 | 依据 / 验收锚点 |
|---|---|---|
| C-1 | **公开单位 = 米**：`physics.sweep` / `physics.overlap` 的入参（`from` / `to` / `halfLength` / `halfWidth` / `halfHeight`）与返回的 `contact.point` 全是米 | 与 `WorldAPIV2` 一致（F-20、F-22）；与 SDK 类型注释 "world metres" 一致；与 Scene Overlay 的 `positionMeters` 一致（F-43） |
| C-2 | **索引内部空间 = 布局单位**：**不重建索引、不复制几何**。换算发生在 `packages/city-game-sdk/src/surface` 之上的一层薄适配——把查询位姿与体半长折算进索引空间跑既有 `CollisionIndex`，再把 `contact.point` 折算回米 | 与 legacy Flight/Driving 共用同一份索引与同一套算法（F-25、F-27）；D-2 的"同一套算法、同一份 solid 描述"保持成立，legacy 路径零改动 |
| C-3 | **比例单一来源**：折算比例只能取自 `@oh-agent/city-sdk/scale` 的 `METERS_PER_UNIT`（并用其现成的 `m()` / `toMeters()`），**禁止**在 SDK、游戏包、宿主三处各硬编码 2 或 0.5 | F-26、F-43；`packages/agent-vitals-city-sdk/src/scale.ts:7-16` |
| C-4 | **缩放集合有穷举**：折算 `from` / `to` / `halfLength` / `halfWidth` / `halfHeight` / `contact.point`。**不折算** `lastSafeFraction`（长度前缀的比例）、`toi`（扫掠参数）、`normal`（方向）、`status` / `reason` / `revision` / `tests`；**不动** `limits.skin` 与各预算（它们是索引空间量） | `packages/city-game-sdk/src/surface/collisionIndex.ts:21-27`（`skin` / `lastSafeFraction` / `contact` 形状） |
| C-5 | **实体集必须含 Overlay 的显式 collider**：城市实体来自引擎冻结静态固体编译器（F-25）；Overlay 侧**只把作者显式声明的 `kind:"collider"` 对象**按 `positionMeters` / `sizeMeters`（米）折算进索引空间后并入**同一份索引**；**模型对象不派生碰撞体**（D-15） | F-41、F-45、F-46；`packages/agent-vitals-city-sdk/src/types.ts:170`（"Visual models never become colliders implicitly"）；预算见 F-47 |
| C-6 | **冻结时机晚于 Overlay 挂载**：碰撞索引的冻结必须发生在 `useCodeGameRun` 完成 overlay 挂载之后；早于挂载构建的索引不含用户造物 | F-39 的挂载顺序（挂载后等 rendered，≤60 s）；RUN-02A 已给出可复用的挂载点 |
| C-7 | **fail-closed 语义不变**：索引构建失败（预算溢出 / 非法输入）→ `physics` 面**显式不可用**（不返回空集合）；`unresolved` 不得被当作 `clear`；不得退化成"没有障碍" | §7 I-3、I-4；`collisionIndex.ts` 的 `buildVersionedCollisionIndex` 失败即 `unresolved` |
| C-8 | **不新开口子**：不提供通用 raycast / overlap / mesh 碰撞；几何单源保持在 `city-game-sdk/surface`，本轮只加"换算适配 + 装配" | D-b（§2.3） |
| C-9 | **权限**：复用 `world.read`，**不新增** `physics.read` | D-3 |
| C-11 | **地形采样必须单位自洽**：W-B 注入的采样器**以米为入参、返回米**；宿主适配层负责米↔布局单位的双向换算（与碰撞适配同一比例、同一单源 C-3）。`terrainSample` 的现状是返回布局单位（F-44），必须在 W-B 内修正——否则 C-1 的"公开面一律米"只是纸面成立 | F-44；`packages/agent-city-sdk/src/scale.ts:10-13`（`m` / `toMeters`） |
| C-10 | **换算必须被回归钉住**：同一座建筑，米制查询与（折算回布局单位的）索引空间查询必须命中**同一个 obstacleId**；`contact.point` 在米制下与索引空间折算后**逐位一致**；`lastSafeFraction` / `toi` / `normal` 换算前后**逐位相同**；用未折算的布局单位数据直接查询**不得**误命中 | C-1…C-4；测试见 T-U3 |
| C-12 | **Overlay solids 走代理通道，不进结构通道**：并入 `sceneSolids`（代理）而非 `obstacles`（结构），id 用独立前缀避免 `duplicate-static-solid-id`；**不得**升级成 `RoadPassabilityAudit` 的精确阻塞证据 | `apps/agent-city/ui/src/game/driving/audit/RoadPassabilityAudit.ts:14, :71, :80-87`；`apps/agent-city/ui/src/engine/surface/compileCitySolidInputs.ts:64-68` |
| C-13 | **不二次 acquire 冻结源**：宿主复用 prepare 阶段 `gameScenePort.capture` 的 `staticWorld.readWorld()` 作为编译器输入 | F-48；运行期再取会撞 `canAcquire` 的 busy，二次 acquire 会长期冻结城市写入 |
| C-14 | **run 期间 Overlay 变更即 fail-closed**：`useCodeGameRun` 只等到一次 `rendered`；索引冻结后 overlay 若再 reconcile，`physics` **不得**静默使用过期实体集——要么禁止 run 期间变更，要么变更即把 `physics` 置为显式不可用 | `apps/agent-city/ui/src/run/useCodeGameRun.ts:96-105`；C-7 |

**给游戏包的接口约定**：`physics` 面的单位是米；游戏包内部状态用什么单位由游戏包自决（Flight 内核目前是布局单位），**在调用 `physics` 时折算一次**即可——`m()` / `toMeters()` 是乘除常量，在 IEEE754 双精度下**精确无损**（`×2` 精确，`×2` 后 `÷2` 精确复原）。SDK 不要求游戏包知道 City 的单位比例。
**顺序建议**：W-A 已由 RUN-02A 落地，不再占用本轮顺序。剩余顺序：**先做 W-B 与 W-C（解锁真实碰撞）**，再做 W-E 的最小可玩版本，然后 W-D/W-F/W-G，W-H 最后。**W-E 的验收现在只差碰撞与地形**——Overlay 侧已经就绪（F-41 说明它"看得见但撞不到"，正是 W-C 要补的那一半）。

**不一次性做完的理由**（初稿已指出，此处确认）：W-C/W-D/W-F 是新 SDK 面，一次性铺开会同时改动 `api/`、`host/`、`surface/`、游戏包与 Runner 权限面，回归面过大。W-C 与 W-E 打通后即构成一个可验收的"真实飞行"增量。

### 6.2 TypeScript

| 文件 | 改动 | 工作包 |
|---|---|---|
| `packages/city-game-sdk/src/api/types.ts` | 新增 `PhysicsAPIV1` / `PhysicsQueryV1` / `CollisionResultV1` / `CameraAPIV1`；`InputAPIV1` 加 `action` / `onAction`；`ClockAPIV1` 加 `activeRunMs` | W-C / W-D / W-F |
| `packages/city-game-sdk/src/api/v2.ts` | `GameContextV2` 加 `physics?` / `camera?` | W-C / W-D |
| `packages/city-game-sdk/src/host/codeGameHost.ts` | 装配新面；`physics` 依赖宿主注入的 `CollisionIndex`；`camera` 依赖宿主注入的相机控制器 | W-C / W-D |
| `packages/city-game-sdk/src/host/codeGameHostV2.ts` | 权限白名单与新面一一对应；`activeRunMs` 接到运行钟 | W-C / W-D / W-F |
| `packages/city-game-sdk/src/host/codeGameHostV2.ts` | 确认 `terrainSample` 已走 `call("terrain.sample", …)` 权限包装（SDK 侧本就独立权限）；**W-B 的改动点在 Rust 支持集，不在 SDK** | W-B |
| `packages/city-game-sdk/src/surface/collisionIndex.ts` | 复用现有 `CollisionIndex`；**不改几何语义**；如需"载具 vs 静态集"的便捷入口，加薄封装而不复制算法 | W-C |
| `apps/agent-city/ui/src/engine/surface/compileCitySolidInputs.ts` | 按 D-13 裁定决定是否加米制换算层；**不得在编译器内改几何算法**（F-25/F-27） | W-C |
| `apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts` | 注入 `physics`（引擎冻结编译器产物）、`camera`、`storage`；**Scene Overlay 接入已由 RUN-02A 在 `useCodeGameRun` 侧单独完成** | W-C / W-D / W-G |
| `apps/agent-city/ui/src/run/runnerFrozenWorld.ts` | ✅ RUN-02A 已落地：冻结世界解析 + W05 投影 + fail-closed | W-A（完成） |
| `apps/agent-city/ui/src/run/boot.ts` / `apps/agent-city/ui/src/run/useCodeGameRun.ts` / `apps/agent-city/ui/src/game/codeGameHost/cityRuntimeCalls.ts` | ✅ RUN-02A 已落地：boot 身份校验、冻结世界挂载、两个只读窄面调用 | W-A（完成） |
| `apps/agent-city/ui/src/acceptance/` + `apps/desktop/src-tauri/src/acceptance_hooks.rs` | ✅ RUN-02A 已落地：验收叠层（`OH_AGENT_ACCEPTANCE=1`，默认关闭） | W-A（完成） |
| `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts` | 场景快照携带 SolidInput 摘要或实体集 revision；**不改 objects 的地块语义**（下游有依赖） | W-A / W-C |
| `apps/agent-city/ui/src/game/input/`（新增：宿主输入映射） | 语义动作映射表；原始键码保持兼容 | W-F |
| `games/miami-flight/src/run.ts` | 用 `physics` 做碰撞、`camera.follow(planeId)` 显式跟随、写俯仰滚转、用 `clock.activeRunMs()` 做任务计时 | W-E |
| `games/miami-flight/src/trial.ts` | 赛道改为障碍感知；地面判定改用真实地形；穿环判定用连续轨迹 | W-E |
| `games/miami-flight/src/RaceCourse.ts` / `games/miami-flight/src/RaceMission.ts` | 障碍感知赛道生成与通关规则（**留在游戏包**） | W-E |
| `games/miami-flight/src/profilePort.ts` | 宿主 `storage.game` 落地后把 native tier 切到真存储（已有 TODO 注释） | W-G |
| `games/miami-flight/src/FlightSimulation.ts` | **不改**（GR-04 锁死）。载具参数化已在 `vehicleFlightParams` | W-H（只改调用方） |

### 6.3 Rust

| 文件 | 改动 | 工作包 |
|---|---|---|
| `apps/desktop/src-tauri/src/city_run_window.rs:33` | `SUPPORTED_RUN_PERMISSIONS` 按 §5.6 扩展；**先实现后放开** | W-B |
| `apps/desktop/src-tauri/src/city_run_window.rs`（`runner_bootstrap` / `run_plugin_request`） | ✅ RUN-02A 已落地：`source` 扩为 7 键（含 `sceneDigest` / `worldPackage`）、新增 `city.game.run.world.read` 与 `.asset` 两个只读窄面 | W-A（完成） |
| `apps/desktop/src-tauri/src/city_runtime.rs` | ✅ RUN-02A 已落地 `scene_digest` 列（F-42）；**剩余**：结束原因枚举与规则证据摘要 | W-G |
| `apps/desktop/src-tauri/src/city_game_install.rs` | 无（权限判定沿用 `requested_permissions`） | — |

### 6.4 提交与 issue

- 本 SPEC 评审通过后，**按 W-A…W-H 建 issue**，标题用 §6.1 表中的建议标题，描述引用本 SPEC 的事实编号（F-xx）与缺口编号（G-xx）。
- issue 建立后，把 issue 号回填到本 SPEC §6.1 表与 §5.6 权限表。
- 实施分支建议：每工作包一个 PR，标题前缀 `feat(runner):` / `feat(city-game-sdk):` / `feat(flight):`，PR 描述必须写明**旧合同、新合同、依赖、命令、成功与失败证据、未覆盖范围、回滚方法**，以及涉及的 schema、生成文件、golden 与资源变化（同解耦 SPEC §5）。

## 7. 不变量与竞态

| # | 不变量 |
|---|---|
| I-1 | 飞行物理内核逐位不变：legacy 路径的 GR-04 digest 基线必须通过（F-35）。**profile 路径无 digest 护栏**，W-H 改动前必须先补等价性基线（D-14）。 |
| I-2 | 单位显式且唯一：`physics` 公开面是**米**，索引内部是**布局单位**，转换只有一处薄适配（C-1…C-4）。**不得**让米制数据与布局单位数据在同一判定里混用，也**不得**在多处硬编码折算比例（F-25、F-26、F-43）。 |
| I-3 | 碰撞判定只用冻结实体集；实体集不可用时 `physics` 显式不可用，**不得**退化为"无障碍"。 |
| I-4 | `unresolved` 不得被当作 `clear`；游戏对不可判定的碰撞必须 fail-closed（保守失败）。 |
| I-5 | 相机由 Host 拥有：游戏只能请求跟随，不能取得相机对象；Run 结束时相机必然归还。 |
| I-6 | 任务计时只经 `clock.activeRunMs()`；`nowMs()` 不得参与胜负判定（F-12）。 |
| I-7 | 权限先实现后放开：声明了未实现权限的包在确认框之前被拒，绝不请用户批准没有实现的能力。 |
| I-8 | 原始键码输入保持兼容：既有 `flightInputFrom` 行为与测试不变。 |
| I-9 | 结局可绑定：每次结束的回执含结束原因、世界指纹与运行时间；无法取得指纹的结局标记为不可信，不得默认为可信。 |
| I-10 | 规则证据可复算：通关结论必须能由事件序列独立复算；复算失败的结局标 `unverified`。 |
| I-11 | 玩法规则不入 SDK：穿环顺序、漏环惩罚、通关条件、专属 HUD 与资产留在游戏包。 |
| I-12 | **冻结世界绑定 Run**：Runner 消费的世界必须是 Run 绑定的同一 cityRevision 的已提交内容；Overlay 损坏即 fail-closed，不得降级成空世界冒充成功（RUN-02A 已建立，F-38、F-39）。 |
| I-13 | **验收叠层默认关闭**：`OH_AGENT_ACCEPTANCE` 未置 `1` 时不注入任何脚本、页面行为逐位不变（F-40）；它是验收工具，**不是产品能力**，不得被游戏包依赖。 |

### 7.1 竞态与边界

| 场景 | 处理 |
|---|---|
| 慢帧（多固定步） | 物理按固定步推进；运行钟按真实墙间隔推进一次（不按步数跳变），与既有 `missionClock` 的 F23 语义一致。 |
| Runner 窗口被系统挂起 | `activeRunMs()` 的推进策略见决策点 D-4；无论策略如何，必须与 HUD 展示一致。 |
| 运行中 City 被编辑（revision 变化） | 沿用 RUN-01：Run 落 `stopped`，Runner 自停显示"运行已撤销"（RUN-01 §8.2）。本轮不新增路径。 |
| 运行中 Scene Overlay 被提交 | 已提交的 overlay 是快照的一部分；本 Run 继续用启动时的快照（RUN-01 §8.2 "布局冻结"语义），下一 Run 才可见新提交。 |
| 实体集编译预算溢出 | `physics` 不可用；游戏读显式状态并 fail-closed（不得静默无碰撞）。 |
| 相机净空未决（`unresolved`） | 相机保持上一认证位（`held`），不作为世界失效上报。 |
| 同时两个 Run | `active_slot` 唯一约束 + `game_activity_busy`（RUN-01 §6.2 步 2），本轮不变。 |
| 飞行中窗口关闭 | Run 落 `stopped`，注册表条目 `Drop` 释放（RUN-01 I-7）。 |

## 8. 测试计划

### 8.1 TypeScript

| # | 测试 | 位置 |
|---|---|---|
| T-U1 | `physics.sweep` 对"撞楼/擦楼/穿过"三种情形给出正确 `contact` 与 `lastSafeFraction`；`unresolved` 不降级为 `clear` | `packages/city-game-sdk/tests/`（新增 `physics.test.ts`） |
| T-U2 | 实体集不可用时 `physics` 显式不可用；游戏拿到的是状态不是空集合 | 同上 |
| T-U3 | **单位换算（钉住 D-13 的实现）**：同一座建筑，米制查询与折算回布局单位的查询命中**同一个 obstacleId**；`contact.point` 在米制下与索引空间折算后逐位一致；`lastSafeFraction` / `toi` / `normal` 换算前后逐位相同；用未折算的布局单位数据直接查询**不得**误命中 | 同上（`packages/city-game-sdk/tests/physics.test.ts`） |
| T-U4 | `camera.follow` 指定实体后，相机不再跟随首个生成实体；Run 结束相机归还 | 同上（新增 `camera.test.ts`） |
| T-U5 | `clock.activeRunMs()` 在慢帧下按墙间隔推进而非按固定步跳变；`nowMs()` 语义不变 | 同上（新增 `clock.test.ts`） |
| T-U6 | 语义动作映射：键盘与手柄映射到同一动作名；原始键码仍可用（向后兼容） | 同上（新增 `input-actions.test.ts`） |
| T-U7 | 权限支持集扩展后，`terrain.sample` / `storage.game` / `audio.play.assets` 在 Runner 允许、在未实现处仍拒绝 | `packages/city-game-sdk/tests/permissions.test.ts`（扩展）+ `apps/desktop/src-tauri` 侧测试 |
| T-U8 | `zone.entered` 发射端：实体进入 volume 时触发一次，payload 形状符合既有类型 | `packages/city-game-sdk/tests/host-v2.test.ts`（扩展） |
| T-U9 | 正式入口在**有建筑**的世界里撞楼失败；在真实地形上触地失败；连续轨迹穿过环才计分 | `games/miami-flight/tests/flight-run.test.ts`（扩展，复用 `compileWorldFixtureV1` 夹具） |
| T-U10 | GR-04 digest 基线不变 | `games/miami-flight/tests/gr04-equivalence.test.ts`（**必须原样通过**） |
| T-U11 | 穿环顺序/漏环惩罚/通关条件的事件序列可被独立复算；复算失败 → `unverified` | `games/miami-flight/tests/`（新增） |
| T-U12 | 成绩档案经宿主存储读写一致；未知版本只读降级（沿用 `profilePort` 既有语义） | `games/miami-flight/tests/`（新增） |
| T-U13 | **Overlay 显式 collider 进入碰撞实体集**：提交一个带 `kind:"collider"` 的 Scene Overlay 对象后，碰撞查询能命中它（obstacleId 前缀可辨）；**只放模型对象不得命中**（D-15）；索引冻结时机晚于 overlay 挂载（C-5、C-6、C-12） | `packages/city-game-sdk/tests/physics.test.ts`（扩展 `apps/agent-city/ui/tests/runner-frozen-overlay-mount.test.ts`） |

### 8.2 Rust

| # | 测试 | 锁定 |
|---|---|---|
| T-R1 | `SUPPORTED_RUN_PERMISSIONS` 扩展后，`unsupported_run_permissions` 对新权限返回空、对未实现权限仍返回该项 | §5.6；F-28 |
| T-R2 | Runner bootstrap 的 `source` 含已提交世界快照/Scene Overlay 引用，且**不含** grant、权限、字节 | W-A |
| T-R3 | 回执落库：结束原因枚举与世界指纹字段写入；不可信结局带标记 | I-9 |

### 8.3 回归（必须全绿）

命令以仓库现有脚本与 `.github/workflows/verify.yml` 的实际调用为准（**不要**用裸 `node --test`——两个包的测试都需要 `--experimental-transform-types` 与 `scripts/mecha-ts-register.mjs` 注册钩子）：

- Flight 单测：`npm test --prefix games/miami-flight`（含 GR-04 基线）
- Game SDK 单测：`npm test --prefix packages/city-game-sdk`
- City UI 类型检查：`npm run typecheck --prefix apps/agent-city/ui`（含 `pretypecheck` 的 generator identity 校验）
- 宿主运行时回归：`npm run verify:game-runtime-host --prefix apps/agent-city/ui`（覆盖 `game-runtime-host` + `builtin-games-registry`）
- RUN-02A 冻结世界回归：`node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/runner-frozen-world.test.ts apps/agent-city/ui/tests/runner-frozen-overlay-mount.test.ts apps/agent-city/ui/tests/acceptance-overlay-view.test.ts apps/agent-city/ui/tests/code-run-boot.test.ts`（CI `verify.yml` 的"正式 Runner 合同"步骤）
- 其余宿主回归（CI 未并入 npm script，需显式调用）：`node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/preview-launch-poller.test.ts apps/agent-city/ui/tests/code-game-session-v2.test.ts apps/agent-city/ui/tests/game-storage-migration.test.ts`
- app-sdk 合同：`npm run verify:contracts --prefix packages/agent-vitals-app-sdk`
- Desktop：`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib`
- 守卫：GR-01（零 `miami` 标识符扫描）与 i18n 目录守卫——**注意：本仓内未找到对应脚本或 CI job**（`docs/CITY_REPO_SPLIT_PREP_2026-12-05.md:48` 记为"随包迁新仓 CI"）；实施前须确认其现居何处，确认前不得声称该守卫已覆盖本轮改动
- 预览回归：四个模板预览行为不变（RUN-01 A12）

## 9. 真机验收

> 前置：先做**探针**（同 RUN-01 §10.1 的教训）——`Scene Overlay` 消费与 `physics` 注入都是首次进入生产路径，先用最小探针确认可编译、可连接、可失败关闭，再做完整接线。

| # | 操作 | 预期 |
|---|---|---|
| A1 | 正式安装 Flight 后从 City 启动（确认框选 Yes） | Runner 窗口打开，Flight 在跑（非改名壳） |
| A2 | 场景里有建筑时朝楼飞 | 撞楼 → 失败结束，理由可辨（`crash`） |
| A2b | 在 City 里放一个**带 collider 的**物体并提交（Overlay 实体），朝它飞 | 撞上 → 失败结束。**显式 collider 必须在碰撞实体集里**（C-5、C-6）；看不见却撞不到算不通过。**只放模型（无 collider）撞不到是合同行为，不是缺陷**（D-15） |
| A3 | 低空贴地飞 | 触地失败（真实地形高度，不是常量） |
| A4 | 观察飞机姿态 | 俯仰与滚转可见，模型方向与航向一致 |
| A5 | 相机 | 始终跟随飞机；贴近建筑时不穿模；窗口关闭后相机归还 |
| A6 | 在 City 里创建一艘船并提交，运行 Flight | 该实体在游戏里可见（Scene Overlay 被消费） |
| A6b | 开 `OH_AGENT_ACCEPTANCE=1`，让主 City 与 Runner 并排 | 验收叠层把两侧相机对准同一 overlay 实体并提亮，HUD 读出 worldUnits 与 meters 两套坐标——**这是 A6 的对照手段**（F-40） |
| A7 | 慢帧（人为压低帧率）下跑完一次 | 任务倒计时与真实耗时一致，不因固定步跳变 |
| A8 | 手柄/键盘 | 两者产生同样的玩法动作 |
| A9 | 通关 | 结果面板显示成绩；成绩写入后重新运行仍在 |
| A10 | 运行中停用安装 / 改 City revision | Runner 自停并显示"运行已撤销"（RUN-01 语义不变） |
| A11 | 运行中关窗 | Run 落 stopped，slot 释放，可再次启动 |
| A12 | 预览回归 | 四个模板预览仍 `finished/success` |
| A13 | 声明了未实现权限的包 | 在确认框之前被拒（`game_permission_unsupported`），不弹框 |

证据目录：`artifacts/acceptance-<日期>/run02/`（截图、回执行、日志）。macOS/Windows 真机由 #77 跟踪；本轮执行平台在验收记录中如实声明。

## 10. 提交与检查

### 10.1 提交序列

| # | 提交 | 内容 |
|---|---|---|
| D-0 | 本 SPEC | 草案，评审后修订为 v1.0 |
| A-1 | W-B | Runner 权限面扩展（先实现后放开） | ✅ **已提交**（分支 `feat/run02-closeout` 的基线提交）
| A-2 | W-C | `physics` 面 + 冻结实体集注入 + 单位契约测试 | ✅ **已提交**（分支 `feat/run02-closeout`，待评审）
| A-3 | W-E（第一段） | 正式入口接真实地形与建筑碰撞 | ✅ **本分支已实现（未提交/待评审）**——分支 `feat/run02-closeout`
| A-4 | W-D | 受控相机面 | ✅ **本分支已实现（未提交/待评审）**——分支 `feat/run02-closeout`
| A-5 | W-F | 输入语义层 + 运行钟 | ✅ **本分支已实现（未提交/待评审）**——分支 `feat/run02-closeout`
| A-6 | W-G | 存档与可信回执 | 🟡 **部分落地，已提交**（分支 `feat/run02-closeout`，待评审）——身份面已进回执窄面与判定行；存档接线与规则证据未做。
| A-7 | W-A | ✅ **已落地**：RUN-02A / PR #80（`7ee25948`，提交 `1d1b8b7d` / `892a3b63` / `55e43d79`） |
| A-8 | W-H | 声明式载具进入正式入口 | ⛔ **未开始**

### 10.2 检查

| 对象 | 命令 |
|---|---|
| Game SDK 单测 | `npm test --prefix packages/city-game-sdk` |
| Flight 单测 | `npm test --prefix games/miami-flight` |
| City UI 类型检查 | `npm run typecheck --prefix apps/agent-city/ui` |
| 宿主运行时回归 | `npm run verify:game-runtime-host --prefix apps/agent-city/ui` |
| RUN-02A 冻结世界回归 | `node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/runner-frozen-world.test.ts apps/agent-city/ui/tests/runner-frozen-overlay-mount.test.ts apps/agent-city/ui/tests/acceptance-overlay-view.test.ts apps/agent-city/ui/tests/code-run-boot.test.ts` |
| 宿主回归（3 个无 npm script 的测试） | `node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/preview-launch-poller.test.ts apps/agent-city/ui/tests/code-game-session-v2.test.ts apps/agent-city/ui/tests/game-storage-migration.test.ts`（CI `verify.yml:496`） |
| Desktop 单测 | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` |
| Desktop lint | `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings` |
| app-sdk 合同 | `npm run verify:contracts --prefix packages/agent-vitals-app-sdk` |

### 10.3 PR 必须写明

- 旧合同 → 新合同（尤其是新增的 SDK 面与权限）。
- 依赖的工作包与 issue 号。
- 实际执行的命令与结果（成功与失败都要记）。
- 未覆盖范围与回滚方法。
- 涉及的 schema、生成文件、golden 与资源变化。
- 单位与时间契约是否被改动的明确声明。

## 11. 决策点（待评审裁定）

| # | 决策 | 建议 | 理由与代价 |
|---|---|---|---|
| D-1 | RUN-02 的 SDK 面是新建 `physics` / `camera`，还是扩 `world` | **新建独立面** | 合同面与 `world` 解耦，便于各自演进与测试；权限按 D-3 裁定（`physics` 建议复用 `world.read`，`camera` 单独开通）；代价是多两个合同面 |
| D-2 | 碰撞实体集来源 | **引擎冻结静态编译器产物**（F-25） | 与 legacy Flight/Driving 同一套几何算法、同一份 solid 描述；坐标面按 D-13 换算或保持布局单位；代价是 Runner 侧多一次编译，需纳入预算 |
| D-3 | `physics` 用独立权限还是复用 `world.read` | **复用 `world.read`**，不新增权限 | 碰撞数据是世界的子集；代价是权限粒度变粗 |
| D-4 | `activeRunMs()` 在 Runner 窗口被挂起时是否继续走 | **继续走**（墙钟语义），并把暂停显式化为 `paused` 状态 | 任务倒计时的直觉语义是墙钟；代价是挂起期间任务仍在流失 |
| D-5 | 相机是"跟随实体"还是"游戏提供目标点" | **跟随实体 + 可选 lookAt 参数** | 载具相机内核已是"跟随目标 + 注入查询"模型；代价：游戏不能完全自由接管镜头 |
| D-6 | Scene Overlay 的消费方式 | **复用 W05 Scene Runtime**，不新建世界状态协议 | **已由 RUN-02A 实现并验证**（F-39：投影为 W05 `WorldSceneCandidateProps`，`viewRole: "base"`），无需再裁定 |
| D-7 | 音效与存档是否进本轮 | **进**（W-G） | 完整玩法的一部分；代价是权限面扩大，需先实现后放开 |
| D-8 | 语义输入动作的默认命名与映射 | 采用 §5.3 的默认集，宿主可配置 | 宿主侧映射表集中在输入层，不散落各游戏 |
| D-9 | 穿环玩法规则是否上收到 SDK | **不上收**，留游戏包 | 规则属于玩法；SDK 只提供 `zone.entered` 与连续轨迹判定原语 |
| D-10 | 载具物理是否强制所有游戏依赖 | **不强制**；载具数据面在 `agent-vitals-city-sdk`，物理库为可选 runtime | 与初稿结论一致 |
| D-11 | 本轮是否承诺跨平台真机 | **不承诺**，由 #77 跟踪 | 与仓库现行做法一致 |
| D-12 | W-A 与 W-C/W-E 的并行度 | **可并行**，但合并验收 | 两组改动文件不重叠；代价是验收需等两者齐备 |
| **D-13** | **`physics` 面的坐标单位** | ✅ **已裁定：公开面用米；索引内部保持布局单位；两者之间只有一层薄适配** | 三条决定性依据：① **SDK 的世界面本来就是米**（F-20、F-22），`world.terrainSample` 与 `physics` 不同单位会让同一个 tick 里混两套坐标；② **SDK 类型注释自己写的是 "world metres"**（`api/types.ts:18`、`:35`），公开合同不该自相矛盾；③ **Scene Overlay 的坐标是 `positionMeters`（米，F-43）**，而 W-C 必须把 Overlay 实体并入碰撞实体集（F-41），归一化的目标只能是米。**实施中又发现第 4 条**：`terrainSample` 是公开世界面里唯一的单位泄漏——它返回布局单位，而同一次快照的其它查询是米（F-44）；这既坐实了"公开面必须显式钉单位"，也把"修掉它"并入 W-B。**代价**：宿主需一层换算适配（薄包装——不重建索引、不复制几何，legacy 路径零改动）；游戏包若内核用布局单位，须在调用 `physics` 时折算一次（乘除精确无损）。完整约束见 §6.1.1 C-1…C-14 |
| **D-14** | **profile 路径是否需要等价性基线** | **需要，W-H 之前先补** | GR-04 只覆盖 legacy `flightParamsFor` 路径（F-35）；W-H 改的正是未覆盖的 `vehicleFlightParams` 路径。代价：多一份基线测试；收益：避免 profile 物理无声漂移 |
| **D-15** | **Overlay 的模型对象是否可撞** | ✅ **已裁定（2026-12-09，用户裁定）：只认显式 `collider`，模型不派生碰撞体** | 依据：① SDK 合同 `packages/agent-vitals-city-sdk/src/types.ts:170` 明写 "Visual models never become colliders implicitly"，改它要连带改 creator 通道与 `RoadPassabilityAudit` 的 exact/dynamic 分工，超出 RUN-02 范围；② Scene V2 原生支持 ≤256 个 collider，且已有 `compileCreatorSceneColliders` 同构先例（F-45、F-46）；③ project catalog 的 `boundsMeters` 是**可选**字段（`packages/agent-vitals-city-sdk/src/validate.ts:562, :586`），按它派生会让"同一个模型有时撞得到、有时撞不到"；④ 逐模型派生盒易撞穿 60,000 的 build 预算，按 C-7 会让 `physics` **整面**不可用（F-47）。**代价**：A2b 必须放带 collider 的物体；只放模型仍然"看得见但撞不到"——需要给 code-game-builder 的创作指引补一句"要能撞就加 collider" |

## 12. 已知缺口与后续队列

| 项 | 内容 | 归属 |
|---|---|---|
| 资产流的剩余缺口 | world-package 内文件已可读（F-37）；**玩家自制 GLB 的完整下载/预算**仍未覆盖 | 后续（宿主面） |
| 空中竞速 / 无人机物流 / 太空探索等派生玩法 | 复用本轮 SDK 面，只写玩法规则 | 后续 |
| 通用 raycast / mesh 碰撞 | 本轮不提供（D-b） | 后续（若确有需求另立 SPEC） |
| 动画与挂载点 | `EntityAPIV1` 无动画/挂载面 | 后续 |
| 声明式 UI 组件 | `setHud` 仍是自由快照 | 后续 |
| 战棋 / 塔防的空间查询 | 复用 `world.volumes` + `physics` | 后续 |
| 完整第三方代码沙箱 | Runner 仍是同 Realm，非沙箱 | 后续（RUN-01 §5.6 已声明） |
| F43 Linux 网络进程累积 | 与 RUN-02 并行 | #74 |
| F16 B1–B6 / 跨平台 / F31 | 与 RUN-02 并行 | #76 / #77 / #78 |

## 13. 风险

| # | 风险 | 应对 |
|---|---|---|
| R-1 | Scene Overlay 消费依赖 W05，W05 未就绪则 RUN-02 验收缺口无法闭合 | W-A 单独 PR，先做探针；W-C/W-E 不阻塞 |
| R-2 | 实体集编译在真实城市上超预算 → `physics` 不可用 | 编译预算与 `unresolved` 语义已有（F-25）；真机记录覆盖率 |
| R-3 | 单位混用导致碰撞盒差 2 倍（F-26） | I-2 不变量 + T-U3 专项测试 |
| R-4 | 改物理内核破坏 GR-04 基线 | I-1；内核禁改清单（§6.2） |
| R-5 | 新增 SDK 面扩大攻击面（游戏能查询全城几何） | 权限可单独开通；查询有预算与 fail-closed 语义；不暴露宿主私有数据 |
| R-6 | 权限面一次放开过多，用户被要求批准未实现能力 | I-7；先实现后放开；A13 验收 |
| R-7 | 相机面让游戏拿到过多控制权 | 相机由 Host 拥有；游戏只能请求跟随与 lookAt |
| R-8 | "Host 记录成功"被误读为"玩家通关已验证" | I-10 规则证据复算；结论降级为 `unverified` 时显式标注 |
| R-9 | 语义输入层破坏既有键码兼容 | I-8；原始键码保留；`flightInputFrom` 测试不破 |
| R-10 | 玩法规则上收到 SDK 导致 SDK 膨胀 | D-9；§4.2 归属判据逐条评审 |

## 14. 验收状态

> **本文不再声称 RUN-02 全部完成。** 截至 2026-12-11（分支 `feat/run02-closeout`）：P0 全部落地，P1 的 6 / 7 / 8 / 9 / 11 已落地，**第二轮收口（宿主原子结算 + 结构化回执 + 前端按回执展示）已落地**（§16），W-G 与 W-H 未开始，**真机验收未做**。

- ✅ **已完成**：静态事实核验（§2.1，**48 条**带位置的事实）、缺口推导（§2.2，12 条）、外部评审差异记录（§2.3）；W-A（RUN-02A / PR #80）；W-B、W-C、W-D、W-F（语义动作名 + 运行钟）；W-E 的**代码与契约测试**层面。
- 🟡 **部分完成**：W-E 的**障碍感知赛道生成器未接入正式入口**（正式入口继续用确定性环形赛道 + 碰撞面安全校验），**完整穿环通关未做真机验收**；W-F 的**边沿事件 `onAction` 与手柄映射未接线**；W-G 的**身份面已落地**（回执窄面 + Rust app.log 判定行 + `city_game_run_outcomes` 的 `terminal` 互斥终态列 + 宿主原子结算与结构化回执，见 §16），但**存档与成绩档案接线、规则证据复算**仍未做。
- ⛔ **未开始**：G-02（公开世界面的碰撞几何保真度）、G-09（音效与存档权限面）、G-10（`zone.entered` 发射端）、G-12 与 W-H（声明式载具进入正式入口 / VTOL preset）。
- ⏳ **待验收**：§9 真机验收 A1–A13 **一项未做**——本轮没有在可交互桌面完成一次完整穿环通关，也没有保留运行回执与截图证据。**本文不声称任何真机项已通过。**
- ⚠️ **已知未修的同类问题**：场景 solids 采集仍不认 `userData.cityDrivingNonSolid` 标记（机场跑道 / 滑行道等贴面薄层仍可能被采集成极薄实体）；全面尊重该标记会改变既有驾驶碰撞实体集，属既有碰撞基线面，需单独评审，本轮只在 §15 点名、未改。
- 📌 **裁定状态未变**：D-13、D-15 已裁定并已按实现落地；D-6 已由 RUN-02A 落地；§11 其余裁定与 §6.4 的 issue 拆分仍未做。
- 下一阶段顺序（沿用 RUN-01 验收记录 §5）：**RUN-02 规格审查 → W00 → W06 / COMM-02 → Alpha**。W-G / W-H 与 W00 的先后需在评审时一并裁定。

---

## 15. RUN-02 Closeout 实现记录（2026-12-10）

> 本节记录本轮（分支 `feat/run02-closeout`）落地的代码改动与对应测试，作为 §2.2 / §6.1 / §10.1 / §14 状态标注的证据来源。本轮的代码改动**已提交在该分支**（提交序列见 `git log`；本文不固化提交哈希）。**本轮未做真机验收**——§9 的 A1–A13 一项未执行；本节不声称任何真机项已通过。

### 15.1 P0：正式入口必须先能失败

| # | 改动 | 文件 | 证据（测试名） |
|---|---|---|---|
| P0-2 | 正式入口**强制**要求碰撞面：宿主没注入 → 运行失败（`flight_trial_collision_surface_unavailable`），不再出现「未验证成功」 | `games/miami-flight/src/run.ts`（`requireCollisionSurface: true`）、`games/miami-flight/src/trial.ts`；宿主注入点 `apps/agent-city/ui/src/game/codeGameHost/codeGameSessionV2.ts`（`compileRunPhysics`） | `games/miami-flight/tests/flight-run.test.ts`：「the formal flight-run entry spawns the plane and gates on the V2 host and finishes by input」（成功断言收紧为 reason 严格等于 `flight_trial_complete` 且 HUD `collisionSurface === "available"`）、「the formal entry fails the run when the host injects no collision surface」 |
| P0-3 | 地形采样失败显式处理：采样失败不再静默返回 0 高度；「地形未知」与「平地」分开 | `apps/agent-city/ui/src/game/codeGameHost/terrainSampler.ts`（新增 `TerrainSampleError`：`terrain_coordinates_invalid` / `terrain_sample_failed` / `terrain_height_invalid`）、`games/miami-flight/src/trial.ts`（`groundSurface: "terrain" \| "flat" \| "unknown"`；采样失败 → `flight_trial_terrain_unresolved`） | `apps/agent-city/ui/tests/terrain-sampler.test.ts`（7 个用例：米入米出 / 往返无损 / 有效高度 / 非法坐标 / 采样失败 / 非有限高度 / 可走性）；`games/miami-flight/tests/flight-run-real-world.test.ts`：「a terrain sample that cannot be read fails the run instead of flying over a flat plain」 |
| P0-4 | 碰撞结果校验：只在明确 `clear` 时放行，未知 status → `unresolved`（`physics_status_unknown:<status>`） | `games/miami-flight/src/collision.ts`（`createPhysicsProbe` / 新增 `createPhysicsOverlapProbe`） | `games/miami-flight/tests/flight-run-real-world.test.ts`：「an unknown collision status is never read as clear」 |
| P0-5 | 赛道安全性：用**同一张**宿主碰撞索引的 overlap 查询校验出生点、各检查点与走廊；被挡的检查点向上抬进净空，抬不上去 → `flight_trial_course_unsafe`，无法判定 → `flight_trial_course_unresolved` | 新增 `games/miami-flight/src/courseSafety.ts`（`checkCourseSafety`）；接线 `games/miami-flight/src/run.ts` 的 `courseSafety` 钩子；`games/miami-flight/src/trial.ts` 新增 `FlightCourseSafety` 钩子类型 | `games/miami-flight/tests/flight-run-real-world.test.ts`：「the formal entry refuses to fly a course the frozen world says is blocked」 |

### 15.2 P1：把通用能力沉淀进 SDK / 宿主

| # | 改动 | 文件 | 证据 |
|---|---|---|---|
| P1-6 | **Camera 接线**：SDK 的 `CameraAPIV1` 此前**宿主侧零实现**；本轮补宿主实现与权限放行 | `apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts`（`follow` / `release` / `lookAt`，米制选项经 `m()` 换算成布局单位；显式请求优先于旧的「跟随第一个生成实体」隐式跟随）、`codeGameSession.ts`（`CodeGameRenderV1.camera`）、`codeGameSessionV2.ts`（注入 `CodeGameHostV2`）、`apps/desktop/src-tauri/src/city_run_window.rs`（`SUPPORTED_RUN_PERMISSIONS` 6 → 7 项，放行 `camera.control`）、`apps/desktop/src-tauri/src/run_confirm_dialog.rs`（补 `camera.control` / `terrain.sample` 的人话说明）、`games/miami-flight/game.manifest.json`（声明 `camera.control`）、`games/miami-flight/src/run.ts`（`context.camera?.follow(plane, { mode: "chase" })`，`onDispose` 里 `release()`） | `apps/agent-city/ui/tests/code-game-camera-port.test.ts`（3 个用例：跟随指定实体而非首个生成实体、跟随保持与 `release()` 后停止、`lookAt` 不夺走跟随目标）；Rust 权限单测 `unsupported_run_permissions_are_rejected_before_confirmation` **只断言了 `terrain.sample`，没有断言 `camera.control`**（见 §15.4） |
| P1-7 | **语义输入**：宿主语义动作表 + 游戏侧语义读取，原始键码仍可读 | `apps/agent-city/ui/src/game/input/semanticActionMap.ts`（`RUN_SEMANTIC_ACTION_MAP_V1`，含方向键转向）、`codeGameSessionV2.ts`（注入）、`games/miami-flight/src/run.ts`（新增 `flightInputFromActions`，读 `context.input.action("throttle" / "steer" / "pitch")`，语义层沉默时回退 legacy `flightInputFrom`） | `games/miami-flight/tests/flight-run.test.ts`：「the entry reads semantic actions and falls back to the legacy key mapping」（语义层生效、语义层沉默时回退 legacy 键码、legacy 映射本身未变）、「input mapping keeps ArrowUp as pitch and only lets the thrust alias fall back to throttle」；`flightInputFrom` 的导出与行为未变（I-8 / R-9 保持） |
| P1-8 | **运行钟**：任务计时改读宿主运行钟 | `games/miami-flight/src/run.ts`（`context.clock.activeRunMs()`，宿主无 clock 面时才回退本地墙钟）、`games/miami-flight/src/missionClock.ts`（保留记账逻辑，不再读 `performance.now()`） | `games/miami-flight/tests/flight-run.test.ts`：「mission clock credits a slow frame's wall gap once, not once per fixed step (F23)」 |
| P1-9 | **Preview 能力对齐**：Preview 与正式 Run **共用同一份** `compileRunPhysics` 编译链路与同一份冻结世界（不建第二套碰撞系统）；Preview 的结束结论带降级标记，Rust 侧把带 `unverified` / `degraded` / `preview` 标记的 success 判为 `unverified` 而不是 `win` | `apps/agent-city/ui/src/game/codeGameHost/codeGamePreviewV2.ts`（`frozenPhysics`）、`apps/desktop/src-tauri/src/city_runtime.rs`（`classify_run_result`）、`games/miami-flight/src/index.ts`（`flight_preview_shell:` 前缀） | `games/miami-flight/tests/flight-run.test.ts` 的 preview 壳用例；Rust 侧 `classify_run_result` 的既有单测只覆盖 win / timeout / loss，**降级 → `unverified` 的新分支没有专项断言**（见 §15.4） |
| P1-10 | **SPEC 回填**：即本文件 §2.2 / §6.1 / §10.1 / §14 / §15 | 本文件 | — |
| P1-11 | **可信运行回执**：`code-game.state` 窄面带**身份**；碰撞索引 revision 由宿主透出；Rust 侧把身份写进 app.log 判定行 | `apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts`（runId / buildId / contentDigest / cityId / cityRevision / worldRevision / snapshotDigest / interactionRevision / collisionRevision）、`codeGameSessionV2.ts`（`CodeGameRunV2.physicsRevision` 来自 `compileRunPhysics` 报告）、`apps/desktop/src-tauri/src/city_run_window.rs:328-329` | `apps/desktop/src-tauri/src/city_run_window.rs` 的回执落库单测（`record_run_outcome`）只覆盖落库语义；**身份行进 app.log 判定行没有专项断言**（见 §15.4） |

### 15.3 缺陷修复：纯视觉光束不得成为碰撞实体

- **根因**：城市静态世界的 solids 采集层 `apps/agent-city/ui/src/engine/surface/sceneSolids.ts` 的 `collectSceneSolids` 按**祖先家族名白名单**采集；灯塔组（`city-landmark-` 家族）里的 `role:"beam"` 光柱（两束 160 m 长的加色锥）被当成实体写进冻结实体集。
- **修复**：`apps/agent-city/ui/src/engine/render/buildingCompiler.ts` 给 `role:"beam"` 的网格打 `userData.cityVisualBeam = true`；`apps/agent-city/ui/src/engine/cityParts.ts` 给「全城之最」的探照光柱打同一标记；`sceneSolids.ts` 采集时跳过被标记的网格。沿用既有冻结世界编译链路，**未新建第二套碰撞系统**。
- **测试**：新增 `apps/agent-city/ui/tests/visual-beam-not-solid.test.ts`（3 个用例：「the lighthouse light beam is compiled as a visual-only mesh」「the frozen solid set contains the lighthouse body but never the light beam」「an unmarked mesh in a whitelisted family is still collected」）。
- **同类问题本轮未修（如实点名）**：场景 solids 采集目前仍不认 `userData.cityDrivingNonSolid` 标记——机场跑道 / 滑行道等贴面薄层仍可能被采集成极薄实体。全面尊重该标记会改变既有驾驶碰撞实体集，属既有碰撞基线面，需单独评审，故本轮只报告、未改。

### 15.4 本轮明确未做（不得当作已完成）

- **真机验收未做**：没有在可交互桌面完成一次完整穿环通关，也没有保留运行回执与截图证据；§9 的 A1–A13 一律「待验收」。
- **声明式载具**（`VehicleProfileV1` 进入正式入口、VTOL preset）未开始：`games/miami-flight/src/FlightSimulation.ts` 的 `vehicleFlightParams` 仍只在内核侧，正式入口不消费（G-12 / W-H）。
- **存档与成绩档案接线**（`storage.game` 权限、宿主注入 storage 端口）未开始（G-09 / W-G）。
- **`zone.entered` 发射端**未开始，仍只有类型（G-10）。
- **避障赛道生成器 `generateRaceCourse`**（`games/miami-flight/src/RaceCourse.ts`）未接入正式入口：它需要世界障碍盒列表（`FlightWorldPortV1`），而 SDK 的公开 `physics` 面只暴露查询、不暴露几何，本轮不为此新增第二个世界碰撞系统；正式入口继续用确定性环形赛道 + 碰撞面安全校验（抬升检查点）。
- **回执身份只进 app.log 判定行与 `code-game.state` 窄面**：`city_game_run_outcomes` 表尚未新增身份列（未做表结构迁移）。
- **公开世界面的几何保真度**（G-02）未做：`world.objects` 仍是地块级 AABB。
- **输入边沿事件 `onAction` 与手柄映射**未接线（G-07 的剩余部分）。
- **规则证据复算**（§5.5 / I-10）未做：通关结论仍不能由事件序列独立复算（G-11 的剩余部分）。
- **三处本轮新行为尚无专项测试**：`camera.control` 的权限放行（Rust 权限单测只断言了 `terrain.sample`）、降级运行判为 `unverified`（`classify_run_result` 既有单测只覆盖 win / timeout / loss）、回执身份行进 app.log 判定行。本轮只改了实现、未补断言，记为待补。

### 15.5 已执行的命令与结果

| 命令 | 结果 |
|---|---|
| `npm test --prefix games/miami-flight` | 27 passed / 0 failed（含 GR-04 digest 基线） |
| `node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/terrain-sampler.test.ts apps/agent-city/ui/tests/visual-beam-not-solid.test.ts apps/agent-city/ui/tests/code-game-camera-port.test.ts` | 13 passed / 0 failed |
| 宿主回归（§8.3 列出的 7 个文件：`code-game-session-v2` / `preview-launch-poller` / `game-storage-migration` / `runner-frozen-world` / `runner-frozen-overlay-mount` / `acceptance-overlay-view` / `code-run-boot`） | 与上一行合跑共 41 passed / 0 failed |
| `npm test --prefix packages/city-game-sdk` | 123 tests / 115 passed / **8 failed**——既有 Windows 基线失败（见 §15.6） |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` | **未取得结果**：编译成功（7 m 47 s），但测试二进制**启动即失败**——`agent_vitals_menubar_lib-*.exe` 退出码 `0xc0000139`（STATUS_ENTRYPOINT_NOT_FOUND，无任何用例输出，输出 `error: test failed, to rerun pass --lib`）。**Rust 侧本轮改动（权限支持集 / `classify_run_result` / 确认框文案 / 回执身份）本轮未在本地验证。** |
| `apps/agent-city/ui` 全量（`node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/*.test.ts`） | 本轮复核时在时间盒（280 s）内**未跑完**（命令超时），因此 §15.6 的 UI 失败数字沿用本轮记录，未逐项复核 |

### 15.6 已知基线失败（与本轮无关，本轮未新增）

- `packages/city-game-sdk` **8 项**：Windows 绝对路径的 ESM scheme（`ERR_UNSUPPORTED_ESM_URL_SCHEME`）与符号链接权限（`EPERM`），集中在 build-artifact 与 previewGame 用例。
- `apps/agent-city/ui` **13 项**：mecha 相关与合成城市布局相关（数字沿用本轮记录；本次复核时全量套件未在时间盒内跑完）。

---

## 16. 第二轮收口：宿主原子结算与结构化回执（2026-12-11）

> 本节记录分支 `feat/run02-closeout` 上的第二轮收口：把「正式 Run 的结束」从「前端先 stop、再异步上报胜负」改成「宿主在一个事务里裁定终态并落库、前端按宿主回执展示」。本节只写**已落地的代码**与**已执行的测试**；真机验收仍未做（§9 A1–A13 一项未执行）。

### 16.1 旧实现到底坏在哪（如实，含一处更正）

旧收尾顺序（`apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts` 的 `onStop`）：

```
stopRunnerRun() → 宿主 city.game.run.stop（Run 落 stopped）
      ↓（异步）
publish("code-game.state", { outcome, reason, … }) → 宿主核验并落 city_game_run_outcomes
```

**更正一处外部审查的描述**：外部审查称该顺序会让宿主把正常通关记成 `cancelled` 并拒收结算。**在 65b5a05a 上这条具体机制不成立**——65b5a05a 已区分 `RunStopReason::RunnerStop`（Runner 自停：**不**落终态）与 `HostStop`（宿主终止：落 cancelled / revoked），而前端走的 `city.game.run.stop` 属于 Runner 自停。Rust 用例 `runner_self_stop_does_not_preempt_the_finalize` 把这条语义钉死。

真正成立、且本轮修掉的是这三条：

| # | 旧实现的真实缺陷 | 本轮怎么修 |
|---|---|---|
| D-1 | **UI 不等宿主结论**：结局面板按客户端自己的 `telemetry.outcome` 立即展示「挑战成功」。宿主随后拒收结算（身份不吻合 / 城市 revision 漂移 / 结算失败）时，玩家看到的仍是胜利，而 DB 里没有这一局 | 收尾改为先 `finalize` 取回执，面板只按回执展示；拿不到回执一律按「结算未完成」，绝不显示成功 |
| D-2 | **结算与 Run 终止不同事务**：终态行落库与 Run 的 `status` / `active_slot` 释放是两笔写入，中途失败会留下「Run 已停但无终态行」或「终态已写但 Run 仍活跃」 | 终态裁定、终态落库、Run 终止、活动槽释放在**同一个 Immediate 事务**里完成，任一步失败整笔不落库 |
| D-3 | **终态没有互斥分类**：终态只能从 outcome 列反推，取消 / 撤销 / 过期 / 完成混在一张表里没有可判定的分类 | `city_game_run_outcomes` 增 `terminal` 列；四个互斥终态 `completed` / `cancelled` / `revoked` / `expired`，首个终态为准 |

### 16.2 新结算契约：宿主方法 `city.game.run.finalize`

- **唯一结算入口**：Runner 命令面白名单新增 `city.game.run.finalize`（`apps/desktop/src-tauri/src/city_run_window.rs` 的 `run_plugin_request`）。`code-game.state` **降级为纯遥测**——只写 app.log 的 `reported_*` 行，不再写 `city_game_run_outcomes`。
- **payload 键集（白名单，多一个键即 `game_argument_invalid`）**：`outcome`（`success` / `failure` / null）、`reason`、`buildId`、`contentDigest`、`cityId`、`cityRevision`；`runId` 可选（给了必须与窗口 label 匹配）。
- **回执形状（固定）**：`{ runId, terminal, result, outcome, reason, recorded, verified, code }`，经 `plugin_request` 信封回 `ok:true` + `result`。
- **事务内顺序**：① 身份核验 → ② 首个终态判定 → ③ 授权仍然有效 → ④ TTL 未过期 → ⑤ 是否可结算 → ⑥ 落终态行 + 终止 Run（`status` / `finished_at_ms` / `active_slot=NULL` / `stop_reason`）。

| terminal | 触发 | result | outcome | recorded | verified | code |
|---|---|---|---|---|---|---|
| `completed` | 声明被接受（`success`/`failure` → 规则判定 `win`/`loss`/`timeout`/`unverified`） | win / loss / timeout / unverified | success / failure | 首次 `true` | `true` | `ok` |
| `completed`（重复结算） | 已有 completed 终态 | 同首个终态 | 同首个终态 | `false` | `true` | `ok` |
| `cancelled` | 宿主终止（用户取消 / 窗口回收 / 清扫） | null | null | `true` | `false` | `game_run_cancelled` |
| `revoked` | 授权撤销（安装停用 / 卸载 / 绑定不吻合） | null | null | `true` | `false` | `game_run_cancelled` |
| `expired` | TTL 过期 | null | null | `true` | `false` | `game_run_cancelled` |
| 拒收（无终态） | 身份不吻合 / 城市 revision 漂移 | null | null | `false` | `false` | `game_run_mismatch` / `creator_city_revision_conflict` |

> **结算失败（DB 不可用）不出回执**：宿主在事务开始前就失败，`plugin_request` 信封回 `ok:false` + `error.code=creator_store_unavailable`，**没有回执**。前端把它按「未结算」处理（`settleRunWithHost` 捕获错误 → 回执留 `null` → 面板显示「结算未完成（creator_store_unavailable）」），终态行与 Run 行都不动（无半截数据）。

- `recorded` = 本次调用**新写入**了终态行（重复结算为 `false`）。
- `verified` = **这次结算声明**是否被宿主接受为结论（只有 `completed` 为 `true`）。宿主裁定的 cancelled / revoked / expired 是**宿主自己**的终态，不是对声明的接受，故 `verified=false`、`result=null`。
- `code` = `ok` / `game_run_cancelled` / 具体拒收错误码。前端只展示「既非 `ok` 也非 `game_run_cancelled`」的错误码（那才是玩家该看见的拒收诊断）。
- **诚实边界一**：`win/loss/timeout/unverified` 全部由 `classify_run_result(客户端的 outcome, 客户端的 reason)` 得出。宿主核验的是「这份声明来自被冻结的那份构建 / 城市 / revision」，**不独立复算玩家是否真的赢了**（规则证据复算仍未做，§16.6）。
- **诚实边界二**：`outcome=null`（本局无胜负）宿主只能记 `cancelled`，分不清「本局确实没有胜负」与「客户端没报」。
- **诚实边界三**：宿主虽把 `sceneDigest` 冻结在 `city_game_runs.scene_digest`，但 finalize payload 不带它 → **结算时不比对**；`snapshotDigest` / `interactionRevision` / `collisionRevision` / `worldRevision` 同理不参与核验（见 §16.3）。

### 16.3 字段分级：宿主验证 vs 客户端上报

| 字段 | 分级 | 说明 |
|---|---|---|
| `buildId` / `contentDigest` / `cityId` / `cityRevision` | **宿主验证** | 与 Run 行里激活时冻结的记录逐项比对：声明了就必须吻合；**声明缺项不算冲突**（Runner 可以不回显）；宿主没冻结过的身份被声明即拒绝（`game_run_mismatch`） |
| `content_digest` / `city_revision` | **宿主冻结值** | 激活时在同一个事务里落库，结算拿它当基准 |
| `worldRevision` / `snapshotDigest` / `interactionRevision` / `collisionRevision` | **仅客户端上报** | 只进宿主 app.log 的 `reported_*` 行，**不参与结算核验**，不得冒充可信证据 |

### 16.4 真实 IPC 链路测试（走 `handle_run_request` → `run_plugin_request` → `finalize_run_outcome`）

| 场景 | 用例名 |
|---|---|
| 正常通关 | `finalize_records_a_completed_win_and_terminates_the_run` |
| 重复结算 | `duplicate_finalize_reports_the_first_terminal` |
| 取消与结算竞争 | `finalize_before_cancel_keeps_the_completed_terminal`、`user_cancelled_run_is_never_settled_as_a_win` |
| 撤销后上报 | `revoked_authorization_is_never_settled_as_a_win` |
| 身份缺失或伪造 | `settlement_requires_the_reported_identity_to_match_the_frozen_one` |
| 数据库失败 | `finalize_reports_store_unavailable_without_writing` |
| Runner 自停不抢占终态 | `runner_self_stop_does_not_preempt_the_finalize` |

> **CI 实测修正（2026-12-11）**：`runner_state_is_telemetry_only_and_releases_the_run` 在 Linux CI 上**首次失败**（本机跑不了 Rust 测试，只能靠 CI 发现）。根因**不是**宿主逻辑有洞，而是**旧断言的前提变了**：旧版由 `code-game.state` 自己写结局行，释放 Run 时的 Drop 写的 `cancelled` 被「首个终态为准」忽略掉；新版状态消息不写结局，于是释放 Run 的 Drop 落的那条 `cancelled` 终态成了这一局的**唯一**终态行。修正后按真实语义断言：状态消息**不写胜负**（客户端交出的 crash 不变成 loss），但释放 Run 会替「没结算的 Run」落一条 `cancelled` 终态。同时补一条断言钉住真实收尾序列——**finalize 之后释放 Run 不得覆盖已落库的 `completed` 终态**（Run 已终止 → stop 是 no-op）。
>
> 这条修正也说明：**收尾顺序（finalize 必须早于释放）是契约的一部分**，不是可有可无的惯例。

### 16.5 前端按回执展示

- `apps/agent-city/ui/src/game/codeGameHost/cityRuntimeCalls.ts`：`finalizeCityGameRun()` + `readSettlementReceipt()`——回执形状复核（`terminal` / `result` / `outcome` 取值越界、或 `runId` 为空，一律按**无回执**处理，不乐观解读未知形状）。
- `apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts`：`settleRunWithHost()`——**先 finalize、再 teardown** 的可测接缝；finalize 抛错也照常收尾，回执留 `null` 并记下宿主错误码。
- `apps/agent-city/ui/src/run/runOutcome.ts`：`describeSettlementReceipt()` / `describeUnsettledOutcome()` / `describeSettlementOutcome()`；`RunResultKind` 增 `cancelled` / `revoked` / `expired`。
- `apps/agent-city/ui/src/run/useCodeGameRun.ts`：结局面板改调 `describeSettlementOutcome(receipt, …)`，不再按客户端 `telemetry.outcome` 展示。
- `apps/agent-city/ui/src/run/run.css`：新增 `.is-outcome-cancelled` / `-revoked` / `-expired`，**不复用 win 的绿色**。
- 既有 `describeRunOutcome` / `classifyRunResult` 已无生产调用方，按需保留：它们仍钉住与 Rust 同源的词边界规则（`runner-outcome.test.ts`）。

### 16.6 本轮明确未做（不得当作已完成）

- **真机验收仍未做**：§9 的 A1–A13 一项未执行，本轮没有在可交互桌面完成一次完整穿环通关。
- **规则证据复算仍未做**（§5.5 / I-10）：回执的 `result` 仍是**宿主对客户端声明的规则判定**（`classify_run_result`），不是宿主复算出的通关事实。因此前端文案写「宿主已结算本局结果」，**不写**「已验证通关」。
- `snapshotDigest` / `interactionRevision` / `collisionRevision` 仍未升级为宿主核验字段——本轮只把它们的「仅客户端上报」属性写进文档，未改变数据面。
- 存档与成绩档案接线（`storage.game`）、声明式载具 / VTOL、音效仍未做（按指令本轮不新增存档、音效、VTOL、声明式载具或新引擎能力）。

### 16.7 已执行的命令与结果

| 命令 | 结果 |
|---|---|
| `cargo check --lib --tests`（`apps/desktop/src-tauri`） | 退出码 0（3 m 14 s）；仅既有无关 dead-code 警告 |
| `npm run typecheck --prefix apps/agent-city/ui` | 退出码 0 |
| `node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/runner-settlement.test.ts apps/agent-city/ui/tests/runner-outcome.test.ts` | 17 passed / 0 failed（新 11 + 既有 6） |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` | **本机仍无法运行**：测试二进制启动即 `0xc0000139`（同 §15.5）。**本轮新增的 7 条 Rust 用例本机未执行**，只能由 CI 的 Linux `cargo test --lib` 验证 |
| `apps/agent-city/ui` 全量（`node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/*.test.ts`） | 1306 tests / 1292 passed / **13 failed** / 1 skipped——失败项与本轮改动前的基线（1295 / 1281 / 13 / 1）**完全同一批**（mecha 相关 + 合成城市布局相关，见 §15.6），本轮新增的 11 条用例全过，**未新增失败** |
| CI `Verify`（run 48665367321，提交 `20fa982f`） | **16 success / 1 skipped**（City heavy guard 按例跳过），**0 失败** |
| CI `Windows and Linux desktop packages`（run 48665367243，提交 `20fa982f`） | **Linux deb/AppImage + Windows NSIS 全绿**；Linux 的 `Test desktop lib suite` = **722 passed / 0 failed / 2 ignored**——本轮新增/重写的 **10 条 Rust IPC 用例在 CI 上真实执行并通过** |

### 16.8 本轮验证的边界（如实）

- ✅ **已在本机验证**：`cargo check --lib --tests`（退出码 0，含新增 Rust 测试代码的编译）、`npm run typecheck --prefix apps/agent-city/ui`（退出码 0）、`apps/agent-city/ui` 全量套件（1306 / 1292 / 13 / 1，失败项与基线同批）。
- ⛔ **本机未能验证**：Rust 侧新增 IPC 链路用例（`cargo test --lib` 的测试二进制在本机启动即 `0xc0000139`，同 §15.5）；桌面端真机联调与 §9 的 A1–A13。**这两项只能由 CI 的 Linux `cargo test --lib` 与后续真机验收覆盖**。
- ✅ **CI 复跑已通过**：`Test desktop lib suite`（Linux）首轮为 **721 passed / 1 failed / 2 ignored**（失败的是 `runner_state_is_telemetry_only_and_releases_the_run`，断言前提已变，见 §16.4 的修正说明）；修正提交 `20fa982f` 复跑为 **722 passed / 0 failed / 2 ignored**，10 条新增/重写的 Rust IPC 用例**全部在 CI 上真实执行并通过**。
- 📌 **合入状态**：PR #81 已于 2026-12-11 转 Ready for Review，CI 全绿后以 merge commit `1420bf6c` **合入 dev**（仓库惯例是 merge commit，非 squash）；分支 `feat/run02-closeout` 保留未删。
- ⚠️ **一处对外部审查描述的更正**：审查称旧顺序会让宿主把正常通关记成 `cancelled` 并拒收结算；该具体机制在 65b5a05a 上不成立（Runner 自停不落终态，见 §16.1）。旧实现真正的问题是「UI 不等宿主结论」与「结算与 Run 终止不同事务」，这两条本轮已修。
- ⚠️ **一处未变的诚实边界**：回执的 `result` 仍是宿主对**客户端声明**的规则判定，不是宿主复算出的通关事实（规则证据复算仍未做，§16.6）。因此「宿主已结算」≠「已验证通关」。

---

## 17. 第三轮收口：最终审核修复（2026-12-11）

> 基线：`feat/run02-closeout`。PR #81 已以 merge commit `1420bf6c` 合入 `dev`（远端 `dev` 当前即 `1420bf6c`）。**本轮修复落在同一分支的后续提交上，不合并 dev**；PR #81 已 MERGED 无法再推，交付落点待裁决（§17.8）。
> 范围：仅 P0-01 相机 / P0-02 赛道安全 / P0-03 结算竞态 + P1-01…P1-08 合同与文档边界。**未新增** Driving / Mecha / Audio / Storage / 存档 / VTOL / 声明式载具或任何新引擎能力。

### 17.1 P0-01 相机：固定世界偏移 → 复用 `VehicleChaseCamera`

旧实现（`threeRenderPort.ts:109–153`）是 `position = [x + distance, y + height, z + distance]` 的**固定世界对角线偏移**：不按航向、`mode`/`damping`/`collisionAvoidance` 全部静默忽略、`release()` 后 `follow`/`lookAt` 直接 return（永久不可重新获取）、`lookAt` 只给 `offset` 时目标归零 `[0,0,0]`。

| 维度 | 本轮实现 |
|---|---|
| 内核 | 端口内建一个**不进场景**的 shadow `THREE.PerspectiveCamera`，直接 `new VehicleChaseCamera(shadowCamera, config, reducedMotion)`（`@agent-vitals/camera-runtime` 单源）。旧的固定偏移分支**整段删除**；SDK 面与隐式兜底跟随走同一个 `startFollow()`，只有一份相机实现 |
| 航向 | 前向轴 = 模型局部 **+X**，用与渲染同一套欧拉约定 `forward = (1,0,0).applyEuler(Euler(rx,ry,rz,"XYZ"))`，`heading = atan2(forward.z, forward.x)`。`transform.rotation` 缺失 → **显式缺省 heading = 0** 并写进注释，不表现为静默忽略 |
| 单位 | `distanceMeters`/`heightMeters` 经 `m()` 换到布局单位（20 m = 10 单位），缺省 20 / 14 米 |
| 阻尼 | `damping` `undefined` → 内核缺省（position 4.2 / look 10）；`0` → 立即到位（1000/1000）；其余 `4.2/d` 与 `10/d` |
| 驱动时机 | 由 `port.update(entity)` 驱动，dt 取端口单调时钟并夹到 `[0, 0.1]`；`follow()` 后首帧先 `kernel.reset(target)`，让第一帧认证位姿来自净空扫掠而不是未检锚点 |
| 发布位姿 | 经 `lease.setCamera({position,target,up,fov})` 推出，`target = position + worldDirection * 10`（同 `CityEngine.presentDrivingCamera`） |
| release（P1-06） | 幂等；释放后宿主不再驱动相机（连隐式兜底也停）；但**不是永久的**——之后再次 `follow()` 能重新拿到相机 |
| lookAt（P1-04） | `offset` 单位是**米**。`entityId` + `offset` → 实体位置 + `m(offset)`；**只给 `offset` → 世界坐标绝对点**（绝不归零）；它是「注视覆盖」，持续生效到下一次 `follow()`/`release()`，**不夺走跟随目标**（位置始终由内核推进，是已认证位姿） |

**显式拒绝（不再静默忽略）**

| 情形 | 错误 |
|---|---|
| `follow(mode: "orbit" \| "first-person")` | `GameSdkError("game_world_capability_missing", …, "runtime")` |
| `follow(collisionAvoidance: true)` 而宿主没有认证过的净空查询 | `GameSdkError("game_world_capability_missing", …, "runtime")` |
| `lookAt()` 在 `release()` 之后 | `GameSdkError("game_argument_invalid", …, "runtime")` |
| `lookAt({entityId})` 指向不存在的实体 | `GameSdkError("game_entity_unknown", …, "runtime")` |
| `lookAt({})` 既无 entity 也无 offset | `GameSdkError("game_argument_invalid", …, "runtime")` |

`collisionAvoidance: false` → 明确不跑扫掠（有查询也不调）；`undefined` → 有注入查询就用，没有就**按未认证运行**（内核返回 `unresolved`，端口不声称已认证）。

**净空接缝**（`codeGameSession.ts` / `codeGameSessionV2.ts`）：`CodeGameRenderV1` 新增可选 `setCameraClearance?(query: CameraClearanceQuery | null)`；V2 会话在 `compileRunPhysics` **之后**立刻注入——索引就绪 → `createCameraCollisionQuery(index)`，否则 `null`。相机用的是**本局 physics 面同一份 `CollisionIndex`**，绝不为了相机再编译第二份索引。

**宿主接线**：`codeGameRunV2` / `codeGamePreviewV2` / `useCodeGamePreview` 三处 `createRender` 传 `terrainHeight`（**布局单位**原样采样，与端口 shadowCamera 同坐标系；不经米制的 `createMetreTerrainSampler`）。采样失败**不吞**——地形面抛错就是真故障，与游戏侧 trial 的显式失败同一面，绝不把「采不到」读成「平地」。

- 测试：`code-game-camera-port.test.ts` 由 3 例扩到 **9 例**；`code-game-three-render.test.ts` 改了 3 条相机断言（旧断言钉的正是被本次废除的「spawn 即摆位 / `target` == 实体位置」）。
- ⚠️ **一处未接线的近似**：`cameraAspect` 缺省 16/9，而 Runner 窗口是 `inner_size(1100, 760)`（≈1.447）。差异只影响近平面包络半径（≈0.02 布局单位 ≈ 4 cm），远小于 2 米地面余量；本轮**未接真实宽高比**，如实记录。

### 17.2 P0-02 赛道安全：连续地形净空 + 飞行包线可达性

旧实现只在出生点与每个环做 `resolveHeight` + 走廊腿 `physics.sweep`：两环各自安全不等于中间没有山峰；静态实体扫掠也不能替代地形检查；抬升检查点后没有考虑爬升角与转弯半径。

- `courseSafety.ts` 新增 `CourseFlightEnvelope` / `terrainStep?` / `flight?`；报告新增 `terrainBlockedSegments` / `unreachableLegs` / `unreachableTurns`；`safe` 改为**六项合取**。
- 连续地形净空：沿整条腿按 `terrainStep` 采样（缺省 8 单位，`MAX_TERRAIN_SAMPLES = 512`，超出则放大步长而不是无界探针），要求全程高出地形一个净空。
- 飞行包线：`maxClimb = atan2(climbRate, minSpeed)`、`maxDescent = atan2(sinkRate, minSpeed)`、`rMin = minSpeed / turnRate`（最坏情况取最低速）；转角用**水平航迹向量**计算，要求两条腿的水平长度都 `>= rMin * tan(θ/2)`；`θ > π - 1e-6`（U 形折返）直接不可达。
- **fail-closed**：缺 `flight` 包线、或包线不可判定（非有限 / 非正速度或转速）→ `unresolvedChecks += 1` → `safe = false`。判不出安全**不是**安全赛道。
- 测试：`course-safety.test.ts` **17 例**；`npm test --prefix games/miami-flight` → **44 tests / 44 pass / 0 fail**。
- ⚠️ **本轮明确未重封** `games/miami-flight/dist`：入库封存产物 `fdd6b4bf…` 仍是旧赛道安全 + 旧输入语义，因此**已安装的桌面 app 跑不到本轮新代码**（§17.6 / §17.8）。同时，连续净空存在「真实起伏地形上的直线走廊在启动期被拒」的已知风险，本轮未放宽。

### 17.3 P0-03 结算竞态：settling 阶段，回执是唯一终态来源

旧实现里 finalize 把 Run 落成 `finished`，而 `runStatusPoller.ts` 对**任何**非 `active` 一律返回 `"revoked"` —— 正常通关到前端收到回执之间若恰好轮询，会被误显示为授权撤销，甚至触发重复停止。

- `city_runtime.rs::read_run`：查询补 `stop_reason`，撤销分支同步写 `stop_reason='revoked'`；回包新增 `terminal`（取自 `city_game_run_outcomes.terminal`）与 `stopReason`。
- `runStatusPoller.ts`：`RunPollerOutcome` 新增 `"ended"`；非 `active` 时**只有** `terminal === "revoked" || stopReason === "revoked"` 才判撤销，其余返回 `"ended"`。
- `useCodeGameRun.ts`：`CodeGameRunPhase` 去掉 `revoked`、新增 `settling`；新增 `SETTLE_TIMEOUT_MS = 15_000` 与 `beginSettling(text)`；轮询分支改为**只 stop + beginSettling**，不再自行 `finish("revoked")`、不再重复 `stopRunnerRun()`；回执超时按 `describeUnsettledOutcome({error:"settlement_timeout"})` 中性收口。
- `codeGameRunV2.ts`：`onStop` 先 `input.onSettling?.()` 再 finalize；finalize 带 `expectedRunId` 绑定。
- `RunnerApp.tsx` / `run.css`：PHASE_TITLE 去 `revoked` 加 `settling: "正在结算"`；`alert` 只剩 `phase === "error"`；新增琥珀色 `.is-settling`。
- 测试：Rust 新增 `status_read_reports_the_terminal_so_a_finished_run_is_not_mistaken_for_a_revocation`；TS 侧覆盖延迟 finalize、迟到回执驱动面板、轮询四态（active / ended / revoked / unconfirmed / 迟到 active 读数）。

### 17.4 P1：回执合同与边界语义

- **身份完整性（P1-01）**：宿主冻结过哪项就必须声明哪项。**缺失 → `game_run_identity_incomplete`**；**非法值或声明宿主没冻结过的 → `game_run_mismatch`** —— 两个可区分的码，不再都是「不匹配」。
- **证据分级（P1-02）**：回执**删除 `verified`**，改为 `verification{identityVerified, settlementRecorded, worldVerified, rulesVerified}`。`rulesVerified` 的定义是「宿主按规则判定了**客户端声明**」，**不是**宿主复算出的通关事实。
- **sceneDigest（P1-03）**：纳入正式结算身份。冻结 + 吻合 → `worldVerified = true`；冻结 + 缺项 → `game_run_identity_incomplete`；未冻结却声明 → `game_run_mismatch`；未冻结且未声明 → `worldVerified = false`（结算照落，UI 文案追加「宿主未冻结世界身份，本局世界未经核验」）。
- **仍只是遥测**：`snapshotDigest` / `interactionRevision` / `collisionRevision` **未升级**为宿主核验字段，保持「仅客户端上报」的明确标记。
- **严格回执校验**：`readSettlementReceipt(value, expectedRunId?)` 改为严格——runId 绑定、字段缺失 ≠ null、布尔必须是 `boolean`、`verification` 四项必须都是 `boolean`。`describeSettlementReceipt` 三道闸：`settlementRecorded === false` → 「结算未完成」；`completed` 但 `!(identityVerified && rulesVerified)` → 「完成未验证」；`worldVerified === false` → win 文案带未核验标注。
- **语义输入（P1-05）**：`InputAPIV1` 新增**必填** `actionMapped(name: string): boolean`（只回答「宿主有没有映射这个动作」）。映射后主动归零 = **无输入**，绝不回退物理键；只有未映射才回退。实现侧复用 `input.read` 权限。
- **过时注释（P1-07）**：`city_run_window.rs` 与 `codeGameRunV2.ts` 的结算/遥测注释已与实际事务、四级证据语义同步。

### 17.5 P1-08：文档边界

- RUN-03 / RUN-04 SPEC 文首各插入一条**基线更正 + 文档边界**声明：PR #81 已合入 `dev`，因此「远端 dev 当前为 78a90cbf」与 RUN-03 §1.1 的 GATE-1「⛔ 未合入」均已过时；§2.1 的 provenance 列是**写作时**的事实记录，本轮**不回改**（回改等于伪造核验记录），重新锁 baseline 时须逐条复核。两份文档与 Driving 重封产物同处本分支，但**不属于 RUN-02 最终审核修复的评审与验收范围**，应拆成独立评审范围。
- 本节（§17）即 RUN-02 侧对本次修复的记录。

### 17.6 本轮明确未做 / 未验证（不得当作已完成）

- ⛔ **真机验收仍未做**：§9 的 A1–A13 一项未执行，本轮没有在可交互桌面完成一次完整穿环通关、撞击建筑、地形检测、相机避障与回执核对。
- ⛔ **未重封 Flight**：`games/miami-flight/dist` 保持入库产物 `fdd6b4bf…`（旧赛道安全 + 旧输入语义）。因此**已安装的桌面 app 跑不到本轮的赛道安全与语义输入代码**；相机与结算在宿主侧，重建桌面 app 即可生效。
- ⛔ **Rust lib 测试本机仍无法运行**：测试二进制启动即 `0xc0000139`（同 §15.5）。本轮新增/重写的 Rust 用例**本机未执行**，只能由 CI 的 Linux `cargo test --lib` 验证 —— **CI 上已验证通过**（725 tests / 723 passed / 0 failed / 2 ignored，见 §17.7）。
- ⛔ **规则证据复算仍未做**（§5.5 / I-10）：`rulesVerified` 是宿主对客户端声明的规则判定，不是宿主复算出的通关事实。「宿主已结算」≠「已验证通关」。
- ⛔ 存档与成绩档案（`storage.game`）、声明式载具 / VTOL、音效仍未做（按指令本轮不新增）。
- ⛔ 浏览器 / vite 打包未跑（本轮只跑了 node 下的类型剥离运行 + `tsc`）。

### 17.7 已执行的命令与结果

| 命令 | 结果 |
|---|---|
| `cargo check --lib --tests`（`apps/desktop/src-tauri`） | **退出码 0** |
| `cargo clippy --lib --tests --message-format short` | **退出码 0**；lib 10 条告警经核对均为既有（`city_runtime.rs:540/546/547` 的 `&run_id`、`city_run_window.rs:706` doc 后空行、`:1355` literal bool、`city_runtime.rs:492` `snapshot` dead-code——其唯一调用方在 `preset_games.rs` 的测试模块内，非本轮引入） |
| `npm run typecheck --prefix apps/agent-city/ui` | **退出码 0**（pretypecheck 的 generator-identity `--check` 也通过） |
| `node --experimental-transform-types --import ./scripts/mecha-ts-register.mjs --test apps/agent-city/ui/tests/*.test.ts` | **1320 tests / 1306 passed / 13 failed / 1 skipped** —— 失败项与本轮改动前的基线（1306 / 1292 / 13 / 1）**完全同一批**（mecha 相关 4 项 + dream candidate + 合成城市布局 6 项），**未新增失败** |
| `--test apps/agent-city/ui/tests/code-game-camera-port.test.ts` | **9 tests / 9 pass / 0 fail** |
| `--test runner-settlement.test.ts code-run-status-poller.test.ts runner-outcome.test.ts` | **27 tests / 27 pass / 0 fail** |
| `npm test --prefix games/miami-flight` | **44 tests / 44 pass / 0 fail** |
| `npm run typecheck --prefix packages/city-game-sdk` | **退出码 0** |
| `npm test --prefix packages/city-game-sdk` | **123 tests / 115 passed / 8 failed** —— 8 项为 **Windows 环境性失败**（`ERR_UNSUPPORTED_ESM_URL_SCHEME: Received protocol 'c:'`、`previewGame` 子进程 `Unexpected end of JSON input`），与本轮改动无关 |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` | **本机仍无法运行**：测试二进制启动即 `0xc0000139`（同 §15.5） |
| CI `Verify`（run 48688913022，提交 `7291eb1b`） | **16 success / 1 skipped（City heavy guard 按例跳过）/ 0 失败** |
| CI `Windows and Linux desktop packages`（run 48688913010，提交 `7291eb1b`） | **Linux deb/AppImage + Windows NSIS 全绿**；Linux 的 `Test desktop lib suite` = **725 tests / 723 passed / 0 failed / 2 ignored**——本轮新增/重写的 Rust IPC 用例在 CI 上真实执行并通过（上一轮为 722 passed / 0 failed / 2 ignored） |

### 17.8 待裁决（本轮不自行决定）

1. **Flight 封存构建是否重封**：不重封则真机验收跑不到新赛道安全/语义输入代码；重封要换 buildId 并同步官方游戏注册表、桌面资源注册表与 preset selection，且新连续净空可能在启动期拒掉真实城市课程。
2. **连续净空口径**：保持 fail-closed 不放宽 / 只采腿内部点 / 让课程生成器地形感知（后者属范围扩大，本轮指令禁止）。
3. ~~**交付与推送**~~ **已定（2026-12-11）**：PR #81 已 MERGED 无法再推，故本轮改动提交为 `7291eb1b` 并推送到 `feat/run02-closeout`，新开 **PR #82**（Draft，`dev ← feat/run02-closeout`）等待复审。**未合并 dev**；合并需单独授权。
4. **真机验收执行方式**：本轮只交付 CI 与测试 / 用户实机试玩 + 我负责构建安装与回执核对 / 我用 playtest 输入通道尝试自动通关。

### 17.9 真机回归：正式 Run 相机冻结（2026-12-11，修复轮）

**现象**（已安装 NSIS 包，官方 Run `game-runce21eca6…`）：竞速阶段相机冻在锚点（画面钉死在一号门附近）3 分钟以上，飞机以巡航直线飞出画；`city_run timing` 显示帧循环健康（fps 26→60，ratio≈1.0，无 pause），HUD 倒计时正常走（宿主 Run 时钟），终局自然超时结算、面板与四级证据回执**全部正确**（§17.3 / §17.4 在真机上验证通过）。自由练习（preview 路径）相机跟踪正常。

**诊断**：preview 与正式 Run 用的是**同一个** `threeRenderPort`，差异只有一个——`codeGameSessionV2` 给正式 Run 注入了净空查询（W-D），preview 不注入。注入后内核 `VehicleChaseCamera.update` 的 `unresolved → hold` 分支每帧命中：hold 的 fail-closed 语义是为**瞬态遮挡**设计的（内核文档预期 1–2 帧自愈），当查询整场无法认证时它退化为**永久冻结**，而端口对 hold 无感知、也无降级路径。净空查询为何在正式 Run 窗口整场无法认证**尚未定位**（预算门恰好不触发：index limits 4096/1M 不大于相机合同 4096/1M；几何根因需要真机抓取真实 index 后诊断）——本修复不依赖该根因。

**修复**（`threeRenderPort.ts` 端口级看门狗）：

- 同一 follow 请求连续 hold ≥ `MAX_CAMERA_SWEEP_HOLDS`（90 帧 ≈ 1.5s @60fps）→ 端口弃用扫掠，**降级为未认证跟随**：与「宿主没注入查询」同一契约（内核自由运动、如实上报 `unresolved`、**从不冒充 clear**），与 preview 行为一致。
- 显式 `collisionAvoidance: true` **不降级**：保持 hold——那是游戏点名要的认证，冻结是响亮的能力缺口而非静默谎言。
- 新 `follow()` 重新武装认证扫掠；瞬态遮挡（1–2 帧 hold）行为完全不变。
- 测试：`code-game-camera-port.test.ts` 9→**11 例**（新增「永 unresolved → 阈值内保持 hold、越阈恢复运动」「显式 true 全程 hold」两例）；UI typecheck 通过；相机/渲染/轮询/结算定向测试 37/37。

**仍未做**：正式 Run 窗口净空查询整场无法认证的几何根因（node 复现里同一链路认证通过、相机逐帧发布，说明失效与真实窗口的索引/环境相关而非端口逻辑；需真机抓取 index 后诊断）。

**真机验证（2026-12-11 12:33，安装包重装后）**：重开正式 Run（`game-run92e76650…`），竞速中相隔约 23 秒的两帧截图 **MD5 不同**（修复前同场景两帧逐像素相同）、背景云层视差移动、追尾剪影姿态微变——降级看门狗生效，相机恢复跟随。另：node 复现（`CodeGameRunV2.start` + 真实封存 bundle + 真实渲染端口 + 真实会话层）证明 §17.3/P1 的整条结算与实体链路在组件级是健康的；真机第二次/第三次超时结算的四级证据回执再次全部正确。
