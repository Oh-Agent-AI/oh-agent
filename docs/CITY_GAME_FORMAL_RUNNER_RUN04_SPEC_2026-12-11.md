# City Game 正式玩法第四阶段（RUN-04）实施 SPEC

> 版本：v0.8（D4-03 裁定为冻结城市街廓地块投影，见 §11.1 / §16.6）· 2026-12-13（v0.7 §16.6 修复方向 ① 的落地：宿主侧投影 · 2026-12-13（v0.6 §16 真机验收记录：MVP-1 失败、根因确诊 · 2026-12-12（v0.5 合入后记录 §15.10 + D4-12 事实更正 · 2026-12-12；v0.4 §15 切片实现记录 + §14 状态更新 · 2026-12-12；v0.3 §11 裁定落表 + 门禁回填 + baseline 锁定 · 2026-12-12；v0.2 按代码现状复核的事实修订 · 2026-12-11；v0.1 草案 · 2026-12-11）
> 状态：**启动门禁已全部裁定（GATE-4-A～D，见 §1.1 / §11.1）；切片玩法已实现并封存（RUN-04.1～04.3 + 收口的一部分，见 §15）并已合入 `dev`（`70713a1e`）；真机验收已做——MVP-1 失败（`mecha_battle_site_missing` 必现，根因确诊），详见 §16**。**D4-03 已裁定（2026-12-13）= 冻结城市街廓地块投影**（宿主侧派生，见 §11.1 / §16.6；PR #91 已转正待合）。
> 评审：2026-12-11 架构提案《Mecha 游戏解耦架构方案（RUN-04）》。
> 基线：已合入部分以 `dev@1420bf6c` 为准（PR #81 merge commit，2026-12-10 合入；本文 v0.1 已随 #81 进入 `dev`）。v0.2 的事实核验在 `feat/run02-closeout@7291eb1b` 上逐条重做——它等于 `dev@1420bf6c` 加两个尚未进入 dev 的提交：`2b1128ad`（文档）与 `7291eb1b`（RUN-02 第三轮修复）。§2.1 provenance 列：`dev` = `dev@1420bf6c` 上成立；`包` = `games/miami-mecha` 内成立且与 dev 一致；`第三轮` = 只在 `7291eb1b` 上成立、与 dev 不同。**所有行号均为 `7291eb1b` 的行号。** RUN-04 baseline 已锁：`dev@f7d86d49`（PR #82 merge commit，含 RUN-02 第三轮修复 `7291eb1b` 与相机真机修复 `e7ee819b`）。
> **修订记录**：v0.1 的基线描述（远端 `dev` 为 `78a90cbf`、#81 未合入、SPEC 只在 `feat/run02-closeout` 分支上）已过时。v0.2 完成逐条复核并回改 §0.1、§1.1、§2.1、§2.2，明细见 §0.4。**文档边界**：本文与 RUN-03 SPEC 已随 #81 进入 `dev`，但**不属于 RUN-02 的评审与验收范围**，应作为独立评审范围处理。
> 关联：[RUN-01 SPEC](CITY_GAME_FORMAL_RUNNER_RUN01_SPEC_2026-12-06.md)、[RUN-02 SPEC](CITY_GAME_FORMAL_RUNNER_RUN02_SPEC_2026-12-09.md)、[RUN-03 SPEC](CITY_GAME_FORMAL_RUNNER_RUN03_SPEC_2026-12-10.md)、[内置游戏 SDK 迁移 SPEC（PR-05）](CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC_2026-11-19.md)、[共享游戏基础设施 SPEC](CITY_SHARED_GAME_FOUNDATION_SPEC.md)、[Mecha v1.5 回合 SPEC](MECHA_V15_SEQUENTIAL_TURN_SPEC_2026_11_06.md)。
> 编号约定：事实/缺口/约束/不变量/决策/风险一律带 `4` 后缀（F4-xx / G4-xx / C4-xx / I4-xx / D4-xx / R4-xx），工作包 `W4-x`。
> 范围：RUN-01 建立可信运行机制；RUN-02 验证第一个独立游戏（Flight）；RUN-03 验证公共能力可复用性（Driving + 支撑面）；**RUN-04 验证复杂战斗类游戏范式**（多实体控制、回合规则、AI 行为、演出）。
> **发布定位**：RUN-04 **不阻塞首次 Alpha 发布**，且**依赖 RUN-03**（等 RUN-03 的 Navigation / 公共碰撞 / 运行时合同稳定后，再确定 Mecha 需要新增的最小公共能力；依赖的实际内容见 F4-42 / D4-12）。

---

## 0. 本轮定位与范围边界

### 0.1 Mecha 不照搬 Driving 的解耦方式

| 维度 | Flight / Driving | Mecha |
|---|---|---|
| 空间 | 连续三维坐标 | **离散 Cell 棋盘**（对局部世界的逻辑投影） |
| 控制 | 单实体实时操纵 | **回合制、多实体、规则驱动** |
| 世界 | 直接消费世界快照 | **拥有自己的棋盘**，世界只是投影源 |
| 相机 | 追尾 | **战术俯视 + 演出特写** |
| 交互 | 键鼠实时输入 | **点选格子/单位 + 回合指令** |
| 表现 | 轻 | **模型 + 骨骼动画 + 演出 + 复杂 HUD** |

结论：Mecha 推动的是**另一组公共能力**（Picking / 战术相机 / 演出时间线 / 多实体交互 UI），而不是 RUN-02 已建成、RUN-03 继续复用的那组（碰撞 / 相机跟随 / 语义输入 / 运行钟），也不是 RUN-03 待建的支撑面。

### 0.2 本 SPEC 相对提案的三处修正（事实驱动）

| # | 提案表述 | 核实结果 | 处置 |
|---|---|---|---|
| X-1 | “当前代码已经存在 `BattleScenePort`（applySnapshot / playTurn / setPaused / dispose），这是很好的解耦起点” | 该接口定义在 `apps/agent-city/ui/src/game/mecha/presentation/BattleScenePort.ts:5`（共 10 行），但**全仓无消费方、无实现**——是孤儿契约 | 不作为起点；要么补实现 + 消费方，要么在新的公共演出面上重新定义（§5.4） |
| X-2 | “当前 Mecha 已经存在 `CityMechaSite`、`matchFromSite` 等契约，应该优先复用” | **类型与 `matchFromSite` 已在包内**（F4-07/F4-08）；但**选址算法仍在 City 侧**（`citySite.ts` 990 行），依赖引擎私有的 `RoadEdge` / `groundRoadClearance` / `LOT` | 复用契约；**Battle Site 派生所需的“世界读取面”是 RUN-04 最大能力缺口**（G4-02） |
| X-3 | MVP 第 7 项“播放移动及攻击动画” | 宿主 code-game 渲染端口**丢弃 GLB 动画**：`threeRenderPort.ts:529-539` 只取 `gltf.scene`，不读 `gltf.animations`、不建 mixer，且**不报错** | 切片阶段用最简程序化插值；公共动画面延后到切片验证之后（§7 W4-G） |

### 0.3 范围收窄（沿用 RUN-03 的 keep-narrow 教训）

提案的 W4-A…W4-L 有 8 个 P0，等于**全量迁移约 85 个 City 侧真实实现文件 + 35 个渲染文件 + 21 个 HUD 组件**（v0.2 按 `7291eb1b` 重数；v0.1 写 88 / 36）。RUN-03 的评审结论是“收窄实施范围”。本 SPEC 的收窄原则：

1. **不搬 City 侧实现**。City 侧 Mecha 保持不动（迁移 SPEC R6 允许双轨期）；RUN-04 在包内**重建一条最小垂直切片**，用最简表现形态验证通路。
2. **只新增 4 条最窄公共能力**：Picking（+ 宿主投递）、战术相机（最小形态）、HUD 交互动作、实体空间查询。
3. **公共能力缺口清单**（§2.2 的 12 项缺口；v0.1 为 10 项）在本轮**只解 4 项**；动画/Timeline、战术网格语义、世界资产注入、多实体批处理**延后**。
4. **迁移 SPEC 的纪律仍然有效**：R1 远程对战保持宿主内；R4 GLB 按需资产；R5 stateKeys 一次性搬运；R6 双轨期禁止双入口并存上线。

### 0.4 v0.2 修订明细（按 `7291eb1b` 的代码现状复核）

| # | 代码现状 | v0.1 写法 | 本版落点 |
|---|---|---|---|
| 1 | PR #81 已以 `1420bf6c` 合入 `dev`，本文 v0.1 亦在其中；分支上的 `7291eb1b` 尚未进入 dev | 基线为 `dev@78a90cbf`，provenance 分 `dev` / `PR#81` | 文首基线、§1.1、§2.1 provenance 说明 |
| 2 | 相机端口在 `7291eb1b` 上已不是“忽略选项”：`damping` / `collisionAvoidance` 生效，`orbit` / `first-person` 显式拒绝（F4-24） | F4-24 / G4-04：“`mode` 是死参数、位姿固定斜后方” | F4-24、G4-04 |
| 3 | `spawn()` 只接受 manifest 的 `model/glb` 资产，盒体兜底对游戏不可达（F4-40） | §0.3 / §5.3 / W4-E：“切片用最简程序化几何，不需要模型资产” | G4-11、§5.3、§5.4、§7 W4-B / W4-E、D4-02 |
| 4 | `assets/mecha/` 下只有机甲 GLB，没有怪兽模型（F4-41） | 未提及切片单位用什么资产 | G4-11、§5.4、D4-02、D4-13 |
| 5 | RUN-03 本轮只实现 `vehicle` 通行模式，机甲消费不到它的支撑面（F4-42） | §4 把 Navigation 支撑面标为 Mecha 复用 RUN-03；GATE-4-A 写成语义依赖 | §0.1、§1.1、§4、D4-12 |
| 6 | `emit()` 是现成挂点，但 `GameEventMapV1` 的三种事件全仓零生产者、零消费者（F4-22） | §5.2 称其为“现成挂点”，未计入新增能力 | F4-22、§5.2、§6.1 |
| 7 | HUD 动作：§5.2 W4-P3 让游戏声明动作 id，§6.3 又要求 id 来自宿主词表 | 两处互相矛盾 | §5.2、§6.3、G4-05、D4-06 |
| 8 | Picking 草案是拉取式 `pick(screenX, screenY)`，与 I4-04“游戏不读 DOM”冲突；`PickResultV1` 没有未命中态 | §6.1 | §5.2、§6.1、D4-05 |
| 9 | “RUN-03 已建成那组能力”不准确：碰撞 / 相机 / 输入 / 运行钟是 RUN-02 建的，支撑面是 RUN-03 待建的 | §0.1 结论 | §0.1 |
| 10 | 规模数字：`game/mecha` 133 文件 / 8627 行（一致），其中纯转发桩 48 个、真实实现约 85 个；`render/mecha` 35 文件 / 3719 行；另有 5 个文件的行数与 v0.1 不符 | “约 40–45 个 shim”“36 文件”“~88 个实现”；1636 / 718 / 363 / 923 / 964 行 | F4-12、F4-13、F4-15…F4-19、§0.2、§0.3、§1.2、§11 D4-01、§12 |
| 11 | 若干位置引用偏差（`matchFromSite.ts` 在第 16 行；`SurfaceIndex.ts` / `verify-mecha-layers.ts` / `CityMechaWorld.tsx` 引用的行段与所述内容不对应；被 `7291eb1b` 改动的文件行号已变） | §2.1 位置列 | §2.1 全表 |

---

## 1. 目标与完成定义

### 1.1 启动门禁

| # | 门禁 | 现状 |
|---|---|---|
| GATE-4-A | RUN-03 合入 `dev`，其 SupportSurface / 公共碰撞 / 运行时合同稳定 —— **按 D4-12 改写口径** | ✅ RUN-03 实现已开工（`feat/run03-driving`，W3-A/D/E 已提交，未合入）；干跑合并 dev **0 冲突**，四个合同文件改动区域正交，例行 dev 同步（拿相机修复 `e7ee819b`）即消解。**v0.5 更正**：前句只在做干跑时成立（dev 当时没有 RUN-04 的改动）；RUN-04 合入后 `feat/run03-driving` 对 dev 有 9 个文件冲突，见 §11.1 的 D4-12 与 §15.10 |
| GATE-4-B | 明确 **Battle Site 派生的世界读取面**（宿主给游戏什么） | ✅ 裁定 D4-03 = **候选 C**（暂定，按 SPEC 建议；宿主注入已派生战场候选，建筑体量/路面查询延后） |
| GATE-4-C | 裁定本轮**最小新增公共能力**（§5 的 4 条） | ✅ §11 已裁定（2026-12-12）：D4-02 = **A′**；其余按建议通过；明细见 §11.1 |
| GATE-4-D | 锁定 RUN-04 baseline commit 并回填本文 | ✅ baseline = `dev@f7d86d49`（PR #82 merge，含 `7291eb1b` / `e7ee819b`） |

**不在 RUN-03 未稳定的公共合同之上叠加第三种游戏范式。** 规格与审计可以先行；实现按 §8 路线在门禁后启动。

**v0.2 注**：切片并不消费 RUN-03 的支撑面（F4-42）；它与 RUN-03 的实际耦合在四个共享文件上（`types.ts` / `codeGameHost.ts` / `threeRenderPort.ts` / `city_run_window.rs`）。这道门禁的口径待 D4-12。

