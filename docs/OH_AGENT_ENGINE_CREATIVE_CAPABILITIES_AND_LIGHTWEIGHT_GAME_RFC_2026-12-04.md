# Oh Agent 统一创作引擎与轻量游戏包架构 RFC

**Engine Core · Creative Kits · Lightweight Game Packages**

| 属性 | 内容 |
|---|---|
| 版本 | v1.0 Proposed |
| 日期 | 2026-12-04 |
| 审查基线 | `dev@3928ee49`；`claude/city-game-decouple-phase1@3659a74a`（此前已核查的快照） |
| 适用范围 | Living World Engine、City/Game 解耦、Creator Studio、SDK、Host、官方内容包 |
| 决策关系 | 补充 Living World Engine RFC v1.1 第 9 节；建议修订 City/Game 迁移 SPEC 的 PR-04、PR-08 及相关接口归属 |
| 状态 | 架构提案与实施计划，未修改仓库，未独立执行测试 |

## 0. 摘要与待批准决策

Oh Agent 的长期目标不是将四个官方玩法简单地从 City 应用搬进四个 npm 包，而是建立一套面向 Agent 的统一创作引擎，使 City、Game、Story、Model 能够复用同一套场景、资产、运行时和创作能力。

**Engine Core 提供基础原语，Creative Kits 提供可组合的高级能力，内容包只负责自身的资产引用、参数、规则与表现。**

Game = Capabilities + Assets + Rules。官方游戏是公共 SDK 的参考实现，不享有第三方创作者无法使用的私有 API。受信内置实现与不受信第三方代码可以采用不同执行隔离策略，但不得因此扩大官方游戏的业务权限或写入边界。

本 RFC 建议批准以下决策：

- D01：Cinema 是通用创作能力，不是普通 Game。Miami 航拍预设属于 City 内容。
- D02：通用飞行、驾驶、追逐相机、空间查询与放置能力应逐步成为可复用 Kit，不与比赛规则绑定。
- D03：广义 Living World Engine 包含 Core 与 Creative Kits；不得形成一个依赖所有 City/Game 的巨型模块。
- D04：官方内容包使用版本化公开契约，默认包精确 pin 版本和摘要；共享运行时不重复打进每个游戏包。
- D05：维持现有 W03–W06、COMM-02、Candidate、可信确认、Workspace 与 PROC 的单一权威链路，不为 Kit 新建平行系统。
- D06：先修订分类和依赖边界，再按实际复用需求提取实现，避免阻塞整个 PR-08；完整行为系统与电影编辑器不作为本轮拆仓前置。

## 1. 背景与现状

此前 `dev@3928ee49` 的 City Golden 海岸规划回归已获得四组原基线匹配的记录；全量回归、真机验收仍应以对应构建及实际证据为准。解耦分支 `3659a74a` 已领先该 dev 快照 79 个提交。其审计文档记载边界账本由 130 条降至 17 条，四款内容包已有初步迁移，Asset Runtime 和公开 SDK 入口已有抽离。上述是历史源码、提交与文档记录，不等于最新远端状态、已发布能力或独立复测通过。

| 当前模块/目录 | 已有基础 | 尚待澄清或收口 |
|---|---|---|
| `packages/agent-vitals-city-sdk` (`@oh-agent/city-sdk`) | scene-runtime、layout-adapter、det-math、scale、asset-recipe 等公开入口 | 区分 City 内容契约与真正通用运行时 |
| `packages/city-game-sdk` (`@oh-agent/city-game-sdk`) | 游戏 API、host、protocol、surface、testing | 按真实宿主能力开放，不能把 manifest 声明当成实现 |
| `packages/agent-vitals-city-game-runtime` | Game Runtime 基础 | 不得反向依赖 Miami 等具体内容 |
| `packages/agent-vitals-asset-runtime` (`@oh-agent/asset-runtime`) | 共享资产运行时和 Asset Stage 抽离 | 统一 City/Project/Candidate 资产 scope 和资源生命周期 |
| `packages/agent-vitals-narrative-sdk` | 叙事相关契约 | 后续复用对话、演出与事件，不强行合并状态模型 |
| `games/miami-flight` | FlightSimulation、FlightCollision、RaceCourse、RaceMission、profile port | 控制器可复用；真实渲染/宿主接线仍有留债 |
| `games/miami-driving` | 固定步车辆内核、连续环境、VTOL、相机与碰撞相关模块 | surface 后续抽离；CarVisuals、streetLights 等应用内接线 |
| `games/miami-mecha` | 战棋规则内核、回合、AI、存储契约 | 真实宿主、资产与 UI 接线；无需把战棋规则沉入 Core |
| `games/miami-cinema` | 航拍数据、manifest、HUD 冒烟 | `defineGameV2` + finish 不适合电影；真实相机仍由 CityEngine 驱动 |

