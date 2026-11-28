# Oh Agent Creator Studio：代码审查与改造实施规范（V1.1）

**审查对象：** Oh Agent `dev` 分支代码快照 `193efa93c0ab832dfb95deca714dd5a399d29fa3`
**审查时间：** 2026-11-27 13:02（北京时间）
**审查方式：** 静态源码审查与已有设计材料对照
**执行状态：** 本文是审查结论与改造方案；本轮未运行测试、构建或真机试玩。
**文档版本：** V1.1；根据方案评审补入自动化视觉试玩、Candidate Workspace、City Binding Migration、验收条件冻结、文件实施索引和非功能验收。

> **基线说明：** 本文中的代码观察固定于上列 commit。该基线之后的提交可能已经修复或改变有关行为。开始任何 PR 前，先在目标分支复核文件、调用链和测试；不要把本报告中的“当前”理解为目标分支最新状态。

## 1. 执行摘要

Oh Agent 不需要重新建设一套 OpenGame 式 Studio，也不需要从零开发游戏模板、Code Game SDK 或 Headless Test。审查快照中已经有声明式 Game 模板、Code Game 工作区与 MCP、构建与固定步测试、Candidate 与试玩证据、Studio Task 与人工复核，以及 City、Story、Game、Tests 预览入口。

主要问题是这些能力尚未完全汇入一条清晰、可追踪的创作流程。当前应优先解决运行实例身份、对象引用可信度、真实 City 测试与验收证据，再把 Code Game 纳入 Studio Task 的作品生命周期。模板目录、测试报告和发布体验应在这些基础上统一，而非重复建设平行系统。

**建议的产品与技术方向：**

1. 保留 Studio 的统一工作区和现有 Host 生命周期，不照搬 OpenGame 的独立工作室架构。
2. 保留声明式 Game 与 Code Game 两条执行路径；统一它们的 Project/Task/Candidate/Test Evidence 用户流程。
3. 将 Preview、对象引用、测试场景、构建和发布证据绑定到明确的作品身份与版本。
4. 先用现有 Tower Defense 工程验证完整闭环，再决定是否推广到更多游戏类型。

### V1.1 修订重点

上一版本覆盖了基础的 Preview 隔离、Host 引用校验和 Headless 测试，但没有把“真实渲染下由 Agent 自动操作游戏”列为独立工作，也未充分规定 Agent 修改源码时的隔离边界。本版补充这些缺口，并将 City Binding Resolver 从原则描述扩展为可校验、可持久化、可迁移的绑定提案流程。新的 PR 清单覆盖正文所有必做交付。

## 2. 设计原则与边界

### 2.1 统一创作流程，不强行统一运行时

声明式 Game 与 Code Game 的运行形态不同，适合继续采用不同的底层构建和运行机制。统一点应该是上层流程：用户提出目标、Agent 修改、Studio 生成候选结果、执行相应验证、用户试玩与审核、Host 保存或发布。

建议将其描述为 **Creative Pipeline（创作编排层）**，它负责按作品类型选择已有能力并组织步骤，不是新的游戏引擎，也不取代 Rust Host 的持久化、授权、CAS、幂等和生命周期事务。

### 2.2 保留现有权威边界

- **Studio / TypeScript：** 用户交互、画布和预览、类型化能力适配器、任务与验证结果的产品呈现。
- **游戏 SDK / TS：** 游戏规则、渲染、输入、固定步模拟、场景与玩法的类型化契约。
- **Rust Host：** 本地数据访问、授权、工作区路径解析、版本比较、持久化、幂等、候选版本与可信证据判定。
- **Agent harness：** 接收创作任务并使用被授权的 MCP/ACP 能力；Agent 自述不能替代 Host 观察或复算的证据。

### 2.3 保留作品身份的区别

需要清楚区分以下身份，避免把它们都称为“游戏版本”：

| 身份 | 含义 |
|---|---|
| Game Definition / 模板 | 可复用的玩法定义、代码源或模板来源 |
| Creator Project / Code Workspace | 用户可编辑的创作源及其源版本 |
| Candidate / Build | 从确定源版本生成的候选运行产物 |
| Installation / Mount | 某个游戏在指定 City 和 City Revision 上的安装或场地绑定 |
| Preview / Run | 某一个候选产物在某个世界来源上的运行实例 |
| Release | 经 Host 流程确认、可安装或分发的不可变发行对象 |

Code Game 的内容摘要 Revision 与其他 Project 的整数 Revision 可以并存，不应为表面统一而丢失 CAS 语义。

## 3. 审查快照中的能力与差距

| 能力 | 快照中已有基础 | 主要待核验或待补齐事项 |
|---|---|---|
| 声明式游戏模板 | `creatorTemplates.ts` 中有 4 个条目，包含兼容别名 | 目录元数据、可玩展示、来源和 Remix 流程是否统一 |
| Code Game | MCP 工作区创建、源码读写、构建、测试及预览工具 | 创建入口只接受 `hello-city`；Studio Task 与 Code Workspace 生命周期未充分整合 |
| Headless 测试 | SDK 与 Host 已有固定步测试能力 | MCP 暴露的测试是否能针对真实 City Snapshot，是否仅返回运行 telemetry |
| 隔离 Preview | 后端支持按 Preview 身份查询和停止 | Studio 查询状态时是否绑定具体 `previewId`，是否仍走 legacy 全局状态 |
| 目标对象引用 | `targetRefs` 开始将对象身份和任务关联 | Host 是否在任务、执行和提交阶段校验实体、Preview、作品与版本范围 |
| Task / Evidence / Review | 已有任务台账、计划、证据与人工审核机制 | 是否覆盖 Code Game、自动测试和自动修复轮次 |
| Candidate 验收 | 已有试玩结果及摘要比对的基础 | 证据等级、不一致状态和正式发布后端门禁是否一致 |
| Experience Package | 已有发布、安装、执行许可和内容摘要概念 | 是否支持明确的 Remix 来源与可编辑源码包策略 |
| Studio 预览 | City、Story、Game、Tests 入口已存在 | 是否展示统一的运行身份、当前版本和对应证据 |