### 1.2 完成定义（垂直切片）

1. **Mecha 在正式 Runner 里能打一场真实战斗**：从冻结世界派生出战场，1 台己方机甲 + 1 只敌方怪兽，点选 → 移动 → 攻击 → 敌方回合 → 胜负判定 → 结算 → 退出。
2. **战斗规则与表现分离**：规则层产出确定性 Battle Events；表现层消费事件播放演出；**伤害判定不依赖动画是否播完**。
3. **公共能力最小闭环**：Picking、战术相机、HUD 交互、实体空间查询这 4 条能力在 SDK 内可被第二个游戏复用，且**不绑定 Miami 语义**。
4. **既有行为不退化**：Flight / Driving 正式入口、City 侧既有 Mecha 模式、GR-04 digest 基线全部不破。
5. **范围封口**：本轮不迁约 85 个 City 侧表现层文件、不做 GLB 骨骼动画接入、不做远程对战、不做城市破坏。

### 1.3 非目标（本轮明确不做）

- 全量迁移 City 侧 Mecha 表现层（`CityMechaWorld` / `render/mecha/*` / 21 个 HUD 组件）。
- **骨骼动画公共面**与 GLB 动画接入（切片用程序化插值）。
- **完整 Timeline / 特效节拍框架**（切片用最小事件 → 表现映射）。
- **联机与远程对战**（迁移 SPEC R1：口子外置另立 RFC）。
- **战斗结果影响持久城市**（城市破坏）。
- **声明式机甲与技能配置**（Agent 凭一句话造机甲）——需要前三个游戏的共同需求，延后。
- **战棋格子语义的公共化**：格子是玩法，留在游戏包（§4）。

“窗口打开了”“Battle 结算了”都不等于可玩（同 RUN-01 §1）。

---

## 2. 已核事实与缺口

> **provenance 列（v0.2）**：`dev` = `dev@1420bf6c` 上成立；`包` = `games/miami-mecha` 内成立，且 dev 与 `7291eb1b` 一致；`第三轮` = 只在 `7291eb1b`（RUN-02 第三轮修复，已提交、尚未进入 dev）上成立或与 dev 不同。v0.1 的 `PR#81` 取值已随 #81 合入并入 `dev`。

### 2.1 事实表