现有迁移已将大量规则代码单源化，并通过 re-export shim 保持消费者兼容。这是好的渐进式策略；不应撤销这些迁移。但「独立 Package」不等于「全部代码都应归属该 Game」，也不等于能够独立安装与运行。

## 2. 总体架构与依赖方向

```mermaid
flowchart TD
    S[Creator Studio / Agent / MCP / Coding] --> P[公开 SDK / Capability Descriptor]
    S --> H[Host: Task / Grant / Candidate / Build / Test / Confirm]
    C[City / Game / Story / Model 内容] --> P
    P --> K[Creative Kits]
    P --> E[Engine Core]
    K --> E
    H --> R[受控 Runtime / Adapter]
    R --> E
    R --> K
    E --> I[Three.js / Web / Native adapters]
    H --> I
```

图中箭头表示调用或依赖方向的逻辑约束，而非当前源码 import 图。Host 与 Runtime 的调用通过明确 port 和授权实现，不由内容直接调用特权 Host API。内容的注册、加载与版本解析由装配层完成，Core 不 import City、Game、Studio 或具体内容包。SDK 是公开接口与契约的边界，不一定包含具体运行实现；底层纯算法可以先位于既有 SDK 公开入口，待稳定后再归入独立包。

### 2.1 Engine Core：精简、稳定、内容无关

| 子系统 | 职责 | 禁止混入 |
|---|---|---|
| Scene / Entity / Transform | 稳定 ID、组件、层级、坐标、生命周期、增量更新 | Miami 地标、具体游戏关卡 |
| Render | 帧循环、场景装配、资源绑定、真实渲染回执 | 比赛胜负、电影文案 |
| Asset | 资产引用、加载、缓存、lease、生命周期 | 特定邮轮、飞机造型默认值 |
| Spatial / Physics | 空间索引、地面/支撑、扫掠碰撞、净空 | 车辆比赛阈值、特定棋盘尺寸 |
| Motion | 路径采样、插值、运动更新、可暂停状态 | 自动巡航的具体时间表 |
| Camera | 投影、相机状态、基础控制、所有权 port | 航拍线路、游戏镜头偏好 |
| Clock / Event | 单调时间、固定步 tick、事件及订阅 | 具体剧情条件、玩法事件意义 |
| Input | 设备无关动作、焦点与输入 ownership | 赛车键位方案、具体操作提示 |

不得为通用能力另建与 W05 竞争的 Entity Map 或全局 scene store。资产 Runtime 可继续是独立共享模块，并非必须物理放进 Core。

### 2.2 Creative Kits：高级、可组合、可选用

| 能力 | 复用的原语 | 第一阶段建议 |
|---|---|---|
| Placement Kit | Transform、Surface、Physics | 贴地、承托面、水面/空域，默认放置与驾驶状态分离 |
| Camera Kit | Camera、Motion | 跟随、环绕、自由视角、追逐相机及净空 |
| Cinema Kit | Camera、Timeline、Render | 镜头规划、播放、字卡、录制导出 |
| Controller Kit | Input、Physics、Motion、Camera | 飞机/汽车可复用控制；船舶、步行后续 |
| Modeling Kit | Geometry、Asset | 参数化建模、Recipe、Build、验证、注册 |
| Navigation Kit | Spatial、Motion | 通用路径查询；城市路网语义由 City 提供 |
| Animation Kit | Clock、Asset、Transform | 动画绑定、播放、seek、实例化 |
| Timeline Kit | Clock、Event | 关键帧、序列、调度、回放；不同时间域适配 |
| Environment Kit | Scene、Clock、Render | 昼夜、灯光、水体、天气；具体主题留内容 |
| Interaction Kit | Entity、Spatial、Event、Input | 点击、区域进入、使用、登乘 |
| Behavior Kit | Entity、Motion、Event、Timeline | 巡逻、跟随、状态机、目标驱动行为 |
| Narrative Kit | Event、Timeline、State | 对话、角色状态、分支、演出 |
| Presentation Kit | Render、Audio、UI port | HUD、字幕、特效、音频、提示 |