以上“快照中已有”只表示源码里存在相关类型或实现切片，不代表已完成端到端验收。尤其要区分“有 API/代码”与“用户可以在 Studio 里完成闭环”。

## 4. P0：先解决正确性、可信度和安全边界

### P0-1：修复 Code Game Preview 状态串线风险

**审查发现（固定快照）：** `CodeGamePreviewPanel.tsx` 的状态轮询调用 `creator.code.preview.status` 时未带 `previewId`。`creator_code_game.rs` 同时保留了 legacy 全局状态查询。若多个 Preview 并行运行，Studio 可能读到另一个 Preview 的状态；停止和 Story Evidence 也可能因此关联错误实例。

**实施要求：**

1. 创建 Preview 后保存 Host 返回的 `previewId`，将它作为当前运行实例的唯一选择。
2. 状态查询、停止、Story Evidence、错误处理、任务恢复均显式传入该 ID。
3. 对多 Preview 状态使用按 ID 的列表或详情接口；不要以“最后写入的全局状态”恢复用户正在看的运行。
4. 仅在明确的兼容调用中保留无 ID 的 legacy 查询，并使新 Studio 路径不依赖它。

**验收：** 并行启动 A、B 两个 Build 的 Preview；A 会话的状态刷新和停止操作只影响 A，B 的状态、证据和进程均不变。关闭并重开 Studio 后，恢复到的 Preview 身份仍明确。

### P0-2：确认 Code Workspace 创建的幂等性

**审查发现（固定快照）：** `creator_code_workspace.rs` 的创建接口接受 `operationId`；所审查的 `project_create()` 路径将其读入 `_operation_id`，但未看到用于幂等回执。网络重试可能创建重复工作区。

**实施要求：**

- 先确认该操作是否在更外层 dispatcher/Host 中已经做幂等；若没有，使用现有 creator operation receipt 机制实现，不另造一套表。
- 对同一操作 ID 和相同请求返回同一个 workspace/project 结果。
- 对同一操作 ID 但不同请求内容返回稳定冲突错误。
- 工作区创建、项目登记和回执需要具备一致的失败恢复语义。

**验收：** 重放同一 `operationId` 不增加第二个 Project/Workspace；冲突载荷不会悄悄复用或覆盖原工程。

### P0-3：在 Host 校验 `targetRefs`

**审查发现（固定快照）：** `task_target_refs()` 可检查基本字段形状、长度和数量；仅靠 Agent 随后调用场景描述工具确认，不能构成权威的身份和版本验证。

**实施要求：**

- 创建任务时，Host 验证引用的 Preview 属于当前 Project/City/Run，实体存在且版本匹配。
- 执行前再次检查对象引用没有过期，且操作范围受对应 grant/能力约束。
- 提交 Candidate/保存变更时验证 base revision 与引用的 scope，拒绝跨作品、跨 City、跨 Preview 的引用。
- Story/Game/City 使用 tagged union 表达各自身份；运行时临时对象需带 Run 身份，不能当成持久实体。
- 对象删除、World Revision 变化或 Preview 过期时给出明确的可恢复错误，提示重新选择或刷新上下文。

建议的逻辑类型如下；字段最终名称应与现有 Host 合同协调：

```ts
type StudioTargetRef =
  | { kind: "city-entity"; cityId: string; cityRevision: number; worldRevision: string; previewId: string; entityId: string }
  | { kind: "story-entity"; storyId: string; storyRevision: number; entityId: string }
  | { kind: "game-entity"; gameId: string; buildId: string; previewId: string; runId?: string; entityId: string };
```

**验收：** 伪造实体、过期 Revision、别的 Project 的 Preview、权限不覆盖的实体以及不兼容的多目标引用都被 Host 拒绝；合法引用能被 Agent 和 Candidate 追溯。

### P0-4：限制自动构建与测试进程资源

**审查发现（固定快照）：** Code Game 使用固定脚本启动 Node，这限制了任意 shell 的入口；但固定脚本和固定 Tick 上限本身不等于操作系统进程沙箱。游戏模块初始化期间仍可能循环或耗尽资源。应先复核目标分支的进程管理实现及其所在执行环境。

**实施要求：**

- 增加墙钟超时、CPU/内存及输出大小预算，并在超时后清理完整进程树。
- 清理继承的环境变量和密钥；按需提供最小环境。
- 对网络和文件系统访问采用受控隔离；无法提供系统级隔离的平台要明确限制可执行对象来源。
- 区分可信内置内容和未来导入/社区内容，不能因经过 Game SDK 校验就视作安全沙箱。
- 将“允许 Agent 写本地源码”和“允许执行不可信代码”作为不同权限决策。

**验收：** 无限循环、超时、超量输出和子进程均能被终止；不泄漏 Host 凭据；失败被记录为结构化诊断而不是挂死 Studio。

## 5. P0：把测试从“运行成功”变为“达到验收目标”

### P0-5：让测试入口能绑定 City Snapshot

**审查发现（固定快照）：** SDK/脚本链路存在 `--snapshot`、`--snapshot-digest` 参数，但 MCP `code_test()` 的所审查调用路径主要传入 Build、Seed、Tick 等字段，结果包含 `synthetic: true`。需要先确认目标分支是否已把 City 来源贯通到 MCP/Host。

**实施要求：**

