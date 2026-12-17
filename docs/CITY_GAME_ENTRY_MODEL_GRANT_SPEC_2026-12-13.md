# City 游戏入口模型授权（RUN-05）实施 SPEC

> 版本：v0.1（草案）· 2026-12-13
> 状态：**方案草案。本文件只出规格，不动任何源码；评审通过后才实施。**
> 评审依据：2026-12-13 用户裁定「安装授予入口模型 + 景观触发入口」（§1）。
> 基线：PR #94 分支 head `9b1378c1`（`feat/mecha-preset-city-entry-switch`）。**`db296da4` 在本执行环境不可达**——`git fetch origin` 连接被重置（curl 28），无法复核「`origin/dev` HEAD = `db296da4`」这条前提；本机 `origin/dev` 停在 `2dce46dd`，且 `9b1378c1` 不在它的祖先里。因此本文全部事实在 `9b1378c1` 工作树上逐条复读核验，**不声称对 `db296da4` 成立**；锁 baseline 时必须逐条复核（尤其 §2.6 的 N5 项）。
> provenance 约定：表内「provenance」列写 `实测` = 本文写作时在该工作树读过原文并核到行；`简报` = 沿用任务简报的既有核验值、本轮未复读（标 †）。`实测` 的行号以本文为准。
> 关联：[RUN-04 SPEC](CITY_GAME_FORMAL_RUNNER_RUN04_SPEC_2026-12-11.md)、[RUN-03 SPEC](CITY_GAME_FORMAL_RUNNER_RUN03_SPEC_2026-12-10.md)、[内置游戏 SDK 迁移 SPEC](CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC_2026-11-19.md)、[共享游戏基础设施 SPEC](CITY_SHARED_GAME_FOUNDATION_SPEC.md)。
> 编号约定：事实 `F5-xx` / 新发现与不一致 `N5-xx` / 缺口 `G5-xx` / 合同 `C5-xx` / 不变量 `I5-xx` / 决策 `D5-x` / 风险 `R5-xx` / 工作包 `W5-x`。
> 范围：把 City 侧四类景观入口（车 / 飞机 / 机甲 / 怪兽）从「City 自带的程序化几何 + 内建玩法」改为「已安装游戏的入口模型 + 该游戏的正式 Run」。**不改玩法本身**，不改包内游戏逻辑。

---

## 0. 本轮定位：入口模型是一条「安装态资产」通路，不是换皮

四类入口今天都只是「City 自己画的一个模型 + 一个内建玩法」。用户裁定后的形态是：**模型来自已安装的那个游戏包，点击启动那个游戏的正式 Run**。这条改动的重量不在渲染，而在三件在 City 里从未存在过的东西：

1. **安装态资产授信**：City 进程今天只能读「活跃 Run 的冻结字节」（`city.game.run.bytes`），仅安装状态拿不到一个字节（§2.4 / G5-02）。要读入口模型，必须新开一条**按安装授权**的只读通道，并把「这是哪个包的哪个资产、摘要是否命中」写进合同。
2. **引擎入口实体插座**：车 / 飞机 / 机甲是引擎**自己构造**的（`cityAirport.ts` / `landmarkSystem.ts`），不是外部塞进去的；要换成包的 GLB，必须有「占位 → 异步替换」的端口与生命周期（G5-03 / C5-05）。
3. **点击 → 正式启动**：今天点 3D 机甲在闸门生效时只报错（`CityApp.tsx:592-596`），点车 / 飞机进的是内建练习；正式启动只有货架那一条路（G5-05）。

所以本 SPEC 的成败判据不是「景观变好看了」，而是「**同一条入口，在装包前/装包后/卸载后，行为与授权都对**」。

---

## 0.5 架构原则（本设计必须遵守；2026-12-14 用户要求「遵循合理的架构实践」）

这些原则不是新发明的，绝大多数是本仓库既有的硬约束在入口模型这条线上的投影。**违反其中任何一条的方案，即使能跑通也不予采纳。**

| # | 原则 | 含义 | 出处 |
|---|---|---|---|
| P5-01 | 单一职责：City 只摆放与触发 | City 不承载任何玩法逻辑；入口模型是薄触发器，玩法在包里 | 用户口径「不是独立内嵌在 city 的耦合数据」；RUN-03 解耦方向 |
| P5-02 | 能力由包声明，City 消费 | 「这个包带不带入口模型、放在哪类锚点」应由包自己表达；City 侧映射表只能是**过渡**，必须带退役条件 | 与 SDK 合同精神一致；反例是让每个新游戏都要改 City |
| P5-03 | 一次授权面，不开并行通道 | 资产读取与执行授权分离（安装授权 ≠ 执行授权），但**同一能力不得同时有命令面与 scheme 面两条长期通道** | F5-23 / F5-27；C5-02 与 C5-03 必须二选一或明确分层 |
| P5-04 | 不放宽既有白名单 | `city.game.run.bytes` 语义与 Runner 命令白名单一字不动 | `city_run_window.rs:377-390`、`:1637`（测试钉死） |
| P5-05 | 作用域正确 | 任何「按安装驱动」的判定必须带 `cityId`；只看 `gameId` 是缺陷不是简化 | N5-13 / F5-19 |
| P5-06 | 字节面 fail-closed，可见性面 fail-open 且降级可见 | 校验不过就不发字节；但界面不得静默少一块景观 | I5-03 / I5-07 |
| P5-07 | 单位与尺度单一来源 | 只从 `@oh-agent/city-sdk/scale` / `worldScale.ts` 取；1 unit = 2 m；不写魔数 | I5-06 |
| P5-08 | 单向依赖，判定不复制 | 包不反向依赖宿主；City 不复制启动判定，`pickLaunchEntry` 仍是唯一源 | I5-09；SDK 不提供 mint |
| P5-09 | 单一入口形态 | 同一 `gameId` 在同一时刻只有一种入口形态可点 | I5-04（I4-12 精神的延续） |
| P5-10 | 安装与卸载对称、可断言 | 卸载后模型、可点目标、小地图标记同帧失效，资源释放可断言 | I5-05 |

---

## 1. 已裁定（2026-12-13，用户）

| # | 裁定 | 对本文的约束 |
|---|---|---|
| A5-1 | City 侧景观入口（车 / 飞机 / 机甲 / 怪兽）是「安装的 City 调用游戏入口」这个范式的载体。它们**不能消失**（PR #94 把工具栏 / 设置页 / 怪兽遭遇点藏掉是错的），也**不能是 City 内嵌的耦合数据**——**必须在对应游戏安装之后才出现**。 | 入口的位置与身份保留；可见性从「内建开关」改成「安装驱动」。PR #94 的隐藏方向整体反转（§5）。 |
| A5-2 | 入口模型来源**逐游戏自适应**：包带**真实模型**（如机器人 GLB）就用包的；包是**程序建模**、或资产仍是**占位盒**，就用 City 程序生成。**已裁定（2026-12-14）：占位盒现阶段一律走程序生成**，等 W5-F 把占位盒换成真实模型后再切到包资产。资产通道与引擎端口仍要建（用户明确接受成本：「要新开安装态资产授权通道 + 引擎入口模型端口 + 失败回退，工作量和信任面都大得多」）。 | 必须新增 C5-02 字节通道与 C5-05 引擎端口；但**不得**把占位盒当成「已达成包模型」——占位盒期必须明确标为程序生成。判据放哪见 D5-F。 |
| A5-3 | 四类入口同期纳入：car / flight / mecha / monster 全部成为已安装游戏的入口。 | 不接受「只做车」的分期作为最终形态；分期只能作为实施顺序（§7），且每期都要有同一套合同。 |
| A5-4 | 怪兽遭遇点（世界里的 Boss）**恢复渲染**，并同样变成已安装游戏的触发入口。 | 撤销 `CityApp.tsx:1243` 的整组件卸载；怪兽的 3D 面与 DOM 标签面都要恢复（N5-08）。 |
| A5-5 | 流程：**先出 SPEC、评审通过再实现**（仓库一贯做法，见 RUN-03 / RUN-04）。 | 本文不实现；通过后按 §7 执行。 |
| A5-6 | **四类入口必须同时出现在 3D 场景与小地图上**；小地图点击与 3D 点击走**同一条启动路径**。（2026-12-14） | 小地图的入口标记不是装饰，是与 3D 等价的触发入口；见 §2.7 现状与 §5.2 必改。 |

**在这六条之下仍待裁定**：D5-A 内建玩法去留、D5-B 授予时机、D5-C 失败回退，以及写作中新发现的 D5-D 点击参数语义、D5-E 入口位姿由谁定、D5-F 入口模型来源的判据放哪（§6）。本文**不替用户裁定**。

---

## 2. 已核现状（逐条带位置）

### 2.1 四类入口今天的模型与摆放

