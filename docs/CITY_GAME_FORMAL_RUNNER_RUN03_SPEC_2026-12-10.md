# City Game 正式玩法第三阶段（RUN-03）实施 SPEC

> 版本：v1.6（归属固化）· 2026-12-12（v1.5 正式入口落地 · 2026-12-12；v1.4 能力绑定收口 · 2026-12-12；v1.3 支撑面 SDK 面 · 2026-12-12；v1.2 裁定落版与开工记录 · 2026-12-11；v1.1 按代码现状复核 · 2026-12-11；v1.0 架构评审定稿 · 2026-12-11；v0.1 草案 · 2026-12-10）
> 状态：**v1.0 架构评审通过，裁决 keep-narrow。v1.2 记录用户裁定（D3-12 → 路线 B，D3-16 → 飞车纳入本轮）并按用户指令在 `feat/run03-driving` 开工；v1.5 记录 W3-G 正式入口落地、v1.6 记录 W3-H 入场凭据合同上收**；D3-11 / D3-13 / D3-14 / D3-15 按 §11.2 的起草建议执行、待评审确认（§0.3、§15）。评审指令第 8 条（“本轮只提交规格修订”）由用户开工指令替代。
> 评审：2026-12-11 架构评审——方向 95 / 公共能力复用 95 / 模块职责划分 90 / 接口合同完整性 75 / 实施范围控制 70 / 验收标准 80 / 综合 84（主观评分，非代码完成率）。**评分针对 v1.0；v1.1 未经复审。**
> 基线：**已合入部分以 `dev@1420bf6c` 为准**（PR #81 merge commit，2026-12-10 合入；本文 v1.0 已随 #81 进入 `dev`）。v1.1 的事实核验在 `feat/run02-closeout@7291eb1b` 上逐条重做——它等于 `dev@1420bf6c` 加两个尚未进入 dev 的提交：`2b1128ad`（文档）与 `7291eb1b`（RUN-02 第三轮修复）。§2.1 provenance 列：`dev` = `dev@1420bf6c` 上成立；`包` = 游戏包内成立，且 dev 与 `7291eb1b` 一致；`第三轮` = 只在 `7291eb1b` 上成立、与 dev 不同。**所有行号均为 `7291eb1b` 的行号。**（v1.0 在 `452be88e` 上核验，其基线描述“远端 `dev` 为 `78a90cbf`、#81 未合入”已过时。）**RUN-03 baseline commit 仍待锁**：第三轮修复进入 dev 之后锁定（§1.1 GATE-4）。
> **修订记录**：v1.1 按“重新锁定 baseline 时逐条复核”的要求完成复核并回改 §1.1 与 §2.1 / §2.2（v1.0 曾约定 provenance 列“不回改”；本版即是那次复核）。修订明细见 §0.1。**文档边界**：本文与 RUN-04 SPEC 已随 #81 进入 `dev`，但**不属于 RUN-02 的评审与验收范围**，应作为独立评审范围处理。
> 关联：[RUN-01 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN01_SPEC_2026-12-06.md)、[RUN-01 验收记录](RUN01_ACCEPTANCE_RECORD_2026-12-09.md)、[RUN-02 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN02_SPEC_2026-12-09.md)、[RUN-04 实施 SPEC](CITY_GAME_FORMAL_RUNNER_RUN04_SPEC_2026-12-11.md)、[预置桥 RUN-01b SPEC](CITY_GAME_PRESET_BRIDGE_RUN01B_SPEC_2026-12-06.md)、[解耦执行 SPEC](CITY_GAME_DECOUPLING_EXECUTION_SPEC_2026-12-05.md)、[共享游戏基础设施 SPEC](CITY_SHARED_GAME_FOUNDATION_SPEC.md)。
> 编号约定：本文的事实/缺口/约束/不变量/决策/风险编号一律带 `3` 后缀（F3-xx / G3-xx / C3-xx / I3-xx / D3-xx / R3-xx），工作包用 `W3-x`，提交序列用 `A3-x`。引用 RUN-02 的 F-xx / G-xx / I-xx 时一律写明“RUN-02 F-xx”。
> 范围：RUN-01 建立可信运行机制（安装 → 授权 → 冻结 → 运行 → 释放）；RUN-02 验证第一个独立游戏（Flight）；**RUN-03 验证公共能力的可复用性**（Driving + 支撑面 + 滑动求解 + 第二个独立游戏）。RUN-03 的成功标准不是“汽车能开”，而是**开发第二个游戏时不需要再造第二套引擎**。
> **发布定位**：RUN-03 **不阻塞首次 Alpha 发布**。产品发布主线仍是 RUN-02 → W00 → W06 / COMM-02 → Alpha；RUN-03 属平台演进主线，可在独立分支并行。

---

## 0. 修订记录

### 0.1 v1.1 修订明细（按 `7291eb1b` 的代码现状复核）

| # | 代码现状 | v1.0 写法 | 本版落点 |
|---|---|---|---|
| 1 | PR #81 已以 `1420bf6c` 合入 `dev`，本文 v1.0 亦在其中；分支上的 `7291eb1b` 尚未进入 dev | GATE-1「⛔ 未合入」；provenance 分 `dev` / `PR#81` | 文首基线、§1.1、§2.1 provenance 说明、F3-29 |
| 2 | driving manifest **从未声明** `storage.game`（F3-01） | §5.6 与 W3-F2 要求「driving manifest 移除 `storage.game`」 | §4、§5.6、§6.1 W3-F2 |
| 3 | 驾驶包内**没有** `handbrake`；制动由反向输入产生，VTOL 的专属输入是 `thruster`，Space 在宿主表与 City 侧驾驶里归属不同（F3-33） | D3-04 / §5.4 以 `handbrake` 为玩法专属动作 | §4、§5.4、D3-04（转 D3-15 复议） |
| 4 | SDK `physics` 面只有 TOI 与安全前缀，**不含滑动求解** | G3-05「滑动求解两套」 | G3-05 |
| 5 | 应用侧 driving 目录是 16 个 2 行转发桩（15 个指向 `@oh-agent/miami-driving`） | F3-06「17 个同名文件」 | F3-06 |
| 6 | 正式 Run 的场景捕获**不带路面**（F3-30） | §8.1 未列任何捕获改动 | G3-12、§5.1 规则 7、§6.1 W3-C、§8.1 |
| 7 | 公开 `physics` 面没有可越策略入参、结果不带 role；驾驶内核要的是 `Solid[]` 与 `hit(poly, policy)`（F3-31） | §5.3「消费宿主注入的 versioned 实体集」且「不扩大 `PhysicsAPIV1`」，未说明通道 | G3-11、§4、§5.3、§6.1、§6.3 C3-13、§7 注、D3-12 |
| 8 | `footprintSupport` / `validateMotion` 吃整份 `SurfaceRegionsBuild`（F3-32） | §5.1 规则 4 / 5 要求判定保留且只给有界查询，未给接缝；三个合同类型未定义 | G3-13、§5.1、D3-13 |
| 9 | 仓库内无车模 GLB；`spawn()` 只接受 manifest 的 `model/glb`（F3-34） | W3-G 未列车模资产 | G3-14、§6.1 W3-G、§8.1 |
| 10 | 运行钟「暂停期间继续走」钉在 SDK 合同注释与实现（D-4，F3-35） | W3-F1「由宿主策略决定暂停 / 挂起语义」，内容列为空 | G3-16、§5.4、§6.1 W3-F1、D3-14 |
| 11 | 路面捕获自带 `revision` / `worldRevision`（F3-36）；同一次捕获下身份不一致不会自然发生 | §5.2 / C3-08 的 `surfaceRevision` 三元组不含路面内容；A3-17 未说明测试手段 | G3-17、§5.2、§6.3 C3-08、§9 A3-17、D3-11 |
| 12 | 确认框 `terrain.sample` 的人话是 Flight 专属（F3-37） | §8.2 只要求为新权限补说明 | §5.6、§8.2 |
| 13 | `7291eb1b` 改动了相机端口与 `InputAPIV1`，相关文件的行号随之变化；另有引用偏差（`snapshotWorld.ts:194-198` 实为区域体积几何，`launchBlockers.ts` 差 2 行） | §2.1 位置列 | F3-03、F3-15…F3-18、F3-22 |
| 14 | 驾驶包内有完整的飞车（VTOL 推进器）物理与世界适配，是内置「驾车」面板的正式模式；空中段依赖整份实体集与全部层，专项检查脚本未登记，游戏 SDK 没有空中词汇（F3-38…F3-42） | 只在 §3.2 / §5.3 写“VTOL 归驾驶包”；§8.1 / §12 的“VTOL preset 延后”指 Flight 的载具预设；完成定义、非目标、工作包都没提飞车 | F3-38…F3-42、G3-18…G3-21、§1.3、§4、§5.1、§5.3、§5.4、§6.1 W3-G、§6.2、§6.3 C3-15、§8.1、§9、§10.2、§11.2 D3-16、§12、§13 R3-18 / R3-19 |

### 0.2 v1.0（对 2026-12-11 架构评审的逐条回应）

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

### 0.3 v1.2（裁定落版与开工记录，2026-12-11）

| # | 事项 | 落点 |
|---|---|---|
| 1 | 用户裁定 **D3-12 = 路线 B**（可信内核碰撞端口，不扩 `PhysicsAPIV1`，D3-03 维持） | §5.3、§11.1、实施提交 `f8278d93` |
| 2 | 用户裁定 **D3-16 = 飞车（VTOL 推进器）纳入本轮** | §1.3 注、§6.1 W3-G、§9 A3-21、§11.1、§12 |
| 3 | D3-11 / D3-13 / D3-14 / D3-15：用户未答复；按 §11.2 起草建议执行，**待评审确认** | §5.1 ⑤、§5.4、§11.2、§15 |
| 4 | 飞车专项检查登记进检查入口（G3-21 / R3-18 前置，先于 W3-A / W3-D 动碰撞入参） | `80a0153e`（manifest + game 组 + CI 步骤 + 双计数锁 118→119 / 32→33） |
| 5 | W3-D 滑动求解上收 SDK surface（逐字节搬迁 + 包侧 re-export 壳） | `09617355`；GR-04 digest 逐字节一致 |
| 6 | W3-A 可信内核碰撞端口 + citySolids 单轨化 + `mountableHeight` 透传 | `f8278d93` |
| 7 | W3-E 单位边界文件 + `@oh-agent/city-sdk` 依赖补齐（F3-27 一并解决） | `6713ef12` |
| 8 | 开工顺序偏离 §1.1 门禁（GATE-2…GATE-4 未清）：用户指令“新建 worktree，开始执行 Run03” | §15；GATE-3 / GATE-4 仍是 RUN-03.2+ 前的未清项 |

---

## 1. 目标与完成定义

### 1.1 启动门禁（规格可先行，实现须等门禁满足）

| # | 门禁 | 现状 |
|---|---|---|
| GATE-1 | RUN-02 代码正式合入 `dev`（PR #81） | ✅ 已满足：PR #81 以 `1420bf6c` 合入 `dev`（2026-12-10）。其后分支上的 `2b1128ad` / `7291eb1b` 尚未进入 dev |
| GATE-2 | Host 可信结算闭环完成（身份面 + 降级判定 + 落库） | 🟡 部分：身份面与降级判定已在 `dev`；规则证据复算未做（RUN-02 §10.1 A-6） |
| GATE-3 | Flight 真机通关验收完成（§9 A1–A13） | ⛔ 未执行：RUN-02 §14 / §15.4 记 A1–A13 一项未做，没有一次完整穿环通关 |
| GATE-4 | 锁定 RUN-03 baseline commit 并回填本文 | ⛔ 待 GATE-3；并等 `7291eb1b` 进入 dev（在此之前本文的行号会随分支继续变化） |
| GATE-5 | §11.2 待裁定项 D3-11…D3-16 定案（v1.1 新增；D3-16 为飞车补记） | 🟡 v1.2：D3-12（路线 B）与 D3-16（纳入）已由用户裁定；D3-11 / D3-13 / D3-14 / D3-15 按 §11.2 起草建议执行、待评审确认 |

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

> **v1.1 补记（飞车）**：§1.2 的完成定义与上面的非目标都没有提到驾驶包的飞车（VTOL 推进器，内置「驾车」面板里与普通汽车并列的正式模式）。它是本轮范围还是非目标，尚无裁定——见 G3-18 与 D3-16。裁定前不要把 §8.1 / §12 的“VTOL preset 延后”读成“飞车已排除”：那一行说的是 Flight 的载具预设（F3-42）。

“入口打开了”“Run 行变 active”“构建成功”都不等于可玩（同 RUN-01 §1、RUN-02 §1）。

---

## 2. 已核事实与缺口

> **provenance 列含义（v1.1）**：`dev` = `dev@1420bf6c` 上成立；`包` = 游戏包内成立，且 dev 与 `7291eb1b` 一致；`第三轮` = 只在 `7291eb1b`（RUN-02 第三轮修复，已提交、尚未进入 dev）上成立或与 dev 不同。v1.0 的 `PR#81` 取值已随 #81 合入并入 `dev`。

### 2.1 事实表