- 测试请求只能引用显式选择的 `cityId + cityRevision` 或明确标记的合成 Fixture。
- Host 解析授权范围内的 City Snapshot，计算并冻结 digest，再交给测试运行器；Agent 不得传任意文件路径。
- Evidence 记录 Build ID、City Revision、Snapshot Digest、Scenario ID、运行器版本与运行结果。
- 对真实 City 不可用、Revision 已变或能力不匹配的场景返回不可执行诊断，不能悄悄退回合成世界。

**验收：** MCP 可对指定 City Revision 运行；结果可验证指向该 Snapshot。更新 City 后旧结果仍指向原版本，新结果使用新 digest。

### P0-6：区分执行成功与游戏测试通过

**审查发现（固定快照）：** 运行器返回 `ok: true` 可能只表示执行过程顺利结束，不一定代表游戏满足胜负、资源清理或玩法要求。

**实施要求：**

- 定义有界、可复现的 `TestScenario` 与断言集合。
- 结果分别记录 `executionOk` 与 `verdict: passed | failed | inconclusive`。
- 将每项断言及诊断绑定到 Build、World Snapshot、Scenario 和运行器版本。
- Tick 预算耗尽、目标不可达、断言缺失或运行器能力不足时返回 `inconclusive` 或 `failed`，不得标成通过。
- Agent 声明、客户端遥测、Host 观察和 Host 可复算结果使用不同 Evidence Level。

示意合同：

```ts
interface GameTestResult {
  executionOk: boolean;
  verdict: "passed" | "failed" | "inconclusive";
  buildId: string;
  worldSnapshotDigest: string;
  scenarioId: string;
  assertions: Array<{ id: string; status: "passed" | "failed" | "unknown"; diagnostic?: string }>;
}
```

**验收：** 对正常返回但未达成胜利条件的游戏，结果不能显示“测试通过”；断言、诊断和版本来源在 Evidence Center 可查看。

### P0-7：Candidate 与正式发布使用同一证据门禁

**审查发现（固定快照）：** 前端 `canAcceptCandidate()` 有状态、成功 Run 和摘要一致检查；审查材料指出前端接受的 Evidence Level 包含 `city-client-reported`，且需确认 `hostDisagreement` 是否被排除。前端判断不能成为正式发布的唯一安全闸。

**实施要求：**

- 复核 Rust Host 的 Candidate accept、Release create、publish/install 所有入口。
- 按 P0-9 的 Source、Verification、Verdict 和独立 Review Record 建模；定义各类证据能支持的动作。
- 若结果不一致、失败、过期或摘要不匹配，阻止需要强验证的发布；允许保存本地草稿并保留诊断。
- Host 是最终裁决者，UI 只呈现 Host 回执与原因。
- 人工体验确认与自动化测试通过分别记录，不能互相替代。

**验收：** 无效或低可信证据无法绕过后端发布入口；失败不会阻止用户保存未完成草稿；Host disagreement 有明确诊断及重测入口。

### P0-8：增加 Automated Visual Playtest

Headless Simulation 和人工试玩之间需要一层**真实渲染的自动化试玩**。它应操作隔离的候选 Preview，并观察实际画面、输入响应和运行状态。固定步模拟无法发现模型不可见、车辆悬浮、摄像机遮挡、按钮不可点击或实际碰撞与视觉位置不一致等问题；人工试玩又无法承担每次 Agent 修改后的重复回归。

**实施原则：**

1. 先盘点并复用现有 City Browser Preview、隔离 Code Game Preview、浏览器宿主和输入通道；只有缺少能力时才引入 Playwright 或桌面自动化依赖。
2. 自动试玩只针对隔离 Candidate Preview，不控制用户正在玩的主 City/Run。
3. 场景包含固定输入脚本、时间/帧预算、随机种子、目标 City Snapshot、可观测断言和清理策略。
4. 截图是渲染证据，不代表几何或物理事实；接地距离、碰撞和位置等断言必须来自运行时/Host 可观测数据。
5. Agent 可以读取结构化失败诊断和获准提供的截图；Agent 自述不能将测试标记为通过。
6. 输入 API 必须有动作白名单、持续时间/频率上限、焦点隔离、超时和停止能力；不提供任意 OS 自动化权限。

**逻辑能力（先映射现有 API，再决定是否增量扩展）：**

| 能力 | 作用 | 约束 |
|---|---|---|
| `playtest_start` | 从 Candidate/Build + City Snapshot 创建隔离测试 Run | Host 校验范围并冻结摘要 |
| `playtest_input` | 发送有界键鼠/控制器动作 | 白名单动作、频率/时长限制 |
| `playtest_step` | 推进固定时间或等待稳定状态 | 最大帧数/墙钟时间限制 |
| `playtest_observe` | 读取运行状态、实体摘要和诊断 | 返回结构化、有界数据 |
| `playtest_screenshot` | 对指定 Run 捕获渲染帧 | 记录时间、Build、Snapshot 身份 |
| `playtest_assert` | 判定状态、输入响应、渲染及物理条件 | 每项注明来源和可信级别 |
| `playtest_stop` | 停止并回收隔离 Run | 幂等，超时后由 Host 清理 |

这些是逻辑能力清单，不要求全部新增 MCP 工具。优先复用现有 `creator_playtest_*`、Preview 和 Host job 生命周期，避免把底层步骤直接暴露给普通创作者。

**最小验收场景：** 对 Tower Defense 或驾驶游戏，在目标 City Snapshot 上执行固定输入；确认游戏能启动、输入被接受、关键实体可见、路线/目标可达、运行无错误，并捕获起始、交互中、结束的截图。若目标包含车辆接地/碰撞，必须同时检查运行时几何证据；仅截图不得判定物理通过。