| # | 事实 | 位置 | provenance |
|---|---|---|---|
| F5-01 | 机甲：`parkedMechaSquad()` 造一个名为 `city-playable-mecha` 的组，三台来自 City 侧 `src/render/mecha/models`（`createAssault` / `createGunner` / `createSupport`），缩放 `VISUAL_BOOST.parkedMecha = 2`；**全部是程序化/本地模型，与已安装包无关**。 | `apps/agent-city/ui/src/engine/render/playableVehicles.ts:19`（常量）、`:24-47`（函数）；`apps/agent-city/ui/src/engine/worldScale.ts:89` | 实测 |
| F5-02 | 机甲摆放：机坪东侧 `position.set(40, TOP, 14)`，与飞机共用同一个 `if (planeScaleDiagonal !== undefined)` 闸；调用链 `engine/cityParts.ts:260-264`（机场构建）。 | `apps/agent-city/ui/src/engine/cityAirport.ts:58`（闸）、`:68-70`（摆放）；`apps/agent-city/ui/src/engine/cityParts.ts:260-264` † | 实测（后一条 †） |
| F5-03 | 车：每个城区地标停车场的 `built.heroStall` 摆一台，造型来自 `CITY_PARKED_VEHICLES.car` → `CarVisuals`（城区配色，缩放 `parkedCar = 0.9`）；**是 City 的驾驶游戏视觉类，不是包资产**。 | `apps/agent-city/ui/src/engine/systems/landmarkSystem.ts:151-155`；`apps/agent-city/ui/src/game/runtime/cityEngineInjection.ts:26-40`、`:62-65`；`worldScale.ts:82` | 实测 |
| F5-04 | 飞机：机坪 `position.set(-62, TOP, 14)`，造型来自 `FlightVisuals`（缩放 `parkedPlane = 0.45`），跑道锚点 `city-playable-plane-runway` 在 `(-L/2+30, TOP, -18)`。 | `apps/agent-city/ui/src/engine/cityAirport.ts:60`、`:62-65`；`cityEngineInjection.ts:42-60`；`worldScale.ts:84` | 实测 |
| F5-05 | 怪兽：`createCityMonster()` → `createBoss()`（City 侧 mecha 模型），`boss.scale.setScalar(2)`，组名 `city-monster:<shape>`；随后 `engine.addEncounterTarget(boss, cb)` 注册点击；遭遇数据 `FIGHT_SHAPES = flat/shore/ridge/alley`。 | `apps/agent-city/ui/src/game/cityMonster.ts:5-18`；`apps/agent-city/ui/src/game/MonsterWorldMarkers.tsx:37-45`；`apps/agent-city/ui/src/game/mecha/monsterEncounters.ts:5-14` | 实测 |
| F5-06 | 怪兽入口有**两个**点击面：3D 模型（`addEncounterTarget`）+ 一个投影定位的 DOM 按钮（每帧算 `button.style.visibility`）。 | `apps/agent-city/ui/src/game/MonsterWorldMarkers.tsx:47-70` | 实测 |

### 2.2 命中检测与点击派发

| # | 事实 | 位置 | provenance |
|---|---|---|---|
| F5-07 | 命名拾取：装饰遍历按节点名给出 id——飞机 `play:plane`、机甲 `play:mecha`、车 `play:car:<districtId>`。**名称契约是入口与引擎之间唯一耦合点**。 | `apps/agent-city/ui/src/engine/systems/uiOverlays.ts:114-120`（117/118/119） | 实测 |
| F5-08 | id → 种类：`playableKind()` 只认 `play:plane` / `play:mecha` / `play:car:` 前缀。 | `apps/agent-city/ui/src/engine/render/playableVehicles.ts:50-55` | 实测 |
| F5-09 | 机甲补判：`claimParkedMechaClick()` 用**每台一个子节点包围盒**（`squad.children`）扩 `PAD = 8` 判定；在 `pick()` 末尾被调用。 | `apps/agent-city/ui/src/engine/render/mechaPick.ts:5`、`:10-20`、`:26-39`；`apps/agent-city/ui/src/engine/CityEngine.ts:2264-2275` | 实测（简报写 `:28-40`，实为 `:26-39`） |
| F5-10 | 点击派发顺序：`handleClick()` → encounterTargets（怪兽，若距离合法）→ preview entity → `pick()` → `playableAt()` → `options.onPlay`。 | `apps/agent-city/ui/src/engine/CityEngine.ts:2164`、`:2176-2188`、`:2189-2195`、`:2197-2199`、`:2220-2244` | 实测 |
| F5-11 | 宿主接线：`onPlay` 只做分流——mecha → `openMecha(null)`、car → `driving.enterAt(target)`、else(plane) → `game.enterPracticeFrom(target)`；**没有任何一条走正式 Run**。 | `apps/agent-city/ui/src/CityApp.tsx:824`（构造）、`:657-665`（playRef）、`:591-632`（openMecha） | 实测 |
| F5-12 | 点 3D 机甲**只有**在 `mechaEntryHidden` 为真时才报错并 return；其余情况仍然进入内建机甲战。所以简报里「今天点 3D 机甲的真实结果」是**条件性**的。 | `apps/agent-city/ui/src/CityApp.tsx:592-596` | 实测 |

### 2.3 PR #94 的闸门（新方向要改的那一层）

| # | 事实 | 位置 | provenance |
|---|---|---|---|
| F5-13 | 纯判定：`CITY_ENTRY_GATE_MODES_V1 = ["hide-when-formal-launchable"]`；`formalEntryLaunchableV1(row) = launchable && pickLaunchEntry(entries) !== null`；`cityBuiltinEntryHiddenV1()` 三条语义=没开闸保留 / 数据不可得 fail-open / 仅安装不算。 | `apps/agent-city/ui/src/game/codeGameHost/cityBuiltinEntryGate.ts:27-29`、`:41-44`、`:46-56` | 实测 |
| F5-14 | 取数侧：`POLL_MS = 5000` 轮询 `city.game.install.list`；失败置 `rows = null` 交给 fail-open。 | `apps/agent-city/ui/src/game/codeGameHost/useCityBuiltinEntryGate.ts:14`、`:23-45` | 实测 |
| F5-15 | 注册表开关来源：条目字段 `cityEntryGate?`；`builtinGameCityEntryGateV1(gameId)` 是唯一读取口，UI 不硬编码 gameId。 | `apps/agent-city/ui/src/game/runtime/builtinGamesRegistry.ts:44-50`、`:89-91` | 实测 |
| F5-16 | 生成侧：`CITY_ENTRY_GATES_V1` 只有 `miami.mecha → hide-when-formal-launchable`；条目输出在 `:290` 附近；`registryDigest = digestCanonical({entries})` 在 `:298` 附近。 | `scripts/builtin-games-lib.mjs:64-66`、`:290`、`:298` † | 实测（后两条 †） |
| F5-17 | JSON 化到 app：`CityApp.tsx:193-195` 解析 gameId → 取开关 → 取 hidden；`mechaEntryEnabled` 与工具定义都带 `!mechaEntryHidden`；工具在隐藏时**整条不发布**（不是禁用）；命令处理再拦一次。 | `apps/agent-city/ui/src/CityApp.tsx:193-195`、`:1107`、`:1127-1131`、`:1163-1165` | 实测 |
| F5-18 | 设置页按钮与怪兽标记同样受闸：`mechaVisible={!mechaEntryHidden}`；怪兽组件在 `!mechaEntryHidden` 时才挂载。 | `apps/agent-city/ui/src/CityApp.tsx:1234`、`:1243`；`apps/agent-city/ui/src/CityExperience.tsx:296`、`:651` | 实测 |
| F5-19 | 闸门判定只看 `gameId`，**不看 cityId**（`rows.some(row => row.gameId === gameId && ...)`）。注释承认口径是「同窗可见」，但这意味着 A 城装了包会让 B 城窗口同样藏掉内建入口。 | `apps/agent-city/ui/src/game/codeGameHost/cityBuiltinEntryGate.ts:46-56` | 实测 |

### 2.4 安装面今天能给什么（六条硬缺口的证据面）