#### A. 驾驶包当前形态（dev 与 7291eb1b 一致）

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-01 | `miami.driving` 的 manifest **只有一个入口** `driving-preview`（`export:"default"`），`permissions` 为 `world.read` / `roads.read` / `input.read` / `ui.hud` / `audio.play.assets`，`requiredCapabilities` 为 `world.snapshot` + `roads.graph`，`limits.maxEntities:1`，`assets:[]`；**不含 `storage.game`** | dev | `games/miami-driving/game.manifest.json:10-16` |
| F3-02 | 默认导出是**诚实收束的预览壳**：`onStart` 里立即 `finish("success", "driving_preview_shell: …")`，不冒充驾驶行为 | dev | `games/miami-driving/src/index.ts:34-41` |
| F3-03 | 宿主启动门只认“id 不以 preview 结尾且 presentation 含 exclusive”的入口；没有则报 `game_entry_preview_only`。driving 唯一入口 id 以 preview 结尾 → **必然被拒** | dev | `apps/agent-city/ui/src/game/codeGameHost/launchBlockers.ts:49-51`、`:12` |
| F3-04 | sealed 注册表里的 driving 同样只有 `driving-preview`（sealed 产物是特定 revision 的快照，不随源 manifest 自动重生成） | dev | `apps/agent-city/ui/src/game/runtime/builtin-games.json:203-211` |
| F3-05 | 对照 Flight：两个入口（`flight-preview` + `flight-run`，后者 `export:"flightRun"`），权限含 `entities.write.owned` / `terrain.sample` / `camera.control`，有 `plane.glb` / `ring.glb` 资产 | dev | `games/miami-flight/game.manifest.json` |

#### B. 解耦与单源现状（本轮最重要的好消息）

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-06 | 应用侧 `apps/agent-city/ui/src/game/driving/` 顶层的 31 个 `.ts` 里有 **16 个 2 行转发桩**：15 个 `export * from "@oh-agent/miami-driving/…"`，`cameraCollisionQuery.ts` 指向 `@agent-vitals/camera-runtime/clearance`；内核实现唯一在包内 → **行为漂移 = 0** | dev | 例：`apps/agent-city/ui/src/game/driving/DrivingKernel.ts:1-2`、`CollisionIndex.ts:1-2`、`cameraCollisionQuery.ts:1-2` |
| F3-07 | 引擎侧 `apps/agent-city/ui/src/engine/surface/{surfaceRegions,SurfaceIndex,collisionIndex,staticSolidContracts,types}.ts` 同样**全部是转发桩**（指向 `@oh-agent/city-game-sdk/surface`）→ 几何规则单源在 SDK | dev | 例：`apps/agent-city/ui/src/engine/surface/surfaceRegions.ts:3` |
| F3-08 | 碰撞几何单源：`CollisionIndex`（`collisionIndex.ts:140`）、保守推进 `sweep`（`:149`）、版本化构建 `buildVersionedCollisionIndex`（`:361`） | dev | `packages/city-game-sdk/src/surface/collisionIndex.ts` |
| F3-09 | 静态固体契约单源（`CITY_SOLID_COMPILER_VERSION`、`MOUNTABLE_POLICY_VERSION`、`conservativeVehicleVerticalRadius`） | dev | `packages/city-game-sdk/src/surface/staticSolidContracts.ts:3,6,25` |
| F3-10 | 追尾相机核心单源（飞行与驾驶共用），净空契约单源在 SDK surface | dev | `packages/agent-vitals-camera-runtime/src/VehicleChaseCamera.ts:72`；`packages/city-game-sdk/src/surface/cameraClearance.ts:7-16` |
| F3-11 | 米↔单位换算单源（`METERS_PER_UNIT = 2`、`m()`、`toMeters()`）；SDK 薄适配显式声明“这里不硬编码比例” | dev | `packages/agent-vitals-city-sdk/src/scale.ts:7,10,13`；`packages/city-game-sdk/src/surface/metersAdapter.ts:16-22` |
| F3-12 | driving 包**零 DOM / React / WebAudio / localStorage 依赖**（检索 0 命中）；唯一的非 SDK 依赖是渲染件用的 `three` | dev | `games/miami-driving/src/**` |

#### C. RUN-02 已建成、驾驶可复用的机制

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-13 | **冻结世界**（已提交 Scene Overlay + 资产包）由 Runner 按 Run 绑定的 cityRevision 冻结，经两个只读窄面下发，损坏 fail-closed | dev | RUN-02 F-37…F-40；`apps/desktop/src-tauri/src/city_run_window.rs` |
| F3-14 | **physics 合同层**：`PhysicsAPIV1` / `PhysicsQueryV1` / `CollisionResultV1`（米制公开面）+ `createMetersPhysicsApi` 薄适配 + `buildVersionedCollisionIndex` 版本化索引，全在 SDK | dev | `packages/city-game-sdk/src/api/types.ts:166-221`、`src/surface/metersAdapter.ts:118`、`src/surface/collisionIndex.ts:361` |
| F3-15 | **宿主 physics 装配**：`compileRunPhysics`（同一次租约捕获、绝不二次 acquire、失败即显式不可用）注入 `context.physics` | dev | `apps/agent-city/ui/src/game/codeGameHost/runPhysics.ts`（文件头三条纪律）、`codeGameSessionV2.ts:258-260` |
| F3-16 | **camera 合同层与宿主实现均已在 dev**：`CameraAPIV1`（follow / release / lookAt）+ 宿主 `threeRenderPort.ts` + `CodeGameRenderV1.camera` 注入 + `camera.control` 进支持集（7 项）。`7291eb1b` 把端口从“固定斜后方偏移、忽略选项”改为复用 `VehicleChaseCamera` 内核：`damping` / `collisionAvoidance` 生效，`orbit` / `first-person` 显式抛 `game_world_capability_missing` | 合同与接线 dev / 端口行为 第三轮 | `packages/city-game-sdk/src/api/types.ts:227-262`；`apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts:152-448`（拒绝分支 `:347-358`）；`codeGameSessionV2.ts:268,283`；`apps/desktop/src-tauri/src/city_run_window.rs:39-42` |
| F3-17 | **语义输入合同层与宿主动作表均已在 dev**：`action()` / `onAction()` / `DEFAULT_SEMANTIC_ACTION_MAP_V1` + `RUN_SEMANTIC_ACTION_MAP_V1`（throttle / steer / pitch / brake / reset）。`7291eb1b` 新增 `InputAPIV1.actionMapped()`（区分“宿主没映射”与“映射了但处于中位”） | dev / `actionMapped` 第三轮 | `packages/city-game-sdk/src/api/actions.ts:40-47,56`、`src/api/types.ts:105-128`；`apps/agent-city/ui/src/game/input/semanticActionMap.ts:14,43-45`；`codeGameSessionV2.ts:284` |
| F3-18 | **运行钟**：`ClockAPIV1.activeRunMs()`（单调、按真实墙间隔推进）与宿主实现已在 SDK；**正式 Run 未注入 `runClock` 端口**，当前回落墙钟推导 | dev | `packages/city-game-sdk/src/api/types.ts:141-153`；`src/host/codeGameHost.ts:420-438`；`codeGameSessionV2.ts:269-288`（构造实参只传 `nowMs`，无 `runClock`） |
| F3-19 | **权限与能力词表已有导航词汇**：`navigation.query`（权限）↔ `navigation.surface` / `navigation.volume`（能力）；`surface.read` / `scene.attach` / `scene.camera` 亦在 V2 词表内 | dev | `packages/city-game-sdk/src/protocol/permissions.ts:31-32,47-49,55,97,104` |
| F3-20 | **快照能力集 7 项**，**不含 `navigation.surface`** | dev | `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts:96` |
| F3-21 | **SDK 公开面无支撑面**：`GameContextV2` 成员为 `world` / `signal` / `launch?` / `dialogue?` / `storage?` / `physics?` / `camera?` / `cityTime?` / `story?` / `actors?` + 继承面；**没有任何支撑面面** | dev | `packages/city-game-sdk/src/api/v2.ts:136-157` |
| F3-22 | `WorldAPIV2.roads()` 只有**中心线**：`RoadEdgeDtoV2` = id / kind / fromAnchorId / toAnchorId / directed / travelModes / centerline，**无路宽、无路面多边形、无可行驶性、无边界** | dev | `packages/agent-vitals-city-sdk/src/contracts.ts:112-119`；`packages/city-game-sdk/src/host/snapshotWorld.ts:61-63` |
| F3-23 | **区域编译器与三角索引已在 SDK**（`buildSurfaceRegions` / `buildSurfaceIndex`，规则版本 4），但其输入是引擎 CPU 三角缓冲产物（`CompiledCitySurface`） | dev | `packages/city-game-sdk/src/surface/surfaceRegions.ts:30,172`、`src/surface/SurfaceIndex.ts:91` |

#### D. 驾驶侧真正的债

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-24 | **固体路径双轨**：driving 自建 `cityCollisionIndex` 走 **legacy unversioned** `buildCollisionIndex`，而引擎 / RUN-02 走 **versioned** `buildVersionedCollisionIndex`；且 driving 的 `structureSolids` **不透传 `mountableHeight`**——引擎侧显式透传并注明“任何一环丢弃都会让真实会话里桥头台阶变成撞不破的墙” | dev | `games/miami-driving/src/driving/citySolids.ts:8-15`；对照 `apps/agent-city/ui/src/engine/surface/compileCitySolidInputs.ts:30-36` |
| F3-25 | **滑动求解留在包内**：`resolveDrivingCollision`（TOI + 滑动，`maxSlides` 默认 4 / 上限 16）；SDK surface 侧无滑动 | dev | `games/miami-driving/src/driving/DrivingCollisionSolver.ts:15-17,27` |
| F3-26 | **单位边界缺失**：driving 全包零 `@oh-agent/city-sdk/scale` import，工作在布局单位且无换算边界；Flight 有同形边界文件 | dev | `games/miami-driving/src/**`（0 命中）；对照 `games/miami-flight/src/units.ts:10` |
| F3-27 | **包依赖缺口**：`games/miami-driving/package.json` 无 `@oh-agent/city-sdk` 依赖，manifest 却声明了 pin（Flight 有） | dev | `games/miami-driving/package.json`；`game.manifest.json:9` |
| F3-28 | **支撑面只在 app 侧编译**：`buildSurfaceRegions` 的调用点全部在 City 应用内，**正式 Run 路径零次** | dev | `apps/agent-city/ui/src/game/runtime/createCityCarSession.ts:156`；`RoadAuditWorker.ts:24`；`driving/spawnPoints.ts:164`；`engine/CityEngine.ts:2368`；另有 `engine/surface/landingPortals.ts:122`、`game/driving/audit/RoadPassabilityAudit.ts:489`、`game/planRepair/testDrive.ts:78`，同样都在 City 应用内 |
| F3-29 | **`dev@1420bf6c` 与 `7291eb1b` 的差异**（v1.0 此行比较的是 `dev@78a90cbf` 与 PR #81 分支，#81 合入后那组差异已消失）：`7291eb1b` 相对 dev 改 26 个非文档文件（+1860 / −252），与本文有关的是——相机端口改为复用 `VehicleChaseCamera`（F3-16）、新增 `InputAPIV1.actionMapped()`（F3-17）、Runner 新增按宿主回执呈现终态的 `settling` 阶段（`run/useCodeGameRun.ts:33`）；`SUPPORTED_RUN_PERMISSIONS` **仍是 7 项**。这些**尚未进入 dev** | 第三轮 | `git diff --stat origin/dev 7291eb1b -- . ':!docs'` |

#### E. 正式 Run 现状对 W3-A / W3-C / W3-G 的约束（v1.1 新增）

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-30 | **正式 Run 的场景捕获不带路面**：`GameSceneSnapshot` 只在 `selection.vehicle === "car"` 时捕获 `drivingWorld`（`CompiledCitySurface` 就在这一份里），而 code-game 会话以 `{ vehicle: "game", activity: "code" }` 申请 → 租约里只有 `staticWorld`（obstacles / sceneSolids / renderedSolids），**没有 `CompiledCitySurface`** | dev | `apps/agent-city/ui/src/engine/CityEngine.ts:381-395`；`engine/gamePort.ts:66-70`；`game/codeGameHost/codeGameSessionV2.ts:237-238` |
| F3-31 | **公开 `physics` 面表达不了驾驶内核的查询**：`PhysicsQueryV1`（from / to / heading / pitch / roll / 三个半长）**没有可越策略入参**，`CollisionResultV1` **不带 role 与可越结果**；SDK 注释写明游戏“不能建索引、不能读宿主私有几何”。驾驶内核要的却是 `resolveDrivingCollision(solids: Solid[], …)` 与 `collision.hit(body, "gameplay")` + `hit.solid.role`；内核空间索引的 `hit` / `sweep` 都带 `mountablePolicy` | dev | `packages/city-game-sdk/src/api/types.ts:166-221`；`src/surface/collisionIndex.ts:146,149`；`games/miami-driving/src/driving/DrivingCollisionSolver.ts:15`；`driving/surfaceFootprint.ts:230,289,296-301` |
| F3-32 | **内核的支撑 / 越界判定吃整份区域产物**：`footprintSupport` / `validateMotion` 的首参是 `SurfaceRegionsBuild`，内部直接用 `regionById` / `supportAt` / 边界段查询与 `mountable.topAt` | dev | `games/miami-driving/src/driving/surfaceFootprint.ts:230-235,237,256,264,305` |
| F3-33 | **驾驶包内没有 `handbrake`**（包内与应用侧 `game/` 目录 0 命中）：`DrivingInputState` 只有 `forward` / `backward` / `left` / `right`，制动由“同时踩下或逆着速度”产生；VTOL 的专属输入是 `thruster`。City 侧驾驶把 **Space 绑给 `thruster`**，宿主语义表把 **Space 绑给 `brake`** | dev | `games/miami-driving/src/DrivingSimulation.ts:16,49-54`；`apps/agent-city/ui/src/game/useCityDrivingPlay.ts:354`；`apps/agent-city/ui/src/game/input/semanticActionMap.ts:43` |
| F3-34 | **仓库内没有车模 GLB**（已入库的 GLB 只有 flight 的 `plane` / `ring`、hello-city 与 tower-defense 的 `cube`、flora、mecha）；driving 的 `CarVisuals` 是程序化 three.js 网格。`spawn()` 只接受 manifest 里 `type: "model/glb"` 的 prefab，否则抛 `game_asset_invalid`；相机 `follow()` 又必须指向实体 | dev | `packages/city-game-sdk/src/host/codeGameHost.ts:646-662`；`games/miami-driving/src/CarVisuals.ts`；`apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts:462` |
| F3-35 | **运行钟语义钉在 SDK**：`activeRunMs()` 的合同注释与实现都是“按真实墙间隔推进、暂停期间继续走”（D-4）。未注入 `runClock` 时回落墙钟；注入后读端口的 `elapsedMs()`，暂停语义取决于端口实现 | dev | `packages/city-game-sdk/src/api/types.ts:147-152`；`src/host/codeGameHost.ts:420-438` |
| F3-36 | **路面捕获自带身份**：`ReadyCitySurfaceCapture` 带 `revision` / `worldRevision`；带路面时场景捕获的 `revision` 取 `drivingWorld.worldRevision`，并经 `gamePort.ts` 成为租约的 revision（code-game 会话目前不读它） | dev | `apps/agent-city/ui/src/engine/surface/citySurfacePort.ts:31-34`；`engine/CityEngine.ts:402`；`engine/gamePort.ts:237` |
| F3-37 | **确认框里 `terrain.sample` 的人话是 Flight 专属**：“read the terrain height under the flight path” | dev | `apps/desktop/src-tauri/src/run_confirm_dialog.rs:137` |