#### A. Mecha 包形态

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F4-01 | manifest **只有一个入口** `mecha-preview`（`export:"default"`）；permissions 为 `world.read` / `input.read` / `ui.hud` / **`storage.game`**；requiredCapabilities 仅 `world.snapshot`；**`limits.maxEntities: 1`**；`assets: []` | 包 | `games/miami-mecha/game.manifest.json:10-16` |
| F4-02 | 默认导出是**诚实预览壳**：`onStart` 里立即 `finish("success", "mecha_preview_shell: rules kernel shipped; interactive shell is PR-08 wiring")` | 包 | `games/miami-mecha/src/index.ts:71-73` |
| F4-03 | 包头注释写明：**UI 组件、渲染工厂、远程客户端与宿主存储适配器留在应用侧**；依赖边界“不 import apps/*、不 import three.js、不 import 宿主” | 包 | `games/miami-mecha/src/index.ts:3-17` |
| F4-04 | 包依赖只有 `@oh-agent/city-game-sdk`（无 `three`、无 `@oh-agent/city-sdk`） | 包 | `games/miami-mecha/package.json` |
| F4-05 | 规则内核已高度解耦：`board` / `combat` / `rules` / `deployment` / `planning` / `ai/*` / `enemy/*` / `sequentialTurn` / `sequentialController` / `sequentialDurable` / `sequentialReplay*` / `contracts/*` / `storage`（port）/ `site`（类型）/ `monsters/contracts` / `presentationSnapshot` 均在包内 | 包 | `games/miami-mecha/src/**`（README 口径 54 个模块；`src/` 现有 58 个 `.ts`） |
| F4-06 | **GR-04 等价性已钉死**：总 digest `1875baab4ca3ac134796641b530669570a5274742e0a4057a7955c65d56527a0`，A~F 分段逐段钉死，基线来自 `a26312ae` 实测 | 包 | `games/miami-mecha/tests/gr04-equivalence.test.ts`；README |
| F4-07 | `CityMechaSite` / `CityMechaBuilding` **类型单源在包**；City 侧 `citySite.ts` 只 re-export 类型 | 包 | `games/miami-mecha/src/site.ts:10,21`；`apps/agent-city/ui/src/game/mecha/citySite.ts:24-25` |
| F4-08 | `matchFromSite` **唯一实现在包**（CityMechaSite → MatchState 的唯一入口）；City 侧是纯转发桩 | 包 | `games/miami-mecha/src/matchFromSite.ts:16`；`apps/agent-city/ui/src/game/mecha/matchFromSite.ts:5` |
| F4-09 | `presentationSnapshot` / `movementSnapshot` 在包内 `board.ts`；**是规则与表现之间唯一的正式数据面**（纯规则快照，不含 3D/材质/坐标） | 包 | `games/miami-mecha/src/board.ts:381,401,416` |
| F4-10 | GLB 预算**已定案**（迁移 SPEC R4 方案二）：7 件机甲 GLB 共 6,124,829 字节 > 宿主预览上限 5,000,000 → **GLB 为安装期按需资产**，预览 build 只带规则内核与 HUD 逻辑；**不上调预览预算** | 包 | `games/miami-mecha/src/assets.ts`（`wiringPending = true`）；README |
| F4-11 | GLB 文件仍在 `apps/agent-city/ui/src/assets/mecha/`（7 个 .glb + manifest）；模型工厂 / 加载机制留引擎与应用侧 | 包 | `apps/agent-city/ui/src/assets/mecha/` |

#### B. City 侧表现层与交互层（真实规模）

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F4-12 | `apps/agent-city/ui/src/game/mecha/` 共 **133 文件 / 8627 行**，其中 48 个是纯转发桩（非注释内容只有 `export … from`），其余约 85 个为**真实实现** | dev | `apps/agent-city/ui/src/game/mecha/**` |
| F4-13 | `apps/agent-city/ui/src/render/mecha/` **35 文件 / 3719 行**，全部是表现层（`models.ts` 489 / `animation.ts` 595 / `monsterSpeciesOrnaments.ts` 609 / `glbModels.ts` 250 / IK 与 gait 系列） | dev | `apps/agent-city/ui/src/render/mecha/**` |
| F4-14 | City 顶层 **21 个 `Mecha*.tsx` HUD 组件 / 1681 行** | dev | `apps/agent-city/ui/src/game/Mecha*.tsx` |
| F4-15 | `CityMechaWorld.tsx`（**1660 行**）直接依赖 React、three、`CityEngine`、城市地形采样、机甲模型工厂、战斗动画播放器、棋盘↔世界坐标换算；且它是**唯一的拾取层**（`canvas` 上 `pointerdown/up/move` + `THREE.Raycaster`，格子层 `layers.set(1)`，单位层 hoverRay） | dev | `apps/agent-city/ui/src/game/CityMechaWorld.tsx:2-28,778-881` |
| F4-16 | `SequentialMechaMatch.tsx`（720 行）是对局主界面：控制器订阅（`useSyncExternalStore`）、HUD 编排、回合/行动/部署交互；选中态是**组件本地 React state**，真正的选择在 `SequentialController` | dev | `apps/agent-city/ui/src/game/SequentialMechaMatch.tsx:36,67-69,77-101,262-276,567-573` |
| F4-17 | `MechaBoard.tsx`（385 行）是对局外壳（战场搜索 / 模式选择 / 挂载），依赖 `CityEngine`、`engine.currentLayout/currentModel`、`window`/`document` 全局 | dev | `apps/agent-city/ui/src/game/MechaBoard.tsx:27,176-180,216-217,291-292` |
| F4-18 | **选址算法仍在 City 侧**：`citySite.ts`（990 行）做地形采样、窗口枚举评分、落点、blocked 集合、路网涂格、指纹；依赖引擎私有 `engine/cityLayout`（RoadEdge）、`engine/surface/roadClearance`、`engine/worldScale`（LOT） | dev | `apps/agent-city/ui/src/game/mecha/citySite.ts:20-22,116,402` |
| F4-19 | **规则控制器直接引 3D 表现类型**：v1.4 `mecha/controller.ts`（1005 行）import `../../render/mecha/performance` 与 `../../render/mecha/animation` | dev | `apps/agent-city/ui/src/game/mecha/controller.ts:21-22` |
| F4-20 | `BattleScenePort` 定义在 City 侧（10 行），**无消费方、无实现** → 孤儿契约 | dev | `apps/agent-city/ui/src/game/mecha/presentation/BattleScenePort.ts:5-10` |
| F4-21 | 城市布局 SDK 视图**已存在**：`CityLayoutSdkViewV1`（`layout` + `geometry` Map + `roadSegments` 中心线 + `preferredStartMeters`）+ `createSdkViewForCityLayout` 适配器；已被 mini-game（zoneCollect / releaseLayout）消费 | dev | `packages/agent-vitals-city-sdk/src/layoutAdapter.ts:66-70,139`；`apps/agent-city/ui/src/engine/sdk/cityLayoutAdapter.ts:13` |

#### C. SDK 与宿主侧能力现状（阻断项）

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F4-22 | **Picking 无公共面**：`GameContextV1/V2` 无任何 pick / raycast / pointer 成员；`entity.clicked` 只有类型。宿主侧有 `emit()` 挂点（注释写明用于 pointer picking / zones / HUD buttons），但 `GameEventMapV1` 的三种事件（`entity.clicked` / `zone.entered` / `ui.action`）全仓**零生产者、零消费者** | dev | `packages/city-game-sdk/src/api/types.ts:93-97`；`src/host/codeGameHost.ts:355` |
| F4-23 | 宿主内部 raycast 成熟但**不对游戏开放**：City 引擎 pick box（`parkedMechaPickBoxes` + `intersectObjects`）、CityMechaWorld 的格子层与单位层 | dev | `apps/agent-city/ui/src/engine/CityEngine.ts:215,2050-2112,2178-2201`；`CityMechaWorld.tsx:778-881` |
| F4-24 | **相机只有跟随**：`CameraAPIV1` = follow / release / lookAt；`CameraFollowModeV1` = chase / orbit / first-person，但端口**只实现 chase**：`orbit` / `first-person` 显式抛 `game_world_capability_missing`；`damping` 与 `collisionAvoidance` 已生效；`lookAt` 只改瞄准点不改机位，`release()` 之后再调用会抛错；**无 pan / zoom / rotate / focus / cinematic** | 合同 dev / 端口行为 第三轮 | `packages/city-game-sdk/src/api/types.ts:227-262`；`apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts:152-448`（拒绝分支 `:347-358`、damping `:236-259`、净空 `:272-282`、lookAt `:399-447`）。v0.1 的“忽略 mode / damping / collisionAvoidance、位姿固定斜后方”是 `dev@1420bf6c` 上的事实 |
| F4-25 | 宿主**已有 orbit 实现**可参考：`setOrbitView` / `acquireModeLease({camera:"orbit"})`；但 Mecha 的“旋转视角/重置视角”按钮走宿主 UI，与 SDK 相机面无关 | dev | `apps/agent-city/ui/src/engine/CityEngine.ts:1061-1122`；`CityMechaWorld.tsx:163,763,773` |
| F4-26 | **战术网格 / 格子 / LOS / 寻路：公共面全空白**。`SurfaceIndex` 有纯 CPU 网格 broad phase 与盒内三角形查询，但**未接入 GameContext**；`surface.read` 权限无任何面消费 | dev | `packages/city-game-sdk/src/surface/SurfaceIndex.ts:26-42,55-66,88-91`；`src/protocol/permissions.ts:47` |
| F4-27 | **`navigation.*` 能力当前永远不可用**：活快照能力集无 `navigation.surface` / `navigation.volume`，而 `navigation.query` 权限判定要求对应 capability → 恒被拒 | dev | `apps/agent-city/ui/src/game/codeGameHost/citySnapshot.ts:96`；`packages/city-game-sdk/src/protocol/access.ts:97-103` |
| F4-28 | **动画 / Timeline / 特效：公共面零**。`EntityAPIV1` 仅 spawn / update / get / query / destroy，无动画、无挂载点、无 clip、无事件队列 | dev | `packages/city-game-sdk/src/api/types.ts:77-91` |
| F4-29 | 宿主 code-game 渲染端口**丢弃 GLB 动画且不报错**：只 `GLTFLoader.parseAsync` 取 scene，不读 `gltf.animations`、不建 mixer；宿主内部动画栈（mixer/actions）完整但**仅宿主 Mecha 模式专用** | dev | `apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts:117-133,529-539`；`apps/agent-city/ui/src/render/mecha/glbModels.ts:184-185,208-215` |
| F4-30 | **宿主→游戏的事件投递面不存在**：Runner 窄面全是 Runner↔宿主的数据/遥测（`city.game.run.*` / `code-game.state` / `code-game.timing`）；宿主推给游戏的现行通道**只有 input** | dev | `apps/desktop/src-tauri/src/city_run_window.rs:319-470`；`packages/city-game-sdk/src/host/codeGameHost.ts:355,464-482` |
| F4-31 | **`UiAPIV1` 只有 `setHud(snapshot)`**，注释明示“P0 deliberately does not allow DOM access”；宿主实现限 plain object + 8192 字节上限 + 100 ms 轮询渲染 | dev | `packages/city-game-sdk/src/api/types.ts:130-134`；`src/host/codeGameHost.ts:158,484-486,710`；`apps/agent-city/ui/src/run/useCodeGameRun.ts:276-284` |
| F4-32 | **游戏无法渲染自己的 UI**：Runner 的 React root 是宿主的（`run/main.tsx:4`）；游戏以 blob URL 动态 import 载入同窗，但**只给模块命名空间，不给 DOM 挂载点**；宿主没有“游戏 UI 区域”概念，唯一区域 `.city-run-hud` 是宿主渲染的 key/value 平铺 | dev | `apps/agent-city/ui/src/run/main.tsx:4`；`useCodeGameRun.ts:33,249-274`；`RunnerApp.tsx:74` |
| F4-33 | **多实体合同允许（≤1024）但 Mecha 现在一个实体都生不出来**：manifest 未申请 `entities.write.owned` 且 `maxEntities:1`；`spawn` 五个方法全部要求该权限。渲染侧每实体 `template.clone(true)`，**无实例化**；`query()` 无空间过滤；`update()` 逐个同步 | dev | `packages/city-game-sdk/src/protocol/manifestV2.ts:415-422`；`src/host/codeGameHost.ts:162,646-662`；`src/host/entities.ts:84-86`；`threeRenderPort.ts:458-473` |
| F4-34 | **世界资产面在 Runner 未接线**：正式 Run 只注入 terrain，`openModel()` / `openTerrainTile()` 在正式 Run 中**必然抛 `game_asset_invalid`** | dev | `apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts:156`；`packages/city-game-sdk/src/host/snapshotWorld.ts:95-107` |
| F4-35 | **游戏自带 GLB 链路是通的**：manifest `assets[]` → Runner 读 `asset:<id>` 字节 → 渲染端口预加载 → 实体 clone；Mecha `assets: []`，7 个 GLB 只作数据 | dev | `apps/agent-city/ui/src/run/useCodeGameRun.ts:184-187`；`codeGameRunV2.ts:224-227`；`threeRenderPort.ts:117-133` |
| F4-40 | **`spawn()` 只接受 manifest 里的 `model/glb` 资产**：其它 prefab 抛 `game_asset_invalid`；渲染端口里的盒体兜底（`new THREE.Mesh(geometry, material)`）对游戏不可达。正式 Run 里游戏能渲染的只有 manifest GLB 实体 | dev | `packages/city-game-sdk/src/host/codeGameHost.ts:646-662`；`apps/agent-city/ui/src/game/codeGameHost/threeRenderPort.ts:462` |
| F4-41 | **没有怪兽 GLB**：`apps/agent-city/ui/src/assets/mecha/` 下 7 个 GLB 全是机甲（assault 系列 / gunner / support）；Mecha manifest `assets: []`。切片的两个单位今天都没有可供 `spawn()` 的资产 | dev | `apps/agent-city/ui/src/assets/mecha/`；`games/miami-mecha/game.manifest.json:16` |
| F4-42 | **RUN-03 的支撑面本轮只实现 `vehicle`**：`pedestrian` / `ground-unit` / `landing` 查询显式返回 `unsupported`（RUN-03 C3-02）；机甲属于 `ground-unit`，消费不到 RUN-03 的支撑面 | — | RUN-03 SPEC §5.1 / §6.3 C3-02 |

#### D. 已有验证资产

| # | 事实 | provenance | 位置 |
|---|---|---|---|
| F4-36 | Mecha 验证脚本 **65 个**（48 浏览器 + 17 合成断言）；CI **只跑 8 个合成脚本**（`verify-mecha-tactics` / `city-site` / `doctrine` / `lease` / `invariants` / `controller` / `search-runner` / `layers`） | dev | `.github/workflows/verify.yml:565-572` |
| F4-37 | 48 个浏览器脚本全部用 playwright（取自 `apps/desktop/ui-dev`）驱动 `apps/agent-city/ui` 的 Vite dev server（默认 `http://127.0.0.1:5190`）加合成 fixture，**没有一个引用包的 sealed build**；迁移后驱动入口必须改 | dev | `scripts/verify-{city-,remote-,}mecha-*` |
| F4-38 | `scripts/verify-mecha-layers.ts` 是现成的**依赖方向守卫**（engine↛game/mecha；包内核只准相对 import；controller/ai/matchFromSite 不准引 react/three/engine；HUD 边界） | dev | `scripts/verify-mecha-layers.ts:78-124` |
| F4-39 | 包内测试齐备：`gr04-equivalence` / `manifest` / `assets`（GLB 预算）/ `storage-port` / `preview-shell-host` | 包 | `games/miami-mecha/tests/**` |

### 2.2 由事实得到的缺口

| 缺口 | 结论 |
|---|---|
| G4-01 | **缺正式入口**：manifest 只有 `mecha-preview`，默认导出是立即 finish 的诚实预览壳（F4-01/F4-02） |
| G4-02 | **Battle Site 派生的世界读取面缺失**（本轮最大缺口）：选址算法在 City 侧且依赖引擎私有（F4-18）；SDK 公开面只有**地块级 AABB**（`world.objects`，高度写死 8 m，RUN-02 F-22）与**道路中心线**（RUN-02 F-21）；`CityLayoutSdkViewV1` 提供 anchors + 中心线但**无建筑体量、无路面多边形**（F4-21） |
| G4-03 | **拾取与事件投递缺失**：游戏不知道玩家点了什么（无 Picking 面 + `emit()` 零生产者，F4-22/F4-30） |
| G4-04 | **战术相机缺失**：SDK 只有跟随，没有俯视 / pan / zoom / rotate / focus；`orbit` / `first-person` 在合同里声明，却被端口显式拒绝（F4-24） |
| G4-05 | **游戏自有 UI 无载体**：HUD 是只读平铺 JSON，且连按钮与 `ui.action` 发射点都没有（F4-31/F4-32）；草案里动作 id 的归属自相矛盾（§6.3 / D4-06） |
| G4-06 | **动画 / Timeline 公共面零**，且宿主渲染端口静默丢弃 GLB 动画（F4-28/F4-29） |
| G4-07 | **多实体链路缺原语**：manifest 权限与上限未开、渲染无实例化、`query()` 无空间过滤（F4-33） |
| G4-08 | **世界资产面未接线**（F4-34） |
| G4-09 | **manifest 声明了 `storage.game` 但 Runner 支持集没有它** → 与 Driving 的 `audio.play.assets` 同类陷阱：正式入口一加就会被 `game_permission_unsupported` 在确认框前拒绝（F4-01） |
| G4-10 | **CI 与真机回归缺位**：48 个浏览器脚本不在 CI；没有一个跑包的 sealed build（F4-36/F4-37） |
| G4-11 | **切片缺可渲染资产**（v0.2 新增）：机甲与怪兽都必须以 manifest GLB 实体出现（F4-40 / F4-41）；§5.4 路 A 与 §0.3“最简几何”在现有边界下不可实现，且与 F4-10“GLB 为按需资产”需要对账 |
| G4-12 | **对 RUN-03 的依赖是文件级而非语义级**（v0.2 新增）：切片用到的都是 RUN-02 已有能力（§5.1），不消费 RUN-03 支撑面（F4-42）；实际耦合在 `types.ts` / `codeGameHost.ts` / `threeRenderPort.ts` / `city_run_window.rs` 四个共享文件 |

### 2.3 本次未完成的审计

- 未运行任何构建 / 测试 / 真机；全部结论为**静态代码阅读**。
- `render/mecha/` 35 文件只做了行数与 three 依赖统计，**未逐文件审计内部依赖**。
- `packages/agent-vitals-city-sdk` 未逐文件通读，只确认 `contracts.ts` 的 `WorldQueryV1` / `WorldAssetV1` 与 `layoutAdapter.ts`。
- 引擎侧 `engine/surface/collisionIndex.ts` 与 SDK `surface/collisionIndex.ts` 是否完全同源未核对（RUN-03 W3-A 会处理）。
- **v0.2 复核范围**：F4-01…F4-42 的位置列已对 `7291eb1b` 重核（静态阅读，未运行构建 / 测试 / 真机）。未重核：F4-06 的分段断言、F4-09 的“不含 3D/材质/坐标”、F4-21 的“已被 mini-game 消费”、F4-26 的“`surface.read` 无任何面消费”，以及对 RUN-02 内部编号（F-xx）的引用。

---

## 3. 目标架构与四层数据结构

### 3.1 四层（权威归属）

| 数据层 | 职责 | 权威归属 |
|---|---|---|
| World Snapshot | 城市建筑、地形、道路、资产 | Host |
| Battle Site | 战场范围、坐标转换、环境映射 | **游戏派生**（Host 提供读取面） |
| Battle State | 棋盘、机甲、怪兽、HP、回合 | Mecha（包内规则内核） |
| Battle Presentation | 模型、动画、攻击特效、HUD | 表现层（切片期在包内最简实现） |

示意图：城市是三维世界，棋盘是游戏对局部世界的逻辑投影。**不需要把整个 City 改造成棋盘，也不需要让 CityEngine 理解战棋规则。**

### 3.2 Battle Site 生成流程（切片版）

```text
冻结 City 世界（RUN-02A 已有）
  → 读取地形高度 / 道路 / 建筑体量（**缺口：宿主读取面未裁定**）
  → 选择战斗区域（用户选择或怪兽事件指定）
  → 生成 Battle Site（划分格子、计算高度、映射障碍物）
  → 创建 Mecha Match（部署机甲、怪兽、任务与战斗规则）
  → 运行战斗（规则计算与三维表现分离）
  → 结束战斗（清理临时实体，返回 City）
```

**复用既有契约，不新建战场数据协议**：`CityMechaSite`（F4-07）、`matchFromSite`（F4-08）、`presentationSnapshot`（F4-09）已在包内且被 GR-04 钉死。

### 3.3 目标分层（与 RUN-03 一致）

```text
内容层 · 独立游戏包
  Flight          飞行规则、穿环、任务
  Driving         驾驶规则、车辆、比赛
  Mecha           棋盘规则、回合系统、战斗结算、敌人 AI、技能、任务目标、战斗 HUD
  Tower Defense   波次、经济、攻防        ← 未来

City Game SDK
  World  Physics  Camera  Input  Clock  Entity  HUD  Storage
  Navigation（RUN-03）  Sliding（RUN-03）
  Picking（RUN-04）    Tactical Camera（RUN-04）    HUD Actions（RUN-04）
  Spatial Entity Query（RUN-04）

Living World Engine
  Scene Graph  Asset Runtime  Terrain  Collision  Motion  Render

Native Host
  授权 · 世界快照 · 生命周期 · 可信结算 · 资源隔离
```

**核心原则不变**：Game 负责玩法，SDK 提供能力，Engine 负责世界，Host 负责可信状态。

---

## 4. 能力演进矩阵：公共能力 vs 游戏专属

| 能力 | Flight | Driving | Mecha | 归属裁定 |
|---|---|---|---|---|
| 冻结世界快照 | ✓ | ✓ | ✓ | 公共（Host） |
| 实体管理 | ✓ | ✓ | ✓ | 公共（SDK） |
| 三维碰撞 | ✓ | ✓ | ✓ | 公共（SDK） |
| 地形采样 | ✓ | ✓ | ✓ | 公共（SDK） |
| Navigation 支撑面 | | ✓ | （RUN-03 本轮只实现 `vehicle`，`ground-unit` 待实现，F4-42） | 公共（RUN-03） |
| 载具控制 | ✓ | ✓ | | 载具专属 |
| 追尾相机 | ✓ | ✓ | | 载具专属内核 |
| **战术俯视相机** | | | ✓ | **公共（RUN-04 新增）** |
| **实体拾取与选择** | | | ✓ | **公共（RUN-04 新增）** |
| **网格与空间查询** | | | ✓ | **公共工具（坐标/占位/邻接）+ 游戏规则（棋盘尺寸/行动点/射程）** |
| **骨骼与动作动画** | | | ✓ | **公共面延后；切片期用最简程序化插值** |
| **多实体行为调度** | | | ✓ | 游戏专属（规则 + AI） |
| **特效与事件系统** | | | ✓ | **公共演出面延后；切片期用最小事件→表现映射** |

**网格的切分原则**（沿用提案）：公共面只给**坐标换算、地形高度、区域与障碍查询、射线/空间检测**；**棋盘尺寸、行动点消耗、移动距离、攻击范围、技能影响范围、威胁预测**留在 Mecha。**不要把整个 `board.ts` 搬进引擎。**

---

## 5. 复用裁决与最小新增公共能力

### 5.1 直接复用（零新增）

| 能力 | 来源 | 状态 |
|---|---|---|
| 冻结世界 + 资产下发 | RUN-02A | ✅ |
| `physics` 米制碰撞面 | RUN-02 W-C | ✅（Mecha 切片只需基础查询） |
| `camera` 跟随与归还 | RUN-02 W-D | ✅（切片期若只需固定俯视则不依赖） |
| 语义输入 / `activeRunMs` | RUN-02 W-F | ✅（回合制对键盘依赖低，但计时仍用运行钟） |
| `world` 快照 + 地形采样 | RUN-02 W-B | ✅ |
| Mecha 规则内核（board / combat / rules / deployment / AI / 回合机 / 回放 / storage port） | 包内 | ✅ GR-04 钉死（F4-05/F4-06） |
| `CityMechaSite` / `matchFromSite` / `presentationSnapshot` | 包内 | ✅ |
| `code-game.state` 结局窄面 | RUN-02 W-G 身份面 | ✅ |
| `CityLayoutSdkViewV1`（部分） | `city-sdk/layout-adapter` | ⚠️ 只够 anchors + 中心线，不够建筑体量/路面（F4-21 / G4-02） |

### 5.2 本轮新增的公共能力（只做 4 条，最窄形态）

| # | 能力 | 最小形状 | 理由 |
|---|---|---|---|
| **W4-P1** | **Picking** | `pick(input): PickResultV1`，`PickResultV1 = { entityId?, worldPosition, surfaceId?, kind }`；宿主把指针结果经 `entity.clicked` / 新增 `pick` 事件投递给游戏 | 游戏必须知道点了什么；宿主内部 raycast 已成熟，只是没开口子（F4-22/F4-23）。**v0.2：`emit()` 挂点存在但零生产者，这条投递链本身是新增能力，且草案合同有缺口（§6.1）** |
| **W4-P2** | **战术相机（最小形态）** | `camera.setTactical({ centerMeters, radiusMeters, pitchRadians? })` —— **只做俯视 + 中心 + 范围**，不做 pan/zoom/rotate 全套 | 战棋 MVP 只需要“看得见整块棋盘”；宿主 `setOrbitView` 有可参考实现（F4-24/F4-25）。**v0.2：端口对非 chase 模式是显式拒绝（F4-24），战术视角不能借 `follow` 的 `mode` 表达，必须是独立的新面或新方法** |
| **W4-P3** | **HUD 交互动作** | `ui.setActions([{ id, label, enabled? }])` + 宿主把点击转成 `ui.action` 事件（现成挂点：`emit()`） | 回合指令必须有按钮可点；现在 HUD 连按钮都没有（F4-30/F4-31）。**v0.2：动作 id 的归属与 §6.3 自相矛盾（D4-06）** |
| **W4-P4** | **实体空间查询** | `entities.query({ prefabId?, withinMeters?: {center, radius} })` —— **只加范围过滤**，不加格子语义 | 战棋每帧要算邻近与射程；现在只能全量拉取（F4-33） |

### 5.3 本轮**不做**的公共能力（延后及其理由）

| 能力 | 延后理由 |
|---|---|
| 骨骼动画 / Timeline / 特效节拍 | 切片用最简程序化插值；宿主渲染端口当前**静默丢弃 GLB 动画**（F4-29），补这条要先改渲染端口语义 |
| 战术网格公共语义 | 格子是玩法（棋盘尺寸/行动点/射程）；公共面只提供坐标与地形的换算基础 |
| 世界资产面接线（`openModel` / `openTerrainTile`） | Runner 只注入 terrain（F4-34）；v0.1 写“切片可用最简程序化几何，不需要模型资产”。**v0.2：切片的每个单位仍必须是 manifest `model/glb` 实体（F4-40），所以仍需要代理资产，见 G4-11** |
| 多实体批处理 / 实例化渲染 | 切片只 2 个单位；量级问题在迁移真实 Mecha 时才出现 |
| 声明式机甲 / 技能配置 | 需前三个游戏的共同需求 |

### 5.4 演出面的两条路（待裁定）

- **路 A（切片推荐）**：包内自绘 —— 游戏包自带 `three` 依赖，自己渲染棋盘与单位，消费 `presentationSnapshot`；宿主只提供世界坐标与相机。**优点**：不碰宿主渲染端口；**缺点**：与 City 场景视觉不统一，且要走一次“游戏自绘 vs 宿主渲染”的路线决策。
- **路 B**：宿主渲染端口支持动画与网格高亮 —— 需要扩 `threeRenderPort.ts`（读 `gltf.animations`、建 mixer、暴露 clip 与时间线），并新增公共演出面。**优点**：视觉统一；**缺点**：改动面大，直接把 RUN-04 变成基础设施建设。

**建议**：切片走路 A 的**最简形态**（纯色几何体 + 位置插值），把路 B 留给“切片验证通过后”的阶段。

**v0.2 代码复核**：路 A 按原文不可实现——包的依赖边界写明不 import three.js（F4-03 / F4-04），游戏没有 DOM 挂载点（F4-32），`spawn()` 又只接受 manifest 的 `model/glb`（F4-40）。在正式 Runner 里，切片的单位只能是 manifest GLB 实体。可行形态有两条，待 D4-02 选定：

- **A′（不新增公共能力）**：把机甲与怪兽的代理网格导出成小 GLB，放进 manifest `assets[]`，用 `entities.update()` 做位置插值（Flight 的 `plane.glb` 1.4 KB 是先例）。代价：sealed 产物变大，须与 F4-10 的“GLB 为安装期按需资产、不上调预览预算”及钉死它的 `assets` 测试对账，并补一个怪兽代理（F4-41）。
- **B′（新增一条公共能力）**：宿主支持图元 prefab。代价：与 §0.3“只做 4 条”冲突。

---

## 6. 合同草案

### 6.1 Picking

```ts
export interface PickResultV1 {
  /** 命中的实体身份；未命中已登记实体时为空。 */
  readonly entityId?: EntityIdV1;
  /** 命中点的世界坐标（米）。 */
  readonly worldPosition: Vec3V1;
  /** 命中点所在支撑面 / 区域 ID；宿主无支撑面时为空。 */
  readonly surfaceId?: string;
  /** 命中类别，供游戏决定行为（实体 / 地面 / 障碍）。 */
  readonly kind: "entity" | "ground" | "obstacle";
}