| # | 事实 | 位置 | provenance |
|---|---|---|---|
| F5-20 | 安装行 DTO 只有：`installationId/cityId/cityName/gameId/displayName/buildId/installedCityRevision/currentCityRevision/status/installedAtMs/updatedAtMs/activeRunId/entries[{id,presentation}]/launchable/reason`。`entries` 是 manifest entries 过滤成 id+presentation。**没有 assets，没有 manifest 本体，没有摘要**。 | `apps/desktop/src-tauri/src/city_game_install.rs:403-407`（row）、`:427-431`（entries 过滤）；`apps/agent-city/ui/src/game/codeGameHost/cityRuntimeCalls.ts:253-260` | 实测 |
| F5-21 | 预置行同构、同样无 assets：`gameId/displayName/buildId/pinnedRef/contentDigest/presetStatus/permissions/entries/cities/installable/reason`。 | `apps/agent-city/ui/src/game/codeGameHost/cityRuntimeCalls.ts:267-273` | 实测 |
| F5-22 | **（2026-12-14 修订）** `city.game.run.bytes` **不是一个可用通道，而是 fail-closed 桩**：恒定返回 `game_run_authorization_required`（`city_runtime.rs:559-564`，注释自述「No client-readable byte channel until…」）。City 侧调用面在 `cityRuntimeCalls.ts:107-109`，宿主侧处理在 `city_run_window.rs:377-390`。**原文「City 唯一能读包资产的 API、绑定活跃 Run 的 grant」与代码不符**——评审不要按「run.bytes 能取字节」估算工作量。 | `apps/agent-city/ui/src/game/codeGameHost/cityRuntimeCalls.ts:107-109`；`apps/desktop/src-tauri/src/city_run_window.rs:377-390`；`apps/desktop/src-tauri/src/city_runtime.rs:559-564` | 实测（W5-A 复核） |
| F5-23 | 授权立场写死在测试里：`Installation consent is not execution authorization`，且无 grant 时 `bytes` 一律 `game_run_authorization_required`（含 `game.js`、缺失资产、逃逸路径）。 | `apps/desktop/src-tauri/src/city_game_install.rs:703`、`:704-712` | 实测 |
| F5-24 | Runner 命令面白名单被一个测试逐字钉死（7 个 arm），任何新增都会红。 | `apps/desktop/src-tauri/src/city_run_window.rs:1637` | 实测 |
| F5-25 | 引擎没有「外部 GLB 当入口实体」的插座：`ParkedVehiclePort` 只服务车与飞机，实现在 City 侧用 `CarVisuals` / `FlightVisuals`；`playableVehicles.ts:8-9` 明说机甲用 app render 战棋模型、不走该口。 | `apps/agent-city/ui/src/engine/gamePort.ts:372-381`；`apps/agent-city/ui/src/game/runtime/cityEngineInjection.ts:62-65`；`playableVehicles.ts:8-9` | 实测 |
| F5-26 | 可点击注册**不是**难点：`addEncounterTarget()` = `scene.add` + 注册，接受任意 `Object3D`（怪兽就是这么挂的）；难点是「谁提供 Object3D」。 | `apps/agent-city/ui/src/engine/CityEngine.ts:1977`、`:2015-2021` | 实测 |
| F5-27 | 数据→摆放的端到端链路**只存在于 Creator 世界包**：世界资产 grant（`world_asset_grant` + `validate_scene_assets_with_grant`，错误码 `city_scene_asset_grant_required/unavailable`）→ 自定义 scheme `ohcityasset://localhost/v1/<releaseId>/<sha256>.glb`（仅 `plugin-city-*` 且 ready/未挂起/未失败的 webview 可读）→ `creatorSceneModels.ts` 用 `GLTFLoader` 解析 → `CityApp` 作为 overlay 挂进场景。**game 安装不在这个 grant 的键空间里**（releaseId 被 `release-[a-f0-9]{32}` 限制）。 | `apps/desktop/src-tauri/src/creator_city_scene_overlay.rs:274-290`、`:292-321`；`apps/desktop/src-tauri/src/plugin_host.rs:11-13`、`:16-64`；`apps/desktop/src-tauri/src/lib.rs:5872`；`apps/agent-city/ui/src/game/activity/creatorSceneModels.ts:16-19`、`:24-28` | 实测 |
| F5-28 | 点击→启动的可复用封装在货架里：`pickLaunchEntry(row.entries)` → `launchCityGameRun({installationId, cityId, expectedCityRevision: row.installedCityRevision, entry, presentation: "exclusive"})` → `onFormalRunner?.(summary.runId)`。 | `apps/agent-city/ui/src/InstalledGamesShelf.tsx:120-139`；`apps/agent-city/ui/src/game/codeGameHost/launchBlockers.ts:43-51`；`cityRuntimeCalls.ts:325-329` | 实测 |
| F5-29 | 安装行读 manifest **不做摘要校验**（列表只做展示）；权威摘要来自 build 记录 `build.json.assetDigests`，由 `verify_sealed_build()` 逐字节核验（含资产路径/长度/摘要、contentDigest、buildId 身份闭合）。 | `apps/desktop/src-tauri/src/creator_code_game.rs:288-336`（尤其 `:302`）、`:355-361`；`apps/desktop/src-tauri/src/city_game_install.rs:371`（注释） | 实测 |
| F5-30 | 新增 host 方法要**同时**改两处白名单：`classify_local_call` 的方法名单，和 `dispatch_city_runtime` 的 `exact_payload` 分支；外加 `creator_city_host.rs` 的测试。 | `apps/desktop/src-tauri/src/creator_city_host.rs:16-29`；`apps/desktop/src-tauri/src/creator_projects.rs:2400-2403` | 实测 |

### 2.5 六条硬缺口（简报逐条成立，编号沿用）

| # | 缺口 | 证据 |
|---|---|---|
| G5-01 | **元数据缺口**：安装行没有 assets/manifest，City 无从知道「这个包有没有入口模型」。 | F5-20 / F5-21 |
| G5-02 | **字节缺口**：安装态读不到任何包资产（只有 Run grant 通道）。 | F5-22 / F5-23 |
| G5-03 | **插座缺口**：车/飞机/机甲的 Object3D 由引擎自建；没有注入外部模型的口。 | F5-25 |
| G5-04 | **数据→摆放桥缺口**：Creator 世界有 grant+scheme 全链路，game 安装不在键空间。 | F5-27 |
| G5-05 | **点击→启动缺口**：`play:` 路径没有 launch；机甲隐藏时只报错。 | F5-11 / F5-12 / F5-28 |
| G5-06 | **生命周期缺口**：没有「安装变化 → 重建 / 拆除入口模型」的路径（引擎构建是同步一次性的）。 | F5-01 / F5-02 / F5-25 |
| G5-07 | **参数缺口（写作中新发现）**：正式启动只收 5 个字段，无法表达「从这台车 / 这个机场 / 这个遭遇点开始」。而今天四类入口的点击**都**携带位姿或遭遇参数。 | F5-28 / N5-11 |
| G5-08 | **视觉资产缺口（写作中新发现）**：包内入口 GLB 目前是占位盒，不是用户期望的车/飞机/机甲/怪兽外观。 | N5-01 |

### 2.6 与简报不一致 / 新发现（评审必须先看这节）

| # | 发现 | 位置 | 影响 |
|---|---|---|---|
| N5-01 | **包里的 GLB 全是「切片占位盒」**：mecha `assets/mecha.glb` 1,588 B、`assets/kaiju.glb` 1,580 B（源码自述「unchecked proxy assets…纯色盒体…正式模型迁移(W4-E)后替换退役」）；driving `car.glb` 2,804 B；flight `plane.glb` 1,484 B、`ring.glb` 10,168 B。 | `games/miami-mecha/src/assets.ts:46-54`；`games/miami-mecha/game.manifest.json:66-79`；实测文件字节 | **已裁定（2026-12-14）：占位盒现阶段一律走 City 程序生成**（A5-2），不把纯色盒子摆进 City；W5-F 把占位盒换成真实模型后，该 gameId 的入口来源才切到包资产。 |
| N5-02 | 简报漏了 flight 的资产：`miami.flight` 已声明 `plane` / `ring` 两个 `model/glb`。 | `games/miami-flight/game.manifest.json:66-79` | 好消息：三类载具包都有可用资产条目；坏消息见 N5-01。 |
| N5-03 | **没有独立的「怪兽游戏包」**：仓内只有 6 个包（hello-city / miami-cinema / miami-driving / miami-flight / miami-mecha / tower-defense），怪兽（kaiju）是 `miami.mecha` 的第二个资产。 | `games/` 目录；`games/miami-mecha/game.manifest.json:70-78` | 「四类入口」实际映射 **3 个包**，monster 与 mecha 共用一次安装；合同要允许「一个安装贡献多个入口模型」。 |
| N5-04 | mecha 的正式入口是 `mecha-run`（另有 `mecha-preview`）；`pickLaunchEntry` 会正确选 `mecha-run`（排除 id 以 preview 结尾）。 | `games/miami-mecha/game.manifest.json:38-55`；`launchBlockers.ts:43-51` | 点击→启动可以复用现有判定，不需要新规则。 |
| N5-05 | 点 3D 机甲的报错是**条件性**的（仅 `mechaEntryHidden`）。未装包 / 读不到列表时仍然是内建对局。 | `CityApp.tsx:592-596` | 简报的「今天是报错」只对「已装且可启动」的用户成立；评审别按全量报错理解现状。 |
| N5-06 | 飞机与机甲共用同一道构建闸 `if (planeScaleDiagonal !== undefined)`，无法独立出现/消失。 | `cityAirport.ts:58` | 「先接机甲、后接飞机」这类顺序必须先拆这道闸（W5-D）。 |
| N5-07 | 车入口是**每城区一台**（每个 district 的 `heroStall`），不是一台。 | `landmarkSystem.ts:151-155` | 「安装驱动」后是 N 台同模型入口还是 1 台代表，是工程选择，须在合同里定（本文建议 N 台，见 C5-05）。 |
| N5-08 | 怪兽有 3D 面 + DOM 标签按钮两个点击面；PR #94 是整组件卸载。 | `MonsterWorldMarkers.tsx:37-45`、`:47-70`；`CityApp.tsx:1243` | 恢复时要同时恢复两条面，且两条面的可见性都由安装驱动。 |
| N5-09 | **SDK manifest 的 `assets[]` 是严格键**：`checkExactKeys(item, ["id","path","type"], ...)`，顶层键同样是白名单。 | `packages/city-game-sdk/src/protocol/manifestV2.ts:441-450`（`:443`）；顶层 `TOP_KEYS` 在 `:66-80` | 「给资产加 `entryModel`/`role` 字段」不是加一行：要改 SDK 校验、改 `manifestDigest`、重算全部 buildId 与 `registryDigest`。本期应走**映射表 + 资产 id 约定**（C5-04）。 |
| N5-10 | 安装列表读 manifest **不校验摘要**，但 `build.json.assetDigests` 是权威且可逐字节核。 | `creator_code_game.rs:302`、`:355-361`；`city_game_install.rs:371` | 列表里的 sha256 只能**供展示**；字节通道必须每次重校验（I5-08）。 |
| N5-11 | **正式启动没有「从哪里开始」**：`launchCityGameRun` 只收 `installationId/cityId/expectedCityRevision/entry/presentation`；`city.game.run.launch` 在 `plugin_host.rs:2161` 被拦截后直接进 `city_run_window::launch`。 | `cityRuntimeCalls.ts:325-329`；`plugin_host.rs:2161-2177` | 接包后「这台车 / 这个跑道 / 这个遭遇点」的语义会丢。必须裁定 D5-D。 |
| N5-12 | 简报的 `CityApp.tsx:278-279 / 332-333`（creator 场景模型）在本基线上落在 `:283` 起与 `:333-337`；结论不变，引用以本文为准。 | `CityApp.tsx:283-295`、`:333-337` | 仅行号漂移。 |
| N5-13 | 闸门判定只看 gameId 不看 cityId（F5-19）。 | `cityBuiltinEntryGate.ts:46-56` | 若 D5-A 选「保留未安装回退」，必须显式处理「A 城装包 → B 城内建玩法消失」这条误伤。 |