核心原则：只有证明具有跨场景复用价值的机制才抽离。通用网格算法可作为可选 Kit；Mecha 的战斗数值、敌军战术和回合机保持内容侧。不要为了统一而抹去算法的领域约束。

### 2.3 内容与创作基础设施

City 定义世界主题、布局、地形、地标、初始实体、自然运行规则和内容引用；Game 定义玩法状态、交互目标、分数、胜负、关卡及独特表现；Story 定义剧本、角色关系和叙事规则；Model 定义模型源码、参数和版本化资产。Cinema 是表现能力，电影序列可以独立保存为作品数据或作为 City/Game/Story 的资源，但不必新增一种顶层 Studio 页面，也不要求创建 Game Run。

Studio/Host 提供 Workspace、Git、任务、计划、权限、Candidate、预览、构建、测试、发布、安装、Remix。它们不属于运行时 Kit，仍使用现有任务及存储系统。

## 3. 能力归属审查：官方游戏轻量化

| 游戏 | 留在游戏包 | 迁往公共能力 | 仍需验证的边界 |
|---|---|---|---|
| Flight | RaceCourse 的比赛布局、RaceMission、穿环、计时、计分、胜负、专属 HUD | 参数化 FlightSimulation、FlightCollision 中通用查询、Aircraft Controller、追逐相机 | 真实驾驶与景观 Motion 不同；单位转换只发生一次，保留固定步行为 |
| Driving | 任务、赛道、评分、独特驾驶手感配置、HUD | Vehicle Controller、碰撞/地面查询、SafeRecovery 中通用算法、追逐相机 | 特定车辆 footprint 参数随内容；streetLights 与渲染 port 不直接搬到 Core |
| Mecha | 回合状态、战斗、技能、棋盘规则、战术 AI、敌方策略 | 通用移动、资产/动画、空间查询；可选网格/寻路 Kit | 不把战棋棋盘或战斗规则当作引擎实体标准 |
| Tower Defense | 波次、经济、塔及敌人规则、胜负 | Entity spawn、Motion、目标查询、计时器、通用特效 | 投射物和伤害机制只有跨玩法复用证据时才提炼 |
| Cinema | 无须 Game 包；Miami 主题、镜头风格、字卡数据留 City | Cinema Kit、Camera、Timeline、Capture/Export | 现有工具栏与影片导出不回归；不占 Game Run 槽位 |

### 3.1 Cinema：本轮优先纠偏

现状：`games/miami-cinema/src/index.ts` 使用 `defineGameV2`，只发布 HUD 数据并以 `content_preview_complete` 结束；`apps/agent-city/ui/src/engine/cityCinematic.ts` 仍生成真实镜头路径，`cityCinematicData.ts` 与游戏包数据并存，以测试防止漂移。真实航拍未迁至 sealed game。

建议：不要为 Cinema 接入 Game finish 或 sealed game 安装链路。先更新迁移分类并保留现有入口；公共镜头曲线、字卡调度、播放和捕获机制归 Cinema Kit，City 提供地形/地标/城区数据与预设。具体航线选择是 director 策略，可注入不同 City 或 Game 实现；不能将 Miami 海岸假设推广为所有世界。

迁移步骤：