#### F. 飞车（VTOL 推进器）现状（v1.1 补记）

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F3-38 | **飞车物理与世界适配在驾驶包内**：`stepVtolDriving` 的地面段原样调用 `stepDriving`，推进器只叠加垂直通道与助推剂（接地回充、容量有限）；空中段是独立的简化运动学。`VtolWorld` 在地面环境上加三个查询（`lift` / `moveAir` / `supportHeight`），状态多三个字段（`airborne` / `verticalSpeed` / `boost`），输入多一个 `thruster`。`DrivingKernel` 通过可注入的 `KernelStepFn` 换步进函数，逐帧守卫对两种体制同界；`VTOL_PHYSICS_VERSION = 2` | 包 | `games/miami-driving/src/driving/vtolDriving.ts:12-28,31,39-48,54`（地面段 `:64-88`，空中段 `:90-145`）；`driving/DrivingKernel.ts:16-17,47-50,54-56` |
| F3-39 | **飞车在 City 里是会话入参**：`CityCarRequestBase.vtol?: boolean`（注释写明“玩法专属”），由「选择驾驶模式」面板经 `selectVehicle(fly)` → `enterFreeDrive({ vtol: fly })` 传入；比赛、收集、创作者小游戏一律 `vtol: false`。启动上下文 `GameLaunchContextV1` 与 manifest 条目（id / export / presentation）都没有载具模式字段。游戏包用的 `city-game-sdk` 里 `vtol` / `thruster` / `airborne` **0 命中** | dev | `apps/agent-city/ui/src/game/runtime/createCityCarSession.ts:44-45,173,186-190,216-221`；`game/useCityDrivingPlay.ts:174-180,195,227,278,282`；`game/DrivingHud.tsx:67-70,85-87,119`；`packages/city-game-sdk/src/api/v2.ts:20-36`；`games/miami-driving/game.manifest.json:14`；`packages/city-game-sdk/src/**` |
| F3-40 | **空中段有四个整世界依赖**：① 空中碰撞与垂直离地直接吃 `binding.solids`（`resolveDrivingCollision(…, mountablePolicy: "disabled")`、`sweepBody`），落地足迹用 `mountableQueryOf(binding.solids)`；② 天花板 = `max(120, 全部实体的 maxY + 40)`，是对整份实体集的聚合；③ 落地搜索遍历**全部层**（`regions.regions.flatMap(region => region.layerIds)` 逐层 `classify`，取本 tick 垂直行程内最高且通过足迹校验的支撑），`hasDrivableSurface` 同样逐层；④ 悬停地板 `floorAt` 由 City 会话传入 = max(全部 8 类面片在 ground 层的高度, 地形高度)，不传则只剩海平面 0.2 | 包 / dev | `games/miami-driving/src/driving/VtolDrivingEnvironment.ts:21-29,50-58,78-90,97-100,130-163,165-167`；`apps/agent-city/ui/src/game/runtime/createCityCarSession.ts:174-183` |
| F3-41 | **空中段的专项检查不在任何检查入口里**：`scripts/verify-city-driving-vtol.mjs`（279 行，覆盖起飞、悬停地板、天花板、上方实体裁剪、空中撞墙、落地、内核界、`stepDriving` 忽略 `thruster` 的不变式）没有登记在 `scripts/city-kit/verification.mjs`、`verification-manifest.json`、`.github/workflows/verify.yml` 或任何 `package.json`，只在 3 份文档里被引用。已登记的只有 `verify-city-driving-entry`（两种模式各推进 60 tick，断言飞车升空且消耗助推）。驾驶包自己的测试目录与 GR-04 harness 也不含飞车 | dev | `scripts/verify-city-driving-vtol.mjs:1-9`；`scripts/verify-city-driving-entry.mjs:69-79`；`.github/workflows/verify.yml:326`；`scripts/city-kit/verification-manifest.json:597-598`；`games/miami-driving/tests/**`（0 命中） |
| F3-42 | **两个“VTOL”不是一回事**：本文 §8.1 / §12 的 “VTOL preset” 指 RUN-02 W-H 的 `VehicleProfileV1.flightModel` 预设，它属于 `@oh-agent/city-sdk` 的飞行游戏载具契约；驾驶包的推进器飞车另有其物。飞车的入口、键位与 HUD 以 `CITY_GAME_VEHICLE_MODE_SPEC.md` §14（2026-10-22 普通汽车 / 喷气飞车正式游玩入口）为准；专项脚本的头注释仍写着 “vtolDriving，docs 待补”。两点补充：Flight 内核对 `vtol` 预设**没有独立行为**——`stepFlight` 只给 `flapping` 单独分支，`fixed-wing` / `vtol` 走同一恒定推力分支；飞车的空中段与 `stepFlight` 是同一类模型（航向 + 速度 + 垂直速度的简化运动学），却是驾驶包里另写的一份，两个包之间零 import | dev | `packages/agent-vitals-city-sdk/src/vehicleProfile.ts:25,29-35`；`docs/CITY_GAME_VEHICLE_MODE_SPEC.md:336-367`；`scripts/verify-city-driving-vtol.mjs:2`；`games/miami-flight/src/FlightSimulation.ts:144-150`；`games/miami-flight/src/**` 与 `games/miami-driving/src/**`（互相 0 import）；RUN-02 F-33 / W-H |

### 2.2 由事实得到的缺口

| 缺口 | 结论 |
|---|---|
| G3-01 | **缺正式入口，不是缺内核**。驾驶内核是真的，缺的是具名导出入口 + manifest 条目（F3-01…F3-04） |
| G3-02 | **支撑面没有公开面，也没有宿主注入通道**。区域编译器已在 SDK（F3-23），但正式 Run 路径零次编译（F3-28）；游戏包在正式 Run 里拿不到“哪里能开”。**这是 RUN-03 唯一的硬新增**（v1.1：不再唯一——输入通道见 G3-11 / G3-12，判定接缝见 G3-13） |
| G3-03 | **入口一加就会被权限门拦下**：driving 已声明 `audio.play.assets`，Runner 支持集没有它 → 越权在**弹确认框之前**即被拒（F3-01、F3-16 的支持集）。**解法是移除未实现权限，不是放开授权** |
| G3-04 | **固体实体集两套**：driving 走 legacy unversioned 且丢 `mountableHeight`（F3-24） |
| G3-05 | **滑动求解只有包内一份**：`resolveDrivingCollision` 在驾驶包内；SDK `physics` 面只提供 TOI 与安全前缀，不含滑动（F3-25）。v1.0 写“两套”不准确 |
| G3-06 | **单位边界缺失**：驾驶内核在布局单位、公开面在米，中间没有换算层（F3-11、F3-26） |
| G3-07 | **出生凭据与入场授权契约在 app 私有**：第二个游戏无法复用“派生 → 校验 → 确认 → 入场”这条链（F3-27 的 app 侧部分） |
| G3-08 | **宿主面接线剩一项**：camera 与语义动作的宿主实现已随 #81 进入 dev；`runClock` 端口仍未注入正式 Run（F3-16、F3-17、F3-18） |
| G3-09 | **多层支撑面语义缺失**：现有查询只按平面坐标 + 可选 layerId，多层结构下会吸附到错误层（F3-21、F3-23） |
| G3-10 | **车辆足迹判定在包内**：中心点语义不够，但驾驶内核的既有支撑/越界判定必须保留（F3-25 的包内依赖） |
| G3-11 | **驾驶内核的碰撞输入通道未定义**（v1.1 新增，阻断 W3-A / W3-D）：§5.3 要求“消费宿主注入的 versioned 实体集”且“不扩大 `PhysicsAPIV1`”，但游戏能拿到的只有 `context.physics`，它给不了 `Solid[]`、可越策略与 role（F3-31）。I3-02 / I3-03 / D3-03 / C3-15 无法同时成立，待 D3-12 |
| G3-12 | **支撑面的输入通道缺失**（v1.1 新增，W3-C）：正式 Run 的场景捕获不带路面（F3-30），`runSupport.ts` 即使写出来也没有输入 |
| G3-13 | **内核判定与有界查询之间的接缝未定义**（v1.1 新增）：`footprintSupport` / `validateMotion` 吃整份 `SurfaceRegionsBuild`（F3-32），而 C3-09 只允许有界查询、C3-15 要求内核不改；§5.1 的 `FootprintQueryV1` / `SupportRegionV1` / `SupportSegmentV1` 尚未定义，待 D3-13 |
| G3-14 | **正式入口缺车模资产**（v1.1 新增，W3-G）：仓库无车模 GLB，`spawn()` 只收 `model/glb`，相机跟随需要实体（F3-34） |
| G3-15 | **输入映射与内核实际输入不符**（v1.1 新增）：D3-04 / §5.4 以不存在的 `handbrake` 为对象；真实的玩法专属输入是 `thruster`，且 Space 在宿主表与 City 侧驾驶里归属不同（F3-33），待 D3-15 |
| G3-16 | **W3-F1 与 D-4 的关系未说明**（v1.1 新增）：SDK 已钉“暂停期间继续走”，“由宿主策略决定暂停 / 挂起语义”可能是合同变更（F3-35），待 D3-14 |
| G3-17 | **`surfaceRevision` 没有绑定路面内容**（v1.1 新增）：v1.0 的三元组都是世界身份，不含路面自身的摘要（F3-36），待 D3-11 |
| G3-18 | **飞车属不属于 RUN-03 从未裁定**（v1.1 补记）：§1.2 的完成定义只写了地面驾驶，§1.3 的非目标也没有排除飞车；本文只在 §3.2 / §5.3 写了“VTOL 归驾驶包”，而 §8.1 / §12 的 “VTOL preset 延后” 说的是 Flight 的载具预设（F3-38、F3-42）。`driving-run` 能不能飞，待 D3-16 |
| G3-19 | **飞车的空中段比地面段更依赖整世界**（v1.1 补记；纳入即阻断 W3-G）：G3-11（实体集通道）与 G3-13（判定接缝）它都继承，另外还要三样地面驾驶不需要的东西——全实体 `maxY` 聚合出的天花板、跨全部层的落地搜索（与“跨层必须经 portal”“不暴露全城拓扑”两条规则都没有对齐）、全种类面片高度的悬停地板（`terrain.sample` 只给地形，支撑面本轮只实现 `vehicle`）（F3-40） |
| G3-20 | **正式入口今天进不了飞车**（v1.1 补记）：选飞车的唯一途径是 City 会话入参 `vtol`；正式 Run 走的是另一条通路，包要在其中用飞车物理，只能自己另立入口（`launch.entry` 是仅有的区分手段）——本文没有这样的规划，VehicleProfile 也已延后（D3-08）；输入面没有 `thruster`，游戏 SDK 也没有任何空中词汇（F3-39、F3-33） |
| G3-21 | **飞车空中段没有守门**（v1.1 补记，W3-A / W3-D 的风险）：`VtolDrivingEnvironment` 直接调用 `resolveDrivingCollision` / `sweepBody` 与 `footprintSupport`，W3-A / W3-D 与 D3-13 的接缝一改入参形态就会波及它；而专项脚本未登记、包内测试与 GR-04 基线都不含空中段，改坏了没有检查会报（F3-41） |

### 2.3 v1.1 复核范围