**验收：** 自动试玩可重复运行、可停止、出错能回收；结果和截图绑定同一 Candidate、Build、Preview/Run、City Snapshot、Scenario 版本；失败可区分渲染、输入、玩法、物理与运行器问题。

### P0-9：拆分 Evidence 的来源、验证方式与判定结果

`creator-declared`、`client-reported`、`host-observed`、`host-verified`、`human-approved` 混合了“谁提供”“如何验证”“谁审阅”几种含义。应将它们拆分，人工审阅另存 Review Record：

| 维度 | 示例值 | 说明 |
|---|---|---|
| Source | Agent / Client / Host / Human | 谁或哪个运行环境产生记录 |
| Verification | Declared / Observed / Replayed | 自述、实际观察或可复算检查 |
| Verdict | Passed / Failed / Inconclusive | 对目标条件的结论 |
| Review Record | Approved / Rejected + reviewer + candidateDigest | 人工是否接受指定候选版本 |

正式发布门禁应检查构建摘要、必需测试结果、City 绑定兼容性、授权范围、证据适用版本、Host 冲突标记及针对当前候选摘要的审核。人工批准不能替代自动测试；旧版本测试不能证明新版本通过。未通过测试不应阻止保存本地草稿。

**验收：** Evidence Schema 可分别表达来源、验证方式和结果；正式发布后端执行门禁，UI 不可绕过；候选更新后旧审核和旧测试被明确标为不适用。

## 6. P1：统一模板目录和创作生命周期

### 6.1 Template Registry 的边界

审查快照有两条模板来源：SDK 中的声明式 `creatorTemplates.ts`，以及 Code Game 工作区创建接口限定的 `hello-city`。此外，源码树中已有 Tower Defense 工程，但在所审查创建接口中不能直接作为 Code Game Remix 模板。

建议建立统一的**创作目录描述协议**，让 UI 和 Agent 能发现模板；不要用它替代现有 `CodeGameManifestV2`、Game Runtime Manifest 或执行协议。

```ts
interface GameTemplateManifest {
  schemaVersion: 1;
  templateId: string;
  version: string;
  name: string;
  description: string;
  runtime: "declarative" | "code";
  genre: string;
  tags: string[];
  source: { digest: string; entry: string };
  compatibility: { requiredCapabilities: string[]; supportedBiomes?: string[] };
  parameters: ParameterDefinition[];
  bindingSlots: BindingSlot[];
  tests: TestScenarioReference[];
  license: string;
  cover?: string;
}
```

**重要边界：** 该 Manifest 是创作入口和来源说明，不是可执行授权。Host 仍需验证模板来源、digest、兼容性和用户授权。`source.entry` 不能允许任意路径逃逸。

建议步骤：

1. 盘点声明式模板、四个默认安装游戏、现有 Code Game 和各自可编辑源。
2. 将可安全复制的模板登记为可信 Template Registry 项，并标明玩法、引擎类型、City 能力要求、参数和测试场景。
3. 先通过 SDK 生成物同步 TypeScript/Rust 可见的目录索引，避免多语言手工重复维护。
4. 将简单的下拉列表升级为可预览模板卡片；卡片展示封面、玩法、控制方式、兼容要求和是否可试玩/Remix。
5. 同一入口支持“使用模板创建新 Project”与“从可编辑的已有作品 Remix”；不要把只读 Installation 伪装成源码模板。

### 6.2 将 Code Game 纳入 Studio Task

审查快照中普通 Studio Task 的作品类型包含 Creator Project、City、Story；Code Game 使用 `workspaceId`、内容摘要 Revision、`buildId`、`previewId` 和 `runId`。不需要重新开发一套 Code Game Agent Task 系统。

建议增量扩展为统一的 `StudioArtifactRef`：

```ts
type StudioArtifactRef =
  | { kind: "creator-project"; projectId: string; expectedRevision: number }
  | { kind: "creator-city"; cityId: string; expectedRevision: number }
  | { kind: "creator-story"; storyId: string; expectedRevision: number }
  | { kind: "code-game"; workspaceId: string; expectedRevision: string; baseBuildId?: string };
```

建议的创作编排接口仅作为 TypeScript 侧逻辑抽象：

```ts
interface CreativeArtifactAdapter {
  inspect(ref: StudioArtifactRef): Promise<ArtifactInfo>;
  propose(task: StudioTask): Promise<ChangeSet>;
  createCandidate(changeSet: ChangeSet): Promise<CandidateRef>;
  validate(candidate: CandidateRef): Promise<ValidationReport>;
  test(candidate: CandidateRef, scenario: TestScenario): Promise<TestEvidence>;
  preview(candidate: CandidateRef): Promise<PreviewRef>;
  commit(candidate: CandidateRef): Promise<ArtifactRevision>;
}
```

Rust Host 继续负责持久化、权限、CAS、幂等和最终提交；Adapter 只负责将不同作品类型的既有能力接入统一产品流程。

#### Candidate Workspace 与源代码修改隔离

Agent 不应在用户确认前覆盖基线工作区。Code Game Task 必须对隔离候选空间执行写入；可以使用受控快照、写时复制、暂存变更集或经验证的 worktree 实现，协议不假设具体存储技术。

```ts
interface CodeGameCandidate {
  candidateId: string;
  taskId: string;
  workspaceId: string;
  baseRevision: string;
  candidateRevision: string;
  buildId?: string;
  changeSetId: string;
  evidenceIds: string[];
  status: "draft" | "building" | "testing" | "awaiting-review" | "accepted" | "rejected";
}
```

**事务语义：**