1. 查清 `miami.cinema` 的活动注册、命令、manifest、存档引用、工具栏及 `film.worker.ts` 导出路径，制定兼容映射。
2. 将航拍预设单源化，建议归入现有 `worlds/miami` 的 cinema 资源目录；保留原 canonical digest 和数据一致性测试，旧 ID 必要时兼容读取。
3. 先以纯函数形式抽离通用曲线/镜头计划与字卡调度，再接入 Camera port、Timeline port；不要求本轮完成完整视频编辑器。
4. 通过显式相机 lease 管理 Cinema、Game、自由视角及模型视图竞争；停止、取消、切换或异常后恢复原相机/环境状态。电影预览默认不写入正式 City 时间或位置。
5. 验证长/短片时长、镜头轨迹、昼夜区间、字卡、导出、取消、重进与无 Game Run；验证非 Miami 世界的可用策略或明确不支持原因。
6. 只有完成等价接线并核对历史引用后才删除旧 Game 注册与 shim。已经迁入的 `games/miami-cinema` 不应在同一提交直接无条件删除。

### 3.2 Controller：先单源后复用

目前 Flight 与 Driving 的领域内核已在各自内容包中单源化。这是迁移中间态。下一步应把确定性控制内核与比赛规则的输入输出分离，而不是一次性重写所有物理。

- 保持 fixed-step、单位（米/秒/弧度）、碰撞预算、种子和恢复语义，基于已有 GR-04 轨迹 digest 做前后对照。
- 通用 Controller 可服务自由驾驶、自动巡航、飞行比赛、运输任务。控制器运行实例属于明确 entity scope，不天然属于 Game Run。
- 城市中自主巡航使用 Motion/Behavior；玩家接管使用 Controller，接管前暂停自动运动，退出后按策略恢复，禁止两个系统同时写 transform。
- Game 可以租用世界中已有载具或生成自己的临时实例。游戏退出只释放自身 lease/实体，不删除持久城市载具。
- `VehicleChaseCamera`、camera-clearance 和通用 input port 从 Flight/Driving 共享，避免 Flight 依赖 Driving 游戏包。驾驶手感参数保留为版本化 preset。
- 不强制引入新的完整物理引擎、ECS 或重写 Three.js；先复用现有 surface 与碰撞算法。

## 4. 轻量游戏包规范（目标）

```text
island-flight/
  game.manifest.json      # 版本、入口、兼容 SDK、能力、权限、预算
  config.json             # 玩法参数及关卡配置（可选）
  src/
    rules.ts              # 特有玩法
    scoring.ts            # 特有评分
  assets/                 # 自有资产或精确引用清单
  tests/                  # 确定性与玩法测试
  README.md               # 创作、构建、安装、Remix 说明
```

以下是拟议的声明式表达，不是当前 manifest schema 或可运行 API。实施时应先核对现有 Manifest V2 与公开 SDK，采用兼容扩展而不是替换协议。

```json
{
  "name": "Island Flight",
  "controller": "aircraft",
  "asset": "official.aircraft.biplane",
  "camera": "chase",
  "rules": {
    "type": "checkpoint-race",
    "timeLimit": 120,
    "checkpoints": 8,
    "scorePerCheckpoint": 100
  }
}
```

发布时资产 ID 需要解析为实际版本、digest 与授权引用；Controller/Cinema 等能力也应声明兼容版本。简单模板允许修改参数，复杂玩法仍允许 TS/JS 代码，二者属于同一 Game 类型，不创建新的产品分类。开发态使用本地依赖与源码监听，发布态使用锁定的 SDK/能力版本及可验证 build。

### 4.1 运行、打包与隔离

| 原则 | 实施要求 |
|---|---|
| 公共能力可复用 | Host 提供版本化公开 port；游戏只持有受限上下文，不能拿任意 Three.Scene/DB 特权 |
| 不重复打包 | Host 共享引擎实现与可复用资产；sealed build 检查依赖闭包。当前若 bundler 内联公共代码，不得声称安装体积已减少 |
| 可移植 | 内容包仅依赖公开 SDK 与明确 capability/asset pins，不硬编码 Miami ID 或本机路径 |
| 最小权限 | capability 可用性与 grant 权限分别判定；声明需求不自动授权 |
| 生命周期 | Game run 拥有自身状态、临时实体与 lease；结束释放，不改变 City 持久状态 |
| 独立版本 | 兼容版本检查、安装及迁移；失败保留旧可用版本，Remix 不修改原作品 |
| 安全构建 | 代码沙箱、CPU/内存/时间/资源预算、确定性或可重复构建、依赖审计；不支持则明确拒绝 |