### 2.7 小地图现状（2026-12-14 新增）

| # | 事实 | 位置 | provenance |
|---|---|---|---|
| F5-31 | 小地图已有四个页签 `routes / audit / monsters / games`，其中 **`games` 页签已经会画入口标记并支持点击启动**（props `creatorGames` + `onStartCreatorGame`；文案「点击入口标记，启动已发布到这座 City 的小游戏」；图例「小游戏入口」）。 | `apps/agent-city/ui/src/minimap/CityMinimap.tsx:33`、`:116`、`:123`、`:124`、`:144` | 实测 |
| F5-32 | **但 `games` 页签的数据源是 `creatorGames`（创作者发布到这座 City 的小游戏），不是「已安装的包游戏入口」。** `monsters` 页签则把遭遇点画成红点，数据来自 `encounters.encounters`。 | `CityMinimap.tsx:144-145`、`:179`、`:255`、`:274-295` | 实测 |
| F5-33 | 入口标记的绘制与选中机制现成（`Spot` 结构 + `spots.map` + hover/选中区），新增「已安装游戏入口」只需换数据源，不需要新画法。 | `CityMinimap.tsx:98`、`:179-181`、`:274-295` | 实测 |

---

## 3. 目标形态

### 3.1 端到端链路（七步，每步都写失败方向）

| 步 | 做什么 | 谁负责 | 失败方向 |
|---|---|---|---|
| 1 | 读安装行（`city.game.install.list`，5s 轮询或事件刷新） | City UI | 读不到 → 按 D5-C 的「数据不可得」分支，**不静默当成未安装**（今天的 fail-open 语义只在闸门里有，入口模型要显式） |
| 2 | 读安装资产清单（新增，C5-01）：`assetId/path/type/sha256/byteLength` | Host（安装列表扩展） | 清单缺失/损坏 → 该安装不参与入口模型；其余安装不受影响 |
| 3 | 解析「哪个资产是入口模型」（C5-04：注册表映射 + 资产 id 约定） | City UI（纯函数） | 解析不到 → 该入口无模型（不等于无入口，取决于 D5-C） |
| 4 | 取字节（新增，C5-02：按 installationId + assetId 分块，每次校验 sha256） | Host | 任何校验失败 → 返回错误码，**不发字节** |
| 5 | 解析 GLB 并 fit 到目标尺寸（C5-05），挂到锚点（车=车位、飞机=跑道旁、机甲=机坪、怪兽=遭遇点） | City 渲染层 | 解析失败/超预算 → 按 D5-C |
| 6 | 注册可点击（沿用名字契约 `city-playable-*` / encounter target，拾取代码零改动） | 引擎（既有） | 注册失败 → 该入口不可点，且要可见地提示（I5-07） |
| 7 | 点击 → 复用货架唯一路径启动正式 Run（C5-06） | City UI | 不可启动 → 明确原因（`launchBlockerText`），不弹虚假的「已启动」 |

### 3.2 四类入口各自的来源、摆放、点击语义

| 入口 | 安装来源（包 → 资产） | 摆放锚点 | 点击语义（本期建议，受 D5-D 影响） |
|---|---|---|---|
| car | `miami.driving` → `assets/car.glb`（`sha256:162673ea…`，2,804 B） | 每城区地标 `built.heroStall`（`landmarkSystem.ts:151-155`），保持城区配色 tint 与 `parkedCar = 0.9` 的目标尺寸 | 启动 `miami.driving` 的正式入口（`driving-run`），进入点语义待 D5-D |
| flight | `miami.flight` → `assets/plane.glb`（`sha256` 见包 manifest，1,484 B） | 机坪 `(-62, TOP, 14)`，跑道锚点 `city-playable-plane-runway` 不变 | 启动 `miami.flight` 的正式入口（`flight-run`） |
| mecha | `miami.mecha` → `assets/mecha.glb`（`sha256:0ec97e99…`，1,588 B） | 机坪东侧 `(40, TOP, 14)`，三台并排（间距 22）不变 | 启动 `miami.mecha` 的正式入口（`mecha-run`） |
| monster | `miami.mecha` → `assets/kaiju.glb`（`sha256:1bdc9fc8…`，1,580 B） | 遭遇点 `encounter.at` + 地面高度采样（`cityMonster.ts:5-18` 的算法保留） | 启动 `miami.mecha` 正式入口，**或**（若 D5-D 选 b/c）带 encounter 参数启动 |

**共同约束**：入口模型的组名/拾取名不变（`city-playable-car:<districtId>` / `city-playable-plane` / `city-playable-mecha` / `city-monster:<shape>`），因此 `uiOverlays.ts:114-120`、`CityEngine.playableAt()`、`mechaPick.ts` 与 `addEncounterTarget` 全部不需要改语义——只换「谁提供 Object3D」。

### 3.3 生命周期状态机

入口对每个 (city, gameId, kind) 取值：

| 状态 | 判据 | 界面 |
|---|---|---|
| 未安装 | 该 gameId 无 `status=installed` 行 | 无入口模型；内建玩法如何处理见 D5-A |
| 已安装·不可启动 | 有行但 `launchable=false`（`reason` 非空） | 有无模型/是否可点见 D5-C；点击必须给原因 |
| 已安装·可启动 | `formalEntryLaunchableV1(row)` 为真 | 显示包模型；点击走正式启动 |
| 资产不可用 | 清单缺失/字节校验失败/解析失败 | 按 D5-C |
| 运行中 | `activeRunId` 非空 | 入口保留但置为「运行中」语义（可考虑点击=回到该 Run，非本期） |
| 卸载/停用 | 行消失或 status 变 | 同帧内移除模型与可点目标，释放 GPU 资源 |

刷新策略：沿用 5s 轮询（`useCityBuiltinEntryGate.ts:14`）+ 安装/卸载动作后的强制刷新；不允许「只在下一次重启 City 才生效」。

---

## 4. 合同草案

### C5-01 安装资产清单（读侧，仅展示）

- 安装行新增字段：`assets: [{ assetId, path, type: "model/glb"|"audio", sha256, byteLength }]`。
- 来源：`read_build_manifest()` 取 `assets[]`（id/path/type），**摘要与长度取自 `build.json.assetDigests` + 文件长度**；两者一起读、一起回。
- 语义边界（必须写进代码注释）：**这份清单是展示数据，不是授权**。字节通道每次重校验（I5-08）。
- 兼容性：只新增响应字段，不改请求 payload，`exact_payload` 不受影响（`creator_projects.rs:2400-2403`）。旧客户端忽略新字段。
- 预置行（`cityRuntimeCalls.ts:267-273`）**不扩展**：预置目录不承载入口模型（它连安装都还没发生）。

### C5-02 方案 A：命令面字节通道（**未采纳，保留为对照与审计**）

> **2026-12-14 已裁定走 C5-03**（扩既有 scheme）：它已有 grant 校验、路径限制与 webview 归属判定，命令面要从零起。本节保留，因为它的**校验顺序、授权语义与错误码词表**仍是权威表述，scheme 实现逐条对应。

```
method: city.game.install.asset
payload: { installationId, assetId, offset }        // exact_payload，三键全必填
result:  { contentBase64, byteLength, nextOffset, complete }   // 与 run.bytes 同形状，512 KiB 分块
```

校验顺序（任一步失败即错误，**不返回任何字节**）：