- Agent 的读写绑定 `candidateId + baseRevision`；一个 Candidate 不得隐式读到另一个 Task 的未提交文件。
- 生成 Candidate 不改变用户基线 Workspace；每次修复产生新候选 Revision 或显式新 ChangeSet。
- 用户接受时 Host 使用 CAS 将被审阅的精确 Candidate 原子提交到基线；基线已变化则拒绝提交并要求重新基于最新版本生成候选。
- 拒绝 Candidate 只丢弃或归档候选层，不删除基线；失败构建与证据可保留用于诊断。
- Task 取消、Agent 进程退出、桌面重启和提交崩溃均可恢复或安全回收；恢复不得重复提交。
- Candidate、Build、Preview、Evidence 和 Review Record 均引用相同的 Candidate 摘要。

**验收：** 并发 Task 修改同一基线时不会互相覆盖；拒绝 Candidate 后源文件摘要不变；提交故障可恢复为“未提交”或“已提交”之一，不出现半写状态；重启后能恢复待审 Candidate 及证据身份。

### 6.3 建立有预算的自动修复循环

为不同任务类型生成相应验收计划，并将结构化诊断反馈给 Agent。例如：

| 任务 | 建议检查项 |
|---|---|
| 修改建筑外观 | 资产合法、目标实体存在、候选预览可生成 |
| 修改车辆 | 支撑面绑定、碰撞、移动和回收检查 |
| 修改驾驶游戏 | 场地槽位有效、路线可达、检查点与胜负条件可达 |
| 修改 Code Game | 构建、测试断言、运行预算和实体清理 |
| 修改 Story | 节点可达、角色引用有效、状态条件一致 |

第一阶段把自动修复限制为最多 3 轮，并设置时间、Token/费用预算。达到预算仍未通过时，保留诊断和候选版本，将选择权交还给用户；不要为了满足“完成”而无限修改并造成需求漂移。

#### 冻结用户目标和 Acceptance Criteria

自动修复只允许修改候选实现，不得自行降低、删除或替换验收条件。Host/Studio Task 在首轮执行前保存用户目标和已确认的 Acceptance Criteria Revision；每轮修复使用同一标准。

- 验收条件由创作者确认或由产品默认生成，并记录来源及 Revision。
- Agent 可以建议调整条件，但变更必须产生显式 Plan/Criteria 新版本并取得用户批准。
- 每轮保存源 Candidate Revision、Build、Scenario/Test 版本、断言结果和修改摘要。
- 测试用例变更受相同规则约束；Agent 不能删除失败用例以制造通过结果。
- 超出任务范围或触及未授权内容时暂停并请求用户决策，不自动扩展权限。
- 自动修复次数、墙钟时间、Token/费用预算均可配置；最多 3 轮是初始策略，不是不可变协议。

**验收：** 自动修复期间目标与必需断言保持不变；标准变更有用户批准记录；预算耗尽、拒绝或中止后，候选、诊断和证据仍可审阅。

## 7. City 绑定与可移植性

声明式 Game 已有 slots、Mount、City Snapshot 等概念；Code Game Manifest 已有 capability-based binding 方向。建议增加一个共享 Binding Resolver，用于**安装或试玩前的绑定提案与兼容检查**，不建立第二套世界引擎。

例如塔防模板声明需要道路读取能力、敌人路线和可建造区域；Resolver 基于用户选定的 City Revision 查找候选资源，并返回可视化提案。用户可在 City 画布上确认路线与区域，Host 再冻结绑定版本。

需要始终区分：

1. **玩法定义**：这个游戏是什么规则。
2. **City 绑定**：这个规则在某一 City Revision 上使用哪些道路、区域和锚点。
3. **运行实例**：某个 Build 在某个冻结世界快照上的一次游戏运行。

绑定失败必须给出可理解的 City 画布提示，不应只向用户显示参数坐标或 capability key。

### 7.1 Game Definition 与 City Mount 的合同

Game Definition 声明能力和槽位要求，不保存具体 City 的 entity ID 或坐标。City Mount 保存某个确定 City Revision/World Revision 下各槽位到目标的绑定。Binding Proposal 是待确认和校验的临时结果，不等同于已安装 Mount。

```ts
interface GameBindingProposal {
  proposalId: string;
  gameId: string;
  gameDigest: string;
  cityId: string;
  cityRevision: number;
  worldRevision: string;
  bindings: Record<string, Array<{ kind: string; targetId: string; order?: number }>>;
  diagnostics: Array<{ code: string; severity: "error" | "warning" | "info"; slot?: string; targetId?: string }>;
  status: "proposed" | "validated" | "accepted" | "stale" | "rejected";
}
```

具体字段应尽量复用现有 Game Slot、Mount、City Snapshot 合同，不为示例重复造平行协议。Host 校验 Game digest、目标 City/Revision、槽位数量/类型/能力、目标存在性及授权范围；确认后再创建或更新 Mount。

### 7.2 City 更新后的 Binding Migration

| 变化情况 | 期望行为 |
|---|---|
| City Revision 未变化 | 复用已验证 Mount |
| City 更新且目标仍存在、兼容性成立 | 重新验证；生成新 Revision 下的绑定确认结果 |
| 目标道路/区域删除或能力不满足 | 标记 Mount `needs_repair`，阻止新 Run 使用旧绑定，保留历史 Run |
| 存在多个候选目标 | 显示语义化候选和地图标注，由用户或 Agent 提案选择，用户确认 |
| 用户切换 City | 创建新的 Mount，不修改原 City 安装 |
| Game Definition/Build 更新 | 对照新 digest 检查旧 Mount；兼容时复用，破坏性变化要求重新绑定 |
| 用户卸载 Game | 移除安装关系和许可，不删除 City 世界对象 |