export interface PickingAPIV1 {
  /** 单点拾取：把屏幕坐标换算为世界拾取。 */
  pick(input: Readonly<{ screenX: number; screenY: number }>): PickResultV1;
}
```

**投递**：宿主在指针抬起时经 `emit()` 投递（新增事件类型 `pick`，或复用 `entity.clicked` + `ui.action`）。**游戏不能自己读 DOM**（同 `UiAPIV1` 的 P0 纪律）。

**v0.2 复核**：① `pick()` 是拉取式，但 I4-04 规定游戏不读 DOM——屏幕坐标只能来自宿主推来的指针事件，而那次事件本身就可以带拾取结果，拉取接口的输入来源需要定义；② `PickResultV1` 没有未命中态（指到天空时返回什么）；③ `emit()` 是现成挂点但全仓零生产者（F4-22），宿主到游戏的事件投递链今天不存在——Picking 与 HUD 动作都压在它上面，这实际是第 5 条新增能力。

### 6.2 战术相机（最小形态）

```ts
export interface TacticalCameraV1 {
  /** 俯视整块战场：中心点（米）、可视半径（米）、俯角（弧度，可选）。 */
  setTactical(view: Readonly<{ centerMeters: Vec3V1; radiusMeters: number; pitchRadians?: number }>): void;
  /** 回到跟随或交还宿主。 */
  release(): void;
}
```

**约束**：宿主拥有相机（沿用 RUN-02 I-5）；`setTactical` 只表达“看这块区域”，**不做自由接管**；每次调用过 `camera.control` 权限门。

### 6.3 HUD 交互动作

```ts
export interface UiActionV1 {
  readonly id: string;
  readonly label: string;
  readonly enabled?: boolean;
}