1. `installationId` 存在且 `status = installed`，且**安装行自身的 cityId 仍存在且未归档**（§6.6 #3 修订：scheme 请求不携带 cityId，也不携带 `city_instance`——后者在本仓库是 webview label，`city_runtime.rs:591`，与 cityId 是两个东西）；
2. 安装行的 `buildId` 形如 64 位小写 hex（`load_sealed_build` 的既有约束，`creator_code_game.rs`）；
3. `load_sealed_build(home, buildId)` 完整核验（bundle/map/manifest/资产摘要/contentDigest/身份闭合）；
4. `assetId` 属于该构建 manifest 的 `assets[]`，且 `type = model/glb`；
5. 读取路径 = manifest 的 `path`（相对路径，禁止逃逸）；长度与 `build.json.assetDigests` 命中；
6. 分块返回 `[offset, offset + 512 KiB)`。

授权语义（写清楚，避免下一轮又吵）：

- 这条通道**不要求 Run grant**，因为它读的是「已安装游戏的 sealed build 资产」，属于安装态只读；
- 但它**也不产生任何执行能力**：不能写、不能启动、不能读别的安装、不能读用户数据；
- 这与「安装授权 ≠ 执行授权」（F5-23）**不矛盾**：入口模型是景观数据，执行仍然要走 Run 的确认与 grant。

授权边界（信任面）：

- 仅 `plugin-city-*` 且 ready / 未挂起 / 未失败的 webview 可调（复用 `city_asset_webview_authorized` 的判据，`plugin_host.rs:11-13`）；
- 预算（scheme 下的真实形状，§6.6 #4/#6）：**默认响应是整份**（sealed 每资产封顶 2 MB，`creator_code_game.rs:311`）；**只有显式 `Range` 才裁 512 KiB**。本节原先的三层限流（单次 512 KiB / 单资产 8 MiB / 窗口总量 32 MiB）在 scheme 下**结构性不可达**（2 MB < 8 MiB，窗口总量无处记账），已放弃；进程内 LRU 一并放弃——缓存职责交给 webview 的 HTTP cache（URL 含 `buildId` + 摘要，`immutable` 充分）；
- 错误码：`city_game_installation_not_found` / `city_game_installation_changed` / `game_asset_invalid` / `game_package_integrity_failed` / `game_asset_too_large`。

「必须同时改的三处」只对方案 A 成立，**已不适用**：采纳 scheme 后**没有新增 IPC 方法**（`creator_city_host.rs:16-29` 的方法名单未改、`creator_projects.rs:2400` 的 `exact_payload` 未改），因此也不需要第三处测试断言。这正是 P5-03「一次授权面不开并行通道」的达成方式。

### C5-03 自定义 scheme（**已采纳，W5-A 实现**）

**不新开 scheme**，而是把既有的 `ohcityasset://` 扩出「安装」作用域（按路径段数分流：release 3 段 / installation 6 段）：

```
ohcityasset://localhost/v1/install/<installationId>/<buildId>/<assetId>/<sha256>.glb
```

- 为什么复用而不用新的 `ohgameasset://`：既有 scheme 已经有 grant 校验、路径限制与 webview 归属判定（`plugin_host.rs:11-13`），新开一个等于把同一套判定抄第二遍（P5-03）；且 `lib.rs:5872` 的注册面与三处白名单一字未改；
- **URL 同时带 `assetId` 与 `<sha256>`，host 两者都不信任**：摘要被当作不可信 pin 去核 build 记录的 `assetDigests[path]`，`assetId` 拿去解析 manifest；摘要只进文件名（`sha256:` 前缀不带冒号）；
- 缓存键必须含 `buildId`（同一个 installationId 可以换 buildId，只按 installationId 缓存会把旧模型喂给新安装）——这次交给 webview 的 HTTP cache，URL 里 `buildId` + 摘要已构成 `immutable` 的充分条件；
- **range 语义分工**：scheme 用 HTTP 单区间 `Range`（越界 416、超 512 KiB 自动裁块），命令面才用 `offset`；
- 结论：W5-A 按本节实现（`57247a22`），C5-02 保留为校验顺序与错误码的对照文本。

### C5-04 「哪个资产是入口模型」的判定

三个候选（推荐 a + c 组合）：

| 方案 | 做法 | 成本 | 判定 |
|---|---|---|---|
| a 资产 id 约定 + City 映射表 | 约定资产 id：`car` / `plane` / `mecha` / `kaiju`；City 侧维护 `gameId → {car: "car", flight: "plane", mecha: "mecha", monster: "kaiju"}` | 零 schema 变更，零 digest 重算 | **推荐**（本期） |
| b manifest 增 `role` / `entryModel` | 语义最干净 | 要改 SDK 严格键（N5-09）→ `manifestDigest` 变 → 全量 buildId 与 `registryDigest` 重算 → 所有已安装行失效 | **本期排除** |
| c City 注册表条目增 `cityEntryModels` | builtin 包可显式声明、可 digest 锁定 | 只覆盖 builtin 包；creator/community 包无声明路径 | 推荐作为 a 的补充（builtin 优先读注册表） |

合同要求：解析结果必须**可解释**——返回 `{ assetId, reason }`，不得静默回退到「随便挑一个 model/glb」（那会在多资产包里选错模型）。

### C5-05 引擎入口模型端口与「占位 → 替换」

新增端口（不要塞进 `ParkedVehiclePort`：那个口的语义是「游戏注入自己的停靠视觉」，`gamePort.ts:372-381` 已写明机甲不走它）：

```
interface EntryModelPort {
  /** 目标包围盒由宿主给：车 0.9 / 飞机 0.45 / 机甲 2 的既有配额换算成世界尺寸。 */
  load(input: { kind: "car"|"plane"|"mecha"|"monster"; diagonal?: number; districtId?: string }): Promise<THREE.Group | null>;
}
```

规则：

1. **组名与拾取名保持 F5-07 的契约**；返回的 Group 必须是「可命名、可摆位、可替换」的根；
2. **异步不许改变引擎构建时序**：引擎仍同步建一个空组（带名字、带 `userData.entryModelPending = true`、位姿已定），City 拿到 GLB 后调用 `CityEngine.replacePlayableEntry(name, group)` 做替身；失败则保持占位（按 D5-C）；
3. **机甲拾取的特殊约束**：`mechaPick.ts` 依赖 `squad.children` 逐台包围盒；外部 GLB 若是一个整 mesh，`PAD = 8` 的补判会退化成「点整个机坪」。合同要求：fit 后把 N 台作为 children（本项目先 N = 3，间距 22 不变），或把 `parkedMechaPickBoxes` 改成「按 N 均分组包围盒」——二选一，**必须写死并加测试**；
4. **车的 N 台**：每个 district 一台（N5-07），共用同一份 GLB 字节（`GltfAssetPool` 式的共享）但独立实例，避免 N 次下载/解析；
5. **怪兽**不需要新端口：`addEncounterTarget()` 接受任意 Object3D（F5-26），只需把 `createCityMonster` 的模型来源换成 GLB，地面采样与 `scale = 2` 语义保留；
6. **资源释放**：替换与卸载都要 dispose geometry/material/texture；共享池只在最后一个实例释放时 dispose。

### C5-06 点击 → 启动（唯一路径）

`CityApp` 的 `onPlay` / `openMecha` / 怪兽 `onEnter` 一律收敛到同一个函数：

```
launchInstalledGame(gameId: string): void
  row = 该 gameId 的可启动安装行（同 city）
  entry = pickLaunchEntry(row.entries)            // 唯一正式入口判定源，禁止另写
  launchCityGameRun({ installationId, cityId, expectedCityRevision: row.installedCityRevision, entry: entry.id, presentation: "exclusive" })
    .then(({ runId }) => onFormalRunner(runId))
```

硬约束：

- 不得在 City 侧复制启动判定（`launchable` / 正式入口 / revision 冲突）——货架与闸门已经是两个消费方，第三份拷贝一定会漂；
- 启动失败必须展示 `launchBlockerText(reason)`（`launchBlockers.ts:6-38`），不得只打 console；
- 启动期间入口置忙，避免双击产生两个 Run（`game_activity_busy` 已经是 Host 侧兜底）。

### C5-07 失败回退矩阵（策略待 D5-C 裁定）

| 失败 | D5-C 选项 1（程序化回退） | 选项 2（不显示） | 选项 3（显示+提示） |
|---|---|---|---|
| 资产清单缺失 | 用 City 程序化模型，可点 | 该入口消失 | 用占位框，点击提示「安装/修复」 |
| 字节通道报错 | 同上 | 同上 | 同上 |
| sha256 不命中 | 同上 + 报一次完整性告警 | 同上 | 同上 + 提示「包已损坏，请重装」 |
| GLB 解析失败 | 同上 | 同上 | 同上 |
| 尺寸/朝向上限越界 | 用 fit 兜底（clamp）并在开发日志告警 | 同上 | 同上 |

无论选哪条：**回退必须可见**（I5-07），且回退不能把「模型失败」升级成「安装失败」或「不可启动」。

### C5-08 红线（不随任何决策变化）