## 5. Agent 能力发现与接口合同

不另建与 MCP、SDK、CreatorCapabilities 并行的执行框架。建议扩展已有能力目录，使 Agent 在规划前发现 capability 的可用范围、版本、schema、权限、适用 artifact、依赖和预算。

```typescript
// 拟议描述形状，非现有接口
interface CreativeCapabilityDescriptor {
  id: string;
  version: string;
  description: string;
  supportedArtifacts: readonly ('city' | 'game' | 'story' | 'model')[];
  dependencies: readonly string[];
  permissions: readonly string[];
  inputSchema: object;
  outputSchema: object;
  availability: 'available' | 'unavailable' | 'experimental';
}
```

示例能力 ID：`scene.entity`、`asset.generate`、`asset.inspect`、`placement.surface`、`motion.followPath`、`controller.aircraft`、`controller.vehicle`、`camera.follow`、`cinema.sequence`、`timeline.schedule`、`interaction.trigger`。名称仅为提案，实施需复用实际 registry 和已注册工具名。不要用空接口或 manifest permission 冒充宿主实现。

Agent → 读取 capability 与 artifact scope → 生成任务计划 → Host 签发 Tool Grant → 执行受控工具或本地 Coding → 构建/验证 Candidate → Studio 实际渲染与可选试玩 → Host 核验精确证据 → 用户确认 → CAS 持久化 → 重启恢复。

关键合同：

- 状态权威：City revision/overlay、Game Run、Story 状态、Model Build 各自有明确所有权；预览可以重建，不是正式状态源。
- 时钟：世界时钟、固定步游戏 tick、电影播放/seek 时间区分。暂停电影不能隐式暂停整个 Living World。
- 引用：实体 ID、asset version/digest、candidate revision、previewId、scope 一致；拒绝旧回执、越权引用和错版本提交。
- 权限：保留 COMM-02 的 Tool Grant、VerifiedOutcome、Host-observed 证据与 W06 可信确认；`confirmed:true` 本身不构成授权。工具不得直接正式 commit/publish/install。
- 资源：异步加载 generation、资源 lease、关闭/取消回收；不能将旧场景异步结果应用到新 scope。
- 工作区：本地源码与 Git 管理代码，Candidate Store 管理作品候选，Task Ledger 管理证据；Git commit 不等于作品确认或社区发布。

## 6. 目标工程结构与迁移策略

逻辑结构示意，目录/包名待现有依赖审计决定，不要求立即创建这些 npm 包：

```text
oh-agent/
  apps/
    desktop/
    creator-studio/
    agent-city/           # 迁移期间保留应用装配和兼容层
  packages/
    world-engine/         # 逻辑 Core：scene/entity/render/physics/camera/motion/clock
    creative-kit/         # 逻辑 Kits：cinema/controllers/placement/behavior/modeling
    agent-vitals-asset-runtime/
    agent-vitals-city-sdk/
    city-game-sdk/
    agent-vitals-city-game-runtime/
    agent-vitals-narrative-sdk/
  worlds/
    miami/
      cinema/             # 航拍预设，建议目录
  games/
    miami-flight/
    miami-driving/
    miami-mecha/
    tower-defense/
```

现有 `agent-vitals-city-sdk` / `city-game-sdk` 等包的公开入口优先复用；`world-engine` 与 `creative-kit` 是建议的模块责任域。可先保留原包导出并逐步转发，避免重复发布和破坏 lockfile。最终是否采用 RFC v1.1 的平台仓、City 内容仓、Game 内容仓三仓形态，在兼容与独立构建证明之后决定。先逻辑解耦，后物理拆仓。

## 7. 实施路线图与 PR 边界