- §2.1 全部 42 条的位置列已对 `7291eb1b` 重核（静态阅读，未运行构建 / 测试 / 真机；例外见下一条）。F3-38…F3-42 是飞车补记，同样只做了静态阅读：两个飞车脚本都没有运行，“未登记”按 `git grep` 的结果记录。
- 未重核：F3-13 对 RUN-02 内部编号（F-37…F-40）的引用；§2.2 的 G3-07 / G3-09 / G3-10 是 v1.0 的判断，v1.1 没有重新推导。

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
| `physics` 米制面（碰撞查询） | 要（撞楼、撞护栏） | **复用**；先切到 versioned 冻结实体集（W3-A）。**v1.1：输入通道未定义（G3-11，待 D3-12）** | 消除 legacy 双轨 |
| 滑动求解（TOI + 滑动） | 要（沿墙擦过） | **上收到 SDK surface**（纯几何）；**不扩大 Physics API**（D3-03）。**v1.1：与公开 `physics` 面的表达能力冲突（G3-11，待 D3-12）** | SDK surface 多一块 |
| `camera` 面（follow / release / lookAt） | 要（跟车 + 近裁面） | **完全复用**合同；宿主接线已在 `dev`（#81），`7291eb1b` 后端口复用 `VehicleChaseCamera` 内核（F3-16） | 无 |
| 净空契约（`cameraClearance`） | 要 | **完全复用**（F3-10） | 无 |
| 语义输入（`throttle/steer/brake/reset`） | 要 | **复用**。**v1.1 更正**：包内没有 `handbrake`；玩法专属输入是 VTOL 的 `thruster`，且 Space 在宿主表里已绑给 `brake`（F3-33，待 D3-15） | 无或一处映射 |
| 运行钟 `activeRunMs()` | 要（计时一致） | **复用**；本轮补宿主 `runClock` 注入（W3-F1）。**v1.1：是否保持 D-4 待写明（G3-16）** | 一处 |
| `terrain.sample` | 要（地形高度） | **完全复用** | 无 |
| 冻结 Overlay 显式 collider 并入实体集 | 要 | **完全复用**（RUN-02 D-15 口径） | 无 |
| **支撑面（区域 / 边界 / 层 / 坡度 / 足迹）** | **Driving 要，Flight 后续要子集** | **新建公共面**（W3-B / W3-C），语义按 SupportSurface 通用化 | SDK 新面 + 宿主编译注入 |
| `storage.game` / `audio.play.assets` | 本轮不要 | **拆出本轮范围**；driving 正式 manifest **移除 `audio.play.assets`**（W3-F3）；它从未声明 `storage.game`，W3-F2 无需改 manifest | 无（本轮不阻塞） |
| 飞车空中段（VTOL 推进器） | 取决于 D3-16 | **v1.1 补记**：空中段直接吃整份实体集与全部层，另有天花板、跨层落地、全种类面片高度三项整世界依赖（F3-40）；G3-11 / G3-13 解决之前迁不到公开面 | 若纳入：W3-C / W3-G 重估 |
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
4. **足迹而非中心点**：公共面提供 `footprint` 采样；**驾驶内核既有的支撑 / 越界判定行为保留**（`surfaceFootprint.ts` 的 `footprintSupport` / `validateMotion`），不得为了接口简洁牺牲既有驾驶体验。**v1.1：这两个函数今天的首参是整份 `SurfaceRegionsBuild`（F3-32），改吃有界查询需要一层接缝，见 D3-13。**
5. **查询式而非整图下发**：不暴露全城支撑拓扑，只提供有界查询（RUN-02 R-5 同款理由）。
6. **不可用即显式**：编译失败（预算 / 非法输入）→ 整个面显式不可用；`unresolved` 不得被当成 `supported` 或“没有障碍”。
7. **同一次捕获**：宿主复用 prepare 阶段租约的冻结静态世界，绝不二次 acquire（RUN-02 C-13 同款纪律）。

**v1.1 合同完整性待补（不改变裁定，交合同评审）**：① `FootprintQueryV1` / `SupportRegionV1` / `SupportSegmentV1` 在本节没有给出定义，能否支撑 `boundaryHit`（凸包内的边界段）无从判断；② `continuous` 在未传 `previousSupportId` 时的取值未定义；③ `reason` 是自由字符串，是否需要稳定原因码未定；④ 今天的 code-game 场景捕获**不带路面**（F3-30），规则 7 的“同一次捕获”需要先把路面纳入该次捕获（G3-12）；⑤ 三个查询里没有“某点下方、给定高度带内、全部层的可行驶支撑”，而飞车的落地搜索要的正是这个（F3-40）；飞车的落地又是靠连续垂直位移完成的跨层，不走 portal，规则 3 没有覆盖。D3-16 裁定不纳入时，本节只需不与其相碍；裁定纳入时这两处都要改。

**v1.3 合同补全（W3-B 实施，2026-12-12）**：v1.1 列出的 5 处合同缺口在本轮**逐条裁定**，合同形状以 `packages/city-game-sdk/src/api/support.ts` 为准（SPEC 与代码不一致时以代码为准并回填本节）：

| # | v1.1 缺口 | v1.3 裁定 |
|---|---|---|
| ① | `FootprintQueryV1` / `SupportRegionV1` / `SupportSegmentV1` 未定义 | **已定义**。`FootprintQueryV1` = 中心 + 朝向（弧度）+ 半长半宽（米）+ 通行模式 + 可选参考高度 / 上一支撑面 / 层；`SupportSegmentV1` = 区域 / 层 + 两端点（米，`y` 取**可行驶侧**在该端的高度）+ 边界标签（curb / closed / step）+ 稳定原因码。`boundaryHit` 因此可判：公共面只给**数据**，支撑与越界的判定规则仍在驾驶内核（C3-06 / I3-17） |
| ② | 未传 `previousSupportId` 时 `continuous` 未定义 | **无上一支撑面即 `continuous = false`**：连续性无法断言就不断言。支撑面 ID 形如 `<regionId>#<layerId>`，可解析回层；`continuous = 同层 且 高差在接缝容差内` |
| ③ | `reason` 是自由字符串 | 改为**稳定原因码** `SupportReasonV1`：`unsupported-mode` / `no-surface` / `not-drivable` / `unresolved-patch` / `ambiguous-region` / `ambiguous-layer` / `height-conflict` / `height-discontinuity` / `budget` / `invalid-input` / `revision-mismatch`。列表型查询另用 `SupportListResultV1<T>`（`ok` + `items` / `unsupported` / `unresolved`）——**空列表不再等于「面不可用」**（规则 6 / I3-05） |
| ④ | code-game 场景捕获不带路面（F3-30） | **仍属 W3-C**：SDK 侧已能消费 `CompiledCitySurface`，但把路面纳入同一次捕获是宿主侧的改动面（G3-12 / R3-15）。本轮**不动捕获链路** |
| ⑤ | 缺「某点下方给定高度带内全部层的可行驶支撑」 | **已补** `SupportSurfaceV1.supports(SurfaceBandQueryV1)`：返回该点**所有层**上落在高度带内的可行驶支撑（D3-16 已裁定纳入本轮，这是飞车落地搜索要的形状，F3-40）。带查询是搜索不是位姿，`continuous` 恒为 `false` |

**v1.3 形状增补（收敛而非放宽）**：

- `TraversalMode` 在 SDK 侧落地为 **`TraversalModeV1`**（与 SDK 其余公共类型同款版本后缀）；
- `SupportSurfaceV1` 带 `revision`（编译产物的版本身份——§5.2 的 `surfaceRevision` 绑定需要游戏侧读得到它）；
- **多层候选层判定顺序**（实现口径）：① 给了 `layerId` → 只查该层；② 给了 `previousSupportId` → 候选层 = **该 ID 解析出的层**（即使那个区域不在本面，也照它解析出的层回答——**绝不回落**到别的层；ID 不是支撑面 ID → `unresolved`/`invalid-input`）；③ 否则候选层 = 全部层，再用 `referenceHeightMeters` 在接缝容差内筛选（0 个 → `height-discontinuity`，多个 → `ambiguous-layer`，1 个 → 采用）。**禁止就近选层**（C3-05）。
- `referenceHeightMeters` 缺省 = 本面**上次**为该支撑面报告的高度（通常即上一帧高度）；缺省参考高度 + 无上一支撑面时不做高差判定。
- **连续性只对本面报过的支撑面断言**：`continuous = true` 需要同时满足「该支撑面 ID 是本面报过的」「同层」「高差在接缝容差内」；否则恒为 `false`（外来 ID 不得借连续性过关）。
- `heightDeltaMeters` 在**没有参考高度**时是 `null`（未知），不是 0——缺失的列比编造的列有用。
- **有界查询的边界也要显式**：region 查询的半径超过边界网格能寻址的跨度 → `unresolved`/`budget`（半径**绝不静默截断**——截断后的半径回答的是另一个问题）；扫描工作量（区域数 × 网格格数）另有预算上限。
- 接缝容差 = 区域编译器的 `aliasTolerance`（0.1 布局单位 = 0.2 m），换算只走 `@oh-agent/city-sdk/scale` 单源（C3-01 / C3-12）。
- 通行模式只实现 `vehicle`；其余模式**显式** `unsupported`（`unsupported-mode`），不按 vehicle 放行（C3-02）。

**v1.5 增补（受信任内核支撑面，W3-G）**：公共面之外新增一条**受信任内核面** `KernelSupportPortV1`（`packages/city-game-sdk/src/api/support.ts`）：布局单位的**同一份已编译区域集**（宿主一次编译、两个视图——与 §5.3 的内核碰撞面同一纪律，I3-02 / I3-04）+ **全部面种**的表面索引（飞车悬停地板要的形状，F3-40）。存在理由：驾驶内核的支撑 / 越界判定是**区域范围**的（`surfaceFootprint.ts` 问的是「车所在区域里哪些边界段碰上车体」），而公共面是**有界**的：它把 island / sidewalk 压成同一个 `not-drivable`，也从不交出整份区域集——让内核改吃公共面会**静默降级**既有驾驶行为（规则 4 / I3-17）。因此判定规则仍留在内核（C3-06），内核面只提供**数据**（D3-13 的偏离见 §11.2）。内核面每次读取重查 `navigation.query`（surface 导航模式），与公共面同门；provider 不可用时**面缺席**，游戏必须 feature-detect 并 fail-closed（I3-05）。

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
- **v1.1 复核**：这个三元组里没有一项是路面内容本身的摘要，而路面捕获自带 `revision` / `worldRevision`（F3-36）；构成方式待 D3-11。另，C3-11 的“同一次捕获”使身份不一致在构造上不会自然发生，A3-17 需要故障注入。
- 快照能力集当前 7 项（F3-20），`navigation.surface` 只在编译成功时出现。

**v1.4 闭合记录（能力声明已绑定编译结果）**：偏差已消除。根因是**结构性时序**：快照与授权 access 在场景租约**之前**冻结，而编译必须发生在租约**之后**（C3-11 同一次捕获），两者不在同一时刻。闭合办法＝**把编译提到快照 / 授权发布之前**（§12 两条路径取这一条）：新增宿主 `runPreparation.ts`（活动准入 → 场景租约 → 碰撞面编译 → 支撑面编译，**同一次捕获**），正式 Run 与 V2 Preview 路径改为「备场景 → 编译 → 按结果建能力集与授权 → 过启动门禁 → 会话接管已备好的场景」。`supportSurfaceCapabilities` 现在吃**编译报告**而不是 manifest：编译成功才进快照能力集，编译失败**不声明**并在启动前给出可读原因（A3-16）。同一次捕获未破：租约只取一次，会话接管不再二次 acquire（C3-11 / C-13）。

### 5.3 碰撞面复用与滑动求解

- 驾驶**不再**自建实体集：停用 `cityCollisionIndex` 的 legacy 路径，改消费 RUN-02 的 versioned 冻结实体集（W3-A）。**`mountableHeight` 必须透传**（F3-24 的引擎侧注释就是这条的理由）。
- 滑动求解上收到 `city-game-sdk/src/surface/`：它是载具无关纯几何（只吃 `Solid[]` + 车身半长）。**不扩大 `PhysicsAPIV1` 的公开形状**（D3-03）；游戏包通过 SDK surface 实现调用，**不得**保留第二套滑动实现。
- 驾驶专属保留：`carBody`、`DRIVING_FOOTPRINT` / `GAMEPLAY_COLLISION_INSET`、坡度与侧倾、VTOL 物理、玩法规则、支撑与越界判定。**v1.1 补记**：`VtolDrivingEnvironment` 是 `resolveDrivingCollision` / `sweepBody` 的第二个调用方，空中固定用严格策略（`mountablePolicy: "disabled"`）；D3-12 选通道时必须把它算进去（G3-19、G3-21）。

**v1.2 裁定与实施（D3-12 → 路线 B，`f8278d93`）**：公开 `physics` 面**不动**（D3-03 维持）；SDK 新增 `context.kernelCollision`（`KernelCollisionPortV1`：`revision` / `isCurrent()` / `solids()`，布局单位）与宿主注入类型 `KernelCollisionProviderV1`——宿主以**同一次捕获的同一个编译索引**同时供两个面（I3-02 / I3-04 构造性成立），`solids()` 每次调用重查 `world.read`。会话从本次 `frozenPhysics` 编译派生端口、经 `isCurrent` 暴露租约失效；宿主自带 `physics` 时端口缺省缺席。v1.1 所述的冲突（F3-31 的四选一）按路线 B 消解：游戏不再自建实体编译，`citySolids` 只走 versioned 编译器并透传 `mountableHeight`（I3-03），GR-04 基线未动。

### 5.4 相机 / 输入 / 时钟