1. **不放宽 `city.game.run.bytes`**：它是 Runner 白名单，`city_run_window.rs:1637` 逐字钉死 7 个 arm；入口模型通道是另一条方法，不是它的新参数。
2. **不碰宿主预置注册表 schema**：`preset_games.rs:83` 的 `exact_payload` 与 `:111-119` 的 `{gameId, pinnedRef, buildId, contentDigest, bundleDir}` 校验是冻结的。
3. **不提供 mint/签发**：City 不能给资产签授权，也不能伪造 grant；授权判定只在 Host。
4. **不放宽 SDK manifest schema**（N5-09），本期不改 `assets[]` 形状。
5. **尺度只从 `@oh-agent/city-sdk/scale` 与 `worldScale.ts` 取**（1 unit = 2 m，`worldScale.ts:1-13`）；不写魔数，不把米制与单位混用。

---

## 5. 与 PR #94 的关系

### 5.1 保留（这些判断是对的，换方向后仍然需要）

| 保留项 | 位置 | 理由 |
|---|---|---|
| 「已安装 ≠ 可启动」判据 | `cityBuiltinEntryGate.ts:41-44` | 入口模型可以按安装给，但**点击必须按可启动给**；这条判据是两件事的分界线，不能删 |
| `pickLaunchEntry` 作为正式入口唯一判定源 | `launchBlockers.ts:43-51` | 防止 preview 壳冒充可玩（RUN-01 的结论） |
| 轮询取数 + 失败置 null | `useCityBuiltinEntryGate.ts:14`、`:23-45` | 安装后最迟 5s 生效，不需要重启 |
| fail-open 的**方向** | `cityBuiltinEntryGate.ts:48-56` 语义 3 | 数据不可得时不能把玩家已有功能藏掉；新语义下要换成 D5-C 的回退策略，但「宁可多给一个入口也不静默拿走」这条原则保留 |
| 纯判定 + 取数分离 | 两个文件 | 可用 node 测试直接钉语义 |

### 5.2 必须改

| 必改项 | 位置 | 改成什么 |
|---|---|---|
| 点 3D 机甲报错并 return | `CityApp.tsx:592-596` | 改成 C5-06 的启动；只有在「无安装且 D5-A 选下线」时才允许提示不可用 |
| 工具条整条不发布 | `CityApp.tsx:1127-1131` | 入口模型的可见性由安装驱动；工具栏项的存在与否按 D5-A 决定，**不能**再作为「双入口」的解法 |
| 设置页 `mechaVisible` | `CityApp.tsx:1234`；`CityExperience.tsx:296`、`:651` | 同上：改名/改义为「入口模型是否可用」，而不是「内建机甲是否让位」 |
| 怪兽整组件卸载 | `CityApp.tsx:1243` | 恢复渲染（A5-4）；可见性由安装驱动，且 3D 面与 DOM 标签面同进同出 |
| 闸门取值域三处同步 | `cityBuiltinEntryGate.ts:27-29`；`builtinGamesRegistry.ts:44-50`；`scripts/builtin-games-lib.mjs:64-66` | 新增取值（建议 `entry-model-when-installed`）必须三处同改，且生成器要能表达「按入口模型」而非只表达「藏内建」 |
| 飞机/机甲共用构建闸 | `cityAirport.ts:58` | 拆成两个独立判据，否则无法分期接包（N5-06） |
| 安装态无资产元数据 | `city_game_install.rs:403-407` | 按 C5-01 扩展 |
| 小地图 `games` 页签数据源 | `CityMinimap.tsx:144`、`:179-181` | 从 `creatorGames` 扩成「已安装游戏的入口位姿」；点击与 3D 点击走同一条启动路径（A5-6） |

### 5.3 可以退役（取决于 D5-A）

- 若 D5-A 选「全部下线（City 不再自带任何玩法）」：`hide-when-formal-launchable` 这个 mode 本身退役，闸门文件退化为「安装驱动可见性」的一个 helper；
- 若选「保留为未安装时的回退」：mode 保留但语义扩成三态（未安装→内建 / 已安装可启动→包 / 已安装不可启动→按 D5-C）；
- 若选「分两期」：第一期保留，第二期退役。

### 5.4 不要碰

- `apps/desktop/src-tauri/src/preset_games.rs` 的预置注册表 schema（`exact_payload`，`:83`、`:111-119`）；
- `apps/desktop/src-tauri/src/city_run_window.rs` 的 Runner 命令白名单与它的测试（`:377-390`、`:1637`）；
- `city.game.run.bytes` 的任何语义（C5-08 红线 1）。

---

## 6. 决策点（**待裁定，本文不替用户决定**）

### D5-A 内建玩法去留

| 选项 | 含义 | 影响 |
|---|---|---|
| A-1 全部下线 | City 不再自带驾驶仿真 / 飞行练习 / 机甲战棋 / 怪兽遭遇；没装包就没有对应玩法 | 最彻底、最少双入口；但**未安装用户的功能被拿走**，与 PR #94 的 fail-open 精神相反；「打开 City 先装一个包才能玩」是产品级变化 |
| A-2 保留为未安装时的回退 | 装包前用内建，装包后内建让位 | 兼容性最好；但要同时维护两套玩法与两套入口，且必须处理 N5-13（跨城误藏）与「已安装但不可启动」的三态 |
| A-3 分两期：先保留回退，下一期再下线 | 本期只做入口模型 + 启动；下线另立 SPEC | 风险最低、可交付最快；代价是「两套并存」的时间变长 |

### D5-B 授予时机（包把入口模型给 City 用，要不要新的授权门）

| 选项 | 含义 | 影响 |
|---|---|---|
| B-1 安装即授予 | 装完即可读入口模型，无额外确认 | 摩擦最小；信任面增量最小（只读 sealed build 资产、不执行、不写）；与「安装授权 ≠ 执行授权」不冲突，因为入口模型不是执行。风险：用户对「安装时我还同意了资产被 City 读」没有第二次知情 |
| B-2 首次点击确认一次并记住 | 第一次点入口时弹一次「允许 City 读取该游戏的展示模型」 | 知情最清楚；成本=一个确认面 + 记忆存储（按 installationId 或 gameId+buildId）+ 拒绝后的入口状态；风险=拒绝后景观缺口 |
| B-3 每次点击都确认 | — | 与正式 Run 的启动确认叠加成两次确认，体验最差；无额外安全收益（数据相同） |

### D5-C 失败回退（字节拿不到 / GLB 解析失败 / 摘要不命中）

| 选项 | 含义 | 影响 |
|---|---|---|
| C-1 退回 City 程序化模型仍可点 | 景观不塌，点击照样启动包 | 体验最稳；代价是「程序化模型短期不能退休」，A5-2 的收益被部分抵消，且会让人误以为包模型已经生效 |
| C-2 不显示入口模型 | 没有模型就没有入口 | 语义最干净（入口=包）且最难被误解；代价是任何字节/解析故障都会让玩家「景观少一块」，且必须先有可见提示 |
| C-3 显示但点了提示安装/修复 | 用占位框（或半透明剪影）保留位置与可点性 | 折中：位置信息不丢、失败可见；成本=多一套占位美术与文案，且需要区分「未安装」「已安装但坏了」 |

### D5-D 点击语义：位姿/遭遇参数去哪（**写作中新发现，必须裁定**）

| 选项 | 含义 | 影响 |
|---|---|---|
| D-1 忽略参数 | 点击=启动该游戏的正式入口，起点/遭遇由游戏自己决定 | 最小实现，不改启动合同；代价=「点哪台车」的意义消失（城区配色仍可表达，但起点不再跟随）；今天的 `playableAt()` 位姿计算变成纯装饰 |
| D-2 启动增可选 `entryPoint` | `city.game.run.launch` payload 增加位置/遭遇 id（如 `{x,z,heading}` 或 `{encounterId}`），Host 记入 grant，游戏侧从 SDK 读取 | 语义最完整；代价=改 `plugin_host.rs:2161` 拦截 + `city_run_window::launch` + grant 记录 + SDK 交付面 + 所有包的消费约定 → 实质是跨包合同变更，需要单独立项 |
| D-3 双轨（无参启动 + 保留内建带参入口） | 包入口只做「启动这个游戏」，内建入口继续承载「从这个位置/这场遭遇开始」 | 不阻塞本期；代价=强依赖 D5-A 选 A-2/A-3，否则内建入口一下线参数就没地方去 |

### D5-E 入口位姿由谁定（**2026-12-14 新增，必须裁定**）

| 选项 | 含义 | 影响 |
|---|---|---|
| E-1 City 布局决定 | 位姿沿用今天的 City 侧位置（机坪、每城区地标车位、遭遇点），安装只决定「出不出现」 | 最省事，与 N5-06 / N5-07 的现状一致；但「特定建筑或区域」完全由 City 说了算，包无法表达自己的入口想在哪 |
| E-2 包声明入口锚点 | 包声明「我的入口要放在哪类锚点」（如 `airport-apron` / `district-stall` / `encounter`），City 提供锚点 | 最贴「把游戏的模型传递到 City 特定建筑或区域」；代价=要定义锚点词表与匹配规则，位姿仍在 City 侧（包只选锚点类） |
| E-3 用户在 City 里摆 | 安装后由用户在 City 中把入口模型摆到任意建筑 / 区域 | 最灵活、最像「City 有趣的地方」；代价=需要一套摆放 UI、持久化、冲突处理与多入口上限，工作量最大 |