Migration 应为可审计的 Host 生命周期事务：记录旧 Mount、新 World Revision、重验证结果和用户确认。失败时保留旧记录，但明确标记不可用于新版本运行。

**验收：** City Revision 更新后，旧绑定不会静默冒充新绑定；合法迁移可确认，失效迁移阻止启动并在 City 画布标出问题位置；卸载不会删除世界实体。

## 8. Studio UI 的调整范围

审查快照已具备画布优先、Agent 常驻、按需内容工具以及 City/Story/Game/Tests Preview 的方向。建议保留当前统一工作区设计，优先改造关键链路，不重做顶级信息架构。

### 页面 A：项目与模板目录

- 复用项目卡片和项目库入口，不新建独立 Studio 子应用。
- 展示模板类型：结构化 Game 或 Code Game；标明是否可试玩、可 Remix、需要哪类 City。
- 默认内容优先展示真实可用的模板与示例；不把示意图、只读 Build 或未实现能力伪装成可编辑模板。
- 选择模板后，提供“试玩样例”和“以此创建”两个清楚操作。

### 页面 B：Agent + Live Preview

- 保留 City、Story、Game、Tests 四个预览入口。
- 当前 Task、Candidate、Build、Preview、Run 与 City Snapshot 身份可被用户追踪。
- 变更卡片区分“已生成候选”“预览可运行”“已保存”“验证通过”“待人工确认”。
- 自动测试报告展示判定、失败断言、来源版本和下一步操作；原始日志按需展开。
- Code Game 的状态应绑定 Preview ID；多个 Preview 不得共享隐式的全局当前运行状态。
- 对象选择、截图批注和任务引用共享稳定实体 ID 与版本上下文；图片标记不能冒充三维测量事实。

现有工作区的信息架构仍以 Sessions、Agent Chat、Live Preview 为主，手动工具按需打开；本方案不建议增加常驻 Inspector、代码编辑器或独立 Story/Game 顶级工作台。

## 9. P2：Remix 来源与 UGC 分发

安装/运行包与可编辑源码模板需要分开建模。建议至少区分：

| 内容类型 | 用途 |
|---|---|
| Playable Experience | 可执行游戏、Manifest 与运行资源 |
| Editable Template | 可编辑源码/规则、参数、绑定要求、测试场景与来源 |
| City Package | 世界场景及经过验证的内容引用 |
| Story Package | 剧情、角色、规则及引用 |

可编辑模板需要记录版本、来源摘要、许可和可否 Remix；用户发布作品不应默认公开源码。Host 仍需独立验证每个包的完整性、许可、权限和安装授权。

```ts
interface TemplateProvenance {
  templateId: string;
  version: string;
  sourceDigest: string;
  license: string;
  forkedFrom?: { templateId: string; version: string; sourceDigest: string };
}
```

在 Candidate/Release 中保存 Remix 溯源，避免只在 UI 标签中显示而没有可验证数据。

## 10. 分阶段实施与 PR 验收

PR 拆分是建议的依赖顺序。每个 PR 开始前先在目标分支复核基线，完成后记录实际接口变更、测试命令和未覆盖范围。

| 阶段 | PR | 范围 | 核心验收 |
|---|---|---|---|
| 正确性 | 01 · Preview 身份隔离 | UI 与 Host 状态查询全部使用 `previewId` | 并行运行互不串状态、证据或停止操作 |
| 正确性 | 02 · Workspace 幂等 | 使用现有 operation receipt | 重试不产生重复工程；冲突请求明确失败 |
| 正确性 | 03 · TargetRefs 权威校验 | Host 创建/执行/提交校验 scope 与版本 | 伪造、过期、跨项目引用被拒绝 |
| 安全 | 04 · Runner 资源边界 | 超时、资源预算、环境清理、进程树回收 | 恶意/异常工作负载可终止且无凭据泄漏 |
| 验证 | 05 · City Snapshot Test | MCP → Host → SDK 传递冻结快照 | 测试结果绑定目标 City Revision 与摘要 |
| 验证 | 06 · Scenario/Evidence | 场景、输入、断言及三维证据身份 | 执行成功与测试通过不再混淆 |
| 信任 | 07 · Candidate/Release 门禁 | Host 在接受、发布等入口统一检查证据与审核 | 旧证据、摘要不符及失败证据不能发布 |
| 验证 | 08 · Automated Visual Playtest | 隔离 Preview 的自动输入、观察、截图与断言 | 真实渲染反馈绑定 Candidate/Run 并可回收 |
| 编排 | 09 · Candidate Workspace | 基线隔离、CAS 接受、拒绝与崩溃恢复 | Agent 修改不覆盖原始工程，恢复不重复提交 |
| 编排 | 10 · Code Game Task Adapter | Code Workspace 接入 Studio Task/Candidate | Agent 在 Studio Task 内修改并追溯 Build |
| 编排 | 11 · 有预算的自动修复 | 冻结 Acceptance Criteria，按诊断循环修复 | 修复不能降低标准；预算耗尽可审阅 |
| 产品 | 12 · Template Registry | 声明式/Code 模板统一元数据发现，不替换运行协议 | TS/Rust 目录一致，来源与能力可校验 |
| 产品 | 13 · City Binding Resolver/Migration | 提案、用户确认、Host 验证和 City Revision 迁移 | 绑定不写死在玩法中，失效后停止新 Run |
| 产品 | 14 · Gallery/Remix/Changes/E2E | 目录和来源展示、修改审阅、纵向集成 | 用户试玩、Remix、测试、确认、发布闭环完成 |