export interface UiAPIV1 {
  /** 既有：宿主渲染的 HUD 快照（只读平铺）。 */
  setHud(snapshot: Readonly<Record<string, unknown>>): void;
  /** 新增：声明可点击动作；宿主渲染为按钮，点击经 `ui.action` 事件回投。 */
  setActions(actions: readonly UiActionV1[]): void;
}
```

**约束**：动作 id 来自游戏声明的**固定词表**（沿用 RUN-02 §5.3 的语义动作纪律：宿主拥有词表，游戏只能用已定义动作）；**不开放任意 DOM / HTML / 脚本**。

**v0.2 复核**：上面的约束与本节接口、§5.2 W4-P3 互相矛盾——那两处让游戏声明 `[{ id, label }]`，这里又要求 id 来自宿主拥有的词表。回合指令的 id 是玩法专属，宿主无法预置。待 D4-06 复议。

### 6.4 实体空间查询

```ts
export interface EntityQueryV1 {
  readonly prefabId?: string;
  /** 范围过滤：中心（米）+ 半径（米）。 */
  readonly withinMeters?: Readonly<{ center: Vec3V1; radius: number }>;
}
```

**约束**：只加范围过滤，**不加格子语义**；范围查询在宿主侧做有界过滤，返回上限受 `limits.maxEntities` 约束。

### 6.5 切片期的 Battle Site 读取面（**待裁定**）

候选：

- **候选 A**：扩展 `WorldAPIV2`，加建筑体量（真实高度 / 包围盒）与路面多边形的**有界**查询。
- **候选 B**：复用并扩展 `CityLayoutSdkViewV1` 的可序列化形态，作为 Battle Site 派生的输入快照。
- **候选 C**：宿主在启动时注入一份**已派生的 Battle Site 候选**（如 3~5 个窗口），游戏只做选择。

**建议 C**：切片期只需要“这块区域能不能当战场”的判断，由宿主做更省事，也避免把全城建筑体量暴露给游戏；代价是 Battle Site 的可变性受限（怪兽事件指定战场需另议）。

---

## 7. 工作包

| # | 工作包 | 内容 | 优先级 | 本轮 |
|---|---|---|---|---|
| **W4-A** | Battle Site 与冻结世界绑定 | Battle Site 派生（读取面裁定后）+ 棋盘生成 | P0 | ✅ 切片 |
| **W4-B** | Mecha 正式入口 `mecha-run` | 具名导出 + manifest 条目 + **移除未实现权限 `storage.game`** + `maxEntities` 与 `entities.write.owned` 调整；**切片单位的代理资产进 manifest `assets[]`**（形态待 D4-02，F4-40 / F4-41） | P0 | ✅ 切片 |
| **W4-C** | 公共 Picking 与输入交互 | Picking 面 + 宿主投递链 + 格子身份传递 | P0 | ✅ 切片 |
| **W4-D** | 战术相机 | `setTactical` 最小形态 + 宿主实现 | P0 | ✅ 切片 |
| **W4-E** | 实体模型与资产迁移 | GLB 装配 / 模型工厂 / 骨骼 | P0 | ❌ 延后（切片用代理资产，形态待 D4-02） |
| **W4-F** | 战斗 UI 独立化 | HUD 组件迁包 + 宿主容器协议 | P0 | ⚠️ 切片只做 `setActions` + 最简 HUD |
| **W4-G** | 战斗动画与 Timeline 适配 | 演出事件 → 动画 / 特效 / 镜头 | P0 | ⚠️ 切片只做事件 → 位置插值 |
| **W4-H** | Host 结算与生命周期 | 结局窄面 + 降级判定 + 释放 | P0 | ✅ 切片（复用 RUN-02 已有） |
| **W4-I** | 回放与存档 | `storage.game` 宿主实现 + stateKeys 搬运 | P1 | ❌ 独立立项 |
| **W4-J** | 声明式机甲与技能配置 | Agent 生成机甲配置 | P1 | ❌ 延后 |
| **W4-K** | 联机与远程战斗 | 远程口子 | P2 | ❌ 另立 RFC（迁移 SPEC R1） |
| **W4-L** | 战斗结果影响持久城市 | 城市破坏 | P2 | ❌ 延后 |

**W4-P1…W4-P4**（§5.2 的四条公共能力）并入 W4-C / W4-D / W4-F / W4-G 的切片实现。

---

## 8. 路线与工期

| 阶段 | 内容 | 估算 |
|---|---|---|
| **RUN-04.0 · 前置** | RUN-03 合入并稳定（口径待 D4-12）；裁定 Battle Site 读取面、最小公共能力与 D4-02 / D4-06；锁 baseline | 前置 |
| **RUN-04.1 · 公共能力最小集** | Picking + 战术相机 + HUD Actions + 实体范围查询 | 3–4 天 |
| **RUN-04.2 · Battle Site 与入口** | 读取面接线、棋盘派生、`mecha-run` 入口、manifest 修正 | 2–3 天 |
| **RUN-04.3 · 切片玩法** | 部署 → 点选 → 移动 → 攻击 → 敌方回合 → 胜负判定 → 结算 | 2–3 天 |
| **RUN-04.4 · 真机验收** | MVP 11 项 + Flight / Driving / City 侧 Mecha 回归 | 1–2 天 |
| **RUN-04.5 · 收口** | 依赖守卫（包内不得引 apps/*）、契约固化、sealed 重生成、文档 | 0.5–1 天 |

**预计 9–13 个有效开发日**（收窄后；沿自 v0.1，未含代理资产的制作与 D4-02 的裁定影响）。不包含 RUN-04.0 前置，也不含全量迁移 City 侧表现层（W4-E/F/G 的完整版）。

---

## 9. MVP Release Gate（11 项 + 4 项硬项）

| # | 项 | 口径 |
|---|---|---|
| 1 | 在真实 City 中选择一块战斗区域 | 用户选择或事件指定 |
| 2 | 从冻结世界生成战术棋盘 | 棋盘与真实世界同源（世界身份绑定） |
| 3 | 生成一台己方机甲与一只敌方怪兽 | 实体经 `entities.write.owned` 申请，prefab 须是 manifest `model/glb` 资产（F4-40 / F4-41） |
| 4 | 鼠标选择机甲和目标格子 | 经 Picking 面，不读 DOM |
| 5 | 执行移动、攻击、结束回合 | 回合指令经 HUD 动作 |
| 6 | 敌方 AI 执行回合 | 包内 AI 不变 |
| 7 | 播放移动及攻击动画 | **切片口径：最简程序化插值**（实体位置插值），不算骨骼动画接入；所用代理资产的形态待 D4-02 |
| 8 | 完成胜利或失败判定 | 规则层判定，**不依赖动画播完** |
| 9 | Host 接受并持久记录结局 | `code-game.state` 窄面 + 世界指纹 |
| 10 | 退出后 City 状态不被修改 | 临时实体全部销毁、相机归还 |
| 11 | Flight、Driving 与既有 Mecha 回归通过 | 含 City 侧 Mecha 模式 |
| **H1** | **权限门正确** | manifest 权限 ⊆ Runner 支持集；`storage.game` 已移除，越权仍在确认框前被拒 |
| **H2** | **GR-04 不破** | 包内 digest 基线 `1875baab…` 全绿 |
| **H3** | **世界身份绑定** | Battle Site 的世界指纹与冻结世界一致；不一致即显式拒绝 |
| **H4** | **包不反向依赖宿主** | `verify-mecha-layers.ts` 增“包内不得引 apps/*”守卫并全绿 |

**本轮不要求**：完整联机、多种怪兽、复杂技能组合、高级骨骼动画、完整战斗回放、持久化城市破坏。

---

## 10. 不变量

| # | 不变量 |
|---|---|
| I4-01 | **规则与表现分离**：伤害 / 胜负由规则层判定；表现层只消费确定性事件；**动画不参与胜负判定** |
| I4-02 | **既有 Mecha 行为不退化**：City 侧既有 Mecha 模式与 GR-04 digest 基线不破 |
| I4-03 | **玩法规则不入 SDK**：棋盘尺寸、行动点、射程、威胁预测、技能效果留在包内 |
| I4-04 | **游戏不读 DOM**：拾取经 Picking 面，交互经 HUD 动作事件 |
| I4-05 | **相机由 Host 拥有**：游戏只请求战术视角，不接管相机；Run 结束必然归还 |
| I4-06 | **不可用即显式**：Picking / 相机 / 存储 / 资产面不可用时显式不可用，不静默降级 |
| I4-07 | **权限先实现后放开**：本轮不声明未实现权限（`storage.game` 移除） |
| I4-08 | **世界身份绑定**：Battle Site / 支撑面 / 实体集必须与冻结世界同 revision |
| I4-09 | **包不反向依赖宿主**：包内不得 import `apps/*`、宿主私有模块；由 `verify-mecha-layers.ts` 守卫 |
| I4-10 | **多实体预算显式**：实体上限由 manifest 决定；超限显式失败，不静默丢弃 |
| I4-11 | **远程对战留在宿主**：本轮不开放远程口子（迁移 SPEC R1） |
| I4-12 | **双轨期不双入口**：City 侧入口与包入口不得同时对玩家可见（迁移 SPEC R6） |

---

## 11. 决策点（待评审裁定）

> v0.2：D4-02 / D4-05 / D4-06 的原建议与代码现状冲突或自相矛盾，已在“建议”列标出；D4-12 / D4-13 为 v0.2 新增。均未裁定。

| # | 决策 | 建议 | 理由与代价 |
|---|---|---|---|
| D4-01 | **本轮范围** | **垂直切片**（不搬 City 侧约 85 个实现文件） | 沿用 RUN-03 的 keep-narrow；代价：City 侧与包内并存一段时间（R6 双轨期） |
| D4-02 | **演出路线** | 切片走**包内自绘最简几何 + 位置插值**；宿主渲染端口的动画支持延后。**v0.2：原文不可实现**（F4-03 / F4-32 / F4-40）。需在两条可行形态里选定：**A′** 小代理 GLB 进 manifest `assets[]`，用 `entities.update()` 做位置插值；**B′** 宿主图元 prefab（见 §5.4） | 不碰宿主渲染端口；代价：视觉不统一。A′ 还要与 F4-10 对账并补怪兽代理（F4-41）；B′ 是第 5 条公共能力，与 §0.3 冲突 |
| D4-03 | **Battle Site 读取面** | 切片用**候选 C**（宿主注入已派生的战场候选）；建筑体量 / 路面查询延后 | 省事且不暴露全城几何；代价：战场可变性受限 |
| D4-04 | **战术相机形态** | 只做 `setTactical(center, radius, pitch)`；不做 pan/zoom/rotate | MVP 只需要看得见整块棋盘 |
| D4-05 | **Picking 投递方式** | 宿主经 `emit()` 投 `pick` 事件；不新增 Runner 窄面。**v0.2：以投递事件为准**——草案里的拉取式 `pick(screenX, screenY)` 需要游戏自己拿屏幕坐标，与 I4-04 冲突 | `emit()` 挂点现成但零生产者，整条投递链要新建；代价：事件类型需扩展 |
| D4-06 | **HUD 交互形态** | `setActions` + `ui.action` 事件。**v0.2：原文与 §5.2 W4-P3 矛盾**；起草建议改为“动作 id 由游戏定义，宿主只限制形状、数量与长度”（与 `setHud` 快照的纪律一致） | 不开放任意 DOM；原方案的代价是宿主词表要随玩法增长，而玩法专属 id 宿主无法预置 |
| D4-07 | **实体上限** | 切片 `maxEntities` 取 8~16（2 单位 + 表现辅助），按需而非照搬 | 战棋几十单位是后续问题 |
| D4-08 | **`storage.game`** | 切片期**从 manifest 移除**；W4-I 独立立项 | 与 Driving 的 audio 同类陷阱：移除未实现权限比扩大授权合理 |
| D4-09 | **City 侧既有 Mecha** | 保持不动（双轨期），不迁移、不删除 | 迁移 SPEC R6；切片验证前不得动 |
| D4-10 | **CI 覆盖** | 切片的关键路径（入口、拾取、回合、结算）**补进 CI** | 现状 48 个浏览器脚本全不在 CI |
| D4-11 | **声明式机甲** | 延后，待三个游戏的共同需求 | 先验证真实共同需求再抽象 |
| D4-12 | **对 RUN-03 的依赖口径**（v0.2 新增） | GATE-4-A 改写为“RUN-03 已合入，或两边改动的合同文件不冲突” | 切片不消费 RUN-03 的支撑面（F4-42）；实际耦合在 `types.ts` / `codeGameHost.ts` / `threeRenderPort.ts` / `city_run_window.rs`。按语义依赖写会把 RUN-04 不必要地串行化 |
| D4-13 | **切片单位的可渲染资产**（v0.2 新增，D4-02 的一部分） | 若选 A′：为机甲与怪兽各导出一个代理 GLB，并在 `assets` 测试里为切片登记 | 仓库没有怪兽 GLB（F4-41）；F4-10 的“GLB 为安装期按需资产”与钉死它的测试需要对账 |

---

### 11.1 裁定记录（2026-12-12）

| # | 裁定 | 备注 |
|---|---|---|
| D4-01 | 按建议：**垂直切片**（不搬约 85 个 City 侧实现文件） | |
| D4-02 | **A′**：代理 GLB 进 manifest `assets[]` + `entities.update()` 位置插值 | 连带 D4-13（机甲/怪兽各导一个代理 GLB 并在 assets 测试登记） |
| D4-03 | **候选 C：宿主注入已派生的战场候选**；派生源 = **冻结城市的街廓地块**（`layout.blocks[].parcels`），不是 scene overlay、不是会话楼；建筑体量/路面查询延后 | **已裁定（2026-12-13）**，此前为暂定；GATE-4-B 据此关闭。裁定依据见 §16.6：冻结 scene overlay 不带城市建筑（Scene V2 只有 model / collider / anchor，官方工厂目录只有飞机）；会话楼则是 agent-vitals 会话数据的可视化，`isolatedDraft` 是刻意的隔离——把会话投影送进 Runner 既越界隐私又混淆「数据可视化城市」与「玩家城市」 |
| D4-04 | 按建议：只做 `setTactical(center, radius, pitch)` | |
| D4-05 | 按建议：宿主经 `emit()` 投递 pick 事件，不新增 Runner 窄面 | |
| D4-06 | 按建议：动作 id 由游戏定义，宿主只限形状/数量/长度 | |
| D4-07 | 按建议：切片 `maxEntities` 8～16 | |
| D4-08 | 按建议：切片 manifest 移除 `storage.game`，W4-I 独立立项 | |
| D4-09 | 按建议：City 侧既有 Mecha 双轨不动 | |
| D4-10 | 按建议：切片关键路径（入口/拾取/回合/结算）补进 CI | |
| D4-11 | 按建议：声明式机甲延后 | |
| D4-12 | **改写口径**：RUN-03 已合入，或两边改动合同文件不冲突 | 事实依据：`merge-tree` 干跑 dev × feat/run03-driving = **0 冲突**；run03 对 `threeRenderPort` 的 76 行 diff 纯属未同步相机修复（`e7ee819b`），例行 dev 同步即消解。**合入后更正（2026-12-12，§15.10）**：该干跑做于 dev 尚无 RUN-04 改动之时；RUN-04 合入后同一干跑冲突 9 个文件 / 17 处，「例行同步即消解」不再成立，`feat/run03-driving` 需人工解决冲突后才能开 PR |
| D4-13 | 按建议：机甲/怪兽各导出代理 GLB 并登记 | 随 D4-02 = A′ |

裁定方式：评审人确认 D4-02 = A′、D4-12 = 改写、其余按建议；D4-03 当时未逐项确认，按 SPEC 建议暂定候选 C，**已于 2026-12-13 正式裁定**（派生源为冻结城市街廓地块，见本表 D4-03 行与 §16.6）。GATE-4-D 的 baseline 前置（`7291eb1b` 进入 dev）已由 PR #82 合入（`dev@f7d86d49`）满足。

---

## 12. 已知缺口与后续队列

| 项 | 内容 | 归属 |
|---|---|---|
| 全量迁移 City 侧 Mecha 表现层 | 133 文件中的约 85 个真实实现 + 35 个渲染文件 + 21 个 HUD 组件 | 迁移 SPEC PR-05 的后续切片 |
| 切片单位的可渲染资产 | 机甲 / 怪兽的代理 GLB，或宿主图元 prefab | W4-B / D4-02 / D4-13（G4-11） |
| GLB 骨骼动画与 IK | `render/mecha/animation.ts` 的 mixer / clip / IK 栈对外开放 | W4-E / W4-G |
| 公共演出面（Timeline / 特效节拍） | 事件 → 动作 / 特效 / 镜头的时间线 | 延后（D4-02） |
| 战术网格公共语义 | 格子坐标 / 占位 / 邻接 / LOS / 寻路 | 延后；公共工具与玩法规则分层 |
| 世界资产面接线 | `openModel` / `openTerrainTile` 的 provider 注入 | 宿主面（RUN-02 遗留） |
| `storage.game` 宿主实现 | 作用域语义 + stateKeys（`mecha-replays:v1` 等）一次性搬运 | W4-I（迁移 SPEC R5） |
| 多实体实例化渲染 | 每实体 `clone(true)` 的 draw call / 显存预算 | 迁移真实 Mecha 时评估 |
| 远程对战外置口子 | `mecha:v4` remote session | 另立 RFC（迁移 SPEC R1） |
| 声明式机甲 / 技能配置 | Agent 生成机甲与技能 | 延后（D4-11） |

---

## 13. 风险

| # | 风险 | 应对 |
|---|---|---|
| R4-01 | **范围再次膨胀**（12 个工作包里 8 个 P0 = 全量迁移） | D4-01 切片边界 + I4-12；City 侧双轨期不动 |
| R4-02 | **Battle Site 读取面无解** → 切片做不出来 | GATE-4-B 前置裁定；候选 C 兜底 |
| R4-03 | **权限门拦截**（`storage.game` 等未实现权限） | H1；切片 manifest 只声明已实现权限 |
| R4-04 | **拾取与事件投递缺面** → 交互做不出来 | W4-P1 + D4-05；宿主内部 raycast 已成熟，只缺开口子 |
| R4-05 | **演出投入吞掉全部工期** | D4-02 走最简插值；不碰宿主渲染端口 |
| R4-06 | **规则控制器引 3D 表现类型**的旧耦合被复制进包 | I4-03 + `verify-mecha-layers.ts` 增守卫 |
| R4-07 | **双入口并存**（City 侧 + 包） | I4-12；入口开关单一来源 |
| R4-08 | **回归缺位**（48 个浏览器脚本不在 CI） | D4-10 切片关键路径进 CI |
| R4-09 | **GR-04 基线被改坏** | H2；规则内核不动，表现层另开 |
| R4-10 | 与用户工作树中的未提交改动冲突 | 实施前重新比较 HEAD；不把未提交改动混入 PR |
| R4-11 | **切片没有可渲染的单位**：`spawn()` 只收 GLB，仓库无怪兽模型 | D4-02 / D4-13；W4-B 把代理资产列为交付物（G4-11） |
| R4-12 | **事实随分支漂移**：`7291eb1b` 尚未进入 dev，F4-24 这类行曾因此过时 | GATE-4-D 锁 baseline 后再核一遍 §2.1 |

---

## 14. 验收状态与下一步

> v0.2 为事实修订版；v0.4 起本节反映实现后的状态（明细见 §15）。

- 已完成（规格）：对 `feat/run02-closeout@7291eb1b` 与 `dev@1420bf6c` 的**静态**核验（§2.1，42 条带位置的事实 + provenance；v0.1 的 39 条已逐条复核）、缺口推导（§2.2，12 条）、四层数据架构（§3.1）、能力演进与归属裁定（§4）、最小新增公共能力（§5.2）、合同草案（§6）、工作包与路线（§7/§8）、MVP Gate（§9）、不变量（§10）、决策点（§11）、风险（§13）。
- 已完成（实现，§15）：RUN-04.1 四条公共能力及其宿主接线；RUN-04.2 战场通道与 `mecha-run` 入口；RUN-04.3 交互玩法（选战场 → 点选 → 移动 / 攻击 → 敌方回合 → 规则层判定 → 结算）；收口的一部分（H4 层守卫、CI 接线、封存与注册表）。硬门 H1（权限）、H2（GR-04 digest 未动）、H3（世界身份绑定，SDK 在 `prepare()` 核验）、H4（包不反向依赖宿主）在自动化层面成立。
- **已合入（2026-12-12）**：PR #84 以合并提交 `70713a1e` 进入 `dev`。合并结果与 CI 测过的头 `d9a7bd5b` 逐字节相同，`dev@70713a1e` 上的 Verify 通过（§15.10）。合入的是「切片已实现、**未做真机验收**」的状态；预置选择未改，桌面包里没有 Mecha，玩家侧没有任何可见变化。
- **未完成**：§2.3 列出的审计；**真机验收（RUN-04.4，MVP 1～11 尚无任何真机证据）**；I4-12 的入口单一来源机制（§15.9）。
- **下一步**：① 裁决 §15.9 的三项（I4-12、预置选择、真机验收路径）；② 按裁决做 RUN-04.4 真机验收并把证据入账；③ `feat/run03-driving` 同步 dev——RUN-04 合入后需人工解决 9 个文件的冲突（§15.10），不再是例行同步；④ D4-03 已裁定（§11.1 / §16.6），PR #91 待合入；合入后 RUN-04.4 真机验收需重跑。
- **发布定位**：RUN-04 **不阻塞首次 Alpha 发布**；产品发布主线仍是 RUN-02 → W00 → W06 / COMM-02 → Alpha。

---

## 15. 切片实现记录（2026-12-12）

> 实现方式：子代理按文件所有权分任务实现（互不重叠、不提交），集成者统一审核、修复、跑检查后分组提交。本节如实记录，**包括对已推送的前序提交的更正**。分支 `feat/run04-mecha`（PR #84），基线 `dev@f7d86d49`；**已合入 `dev`**（合并提交 `70713a1e`，2026-12-12，见 §15.10）。

### 15.1 对前序提交的更正（`6bd8271a` / `bf961e86`）

`bf961e86`（RUN-04.2）提交时单元测试全绿，但提交前**没有跑 UI 类型检查，也没有在真实宿主上驱动过入口**。复核确认 3 个运行时缺陷和 1 个测试回归，均已修复：

| # | 缺陷 | 根因 | 测试为什么没发现 | 修复 |
|---|---|---|---|---|
| C-1 | 战场候选恒为空，入口恒报 `mecha_battle_site_missing` | `mechaBattleSites.ts` 把 `{}` 传进 `siteFightShapesAsync` 的 `roads` 形参，`options` 落空，读 `options.signal` 必抛 TypeError，又被 `.catch(() => [])` 吞成「没有候选」 | 派生函数没有任何测试；UI 类型检查本可发现（`TS2740`），但没跑 | 传真实路网 `layout.roadEdges`；派生失败显式终止 Run（`mecha_battle_site_derivation_failed:<原因>`，原因同时入宿主日志），不再降级；补「真实调用选址管线」的回归测试 |
| C-2 | 「战场缺席 / 无效」的显式失败码在真实宿主上拿不到 | `run.ts` 在 `setup()` 里直接 `context.finish()`；宿主在 `preparing` 态拒绝 `finish` | 测试用 fake context，不实现状态门 | setup 期失败先记账，由 `onStart` 兑现；补真实 `CodeGameHostV2` 上的测试 |
| C-3 | 对局第 1 回合即 `mecha_plan_fault:not player_plan` | 旧骨架在 `enemy_prepare` 相位用空计划调 `playTurn`，内核只接受 `player_plan` 的计划 | 测试只断言 `outcome === "failure"`，分辨不了「内核故障」与「规则判负」 | 开局用内核的 `prepareEnemy` 推进；测试断言具体原因码 |
| C-4 | `apps/agent-city/ui/tests/mecha-asset-budget.test.ts` 变红 | 两个代理 GLB 被加进 R4 的正式模型清单（长度 7 → 9，总量被改） | UI 包没有 `test` 脚本，该测试不在 CI | 代理资产单列为 `MIAMI_MECHA_PROXY_ASSETS_V1`，R4 清单与结论恢复原样；新增「代理清单 == manifest `assets[]` == 包内文件字节」测试 |

另有几处当时的表述与事实不符，一并更正：

- **H3（世界身份绑定）在 `bf961e86` 里没有任何校验**：候选不带世界指纹，也没有与冻结世界的比对。现状见 §15.3。
- **`6bd8271a` 的拾取分类不完整**：引擎把一切「非 run 实体」的命中都报成 `ground`，从不发 `obstacle`——点到挡在相机与棋盘之间的楼面会被当成点中了格子。现状见 §15.4。
- **`bf961e86` 的清单仍声明 `input.read` 与 `terrain.sample`**，入口并不使用；正式 Run 启动前玩家会看到授权清单，属于多要授权。已裁剪（§15.2）。

### 15.2 `mecha-run` 入口（RUN-04.3，W4-B / W4-C 余量 / W4-F / W4-G 切片口径）

- **状态机**：`choosing`（多候选：HUD 一候选一动作 `site:<kind>`，点选后才建局，MVP-1「用户选择战斗区域」）→ `playing` → 终局。单候选直接开局；候选缺席 / 不可用 / 形状不对 → 显式失败（`mecha_battle_site_missing` / `_unavailable` / `_invalid`），绝不默认开局（I4-06）。
- **宿主合同**：setup 期状态是 `preparing`，`finish` 只接受 running / ready。setup 期失败先记账，由 `onStart` 兑现；`onStart` 保持挂起直到终局（V2 Host 在 handler 返回且未 finish 时会把 run 收束成 finished）。
- **格子身份（W4-C 余量）**：`metersToCell` 是 `cellToMeters` 的精确逆变换（yaw、原点、格宽），出界忽略。地面拾取过**高度闸**：命中点 Y 高出该格预期地面太多（立面挡在相机与棋盘之间）→ 反馈并忽略；容差 = 最大邻格高差 + 1 m，路面格再加 1.5 m（宿主在高度场上方铺路网面）。`obstacle` 命中一律忽略并反馈。
- **指令（MVP-4 / MVP-5）**：点己方机甲 = 选中（再点取消）；选中后点地面 = 移动、点敌人 = 攻击。合法性只问内核（`previewPlan` 为权威，经 `checkDraftPlan` / `checkDraftAction`），射程 / 行动点 / 占位不在入口重算（I4-03）。被拒 → HUD 反馈、草稿不动、回合不消费。**点谁打谁**：只提交带目标的行动（见本节末「审核发现」）。规划相位之外与演出期间的输入一律忽略。
- **默认指令语义**：每个规划相位先以 `planForDoctrine` 预填草稿（doctrine 即默认，点选逐台覆盖，与 City 侧 `openingDraft` 同款）；`order-clear` 把选中机甲撤回 doctrine 默认；`deselect` 取消选中。移动导致其它机甲已排的行动作废时，反馈里点名（已下的指令不得静默消失）。
- **演出（MVP-7，D4-02 = A′）**：`playTurn` 的 `presentationStages` + `log` 生成有界提示队列——移动段 12 tick 逐帧插值，行动 / 敌方段攻击者向目标突进并返回（10 tick），段落末落定并对账实体（死亡销毁、新出现补生）。stages 缺失时退化为「突进 + 终局落定」，tick 预算恒定。演出只消费内核的确定性输出，不改对局、不参与胜负（I4-01）。
- **胜负（MVP-8）**：规则层 `outcome` 决定；终局演出放完 `finish` 恰一次，原因码 `mecha_<outcome>`。
- **预算（I4-10）**：本配置（`mecha-v1.5` / `covers_sparse_mid` / `siege` / `normal`）全场最多 6 个单位（3 机甲 + boss + 2 袭扰者），manifest `maxEntities: 8` 足够；超限显式失败 `mecha_entity_budget_exceeded`。退出销毁全部实体（MVP-10）。
- **权限（H1）**：裁剪为入口实际使用的 4 项——`world.read`（战场候选）、`ui.hud`、`entities.write.owned`、`camera.control`。manifest 测试新增最小授权守卫：声明的每个权限都必须在入口源码里用到对应的面。
- **审核发现并修复**（子代理的交付里）：实现曾在「带目标被拒」后回退到**无目标**动作。内核规则是：无目标动作在恰好只有一个合法目标时恒合法，并绑定到那个唯一目标——玩家点了一个打不到的敌人 A，机甲却会去打另一个合法目标 B。带目标的写法本就足够（内核对「唯一目标被省略」同样接受带目标的动作），回退已删除，并补了由内核核定目标的回归测试（变异验证：加回回退即变红）。当时的验收测试正是靠这个回退才通过的，断言已重写。

### 15.3 宿主侧：战场通道与 H3

- **合同**：`BattleWorldIdentityV1 { cityId, cityRevision, snapshotDigest }`；`BattleSiteBatchV1 { world, sites }`；`ctx.battle.worldIdentity()`。`BattleSiteCandidateV1` 补进 SDK 根出口（此前漏导出）。
- **核验（H3 / I4-08）**：`CodeGameHostV2` 在 `prepare()` 阶段、游戏 `setup` 之前把批次身份与交给游戏的那个冻结世界的头（`world.header()`）逐字段比对，不一致即以 `game_world_revision_conflict` 拒绝；批次自己缺身份字段 → `game_argument_invalid`；一个字段都比不了同样拒绝（核验不了不算绑定）。候选数量（≤ 5）与单份字节（≤ 32 KB）预算提前到 `prepare()`；`sites()` 每次调用返回深拷贝。
- **派生与冻结同源**：派生回调移入 `startCodeGameRunV2`，拿到的是冻结进本 Run 快照的**同一份布局**；派生是异步的，返回时引擎当前布局若已不是那一份 → `mecha_battle_site_world_changed_during_derivation`；回调失败 → `mecha_battle_site_derivation_failed:<有界原因>`（经 `code-game.state` 窄面入宿主日志）。空候选仍是合法的显式结果（`ctx.battle` 缺席）。
- Runner 仍只对 `gameId === "miami.mecha"` 启用派生。

### 15.4 拾取分类（W4-P1 补全）

- 分类逻辑拆到纯模块 `engine/gamePick.ts`（无 WebGL 可单测）：命中对象或其祖先是**当前场景租约 attach 进来的游戏根**的直接子节点 → `entity`（id = 该子节点 name）；带地面标记 → `ground`；其余 → `obstacle`。
- 游戏根按 attach / detach **对象簿记**识别，不再按 `"code-game"` 组名查场景。
- 地面标记打在**建网格处**：`terrainSystem.buildTerrain`（高度场）、`roadSurfaceSystem.buildRoadSurface`（贴地路面）、`roadSystem` 的路口喇叭 / 分流岛 / 回车圆盘。水面、高架、匝道、桁架桥面不带标记 → `obstacle`。
- 只有 mesh 类对象可被拾取，且命中对象到场景根的整条祖先链都可见（`Raycaster` 不跳过不可见对象；`Points` / `Line` 的默认阈值命中会让雨幕粒子吞掉点击）。

### 15.5 守卫与 CI

- **H4 / I4-09**：`scripts/verify-mecha-layers.ts` 新增包边界守卫——`games/miami-mecha` 的 `src` 与 `tests` 里，相对 import 逃出包根即违规（覆盖 `apps/**`、`packages/**` 与绕开 SDK 的相对路径），裸包名只放行 `@oh-agent/city-game-sdk`（含子路径）与 `node:` 内建；带匹配器自测，枚举不到文件时失败。
- 顺带修复：该脚本在 win32 上用 `dir + "/"` 比较反斜杠路径，`inside()` 恒假——9 个既有用例里 2 个直接失败，其余 7 个里的包含性检查是空转通过（假绿）。归一化后全部为真检查且全绿；POSIX（CI）上归一化是无操作，行为不变。
- **D4-10**：`mecha_guards` job 新增「正式 Mecha 运行入口」（`npm test`，含入口 / 拾取 / 回合 / 封存件测试）；`city_game_sdk` job 的三条枚举列表补入 `game-pick-classify`、`mecha-battle-sites`、`mecha-asset-budget`。SDK 的 `battle-sites.test.ts` 由既有的 glob 覆盖。工作流已机器解析校验，并已在真实 CI 上运行通过——提交 `064e6d36` 上 `Verify` 全绿（15 success / 1 skipped / 0 失败，见 §15.8），「正式 Mecha 运行入口」步骤在 Linux 上真实执行。

### 15.6 封存与注册表

- 封存 `games/miami-mecha/dist/802fba8dcf63a810def2454e9439decd2ad19a889f36e6586612e331d362f806/`（`game.js` 290,429 B，含 source map）。包内 `.gitignore` 忽略 `/dist/`，按 Flight / Driving 先例以 `git add -f` 纳入；`.gitattributes` 的 `* text=auto eol=lf` 保证入库字节不变。
- `builtin-games.json` 与 TS 孪生：**只替换 `miami.mecha` 条目**并重算 `registryDigest`（用仓库自带的校验 / 摘要 / 写出函数），其余五个游戏的条目逐字未动。
- `tests/mecha-sealed.test.ts`：`dist/` 恰一个封存目录；封存 manifest 与源 manifest 深相等（过期封存必红）；bundle / asset 摘要对盘；封存 bundle 同时导出 `mechaRun` 与 `default`；封存的 `mechaRun` 在真实 V2 Host 上经 `ui.action` 与 `pick` 事件打到 `mecha_victory` 且不漏实体；封存的 `default` 预览壳仍收束。
- **未改动**：`apps/desktop/preset-games.selection.json`（仍只有 `miami.flight`）与 `builtin-game-resources/`——是否把 Mecha 放进桌面预置属于发布决定（§15.9）。

### 15.7 本轮明确未做 / 未验证（不得当作已完成）

- **真机验收（RUN-04.4）一项都没做**：MVP 1～11 没有任何真机证据；Runner 端到端（真引擎、真场景、真指针、战术相机实际取景）未测。
- 封存件相对源码是否过期**没有自动守卫**（构建脚本的 `digestWorkspace` 未导出，且包边界不允许相对引用 SDK 构建脚本）；Flight 有同样的缺口。源码再改动必须重新封存并更新注册表。
- `buildTerrain` 与 `roadSystem` 两处地面标记没有直接单测（需要 WebGL / Canvas）；`roadSurfaceSystem` 的标记有端到端覆盖。
- `startCodeGameRunV2` 的批次绑定经导出的 `deriveBattleSiteBatchV1` 测试，不是整会话测试。
- 战术相机取景（俯角、半径）是否被高楼遮挡、是否完整框住棋盘，未经真机确认。
- 默认 doctrine 自动对局在 normal 难度下不操作也会在第 9～10 回合获胜——平衡属内容问题，不在本轮范围。
- Runner 的 HUD 是平铺键值渲染，数组 / 对象以 JSON 串显示（切片口径）。
- I4-12（双轨期不双入口）目前没有任何机制；City 侧 Mecha 入口与包入口不会同时可见，仅仅是因为预置选择里没有 Mecha。
- 与本轮无关的既有问题，未动：`builtin-games-registry.test.ts` 有 2 例在只带 Flight / Driving / Mecha 封存件的检出上失败；`scripts/rehearse-pr09-preset-chain.mjs` 早已过期；注册表里 hello-city / cinema / tower-defense 的条目与任何检出的磁盘产物不一致。

### 15.8 已执行的命令与结果（2026-12-12，Windows 工作树）

| 检查 | 结果 |
|---|---|
| `games/miami-mecha`：`npm test` | 39 / 39（含 GR-04 等价性 digest、manifest、资产、入口、交互、真实宿主、封存件） |
| `games/miami-mecha`：`npm run build`（封存） | 成功，无告警；封存流程自带类型检查通过 |
| `packages/city-game-sdk`：`npm run typecheck` / `npm test` / `npm run build` | 通过 / 136 例 127 过 9 败 / 成功 |
| `apps/agent-city/ui`：`tsc -p tsconfig.json --noEmit` | 通过（exit 0） |
| `scripts/verify-mecha-layers.ts` | 11 / 11 |
| `scripts/tests/preset-selection-release.test.mjs`（权限词表一致性） | 3 / 3 |
| UI 定向：battle-sites、session-v2、grant、boot、pick-classify、asset-budget、preset-shelf | 52 / 52 |
| CI `Verify`（run 48967690704，提交 `064e6d36`） | **15 success / 1 skipped（City heavy guard 按例跳过）/ 0 失败**；含本分支新增步骤的 `Mecha 战棋守卫`（「正式 Mecha 运行入口」）、`City game SDK`、`City 快速守卫` 均通过 |
| CI `Windows and Linux desktop packages`（run 48967690538，提交 `064e6d36`） | **Linux deb/AppImage + Windows NSIS 全绿** |
| UI 全量 `tests/*.test.ts` + `*.test.mjs` | 见下 |

已知基线失败（与本轮无关）：

- SDK 9 例：Windows 上子进程把 `C:\` 路径交给 ESM 加载器（`ERR_UNSUPPORTED_ESM_URL_SCHEME`）8 例，诊断里的路径分隔符 `src\index.ts` 与断言不符 1 例；主检出同样 9 例。**Linux CI 上 `City game SDK` job 通过**，确认这 9 例是 Windows 本地环境问题。
- UI 全量（`tests/*.test.ts` + `*.test.mjs`）：工作树 1349 例，1319 过、29 败、1 跳过；主检出基线（`ca9c370a`）1336 例，1305 过、30 败、1 跳过。失败集合逐条对比：工作树的 29 个里 26 个在基线上同样失败（注册表字节锁 2 例、Windows 下 MCP 测试 `spawn` 路径 ENOENT 12 例、`remote-city-display-projection` 7 例，其余是需要 DOM / 资源加载器 / 完整 TS 转换才能加载的文件）；另外 3 个是工作树未安装 playwright 的浏览器测试文件，加载即失败、不会执行到任何代码（它们在基线上对应的 4 个子测试本来就失败）。**本分支没有新增失败。**

### 15.9 裁决（2026-12-13：第 1、2 条已裁定；第 3 条仍待裁决）

1. **I4-12 双入口** — **已裁定（2026-12-13）**：走第三个候选「在注册表加 per-game 开关」。前两个候选都会替玩家做功能取舍：候选一让玩家看不见包入口（Mecha 至今没有真机验收证据），候选二让玩家看不见功能完整的 City 侧 Mecha（与 D4-09 的精神相悖）。per-game 开关把「谁让位」变成注册表里的一条数据，而不是 UI 的硬编码，也不是发布决定。
   - **开关位置与取值**：City 侧封存注册表（`apps/agent-city/ui/src/game/runtime/builtin-games.json`，`kind: "builtin-games-registry"`）的**条目**上新增可选字段 `cityEntryGate`，取值域目前只有一个：`"hide-when-formal-launchable"`。来源单一：`scripts/builtin-games-lib.mjs` 的 `CITY_ENTRY_GATES_V1`（与 `BUILTIN_ACTIVITY_BINDINGS_V1` 同级）；UI 只读注册表，不硬编码 gameId。
   - **语义**：该游戏的**正式**包入口在本 City 里确实可启动（安装行 `launchable` 且存在非 preview 的 exclusive 入口；正式入口的判定复用货架同一条 `pickLaunchEntry`，不改其语义）时，City 侧同游戏的既有内建入口不得同时可见——工具栏入口整条**不发布**（只是禁用仍然可见，不算「不双入口」），世界里的怪兽遭遇点不再渲染，内建机甲战不再开。
   - **默认值**：注册表条目**没有**这个字段 = 保留 City 侧内建入口（今天的可见行为不变）。本轮**只给 `miami.mecha` 开闸**。
   - **失败方向**：读不到安装列表 / 货架数据出错 → fail-open，保留内建入口；「已安装」不等于「可启动」，必须有可启动的正式入口才隐藏。
   - **代价（如实记录）**：动了注册表的**条目形状**，也就是本节原候选里说的「动宿主注册表 schema」。落点是 City 侧封存注册表：条目多一个可选字段，`registryDigest`（`digestCanonical({entries})`）随之改变，注册表 JSON 与 TS 孪生必须一起重算重生成。**宿主预置注册表**（`kind: "builtin-games"`，`apps/desktop/src-tauri/src/preset_games.rs` 的 `load_registry` 用 `exact_payload` 逐条校验 `{gameId,pinnedRef,buildId,contentDigest,bundleDir}`）**的 schema 没有动**，也没有动任何 `game.manifest.json`。
2. **Mecha 是否进桌面预置选择** — **已裁定（2026-12-13）**：进。`apps/desktop/preset-games.selection.json` 现有三条 `miami.flight`、`miami.driving`、`miami.mecha`；宿主预置目录由 `node scripts/prepare-builtin-game-resources.mjs` 重生成（封存件本身不入库）。代价与本节第 3 项记的一样：首次启动会把它装到玩家城市里；本机已有同一 gameId 的安装行（哪怕已卸载）时预置安装会跳过。
   - **Driving 一并进桌面预置货架**（同一条裁定，出处是 RUN-03 的 A3-01 / A3-19 入口可达性：`driving-run` 是正式 exclusive 入口，preview 仍被 `pickLaunchEntry` 排除，真人驾驶闭环 A3-19 仍是待验收项）。Driving 的预置行改动与 PR #93 相同，本 PR 自足带上，PR #93 之后可关闭。
   - **连带待裁**：Driving / Flight 也各有 City 侧内建入口（驾车 / 驾驶飞机）。本轮只给 `miami.mecha` 开闸，其余保持默认「保留内建入口」；开闸范围是否扩到 Driving / Flight 留待后续裁定。
3. **真机验收路径**：不改预置选择也可以在本机验收——先把封存件放进桌面 app 的内容库，再经 Creator Studio → Library（Game Build 页签）→「安装到 City…」装到某个城市，从 City 的已安装游戏架启动（入口按约定选中 `mecha-run`）。v0.5 按源码核实后补充两点：
   - 桌面安装包只带预置选择里的游戏（`scripts/prepare-builtin-game-resources.mjs`），所以「放进内容库」是本机的一次操作，不是安装包自带。没有纯 UI 的做法——安装只走 Studio UI 授权链，MCP 面刻意不提供安装工具（`crates/agent-vitals-mcp/src/mcp/creator_code.rs`）。内容库指 `<数据根>/code-games/builds/<buildId>/` 加上 Library 读取的 `<数据根>/state/creator/code-games/index.json`。放进去有两种做法：
     - 用构建命令直接封进内容库（在 `games/miami-mecha` 下执行）：`node --experimental-transform-types --import ../../scripts/mecha-ts-register.mjs ../../packages/city-game-sdk/scripts/buildGame.ts --workspace . --out <数据根>/code-games/builds --data-home <数据根>`。**但这样得到的 buildId 不是注册表里的那一个**：source map 的 `sources` 是相对输出目录的路径，换一个 `--out` 就换了 `sourceMapDigest` 与 `contentDigest`（2026-12-12 实测：`game.js`、`manifest.json` 与两个 GLB 逐字节相同，buildId 却从 `802fba8d…` 变成 `95fda526…`）。封存的确定性只在输出目录相同时成立。
     - 要验收注册表里的那一个封存件：把 `games/miami-mecha/dist/802fba8d…/` 原样复制到 `<数据根>/code-games/builds/802fba8d…/`，再按 `buildGame.ts` 里 `writeBuildRecord` 的形状写 `state/creator/code-games/builds/802fba8d….json`（`build.json` 加 `createdAtMs`）和 `index.json`（记录加 `displayName`）。宿主每次读取都会重新校验内容库里的字节。
   - 副作用：预置安装规则是「本机任何城市存在同一 gameId 的安装行（哪怕已卸载）即跳过」（`apps/desktop/src-tauri/src/preset_games.rs` 的 `user_installed` 不带状态过滤，卸载只把行置为 `uninstalled`）。在真实数据根里做过测试安装，这台机器之后不会被自动装上预置的 Mecha，需手工删行。规避办法是用隔离的数据根：以 `AGENT_VITALS_HOME=<临时目录>` 启动 app，宿主的权威库、内容库、状态文件与日志全部落在该目录（`overview::data_home()`）；不受它隔离的只有工作台主窗口的 WebView2 配置目录。

   另一条路是改预置选择并重新打包安装——那是发布层面的决定（第 2 项），且会替换本机已安装的 app。

### 15.10 合入后记录（2026-12-12）

- **合入**：PR #84 由评审人转正并合并，合并提交 `70713a1e`（第一父 `4851d6b8` = 合并前的 dev，含 PR #83；第二父 `d9a7bd5b` = 分支头）。分支已包含 PR #83 的裁定提交 `ce87691b`，所以 `git diff d9a7bd5b 70713a1e` 为空：合入 dev 的内容与 CI 测过的分支头逐字节相同。
- **CI**：`064e6d36` 与 `d9a7bd5b` 上 Verify 均为 15 success / 1 skipped（City heavy guard 按例跳过）/ 0 失败，桌面打包（Linux deb/AppImage、Windows NSIS）均通过；`dev@70713a1e` 上的 Verify（run 48973644376）通过。UI 全量 `tests/*` 不在 CI 的快速守卫里（§15.8）。
- **合入不改变玩家可见行为**：预置选择未改，仍只有 `miami.flight`；桌面包只带预置选择里的游戏，安装包里没有 Mecha 的封存件。City 侧 Mecha 入口与包入口不会同时可见——I4-12 仍然只是「因预置选择里没有 Mecha 而没有发生」，不是有机制保证。
- **合入的是「切片已实现、真机验收未做」的状态**：RUN-04.4（MVP 1～11）仍无任何真机证据；§15.9 的三项仍待裁决；封存件过期仍无自动守卫。
- **真机验收的准备（2026-12-12；只做了准备，验收本身没有开始）**：没有安装、没有启动 app，也没有触碰真实数据根。
  - 安装包：合并后代码的 CI 产物 `desktop-windows-x86_64`（run 48970475305，`oh-agent-1.0.0-beta.4-windows-x86_64-setup.exe`，63,798,576 B，sha256 `88bff8bc…320b2`）已下载备用。本机 C 盘只剩约 12 GB，不做本地全量打包。
  - 内容库：在一个临时数据根里发布了注册表中的封存件 `802fba8d…`（做法见 §15.9 第 3 项）。`verifySealedBuild` 校验通过，buildId 与各项摘要同注册表的 `miami.mecha` 条目逐项一致，`index.json` 恰好列出这一条，入口为 `mecha-preview` 与 `mecha-run`。
  - 隔离数据根的做法（`AGENT_VITALS_HOME`）只做了源码层面的确认，还没有在真实窗口上跑过。
- **D4-12 事实更正**：§11.1 记录的「`merge-tree` 干跑 dev × feat/run03-driving = 0 冲突」做于 dev 尚无 RUN-04 改动之时。RUN-04 合入后，同一命令（`git merge-tree --write-tree origin/feat/run03-driving origin/dev`，不触碰任何工作树）的结果：

| 文件 | 冲突处数 |
|---|---|
| `packages/city-game-sdk/src/api/v2.ts` | 1 |
| `packages/city-game-sdk/src/host/codeGameHost.ts` | 1 |
| `packages/city-game-sdk/src/host/codeGameHostV2.ts` | 2 |
| `apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts` | 2 |
| `apps/agent-city/ui/src/game/codeGameHost/codeGameSessionV2.ts` | 2 |
| `apps/agent-city/ui/src/game/runtime/builtin-games.json` | 2 |
| `apps/agent-city/ui/src/game/runtime/builtinGamesRegistry.generated.ts` | 2 |
| `.github/workflows/verify.yml` | 1 |
| `docs/CITY_GAME_FORMAL_RUNNER_RUN04_SPEC_2026-12-11.md` | 4 |

  合计 9 个文件、17 处。对照：对 `dev@f7d86d49` 的同一干跑为 0 冲突；对 `dev@4851d6b8`（只多了 PR #83）只有本文 1 个文件 4 处。即其余 8 个文件的冲突都来自 RUN-04 的合入——§1.1 点名的四个共享文件里只有 `codeGameHost.ts` 冲突，但实际的冲突面不止那四个文件。`feat/run03-driving` 开 PR 之前需要先合入 dev 并人工解决这些冲突；注册表两个文件须以「重封受影响游戏 + 只重算受影响条目」解决，不能跑全量封存脚本（§15.7 所列的既有不一致）。

---

## 16. 真机验收记录（RUN-04.4，2026-12-12）——**MVP-1 失败，根因已确诊**

> 结论先行：启动链、安装链、授权面板与显式失败语义全部按设计工作并有截图证据；**`mecha-run` 首局以 `mecha_battle_site_missing` 显式失败，且已确诊为必现**——打包版 Runner 的布局底座不含任何街区/楼，选址管线锚点恒为零。修复属代码变更，待裁决后另行提交；本节如实记录，不把验收说成通过。

### 16.1 环境与准备

- 被测 app：CI 产物 `desktop-windows-x86_64`（run 48970475305，`dev@70713a1e` 的合并代码），sha256 `88bff8bc…320b2`，静默安装替换 2026-12-11 本地构建（旧 exe sha256 `CE81A4BD…53AC4` 已留档，可重装回退）。
- 数据根：以 `AGENT_VITALS_HOME` 指向临时目录启动（`--show-workbench`），真实数据根全程未触碰；宿主库、内容库、日志均落在临时目录（`overview::data_home()` 的隔离生效，实测确认）。
- 内容库：注册表封存件 `802fba8d…` 按其 `build.json` 原样放入 `<数据根>/code-games/builds/`，记录与索引按 `buildGame.ts` 的 `writeBuildRecord` 形状写入。

### 16.2 过程与证据（截图在验收证据目录）

1. **首次启动**：预置链自动安装 Flight；首城对话框 → 草稿（seed 20261117，沙漠与沙丘）→「首次保存并注册 City」成功（City 实例 1，修订 0）。
2. **既有问题（与本轮无关、已恢复）**：首次城市生成以 `planning-worker-timeout` 失败——规划 worker 30 秒心跳被首启同步的 CPU 抢占饿死；「更多工具 → 修复城市」重新生成成功（360 段路 · 7 座桥，三维场景装配）。宿主日志无此错误码（它产生于 City 网页的 worker 看门狗）。
3. **内容库投放有效**：Creator Studio → 发布管理的 Game Build 列表出现 `miami.mecha · 0.1.0 · Build 802fba8dcf63…`（与预置 `miami.flight` 并列）。
4. **安装链按设计**：「安装到 City…」对话框（本次仅安装/不立即运行/不替换视图/不写 Story），目标「我的 City」，宿主预检通过，**构建声明的运行能力恰好是 manifest 的 4 项：`world.read · ui.hud · entities.write.owned · camera.control`**（H1 证据：无 `input.read`/`terrain.sample`/`storage.game`）。确认后「已将 miami.mecha 安装到 我的 City」，安装记录可见。
5. **启动链按设计**：City 已安装游戏架列出 Miami Mecha（我的 City · rev 0，启动/停用/卸载）→「Run installed City game」→ 正式 Runner 窗口（CITY GAME · OFFICIAL RUN · miami.mecha），右侧授权面板同 4 项，冻结构建摘要可见。
6. **本局结果：挑战失败**——「宿主已结算本局结果，本局未达成目标。结束原因代码 `mecha_battle_site_missing`」（run `game-runb8c7adda…`，宿主 `city_run` 日志：`decision=authorized` → `result=started` → `reported_status=finished reported_outcome=failure reported_reason=mecha_battle_site_missing reported_buildId=802fba8d…`）。失败是显式、可结算、可留档的（I4-06 语义成立），没有静默降级。
7. **A/B 对照**：同一座城市，City 侧「机甲战棋 1.5 · 本地 PvE」（同一条 `anchorsFromCity → siteFightShapesAsync` 选址管线、跑在 CityApp 的完整布局上）正常开局部署（部署网格、3 机甲、防守建筑 48/48）。

### 16.3 根因（已执行复现确认）

Runner 的 City 视口以 `isolatedDraft` 模式从 seed + 世界 profile **重新生成布局底座**，模型里没有会话楼（冻结城市只作为 W05 overlay 提供画面）。用同一管线在 Node 离线复现（seed 20261117 + `arid-dunes`）：

| 量 | 值 |
|---|---|
| districts / slots / contextBuildings | **0 / 0 / 0** |
| roadEdges（骨架路） | 100 |
| `anchorsFromCity` 锚点数 | **0** |
| `siteFightShapesAsync` 四种形状 | **全部 null** |

`anchorsFromCity` 的锚点只来自 district slots 与 `contextBuildings`（`citySite.ts`），两者在 Runner 底座上恒为空 ⇒ 候选恒为空 ⇒ `mecha_battle_site_missing` **必现**，与城市 seed / profile 无关。CityApp 侧正常是因为它的模型带会话数据（楼 → 街区活跃 → slots 有楼锚定）。

### 16.4 验收裁决与修复方向

- **通过（有证据）**：安装与启动授权链（H1 面板、预检、仅安装门控）、内容库投放、封存件被宿主按字节校验接受、显式失败结算路径、隔离数据根。
- **失败**：MVP-1（真实对局）；MVP-2～11 未到达（本局在第 1 步前终止）。RUN-04.4 整体**不通过**。
- **修复方向（待裁决，属代码变更）**：① 战场派生改从冻结 scene overlay 的建筑集合投影 `MechaBattleSiteLayoutV1`（host 侧，小改，符合 D4-03 候选 C 的「宿主派生」口径）；② 让 Runner 引擎加载冻结城市的建筑进模型（重，动数据装载）；③ 选址管线对骨架城市兜底（弱，战场会脱离可见城市）。D4-03 本就暂定，此失败是该裁定复议的输入。

### 16.5 遗留环境事实

- 首启规划心跳饿死（16.2-2）建议另开issue：同步重 tick 与规划 worker 并发的资源竞争，属 RUN-03/城市侧范畴。
- 回退：主检出 `apps/desktop/src-tauri/target/release/bundle/nsis/Oh Agent_1.0.0-beta.4_x64-setup.exe`（2026-12-11 构建）可重装回旧版。
- 验收临时目录：`%TEMP%\zcode-run04-acceptance\{installer,data-home}` 与 `C:\Users\gold3\run04-accept-evidence\`（截图 13 张、宿主 city_run 日志、复现脚本），确认无需复核后可删。

### 16.6 修复落地（方向 ① 的宿主侧投影；**D4-03 已裁定为该方向**）

> 本节记录「方向 ① 的落地实现」与它依赖的事实。**D4-03 已于 2026-12-13 裁定为该方向**（派生源 = 冻结城市街廓地块）；下面是可复核的补丁。

**先更正 §16.4 方向 ① 的措辞**：冻结 scene overlay **不带城市建筑**。它是 Creator 的 Scene V2（`creator_city_scene_overlay.rs:freeze_city_scene_for_run` → `runnerFrozenWorld.ts:parseRunnerFrozenWorld`），对象只有 model / collider / anchor 三种，官方工厂目录（`assets/creator/capabilities.json`）里只有 `official.aircraft.biplane` 一个工厂（没有建筑工厂）；真机验收那一局的城市文档（宿主 `creator_cities` 行）连 `sceneOverlay` 都没有——只有 cityId / name / profile / revision / schemaVersion / seed。⇒「从 overlay 的建筑集合投影」在现行合同下**无源可投影**。

**真正被冻结、且 Runner 视口里看得见的建筑集合是街廓地块**（`layout.blocks[].parcels`）：正式 Runner 以 `isolatedDraft` 模式从 seed + 世界 profile 重新生成布局底座（`CityViewport.tsx:356` → `buildIndependentCityModel`），模型里没有会话楼，于是 `districts`（`cityLayout.ts:971`，来自 model.districts）与 `contextBuildings`（`cityLayout.ts:861/931`，来自 model.buildings）恒空，而 `anchorsFromCity`（`citySite.ts:120-147`）只认这两处 ⇒ 锚点恒 0。地块来自计划层、与会话模型无关，Runner 底座上**仍在**（种子 20261117 + arid-dunes：114 街区 / 721 地块 / 100 段骨架路）。

**落地**（`apps/agent-city/ui/src/run/mechaBattleSites.ts`）：宿主侧把冻结城市的建筑集合投影成 `MechaBattleSiteLayoutV1`——模型自带街区时原样保留（CityApp 老路径不变）；没有街区时用冻结城市的街区地块合成一个街区（预算 48 个地块，按到城市核心的距离定序，同城同结果）。没有任何可投影的建筑 ⇒ 锚点 0 ⇒ 候选空表 ⇒ 游戏仍按 I4-06 显式失败（`mecha_battle_site_missing`）：不降级、不凭空造楼、战场不脱离玩家所见城市。

**离线复现（同一管线，种子 20261117 + arid-dunes）**：修复前 districts/slots/contextBuildings = 0/0/0、roadEdges = 100、锚点 0、四种形状全 null；修复后锚点 48、`flat` 形状 FOUND（4 栋楼，全部落在冻结城市的地块上），派生耗时约 2~3 s（与 CityApp 侧同量级）。

**另两个方向为什么不选**：② 让 Runner 引擎加载冻结城市的会话楼进模型 ⇒ 不只是「重一个量级」：City 的会话楼是 **agent-vitals 会话数据的 3D 可视化**（`buildCityModel` 吃 `harnessNames / rows / findings / window`），不是玩家建造的城市；`isolatedDraft` 是刻意的隔离（`viewportPatch.ts`：legacy patch「绝不能投影进 City draft」），宿主冻结给 Runner 的世界（`runnerFrozenWorld.ts`）也从来不含会话投影。把会话投影送进游戏 Runner 既越过隐私边界，又混淆「数据可视化城市」与「玩家城市」——**语义上就不该做**；③ 选址管线对骨架城市兜底 ⇒ 战场会落在玩家看不到楼的地方，与「战场不得脱离玩家所见城市」的纪律冲突，仍是弱解。