### D5-F 入口模型来源的判据放哪（**2026-12-14 新增，必须裁定**）

A5-2 已定「真模型用包的、程序建模/占位盒用程序生成」，但**谁来告诉 City 某个 gameId 属于哪一种**还没定。

| 选项 | 含义 | 影响 |
|---|---|---|
| F-1 包声明 | 包在 manifest 里声明入口模型来源（assetId 或 procedural） | 最贴 A5-2「看游戏资产」的原意；但 N5-09：SDK `assets[]` 是严格键，要改 SDK 校验并重算 `manifestDigest` / buildId / `registryDigest`。一次性合同成本，换永久解耦 |
| F-2 City 侧映射表 | `scripts/builtin-games-lib.mjs` 里每 gameId 一条，标明 assetId 或 procedural | 本期最快；但违反 P5-02——每个新游戏都要改 City，且包换了真模型 City 不知道，必须人工同步 |
| F-3 自动判定 | 按字节大小 / 内容启发式判断是不是占位盒 | 不用维护，但不可靠且不可解释；**不推荐** |

**当前状态**：占位盒期四类一律走程序生成（已裁定），所以本决策**不阻塞 W5-A / W5-B / W5-C**；它决定 W5-F 完成后怎么切换。

### 6.5 架构评审意见（2026-12-14；不替用户裁定，但给出倾向与理由）

按 §0.5 的原则逐条对照，五个待裁定里有四个在架构上有明确倾向：

| 决策 | 架构倾向 | 理由 | 违反的原则 |
|---|---|---|---|
| **判据放哪**（包模型 vs 程序生成） | **包声明**，不推荐 City 侧映射表 | 映射表让每个新游戏都要改 City，且判据与包资产脱节（包换了真模型，City 侧不知道）。代价是改 SDK `assets[]` 严格键并重算 `manifestDigest`/buildId/`registryDigest`——这是**一次性合同成本**，换来永久解耦 | P5-02 |
| **D5-A 内建玩法去留** | **A-3 分两期**，但必须写明退役条件与期限 | A-2 长期并存＝两套玩法 + 两套入口，维护面翻倍且永远收不掉；A-1 立刻下线是产品级功能回收，不该由实现侧决定 | P5-01 / P5-09 |
| **D5-B 授予时机** | **B-1 安装即授予** | 入口模型是只读景观数据、不产生执行能力，与「安装授权 ≠ 执行授权」不冲突；B-2 要引入「记住一次」的状态面（按 installationId 或 gameId+buildId），是新的持久化面 | P5-03 |
| **D5-C 失败回退** | **C-1 退回程序化模型**，但必须可见且标为过渡 | 景观不塌、点击仍可用；代价是程序化模型短期不能退休——所以必须配 I5-07 的可见提示，避免误以为包模型已生效 | P5-06 |
| **D5-D 点击参数语义** | **D-2 启动增可选 `entryPoint`** 作为终态 | D-1 永久丢掉「点哪台车 / 哪个遭遇点」的语义，让 `playableAt()` 的位姿计算变成纯装饰；D-3 强依赖 D5-A 不选 A-1。终态必须是合同里能表达起点 | P5-01（入口是触发器，起点是触发语义的一部分） |
| **D5-E 入口位姿由谁定** | **E-2 包声明锚点类** | E-1 让包无法表达自己想去哪；E-3 引入新的用户状态面（摆放、持久化、冲突），工作量与风险都最大 | P5-02 / P5-03 |

**另外一条与决策无关但必须现在定**：C5-02（命令面 `city.game.install.asset`）与 C5-03（scheme `ohcityasset://` 扩到 installation）**不能长期双轨**。二选一或明确分层（P5-03）。**已采纳：W5-A 走 scheme 扩（2026-12-14）**——它已有 grant 校验、路径限制与 webview 归属判定，命令面从零起。落地形态见 §6.6。

---

### 6.6 W5-A 实施反馈与 SPEC 修订（2026-12-14）

W5-A 已实现（分支 `feat/run05-install-asset-channel`，提交 `57247a22`，3 文件 +523/−48）。实施中发现 SPEC 有五处需要修订，**以本节为准**：

| # | 位置 | 问题 | W5-A 的处理 / 建议修订 |
|---|---|---|---|
| 1 | §2.4 F5-22 | 基线写错：`city.game.run.bytes` 被描述成「绑定活跃 Run grant 的可用通道」，实际是恒定 fail-closed 桩（`city_runtime.rs:559-564`） | 已在 §2.4 就地修订。**不影响 W5-A**（红线要求不动它），但影响工作量估算 |
| 2 | C5-02 vs C5-03 vs §7 W5-A 验收 | 三处不自洽：C5-02 命令面 payload 是 `{installationId, assetId, offset}`（按 assetId 定位），C5-03 的 scheme URL 是 `<buildId>/<sha256>.glb`（**没有 assetId**），而 W5-A 验收条又要求「三处白名单」——只有命令面才需要 | **路径同时带 `assetId` 与 `<sha256>`**：`ohcityasset://localhost/v1/install/<installationId>/<buildId>/<assetId>/<sha256>.glb`；host 把摘要当不可信 pin 去核 build 记录、把 assetId 拿去解析 manifest。走 scheme 故白名单一字未改。**建议把 C5-03 的 URL 形状改写成含 assetId**，否则「按 installationId + assetId 授权」在 scheme 下无法逐字落地 |
| 3 | C5-02 第 2 步「该安装属于当前 city_instance」 | 不可实现：scheme 请求不带 `cityId` 也不带 `city_instance`；且 `city_instance` 在本仓库是 **webview label**（`city_runtime.rs:591`），与 `cityId` 是两个东西 | 改成「安装行自身的 `cityId` 仍存在且未归档，否则按未安装 fail-closed」。P5-05 的意图（作用域必须带 cityId）保留，**但 SPEC 这句需要改写** |
| 4 | C5-02 的限流与进程内 LRU 缓存 | 在 scheme 下无处安放：按窗口记账的总量上限需要状态面，LRU 需要第二套失效点（卸载/停用/换城都要清） | **未实现**。webview 的 HTTP cache 已承担缓存（URL 含 `buildId` + 摘要，`immutable` 安全）；32 MiB 总量上限**结构性不可达**——sealed 构建每资产 ≤2 MB、总 ≤5 MB。**若评审坚持要进程内缓存，请说明它比 HTTP cache 多解决了什么** |
| 5 | C5-02 第 6 步的 offset 分块 | C5-03 的 URL 形态里没有 offset 字段 | 按 HTTP 语义实现为单区间 `Range`：超 512 KiB 自动裁块，越界 416。**已补**「scheme 用 Range，命令面用 offset」（C5-03 正文） |
| 6 | C5-02 授权边界的限流三层 | 「单次 ≤512 KiB / 单资产 ≤8 MiB / 窗口总量 ≤32 MiB」在 scheme 下不可达：sealed 每资产封顶 2 MB（`creator_code_game.rs:311`），因此 `MAX_INSTALL_ASSET_BYTES = 8 MiB` 是**死闸**、`game_asset_too_large`/413 是**死错误码** | **默认响应整份（≤2 MB），只有显式 `Range` 才裁 512 KiB**。8 MiB 闸要么改成 2 MiB 对齐 sealed 上限并注明「第二道闸」，要么删除——不留一个看着在管、实际不管的闸（W5-A 复审 F-3） |
| 7 | C5-03 原写「在 `lib.rs:5872` 旁边再注册一个 scheme」 | 实际是**扩既有 scheme**、复用 `city_asset_webview_authorized` 与路径限制；新开 scheme 会把同一套判定抄第二遍 | C5-03 正文已按实际改写；三处白名单一字未改（`creator_city_host.rs:16-29`、`creator_projects.rs:2400`、`creator_city_host.rs:43`） |

W5-A 落地面：安装行 DTO 新增 `assets: [{ assetId, path, type, sha256, byteLength }]`（`assetId/path/type` 来自 manifest，`sha256` 来自 build 记录，`byteLength` 来自 stat；**注释明确这是展示数据、不是授权**，缺项一律跳过不编造）。9 条新单测覆盖未安装 / 停用 / 换 buildId / 摘要不命中 / 落盘字节被篡改 / 非 model 资产 / 逃逸路径 / 越界 offset / 正确字节与分块。

**未验证缺口**：本机 Rust 单测无法执行（`0xC0000139`，仓库已记录的 Windows 既有缺陷），9 条新用例与 Runner 白名单、`run.bytes`、`preset_games` 三个既有关键面**只能由 CI 的 Linux `cargo test --lib` 覆盖**。

---

## 7. 工作包与路线