**依赖与并行：** PR 01–04 是执行安全基线；PR 05–08 建立候选可验证性；PR 09–11 接通 Agent 修改与自动修复；PR 12–14 完成创作产品体验。Template Registry 的只读盘点/合同工作可与 PR 05–08 并行，但在不可信 UGC 的执行、自动修复和公开 Remix 扩大前，必须完成 Runner 隔离和 Host 授权边界。若目标分支已修复某项，PR 转为回归测试与证据，不重复实现。

### 10.1 文件级实施索引

以下是初始检查索引，不是未经复核的强制修改清单。每个 PR 开始前要沿完整调用链确认当前实现、调用者和测试位置；若代码已移动，以目标分支实际路径为准。

| 现有文件/模块 | 主要关注职责 | 可能关联的 PR |
|---|---|---|
| `apps/creator-studio/ui/src/features/preview/CodeGamePreviewPanel.tsx` | Preview ID 绑定、状态恢复、运行操作 | 01、08、10 |
| `apps/desktop/src-tauri/src/creator_code_game.rs` | Code Game Preview 状态、隔离生命周期和状态读取 | 01、04、08 |
| `crates/agent-vitals-mcp/src/mcp/creator_code_workspace.rs` | 工作区、模板创建、幂等、源码读写、Build/Test Runner | 02、04、05、06、09、10 |
| `crates/agent-vitals-mcp/src/mcp/creator_session.rs` | Task、目标引用、计划、事件、证据与恢复 | 03、06、09、10、11 |
| `crates/agent-vitals-mcp/src/mcp/creator_agent_executor.rs` | Agent 执行上下文、任务授权和执行器生命周期 | 03、09、10、11 |
| `apps/desktop/src-tauri/src/creator_playtest.rs` | Host Playtest 生命周期、复算和可信证据 | 05、06、07、08 |
| `crates/agent-vitals-mcp/src/mcp/creator_projects.rs` | Project、Candidate、Release 事务与门禁 | 07、09、13、14 |
| `crates/agent-vitals-mcp/src/mcp/creator_code_experience.rs` | Code Experience 发布、安装、执行许可 | 07、14 |
| `packages/city-game-sdk/scripts/previewGame.ts` | Headless 运行器和快照装载 | 04、05、06、08 |
| `packages/city-game-sdk/src/testing/headless.ts` | 确定性测试端口和模拟能力 | 05、06、08 |
| `apps/creator-studio/ui/src/contracts/studioTask.ts` | Studio Task 与作品身份合同 | 03、09、10、11 |
| `apps/creator-studio/ui/src/contracts/candidate.ts` | Candidate 状态和前端展示条件 | 06、07、09 |
| `packages/agent-vitals-city-sdk/src/creatorTemplates.ts` | 声明式模板来源 | 12、14 |
| `packages/city-game-sdk/src/manifestV2.ts` | Code Game 运行合同 | 05、12、13 |
| `apps/creator-studio/ui/src/features/library/ProjectsPage.tsx`（若路径仍有效） | 项目、模板入口和 Remix UX | 12、14 |
| `apps/creator-studio/ui/src/features/preview/WorkspacePreview.tsx` | City/Story/Game/Tests 的统一预览 | 01、08、10、14 |
| `apps/creator-studio/ui/src/features/evidence/EvidenceCenterPanel.tsx`（核实实际路径） | 测试结果、断言、诊断和证据来源展示 | 06、07、08 |

### 10.2 每个 PR 必须随附的实施记录

- 修改文件和复用的 Host/SDK/API 合同；新增合同解释为何现有合同不能覆盖。
- 是否涉及 SQLite schema、迁移、MCP schema、TypeScript/Rust 生成资产或 golden 更新。
- 新增/修改的单元、集成、并发、恢复或安全测试及实际执行命令。
- Preview/Run/Build/Candidate 等跨层身份如何贯通的示意和可复核日志/截图。
- 故障恢复、回滚以及不支持的平台/降级行为。
- 不得用 UI 按钮禁用代替 Host 权威拒绝测试。

Rust 修改须遵守仓库规则：保留周边格式，不运行会重写 Rust 的格式化器；修改后立即检查完整 diff 和 diff stat。

### 10.3 检查命令建议