以下 CAP 编号为新提议的工作包，不替换现有 PR/W/COMM/PROC/WORKSPACE 编号。开始前检查最新 origin/dev、目标分支 HEAD、AGENTS.md、已合并 PR 和未提交文件；不要根据本文历史快照直接覆盖近期实现。

| 工作包 | 优先级 | 范围 | 退出条件与依赖 |
|---|---|---|---|
| CAP-00 分类与边界审查 | P0，PR-08 前 | 修订 PR-04/PR-08、目录归属、依赖图、记录现有 capability | Cinema 不是 Game；明确 Controller 与规则边界；不改变运行行为 |
| CAP-01 Cinema 兼容切片 | P0 | 预设归属、通用计划接口、旧入口兼容、相机 lease 审计 | 城市航拍/导出等价；无新增 Game Run；不急于重写电影编辑器 |
| CAP-02 公共空间与相机 | P1 | 复用 `city-game-sdk/surface`、camera-clearance、共享 Asset Runtime | 无跨 Game 反向 import；确定性碰撞与相机回归 |
| CAP-03 Controller Kit | P1 | Flight/Driving 固定步控制器提取，保留现有 shim、参数和比赛规则 | GR-04 轨迹等价，两个独立消费者示例，自由驾驶/接管恢复 |
| CAP-04 轻量 Game 交付 | P0/P1，与 PR-08 协调 | 安装、注册、sealed build、storage.game、公开 SDK、旧入口删除 | 官方与用户同接口；干净构建/安装/启动/卸载/重启；实测包体 |
| CAP-05 能力目录 | P1 | 扩展 CreatorCapabilities、工具目录、版本和权限描述 | 描述与真实 Host 实现一致，未知/缺能力 fail closed |
| CAP-06 Modeling / Workspace | P1，并行 | 按既有 PROC 与 WORKSPACE RFC 完成安全构建和本地工作区 | 不另建 Asset Store/Watcher；源码改动可预览且一次确认保存 |
| CAP-07 Timeline / Behavior / Narrative | P2 | 逐个真实需求驱动高级能力复用 | 时钟、状态、事件边界；不阻塞本轮拆仓 |

PR-08 可继续推进非 Cinema 游戏的安装与宿主接口；只对与分类、Controller/Kit 归属直接冲突的改动设门禁。不能把 CAP-07 等完整高级能力作为 PR-08 的硬依赖。建议先小范围合并经过验证的机械迁移，独立提交 bugfix、行为变更、接口扩展和包体优化。旧 shim 在所有消费者完成迁移后才删除。

## 8. 验收标准与可量化收益

### 8.1 功能、架构和安全门禁

| ID | 测试 | 通过条件 |
|---|---|---|
| C01 | 依赖守卫 | Core 无内容/app import；官方游戏不访问私有源码；账本无新增例外，历史例外有 owner/退出条件 |
| C02 | City Golden | 380/1600 × day/night 原基线通过；规划缓存版本一致；不随意更新 golden |
| C03 | Cinema | 现有航拍长短版、字卡、导出保持行为；取消恢复相机，无 Game Run/持久写入；覆盖另一世界策略 |
| C04 | Flight | 900 tick 固定轨迹 digest 对照；真实 Desktop 穿环、完整赛道和现有三次完赛门禁复验 |
| C05 | Driving | 原物理/continuous/chase camera digest 对照；碰撞、地面、桥梁、VTOL、真机驾驶回归 |
| C06 | Mecha/TD | 固定种子规则等价；现有回合、战斗、计分、波次与生命周期回归 |
| C07 | 生命周期 | 持久 City 实体与 Game 临时实体隔离；退出/重启/控制器接管不误删、不双重运动 |
| C08 | 资产 | GLB/Factory/Recipe 精确 pin；两个实例独立材质；加载取消、20 轮装卸及资源 lease/GPU 指标 |
| C09 | 官方内容独立性 | 干净环境仅依赖公开 SDK，独立构建、安装、运行；第三方示例能调用相同能力 |
| C10 | 创作确认 | 真实 Agent 工具写候选、实际渲染回执、拒绝/确认、CAS、过期、幂等、重启；跨 scope 拒绝 |
| C11 | 权限和预算 | 无 grant/缺 capability/错误版本/非法资产/越权 Host 操作均拒绝；中断不破坏旧版本 |
| C12 | 回归与证据 | 记录精确 HEAD、环境、命令、结果、截图/回执摘要；未执行或中断不能列作通过 |