- **相机**：`context.camera` 合同已在 SDK（F3-16），宿主接线已在 `dev`（#81）。驾驶用 `follow(entityId, { mode: "chase" })` 显式跟随，`onDispose` 里 `release()`；**不得直接操纵 THREE.Camera**。
- **输入**：`throttle`（W+ / S−）/ `steer`（D / A，方向键）/ `brake`（空格）/ `reset`（R）在宿主表（F3-17）。v1.0 把 `handbrake` 当作玩法专属动作（D3-04），**但驾驶包内没有 `handbrake`**：`DrivingInputState` 只有 `forward` / `backward` / `left` / `right`，制动由“同时踩下或逆着速度”产生；VTOL 的专属输入是 `thruster`，City 侧驾驶把 **Space 绑给 `thruster`**，宿主表把 **Space 绑给 `brake`**（F3-33）。玩法专属输入如何映射、Space 归谁，待 D3-15 复议；I3-10（驾驶既有键位行为不破）仍然有效。v1.1 补记：这一条只在 D3-16 把飞车纳入正式入口时才成立——`thruster` 只属于飞车；不纳入则地面驾驶只有四个布尔位，没有玩法专属输入。
- **时钟**（W3-F1）：补宿主 `runClock` 注入，使 `activeRunMs()` 由宿主策略决定暂停 / 挂起语义，而不是墙钟推导；驾驶计时与飞行同一口径。**v1.1 复核**：SDK 的合同注释与实现已把“按真实墙间隔推进、暂停期间继续走”钉为 D-4；注入 `runClock` 后读的是端口的 `elapsedMs()`（F3-35）。W3-F1 是“只换时间源、保持 D-4”还是“改为暂停停表”需要写明——后者是 RUN-02 的合同变更（待 D3-14，G3-16）。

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
| `navigation.query` | 读支撑面 | 词表已有（F3-19）；**v1.4：Runner 支持集已放行**（`city_run_window.rs` 8 项）+ 确认框补人话说明（"read which road surfaces in this City a vehicle may drive on"） | **已放开**（先实现后放开：W3-B / W3-C 面落地 → Rust 支持集放行 → 文案补齐，见 §8.2） |
| `surface.read` | 备选名 | 词表已有，未接线 | **不接线、暂不废弃**（D3-05） |
| `audio.play.assets` | 音效 | 词表有，Runner 支持集无；宿主无音频端口 | **本轮不做**：W3-F3 延后（P2）；**driving 正式 manifest 移除该权限**（D3-06） |
| `storage.game` | 成绩档案 | 词表有，Runner 支持集无；**driving manifest 并未声明它**（F3-01） | **本轮不做**：W3-F2 独立任务（P1）；driving manifest **无需改动**（v1.0 写“manifest 移除该权限”有误） |
| `entities.write.owned` | 驾驶写自有实体 | Flight 已用 | driving 按实际需求**最小授权**（D3-07），不照搬 Flight 的 16 |
| `terrain.sample` | 地形高度 | Flight 已用，Runner 支持集已有；确认框人话是 Flight 专属的 “read the terrain height under the flight path”（F3-37） | driving 正式入口按需申请；W3-C 同时把该文案改为通用表述（§8.2） |

**原则不变**（RUN-01 §5.2 步 3c）：声明了未实现的权限 → 弹确认框之前以 `game_permission_unsupported` 拒绝。**先实现、后放开**；本轮选择“**移除未实现的权限**”而不是“扩大 Runner 授权范围”。

### 5.7 入场授权凭据合同（EntryCredential）

**归属**：合同在 SDK（`packages/city-game-sdk/src/api/entry.ts`），**签发与派生在产品层**。C3-16 只上收合同：道路审计链、开放图发布、出生点派生算法留在 City 产品层；SDK 里没有城市产品规则。

| 字段 | 含义 |
|---|---|
| `schemaVersion` | 合同版本（当前 `1`） |
| `entryId` | 入场身份（发行方世界内唯一） |
| `pose` | 入场位姿：`x` / `z` **米**、`heading` **弧度**、`layerId`（C3-01：公开面单位；发行方在自己的单位边界换算一次） |
| `worldRevision` | 凭据绑定的冻结世界身份 |
| `subjectHash` | 凭据授权的主体（车辆 / 配置哈希） |
| `evidence` | **发行方的事实袋**：合同只搬运、不解释（City 放道路单元 / 支撑区域 / 开放图边界哈希 / 已校验碰撞体） |
| `issuedAtMs` / `expiresAtMs` | 签发时刻 / 失效时刻（`null` = 不过期） |
| `isFresh()` | 租约侧的存活复查（撤销后为假） |

**判定**：`admitEntryCredential(credential, { worldRevision, subjectHash, nowMs })` 是**纯函数**，只判通用规则：形状、版本、世界身份、主体、有效期窗、存活。返回 `ok:true`（带回**同一个对象**，不复制不改写）或 `ok:false` + 稳定原因码（`entry-malformed` / `entry-schema-version` / `entry-world-revision-mismatch` / `entry-subject-mismatch` / `entry-not-yet-valid` / `entry-expired` / `entry-stale`）。

**已知取舍（独立复核记录）**：`entry-not-yet-valid` 用墙钟比较 `issuedAtMs` 与消费方 `nowMs`；签发与消费之间若发生时钟回拨（NTP / 手动改时 / 休眠恢复），该凭据会被判为未生效并**显式拒绝**——fail-closed，重新派生即可拿到新凭据。本轮不引入容忍窗口（阈值属产品决策）。

**信任根留产品层**：SDK **不提供签发能力**（没有公共 mint 函数）。可信性由发行方自己的信任根担保（City 用模块私有 Symbol + WeakSet：只有校验器能签发，结构化拷贝不是凭据）。顺序不能反：**先跑发行方的信任根，再跑 SDK 的通用判定**。

**为什么签发不上收**：把 mint 放进公共 SDK 等于「任何拿到 SDK 的代码都能签发凭据」，会削弱 City 现有的信任根（C3-16 的边界纪律）。派生与审计同理：合同可复用，城市规则不可复用。

---

## 6. 工作包与路线

### 6.1 工作包

| 工作包 | 内容 | 前置 | 验收目标 |
|---|---|---|---|
| **W3-A** | **固体路径单一化**：停用 legacy `buildCollisionIndex` 路径，改消费 versioned 冻结实体集；`mountableHeight` 全链透传；**保留 GR-04 行为基线**。**v1.1：输入通道未定义（G3-11），D3-12 裁定前不开工** | RUN-02 W-C | 同一建筑在 Flight 与 Driving 命中**同一 obstacleId**；桥头台阶仍可越；GR-04 基线不破 |
| **W3-B** | **支撑面 SDK 面**：`SupportSurfaceV1` 合同 + 米制薄适配 + 有界查询 + 足迹采样 + 显式不可用；权限门复用 `navigation.query` | W3-A | 合同只给米制 / 弧度 / 无量纲法线；`unresolved` 不被当 `supported`；不暴露全城拓扑 |
| **W3-C** | **宿主支撑面注入**：正式 Run 路径编译支撑面（复用 SDK 编译器 + 引擎输入）；**让 code-game 的场景捕获携带路面**（今天只在 `vehicle === "car"` 时捕获，F3-30）；**能力声明绑定编译结果** + `surfaceRevision` 关联冻结世界身份（构成待 D3-11）；冻结时机晚于 Overlay 挂载 | W3-B | Runner 里的驾驶能开；编译失败**不声明能力**；世界身份不一致时显式拒绝 |

**W3-C 已闭合（v1.4，2026-12-12）**：宿主接线（`1efab5bb`）与能力绑定收口（§5.2 v1.4 闭合记录）都已落地——编译提到快照与授权发布之前，能力声明绑定编译结果，编译失败不声明且启动前给出可读原因（A3-16）。R3-15 的代价按草稿口径承担：路面捕获的时机前移到启动期（仍在**同一次 acquire** 内）、`capture.revision` 取值不变（路面捕获自带 revision）、准备阶段与渲染 / prepare **共享同一份时限预算**（`preparationTimeoutMs`）。**W3-G 的前置条件已清**。
| **W3-D** | **滑动求解上收**：纯几何滑动求解入 SDK surface；**不扩大 Physics API**；包内不保留第二套。**v1.1：与 W3-A 是同一个问题（G3-11），D3-12 裁定前不开工** | W3-A | 同一碰撞序列在 SDK 与游戏包命中同一结果；GR-04 基线不破 |
| **W3-E** | **单位边界**：driving 新增唯一边界换算文件；公开面调用前折算一次 | W3-B | 包内除该文件外零比例常量；米制查询与索引空间命中同一 id |
| **W3-F1** | **Host Run Clock**（P0，本轮强制）：把宿主 `runClock` 端口接进 `CodeGameRunV2`（今天只传 `nowMs`，F3-18）；**是否保持 D-4 待 D3-14 写明（G3-16）** | W3-B | `activeRunMs()` 由宿主策略决定；暂停 / 挂起语义与 Flight 一致 |
| **W3-F2** | **Storage**（P1，独立任务，本轮不阻塞） | — | 本轮**不做**；driving manifest 未声明 `storage.game`，无需改动 |
| **W3-F3** | **Audio**（P2，延后） | — | 本轮**不做**；driving manifest 移除 `audio.play.assets` |
| **W3-G** | **Driving 正式入口**：`driving-run` 具名导出 + manifest 条目 + 权限对齐 + `maxEntities` 最小授权 + sealed 重生成；**车模 GLB 进 manifest `assets[]`**（仓库现无，`spawn()` 只收 `model/glb`，F3-34）；玩法专属输入的映射（含 Space 归属，D3-15）。**v1.1 补记：是否含飞行待 D3-16**；纳入则另需 G3-19 / G3-20 的各项前置，并重估工期 | W3-C / W3-E / W3-F1 | `pickLaunchEntry` 选得到；启动 → 驾驶 → 抵达目标 → 结算 → 退出闭环 |
| **W3-H** | **归属固化**：**只上收通用入场凭据合同**；道路审计链、开放图发布、出生点派生算法留 City 产品层；`@oh-agent/city-sdk` 依赖补齐 | W3-G | SDK 里没有城市产品规则；第二个游戏可复用“入场授权凭据”契约 |

**W3-G 已闭合（v1.5，2026-12-12）**：`driving-run`（地面车）与 `driving-run-vtol`（推进器车，D3-16 纳入本轮）两个具名入口落地；manifest 对齐（`navigation.surface` 能力、`navigation.query` 权限、移除未实现的 `audio.play.assets`、`maxEntities` 最小授权 1、声明车模资产）；占位车模 `assets/car.glb` 随包生成（照 Flight 的 `make-placeholder-assets.py` 先例）；sealed 产物与内置游戏注册表重生成。宿主侧新增受信任内核支撑面并**顺带修复 V2 宿主未转发 `kernelCollision` 的缺口**（W3-A 的内核碰撞面此前从未到达 V2 游戏——正式入口要用它）。**已知限制**：货架启动只选第一个正式入口（`pickLaunchEntry`），`driving-run-vtol` 目前只能由宿主按入口 id 指定；真机验收（A3-19）未做。

**W3-H 已闭合（v1.6，2026-12-12）**：通用入场凭据合同上收到 SDK（`api/entry.ts`：`EntryCredentialV1` + 纯判定 `admitEntryCredential`），City 侧签发的凭据改走该形状（位姿按 C3-01 发布为米制；城市产品事实进 `evidence` 袋；`spawnId` → `entryId`、`vehicleConfigHash` → `subjectHash`）；**签发信任根、派生算法、审计链与开放图发布全部留在 City 产品层**（SDK 不提供 mint 能力）。`@oh-agent/city-sdk` 依赖早由 W3-E（`6713ef12`）补齐，本工作包无需再动依赖。**已知限制**：正式入口 `drivingRun` 仍自行从公开道路面派生出生点、未消费入场凭据——凭据链今天由 City 驾驶会话（派生 → 校验 → 确认 → 入场）使用；把凭据接到正式入口要新增宿主端口，不在本轮范围。
### 6.2 阶段路线与工期（收窄范围后的工程估算）

| 阶段 | 内容 | 估算 |
|---|---|---|
| **RUN-03.0 · 前置收口** | 第三轮修复（`7291eb1b`）进入 dev、Flight 真机验收、裁定 D3-11…D3-16、锁定 baseline | 前置（不在估算内） |
| **RUN-03.1 · 公共几何能力** | W3-A / W3-D / W3-E：碰撞单源、滑动求解、单位边界 | 1–2 天 |
| **RUN-03.2 · Navigation** | W3-B / W3-C：支撑面合同、冻结编译、能力声明与权限注入 | 2–3 天 |
| **RUN-03.3 · Driving 正式入口** | W3-F1 / W3-G：时钟、车辆、输入、相机、HUD、结算 | 1–2 天 |
| **RUN-03.4 · 真机验收** | 桥梁、坡道、碰撞、越界、抵达目标、退出 + Flight 回归 | 1–2 天 |
| **RUN-03.5 · 架构收口** | 依赖检查、契约固化、封存构建与开发文档 | 0.5–1 天 |

**预计 RUN-02 验收完成后，RUN-03 需约 6–10 个有效开发日。** 该估算不包含未知的跨平台故障，也不含 RUN-03.0 的前置收口。

