# Oh Agent Studio — ACP / MCP Agent 创作执行架构审查与改造 RFC

> 版本：v1.0 · Proposed / Implementation Guide  
> 日期：2026-11-29  
> 目标读者：Creator Studio、Desktop Host、Creator MCP、Living World Engine、Game SDK 开发人员与代码 Agent  
> 审查范围：`dev`（6e3e55c8）和 Living World 集成分支／PR #60、#61、#62、#63、#64；此文为源码与 PR 静态审查，不代表本轮运行过本地单测、GPU 或 Desktop E2E。  
> 相关基线：[Living World Engine RFC v1.1](https://github.com/Oh-Agent-AI/oh-agent/blob/integration/living-world-baseline/docs/OH_AGENT_LIVING_WORLD_ENGINE_REFACTOR_RFC_V1.1_2026-11-28.md)、[Studio Agent Architecture Plan](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/docs/CREATOR_STUDIO_AGENT_ARCHITECTURE_PLAN_2026-11-22.md)。

## 0. 执行结论

**核心判断**：Oh Agent 已有 ACP 会话、Creator MCP 工具、Host 预览/提交、Code Game Candidate 与测试闭环，以及逐步集成的 Scene V2 Candidate 和 Three.js Reconciler。阻碍复杂游戏制作的主要问题不是缺少协议，而是**Agent 执行仍以单轮 JSON Proposal 为终点**，Agent 的真实工具调用、候选编辑、运行观察、持续修复和人工审阅分散在不同通道，尚未统一为一条可恢复的工作流。

**目标**：Studio 默认执行模式改为 `ACP Conversation + Task-scoped MCP Tools + Host-verified Candidate + Live Preview/Test + Human Commit`。保留现有 Proposal-only 模式作为兼容/降级，不拆除原有 Host CAS、权限门禁与证据信任级。

**先后顺序**：

1. 先收 W00 与 W03/W05.4 生产接线门禁；同步可独立实施 ACP 工具事件可见性与任务合同设计。
2. 在隔离 Candidate 上实现受限**写候选／不写正式数据**的 Tool-driven Agent 执行器，贯通 City Scene 单条纵向切片。
3. 复用 Code Game 已有 candidate → file write → build → headless test → verified buildId 工作链，让 Studio 内的 Agent 也能自主执行。
4. City/Game/Story 共享同一 Task/Review UI，但保持各自严格的工件修订、运行和提交合同。
5. 独立实施 W08 模型生成与 Asset Stage 创作闭环，不把“现有 GLB 加载”误当成“Agent 已能自由创建复杂模型”。

**不建议**：删除 ACP、直接开启全局 `--allow-local-writes`、把 Agent 自述“已完成”当作可信证据、绕开 Host 由 Agent 直接写正式 SQLite/Three.js、用截图代替渲染或游戏断言。

## 1. 当前代码状态与分支边界

| 模块 | 当前事实 | 证据／边界 |
| --- | --- | --- |
| `dev` | `6e3e55c8`，Studio 默认 `mode: "restricted"` | [useStudioTasks.ts](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/apps/creator-studio/ui/src/features/agent/useStudioTasks.ts) 第 218–234 行 |
| ACP Client | `initialize → session/new(mcpServers.creator) → session/prompt`；确实注册 Creator MCP | [creator_agent_executor.rs](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/crates/agent-vitals-mcp/src/mcp/creator_agent_executor.rs) 第 797–875 行 |
| Agent 推理合同 | 提示词明确规定“Analyze only”；返回 `summary + operations/game/document/buildId` 的**唯一 JSON 对象** | 同文件第 61–128 行 |
| ACP 事件 | `agent_message_chunk` 累计为文本，`tool_call/update` 主要折成通用进度；`session/request_permission` 自动拒绝 | 同文件第 893–954 行 |
| Host Preview | 执行器解析文本后，Host 内部调用 `creator_scene_preview / creator_city_edit_preview / creator_story_preview / creator_game_preview` | 同文件第 323–413 行 |
| Pull Task | 已支持 `task_list_open → task_claim → task_progress → task_submit_result`；但提交目前只支持 Creator Project 的 `previewId` 与 Code Game 的 `buildId`，明确拒绝 City/Story Pull 提交 | [creator_session.rs](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/crates/agent-vitals-mcp/src/mcp/creator_session.rs) 第 2395–2580 行 |
| Code Game | Candidate 源码编辑、密封构建、无头测试、Host 校验已具备；当前 Push ACP 无写候选授权，不能在同一回合实际完成这条链 | [creator_code_candidate.rs](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/crates/agent-vitals-mcp/src/mcp/creator_code_candidate.rs)、[creator_code_workspace.rs](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/crates/agent-vitals-mcp/src/mcp/creator_code_workspace.rs) |
| W03 | PR #60、#62 已合入 `integration/living-world-baseline`：City Scene candidate preview/commit/read/discard、CAS、256 operations／256 KiB、资产 grant、receipt 校验 | [PR #62](https://github.com/Oh-Agent-AI/oh-agent/pull/62)，[W03 记录](https://github.com/Oh-Agent-AI/oh-agent/blob/integration/living-world-baseline/docs/OH_AGENT_LIVING_WORLD_ENGINE_W03_CITY_SCENE_INTEGRATION.md) |
| W05.4 | [PR #64](https://github.com/Oh-Agent-AI/oh-agent/pull/64) 仍在评审中：CityEngine 帧钩子、稳定候选层、draw 成功才产出 frame observation。**Studio producer、GLB bytes 接线、pick、receipt→Host、Desktop E2E 未完成** | [W05.4 记录](https://github.com/Oh-Agent-AI/oh-agent/blob/feat/living-world-city-frame/docs/OH_AGENT_LIVING_WORLD_ENGINE_W05_4_CITY_FRAME_INTEGRATION.md) |
| Asset Stage | 现有开发页 `/asset-stage.html` 能加载受授权 Factory/GLB 并截图、校验、卸载；这是资产调试器，尚非 Agent 程序化复杂建模工作区 | [Asset Stage 记录](https://github.com/Oh-Agent-AI/oh-agent/blob/integration/living-world-baseline/docs/LIVING_WORLD_ASSET_STAGE.md) |

**版本纪律**：PR #60/#61/#62/#63 合到的是 `integration/living-world-baseline`，不是 `dev`；PR #64 暂不视为已发布。所有开发 PR 应明确 base SHA、实际可见依赖与是否经过 W00，禁止把跨分支实现说成 dev 的已上线能力。

## 2. 问题定位与优先级

### P0-1：执行器把文本 JSON 当成果，而不是工具事实

`execution_prompt()` 明确要求只分析、返回 JSON。`AcpAgentExecutor::drive()` 在首轮输出无法解析时再给一次“补全提案”提示；`parse_proposal()` 从任意文本片段扫描 JSON 对象。就算 Agent 已经直接调用预览工具，修复提示仍要求返回“发送给预览工具的内容，而不是预览回执”。`finish_with_host_preview()` 再代为创建 Host Preview。

后果：

- Agent 实际 tool-call 成功与否不是 Push 执行器的主要成功判据。
- Agent 在一轮内很难循环执行“观察 → 修改 → 验证 → 再修改”并形成多次可追溯的候选版本。
- 用户看到面向机器的 JSON 合同；复杂任务无法由最终一段 `operations` 或完整 `document` 自然表达。
- 大型游戏任务易出现一次性输出过长、解析失败、输出格式偏移；源码当前仅累计最多 16 KiB Agent 消息文本。

**决策**：保留 `ProposalExecutor`，新增 `ToolDrivenExecutor`；Tool-driven 终态凭 Host 核验的 `candidateRef / previewId / buildId / receipt`，不解析模型最终自然语言作为执行证明。

### P0-2：受限模式不区分“安全编辑候选”和“提交正式版本”

Studio 前端固定传 `restricted`。ACP `session/set_mode` 只接受 agent 声明的 `plan / read-only / restricted`；无此能力即拒绝；`session/request_permission` 当前直接拒绝全部授权请求。传给 MCP 的命令只有 `data-mcp serve`，没有写入开关。Codex CLI `exec` 路径又因为没有审批处理器而拒绝 restricted。

结果是：默认 Push ACP 能读取与形成预览提案，却无法通过 MCP 修改 Code Game 候选代码并构建测试。**全局打开 `full-access` 不是修复**：必须将权限拆为只读、隔离 Candidate 写、真实构建测试、最终提交/发布四级，由 Host 逐次校验。

### P0-3：Push / Pull 的工件语义不一致

Push 可通过 Host 生成 City/Story Preview；Pull `task_submit_result` 只接受 Creator Project 的 `previewId` 或 Code Game 的 `buildId`，City/Story 明确返回 `pull_result_scope_unsupported`。统一 `confirm_task_save` 对 Code Game 直接拒绝，要求走另一个 Candidate commit 面。

结果是：同一个 Studio 对话界面无法真正用单一任务流程完成 City、Story、Declarative Game、Code Game，更不用说跨工件游戏制作。应共用**任务状态机与审核模型**，但保留每种工件独立的最终提交适配器。

### P0-4：W03 写面和 W05 渲染面尚未交汇

W03 已能在 Host 创建 City Scene Candidate，严格复核资产 grant、scene digest、revision 和 Renderer Receipt；W05.4 已准备稳定的 Three layer。**Studio 尚未把 W03 candidate scene + 精确资源字节送到 W05 layer**，也未把该 layer 观察到的真实帧 receipt 回给 Host 作为人工确认提交证据。

现阶段只能证明“接口分别存在”，不能证明“Agent 发出一次 MCP 修改 → Studio 显示 → 观察到有效帧 → 保存并重载”。

**确认权需要特别核对**：W03 MCP 的 `creator_city_scene_commit` 目前在 schema 中要求调用者传 `confirmed: true`，W03 记录同时明确承认尚未绑定现有 Task/Confirm 证据链。布尔参数本身不是用户点击的可信证明。正式接线时应由 Host 从当前 Studio review intent／受信请求路径核对授权，不应直接采信 Agent 可填的 `confirmed` 字段；这属于上线前必须关闭的权限缺口，而不是只改前端按钮。

### P1-5：事件账本存在，但不是完整的 Agent 操作时间线

`creator_session.rs` 已有有序事件、来源和 `trustLevel`；`useAgentActivity.ts` 仅持久化最近 6 条 Studio 转发活动；`SessionTimelineView.tsx` 主要表示用户回合及当前任务；`StudioTaskPanel.tsx` 把完整事件、原始证据放在折叠详情中。ACP `tool_call/update` 只产生通用统计式消息，缺少工具 ID、生命周期、受影响 Candidate、Host 观测状态的可读映射。

结果是“Agent 发了一串 JSON”与“Agent 真做了什么”在体验上难以区分。需要**结构化进度投影**，而不是把未经脱敏的原始 MCP 参数全部打印到聊天记录。

### P1-6：复杂任务的持续会话与 Candidate 生命周期脱节

当前 Studio 快速执行一条 `creator.task.execute`；前端单次默认超时为 300 秒，后端上限 600 秒。ACP 进程与会话在单次执行边界中启动，未把跨回合的工具历史／执行检查点绑定到下一轮创作。W03 的 City Candidate 内存 TTL 为 300 秒，重启即消失；Code Game Candidate 则有相对完善的持久化身份。大型游戏开发需要可恢复的工作检查点、工具重试幂等和候选延续策略，不能假设单次模型推理就足够。

### P1-7：新资产创作仍有独立缺口

W03 模型 grant 仅允许绑定 City 已 pin 世界包的精确 GLB 或官方 Factory；Asset Stage 能验证现有资产，却没有“Agent 创建一艘全新邮轮 → 生成几何与材质 → 注册新 assetRef → Stage 检查 → City 引用”的生产安全链。该能力按 Living World RFC v1.1 属 W08。**不能用 W05 热更新完成宣称替代模型建模、编译和资产入库能力。**

## 3. 目标架构与协议分工

`ACP` 仍是 Agent 会话传输、文本和工具活动通知、用户插话与能力协商的外层；`MCP` 是 Agent 调用 Studio 业务工具的工具面；`Host` 是身份、版本、预算、资产字节与保存的可信执行面；`Engine/Runtime` 是场景渲染、行为和游戏测试执行者。

```mermaid
flowchart TD
  U["Studio Chat / Task"] --> A["ACP Agent Session"]
  A --> M["Scoped Creator MCP"]
  M --> H["Host Authority / Candidate"]
  H --> R["Scene Renderer or Game Runner"]
  R --> E["Receipt / Telemetry / Capture"]
  E --> A
  E --> V["Review UI"]
  V --> C["Host CAS Commit"]
```

**两条独立但协作的通道**：

- **Control plane**：`taskId、agentSessionId、planRevision、grants、step/status、权限请求、取消/恢复、用户确认`。
- **Artifact plane**：`artifactId、baseRevision、candidateId、candidateRevision、sceneDigest 或 workspaceDigest、previewId/buildId、render/test receipt`。

聊天文本只解释意图与结果；每个实质操作必须有业务工具调用和 Host 产生的可验证结果。**不让 Agent 输出的文字或某个工具名称本身成为“已保存”的证据。**

## 4. Agent Tool-driven Execution V2 合同

### 4.1 统一 Task Envelope（建议新增版本，不直接覆盖 V1）

```json
{
  "schemaVersion": 2,
  "taskId": "task-...",
  "agentSessionId": "agent-session-...",
  "executor": "acp:codex",
  "executionMode": "tool-driven",
  "intent": "在港口创建一艘可互动的邮轮",
  "artifact": {
    "kind": "creator-city",
    "id": "city-...",
    "expectedRevision": 12
  },
  "scope": {
    "allowedArtifacts": ["city-..."],
    "allowedToolClasses": ["read", "candidate-write", "validate", "preview", "test"],
    "commitPolicy": "human-only"
  },
  "budget": {
    "maxToolCalls": 80,
    "maxRepairRounds": 3,
    "maxElapsedMs": 900000
  },
  "acceptanceCriteriaRevision": "sha256:..."
}
```

以上是**建议结构示例，字段值为示意**，并非仓库已实现的类型或最终预算。City/Project/Story 的 `expectedRevision` 为数字；Code Game 使用 64 位摘要，不能强制转成数字。新 Asset Candidate 需另定义自己的版本身份。

`scope` 不能只作为可被模型改写的 JSON 传给 MCP。应由 Host 记录不可伪造的授权上下文（task / artifact / agent / Studio instance / TTL / capability），服务端每次执行工具时核对；MCP 参数中的 ID 只用于定位，不提供授权。

### 4.2 操作回执（对 Studio 和 Agent 的统一投影）

```json
{
  "taskId": "task-...",
  "callId": "call-...",
  "tool": "creator_city_scene_preview",
  "status": "succeeded",
  "trustLevel": "host-observed",
  "artifactRef": {"kind": "creator-city", "id": "city-...", "baseRevision": 12},
  "candidateRef": {
    "candidateId": "city-scene-candidate-...",
    "candidateRevision": 4,
    "sceneDigest": "sha256:..."
  },
  "result": {
    "previewId": "city-scene-preview-...",
    "validationStatus": "passed"
  },
  "error": null
}
```

建议按 `callId` 聚合 ACP `tool_call` 与 `tool_call_update`，状态为 `started / running / succeeded / failed / cancelled`；工具参数只保留白名单里的目标、计数、版本与摘要，不记录本地路径、密钥、完整 prompts、模型思维链或大量源代码。Host 回执和 Agent 陈述要用不同 `trustLevel`。

### 4.3 工具能力分层

| 能力层 | 典型工具 | 默认策略 |
| --- | --- | --- |
| Read | `creator_capabilities_list`、`creator_template_list`、`creator_scene_describe/inspect`、`creator_code_file_read` | 同任务 Scope 内允许；敏感内容按必要最小化返回 |
| Candidate Write | W03 `creator_city_scene_preview`（编辑候选）、Code Game `creator_code_candidate_create / creator_code_file_write` | 仅隔离候选；绑定 task/artifact/base/candidate rev；限批次与资源 |
| Observe | `creator_scene_capture`、Asset Stage `screenshotEvidence`、render receipt | 当前候选精确身份；UI 明示截图流向，远端模型需用户授权 |
| Validate / Build / Test | `creator_scene_validate`、`creator_code_build`、`creator_code_test`、City 场景静态/运行断言 | Host/Runner 执行；结果与输入构建/场景摘要绑定 |
| Commit / Publish | W03 `creator_city_scene_commit`、`creator_project_commit`、`creator_code_candidate_commit`、发布/安装 | **只能经 Host 的用户确认和类型适配器**；不能因 Agent 获得 candidate-write 而放行 |

不要让 MCP 直接暴露 `THREE.Object3D`、数据库文件路径或任意本地脚本执行。Engine Runtime 的每帧动画由可信系统推进，Agent 不需要在每帧调用 MCP。

### 4.4 Agent 执行状态机

```mermaid
stateDiagram-v2
  [*] --> ready
  ready --> running
  running --> candidateReady
  candidateReady --> observing
  observing --> running: 修复或继续
  observing --> awaitingReview: 验收通过
  running --> needsInput: 重大歧义或授权
  needsInput --> running: 用户回复
  awaitingReview --> accepted: Host 提交成功
  awaitingReview --> rejected: 用户拒绝
  running --> failed: 预算或执行失败
  running --> cancelled: 用户取消
```

`candidateReady` 和 `observing` 是 V2 增量阶段，不要求立刻修改既有 SQLite phase enum；可以先作为类型化 step/event，避免破坏已部署任务行。恢复时以 Host 工件账本为准，不根据聊天重放直接执行写操作。

### 4.5 权限／可恢复性细节

1. ACP Agent 必须完成能力协商：是否支持外部 MCP、工具更新、独立运行模式、权限回调、可恢复 session。缺能力时说明原因并回落到 Proposal-only。
2. 现有受限 `plan/read-only/restricted` 模式不能直接认为支持“候选写”。建议单独定义 Host 批准的 `candidate-edit` tool grant；对 agent 本身的 ACP 模式按实际能力选择，所有实质授权始终由 MCP/Host 强制校验。
3. 不把 `--allow-local-writes` 用作全部写能力的唯一授权。它至多是工具服务端启动开关；W03 的 City scene preview 还受 `--enable-city-tools` 门控。具体 `taskId`、artifact、允许目录、预算、版本及提交权限必须独立核验。新工具权限表不得漏掉既有开关，也不能为了方便把所有 City 操作全局启用。
4. `session/request_permission` 从“无条件拒绝”改为 Host 审批桥，但禁止把 `preview_confirm` 纳入可记忆授权。权限请求必须显示工具、目标、预计副作用；不能批准范围外的 fs/terminal 调用。
5. ACP 的 `cwd=std::env::temp_dir()` 现状应针对 Code Game 改成受控 workspace/候选目录的明确配置；不要让工作目录成为跨项目权限通道。CLI 回退路径也应走同一 MCP Host 授权。
6. 每次工具变更有 `operationId / requestHash`，超时先查询 `operation_status`，不在不确定状态重复创建候选或提交。
7. 重启恢复至少保存任务状态、候选引用、已核验构建与诊断、模型会话摘要；W03 内存候选在 TTL 300 秒后会失效，应明确“重新创建候选并验证”策略，不能假装可无限续期。

## 5. 四种内容的统一创作流程

### 5.1 Game：优先模板，尽快试玩

例：`“做一个飞机穿环游戏，能在我的城市里玩。”`

1. Agent 调用 `creator_template_list` 和 City/资产能力发现，选用官方 Flight 模板；锁定当前 City、Game SDK、资产版本。
2. 根据模板参数生成声明式 Game 定义及可编辑的场景对象。首次以“可运行的最小版本”为目标。
3. Host 验证 Game DSL、City 兼容性和资源引用；快速启动独立 Preview。
4. Agent 读取运行结果和可见截图，自动调整关卡圈位、计时、碰撞与难度。
5. 用户说“增加三个圈、改成夜景”时，继续修改同一 Candidate，而非从零重造；用户确认后按 Host CAS 保存。

这不需要新建“Code Game”用户品类。前台统一显示“游戏”，内部的 `runtime=declarative|code` 只是工具链路由。

### 5.2 自由代码游戏：利用现有 Code Candidate 闭环

例：`“做一个有三波敌人的塔防游戏。”`

Agent 工作流：`creator_code_candidate_create` → 读取模板与 SDK → `creator_code_file_write(candidateId)` → `creator_code_build` → `creator_code_test` → 读取失败的 telemetry/HUD/场景诊断 → 修复候选 → 重建重测 → `creator_task_submit_result(buildId)`。

Host 必须复核 sealed build 来源、fork 基线与测试 `verdict=passed`。成功的无头测试只证明配置下的测试通过；真实 City Playtest 仍是独立证据。2026-11-18 的 [Code Game Agent Loop](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/docs/CODE_GAME_AGENT_LOOP_2026_11_18.md) 已证明外部 MCP Agent 可以走通原型，Studio 内 ACP 仍缺授权与任务编排接线。

**待修**：统一 Studio Task 的 Code Game 人工确认及 candidate commit 适配器；当前统一 `confirm_task_save` 对 code-game 明确不支持。把现有 PR11 冻结验收和修复预算接到实际 Tool-driven loop，不能只在提示词里建议 Agent 修复。

### 5.3 World / City：以 W03 Candidate + W05 Render Receipt 为真值

例：`“在港口创建一艘船，缓慢沿航线移动。”`

1. 发现已安装精确模型或受信 Factory；无资产时先进入 Asset Authoring 工作流，不伪造 `assetRef`。
2. 通过 W03 MCP `creator_city_scene_preview` 创建／修改 Scene V2 候选和路径，保留 `candidateId + candidateRevision + sceneDigest`。
3. Studio producer 将**当前候选**和相同 pin 的 GLB 字节传给 W05 `WorldSceneCandidateLayer`；同一 viewport/Entity identity 下增量 reconcile。
4. Engine 成功 draw 后产生绑定当前 generation/frame 的 receipt；Agent 可继续用当前候选专用 capture/inspect 获得视觉反馈。
5. Host 校验 receipt + grant + CAS 后，由用户确认执行正式提交；重新打开 City 读取已提交 overlay。

**注意**：W03 允许最多 256 条 Scene V2 ops、256 KiB；旧 `creator_scene_preview` 仍是 Project 的 128 ops，当前 ACP City 提案仅 1–16 条 `world.set`。这些限制属于不同入口，不能混用或简单提高 prompt 长度绕过。

### 5.4 Story：图结构与运行测试，不只靠完整 JSON 覆盖

例：`“加入一段 NPC 发现失踪乘客的悬疑剧情。”`

首版继续使用 `creator_story_preview` 校验完整 Story 文档及 canon；长期将 Story Candidate 工具细化为节点与边的稳定 ID 补丁，如 `story.node.upsert / story.edge.upsert / story.canon.patch`（**拟新增 API，不代表已存在**）。

Agent 每步检查图连通性、事实冲突、不可达分支、StoryRun 兼容，并以候选 digest 产生验收证据。City 中的 Story 安装仍需另行检查当前 City revision 和用户确认，不能把“故事生成”自动等同于“已经安装并触发”。

### 5.5 Model / Asset：复杂邮轮建模归入 W08

例：`“创建一艘现代豪华邮轮。”` 默认先在 Asset Stage 建模：船体轮廓 → 多层甲板 → 窗户／救生艇 → 材质与 LOD。Agent 通过**受限程序化建模工作区**生成几何，导出受校验 GLB 和可重复编辑的参数／源码；Asset Stage 提供截图、法线、尺寸、三角面、材质和资源检查；注册为新的版本化 `assetRef` 后才能被 City/Game 引用。

W02-B 当前只提供现有 Factory/GLB 的 stage 预览，W03 的 City grant 只接受已安装 pinned world package 的 GLB；程序化任意资产生成、项目资产 grant 和安全隔离未完成前，不应在 UI 宣称“可自由制作复杂邮轮模型”。

## 6. Studio 用户交互：让人只关心作品

保持 **Sessions / Chat / Live Preview** 三栏布局，不新增专业建模 IDE 作为默认界面。右侧 Preview 只在当前任务上下文切换 World、Story、Game、Model/Asset Stage。

**聊天主流程**：

1. 用户：“创建一个能开飞机穿越城市的游戏。”
2. Agent：“我会基于 Flight 模板先做一版可玩的游戏。”随即开始调用 MCP。
3. Chat 显示简单进度：“已读取模板”“已创建候选”“构建通过”“正在试玩”“修复碰撞问题”；展开后可看工具、时间和可信回执。
4. 右侧预览同一 Candidate；Agent 能读取截图/验证信息并继续改。
5. 用户：“把飞机换成红色，速度降低一点。”Agent 获取当前 targetRef，继续更新；不需要填写 JSON、手工重建 session 或每次审批。
6. 符合验收后呈现 **变更摘要 + 试玩证据 + 确认保存 / 继续修改 / 放弃**。

**用户介入规则**：

- 默认不询问可合理推断的风格、参数和低风险实现细节。
- 只有目标显著歧义（模型展示还是可驾驶游戏）、需要访问外部资源／隐私图片、超出预算或即将进行不可逆操作时才询问。
- 只在最终提交／发布以及超出既有任务授权的高风险工具请求时要求确认；Candidate 小改可连续执行。
- 用户点选实体后自然语言“这个再大一点”，必须由 Host 附带稳定 `targetRef`、候选版本与选中部件；不能靠 Agent 自行猜测名字／坐标。

**明确区分 UI 状态**：Agent 正在处理（推理/调用）、Host 候选已更新、Renderer 已观察、测试通过、等待用户确认、正式版本已保存。禁止把 `tool_call succeeded` 或 Agent 文字等同于保存。

## 7. 建议修改的代码触点

| 优先级 | 现有文件／领域 | 建议改动 |
| --- | --- | --- |
| P0 | `crates/agent-vitals-mcp/src/mcp/creator_agent_executor.rs` | 拆 `ProposalExecutor` / `ToolDrivenExecutor`；ACP tool-call 规范化、权限桥、真正的工具结果终止条件、会话恢复；保留原提案兼容 |
| P0 | `crates/agent-vitals-mcp/src/mcp/creator_session.rs` | Task V2 execution policy、工件类型提交适配器、typed progress、verified result；补 City/Story Pull；Code Game Review/Commit 衔接 |
| P0 | `crates/agent-vitals-mcp/src/mcp/creator_studio.rs` + `mod.rs` | 基于 Task grants 的 tool policy；W03/Code Candidate 工具按 scope 路由，权限和错误码完整覆盖 |
| P0 | `apps/creator-studio/ui/src/features/agent/useStudioTasks.ts` | 不再无条件固定 proposal-only restricted；按可用 capability 选择 Tool-driven；支持多轮会话、目标继续、取消、回复权限 |
| P0 | `apps/creator-studio/ui/src/features/city/citySceneHost.ts`、`citySceneContracts.ts` | W03 Candidate 的 producer、身份和 receipt 断言；独立使用现有 Host 单一写面 |
| P0 | `apps/creator-studio/ui/src/features/city/CityViewportPanel.tsx`、`apps/agent-city/ui/src/viewport/worldSceneCandidateLayer.ts` | 复用 W05.4 稳定层；精确 GLB 文件映射、同层增量更新、pick adapter、receipt 回 Host |
| P1 | `StudioTaskPanel.tsx`、`SessionTimelineView.tsx`、`useAgentActivity.ts` | Tool 事件卡、进度阶段、Host-trust 标识、当前候选对比、审查按钮；限制原始 JSON 暴露 |
| P1 | `creator_code_candidate.rs`、`creator_code_workspace.rs` | 将现有 candidate/build/test 工具纳入 Push ACP；多轮修复预算、稳定 sealed build、实际 City 测试 |
| P2 | `apps/agent-city/ui` Asset Stage + `creator_assets.rs` | W08 受限生成工作区、GLB 验证、可编辑模型部件与精确资产注册；先独立于 W06 交付模型预览闭环 |

新增类型、事件与适配器放到现有模块边界内；**不新增与 Creator MCP 平行的一套 Studio Agent 工具协议，不重造 City 数据库，不让 UI 直接操作 Three Object3D。**

## 8. 分 PR 实施计划与依赖

### COMM-01：ACP 事件与 Studio 观测可视化（可先行）

- **工作**：解析 `tool_call / tool_call_update` 的稳定 ID、name、status、开始结束时间；建立脱敏事件投影与 Task timeline 关联；把 Agent 文本和 Host 结果分开。
- **不改变**：任何写入授权、数据库正式工件、既有 Proposal fallback。
- **验收**：Mock ACP 发生 3 次 MCP 调用（成功／失败／取消）时 UI 正确显示；重复、逆序和 reconnect 不重复计数；无 raw secrets 和路径泄漏。

### COMM-02：Task-scoped Tool-driven ACP Executor

- **工作**：引入显式 `executionMode` 与按 Task 授权的 MCP server context；权限桥；Candidate write allowlist；会话与预算；Host verified outcome；Push/Pull 复用同一任务状态机。
- **不改变**：用户提交与发布须人工确认；未获得 grant 的工具默认拒绝。
- **验收**：ACP 可用 2–4 个真实工具生成候选预览，不再依赖 JSON Proposal；同任务跨对象、跨项目、过期 grant、拒绝权限全部 fail-closed；无 MCP 能力的 ACP agent 诚实降级。

### COMM-03：W03 + W05.4 City 可见候选闭环（依赖 #62/#64 与 W00）

- **工作**：`useCityScenePreviewCandidate`（建议名）、资源字节授权映射、稳定 viewport、select/pick、真实 render receipt、用户确认后 City commit、拒绝／重启恢复。
- **验收**：Agent 创建景观飞机 → 热更新真实 City → 修改速度保持 motion phase → 撤销／确认 → 重开仍存在。无真实 draw、旧 generation receipt、篡改 digest 均不能提交。
- **说明**：这是 Living World **W06 入口**，并非 COMM-02 单独完成即可上线。

### COMM-04：Code Game Tool Loop（可与 City UI 接线相对独立）

- **工作**：Studio ACP 能认领受限 Code Candidate、编辑源码、build/test/修复；共享 PR11 冻结判据与预算；人类 Review 与 code candidate commit 衔接。
- **验收**：Tower Defense 首轮测试失败，Agent 在候选代码中自主修复后 sealed build 测试通过；未经测试的 buildId、不同 workspace 的 buildId、取消后旧构建不能混入正式版本。

### COMM-05：Story、Declarative Game 与跨工件任务组合

- **工作**：扩展 Story/City Pull 提交及 Reviewer Adapter；制定 `GameProject` 中多个工件的依赖计划（World → Asset → Game → Story），每个子工件保留独立 Candidate 与 CAS。
- **验收**：同一用户请求创建城市场景、装载模板游戏和剧情入口；一项失败不会伪称整单完成；提交前显示各工件的版本与独立复核结果。
- **非目标**：首版不做跨多个数据库/世界的全局分布式原子事务；若不能原子提交，UI 必须明确各子工件独立审批和补偿策略。

### COMM-06：Agent Model Authoring / Asset Stage（W08）

- **工作**：参数化或受限代码建模工作区、GLB/Factory 结果安全验证、Asset Stage 多视角截图及统计、导入资产目录、可复用版本化 assetRef、City grant。
- **验收**：用户“创建一艘邮轮”→ Agent 分批生成船体/甲板/细节 → Stage 预览 → 局部修改 → 导出 → City 安装引用；非法模型、超预算、坏 digest、重复卸载和内存泄漏均被检测。

### COMM-07：正式 E2E 门禁与发布准备

- **工作**：在相同 HEAD、真实 Desktop/真实 renderer 下收 W00、W06 场景、Code Game、Story/Asset；记录操作者、截图、resource counters、build/scene digest、版本与回执。
- **验收**：测试结果能重放；没有 GPU 权限、没有真实 UI 点击、仅 mock 或仅 headless 的记录明确标注 `not-run / partial`，不可作为产品验收通过。

**推荐合并顺序**：COMM-01 → COMM-02（隔离候选）→ COMM-03（W03/W05.4/W00 后）→ COMM-04/05 → COMM-06 → COMM-07。COMM-01 与无共享文件的证据/设计工作可提前开展；涉及 `creator_session.rs`、Host route 与 schema 的 PR 串行合入。

## 9. 测试矩阵与质量门槛

| 层级 | 必须覆盖的场景 | 关键不变量 |
| --- | --- | --- |
| ACP Adapter | 初始化、MCP 注册、tool_call/update、权限请求、取消、超时、连接断开、上下文恢复 | tool call 成功不等于 Host 提交；失败可复核且无敏感数据 |
| MCP 权限 | 可读、仅候选写、跨任务/跨项目、无 grants、过期、拒绝授权 | 项目 ID 不等于权限；没有不可控 local file write |
| Task/Store | 并发 claim、操作幂等、计划修订、候选引用过期、重启恢复、证据来源 | CAS、scope、trustLevel、冻结验收不能绕过 |
| City Scene | 256/257 ops、path/object 批次、GLB grant、A/B/C 逆序、render fail、context loss、discard | 旧候选和旧 receipt 不能覆盖新候选或提交 |
| Three.js | 稳定根节点、实体 identity、motion phase、100 次更新、共享 GLB/COW、GPU 统计 | 不重复挂载 Canvas/CityParts；无 double-dispose 与泄漏 |
| Game | Flight 模板 5 分钟内形成可玩最小版本（产品目标，需测实际耗时）；Tower Defense build/test/修复 | 真实玩法运行结果，不用 Agent 自述替代 |
| Story | graph/canon 校验、不可达节点、安装 revision、StoryRun 重启 | 故事候选不等于已安装／已运行 |
| Model | 邮轮轮廓→部件修改→GLB 导入/校验→Stage→City | 新模型受 sandbox、大小/面数、来源与资源生命周期约束 |
| Desktop | Studio 点击发送、Agent 工具行为可见、预览、继续修改、确认/拒绝、重开 | Host 证据和最终画面可对应同一 Candidate/Build |

建议非功能指标作为**目标而非现成实测**：已缓存 Scene 更新到实际渲染帧 p95 ≤200ms；冷资源加载 p95 ≤2s；所有候选和构建操作有可取消上限；修复轮与工具调用有明确预算；长任务能够从持久账本继续。性能统计须注明设备、城市规模、样本数与推理时间是否计入。

## 10. 立即开工的具体顺序

1. **以目标分支重新读取 `AGENTS.md` 和 W00 门禁**，核实 dev 与 integration SHA、PR #64 是否合并、同一真实 Desktop build 是否可用；不要直接把现有 dev 的独立 Preview 当作 W03 Scene 成功。
2. 开 COMM-01：ACP 工具事件投影和 Studio 可见活动卡。它不依赖新的持久化 schema，可先提升问题可观测性。
3. 同时冻结 COMM-02 的 Tool Grant、VerifiedOutcome、错误码、Candidate identity 与能力协商合同；补“安全候选编辑”与“正式提交”分离测试。
4. W03/W05.4 接线成熟后，优先用最小垂直样例“创建一架景观飞机、飞高一点、放慢速度、确认保存”收齐闭环，再扩到 Game/Story/复杂 Asset。
5. Code Game 先复用现有工具和测试 runner，不新开代码游戏品类；只补 Studio ACP 自主调用及最终 Review/Commit。
6. 产品交互只保留 Sessions / Chat / Preview，Agent 自动执行并呈现可信阶段，复杂专业细节收进可展开日志。

## 11. 禁止的捷径与回滚原则

- 不用 `mode=full-access` 或全局 `--allow-local-writes` 代替细粒度 candidate grant。
- 不为省事让 Agent 直接写 Host SQLite、游戏发布目录、主 CityEngine 或共享模型缓存。
- 不用“生成 JSON → 宿主直接提交”绕过真实 Preview、用户确认及 CAS。
- 不用合成 snapshot、Screenshot、tool-success 或 `confirmed=true` 的客户端自述代替原生 Host/render evidence。
- 不把 W03 候选 TTL 放大到无限期来假装长任务恢复；应明确重新基于最新基线 fork/repreview 和冲突策略。
- 不把 City, Story, Code Game 的修订号混成一个整数，也不把 `previewId`、`buildId`、`sceneDigest` 当作通用同义字段。
- 每个 PR 可单独回滚；跨版本新增类型用 `schemaVersion`，旧 Proposal-only 不受破坏；MCP 新工具默认未授权不可用。

## 12. 来源与核实边界

1. [ACP/CLI 执行器源码（dev）](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/crates/agent-vitals-mcp/src/mcp/creator_agent_executor.rs)；[Creator Task/MCP 账本（dev）](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/crates/agent-vitals-mcp/src/mcp/creator_session.rs)；[Creator MCP 工具表（dev）](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/crates/agent-vitals-mcp/src/mcp/creator_studio.rs)。
2. [Studio Task Hook](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/apps/creator-studio/ui/src/features/agent/useStudioTasks.ts)、[StudioTaskPanel](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/apps/creator-studio/ui/src/features/agent/StudioTaskPanel.tsx)、[Session Timeline](https://github.com/Oh-Agent-AI/oh-agent/blob/dev/apps/creator-studio/ui/src/features/agent/SessionTimelineView.tsx)。
3. [W03 PR #62](https://github.com/Oh-Agent-AI/oh-agent/pull/62)、[W05.4 PR #64](https://github.com/Oh-Agent-AI/oh-agent/pull/64)、[W00 Snapshot PR #58](https://github.com/Oh-Agent-AI/oh-agent/pull/58)、[Motion/Behavior PR #61](https://github.com/Oh-Agent-AI/oh-agent/pull/61)。
4. [Living World Engine RFC v1.1](https://github.com/Oh-Agent-AI/oh-agent/blob/integration/living-world-baseline/docs/OH_AGENT_LIVING_WORLD_ENGINE_REFACTOR_RFC_V1.1_2026-11-28.md)、[Asset Stage](https://github.com/Oh-Agent-AI/oh-agent/blob/integration/living-world-baseline/docs/LIVING_WORLD_ASSET_STAGE.md)、[Studio 重构执行计划](https://github.com/Oh-Agent-AI/oh-agent/blob/integration/living-world-baseline/docs/CREATOR_STUDIO_REFACTOR_EXECUTION_PLAN_2026-11-27.md)。

本轮是跨分支源码和 PR 信息的静态审查，没有本地仓库 checkout，也没有执行新的测试；文中状态以 2026-11-29 检索到的分支/PR 为准。所有新增 DTO、接口名称、指标和排期均为建议，实施前应在实际目标分支核对变更并补真机测试证据。