参考现有命令（先检查目标分支脚本及 package scripts）：`node scripts/verify-city-scene-baseline.mjs`、`node scripts/verify-city-game-session.mjs`、`node scripts/verify-asset-stage.mjs`、各 Game Package `npm test`、City/Studio typecheck + Vite build、SDK/Rust 契约与 Host 测试、对应 verify.yml job。基线回归文档曾记录 extensionless build、部分 driving guard、probe env 清洗等遗留问题，实施时需重新核对并独立处理，不应为过门禁而降低断言。

### 8.2 轻量化指标（先测量再设目标）

| 指标 | 计量口径 | 建议验收方式 |
|---|---|---|
| 游戏自有代码 | 排除 shim、生成物、锁文件的手写规则与内容 LOC | Flight/Driving 迁移前后对照，并单独统计迁出的公共 LOC |
| 安装包大小 | 同一版本 SDK、相同资源集；压缩包与解压体积；共享基础包单列 | 记录每个游戏独有字节、重复 runtime/Three.js、资产复用率 |
| 构建及启动 | 相同设备、冷/热缓存、固定输入 | 多次采样记录中位数/P95，不用单次截图代替 |
| GPU/内存 | 同 City、同场景质量、加载/卸载前后、双实例 | geometry/texture/lease 计数、资源回落与稳定帧时间 |
| Agent 创作成本 | 同任务、模型、工具预算，含失败重试 | 对照模板改造和从零 Coding 的 token、工具调用、成功率 |
| 可移植性 | 无 monorepo 内部路径、显式依赖、版本化 manifest | clean checkout + build/install/run/uninstall，检查隐式依赖 |

源代码更轻并不自动意味着总平台代码、运行内存或游戏安装包更小。特别是 sealed build 若内联公共实现，公共代码仍可能重复。不得承诺具体缩减比例；先固定基线、测量并在 PR 中记录收益与代价。

## 9. 三个纵向产品验收案例

**A. 无游戏的 Living World：** 自然语言创建三架飞机，各自按不同闭合路线运动；确认、重启、持续观察；单机改色/改速不改变其他实例身份或相机。安装 Game 前后持续运行，退出 Game 不销毁城市对象。

**B. 轻量 Flight：** 同一个 Aircraft Controller 支持城市自由驾驶和官方穿环 Game；后者只维护检查点、时间、分数与胜负。用户从模板修改规则，通过 Studio 或本地 Workspace 构建与试玩；核对包体和固定轨迹。五分钟体验是待实测产品目标，不以理论时间代替验收。

**C. 邮轮：** Agent 用安全函数建模创建邮轮（Modeling），放在授权港口水面（Placement），按航线巡航（Motion），定时出发（Timeline），允许登船（Interaction）和接管（Controller），拍摄日落电影（Cinema）。此世界体验本身不必有 Game Run；仅增加停靠挑战、送客任务、经济收益时才创建游戏规则包。每个能力按实际支持情况逐段交付，船舶控制、调度及复杂建模仍属后续开发，不冒充已经存在。

## 10. 给开发 Agent 的执行指令

> 以最新远端与当前解耦分支实际代码为准，先提交 CAP-00：Engine Capability Boundary Review。读取已有两份 11-19 迁移 SPEC、12-03 Phase1 审计、Living World RFC v1.1 第 9 节与各 Game README。列出每个待迁文件的机制/领域内核/内容归属、真实消费者、公开 port、兼容 shim、测试与回滚；检查 Cinema 现有命令、活动入口、历史存档及导出。更新 PR-04/PR-08 实施计划，不再将 Cinema 作为普通 Game 安装。保留已有 79 个提交中已经有效的迁移成果，针对当前 HEAD 调整，不重复实现现有 SDK。随后以独立小 PR 实施 Cinema 兼容切片和 Controller/Surface/Camera 边界准备；非冲突 PR-08 工作继续。任何运行时能力必须有真实消费者及测试；不覆盖用户未提交文件，不自动推送或合并未经审查的改动。交付源码差异、依赖图、测试记录、未关闭门禁与下一步 PR 清单。