| 包 | 内容 | 依赖 | 验收 |
|---|---|---|---|
| W5-A | Host 侧资产清单 + 字节通道（C5-01/C5-02）：三处白名单、校验顺序、限流、缓存、错误码、单测（含逃逸/换 buildId/摘要不命中/越界 offset） | D5-B 裁定 | 安装态可读到正确字节；任何篡改都拿不到字节；`run.bytes` 白名单测试仍绿 |
| W5-B | City 侧读取与解析（清单 + 字节 + GLTFLoader + 预算），纯函数层可 node 测试 | W5-A | 三种失败（无清单/坏字节/坏 GLB）各有一条测试 |
| W5-C | 引擎入口模型端口与占位替换（C5-05）：`replacePlayableEntry`、机甲 children 约定、共享池与 dispose | W5-B | 异步加载不改变首帧时序；替换后可点、位姿正确；卸载无泄漏 |
| W5-D | 四类入口接线：car（每城区）/plane/mecha（拆 `cityAirport.ts:58`）/monster（含 DOM 面）；点击走 C5-06 | W5-C | 四类各自「装前 / 装后 / 卸载后」三态验收 |
| W5-E | PR #94 收敛（§5.2 全部条目 + 闸门取值三处同步 + 生成器） | D5-A 裁定 | 注册表 `registryDigest` 更新且测试钉住；不再出现「装了就整条藏起来」 |
| W5-F | **包侧真实入口资产**（N5-01）：把 proxy 盒替换成可辨认的车/飞机/机甲/怪兽 GLB。**本包完成前，四类入口一律走 City 程序生成（已裁定）**；本包完成后按 D5-F 的判据把对应 gameId 切到包资产 | 与 W5-A 并行 | 视觉验收；包侧 digest/registry 同步更新；切换后入口来源从程序生成变为包资产 |
| W5-G | 观感、尺度与预算：fit 策略（目标包围盒 + 朝向约定）、tint（城区配色）、夜间灯光不重编译材质（`playableVehicles.ts:9-11` 的既有教训） | W5-C | 截图对照 `REAL` 表；帧预算不退化 |
| W5-H | 回归与验收脚本：多入口不双开、5s 内生效、失败回退、预算、卸载清理 | W5-D | 脚本化，可进 CI（不依赖真机手点） |

路线：W5-A ∥ W5-F → W5-B → W5-C → W5-D → W5-E → W5-G → W5-H。**任何一个 D5 决策未裁定，W5-D/W5-E 不启动**（它们直接编码决策）。

---

## 8. MVP Gate 与硬门

| # | 门 | 判据 |
|---|---|---|
| G5-MVP-1 | 合同冻结 | D5-A/B/C/D/E/F 全部裁定，§4 合同评审通过 |
| G5-MVP-2 | 一条真实端到端 | `miami.driving` 的 `car.glb`：装包 → 车位出现包模型 → 点击 → 正式 Run 启动 → 退出后入口回到可用；全程无 City 程序化车模参与。**依赖 W5-F 完成**（占位盒期一律走程序生成，见 A5-2 裁定） |
| G5-MVP-3 | 不双入口 | 同一 gameId 在同一时刻只有一种入口形态可点（内建或包，不并存） |
| G5-MVP-4 | 卸载即消失 | 卸载/停用后 5s 内模型与可点目标一起消失，无残留 Object3D、无 texture 泄漏（用 renderer.info 断言） |
| G5-MVP-5 | 失败可见 | 三类失败各有一条可见提示，且不产生「虚假已启动」 |
| G5-MVP-6 | 预算 | 首帧预算不退化（入口模型不得阻塞首帧）；单次资产读取 ≤ 512 KiB/块，总 ≤ 32 MiB |
| G5-MVP-7 | 小地图一致 | 四类入口在 3D 场景与小地图上同时可见；小地图点击与 3D 点击走同一条启动路径；卸载后 5s 内两处同时消失（A5-6） |

不变量（实现期必须一直成立）：

| # | 不变量 |
|---|---|
| I5-01 | 入口模型的字节只来自该安装的 sealed build，且 sha256 命中 build 记录；不得来自 City 磁盘任意路径 |
| I5-02 | 资产通道只读、不写、不执行；不放宽 `city.game.run.bytes` 白名单 |
| I5-03 | 未安装 / 不可启动 / 校验失败 → 不发字节（fail-closed）；界面失败方向按 D5-C |
| I5-04 | 同一 gameId 不双入口（沿用 I4-12 的精神，解法从「藏内建」改为「安装驱动」） |
| I5-05 | 卸载/停用 → 模型与可点目标同帧失效；资源释放可断言 |
| I5-06 | 尺度只从 `@oh-agent/city-sdk/scale` / `worldScale.ts` 取；不写魔数；1 unit = 2 m |
| I5-07 | 任何回退都可见（一句话文案），不静默 |
| I5-08 | 列表里的摘要只作展示；字节通道每次重校验（不信任列表） |
| I5-09 | `pickLaunchEntry` 仍是正式入口唯一判定源；City 侧不复制启动判定 |

---

## 9. 风险

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R5-01 | **包内 GLB 是占位盒**（N5-01） | A5-2 的收益为零：换了来源，画面仍是盒子 | **已裁定（2026-12-14）**：占位盒期走程序生成，景观不退化；风险窗口收敛为「W5-F 到位前，入口模型不是包资产」，切换判据由 D5-F 负责 |
| R5-02 | 信任面扩大 | 任何 City webview（含被注入内容的）都能读已安装包的资产 | 只读、只限 `model/glb`、按安装与 city 绑定、限流；不提供枚举接口（必须带 assetId） |
| R5-03 | 尺度/朝向不匹配 | 包 GLB 无单位与朝向约定，fit 策略会改变外观（车卡进地面、飞机横在跑道上） | 合同固定「目标包围盒 + 朝向 = 局部 -Z 或 +X」并加测试；W5-G 用截图对照 `REAL` 表 |
| R5-04 | 异步加载 vs 同步构建 | 引擎在构建期摆位，GLB 后到 → 入口晚出现或闪烁 | 占位组 + replace（C5-05 规则 2）；禁止延后整个场景构建 |
| R5-05 | 拾取退化 | 单 mesh GLB 让 `mechaPick` 的逐台补判失效（N5-07/F5-09） | 合同硬性要求 children 结构或改盒生成；加「点第三台也能命中」的测试 |
| R5-06 | 参数语义丢失 | 点哪台车/哪个遭遇点变得无意义（G5-07） | D5-D 必须先裁定；D-1 时要在 UI 上弱化位置暗示，避免欺骗 |
| R5-07 | 缓存键错配 | installId 不变而 buildId 变 → 旧模型喂新安装 | 缓存键含 buildId（C5-02/C5-03） |
| R5-08 | 许可/来源 | 包内模型可能是第三方素材，展示在 City 里等于二次分发 | 评审时确认包侧资产许可；入口模型只从包读，不复制进 City 产物 |
| R5-09 | 闸门语义漂移 | 把「入口模型可读」误当成「可启动」，回到 PR #94 之前的状态 | I5-04 + G5-MVP-3 + 纯判定测试 |

---

## 10. 明确不做

- **不改宿主预置注册表 schema**（`preset_games.rs` 的 `exact_payload` / 五字段条目）；
- **不提供 mint / 签发能力**：City 不能签资产授权、不能造 grant；
- **不放宽 `city.game.run.bytes`**，也不给它加新参数（Runner 白名单不动）；
- **不做 SDK manifest schema 变更**（不加 `role`/`entryModel` 字段），本期用映射 + id 约定；
- **不把公共面米制单位搞混**：比例只从 `@oh-agent/city-sdk/scale` 取，1 unit = 2 m；
- **不新写第二个 GLTF 解析器**：复用 `GLTFLoader` 与 `GltfAssetPool` 的既有形态（`creatorSceneModels.ts:16-28`），不复制一份预算/共享逻辑；
- **不迁移玩法**：不搬 City 侧 Mecha / Flight / Driving 的规则与表现（RUN-04 已划边界）；
- **不做远程/多人**，不做入口模型的用户自定义（那是 Creator 世界包的事）；
- **不在本期做「点击回到运行中的 Run」**（状态机里留了位置，实现另议）。

---

## 11. 下一步

1. **评审裁定 D5-A / D5-B / D5-C / D5-D**（§6）。D5-D 是本文新增项，它决定 §4 的 C5-06 是否要扩启动合同。
2. **评审确认 §4 的三处工程选择**：命令面 vs scheme（C5-02/C5-03）、入口模型判定（C5-04 的 a+c）、机甲拾取结构（C5-05 规则 3）。
3. **锁 baseline**：`git fetch` 成功后把 §2 的事实对 `dev` 逐条复核，尤其 N5-01（资产字节）、N5-09（SDK 严格键）、N5-11（启动 payload）——这三条直接决定成本估算。
4. 门禁通过后按 §7 实施：W5-A ∥ W5-F 先起，W5-D/W5-E 必须等 D5 裁定。

**本文不实现任何代码。**

---

## 附：本文用到的核验命令（可复现）

```
git -C <worktree> worktree list
git -C <worktree> log --oneline -1 9b1378c1
# 事实核验：逐文件读源码；grep 一律限定 path
grep -n "city-playable-mecha" apps/agent-city/ui/src/engine/render/playableVehicles.ts
grep -n "Installation consent is not execution authorization" apps/desktop/src-tauri/src/city_game_install.rs
grep -n "runner_method_surface_has_no_city_write" apps/desktop/src-tauri/src/city_run_window.rs
```