**v1.1 注**：估算沿自 v1.0，未计入 G3-11…G3-21 的裁定与返工。W3-A / W3-D 取决于 D3-12，W3-C 取决于 D3-11 与“捕获携带路面”的改动面，三者在裁定后重估；W3-G 是否含飞车取决于 D3-16，纳入则 RUN-03.3 / RUN-03.4 另计。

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
| C3-08 | **surfaceRevision 关联冻结世界身份**：`cityRevision` + `snapshotDigest` + 实体集 revision。**v1.1：三项都不是路面内容的摘要，构成待 D3-11** | 评审第 4 条；F3-36 |
| C3-09 | **不暴露全城拓扑**：只提供有界查询 | RUN-02 R-5 |
| C3-10 | **冻结时机晚于 Overlay 挂载**；运行期 Overlay 变更 → 该面显式不可用 | RUN-02 C-6 / C-14 |
| C3-11 | **同一次捕获**：复用 prepare 阶段租约的冻结世界，绝不二次 acquire。**v1.1：今天这次捕获不含路面，需先让它携带（F3-30）** | RUN-02 C-13 |
| C3-12 | **单位边界唯一入口**：driving 包内只允许一个换算文件 | F3-26 |
| C3-13 | **滑动求解单源且不扩 Physics API**：只上收纯几何实现。**v1.1：与公开 `physics` 面的表达能力冲突（F3-31），待 D3-12** | 评审第 6 条；D3-03 |
| C3-14 | **实体集单源**：`mountableHeight` 全链透传，legacy / versioned 双轨消除 | 评审第 5 条；F3-24 |
| C3-15 | **GR-04 行为基线不破**：内核不改；W3-A / W3-D 改动须跑既有 digest 基线。**v1.1：GR-04 基线与包内测试都不含飞车空中段，专项脚本也未登记（F3-41、G3-21）** | 评审第 5 条 |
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

> **v1.1 注**：I3-02 与 I3-03 在现行公开 `physics` 面上不可表达——它没有可越策略入参，结果也不带 role 与可越结果（F3-31）。实现路径待 D3-12。

---

## 8. 实现清单

### 8.1 TypeScript

| 文件 | 改动 | 工作包 | 本轮 |
|---|---|---|---|
| `packages/city-game-sdk/src/api/types.ts`（或新建 `support.ts`） | `SupportSurfaceV1` / `SurfaceQueryV1` / `SupportSampleV1` / `SupportRegionV1` / `SupportSegmentV1` / `FootprintQueryV1` / `TraversalMode` | W3-B | ✅ |
| `packages/city-game-sdk/src/api/v2.ts` | `GameContextV2` 加 `support?`（可选；宿主未注入即缺席，游戏必须 feature-detect） | W3-B | ✅ |
| `packages/city-game-sdk/src/surface/metersSupportAdapter.ts`（新） | 米制薄适配（与 `metersAdapter.ts` 同构：薄层、不重建几何、不硬编码比例） | W3-B | ✅ |
| `packages/city-game-sdk/src/surface/slidingContact.ts`（新） | 纯几何滑动求解上收（**不改 `PhysicsAPIV1`**；v1.1：是否成立待 D3-12） | W3-D | ✅ |
| `packages/city-game-sdk/src/host/codeGameHostV2.ts` | 加 `support?: SupportProviderV1` 端口；权限门复用 `navigation.query` | W3-B | ✅ |
| `packages/city-game-sdk/src/host/codeGameHost.ts` | 装配 `createSupportApi`（每次查询重查权限） | W3-B | ✅ |
| `packages/city-game-sdk/src/api/support.ts` + `host/types.ts` + `host/codeGameHost.ts` + `host/codeGameHostV2.ts` | **受信任内核支撑面** `KernelSupportPortV1`（布局单位的**同一份**已编译区域集 + 全部面种的表面索引）与宿主装配（每次读取重查 `navigation.query`）；**修复 V2 宿主未转发 `kernelCollision` 的缺口**（W3-A 的内核碰撞面此前从未到达 V2 游戏） | W3-G | ✅ |
| `apps/agent-city/ui/src/game/codeGameHost/runSupport.ts`（新） | 正式 Run 的支撑面装配：同一次捕获 → 编译 → 校验 → 生成 `surfaceRevision` → 成功才声明能力 → 注入；失败即显式不可用（纪律照 `runPhysics.ts`） | W3-C | ✅ |
| `apps/agent-city/ui/src/game/codeGameHost/codeGameSessionV2.ts` | 注入 `support` / `runClock`；code-game 捕获申请携带路面（`:238`）；**接管已备好的场景**（不二次 acquire，v1.4） | W3-C / W3-F1 | ✅ |
| `apps/agent-city/ui/src/engine/CityEngine.ts` / `gamePort.ts` | code-game 的场景捕获携带路面：`capture` 里路面的捕获条件不再只看 `vehicle === "car"`（`CityEngine.ts:382`）。带路面后 `capture.revision` 取 `drivingWorld.worldRevision`（`:402`，经 `gamePort.ts:237` 成为租约 revision；code-game 会话目前不读它） | W3-C | ✅ |
| `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts` | 快照能力集**按编译结果**补 `navigation.surface`（不是无条件加） | W3-C | ✅ |
| `apps/agent-city/ui/src/game/codeGameHost/runPreparation.ts`（新） | 场景准备阶段：活动准入 → 场景租约 → 碰撞面编译 → 支撑面编译（**同一次捕获**）。能力声明绑定编译结果，因此编译必须早于快照 / 授权发布（§5.2 v1.4） | W3-C | ✅ |
| `packages/city-game-sdk/src/api/entry.ts`（新） | **通用入场凭据合同**（§5.7）：`EntryCredentialV1` / `EntryPoseV1` + 纯判定 `admitEntryCredential`（米制位姿 / 弧度朝向 / 发行方事实走 `evidence` 袋；**不提供签发能力**，信任根留产品层） | W3-H | ✅ |
| `packages/city-game-sdk/src/api/index.ts` | 导出面挂上入场凭据合同（`@oh-agent/city-game-sdk` 根导出） | W3-H | ✅ |
| `apps/agent-city/ui/src/game/driving/spawnPoints.ts` + `SpawnConfirmation.ts` | 只保留**算法**；签发的“入场授权凭据”改走公共契约（§5.7）：位姿按米制发布、城市事实进 `evidence` 袋、签发信任根（私有 Symbol + WeakSet）留在本模块；确认流程改用公共判定 `admitEntryCredential` | W3-H | ✅ |
| `apps/agent-city/ui/src/game/runtime/createCityCarSession.ts` + `useCityDriving.ts` + `ui/DrivingSpawnConfirmationController.tsx` | 消费方适配新合同：位姿按米制比较（会话内部仍用布局单位，只在边界换算一次）、`entryId` 取代 `spawnId` | W3-H | ✅ |
| `games/miami-driving/src/driving/citySolids.ts` | 停用 legacy `buildCollisionIndex` 路径，改消费宿主注入的 versioned 实体集（通道待 D3-12） | W3-A | ✅ |
| `games/miami-driving/src/driving/DrivingCollisionSolver.ts` | 滑动求解改为消费 SDK surface 实现，保留薄封装（入参形态待 D3-12） | W3-D | ✅ |
| `games/miami-driving/src/driving/surfaceFootprint.ts` | 改为消费公共支撑面数据；**判定规则与既有行为保留**（今天吃整份 `SurfaceRegionsBuild`，接缝待 D3-13） | W3-B / W3-C | ✅ |
| `games/miami-driving/src/units.ts`（新） | 米↔布局单位边界换算（与 Flight 同形，唯一入口） | W3-E | ✅ |
| `games/miami-driving/src/run.ts`（新） | **两个具名导出**：`drivingRun`（地面车）/ `drivingVtolRun`（推进器车，D3-16）：读**受信任内核支撑面**与内核碰撞面、显式跟随相机、`activeRunMs()` 计时、HUD、`finish`；缺面即 fail-closed | W3-G | ✅ |
| `games/miami-driving/src/index.ts` | 保留 preview 壳（诚实收束），新增正式入口导出 | W3-G | ✅ |
| `games/miami-driving/game.manifest.json` | 加 `driving-run`；`requiredCapabilities` 加 `navigation.surface`；**移除 `audio.play.assets`**（未实现）；`maxEntities` 最小授权；`assets` 加车模；按需加 `terrain.sample` | W3-G | ✅ |
| `games/miami-driving/assets/car.glb`（新） | 车模资产：`spawn()` 只接受 `model/glb`，相机 `follow()` 需要实体。按 Flight 先例（`plane.glb` 1.4 KB）走 manifest 资产；图元 prefab 属新增公共能力，不在本轮范围。生成脚本 `games/miami-driving/scripts/make-placeholder-assets.py`（照 Flight 同款先例，字节确定） | W3-G | ✅ |
| `games/miami-driving/package.json` | 补 `@oh-agent/city-sdk` 依赖（F3-27）——**已由 W3-E 满足**（`6713ef12`），本工作包无依赖改动 | W3-H | ✅（W3-E 已做） |
| 宿主 storage 端口 / 音频端口 / 成绩档案 | — | W3-F2 / W3-F3 | ❌ 本轮不做 |

**v1.3 实施状态（W3-B）**：W3-B 的四行已落地——公共合同落在**新建的** `packages/city-game-sdk/src/api/support.ts`（不在 `api/types.ts` 里塞），米制薄适配落在**新建的** `packages/city-game-sdk/src/surface/supportSurface.ts`（文件名与 v0.0 草案里的 `metersSupportAdapter.ts` 不同，职责相同：薄层、不重建几何、不硬编码比例），宿主注入端口 `SupportProviderV1` 落在 `host/types.ts`，两个宿主的接线按上表落在 `codeGameHost.ts` / `codeGameHostV2.ts`。
| `games/miami-driving/src/driving/vtolDriving.ts` / `VtolDrivingEnvironment.ts` | 没有独立工作包；W3-A / W3-D 与 D3-13 的改动会波及它——它直接调用碰撞求解与 `footprintSupport`，是第二个调用方（G3-19、G3-21）。是否进入正式入口待 D3-16 | W3-G | ⏸ 待 D3-16 |
| `VehicleProfileV1` → 正式入口、VTOL preset | — | RUN-02 W-H | ❌ 延后（v1.1：这里的 VTOL preset 是 Flight 的载具预设，不是驾驶包的飞车，见 F3-42） |

**v1.5 实施偏离（W3-G，2026-12-12）**：D3-13 的起草口径是「`SurfaceRegionsBuild` 与 `SupportSurfaceV1` 各做一个适配器」。本轮**没有**走公共面那条路：正式入口改为读**受信任内核支撑面**（§5.1 的 v1.5 增补），公共米制面保持原样。理由：公共面把 island / sidewalk 压成同一个 `not-drivable`，也不交出整份区域集；驾驶内核的路缘可越规则与区域范围判定依赖这两者的区别，改吃公共面会**静默降级**既有驾驶行为（规则 4 / I3-17）。D3-13 接缝本身仍在包内（`surfaceFootprint.ts` 的 `SupportDataSource`），zcode 那一提交只落了「整份构建」这一个适配器；本轮新增的是**宿主侧**的第二条通道，不改内核判定（GR-04 基线未动）。

### 8.2 Rust

| 文件 | 改动 | 工作包 | 本轮 |
|---|---|---|---|
| `apps/desktop/src-tauri/src/city_run_window.rs` | `SUPPORTED_RUN_PERMISSIONS` **+1**（`navigation.query`），且**只在支撑面落地后**放行；`storage.game` / `audio.play.assets` 本轮不动 | W3-C | ✅ |
| `apps/desktop/src-tauri/src/run_confirm_dialog.rs` | 为新放行权限补人话说明（审批清单必须显式列出）；把 `terrain.sample` 的 Flight 专属文案（`:137`）改为通用表述 | W3-C | ✅ |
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
| **A3-17** | **世界身份不一致** | `surfaceRevision` 与冻结世界身份不匹配 → 显式拒绝，不使用过期支撑面。v1.1：C3-11 的同一次捕获下该不一致不会自然发生，须用故障注入构造 |
| **A3-18** | **Host 结算拒绝** | Host 拒绝结算（身份不符 / 降级 / 撤销）时，面板与回执按既定规则呈现，不记为 win |
| **A3-19** | **真人成功抵达目标** | **真人**在 Runner 里完成一次“启动 → 驾驶 → 抵达目标 → 结算成功 → 退出”闭环；不得仅用碰撞 / 越界 / 失败退出来证明可玩 |
| A3-20 | 契约固化 | SDK 合同与权限词表一致性检查通过；依赖边界无反向引用。**v1.6：入场凭据合同并入此口径**——SDK 内不得出现城市产品符号（有单测逐文件钉住） |

**未承诺**：跨平台真机（RUN-01 #77 跟踪）；Mecha / Cinema 接入正式 Run 通路；第三方代码沙箱（Runner 仍是同 Realm）。**v1.1 补记**：飞车（VTOL 推进器）是否属于本轮验收待 D3-16；裁定不纳入时，上表没有一项以升空为前提。

---

## 10. 提交序列与检查

### 10.1 提交序列

| # | 提交 | 内容 |
|---|---|---|
| A3-1 | 本 SPEC（v1.0 定稿 + v1.1 事实修订） | 架构评审后定稿（**本轮唯一交付**） |
| A3-2 | W3-A | 固体路径单一化 + `mountableHeight` 透传 + GR-04 守门（前置：D3-12） |
| A3-3 | W3-D | 滑动求解上收（是否改 Physics API 取决于 D3-12） |
| A3-4 | W3-E | 单位边界 |
| A3-5 | W3-B | 支撑面 SDK 面（合同 + 米制适配 + 权限门） |
| A3-6 | W3-C | 宿主支撑面注入 + 能力声明绑定 + surfaceRevision |
| A3-7 | W3-F1 | Host Run Clock |
| A3-8 | W3-G | 正式入口 + manifest（移除未实现权限、加车模资产）+ sealed 重生成 |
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
| 驾驶既有入口（含飞车升空） | `node scripts/verify-city-driving-entry.mjs`（已在 CI） |
| 飞车空中段（v1.1 补记） | `node scripts/verify-city-driving-vtol.mjs`。**v1.2：已登记**进检查入口（manifest、`game` 组、CI 步骤、计数锁 118→119 / 32→33，`80a0153e`），G3-21 / R3-18 的前置已清 |

