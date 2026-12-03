# Oh Agent Living World Engine 架构重构 RFC

> **版本**：v1.1 · Proposed / Implementation-ready after W00 gates  
> **日期**：2026-11-28（继承 2026-11-27 V1.0）  
> **审查基线**：`Oh-Agent-AI/oh-agent` / `dev` / [`6f74a090e319b928c017d798d7718c8cf6dbd00c`](https://github.com/Oh-Agent-AI/oh-agent/commit/6f74a090e319b928c017d798d7718c8cf6dbd00c)，提交时间北京时间 2026-11-28 19:51:13。  
> **适用范围**：City Engine、City SDK、Game SDK/Runtime、Desktop Host、Creator Studio、官方 City/Game 内容项目。  
> **性质**：基于固定快照的重点静态审查及目标设计；未修改仓库，未执行构建、测试或 Desktop 真机验收。文中新增类型、命令、目录及预算均是建议，不代表已实现。实施前以目标分支实际代码复核。V1.1 更新了 PR01–14 的复用边界与真实验收状态；并未声称 Living World 已实施。

## 0. 执行摘要

Oh Agent 应从「可由 Agent 编辑的城市生成器 + 游戏运行环境」演进为「可由 Agent 实时构建的持续动态世界」。City、Game、Story 是同一个世界上的内容与交互，而不是各自拥有底层引擎的独立应用。

本次重构的首要产品验收不是增加游戏数量，而是：用户在 Studio 告诉 Agent「创建一架飞机在天空飞行，作为景观」，Agent 能发现已有资产或安全生成新模型，创建持久化 City 实体，绑定自主运动，用户在当前 3D Preview 中立即看到变化，并可连续修改、撤销、确认及重新加载。即使卸载 Flight Game，该飞机仍然正常飞行。

**架构裁决**：在现有 City SDK、Creator Scene MCP、City World Package、Studio Task、Host CAS 和 CityEngine 之上增加 World Composition 能力；不新增平行世界数据库、第二套创作协议、完整 ECS 或第二个渲染引擎。先做一个端到端纵向切片，再机械拆出官方内容项目。世界实体与游戏 Run 必须严格区分。

### 0.1 V1.1 变更摘要与阶段裁决

相对 V1.0 的固定基线 `157748c3`，GitHub compare 返回 25 个新增提交、46 个变更文件；相对上次 `80d91da7` 审查新增 12 个提交、16 个变更文件。重点变化是 Creator Studio PR09–14 和真机验收补丁，不是 City Engine 动态实体协议。原版关键世界模块（Scene 合同、CityViewport、FlightVisuals、CityAmbient、City 持久化等）未出现在此次差异清单中；重新抽查了 Scene 类型和两个 viewport 实现。未见 W 系列专门实施证据，不能将 Studio 收官等同 Living World 完成。

**阶段裁决：PR01–14 代码交付完成；已有真实工作区的候选数据面验证及部分桌面验收修复；完整 Desktop E2E 仍未证实。** W00 立即进行基线审计和收官门禁，W01–W02 的纯合同/工厂测试可在不改变共享接口的前提下准备；进入 W03–W06 集成前必须验证共用 Task、Preview、Host 确认链路，不让已知集成缺口扩散。不要再扩展 PR14 业务范围，遗留缺陷走独立 bugfix。

## 1. 源码现状与具体缺口

以下路径均相对于固定 commit 根目录；§13 给出可点击的源码索引。

| 能力 | 已确认源码基础 | 缺口 / 限制 |
|---|---|---|
| 创作协议 | `creator_studio.rs` 提供 `creator_scene_preview/describe/inspect/capture/validate`、`creator_project_commit`；`creatorCapabilities.ts` 有生成式能力目录 | Scene 命令以 Project 为目标；没有已核实的通用 City 动态实体编辑合同 |
| 场景合同 | `city-sdk/src/types.ts` 的 `SceneDraftV1`，对象为 model、anchor、box collider；模型含 asset、transform | 缺少路径、运动、动画、放置策略及持久实体行为描述 |
| 资产 | `ModelAssetCatalogV1`、`CityProjectAssetCatalogV1`；`creator_assets.rs` 验证 GLB、摘要及范围；`creatorSceneModels.ts` 加载模型 | 内置程序化工厂不在统一创作目录；导入经原生选择器，MCP 不接收任意路径；当前 GLB 子集不支持非空 skins/animations |
| 官方飞机 | `FlightVisuals.ts` 已有程序化双翼飞机、舵面、螺旋桨、纹理；同时含 Flight 参数与比赛圆环 | 资产构建、动画与 Flight 游戏表现混合，无法直接当作通用景观引用 |
| 动态环境 | `cityAmbient.ts` 热气球、水龙卷、夜间浮灯；`systems/ambientSystem.ts` 车辆、船、云；`render/shared.ts` 存在折线采样 | 内置对象由代码创建、更新，未见通用的可编辑动态实体注册、生命周期及参数协议 |
| City 数据 | `creator_cities.rs` 创建持久化 City 文档（配方、seed/profile，另有 planPatch 等路径）；`creator_city_lifecycle.rs` 草稿、归档、回执 | 需核实并补齐独立 City 可编辑 scene overlay；配方不等于世界运行快照 |
| 世界包 | `contentPackageV2.ts` 已有 `city-world` 的 profile、scene、assets、generatorVersion、defaultSeed、可选 patch；校验 scene 资产必须属于自身包 | 不要另造世界包；需为动态 scene 和工厂/生成资产设计兼容策略，保持可移植、可离线验证 |
| Studio Preview | `scenePreview.ts` 由 ops 构建候选 Scene；`useAgentScenePreview.ts` 加载资产快照；`CityViewport.tsx` 加载 Group | `CityViewport.tsx` L93–106 用 effect 挂载场景 Group；`CityViewportPanel.tsx` L92–135 有按 revision / previewId 的 key，独立包视图注明只读。尚不能据此断言同实例逐实体热更新 |
| 运行时 | Game SDK `api/types.ts` 已有 entity、clock、onFixedUpdate；`HostGameScenePort.ts` 有租约 | Game Run 中临时实体和 City 持久化景观不能混用；无需启动游戏来运行景观 |
| 物理与放置 | `engine/surface/`、Driving `surfaceFootprint.ts`、`CollisionIndex.ts` 已有多层支撑和连续查询基础 | Engine 反向依赖 Game；需要提取通用计算与可信查询，景观第一版只需有界净空验证，不需完整物理仿真 |

### 1.1 Creator Studio 最新基线与复用矩阵

固定提交 `6f74a090`；以下“已交付”指代码或仓内 tracker 记录，不等于本次重新运行测试。各项代码入口以 §13 链接为准。上一版 PR08 未接线的结论已经过时。

| 原计划 | 当前实现/记录 | Living World 直接复用 | W 系列需补齐 |
|---|---|---|---|
| PR01 Preview 身份 | Code Preview 按 previewId 查询/停止 | 身份绑定、关闭与过期语义 | City draft 稳定 viewport + candidate generation；不能用 buildId 代替 sceneDigest |
| PR02 幂等 | Code Workspace operationId 回执 | 请求摘要、重复提交回执及冲突模式 | City scene 写入复用既有 City 事务；统一 ID 词表，避免 UI/MCP 冒号差异 |
| PR03 TargetRefs | Task 创建/执行的 scope、revision 校验 | City scope 和选中实体引用 | 持久景观台账 + candidateDigest/preview generation 的实际存在性核验 |
| PR04 Runner | 超时、输出预算、环境清理、进程回收 | W08 生成任务执行基础 | 系统级文件/网络/CPU/内存隔离，不能仅靠 Node 进程限制 |
| PR05 Snapshot | Code Preview 渲染端导出真实 City snapshot 接线 | 真实空间事实、固定 snapshotDigest | 新景观状态是否进入 snapshot 的显式合同；视觉专用对象不隐式变碰撞体 |
| PR06 Scenario/Evidence | executionOk 与 verdict 区分、结构化断言 | 确定性轨迹断言及渲染观察证据 | 新增 City scene test adapter、实体时间序列；不把截图或 renderer ack 当物理证明 |
| PR07 Release 门禁 | Host 统一候选与发布证据检查 | 可信来源、内容摘要、人工确认 | 区分 City 草稿保存、正式包发布；新场景证据策略不得弱化已有 Game 门禁 |
| PR08 视觉试玩 | 隔离 Code Preview 输入/截图；PR14 修复 holdMs 与并发写 | 观察协议、预算、回执、隔离测试经验 | City 场景无 Game Run 时独立 observe/capture；不得伪造 build/run |
| PR09 Candidate Workspace | 文件树 fork、digest CAS、换树回执、墓碑 | 基线隔离、状态机、恢复模式；W08 复用代码工作区 | City scene 采用现有 City document 候选事务，不复制整个代码工作区/城市布局 |
| PR10 Task Adapter | creator-project/city/story/code-game union | creator-city scope、Task/Evidence/Review ledger | City 动态实体 targetRefs、候选版本；Code Game UI 确认路径另作回归 |
| PR11 修复预算 | 冻结 criteriaRevision；code-game push 修复相位 | 冻结验收条件、轮次诊断、取消与预算设计 | City 结构化 patch 有独立有限重试，复用 ledger；当前 pull 无修复循环、token 恒 0，不对外声称已支持 |
| PR12 Template Registry | hello-city、tower-defense；源索引生成 JSON/TS | 同一生成器、来源 digest、catalog 策略 | Asset Registry 独立条目类型，模板不是模型资产，禁止混用身份 |
| PR13 Binding Resolver | 声明式 Game Mount propose/check、revision 检查、卸载保 City | 语义锚点、跨 revision 再校验、所有权 | City support 与路径依赖的重验；Code Game 仍是 capability-based，不强行套 Mount |
| PR14 Remix/UI | 真创建、Release Remix、code-game scope、build 入口 | 统一 Host 权威入口、目录、会话路由、来源 | City scene 适配并登记全部路由/权限；跨重启 code-game scope 恢复仍待完善 |

### 1.2 PR14 与后续验收补丁：已核实的事实

| Commit | 已交付/记录的变更 |
|---|---|
| `6557a383` | PR08 holdMs 定时归零，run 身份保护；MCP/Host 同路径 SQLite BEGIN IMMEDIATE 跨进程锁 |
| `dea20fba` | creator_project_remix、creator.code.project.create、UI 创建/Remix、code-game scope |
| `be1c1edb` / `46f8a682` | 跟踪表收官及真实验收清单；声明完整真机未完成 |
| `b141a447` | 注册塔防模板真实 Node build + 无头 120 ticks；无 scenario，verdict=inconclusive，不是 passed |
| `d88b9db0` | plugins.json localCalls/budget 补齐，否则 UI 权限拒绝 |
| `257d84e2` | operationId 前缀改连字符，符合 Host 与 MCP 两边 ID 词表 |
| `96ab277e` | 创建进入代码面板，新增 creator.code.build 基线构建入口 |
| `0acdfd5f` | 环境变量门控的 acceptance_candidate_chain.rs：真实工作区 fork、源码修改、构建、2400 ticks scenario、awaiting-review；提交记录称三项断言通过 |
| `c2861c73` | 记录用户接受候选；真实工作区 CAS 提交、基线源码及回执重放验证（仓内提交记录） |
| `9ed844fd` | code-game session 不复用旧 project sessionId，避免 scope mismatch |
| `6f74a090` | 创建后切 STUDIO_WORKSPACE_ROUTE，不仅切内部 panel |

来源为固定 HEAD 的 GitHub commit、源码和执行跟踪表。仓内 tracker Wave 4 记录 MCP 233、Desktop lib 592、Studio UI 141、Game SDK 87、typecheck/clippy 通过；随后 `b141a447` 提交称 MCP 234。最新 HEAD 的 GitHub check-runs 返回 0；本次没有独立重跑，不能称最新 HEAD CI 全绿。acceptance driver 需指定环境变量，普通 cargo test 不能证明运行了真实工作区路径；证据目录未独立读取。

### 1.3 W00 需要冻结的残留/审查发现

| ID / 优先级 | 事实与影响 | 处理/门禁 |
|---|---|---|
| B01 / P0 | `useStudioTasks.ts:257–275` confirmSave 仅接受数字 committedRevision；`creator_session.rs:2175–2210` 统一确认桥解析 u64，显式不支持 code-game。后续 acceptance 直接调用 candidate_commit，不证明 Studio Task→确认→accepted 已贯通。 | 对 code-game 用明确的 candidate/build/digest 确认适配与回执，不放宽 City 数字 CAS；补真实 UI Task 确认与重试测试。若已有独立入口，证明其更新 Task 终态并刷新 workspace revision。 |
| B02 / P0 | `acceptance_candidate_chain.rs:99–111` 的 `no-runtime-errors` 用 `counterAtLeast(errors,0)`；即使 errors 为正也可能通过；测试调用没有 cityId/snapshotDigest，不能证明真实 City 上的确定性验证。 | 采用 `counterEquals(errors,0)`（SDK 已有），确认计数实际定义/可观察且缺失不算通过；绑定真实 City snapshot 的独立场景重新跑。 |
| B03 / P0 | PR14 tracker 的十步③描述 propose/mount.bind，但 PR13 明确仅声明式 Game 使用 Mount；Code Game Tower Defense 使用 capability-based。 | TD 用 Code Game 的真实 City 选择、capability 检查、快照、安装/启动契约；声明式另用 propose/check/mount.bind。不要将两协议拼接成假 E2E。 |
| B04 / P0 | 真机实际暴露 descriptor、ID 词表、会话和路由问题；最新修复尚无完整验收证据。 | 重测 UI create→scope→build→preview→Task review→publish/install/run/uninstall；双 Preview、关闭重开、无会话基础世界；记录失败与截图。W03–W06 共用接口集成之前必须绿灯。 |
| B05 / P1 | PR14 已修 holdMs、跨进程 playtest 锁；renderer 防御上限 30s vs Host 5s，单槽截图请求不在会话锁内。 | 不重复实现；真机验证 0/500/5000ms、停止/切 run、并发 enqueue/ack/stop；按现有 Host 上限测试拒绝。若要并发 capture，另设相关 ID/单飞闸。 |
| B06 / P1 | `repair_tokens_used` 恒 0；pull 仅一次性验证；修复轮仅 code-game push，执行器写权限仍有边界；City 未自动修复。 | UI 如实；W06 先结构化补丁诊断、有限手动/Agent 重试，不宣称继承自动修复闭环。成本统计和完整自动编排后续独立。 |
| B07 / P1 | code-game scope 跨重启恢复、Gallery 卡片 Remix、PR13 code-game 绑定迁移未完成；无头测试不能代替实际 WebView。 | 不阻塞纯 SDK/工厂工作，但不可对外宣称完整创作生态。记录后续 backlog；W03 City 恢复必须实证。 |

以上 B01/B02 是源码可见的不一致和断言不足；未复现实际 UI 运行错误。B03 是验收规范矛盾，不代表安装实现有缺陷。B05 原先两项缺陷已修，状态改为回归验证，而非重新列为未实现。

## 2. 产品目标与非目标

### 2.1 三条创作路径（同一场景数据合同）

1. **复用**：Agent 从官方/项目目录查找飞机模型，直接实例化，最快得到效果。
2. **参数化**：使用已注册工厂，通过翼展、颜色、大小等受约束参数创建变体。
3. **编程建模**：找不到合适资产时，Agent 在受限工作区编写模型生成函数，经隔离执行和预算校验产出可验证几何/资产，随后走同一注册、实例化与 Preview 流程。

每条路径的结果都是可引用、可保存的资产，不是任意脚本直接操作主 CityEngine。动态飞行通过可信、已注册的 Motion/Animation 运行逻辑实现，不需要 Agent 每帧调用 MCP。

### 2.2 非目标

- 不替换 Three.js，不重写道路规划和城市生成，不建设完整刚体物理引擎。
- 不做完整 ECS、任意插件组件加载器、通用行为树编辑器或全功能动画工具。
- 不将 Game SDK 的运行实体当作永久 City 实体；不为 Miami/Flight 添加特权 API。
- 不要求每次用户指令都编程或重新 build；优先结构化命令，代码为扩展手段。
- 不在未完成隔离时执行任意生成代码；不在第一阶段支持社区任意脚本热加载。
- 不增加常驻 Inspector 或重做三栏布局；保留 Sessions / Agent Chat / Live Preview。

## 3. 目标架构与依赖边界

```mermaid
flowchart TD
  U[Creator Studio / Codex / Claude Code] --> A[既有 Creator MCP / SDK 创作协议]
  A --> H[Trusted Host: task / scope / CAS / receipts]
  H --> C[World Composition: assets / scene / behavior / changes]
  C --> R[Scene Reconciler + Behavior Runtime]
  R --> E[City Engine: geometry / surface / rendering / camera / clock]
  G[Game Runtime: Installation / Run] --> E
  G --> K[Optional Gameplay Kits]
  K --> E
  P[City / Game / Story packages] --> H
  E --> V[Live Preview / City runtime]
  V --> O[Observe / Capture / Test evidence]
  O --> A
```

| 层 | 权威职责 | 不应承担 |
|---|---|---|
| City SDK | 版本化数据合同、纯校验、能力目录、确定性计算共享契约 | 存储权限、Three.js 对象、任意代码执行 |
| Desktop Host（Rust） | 身份、授权、资产来源、持久化、CAS、幂等、候选/确认/证据、资源上限 | 逐帧运动、GPU 渲染 |
| City Engine | 可信实体实例化、空间查询、支撑面、渲染、帧循环、资源释放 | Miami 配方、比赛规则、用户业务存储 |
| World Composition | 数据 → 实例 → 行为的组合、变更计划和增量协调 | 第二套数据库、独立引擎、全局可变状态 |
| Game Runtime | 安装、运行租约、输入、游戏实体所有权、结果和结束清理 | 修改未授权的 City 永久实体 |
| Gameplay Kits | 参数化载具运动、战棋网格等可选算法 | 具体官方游戏数值、任务与美术 |
| Content | 世界配方、资产配方、场景实体、行为参数、玩法、剧情 | 引擎内部对象和私有接口 |

World Composition 是逻辑模块，不强制独立 npm 包；迁移初期可落在现有 Engine/SDK/Host 内。完成依赖消除后形成 `packages/city-engine`。新目录应由 PR 实际依赖图决定，禁止以空壳 package 代替功能交付。

### 3.1 建议的依赖方向与代码落点（不是新建多个空包）

```text
SDK contracts + validators (pure TS; Rust parity)
     ↑                 ↑
Desktop Host/MCP     Engine adapters / World Composition
     ↑                 ↑
Studio orchestration  City viewport + Game runtime
                       ↑
              City / Game / Story content (public SDK only)
```

`apps/agent-city/ui/src/engine/world/`（建议）：scene reconciliation、runtime entity index、motion、behavior、placement adapters；`engine/assets/`：factory registry、资源 lease。现有 `game/activity/creatorSceneModels.ts` 先保留兼容 facade，真实通用加载逻辑迁向 engine；`game/FlightVisuals.ts` 调公共工厂而不再拥有模型构建。`packages/agent-vitals-city-sdk/src/` 存 scene V2 纯数据和校验；`packages/city-game-sdk` 仍管 Game Run，不写 City 持久化。Rust `creator_cities`/`creator_city_lifecycle` 持久化 City，`creator_session` 管任务，`creator_studio`/Host 路由同权威写面。只有 W07 依赖方向达到要求再迁移到 packages/city-engine；禁止 SDK import 应用路径、Engine import 具体 Game、Studio import Engine 私有路径（迁移期间显式列出兼容 facade）。

## 4. 核心合同：扩展 Scene，而非另建世界格式

### 4.1 身份与权威

- `cityId + cityRevision`：持久化 City 文档版本；不同 City 即使 seed 相同也不可共享编辑状态。
- `worldRevision`：生成布局/几何事实版本；修改景观颜色或运动速度不应强制重建几何。若现有实现对此术语另有规定，应沿用原语义，并另加 `sceneRevision`/digest 而不是改变既有定义。
- `sceneDigest`：规范化场景定义及精确资产/行为版本的摘要（不含每帧位置）。
- `taskId + previewId + candidateRevision`：当前编辑候选与运行实例身份；不以全局 latest 或 seed 代替。
- `entityId`：在其 owner scope 内稳定。渲染实例键可由 scope + entityId 构成；对象重建不改变持久身份。
- `installationId + runId`：游戏运行临时实体 scope；结束或卸载只清除对应游戏拥有的对象。

### 4.2 SceneDraft V2（建议扩展路径）

保留 V1 的 model / anchor / collider 语义和米/弧度单位。建议采用显式版本升级，V2 不应让旧验证器静默接受并丢弃未知字段。以下为最小设计草案，非当前 SDK 接口：

```ts
// 继续复用 SceneTransformV1、ModelAssetRefV1、ContentRef。
type AssetRefV2 =
  | { kind: 'model'; ref: ModelAssetRefV1 }
  | { kind: 'factory'; id: string; version: string; digest: string;
      params: Record<string, unknown> };

type MotionV1 =
  | { kind: 'orbit'; centerMeters: Vec3; radiusMeters: number;
      speedMetersPerSecond: number; phaseRadians: number; orientToPath: boolean }
  | { kind: 'path-follow'; pathId: string; speedMetersPerSecond: number;
      loop: boolean; orientToPath: boolean; phase01: number };

type PlacementV1 =
  | { kind: 'absolute' }
  | { kind: 'surface'; offsetMeters: number; allowedSurfaceKinds: string[] }
  | { kind: 'water'; offsetMeters: number }
  | { kind: 'air'; minClearanceMeters: number };

type SceneModelV2 = Omit<SceneModelObjectV1, 'asset'> & {
  asset: AssetRefV2;
  components?: {
    placement?: PlacementV1;
    motion?: MotionV1;
    animation?: { id: string; version: string; enabled: boolean; params?: Record<string, unknown> };
  };
};

type ScenePathV1 = {
  id: string; interpolation: 'polyline' | 'spline'; closed: boolean;
  pointsMeters: Vec3[];
};

type SceneDraftV2 = {
  schemaVersion: 2;
  objects: (SceneModelV2 | SceneAnchorObjectV1 | SceneBoxColliderObjectV1)[];
  paths: ScenePathV1[];
};
```

`Vec3` 应采用现有 SDK 米制对象结构；这里为简写，不新增第二套坐标格式。Asset factory 的 digest 指向受信的版本化实现及其合同，参数有严格白名单 schema。MVP 允许 world-owned 静态装饰物和无物理交互的动态 model；不可隐式把可视模型当 collider。动态碰撞体是后续独立能力，禁止偷偷通过运动组件移动旧静态碰撞体。

### 4.3 编译、校验与包兼容

- SDK：严格校验 finite 数值、类型、引用、唯一 ID、范围、闭环路径、版本与资产/动画兼容；拒绝未知行为和任意表达式。
- Host：校验 scope、grant、digest、引用存在、预算与候选版本；不相信 Agent 自称校验成功。
- Engine：验证真实空间事实、净空和可解析支撑面。`unresolved` 不算通过；景观允许显式的非碰撞纯视觉语义，但不能声称物理净空已验证。
- V1 读取保持兼容：转为 V2 时增加空 paths、默认 absolute、无运动，行为等价；旧客户端拒绝不能理解的 V2。不要静默降级。
- World Package 目前限制 GLB 为自身包引用（`contentPackageV2.ts` L157–169）。第一阶段工厂实例可由可信官方 catalog 精确版本解析；导出可移植包时，要么物化为校验通过的 GLB 并记录出处，要么在正式扩展包合同后携带明确的 factory dependency。若依赖无法离线解析则明确不可导出/不可安装，不以模糊 id 偷渡。
- 兼容已有 `city-world` manifest；新格式如需版本提升，必须同时更新 SDK validator、Rust gate、生成目录、install/export、golden fixtures 与旧版本读写策略。

### 4.4 对齐现有 Revision 合同、变更批次与快照边界

City 仍使用安全整数 `revision` CAS；Code Game workspace 使用 64-hex `gameRevision`，不统一成一个 number，也不能把不同对象的 digest 当作同一种 revision。候选 scene 使用单调 `candidateRevision` 与内容 `sceneDigest` 双绑定；digest 算法复用现有 canonical JSON / sha256 跨语言约定，域分隔、字段排序、数组顺序、米制数值及 -0 归一化通过 golden fixtures 固定。所有时间、ID、来源和预览状态应与内容身份分离。

```ts
// 设计草案：沿用现有 creator-city artifact，不新增平行 Task 类型。
type CitySceneCandidateRef = Readonly<{
  cityId: string;
  baseRevision: number;
  taskId: string;
  candidateId: string;
  candidateRevision: number;
  sceneDigest: string;
}>;
type CitySceneRenderReceipt = CitySceneCandidateRef & Readonly<{
  previewId: string;
  viewportInstanceId: string;
  generation: number;
  worldRevision: string; // 以既有实际类型为准；不得改变已发布语义
  status: 'rendered' | 'failed';
  diagnosticCodes: readonly string[];
}>;
```

这不是 Game `candidate:<id>:<digest>` sealed build 身份；同一个 Task 可以包含观察到的 scene receipt，不能拿 code build 记录为 City 证明。CitySnapshot 测试仍使用已冻结的几何快照。W01 明确 V4 snapshot 是否排除纯视觉景观（MVP 建议排除）；需参与空间/游戏查询的实体在正式 snapshot schema 版本及 digest 规则中显式纳入；不得更改 V4 摘要配方而不升级。预览派生位置不进入 sceneDigest。

### 4.5 W01 实施记录

City SDK 提供显式 V2 校验、V1 无损迁移、四种原子编辑操作以及 `oh-agent.scene.v2` 域的规范摘要。模型与路径可以在同一批次中按任意顺序创建，最终场景必须满足所有路径引用。默认绝对位置沿用 V1 的行为。路径上限为 128 条，每条 256 点，全场景 4096 点；编辑批次复用现有 Creator 预览限制，最多 128 项。工厂和动画参数的通用数据层限于有界标量记录，精确版本解析和参数白名单随官方资产目录接入。

Host 内嵌 QuickJS 通过 `scene.v2.validate` 和 `scene.v2.apply` 执行同一 SDK 合同。该阶段尚未增加 IPC、MCP 写入口或持久化迁移。现有 V1 API 和 V4 Snapshot 摘要配方继续生效，景观实体由后续 City overlay 持有。回退时可撤销 SDK V2 导出与对应嵌入入口，现有数据无需迁移。

验证记录：代码提交 `fb65d17d` 的 City SDK 测试通过 176 项、SDK 类型检查通过；Host 内嵌闸构建检查和 QuickJS 锁步测试通过，锁文件包含 27 个向量，其中覆盖 128/129 项批次边界。真实 Desktop 编辑、资源授权和保存链路按 W00/W03/W06 门禁验证。

## 5. Asset Registry 与生成式模型

### 5.1 现有飞机模型的提取

从 `apps/agent-city/ui/src/game/FlightVisuals.ts` 拆出不依赖 `FlightParams`、`FlightSimState`、`RaceCourse` 的资产构造部分。先保留算法、纹理与模型朝向，不调整视觉。将原类改为调用提取后的工厂；飞行游戏继续拥有圆环、比赛反馈、速度/舵面映射和输入逻辑。

建议逻辑接口：

```ts
interface TrustedAssetFactory<P> {
  descriptor: { id: string; version: string; digest: string; tags: string[];
    boundsMeters: Vec3; forwardAxis: '+X' | '-Z'; parameterSchema: unknown;
    supportedAnimations: string[] };
  create(params: P, resources: AssetResourceScope): {
    root: THREE.Object3D;
    animationBindings: ReadonlyMap<string, AnimationBinding>;
    dispose(): void;
  };
}
```

这是引擎内部受信工厂接口，不直接暴露 Three.js 对象给外部 Agent。飞机造型配方归官方资产内容，工厂加载/参数校验/资源生命周期归平台；迁移初期允许平台内受信内置注册，最终通过受控内容包或已编译依赖分发，不能借拆仓允许任意运行代码。

### 5.2 资产发现与复用

复用 `creator_capabilities_list` 发现类别，扩展生成式能力目录及 Host 查询。建议新增窄只读 `creator_asset_list/inspect`（或现有同义接口），支持关键词、tags、项目范围、版本、来源、尺寸、可用动画、参数 schema、兼容性、许可和分页。不可返回任意本机路径或用户私有资产。

项目 GLB、官方工厂、生成模型统一给 Agent 可引用的 `assetRef`；实际加载按来源解析。缓存键必须包含 digest、参数摘要、渲染配置；每个实例独立 transform/动画状态；共享 geometry/material 按引用计数释放，修改个体颜色时写时复制材质。

### 5.2.1 与 PR12 Template Registry 的复用边界

复用 `scripts/generate-creator-capabilities.mjs` 生成目录和 `--check` 锁步模式、`assets/creator/code-templates-index.json` 的来源摘要思路；不把飞机注册成 tower-defense/hello-city 这种 Game 模板。新增受信资产元数据源（建议官方资产目录 descriptor + 生成索引 JSON/TS），`assetId/version/digest/sourceKind/parameterSchema/animationIds/bounds/forwardAxis/license` 为必需。Rust 的读取与权限判定以同一生成数据和实际包注册为准；版本精确匹配，禁止仅凭 tag 或名称加载。每条 asset ref 应验证真实字节或可信编译版本，生成目录的来源 digest 不是动态载入任意 JS 的授权。缓存按资产内容 + params digest + render profile，资源从实例创建到销毁必须有唯一 owner/lease。

### 5.2.2 W02 实施记录

Agent 可调用 `creator_capabilities_list` 并传入 `category: "assets"`，从 `capabilities.factories` 取得官方工厂的 ID、版本、digest、参数和动画。Studio Host 返回同一份生成目录。生成器扫描审查过的 `*.asset.json`，对描述符、声明的引擎源码和锁定依赖计算摘要，公开投影只含资产元数据。SDK 通用解析器校验精确 pin 和资产自己的参数 schema，City 工厂注册表按 ID 和版本返回统一模型、动画绑定及释放方法。双翼飞机是首个登记的资产，支持 0.25–8 米的模型缩放半径、六位十六进制机身颜色及 `propeller@1`，每个实例独立持有网格、材质、贴图和动画状态。

验证采用 27 个 Host/SDK 锁步向量，并覆盖 MCP 离线目录、Host 资产分类、过期 pin 拒绝、颜色传递、模型边界和 Flight 外观/动画回归。SDK 测试使用一个灯具目录条目验证同一解析器支持独立的参数 schema。此批次未增加数据库字段或公开写入口。撤销本批次可恢复原 Flight 工厂及 V1 资产目录。City 场景挂载、动态行为和真实 Preview 集成继续受 W00 门禁约束。

### 5.3 编程建模通路（里程碑 C / W08）

优先复用已存在 Code Workspace 的源码 CAS、构建和受限 Runner，新增仅产出资产的模式，而非把生成代码当作 Code Game 安装。输入为参数 schema、seed、单位和有界几何 API；产物为 GLB（现有支持子集）或经正式批准的声明式几何格式、digest、bounds、统计和源码 provenance。

执行必须与主渲染线程和宿主权限隔离：无任意文件/网络/凭据访问、时间/CPU/内存/输出/顶点预算、进程树取消及清理。Node 超时和环境清理不是完整沙箱；未完成系统隔离之前，只开放受信工厂或受限声明式几何，不允许任意第三方 JS 执行。失败时保留上一个有效资产和 Preview，不覆盖正式场景。动态动作第一阶段由可信组件处理，不接受任意 JS 行为热加载。

## 6. Motion、Behavior 与统一世界运行

### 6.1 复用现有环境循环

提取 `cityAmbient.ts` 的 create/update/dispose 生命周期，结合 `systems/ambientSystem.ts` 的实例化、折线采样以及 CityEngine 现有帧循环。新增 `WorldBehaviorRuntime` 作为逻辑服务；单一引擎调度，不为每个实体创建 rAF、setInterval 或 Agent 后台会话。

第一版仅 `orbit` 与 `path-follow`，可选程序化 propeller 动画。轨迹按米制弧长/速度采样（样条需长度近似表，避免参数速度不均）；通过世界尺度适配将米转换为引擎单位，按资产前向轴旋转。建议以仿真时间和确定性 phase 推导位置，暂停不推进，编辑速度时保持当前 phase 或按明确定义重定位。渲染插值与仿真时钟分离。

```ts
interface WorldBehaviorRuntime {
  attach(scope: EntityScope, entityId: string, spec: ValidatedComponents): void;
  update(scope: EntityScope, entityId: string, spec: ValidatedComponents): void;
  detach(scope: EntityScope, entityId: string): void;
  tick(simulationTime: number, deltaSeconds: number): void;
  disposeScope(scope: EntityScope): void;
}
```

轨迹、速度、中心、phase、动画参数是持久化定义；每帧位置是派生运行状态，不每帧写 SQLite，不改变 City revision。MVP 重载从确定性 phase 恢复，不承诺离线期间真实连续模拟；以后若需要跨会话连续性再定义持久时钟/checkpoint。

### 6.2 世界与游戏隔离

景观在 City 环境时钟中运行，不需要 Game Run、比赛 HUD 或 Flight 安装项。进入 Game 后按产品策略继续/暂停背景景观（需显式实现并验证），游戏相机租约不影响 City 实体所有权。卸载 Flight 不删除景观；删除 City 或拒绝候选只释放对应 scope。环境车船、鸟群等以后可增量迁移，不在飞机 MVP 一次性重写。

### 6.3 空间规则

复用 `engine/surface` 查询、`CollisionIndex` 和 `surfaceFootprint` 中通用计算。飞行景观声明 air placement；轨迹需在可允许空间内，检查对地/建筑净空及资产 bounds，失败给出可修复诊断。离散采样只能报告近似验证，不能宣称经过连续碰撞证明；若要求严格净空，则使用有界 sweep 或保守包络，预算耗尽视为 inconclusive。默认不参与游戏伤害与车辆碰撞，后续另行扩展交互权限。

## 7. Creator MCP、Task 与 City 持久化

### 7.1 不另建 World Command API

保留 `creator_scene_preview` 对 Project 的 V1 调用及 `creator_project_commit`。建议为 City scope 增加同一操作词表的适配入口（扩展现有 `creator_city_edit_preview/commit` 或明确的 City scene 子能力），不要将 City ID 伪装为 projectId，也不要引入第二个全局编辑入口。

新增操作最小集：

| 操作 | 语义 |
|---|---|
| `scene.object.upsert/remove` | 延用现有操作，支持 V2 动态模型 |
| `scene.path.upsert/remove` | 新增/修改/删除可引用路径；删除前校验依赖 |
| `scene.object.components.patch` | 可选便利操作；若第一版无需局部 patch，继续 upsert 完整对象即可 |

每次命令批次为原子候选，先解析最终引用图再验证；允许同批创建路径与实体。对于同 Task 连续调整，绑定 `baseRevision + candidateRevision`，避免覆盖其他候选。`operationId` 复用现有幂等规则。

示意调用序列（目标设计，当前不可直接执行）：

```json
{
  "cityId": "city-example",
  "baseRevision": 7,
  "candidateRevision": 0,
  "operations": [
    { "op": "scene.object.upsert", "object": {
      "id": "scenic-airplane-01", "kind": "model",
      "asset": { "kind": "factory", "id": "official.aircraft.biplane", "version": "1.0.0", "digest": "<resolved-digest>", "params": {} },
      "transform": { "positionMeters": {"x":300,"y":120,"z":0}, "rotationRadians":{"x":0,"y":0,"z":0}, "scale":{"x":1,"y":1,"z":1} },
      "components": { "placement":{"kind":"air","minClearanceMeters":20}, "motion":{"kind":"orbit","centerMeters":{"x":0,"y":120,"z":0},"radiusMeters":300,"speedMetersPerSecond":25,"phaseRadians":0,"orientToPath":true}, "animation":{"id":"propeller","version":"1","enabled":true} }
    }}
  ]
}
```

示例版本、坐标、净空和 digest 为占位；Agent 必须使用目录返回的实际版本与 City 空间查询结果。

### 7.2 City 的持久场景模型

在现有 City 文档/存储机制下实现「不可变基础 World Package + City 自有 scene overlay」。基础包可继续按 digest pin；overlay 记录新增、覆盖、删除的受控对象与路径。对基础包对象的覆盖/删除应有稳定原始身份，不能依赖数组下标；若 MVP 只支持 City 新增自有对象，明确拒绝编辑基础包对象，后续再做 rebase。

每个 City 版本绑定 scene overlay digest 和所需资产引用。存储可采用现有 document_json 中的小型引用指针或现有 artifact store 的不可变内容，最终原子提交 City revision、引用和操作回执；不得将大模型字节塞进 SQLite JSON。基础包升级不得覆盖用户 overlay；发生 ID/版本冲突时提示重新绑定或迁移，保留旧版本可回退。

利用 `creator_session.rs` 的 Task、TargetRefs、确认、回执以及现有 `creator_cities.rs` / `creator_city_lifecycle.rs` 的 CAS。Agent 只能写 candidate；正式 City 持久化需用户确认或已有明确授权的任务策略，预览拒绝/取消不修改正式数据。禁止直接写底层 DB 或主引擎内部对象。

### 7.3 候选预览状态

`proposed → validated → applying → rendered → awaiting-review → committed/rejected`。`rendered` 需要来自实际 renderer 的回执，而非 Host 接收命令。失败保持 last-known-good candidate frame，附错误与可恢复操作。预览身份与提交证据绑定当前候选 digest，不能用之前版本截图批准新版。重启后按 scope/revision 恢复已提交世界；未提交候选按既有 Task 恢复政策保留或明确过期，不默默自动提交。

### 7.4 Host/MCP/UI 单一权威写面与调用矩阵

PR14 的教训：仅 MCP 工具可调用或 Host row 单测通过，不代表 Studio WebView 能调用。W03/W06 对每项新增/扩展能力同时检查五个面：工具 spec + 参数校验/权限、Host 权威事务、headless 与 Studio-present 路由、`apps/desktop/plugins.json` localCalls/预算、UI 调用及真实窗口测试。现有 `creator_city_edit_preview/commit` 的实际参数与路由由 W00 确认；表中“建议”不是当前已注册 API。

| 用户能力 | 现有基础 | W 扩展建议 |
|---|---|---|
| 查询资产 | creator_capabilities_list / PR12 catalog 生成机制 | creator_asset_list/inspect，或复用实际已有同义工具 |
| 创建/修改景观 | creator_scene_preview + City edit preview | 受 City scope 限定的 scene ops 适配器；baseRevision、candidateId、candidateRevision、operationId |
| 查看效果 | creator_scene_describe/inspect/capture | 以 cityId + exact candidate/preview 为目标，不查询全局 latest |
| 保存 | creator.task.confirm_save（creator-city 数字 revision）+ City commit | Host 核验 reviewed sceneDigest/render receipt → City CAS → 幂等回执；不得走 code-game 的候选换树 |
| 拒绝/撤销 | Task review、City preview 生命周期 | 仅丢弃候选或追加逆向定义操作；关闭资源；已提交撤销产生新 City revision |
| 修复 | PR11 criteriaRevision、repair diagnostics | 先支持明确错误后的有限补丁重试，不复用未经验证的 code-game push 自动执行机制 |

每批操作建议返回 `{candidateRef, previewId, validation, diffSummary}`，仅代表候选成立；Renderer receipt 另返回。`operationId` 同请求重放返回相同结果、不同请求冲突；ID 词表优先沿用两侧共同允许子集。未经验证的 renderer 消息不能授权提交，必须由窗口实例、候选身份、租约与 Host 已知请求核对。撤销/重做不把已丢弃的 previewId 重新激活。

### 7.5 持久化、恢复与并发测试约束

优先把小型 scene overlay 放入现有 City document 或现有不可变 artifact 引用，版本、overlay digest、asset refs、回执在同一权威事务提交。资源文件先校验/暂存再原子提交引用；异常时只能留下可回收未引用 blob，不产生悬空引用。禁止多个进程无锁读改写同一候选 JSON；若沿用文件通道，复用 PR14 跨进程锁模式或 SQLite CAS，锁序固定且不把长时 GPU/Node 操作放进事务。候选快照冻结，preview generation 仅 runtime，不修改已保存文档。启动恢复：从已提交 City revision + 精确资产 refs 构建；未提交候选须经 task/scope 校验后恢复或标记过期。City A/B 同 seed 也独立。拒绝、关闭窗口、Game uninstall、City archive 各自执行 owner-scoped 清理，不影响其他 owner。

**确认门禁建议**：编辑类 City 保存允许语义有效但明确标注近似净空的纯视觉景观；必须有与当前 sceneDigest 绑定的实际渲染观察和用户确认（或明确授权策略）。正式发布需要对应版本的兼容性/包完整性及证据门禁。不要把 Game 测试 verdict 或一张旧截图拿来替代 City 验证。

## 8. Live Preview 增量协调

### 8.1 当前实现到目标实现

现有 `useAgentScenePreview.ts` 构建 SceneDraft 并加载资产；`CityViewport.tsx` 的 worldScene effect 调用 `loadWorldSceneModels/Preview`、挂载 Group 并释放；`CityViewportPanel.tsx` 按 revision/previewId 设置组件 key。它们已提供良好预览入口，但不应直接作为连续实时编辑的增量协议。

目标：同一个编辑会话拥有稳定 viewport/engine 实例（例如以 cityId + editorSessionId + viewRole 为 key，而非每次 candidateRevision）。切换 City 或渲染 profile 等明确需要重建的场景仍可重建。正式世界与候选隔离保持不变，可保留 base 与 draft 两个视口实例；只要求同一个 draft view 内连续更新不重建整城。

```mermaid
sequenceDiagram
  participant A as Agent
  participant H as Host/Task
  participant S as Studio
  participant E as Draft CityEngine
  A->>H: Scene operations + base/candidate rev
  H->>H: validate scope/references/budget
  H-->>S: candidate scene + exact digest
  S->>E: reconcile(old, new, generation)
  E->>E: stage assets, diff, atomic scene swap
  E-->>S: rendered receipt / structured diagnostics
  S-->>A: describe / capture current candidate
  A->>H: next patch or request review
  H->>H: CAS commit after confirmation
```

`SceneReconciler` 按 scope + entityId 对比：新增 → stage asset/behavior；删除 → detach/dispose；transform/速度/颜色变更 → 原位更新；资产变化 → 准备新实例成功后替换；地形/道路变化 → 现有 planner 及布局生成路径，重新验证相关实体。模型加载异步取消和 generation token 必须防止旧请求覆盖新候选。失败时原子回滚，不留下部分创建实体或 GPU 泄漏。

### 8.2 UI 体验及 Agent 观察

- 保留三栏，左/中会话和 Chat、Live Preview 为主要工作区；通过现有 Task 卡片展示「寻找模型 → 生成候选 → 已渲染 → 待确认」。
- 支持选中飞机后对 Agent 说「再飞高一点」；稳定 targetRef 带 City/Preview/候选版本，不能依赖自然语言标签唯一性。
- `creator_scene_describe/inspect/capture` 扩展 City scope；capture 返回实际 candidateDigest、相机、worldRevision；inspect 返回资产/行为/变换、状态与诊断（定义与实时派生值区分）。
- 预览可以暂停、恢复、重置相位，且不修改正式场景。支持撤销/重做：以候选定义操作或版本快照实现，不逆推逐帧运动。
- 反馈区明确显示 loading/ready/failed、候选与正式版本、是否真实净空验证；不要把静态验证成功显示为实际渲染成功。

### 8.3 Reconciler 事务与生命周期（实现规范）

1. Host 发出合法候选定义、精确身份与资产引用；UI 捕获 request generation，旧回包直接丢弃。
2. 对比已渲染定义，不对比每帧 transform；按 entityId 计算 add/remove/change。路径修改更新所有依赖实体的采样表，纯速度/材质更新不加载模型。
3. 在临时资源 scope 中 stage 模型、行为与绑定；检查 cancellation、空间校验、引用、资源预算。若失败释放 stage，旧实例继续运行，当前 revision 不被标为 rendered。
4. 在帧边界原子切换映射/渲染实例/行为参数；删除对象先解除行为、拾取和 lease，再释放资源；更新尽可能保持当前 phase（若路径拓扑变化，按约定重投影/重置）。
5. 真实首帧/运行观察后上报 receipt，Host 按 cityId/baseRevision/candidateRevision/sceneDigest/previewId/generation 检查。旧 frame 不得证明新候选。
6. 关闭/切 City/过期/拒绝：取消加载、销毁该候选 scope；已提交 City 和其他 Preview 不动。记录资源数、runtime errors 与 planner 次数。

同实例增量不意味着在主 City 上直接改对象；保留 base 与 isolated candidate 双视图。`CityViewportPanel.tsx:92–135` 当前 key 包含 revision 或 previewId，W05 只对同 City 同编辑会话的场景 overlay 消除 remount，不能对换 profile/地形/City 的真实重建强行屏蔽。`CityViewport.tsx:93–106` 现有 Group effect 改为 scene session 持续 reconciliation；不要把 PR01 的 Code Preview 隔离窗口误改成共享窗口。

## 9. City / Game / Engine 拆分策略

复用 11 月 19 日两个拆仓 SPEC 的约束：CityEngine 留平台主仓，SDK/Host 不依赖具体内容，默认内置包 pin 版本和摘要，官方 trustLevel 不扩 API 面。

| 来源 | 应沉淀 | 应留在内容 |
|---|---|---|
| FlightVisuals | 资产加载、实例、动画 bindings、路径运动接口 | 飞机造型/纹理配方、飞行比赛视觉 |
| FlightSimulation / DrivingSimulation | 可选 Vehicle Kit 中参数化确定性运动；共享世界查询 | 默认手感、比赛规则、关卡和 HUD |
| CityAmbient / ambientSystem | 行为生命周期、时钟、实例化、采样、资源管理 | 默认热气球/水龙卷/船/云数量与布置 |
| Surface / Collision | 多层支撑、geometry index、sweep、净空、版本化纯算法 | 特定车辆尺寸与玩法阈值 |
| Mecha | 世界地形/占位查询、通用网格算法（可选 Kit） | 棋盘规模、Boss、技能和战斗策略 |
| CityEngine | 渲染、相机、世界几何、实体、规划、可信 port | Miami profile、主题、地标造型、航拍文案 |

建议终态：`oh-agent`（平台 + `packages/city-engine` + SDK/Runtime/Studio/Host）、`oh-agent-cities`（多个 City 工程）、`oh-agent-games`（多个独立 Game 工程）。共用资产可先作为官方内容包放在一个内容仓内管理，不急于增加第四个仓。City 和 Game 只依赖公开 SDK 与精确内容引用；Engine 不 import 游戏源码。预置包由 Desktop 构建 pin 版本/digest，用户数据与发行默认数据分离。

先做景观飞机闭环证明资产不属于 Flight Run，再按原拆仓 SPEC 完成反向依赖、打包、脚本、CI 和行为等价迁移。无需等任意建模沙箱或完整 Gameplay Kits 完成才拆仓。官方内容与社区内容用相同公开协议，但受信工厂与任意第三方代码的执行信任边界不能混淆。

## 10. 文件级实施清单与 PR 依赖

以下为目标触点，不声称每个文件必须修改；实施先读取 `AGENTS.md`、现有 schema/golden、完整调用链及目标分支。新增文件以建议名标识。

| PR | 范围 / 主要文件 | 验收 / 依赖 |
|---|---|---|
| W00 | 基线与回归：`FlightVisuals.ts`、`cityAmbient.ts`、`CityViewport.tsx`、现有 Studio tracker/测试脚本 | 固定 seed、模型/路径/资源基线；核对 PR01–14 和 B01–B07；冻结共用接口、真机回归门禁；不改变行为 |
| W01 | Scene V2 合同：`packages/agent-vitals-city-sdk/src/{types,validate,creatorCapabilities,contentPackageV2}.ts`、`scripts/generate-creator-capabilities.mjs`，Rust 对应结构 validator | V1 等价读取、严格 V2、引用原子验证、跨语言 parity；依赖 W00 |
| W02 | 飞机工厂与目录：`FlightVisuals.ts`、`creator_assets.rs`、`creator_studio.rs`，建议 `engine/assets/assetFactoryRegistry.ts` | Flight 现有行为不变；独立实例与动画资源安全；Agent 可查资产；依赖 W00，接口与 W01 协调 |
| W03 | City scene overlay + 候选：`creator_cities.rs`、`creator_city_lifecycle.rs`、`creator_projects.rs`、`creator_store.rs`、`creator_session.rs`、`creator_studio.rs`、`plugin_host.rs`、`apps/desktop/plugins.json`、Studio `useCreatorHostBridge.ts`/City 合同 | City scope CAS、同批引用、拒绝不持久化、跨城隔离、保存恢复、幂等；依赖 W01 |
| W04 | Motion/Behavior：`cityAmbient.ts`、`systems/ambientSystem.ts`、`CityEngine.ts`、`render/shared.ts`，建议 `engine/world/behaviorRuntime.ts`、`motion.ts` | 确定性 orbit/path-follow、phase/暂停、净空诊断、无 Flight Run 依赖；依赖 W01/W02 |
| W05 | Reconciler + Preview：`creatorSceneModels.ts`、`CityViewport.tsx`、`CityViewportPanel.tsx`、`useAgentScenePreview.ts`、`scenePreview.ts`、`projectAssetSnapshot.ts`、`previewEntityRegistry.ts` | 同候选 viewport 增量更新、稳定身份、取消竞争、真实 rendered receipt、资源回收；依赖 W02–W04 |
| W06 | Studio Agent 流程与飞机 E2E：`creator_agent_executor.rs`、`CreatorStudioApp.tsx`、`useStudioTasks.ts`、`StudioTaskPanel.tsx`、`WorkspacePreview.tsx`、相关 targetRef/任务合同 | 自然语言→真实飞行→连续调整→拒绝/保存→重启；复用现有确认与 Evidence 机制；依赖 W05 |
| W07 | 内容包闭环和外置准备：`contentPackageV2.ts`、`creator_content_v2.rs`、`creator_content_install.rs`、`creator_source_export.rs`、拆仓 SPEC 涉及脚本 | 可移植导出/安装、精确依赖、旧版兼容、用户 overlay 不被覆盖；依赖 W06；具体物理拆仓遵循既有 SPEC 前置 |
| W08 | 生成式模型：现有 Code Workspace/Runner、`creator_assets.rs`、SDK 模型 validator、生成源码工作区（新增窄模式） | 隔离、安全预算、生成资产注册、失败保留旧预览；依赖 W02/W05 及真实执行安全门槛 |

W01 与 W03 涉及 SDK/Rust schema 和同一持久化路径，按实际文件重叠串行合入。W02、W03、W04 可在接口冻结后部分并行，但 W05 需整合。W06 是首个产品闭环；W08 不阻塞官方资产景观交付，却是用户提出的编程建模路径完成条件。W07 与既有拆仓 PR 应合并规划，避免重复机械迁移。

每个 PR 必须提交：实际文件差异、复用接口、是否 schema migration、兼容/回退策略、测试命令与结果、未覆盖事项。涉及 Host/SDK/生成目录变更必须同时运行契约测试；禁止只靠前端 mock 或 Agent 输出宣称闭环完成。

### 10.1 PR 拆分后的工程交付标准（V1.1）

| PR | 必须新增/改造的具体能力 | 退出条件 / 禁止范围 |
|---|---|---|
| W00 | compare 最新 HEAD；跑 tracker 同类命令、候选 acceptance driver 与真机收尾；记录 Scene V1 golden、City planner 次数、Flight 外观/动画、资产资源计数；核实 City 路由、SDK/Rust validator 与 schema 入口 | B01–B04 共用链路门禁，B05 回归记录；性能基线和依赖图；不改引擎算法，bugfix 单独提交 |
| W01 | 纯 Scene V2 validator、canonical digest、V1 migration、typed scene ops、asset/behavior/path 引用校验及 Rust parity | 无损 V1 fixture；缺版本/未知字段/重复 ID/悬空引用/NaN/预算失败；不建新数据库 |
| W02 | 提取独立飞机 factory；复用 PR12 生成目录机制；MCP 与 Host asset discovery；模型资源 lease | 两实例独立动画/材质、无 Flight Run 依赖、原 Flight 外观与比赛不变；不迁移所有模型 |
| W03 | City scene overlay、candidate ref、City CAS、幂等、atomic ops、恢复和 owner scope | 跨 City 拒绝、同批 path/object、并发 CAS、崩溃恢复、拒绝不动基线；Host 单一写面、完整 descriptor |
| W04 | 受信 orbit/path-follow、phase、propeller、世界时钟、净空诊断 | 固定时间/seed deterministic；暂停/恢复/速度调整；非碰撞景观明确标记；不引入复杂物理 |
| W05 | 稳定 draft viewport、entity diff、异步取消、stage/swap、receipt、捕获 | 速度/颜色不重建城、不重载 geometry；A/B 逆序和关闭无串扰；真实 viewport 回执与资源基线 |
| W06 | creator-city Task/targetRefs/Review、操作目录发现、自然语言连续请求、保存重载；Studio 可直接使用 | LW-01–10 + LW-13–16 真机记录；必须不启动 Flight Game；不得用手写 JS 注入或截图 mock 代替 Agent 调用 |
| W07 | 内容 manifest/依赖精确 pin、导出安装、公共 SDK、反向 import 消除、现有拆仓 SPEC | 干净环境双 City、官方与第三方同接口、无 Game 特权、包版本回滚、旧数据兼容；物理拆仓独立机械 PR |
| W08 | 受限 asset generator 工作区、隔离 Runner、可重复输出、验证并注册资产、provenance | LW-12 + 安全边界测试；无沙箱不执行任意代码；生成失败不破坏当前世界 |

### 10.2 依赖与实施节奏

```mermaid
flowchart LR
  W0[W00 基线及收官门禁] --> W1[W01 合同]
  W0 --> W2[W02 资产工厂]
  W1 --> W3[W03 City 候选与持久化]
  W1 --> W4[W04 运动与行为]
  W2 --> W4
  W2 --> W5[W05 增量 Preview]
  W3 --> W5
  W4 --> W5
  W5 --> W6[W06 Agent 真机闭环]
  W6 --> W7[W07 内容独立化]
  W6 --> W8[W08 编程建模]
```

W07 与 W08 无硬依赖，可根据资源先做 W07；不要为了拆仓把 W02 资产生成引入不可控依赖。W08 的最小安全建模能力可单独在 W06 之后推进，但 V1.1 默认顺序 W07→W08。W01/W02 接口冻结后才并行实现；W03 与共享 Host schema 不并发改同文件。每个 PR 代码/测试/文档同提交，禁止只生成目录树、空接口或演示截图。每次交付记录 HEAD、实际触点、测试命令/设备、证据 digest、未通过项、迁移和回滚方案。

## 11. 测试、证据与验收

### 11.1 测试矩阵

| ID | 场景 | 通过标准 |
|---|---|---|
| LW-01 | 官方飞机复用 | Agent 搜索目录获得精确引用；不需要编写 Flight Game |
| LW-02 | 创建景观 | 真实 City draft renderer 内出现飞机；同一稳定 entityId 在两个间隔采样中位置改变，符合路径与速度容差 |
| LW-03 | 连续修改 | 高度、速度、颜色、数量可改；同 CityEngine/viewport 不重启；未修改实体保持身份和动画状态 |
| LW-04 | 保存/拒绝 | 拒绝候选后正式 City digest 不变；确认后 revision 单次递增；重复确认回执幂等 |
| LW-05 | 重载 | 重启后读取正式版本，资产/路径/行为恢复；按明示 phase 策略重新开始 |
| LW-06 | Game 解耦 | 卸载 Flight Game 后飞机仍飞；进入/退出 Game 不删除 City 景观 |
| LW-07 | City 隔离 | 两个同 seed City 并存，各自实体、任务、缓存 scope 无串线；拒绝跨 City targetRef |
| LW-08 | 非法输入 | 缺失资产、版本不匹配、未知行为、非有限值、路径悬空引用、越界/预算耗尽均有结构化诊断 |
| LW-09 | 异步竞争 | A/B 两个候选逆序加载、切城、关闭窗口时，旧结果不能覆写新场景，资源完整回收 |
| LW-10 | 兼容性 | V1 静态场景和既有官方 Flight/Driving 行为不退化；旧包拒绝不理解的 V2 |
| LW-11 | 包移植 | 在干净环境导入支持的 City 包，资产摘要和行为定义一致；缺依赖明确拒绝，不静默降级 |
| LW-12 | 编程生成 | 新几何安全产出并注册、创建并飞行；恶意/异常执行被隔离终止，正式 City 不变 |

V1.1 追加用例（前置回归与共享接口接线）：

| ID | 场景 | 通过标准 |
|---|---|---|
| LW-13 | 共用 Host 路由 | MCP、headless、Studio WebView 同权限与响应；descriptor 允许注册，未授权写拒绝；operationId 重放/冲突正确 |
| LW-14 | Task 确认 | creator-city 数字 revision 与 code-game digest 分流；当前 candidate/render receipt 才可确认；过期候选拒绝，双击/重启无重复提交；UI 正确刷新并进入 accepted |
| LW-15 | 证据真实性 | `executionOk=true` 无断言时不算 passed；零错误使用等值而非 ≥0；真实 City 快照身份、sceneDigest、视觉回执分开记录，旧帧和 synthetic 不冒充真实 |
| LW-16 | 运行隔离 | 并行 A/B preview，holdMs 归零、并发 ack/stop 不丢状态；City 景观不需要 runId；切换/卸载 Game、空 session City、关闭重开均可见且无污染 |

W00 复跑既有 Game 用例，W06 复跑涉及 City/Studio 共用链路的回归；只有具备真实执行的用例才能标为通过。若设备或环境限制导致测试未跑，状态为 blocked/not-run，不是 pass。


### 11.2 证据等级与实际运行

- 静态验证：schema、refs、资产完整性、预算。不得声称动画已运行。
- Headless/纯数学：固定 seed、sim time、路径位置/朝向、暂停和边界断言。不得代替真实渲染。
- 真实 renderer：记录当前 candidateDigest、viewport identity、entityId、时间序列、实际 frame/capture、失败诊断及资源计数。不能只凭一张截图证明飞行。
- 人工确认：对真实候选视觉和体验确认；与自动断言独立记录。复用现有 Scenario/Evidence/Review 合同，避免新建证据系统。

现有测试目录可复用：`packages/agent-vitals-city-sdk/tests/{scene,model,content-package-v2,city-instance,creator-conformance}.test.ts`，`packages/city-game-sdk/tests/lifecycle.test.ts`；Rust 单元测试位于相关模块。实际 npm script 与 CI 命令须从目标分支 package.json/工作流读取。已有 tracker 记录过 `cargo clippy -p agent-vitals-mcp --all-targets -- -D warnings`，本次没有运行。建议新增覆盖各 LW ID 的测试，特别是 Desktop 实际 viewport 的集成用例，而非只写 API 测试。

#### 11.2.1 景观飞机真实桌面验收脚本（建议按顺序）

| 步骤 | 用户操作 | 应记录的证据 |
|---|---|---|
| 1 | 打开独立 City（零 Agent sessions 也能显示基础世界） | cityId、revision、布局及 viewport 实例 |
| 2 | 说“创建一架飞机在天上飞，作为景观” | assetRef 精确版本/来源、结构化操作、candidateRef、实际场景首帧 |
| 3 | 观察两个或更多时间点 | entityId 相同、位置变化、仿真时钟/速度/轨迹容差、截图；没有 Game Run |
| 4 | “飞高一些”“飞慢一点”“增加两架” | 同 viewportInstanceId、candidateRevision 递增、未变实体 identity/phase；planner 次数不增 |
| 5 | 选中第二架改颜色/暂停或删除 | targetRef scope、精确对象更新、资源释放；其他飞机不受影响 |
| 6 | 故意提交非法引用/越界路径，再取消 | 结构化错误、last-known-good、正式 City digest 不变 |
| 7 | 确认、重复确认、重启 Studio | City revision 只递增一次、回执重放一致、重载恢复定义/phase 策略 |
| 8 | 在另一个同 seed City 创建同名对象 | 两城身份、资产共享只读、行为状态/候选隔离 |
| 9 | 进入并退出 Flight Game，卸载对应 Game | 持久飞机仍飞、临时 Run 实体清除、City revision 不因卸载改变 |
| 10 | 查看 W06 证据记录并拒绝另一候选 | screenshot/telemetry/candidateDigest 对齐；拒绝不改变已提交世界 |

手动操作与 MCP 回执必须在同一固定 build/HEAD 上；W00 的 Tower Defense 真机验收单独记录，不能替代这份 City 验收。

### 11.3 初始非功能预算（待基准实测）

建议小型内置资产冷加载 p95 ≤ 2s、热属性更新 p95 ≤ 200ms（从合法候选送达 renderer 到可见帧，不含 LLM 时间）、一架飞机不触发 City 规划器、连续增删 100 次资源计数回归稳定基线。初始动态景观限制可设 32 个实体、每路径 128 点、每候选沿用现有 128 ops 上限，但任何新限额必须与真实 SDK/Rust/设备预算对齐，不能提高现有硬限制。基准应声明机器、City 规模、画质、冷/热缓存及统计口径；性能建议不是已测结果或当前发布硬门槛。

### 11.4 资源预算与测量口径（实施前定标，建议值非既有约束）

| 项目 | 建议 MVP 上限/目标 | 验证方法 |
|---|---|---|
| 动态景观 | 32 个/候选；不提高已有 Scene 总对象上限 | 33 个时结构化拒绝，已提交世界不变 |
| 路径 | 128 点/路径；有限、闭环长度正，速度/高度依据城市允许范围 | 极端点数、重复点、非法浮点、零长度拒绝或诊断 |
| 增量批次 | ≤128 ops 且不超现有 Host 请求预算 | 超限原子失败，所有引用一致 |
| 资源 | 以现有 GLB/Scene/Host byte 限为硬上限；工厂新增独立顶点/材质/纹理预算需 W00 实测确定 | 超限在挂载前拒绝、引用计数回落、100 次增删无泄漏趋势 |
| 帧内行为 | 单一引擎 tick；记录 p95 tick/render 开销与掉帧 | 同设备/画质/seed 与基线对照，不能由纯 headless 推断 GPU 性能 |
| 实时反馈 | 冷资产 p95 ≤2s；合法候选到可见热更新 p95 ≤200ms | 至少记录样本数、冷/热缓存、设备与 City 规模，单独记 Agent 推理时间 |
| W08 | Runner 超时/输出上限 + 系统级 CPU/内存/网络/文件隔离，数值由真实沙箱环境确定 | 恶意/异常输入受控失败、无泄漏/无外部写、取消后旧场景保留 |

预算未定标前不得降低现有硬门槛或声称性能已达标。原版 10KB 生成式模型源码目标可作为 W08 后续内容优化项；源码大小不能代替几何、GPU 或执行资源预算。

## 12. MVP 范围和最终决策

**里程碑 A：内置资产 + 动态场景 + 实时预览（W00–W06）。** 用户能通过连续对话创建、调整、删除景观飞机，并保存与重载；不依赖 Flight Game。完成 LW-01–10 与 LW-13–16，真实桌面记录为必需。只支持 orbit/path-follow 与简单动画，暂不追求任意代码。

**里程碑 B：可移植内容与独立项目（W07）。** 默认 City/Game 可通过公开合同维护、发布及安装，包依赖固定，兼容旧内容与用户数据。完成 LW-11。拆仓仍需遵循现有前置门槛（Studio 无深路径 import、CI 打包复现、回归基线）。

**里程碑 C：Agent 编程建模（W08）。** 在受控的模型生成工作区生成新资产并直接在当前 Preview 中替换/实例化，完成 LW-12。安全隔离未达标时先发布 A/B，不以未隔离任意 JS 作为降级方案。

最终判定不是新建了多少模块，而是新增任何一种景观（轮船、飞鸟、机器人、参数化建筑）是否可以复用同样的「发现资产 → 创建实体 → 绑定行为 → 增量预览 → 确认保存」链路；新增 Game 是否只需要 SDK 与内容包，不再向平台引擎添加专属分支。

## 13. 源码证据索引与相关设计文档

所有链接固定在审查 SHA；引用文件只证明其可见实现，非完整调用链的运行结果。

- [Creator MCP：creator_studio.rs](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/crates/agent-vitals-mcp/src/mcp/creator_studio.rs)
- [Scene/Asset 合同：types.ts L163–228](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/packages/agent-vitals-city-sdk/src/types.ts#L163-L228)
- [能力目录：creatorCapabilities.ts L67–90](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/packages/agent-vitals-city-sdk/src/creatorCapabilities.ts#L67-L90)
- [World Package：contentPackageV2.ts L46–175](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/packages/agent-vitals-city-sdk/src/contentPackageV2.ts#L46-L175)
- [GLB 校验：creator_assets.rs](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/desktop/src-tauri/src/creator_assets.rs)
- [飞机模型：FlightVisuals.ts](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/agent-city/ui/src/game/FlightVisuals.ts)
- [动态环境：cityAmbient.ts L293–362](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/agent-city/ui/src/engine/cityAmbient.ts#L293-L362)
- [车辆、船、云：ambientSystem.ts](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/agent-city/ui/src/engine/systems/ambientSystem.ts)
- [City 文档：creator_cities.rs L65–105](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/desktop/src-tauri/src/creator_cities.rs#L65-L105)
- [City 生命周期：creator_city_lifecycle.rs](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/desktop/src-tauri/src/creator_city_lifecycle.rs)
- [Scene 候选：useAgentScenePreview.ts](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/creator-studio/ui/src/features/preview/useAgentScenePreview.ts)
- [模型加载：creatorSceneModels.ts](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/agent-city/ui/src/game/activity/creatorSceneModels.ts)
- [Viewport：CityViewport.tsx L93–106](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/agent-city/ui/src/viewport/CityViewport.tsx#L93-L106)
- [Studio viewport key：CityViewportPanel.tsx L92–135](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/creator-studio/ui/src/features/city/CityViewportPanel.tsx#L92-L135)
- [CityEngine 依赖：CityEngine.ts L24–82](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/agent-city/ui/src/engine/CityEngine.ts#L24-L82)
- [Creator Studio 改造执行计划（最新 tracker）](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/docs/CREATOR_STUDIO_REFACTOR_EXECUTION_PLAN_2026-11-27.md)
- [City 拆仓优先级 SPEC](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/docs/CITY_REPO_SPLIT_PRIORITY_SPEC_2026-11-19.md)
- [内置游戏 SDK 迁移 SPEC](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/docs/CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC_2026-11-19.md)
- 用户提供的《CREATOR_STUDIO_CODE_REVIEW_AND_REFACTOR_PLAN_2026-11-27.md》：统一创作流程、可信 Host、Candidate/Test Evidence、City/Game 解耦。本文作为补充 RFC，不替代其安全与验收要求。

### 13.1 V1.1 增补证据索引（固定 HEAD）

- [V1.0 → V1.1 compare（25 commits）](https://github.com/Oh-Agent-AI/oh-agent/compare/157748c3d55a4a8e02699dd1b356aecb83d0970f...6f74a090e319b928c017d798d7718c8cf6dbd00c)
- [PR14 交付](https://github.com/Oh-Agent-AI/oh-agent/commit/dea20fba)；[试玩修复](https://github.com/Oh-Agent-AI/oh-agent/commit/6557a383)；[真机 CAS 接受记录](https://github.com/Oh-Agent-AI/oh-agent/commit/c2861c73)；[最新路由修复](https://github.com/Oh-Agent-AI/oh-agent/commit/6f74a090)
- [Candidate Workspace CAS 与回执](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/crates/agent-vitals-mcp/src/mcp/creator_code_candidate.rs#L1179-L1289)
- [Task/repair/确认桥（B01/B06）](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/crates/agent-vitals-mcp/src/mcp/creator_session.rs)
- [Studio 创建与路由](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/creator-studio/ui/src/app/CreatorStudioApp.tsx#L513-L535)
- [Task scope 与 confirmSave](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/creator-studio/ui/src/features/agent/useStudioTasks.ts)
- [Code Game build/preview](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/creator-studio/ui/src/features/preview/CodeGamePreviewPanel.tsx)
- [holdMs 修复](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/agent-city/ui/src/game/codeGameHost/useCodeGamePreview.ts#L273-L325)
- [MCP 跨进程锁](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/crates/agent-vitals-mcp/src/mcp/creator_code_playtest.rs#L135-L160)
- [Host playtest/snapshot](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/desktop/src-tauri/src/creator_code_game.rs)
- [真工作区验收 driver（B02）](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/crates/agent-vitals-mcp/tests/acceptance_candidate_chain.rs#L85-L167)
- [Scenario 合同](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/packages/city-game-sdk/src/testing/scenario.ts)
- [注册模板索引](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/assets/creator/code-templates-index.json)
- [Binding Resolver](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/desktop/src-tauri/src/creator_projects.rs)
- [Plugin descriptor](https://github.com/Oh-Agent-AI/oh-agent/blob/6f74a090e319b928c017d798d7718c8cf6dbd00c/apps/desktop/plugins.json)

**审查限制**：V1.0 通过 GitHub 读取原固定 commit 的目录树、重点源文件及跟踪文档；V1.1 重新读取最新 HEAD、两份 compare、12 条提交、执行 tracker 和重点源码，并以差异清单确认未修改的旧世界模块，未逐个审计所有源文件、未验证当前机器的未提交工作区、未运行回归测试。具体调用命名、包版本、预算、PR 划分为设计建议，实施时优先复用现有等价接口，不得重复建设。若最新分支已完成任一 W 项，改为回归覆盖并记录证据。


## 14. Codex 执行指令（可直接作为 W00 任务）

先读取本 RFC、仓内 Creator Studio 执行 tracker、AGENTS.md 及原拆仓 SPEC。以最新 dev 为实际工作基线；报告其 SHA 与本 RFC 差异。不要重做 PR01–14，不把 W 系列和旧 PR 编号混用。先完成 W00：核对 B01–B07，跑可运行的回归测试、标注真机验收缺口，记录 world/scene/asset/preview 的真实依赖与性能基线；对 B01–B04 的共用链路阻塞采用独立 bugfix，不扩大旧计划范围。冻结 W01 的数据合同、W02 的工厂边界后依赖顺序推进 W01–W06。每个 PR 输出实际文件差异、迁移、回滚、测试证据和未验证事项。首个产品验收：自然语言创建景观飞机，持续运动、同 Preview 增量调整、确认保存、重载、卸载 Flight 后仍飞。未执行真实桌面验收不得标记 W06 完成。W07/W08 分开评审，不将任意代码执行或物理拆仓提前混入 W01–W06。

## 2026-12-03 状态对照（branch claude/city-game-decouple-phase1@f7e4847d）

本节来自解耦第一阶段审计（`CITY_GAME_DECOUPLING_PHASE1_AUDIT_2026-12-03.md`，基线 `dev@3928ee49`），
只回填固定基线 `6f74a090` 之后经代码核实的实际进度；本文编号、验收标准与 W 定义均保持原样，
「未声称 Living World 已实施」的头部声明描述的是固定基线状态，不适用于以下回填。

### W 系列实际进度（审计核实）

- **W01（Scene V2 合同）/ W02（工厂 + Asset Stage）/ W04（Motion 核心）done**；
- **W03 / W05 / W06 partial**：数据面与接线已通，真机 E2E 与 golden 冻结未闭合；
- **W00 partial**（真机门禁 B01–B04 未闭合）；**W07 / W08 not-started**。

### 解耦第一阶段与本文架构裁决的对应

- **`packages/agent-vitals-asset-runtime` 已落地**：Asset Stage / 场景模型工厂（含 W02 双翼机 `createAircraftModel` 工厂链）/ `renderCanvas` 单源迁出，渲染行为不变、W02 factory digest 契约不变，首日即承载真实代码——符合 §3「禁止以空壳 package 代替功能交付」。
- **依赖方向消除进行中，city-engine 包化仍按 §3.1 依赖门槛推迟到 W07 后**（与两份 2026-11-19 SPEC 的 PR-02/03 时序表述冲突时以本文为准）：候选场景中立 DTO（city-sdk `scene-runtime`）、布局转换与单位纯计算口（`layout-adapter` / `scale`）、道路拾取谓词与结构化引擎 port（`nearestRoadTarget` 等 + `SceneTargetEnginePort` / `ColliderViewportEnginePort`）、生成器版本契约（`generator-version`）、视口基线泛型 port（`SceneBaselineEngine`）、补丁契约（`plan-patch`）与 `ViewportEngine` 中立宿主 port（`viewport-engine`）已进 city-sdk 各公开子入口；**planner 与候选引擎本体留 apps/agent-city**。
- **勘误**：`planPatch.ts` 是 876 行规划补丁引擎，不能按早稿「薄词表下沉」处理（审计 PR-3e 第一刀后 `PlanPatchV1` 类型族已单源迁入 city-sdk `plan-patch`，套用/宽容校验/重定位实现仍在引擎）；`worldSceneCandidateLayer` / `worldSceneReconciler` 含渲染职责，不进 data-only city-sdk。
- **宿主与应用侧**：desktop 嵌入闸改从 city-sdk 构建（`gate` / `embedded-gate` 公开入口），不再直读 creator-studio 源码；`plugin_host.rs` 的 `"creator-studio"` 权限/生命周期特判保留为显式债项。agent-city 对 `city-game-sdk` / `city-game-runtime` / `city-sdk` 的 61 条深路径 import 改为 package.json 声明依赖 + 公开入口（余 5 条带论证留债）。
- **依赖边界守卫**：`scripts/verify-decoupling-boundaries.mjs` + `scripts/decoupling-boundaries.baseline.json` 接 CI（verify.yml `city_guards`）；守卫账本 130 → 22 条（app→app 16 → 13）、0 新增。

### 阻塞项不变

- **W00 真机门禁（B01–B04）未闭合**，§1.3 逐条仍有效。
- **G 组 golden 冻结待产品/视觉复核**（coastal 回归已由 `1bfe2219` 修复，golden 未动）——这是 W03/W05/W06 partial 转 done 的前置之一。
- 拆仓前置不变：R4a（relay 资产渠道解耦前 relay 不迁移）与 R5（在途 preview 隔离 PR 先合入）。

### 已知既有问题（dev@3928ee49 同样失败，非解耦分支引入，勿当作新回归）

`verify-city-baseline.mjs` 30/30 blocks；`verify-city-ground-surface.mjs` `CITY_GENERATOR_VERSION 7 ≠ fixture 6`；`verify-creator-city-navigation.mjs`「关联场景对象」按钮遮挡「导出城市源码…」点击超时。