以下命令依据仓库 [Development Guide](DEVELOPMENT.md#checks) 和当前 package scripts 列出，是各类改动的起始检查集；实施 PR 时应按实际触及的模块补充针对性用例。桌面测试如需预备构建资源，按桌面开发说明先准备。这里只定义应执行的检查，本轮没有执行它们。

| 改动范围 | 建议命令 |
|---|---|
| Studio UI / Preview / Candidate 展示 | `npm run typecheck --prefix apps/creator-studio/ui`；`npm test --prefix apps/creator-studio/ui` |
| Creator MCP / Task / Workspace | `cargo test -p agent-vitals-mcp` |
| Desktop Preview / Playtest / Host 发布门禁 | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` |
| City Game SDK / Headless | 在 `packages/city-game-sdk` 执行 `npm test`、`npm run typecheck`；按需 `npm run build` |
| City SDK 模板、Mount 或 Snapshot 合同 | 在 `packages/agent-vitals-city-sdk` 执行 `npm test`、`npm run typecheck` |
| 跨层 Rust + TS 合同改动 | 同时运行对应 MCP、Desktop、SDK、Studio 检查；补充 Host ↔ UI 的集成/契约测试 |
| 所有 Rust 修改 | 另执行 `git diff --check` 并人工检查完整 diff/diff stat；不运行会重写 Rust 的格式化器 |

针对性用例应覆盖并行 Preview、操作幂等重放、跨作品/过期引用拒绝、Runner 超时及进程回收、冻结 Snapshot、断言 Verdict、Candidate 拒绝/接受 CAS、自动试玩停止/恢复和 Mount 迁移。不要以只编译通过替代这些行为验收。

## 11. 端到端验收场景

以仓库已有 Tower Defense 工程作为纵向切片，不先开发新的战棋类型。验收步骤：

1. 用户可识别该工程是可试玩样例、可编辑模板还是只读 Build。
2. 用户试玩样例后，以它创建独立的 Code Game Project，不修改原始来源。
3. 选择一个真实 City 及 Revision；Host 生成并展示道路/建造区域绑定提案。
4. 用户通过 Studio Agent 请求修改炮塔、敌人或玩法规则。
5. Agent 生成 Build；Studio 展示关联 Candidate/Preview，运行状态按 Preview ID 隔离。
6. 对冻结的 City Snapshot 运行确定性测试和自动化视觉试玩；输入脚本、断言版本、截图及失败诊断绑定相同 Candidate/Build/Run。
7. 失败时 Agent 在有预算的修复轮次内调整隔离 Candidate；每轮使用冻结的 Acceptance Criteria，生成新的候选版本、Build 和测试结果。
8. 用户查看 Changes、在画布中人工试玩并确认；Host 对当前 Candidate 摘要、测试证据、City 绑定和授权统一校验后接受或发布。
9. 拒绝 Candidate 时原工程不变；进程中断或 Studio 重启后可恢复/回收任务、候选、Preview 和证据身份。
10. 将游戏安装到 City 时，不替换 City 世界内容、不覆盖其他游戏，并保留 Installation 与 Run 的独立身份；City Revision 更新后执行绑定迁移检查。

**MVP 完成条件：** 以上流程能在目标桌面构建上重复完成；正常、失败、超时、版本冲突、Agent 额度耗尽及 Preview 并行等路径都有明确反馈。仅有 API 测试或 Agent 口头确认不算端到端验收。

### 11.1 非功能性验收目标

下列数值仅作首次基准测试的**建议目标**，不能直接作为阻断发布的硬门槛。每项报告必须注明设备型号/操作系统、City 大小、Game 模板、缓存状态、样本量及测量区间；先测现状，再由团队确认正式阈值。

| 指标 | 初始目标建议 | 测量边界 |
|---|---:|---|
| 小型内置模板 Remix | ≤ 3 秒 | 从确认模板到工作区可操作；不含 Agent 思考时间 |
| 示例 Code Game 构建 | ≤ 10 秒 | 固定基准设备、热/冷构建分别记录 |
| 标准 Headless 场景 | ≤ 10 秒 | 指定 Scenario、Tick 预算、机器配置 |
| 基准 City Preview 就绪 | ≤ 5 秒 | 从 Host 接受请求到可交互帧；记录 City 规模 |
| Preview 并行串线 | 0 次 | 多 Build/City/Session 并行压力回归 |
| 相同输入重放 | 结果一致 | 固定 Seed、Build、Snapshot、Scenario 和运行器版本 |
| Candidate 拒绝后源内容变化 | 0 | 比较基线摘要与被拒候选流程前后 |
| 测试异常退出后资源残留 | 0 个活动子进程 | 包含超时、取消、Host 关闭与崩溃恢复 |
| Studio 重启身份恢复 | 100% 恢复可恢复记录 | Task、Candidate、Evidence、Preview 状态分别报告 |

## 12. 暂缓事项

- 更换游戏引擎或另建 City Game SDK。
- 强制将所有声明式 Game 迁移为 Code Game。
- 大规模移植 OpenGame 的独立 HTML5 模板库。
- 重构整个 Studio 信息架构。
- 在版本、测试和人工审核闭环稳定前建设交易型 Marketplace。
- 一次性增加大量游戏模板或分发平台。

## 13. 风险、假设与审查限制

1. 本审查固定于 `193efa93`；实现问题需在当前目标 `dev` 分支复核后才能定为缺陷。
2. 对 Host/Rust 权威校验、进程隔离和发布门禁的意见，要求检查完整调用链；局部文件缺少逻辑不代表系统其他层绝无实现。
3. 本文没有执行 Cargo、TypeScript 测试、构建、恶意代码测试或桌面真机试玩；P0 项中的复现条件尚待验证。
4. Template Registry、Scenario、Evidence 和 Creative Pipeline 的类型是设计建议，不表示仓库已有对应合同。新接口应优先扩展现有合同并纳入 schema/golden 契约审查。
5. 不应把固定 Tick 上限解释为代码执行沙箱，也不应把 SDK 规则校验解释成对任意 UGC 的完整安全保证。

## 14. 参考

- 审查基线：[Oh Agent commit `193efa93`](https://github.com/Oh-Agent-AI/oh-agent/commit/193efa93c0ab832dfb95deca714dd5a399d29fa3)
- 创作工作区信息架构：[CREATOR_STUDIO_WORKSPACE_INFORMATION_ARCHITECTURE_2026-11-25.md](CREATOR_STUDIO_WORKSPACE_INFORMATION_ARCHITECTURE_2026-11-25.md)
- Agent 编辑器组件设计：[CREATOR_STUDIO_AGENT_EDITOR_COMPONENT_DESIGN_2026-11-25.md](CREATOR_STUDIO_AGENT_EDITOR_COMPONENT_DESIGN_2026-11-25.md)
- Code Game Preview 隔离：[CITY_CODE_GAME_PREVIEW_ISOLATION_SPEC_2026-11-19.md](CITY_CODE_GAME_PREVIEW_ISOLATION_SPEC_2026-11-19.md)
- Creator Experience Package：[CREATOR_EXPERIENCE_PACKAGE_2026_11_16.md](CREATOR_EXPERIENCE_PACKAGE_2026_11_16.md)
- OpenGame README（仅作产品能力对照，不作为 Oh Agent 的架构依据）：[nexu-io/opengame](https://github.com/nexu-io/opengame/blob/main/README.md)