## 11. 风险与决策记录

| 风险 | 对策 |
|---|---|
| 抽象过度、巨型引擎 | Core 只留机制，Kit 按实际复用提炼；不一次性创建 15 个包 |
| 迁移分支过大 | 独立小切片，pin baseline，先合并兼容机械迁移；避免整体重写 |
| 双份实现和数据漂移 | 单一权威、临时 shim、digest/等价性测试，规定移除条件 |
| 共享能力版本变化破坏旧内容 | 明确版本兼容、安装依赖锁、回退与旧数据读取 |
| 共享资源跨 scope 污染 | lease、不可变资源、实例独立材质、异步 generation 和授权字节来源 |
| Agent 越权或正式存档被修改 | 现有 Tool Grant/W06；Candidate 与 Host 权威验证；无平行写面 |
| SDK 声明与实际宿主不一致 | Capability availability 来自可验证实现；不支持明确拒绝 |
| 包体未变轻 | 测量重复 runtime、外置依赖与 asset pin；区分平台基础体积和增量安装体积 |

待批准：是否采用 `Creative Kits` 作为对外术语；Cinema 序列的持久化资源类型；Controller 的公开 port 版本及能力注册范围；共享包的最终物理目录。上述均为本文建议而非已确认的产品决策。

## 12. 依据与关联文档

- [Living World Engine RFC v1.1（2026-11-28）](https://github.com/Oh-Agent-AI/oh-agent/blob/3928ee49/docs/OH_AGENT_LIVING_WORLD_ENGINE_REFACTOR_RFC_V1.1_2026-11-28.md)，重点第 7、9、10 节；本文亦参照当前会话中提供的同名 Markdown 文件。
- [City/Game 解耦第一阶段审计（2026-12-03）](https://github.com/Oh-Agent-AI/oh-agent/blob/3659a74a/docs/CITY_GAME_DECOUPLING_PHASE1_AUDIT_2026-12-03.md)
- [City 拆仓优先级 SPEC](https://github.com/Oh-Agent-AI/oh-agent/blob/3659a74a/docs/CITY_REPO_SPLIT_PRIORITY_SPEC_2026-11-19.md)
- [内置游戏 SDK 迁移 SPEC](https://github.com/Oh-Agent-AI/oh-agent/blob/3659a74a/docs/CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC_2026-11-19.md)
- [Cinema 包 README 与接线留债](https://github.com/Oh-Agent-AI/oh-agent/blob/3659a74a/games/miami-cinema/README.md)
- [Driving 包 README 与等价性证据](https://github.com/Oh-Agent-AI/oh-agent/blob/3659a74a/games/miami-driving/README.md)
- [W00 验收基线](https://github.com/Oh-Agent-AI/oh-agent/blob/3928ee49/docs/LIVING_WORLD_ENGINE_W00_BASELINE.md)
- [City Golden 修复记录](https://github.com/Oh-Agent-AI/oh-agent/blob/3928ee49/docs/CITY_SCENE_BASELINE_COASTAL_REGRESSION_2026-12-02.md)
- [本地 Coding Workspace Watcher RFC](https://github.com/Oh-Agent-AI/oh-agent/blob/3659a74a/docs/OH_AGENT_LOCAL_CODING_WORKSPACE_WATCHER_ARCHITECTURE_RFC_2026-11-30.md)
- 关联既有 COMM-02 Tool Grant、VerifiedOutcome、Trusted Confirmation 合同与 PROC 资产流水线 RFC，实施时以最新仓库版本为准。

**结论：引擎更强、游戏更轻、Agent 创作更自由。通过可验证的公共能力与轻量规则包，将官方内容变成创作者可学习、可修改、可分发的参考实现，而非平台内部特例。**