---

## 11. 决策点

### 11.1 已裁定（v1.0，2026-12-11 架构评审）

| # | 决策 | 裁定 | 理由与代价 |
|---|---|---|---|
| D3-01 | 支撑面公开形状 | **窄面，补充多层与足迹语义**（§5.1） | 宽面等于把全城拓扑交给游戏；窄面 + 足迹 + 多层已够本轮验证 |
| D3-02 | 权限命名 | **复用 `navigation.query`** | 词表已有且已映射能力，不新造权限 |
| D3-03 | 滑动求解 | **上收 SDK surface，不扩大 Physics API** | 公开面每加一个方法都是攻击面与兼容负担。**v1.1：与现行公开面的表达能力冲突，见 D3-12** |
| D3-04 | `handbrake` | **保留游戏专属动作，支持未来自定义映射** | 纯玩法概念，不进宿主默认表。**v1.1：裁定前提有误——驾驶包内没有 `handbrake`，玩法专属输入是 `thruster`（F3-33）；待复议，见 D3-15** |
| D3-05 | `surface.read` | **暂时保留，不接线** | 废弃属 SDK 合同变更，另立 |
| D3-06 | 音频 | **摘除未实现权限，延后**（W3-F3，P2） | 移除未实现权限比扩大 Runner 授权范围更合理 |
| D3-07 | `maxEntities` | **按实际需求最小授权**，不照搬 Flight 的 16 | 上限影响实体开销与授权说明 |
| D3-08 | VehicleProfile | **延后**，待 Flight 与 Driving 两个消费者验收完成后再抽象 | 先验证真实共同需求，再抽象；本轮不作为完成条件 |
| D3-09 | 道路审计链 | **保留 City 产品层** | 城市产品能力不是玩法 |
| D3-10 | 出生凭据 | **仅上收通用合同，不搬迁派生算法** | 第二个游戏复用入场链，但不接管城市道路发布策略 |

### 11.2 待裁定项（v1.1 代码复核新增；“起草建议”列未经评审）

> **v1.2 状态**：D3-12 与 D3-16 已裁定并移入 §11.1。**D3-11 / D3-13 / D3-14 / D3-15 由用户未答复，实施按本表“起草建议”执行，待评审确认**（涉及处：§5.1 ⑤、§5.4、`runSupport.ts` 未开工故 D3-11 尚无代码落点）。

| # | 决策 | 待裁定的问题 | 起草建议 | 依据 |
|---|---|---|---|---|
| D3-11 | `surfaceRevision` 的构成 | v1.0 的三元组（`cityRevision` + `snapshotDigest` + 实体集 revision）不含路面内容本身的摘要 | 以路面捕获自带的 `revision` 为准，再附 `cityRevision` 与实体集 revision；A3-17 用故障注入构造不一致 | F3-36、C3-08、C3-11、A3-17 |
| D3-12 | 驾驶内核的碰撞输入通道（阻断 W3-A / W3-D） | I3-02（同一 obstacleId）、I3-03（`mountableHeight` 全链透传）、D3-03（不扩 Physics API）、C3-15（内核不改、GR-04 不破）在现行公开 `physics` 面上无法同时成立 | 二选一。**A** 保留“不读宿主私有几何”，显式修订 D3-03，给 `PhysicsAPIV1` 做最小放宽（查询带可越策略，结果带 role 与可越结果），滑动核心改为以 `sweep` 函数为入参——GR-04 harness 用索引适配器，正式 Run 用 `context.physics` 适配器。**B** 保留“不扩 Physics API”，为可信的第一方包另开一条布局单位的内核碰撞端口。A 的代价是公开面变大；B 的代价是“只有一套 physics 面”的边界被打破 | F3-31、§5.3、C3-13、I3-02、I3-03 |
| D3-13 | 支撑 / 越界判定与有界查询的接缝 | `footprintSupport` / `validateMotion` 今天吃整份 `SurfaceRegionsBuild`，而 C3-09 只允许有界查询、C3-15 要求内核不改且 GR-04 不破 | 在 `surfaceFootprint.ts` 引入一个最小的数据源抽象（按点支撑、区域内边界段、可越顶），`SurfaceRegionsBuild` 与 `SupportSurfaceV1` 各做一个适配器；GR-04 harness 继续走前者 | F3-32、§5.1 规则 4 / 规则 5、C3-06、C3-09、I3-17 |
| D3-14 | W3-F1 是否保持 D-4 | SDK 合同注释与实现把“按真实墙间隔推进、暂停期间继续走”钉为 D-4；“由宿主策略决定暂停 / 挂起语义”可能是合同变更 | W3-F1 只换时间源（接宿主 `runClock`），明确保持 D-4；若要改为暂停停表，另立合同变更 | F3-35、I3-08、A3-07 |
| D3-15 | 玩法专属输入的映射（D3-04 复议） | 包内没有 `handbrake`；VTOL 的 `thruster` 在宿主表里没有对应动作，且 Space 已绑给 `brake`；`thruster` 是否进入正式入口取决于 D3-16 | 由评审在“宿主为驾驶会话提供含 `thruster` 的动作表”与“`thruster` 改绑其它键”之间选定，两种都要满足 I3-10 | F3-33、§5.4、I3-10 |
| D3-16 | 飞车（VTOL 推进器）是否纳入 `driving-run`（v1.1 补记） | 飞车是内置「驾车」面板里与普通汽车并列的正式模式，但本文的完成定义、非目标与工作包都没有提到它（G3-18）。纳入则 W3-G 另需 `thruster` 动作、空中碰撞通道、天花板、跨层落地查询与全种类面片高度的悬停地板（G3-19 / G3-20），§5.1 规则 3 / 规则 5 要为它开口；飞车空中段与 Flight 内核是同类模型但各写一份（F3-42），纳入时要不要统一属于 D3-08 的范围 | **本轮不实现**：§1.3 写明为非目标；但 W3-B / D3-12 / D3-13 设计时把飞车列为待来的消费者，合同不留障碍（§5.1 的 ⑤ 即为此）；飞车进 §12 后续队列并附上述前置。理由：评审已裁 keep-narrow，GATE-3 / GATE-5 未清，G3-11…G3-13 自身未解。评审若要纳入，需重估 W3-C / W3-G 并补验收项 | F3-38…F3-42、G3-18…G3-21、§1.2、§1.3、§5.1、§5.4 |

**v1.5 执行口径（D3-13 / D3-15，2026-12-12）**：

- **D3-13**：起草口径是「整份 `SurfaceRegionsBuild` 与公共 `SupportSurfaceV1` 各做一个适配器」。本轮走**第三条路**——正式入口读**受信任内核支撑面**（宿主一次编译、两个视图），公共米制面不动。理由与代价见 §8.1 的 v1.5 偏离注：内核的区域范围判定与路缘可越规则依赖 island / sidewalk 的区别，公共面给不出，强行适配会静默降级既有驾驶行为（规则 4 / I3-17）。接缝仍在包内（`SupportDataSource`），内核判定与 GR-04 基线未动。
- **D3-15**：选「`thruster` 改绑其它键」这条路——**Space 归推进器**。宿主默认动作表把 Space 绑给 `brake`，而驾驶内核**没有刹车输入**（制动由反向输入产生，F3-33），所以两个正式入口**不读** `brake`，推进器直接读**原始键** Space（原始键码保持可达，I3-10）。宿主动作表本身不动（改它会波及 Flight）。地面车与推进器车共用同一份键位表：W / S 前进后退、A / D 转向、Space 推进器（仅飞车）。

---

## 12. 已知缺口与后续队列

| 项 | 内容 | 归属 |
|---|---|---|
| **VehicleProfileV1 / 声明式载具** | 飞机制造与车制造统一参数化；VTOL preset（指 Flight 的 `flightModel` 预设，不是驾驶包的飞车，F3-42） | 延后（D3-08），待两消费者验收完成 |
| **飞车（VTOL 推进器）进入正式 Run** | `thruster` 动作（D3-15 起草：Space 让给 thruster）、空中碰撞通道（D3-12 路线 B 已通）、天花板、跨层落地查询、全种类面片高度的悬停地板（G3-19…G3-21；守门已登记） | **纳入本轮（D3-16，2026-12-11 用户裁定）**；随 W3-C / W3-G 实施 |
| **Storage / 成绩档案** | 宿主 storage 端口 + 作用域语义 + `storage.game` 放行 | W3-F2（P1），独立任务 |
| **Audio** | 宿主音频端口 + `audio.play.assets` 放行 | W3-F3（P2），延后 |
| 道路开放图与审计的宿主面 | 生产最终护栏 / 关闭边界、最终重放证据生产者、密封发布 | City 产品面（RUN-02 引用的 S3 未闭合项） |
| ~~支撑面能力声明与编译结果的绑定~~ | **已闭合（v1.4）**：编译提到快照 / 授权发布之前（新增 `runPreparation.ts`），`supportSurfaceCapabilities` 改吃编译报告；编译失败 → 不声明能力 + 启动前可读原因（A3-16） | 已闭合，W3-G 前置条件已清 |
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
| R3-01 | **基线漂移**：#81 已合入，但 `7291eb1b` 尚未进入 dev，分支继续改动会让本文行号过时（F3-29） | 门禁 GATE-4 锁 baseline 后再核一遍 §2.1 的行号 |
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
| R3-14 | **按 v1.0 原文开工 W3-A / W3-D**：会在“内核不改”与“不扩 Physics API”之间被迫违约，或让驾驶自建第二份实体集 | GATE-5；D3-12 裁定前不开工（G3-11） |
| R3-15 | **捕获携带路面的副作用**：启动多一次路面捕获，`capture.revision` 的取值改变 | W3-C 独立成 PR；真机记录启动耗时与 revision（F3-30、F3-36） |
| R3-16 | **正式入口没有可渲染的车**：仓库无车模 GLB，`spawn()` 只收 `model/glb` | W3-G 把车模资产列为交付物（G3-14、F3-34） |
| R3-17 | **Space 键归属冲突**：宿主表给 `brake`，City 侧 VTOL 驾驶给 `thruster` | D3-15；I3-10 回归（F3-33） |
| R3-18 | **W3-A / W3-D 改坏飞车空中段而无人发现**：`VtolDrivingEnvironment` 直接调用 `resolveDrivingCollision` / `sweepBody`，专项脚本未登记，GR-04 与包内测试不含空中段（F3-41） | 先把 `verify-city-driving-vtol` 登记进检查入口，再动碰撞入参（G3-21）；C3-15 的守门项随之补全 |
| R3-19 | **飞车被默认拉进或默认丢掉**：本文此前没写它，读者可能把“VTOL preset 延后”当成飞车已排除，也可能顺手把它塞进 W3-G | D3-16 显式裁定；裁定前 W3-G 的范围不封口（G3-18） |

---

## 14. 验收状态与下一步

> **本文是 v1.1 事实修订版（v1.0 已过架构评审）。本轮只提交规格修订，不开始实现。**

- 已完成：对 `feat/run02-closeout@7291eb1b` 与 `dev@1420bf6c` 的**静态**事实核验（§2.1，42 条带位置的事实 + provenance 标注；v1.0 在 `452be88e` / `78a90cbf` 上核验的 29 条已逐条复核）、缺口推导（§2.2，21 条）、目标架构与分层（§3）、复用裁决（§4）、合同（§5）、工作包与路线（§6）、不变量（§7）、实现清单（§8）、验收（§9）、决策裁定（§11）、风险（§13）。
- 已裁定：D3-01…D3-10（2026-12-11 架构评审）。其中 D3-03 与 D3-04 的前提被 v1.1 的代码复核动摇，分别转入 D3-12、D3-15 复议。
- v1.1 补记（飞车）：F3-38…F3-42 / G3-18…G3-21 记录驾驶包飞车的现状——物理在包内、入口是 City 会话入参、空中段依赖整世界、专项检查未登记；范围已由 D3-16 裁定**纳入本轮**。
- **v1.2 已实施**（用户指令开工，`feat/run03-driving`）：飞车守卫登记（`80a0153e`）、W3-D（`09617355`）、W3-A（`f8278d93`）、W3-E（`6713ef12`）；证据与偏离记录见 §15。**v1.3 已实施**：W3-B（支撑面 SDK 面，§15 记录 5）。**v1.4 已实施**：W3-C 宿主接线（§15 记录 6）与**能力声明绑定编译结果的收口**（§15 记录 8）——§5.2 的偏差登记已闭合。**v1.5 已实施**：W3-F1（宿主 Run Clock，§15 记录 9）与 **W3-G（Driving 正式入口 + 飞车 + `thruster` 映射，§15 记录 10）**。**v1.6 已实施**：W3-H（入场凭据合同上收，§15 记录 11）——本轮工作包全部落地。
- **未完成**：门禁 GATE-2…GATE-4（GATE-3 真机验收、`7291eb1b`/`4f1d422a` 经 PR #82 进 dev）；D3-11 / D3-13 / D3-14 / D3-15 的评审确认；真机验收。
- **下一步**：① RUN-03.4 真机验收（含 A3-19 驾驶闭环与 A3-21）→ ② baseline 锁定回填（GATE-4）→ ③ D3-11 / D3-13 / D3-14 / D3-15 的评审确认（W3-H 的遗留项已并入 §11.2 的起草口径）。
- **发布定位**：RUN-03 **不阻塞首次 Alpha 发布**。产品发布主线仍是 RUN-02 → W00 → W06 / COMM-02 → Alpha；RUN-03 属平台演进主线，可在独立分支并行推进。

---

## 15. v1.2–v1.6 实施记录（2026-12-11 用户指令开工；2026-12-12 支撑面 SDK 面、能力绑定收口、正式入口与归属固化）

> 分支 `feat/run03-driving`（基点 `4f1d422a` = `7291eb1b` + RUN-02 SPEC 文档提交；代码与 SPEC v1.1 核验基线完全一致）。worktree 在 `.worktrees/run03`。**以下为静态与脚本验证结果，真机验收（GATE-3、RUN-03.4）未做。**

| # | 提交 | 内容 | 验证 |
|---|---|---|---|
| 1 | `80a0153e` | G3-21 前置：`verify-city-driving-vtol` 登记进 verification-manifest、`game` 组、CI workflow；脚本头注释指向本文 F3-38…F3-42；计数锁 118→119、game 组 32→33 | `verify-city-verification`、vtol、entry 三守卫本机全过 |
| 2 | `09617355` | W3-D：`resolveDrivingCollision` + `sweepBody`（`DrivingCollision` v7）逐字节迁入 SDK `surface/`，包侧 re-export 壳；`PhysicsAPIV1` 不动（D3-03 维持） | **GR-04 三段 digest 逐字节一致**；driving 包 15/15；app typecheck 0 错；SDK 套件 115 过 / 8 失败（与主树基线同一组，环境性） |
| 3 | `f8278d93` | W3-A（路线 B）：`KernelCollisionPortV1` / `KernelCollisionProviderV1` 合同 + 宿主装配（同一次捕获同一索引，`world.read` 逐调用重查，`isCurrent` 暴露租约失效）；`citySolids` 单轨化（versioned 编译器 + 必填 revision）+ `mountableHeight` 透传（I3-03）；7 个守卫调用点带真实 revision | typecheck 0；driving 15/15；bridge-roll / expressway-piers / structure-surface / continuous-driving / audit-evidence / audit-planner / driving-mountable 全过；vtol + entry 过 |
| 4 | `6713ef12` | W3-E（C3-12）：`src/units.ts` 唯一换算入口（`city-sdk/scale` 单源）+ `@oh-agent/city-sdk` 依赖与 lockfile（F3-27） | units 冒烟（比例 / 换算 / 往返）+ driving 15/15 |
| 5 | `11ce4ef6` | **W3-B（支撑面 SDK 面）**：公共合同 `api/support.ts`（`SupportSurfaceV1` / `SurfaceQueryV1` / `SupportSampleV1` / `SupportRegionV1` / `SupportSegmentV1` / `FootprintQueryV1` / `SurfaceBandQueryV1` / `TraversalModeV1` / 稳定原因码）+ 米制薄适配 `surface/supportSurface.ts`（复用 `buildSurfaceIndex` + `buildSurfaceRegions`；有界 region 查询 / 足迹段采样 / 高度带查询 / 显式不可用）+ 宿主注入端口 `SupportProviderV1` + `navigation.query` 权限门（V1 宿主逐查询重查；V2 宿主按 `navigation.surface` 能力判定） | SDK typecheck 0 错；SDK 套件 133 项 / 125 过 / 8 失败（**与主树基线同一组**：19,20,22,23,109,117,118,119）；新增 10 项 W3-B 单测全过；driving 包 15/15；app typecheck 0 错；SDK 构建通过 |
| 6 | `1efab5bb` + `6a625372` | **W3-C（宿主支撑面注入）**：code-game 捕获按 manifest 声明携带路面（**同一次 acquire**，C3-11 / R3-15）；`runSupport.ts` 走 SDK 的 `compileSupportSurface`（编译单源 C3-03），失败即显式 `unavailable`（C3-07 / I3-05）；会话注入 provider；快照能力集按声明追加 `navigation.surface`；新增 `verify-city-driving-support` 守卫并登记（计数锁 119→120、game 组 33→34、CI 步骤） | 支撑面守卫过；app typecheck 0 错；SDK 套件与主树基线同组失败；driving 15/15 |
| 7 | `bf310300` | **W3-B 独立审查修复**（2 major + 6 minor/nit）：region 查询的大半径误答（预算前置检查 + 扫描工作量预算 + 半径不静默截断）；上一支撑面 ID 不再回落到别的层（解析出的层即候选层，外来 ID 不断言连续性）；`heightDeltaMeters` 无参考高度时为 `null`；缺 mode 记 `invalid-input`；带查询边界校验；无头测试默认 manifest 不再授予 `navigation.query`；**Preview 与正式 Run 同一条能力推导**（否则声明 `navigation.surface` 的包在 Preview 启动前被拒） | SDK typecheck 0 错；SDK 套件 139 项 / 131 过 / 8 失败（同一组基线失败）；W3-B 单测 16 项全过（新增 6 项钉住被修行为）；driving 15/15；app typecheck 0 错；支撑面守卫过 |
| 8 | `b3abe0f7` | **W3-C 收口（能力声明绑定编译结果，§5.2 v1.4）**：新增 `runPreparation.ts`（活动准入 → 场景租约 → 碰撞面编译 → 支撑面编译，**同一次捕获**）；`supportSurfaceCapabilities` 改吃**编译报告**（编译成功才声明；失败**不声明** + 启动前可读原因，A3-16）；正式 Run / V2 Preview 改为「备场景 → 编译 → 建能力集与授权 → 过门禁 → 会话接管」；会话接管已备好的场景（不二次 acquire）+ 幂等重入（`activeRun` + 不含编译结果的身份指纹）；准备时限与渲染 / prepare **共享同一份预算**；Rust `SUPPORTED_RUN_PERMISSIONS` 7→8 项（放行 `navigation.query`，先实现后放开）+ 确认框补人话说明（`terrain.sample` 改通用表述）；新测试 `code-game-capability-binding.test.ts`（6 项，登记进 CI）+ 支撑面守卫加能力声明断言 | app typecheck 0 错；新测试 6/6；app 既有 code-game 测试 52/52；SDK 套件 139 项 / 131 过 / 8 失败（**与主树基线同一组**：19,20,22,23,109,117,118,119）；driving 15/15；支撑面 / verification / driving-entry / vtol / scene-lease / game-world / preparation / shared-ux / camera 九个守卫全过 |
| 9 | `4efd51d2` | **W3-F1（宿主 Run Clock）**：`CodeGameRunOptionsV2.runClock` 注入 `CodeGameHostV2`；宿主运行钟以调用时刻为锚推进真实墙间隔（保持 D-4：暂停 / 挂起期间继续走），`activeRunMs()` 不再回落 SDK 墙钟推导 | app typecheck 0 错；既有 code-game 测试全过（并行会话交付，本人复核） |
| 10 | W3-G | **Driving 正式入口**：`games/miami-driving/src/run.ts` 新增 `drivingRun`（地面车）/ `drivingVtolRun`（推进器车，D3-16）；宿主侧新增**受信任内核支撑面** `KernelSupportPortV1`（布局单位的同一份已编译区域集 + 全部面种表面索引，读取重查 `navigation.query`）并**修复 V2 宿主未转发 `kernelCollision` 的缺口**（W3-A 的内核面此前从未到达 V2 游戏）；支撑面 provider 带租约 `isCurrent`；manifest 对齐（`navigation.surface` 能力、8 项权限、移除 `audio.play.assets`、`maxEntities` 1、声明车模）；占位车模 `assets/car.glb`（生成脚本照 Flight 先例）；sealed 产物与内置游戏注册表重生成（6 包全重建） | 驾驶包 21/21（新增正式入口 6 项：入口声明 / 抵达目标闭环 / 缺支撑面 fail-closed / 缺实体集 fail-closed / 推进器离地 / 输入映射）；SDK typecheck 0 错；SDK 套件 139 项 / 131 过 / 8 失败（**与主树基线同一组**：19,20,22,23,109,117,118,119）；app typecheck 0 错；app code-game + runner + 注册表测试 145 项全过；driving-entry / driving-support / driving-vtol / verification / scene-lease / game-world / preparation / shared-ux / camera 九个守卫全过 |
| 11 | W3-H（本次） | **归属固化（只上收通用入场凭据合同）**：SDK 新增 `api/entry.ts`——`EntryCredentialV1`（`entryId` / `pose` / `worldRevision` / `subjectHash` / `evidence` / `issuedAtMs` / `expiresAtMs` / `isFresh()`）+ 纯判定 `admitEntryCredential`（7 个稳定原因码）；**SDK 不提供签发能力**，信任根留 City 产品层（模块私有 Symbol + WeakSet 不变）；City 签发的凭据改走公共形状（位姿按 C3-01 发布为米制、城市事实进 `evidence` 袋、`spawnId`→`entryId`、`vehicleConfigHash`→`subjectHash`），确认流程与会话入口改用公共判定；派生 / 审计链 / 开放图发布**留在 City 产品层不动**；`@oh-agent/city-sdk` 依赖早由 W3-E 满足；顺带修两个守卫的 Windows 路径缺陷（`await import(裸路径)` / `URL.pathname`） | SDK typecheck 0 错；SDK 套件 148 项 / 140 过 / 8 失败（**与主树基线同一组**：19,20,22,23，另 109,117,118,119 因新增用例整体后移 9 位）；新增合同测试 9/9（含「SDK 内无城市产品符号」逐文件扫描）；app typecheck 0 错；app code-game + runner + 注册表子集 121/121；driving 包 21/21；驾驶 / 审计 / 边界相关 16 个守卫全过（driving-entry 的源码断言随合同更新）（app 全套在本 worktree 不可整体运行：裸 node 载入 `.jpg` 资产报 `ERR_UNKNOWN_FILE_EXTENSION`，环境性，与本轮无关） |

**环境备注（非本分支缺陷）**：`verify-city-collision` / `verify-city-road-obstructions` / `verify-city-road-terrain` 在本机（含主树、含未改动基线）因 `parkedVehicles` 加载崩溃——Windows 本机环境既有问题，CI（Linux）为准；`verify-city-game-session` / `verify-city-game-controller` / `verify-city-driving-surface` 在本机因 esbuild 的 `/C:/...` 路径解析失败（**主树基线逐条同错**，非本分支引入）；SDK 套件的 8 个失败与 `build-artifact` 文件内的 3 个失败同样在主树复现。**GATE-2…GATE-4 未清即开工系用户指令**；`7291eb1b`/`4f1d422a` 仍待经 PR #82 进入 `dev` 后锁定 baseline（GATE-4）。

**W3-B 本轮边界（明确未做，留给后续工作包）**：① **宿主侧正式 Run 的支撑面编译与注入**属 W3-C（`runSupport.ts`：同一次捕获 → 编译 → 校验 → 生成 `surfaceRevision` → 成功才声明能力）；本轮 SDK 已能消费 `CompiledCitySurface`，但**捕获链路不动**（F3-30 / G3-12 / R3-15）。② Rust `SUPPORTED_RUN_PERMISSIONS` **未加** `navigation.query`，driving manifest **未改**——权限先实现后放开（§5.6 / I3-09 / R3-08）。③ 驾驶内核的支撑 / 越界判定**未动**：`surfaceFootprint.ts` 仍吃整份 `SurfaceRegionsBuild`，公共面的接缝（D3-13）随 W3-C / W3-G 在宿主真正注入后落地；GR-04 基线与内核因此保持原样（C3-15 / I3-17）。④ `surfaceRevision` 与冻结世界身份的构成仍按 D3-11 起草口径（待评审确认）。

**W3-B 独立审查记录（2026-12-12）**：W3-B 落地后做了一轮独立代码审查（范围＝W3-B 两个提交 ＋ W3-C 宿主接线），结论与处置：

| 结论 | 处置 |
|---|---|
| major：region 查询在大半径下返回全城区域（边界网格的预算溢出被读成「该区域与圆盘相交」，且状态仍是 `ok`） | 已修（`bf310300`）：预算前置检查 + 扫描工作量预算 + 半径不静默截断 |
| major：上一支撑面 ID 不可解析时回落到「任意层」（跨层吸附，C3-05） | 已修（`bf310300`）：ID 解析出的层即候选层；外来 ID 不断言连续性 |
| minor：`heightDeltaMeters` 在无参考高度时编造 0 | 已修：改为 `null`（未知） |
| minor：缺 mode 的查询被记成 `unsupported-mode` | 已修：记 `invalid-input` |
| minor：带查询的边界不校验（非数字被静默忽略） | 已修：`invalid-input` |
| minor：region 扫描上限名不副实（是全城计数而非扫描计数） | 已修：换成扫描工作量预算（区域数 × 网格格数） |
| nit：无头测试默认 manifest 授予了真实 Runner 并不接受的 `navigation.query` | 已修：默认不再授予（测试夹具不得比生产更宽松） |
| nit：`parseSupportId` 按最后一个 `#` 拆分 | 保留（现行 region id 不含 `#`，潜伏项） |
| W3-C：Preview 与正式 Run 的能力推导不一致 → 声明 `navigation.surface` 的包在 Preview 启动前被 `capability-unavailable` 拒掉 | 已修（`bf310300`）：统一为 `supportSurfaceCapabilities` |
| W3-C：能力声明绑 manifest 而非编译结果（§5.2 / C3-07） | **已闭合**（§5.2 v1.4）：编译提到快照 / 授权发布之前（新增 `runPreparation.ts`），能力声明绑定编译结果；编译失败 → 不声明 + 启动前可读原因（A3-16）。W3-G 前置条件已清 |
