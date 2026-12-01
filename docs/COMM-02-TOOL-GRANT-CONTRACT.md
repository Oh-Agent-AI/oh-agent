# Oh Agent COMM-02 · Tool Grant Contract（任务作用域工具授权合同）

> 版本：v0.2 · 已合入 dev，验收进行中  
> 日期：2026-11-30（v0.2 按评审修订）  
> 状态：**实现已合入 dev（45b4dde0 / 5076ae73），真实验收待完成。** 文中标"拟新增"的类型、函数与工具名都是建议；标"现有"的符号已在 `dev` 源码上核对。  
> 评审记录：2026-11-30 评审通过原则，采纳分级读取、selectedCandidate、同版本复用验证三个决定（已并入 §3/§4/§10）。  
> 关联：[VerifiedOutcome Contract](COMM-02-VERIFIED-OUTCOME-CONTRACT.md) · [Trusted Confirmation Contract](COMM-02-TRUSTED-CONFIRMATION-CONTRACT.md) · [端到端场景：可驾驶的邮轮](COMM-02-E2E-CRUISE-SHIP-SCENARIO.md)  
> 上游：《Studio — ACP / MCP Agent 创作执行架构审查与改造 RFC》COMM-02  
> 贯穿原则：**Studio 负责授权和验证，Agent 负责创作和迭代。**

## 0. 这份合同解决什么

Tool-driven 执行里，Agent 通过执行器拉起的 creator MCP server 自主调用工具。今天这台 server 由 `data-mcp serve` 启动，只有进程级的两个开关（`--allow-local-writes`、`--enable-city-tools`），没有任何"这次执行是谁、为哪个任务、能做什么"的概念。

本合同定义 **Tool Grant（任务作用域工具授权）**：Host 在任务进入执行时签发、MCP server 在每次 `tools/call` 前核对的一份授权记录。

一句话概括：**Agent 可以自主创作，但执行权限由 Studio Host 授予，并且只到"候选"为止。**

这条边界要放在正确的位置上：合同的目的是让 Agent **敢于放手迭代**，不是把它关起来。真正不可逆的只有正式保存，其余操作都发生在可丢弃的候选里；而数据面（脱敏、有界证据、本地账本）已由 COMM-01 与仓库既有规则覆盖。所以本合同只设三处硬边界——不可逆操作、失控的代价上限（且是检查点不是墙，见 §5）、完成判据可信——其余一切为创作体验让路。

范围：

- 授权的数据结构、作用域、权限矩阵、限额、生命周期与撤销。
- 授权在 Studio / Host / MCP / W03 / W05 各层的签发、传递、核对位置。

非目标：

- 不定义"任务怎样算完成"——见 VerifiedOutcome Contract。
- 不定义正式保存的确认——见 Trusted Confirmation Contract。**本合同下的任何授权都不包含正式保存。**
- 不改变现有 Proposal 工作流的任何行为。

## 1. 术语与不变量

| 术语 | 含义 |
| --- | --- |
| Artifact（作品） | 任务的正式对象：Project、City、Story 或 Code Game 工作区。对应现有 `StudioTask.artifact`。 |
| Candidate（候选） | 未提交的工作单元，可过期、可丢弃。Project 的 preview、W03 的 City Scene candidate、Code Game 的 candidate 都是它的现有形态。 |
| Tool Grant | 一张授权记录：某个任务在某次执行尝试中，可以对哪件作品调用哪些工具。 |
| grant token | 不透明的随机串，只交给执行器拉起的 MCP server 进程。账本里只存它的 SHA-256。 |
| 候选写 | 只改变候选、不改变正式作品的写入。 |

不变量（任何一条被打破都算安全缺陷）：

1. **授权不由模型可改写的参数提供。** 工具参数里的 `taskId`、`projectId`、`confirmed` 只用于定位，不提供授权；授权只来自 Host 签发、按 token 取回的记录。
2. **带 grant 的进程默认拒绝。** 不在 `allowedTools` 里的工具一律 `permission_denied`，新注册的工具不会因为"存在"而被放行。
3. **grant 永不包含正式保存。** commit / publish / install / 删除重要内容只能走 Trusted Confirmation。
4. **作用域同时钉住作品种类、作品 id 与修订号。** 只比较 id 字符串不够：Project 任务的 grant 不能因为某个 City 恰好同名就放行 City 工具。
5. **token 不进任何 Agent 可读面。** 不出现在工具返回、事件账本、日志或进度里。
6. **授权可撤销、会过期、有预算。** 三者任一触发后，迟到的调用一律拒绝。

## 2. 数据结构

### 2.1 TypeScript 草案

```ts
/** 作品引用：与现有 StudioTask.artifact 同义，这里是判别联合形态。 */
export type ArtifactRef =
  | Readonly<{ kind: "creator-project"; projectId: string; expectedRevision: number }>
  | Readonly<{ kind: "creator-city"; cityId: string; expectedRevision: number }>
  | Readonly<{ kind: "creator-story"; storyId: string; expectedRevision: number }>
  | Readonly<{ kind: "code-game"; workspaceId: string; expectedRevision: string }>; // 64-hex 内容摘要

/** 候选引用：三份合同共用的绑定三元组。 */
export type CandidateRef = Readonly<{
  candidateId: string;
  candidateRevision: number;      // 每次候选写入 +1，单调递增
  baseRevision: number | string;  // 候选所基于的作品修订号
  contentDigest: string;          // "sha256:<64hex>"，对规范化候选内容求摘要
}>;

/** 可以被授权的能力。commit / publish / install / delete 不在此列，也不可能有。 */
export type ToolCapability = "read" | "candidate.write" | "build" | "test" | "preview" | "capture";

export type ToolGrantLimits = Readonly<{
  maxToolCalls: number;          // 本轮（本次执行尝试）本张 grant 的工具调用上限
  maxTaskToolCalls: number;      // 整个任务累计上限，跨修复轮；防止修复循环放大预算
  maxCandidateRevisions: number; // 单个候选的最大修订数
  maxCaptures: number;           // 视口截图次数；默认 0，见 §4.2
  maxElapsedMs: number;          // 墙钟
  maxBuildMs: number;
  maxTestMs: number;
  maxToolResultBytes: number;    // 单次工具返回给 Agent 的字节上限
  maxAssetBudget: Readonly<{ triangles: number; parts: number; buildMs: number }>; // 程序化模型，沿用 PROC RFC 的 profile
}>;

export type ToolGrantV1 = Readonly<{
  schemaVersion: 1;
  grantId: string;               // 审计与追踪用；可以出现在事件里
  taskId: string;
  attempt: number;               // 修复轮次：每轮一张，覆盖任务全部作品；预算按任务累计
  artifacts: readonly ArtifactRef[]; // 授权清单：任务声明的全部作品，各带自己的修订号
  /** 用户在任务里明确指定要参考的其他作品；分级读取的第二层（评审决定 2026-11-30）。 */
  referenceArtifacts: readonly ArtifactRef[];
  candidateIds: readonly string[]; // 绑定的候选；空数组表示可在该作品下新建候选
  capabilities: readonly ToolCapability[];       // 声明的能力层，用于展示与审计
  allowedTools: readonly string[];               // 实际执行清单：由 capabilities 展开，再经 Host 白名单过滤
  limits: ToolGrantLimits;
  subject: Readonly<{ executor: string; agentSessionId?: string; studioInstance: string }>;
  issuer: Readonly<{ component: "creator-session"; version: string }>;
  issuedAtMs: number;
  expiresAtMs: number;
  revokedAtMs: number | null;
  revokeReason: "cancelled" | "settled" | "artifact-moved" | "budget-exhausted" | "host-shutdown" | null;
}>;
```

`capabilities` 与 `allowedTools` 同时存在是有意的：前者是人和审计读的层级，后者是 server 逐字核对的清单。放行条件是 **工具名在 `allowedTools` 里**，不是"能力看起来匹配"。

### 2.2 Rust 草案

```rust
pub struct ToolGrant {
    pub grant_id: String,
    pub task_id: String,
    pub attempt: u32,
    pub artifacts: Vec<ArtifactRef>,
    pub reference_artifacts: Vec<ArtifactRef>,
    pub candidate_ids: Vec<String>,
    pub allowed_tools: Vec<String>,
    pub limits: ToolGrantLimits,
    pub expires_at_ms: u64,
    pub revoked_at_ms: Option<u64>,
}

/// 签发：在任务进入 executing 的同一事务里写账本，返回只交给执行器的 token。
pub fn issue(tx: &rusqlite::Transaction<'_>, spec: &ToolGrantSpec) -> Result<GrantToken, ToolError>;

/// 取回：token 不存在、已吊销或已过期都返回 None，调用方按拒绝处理。
pub fn load(db: &rusqlite::Connection, token: &str, now_ms: u64) -> Result<Option<ToolGrant>, ToolError>;

/// 纯函数，不做 I/O：能力层 + 作用域 + 候选归属。拒绝矩阵可以完整单测。
pub fn authorize(grant: &ToolGrant, tool: &str, args: &serde_json::Value) -> Result<(), ToolError>;

/// 执行前原子占用一次预算；本轮与任务累计上限都在同一条 UPDATE 里判断。
pub fn consume(db: &rusqlite::Connection, token_hash: &str, now_ms: u64) -> Result<(), ToolError>;

pub fn revoke(db: &rusqlite::Connection, task_id: &str, reason: RevokeReason) -> Result<(), ToolError>;
```

### 2.3 token 的形态

- 32 字节随机数的十六进制；库里主键是 `sha256(token)`。
- 通过环境变量 `AGENT_VITALS_CREATOR_TASK_GRANT` 交给 MCP server 进程，由执行器在 `session/new` 的 `mcpServers[].env` 里设置。
- 模型即使设法读到了 token 也无法伪造授权：使用 token 必须能取回一条 Host 写入的记录，而记录的作用域、能力、期限、预算都不受 token 持有者控制。

## 3. 授权作用域

| 维度 | 规则 |
| --- | --- |
| `taskId` | grant 只属于一个任务。事件、证据、审计都按它归并。 |
| `attempt` | 每次执行尝试签发一张新 grant（首轮 + 每个修复轮），覆盖任务声明的全部作品；跨轮预算按任务累计。旧的在回合结束时吊销。 |
| `artifacts` | 任务声明的作品集合（每件：种类 + id + `expectedRevision`），**每轮一张 grant 覆盖全部**，不按作品拆分。候选工具的 `baseRevision` 必须命中清单中某一件的修订号，且工具所属种类与那一件一致。 |
| `referenceArtifacts` | 用户明确指定要参考的其他私人作品（评审决定：分级读取）。读工具放行范围 = 本清单 + 任务自己的作品；**只读不等于默认可读所有私人作品**。 |
| `candidateIds` | 起始为空，表示"可以在这件作品下新建候选"。Agent 每建一个候选，Host 在执行点把 `candidateId` 追加进来。之后修改（带 `candidateId` 的调用）只能命中已绑定的候选。 |
| `studioInstance` | 签发该授权的 Studio 实例。与 Host 路由现有的 owner/instance 身份对齐。 |

为什么候选也要绑定：同一件 City 上可能同时有别的任务或别的会话的候选。只限定作品不限定候选，Agent 就能改到别人的候选。

## 4. 权限矩阵

### 4.1 三级操作

| 级别 | 操作 | 默认权限 | 现有工具（节选） |
| --- | --- | --- | --- |
| **0 · 读取** | 读场景、资产、游戏定义、能力目录。**分级（评审决定）**：公共面（官方模板、公共资产目录、能力清单）与任务自己的作品自动允许；`referenceArtifacts` 里的用户指定参考自动允许；**其他私人作品一律拒绝**，需要用户在任务里追加引用授权 | `creator_capabilities_list`、`creator_template_list`、`creator_project_read`、`creator_scene_describe` / `_inspect` / `_validate`、`creator_city_read` / `_list` / `_diagnostics` / `_scene_read`、`creator_operation_status`、`creator_story_project_read`、`creator_game_rules_inspect`、`creator_code_workspace_info` / `_file_read` / `_test_record` |
| **1 · 任务授权后自动执行** | 修改 Candidate、生成模型、运行构建与测试、预览 | **任务授权后自动执行**，不逐步请示 | `creator_scene_preview`、`creator_game_preview`、`creator_city_edit_preview` / `_patch_preview` / `_scene_preview`、`creator_story_preview`；Code Game：`creator_code_candidate_create`、`creator_code_file_write`、`creator_code_build`、`creator_code_test`；程序化资产（拟新增，PROC-05）：`creator_asset_recipe_patch`、`creator_asset_source_write`、`creator_asset_build`、`creator_asset_stage_preview`、`creator_asset_validate` |
| **2 · 需要用户明确授权** | 覆盖正式版本、发布、删除重要内容 | **永不进入 grant**，只能走 Trusted Confirmation | `creator_project_commit`、`creator_project_publish`、`creator_city_edit_commit`、`creator_city_scene_commit`、`creator_story_install_commit`、`creator_experience_install` / `_uninstall`、`creator_code_candidate_commit`、`creator_city_create`、`creator_city_layout_save`、`creator_city_anchor_upsert` / `_remove`、`creator_mount_bind` / `_unbind` |

"删除重要内容"指对**已提交作品**的删除或覆盖：删项目、删 City、卸载体验、移除已安装的剧情。丢弃一个候选（`creator_city_scene_discard` 等）是廉价的可逆操作，属于级别 1。

### 4.2 截图沿用现有的那一次勾选

`creator_scene_capture` 与 `creator_city_capture` 把画面交给模型——这与任务文本发给模型是同一件事、同一个目的地、同一个目的：用户在任务创建时勾选「附上当前视口截图」，就已经同意了。不设第二道闸：

- 用户勾选 → grant 自动带 `capture`，默认上限 16 次（Agent 迭代时反复看画面是正常创作行为）。**勾选文案必须如实说明这是「执行期间允许有限次数的视口截图」**（评审指出：「附上当前截图」不等于用户理解的持续截图授权——授权范围要写在用户看到的那句话里）。
- 用户没勾 → 截图工具不可用，错误信息说明如何开启。
- 不引入按次确认或额外的审计面；数据脱敏与本地账本的既有规则照旧适用。

### 4.3 能力到工具的展开

`allowedTools` 由 Host 从固定映射展开，不接受调用方传入：

| capability | 展开为 |
| --- | --- |
| `read` | §4.1 级别 0 的全部 |
| `candidate.write` | 与 `artifact.kind` 匹配的 preview / candidate 工具 + 程序化资产的 recipe / source 写入 |
| `build` | `creator_code_build`、`creator_asset_build`（拟新增） |
| `test` | `creator_code_test` |
| `preview` | Asset Stage 预览与验证工具（拟新增） |
| `capture` | `creator_scene_capture` 或 `creator_city_capture`，与作品种类对应 |

作品种类不匹配的工具不会进入清单：Code Game 任务拿不到 City 工具，City 任务拿不到 `creator_scene_preview`。

### 4.4 拒绝必须可执行

默认拒绝不是为了拦住 Agent，而是让它换个正确的做法：

- 每个拒绝都带机器可读的原因与建议（例如"提交需用户在 Studio 确认；本任务作用域内可改用候选预览"）。
- 执行器把 allowlist 摘要写进提示词：Agent 一开始就知道边界，不靠试错发现。
- 被拒绝的调用不占预算（预算只在真正执行时消耗）。

## 5. 生命周期与撤销

```mermaid
stateDiagram-v2
  [*] --> issued: 任务进入 executing
  issued --> active: token 交给 MCP server
  active --> revoked: 回合结束（成功 / 失败）
  active --> revoked: 用户取消
  active --> revoked: 超过 expiresAt
  active --> revoked: 任务预算用尽
  active --> revoked: 作品修订号前进
  active --> revoked: Host 重启后的执行器失联核对
  revoked --> [*]
```

| 触发 | 时机 | 实现（拟新增） |
| --- | --- | --- |
| 回合结束 | `task_execute_with_executor` 的所有出口：成功、失败、取消 | 在现有收尾事务里 `revoke(task_id, "settled" / "cancelled")` |
| 用户取消 | `creator.task.cancel` | 现有的协作式取消路径里追加吊销 |
| 过期 | 签发时 `expiresAt = now + timeoutMs + 余量` | 每次调用取回记录时判断 |
| 预算用尽 | `consume` 发现本轮或任务累计超限 | **检查点而非墙**：任务转入 `needs-input`，Studio 显示「继续（追加预算）」，用户一键追加后签发新 grant 继续。只有用户明确放弃、或任务无法恢复（如执行器失联）时才收尾为 `failed`。三份合同与邮轮验收统一采用此语义 |
| 作品修订号前进 | 别的会话提交了同一作品 | 每次候选写调用核对 `baseRevision`；不符返回 `revision_conflict` |
| 执行器失联 | Host 重启后的 `executor_lost` 核对 | 把该任务所有未吊销的 grant 置为 `revoked` |

有效期与 W03 候选的 300 秒 TTL 是两件事：grant 管的是"Agent 还能不能调工具"，候选 TTL 管的是"Host 还能不能提交它"。两者都由 Host 各自处理，但合同要求 **grant 的有效期不短于执行超时**，否则会出现"回合还没结束、工具已经全部拒绝"的半死状态。

## 6. 接入位置

| 层 | 位置 | 现状 | 本合同要求 |
| --- | --- | --- | --- |
| **Host** | `creator_session::task_execute_with_executor` | 进入 executing 时写任务行与进度事件，然后启动执行器 | 在同一事务里签发 grant；在所有收尾出口吊销。新增 `executionMode: "tool-driven"` 参数（默认仍为 `proposal`） |
| **执行器** | `creator_agent_executor::AcpAgentExecutor::drive` | `session/new` 注入 creator MCP server，参数只有 `data-mcp serve` | tool-driven 模式下追加 grant 环境变量；City 任务追加 `--enable-city-tools`（见下方探路发现 2） |
| **MCP serve** | `apps/cli/src/mcp.rs::handle_tools_call` → `mcp::dispatch_with_permissions_options` | 只按进程级开关判断 | 取环境变量里的 token，取回记录，先 `authorize` 再 `consume`，执行后把真实结果写成工具证据（归 VerifiedOutcome Contract） |
| **Studio** | `useStudioTasks`、`creator.capabilities.status` | 固定 `mode: "restricted"`，没有执行模式的概念 | 新增 `executionMode` 透传；Host 通过 capabilities 声明是否支持；在真机验证前不改默认值 |
| **W03** | `creator_city_scene_overlay::preview_city_scene` | 候选按 owner + Studio 实例 + City 限定，TTL 300 秒 | 不改。grant 在 MCP server 侧把 City 候选工具限制在本任务的 City 与修订号 |
| **W05** | `worldSceneCandidateLayer` | 不参与授权 | 不改。渲染回执是证据，不是授权 |

### 探路发现（来自一次未提交的实现试验，只作事实参考）

起草前做过一次探路性的实现试验（未提交、未推送，已按决定停手）。其中核实到三个事实，直接影响上面的接入位置：

1. **Host 路由看不到"任务"。** MCP 面经 `agent_vitals_query::plugin_calls` 邮箱到达 Host，Host 看到的调用方身份是**活动的 Studio 插件实例**（`creator_projects::dispatch_as(home, owner, instance, …)`），不是某个任务。所以 grant 的核对必须发生在 MCP server 进程里，Host 路由无法代替。更强的做法是让邮箱信封携带 `grantId`、Host 在路由上二次核对——建议列为后续加固项，不进第一版。
2. **`--enable-city-tools` 是进程级开关，而且在 serve 循环入口就生效。** `handle_tools_call` 先用 `tool_specs_with_city` 过滤工具名，City 工具被关闭时连 `dispatch` 都进不来。执行器为 City 任务拉起 server 时必须带这个开关，grant 再把范围收紧到本任务。
3. **只比较 id 字符串的作用域检查有漏洞。** 试验里第一版检查拿"工具的 id 参数"与"grant 的作品 id 值"比较，没有核对工具所属的作品种类。测试立刻抓到：Project 任务的 grant 放行了 `cityId` 恰好同名的 City 工具。这就是不变量 4 的来源。

## 7. 安全边界与失败场景

信任模型的起点：**能写 data home 的本地进程就是可信边界以内**——这与今天 `--allow-local-writes` 的语义一致，本合同不改变它。合同要挡住的是**模型**，即 Agent 通过工具调用能触达的范围。

| 场景 | 结果 | 依据 |
| --- | --- | --- |
| Agent 调用 `creator_project_commit` | 执行前拒绝，`permission_denied`；进程即使带 `--allow-local-writes` 也走不到提交路径 | 不变量 2、3 |
| Agent 用别的任务的 token | 取回的记录指向别的任务与作品；作用域不符即拒绝；该任务的 grant 在回合结束时已吊销 | §3 |
| Agent 改别人的候选 | `candidateId` 不在本 grant 的绑定集合里，拒绝 | §3 |
| Agent 基于旧修订号预览 | `baseRevision` 不等于 `expectedRevision`，`revision_conflict` | §5 |
| Agent 用完预算后继续调用 | `creator_task_tool_budget_exhausted`；Host 随即核验已产出的工作 | §2.1 `limits` |
| Agent 发起十万次假调用刷爆事件账本 | 每次调用先原子占用预算，超限即拒；证据只记真正执行过的调用 | §5 |
| token 泄露给模型（例如 full-access Agent 读了自身环境） | 泄露的 token 只在本任务、本轮、有效期内、预算内可用，且不含正式保存能力 | §2.3 |
| Agent 自己拉起一台 `data-mcp serve --allow-local-writes` | 需要本机进程执行能力。受限的 ACP 会话没有终端；tool-driven 模式只支持受限会话 | §7 信任模型 |
| Agent 在最终文本里写"已保存" | 文本是 agent-reported，不进入任何授权或验证路径 | 不变量 1 |
| 记录证据时存储故障 | 调用按失败返回。调用成功却留不下证据，事后就无法核验 | VerifiedOutcome Contract §6 |
| Host 在回合中途崩溃 | 重启后的 `executor_lost` 核对把任务收尾为失败，并吊销其 grant | §5 |

不在威胁模型内、需要如实说明的：拥有本机写权限的进程可以改账本。这和今天一样，不是本合同引入的。

## 8. 验收测试

全部可以自动化。"层"指现有的测试设施：Rust 单测在 `crates/agent-vitals-mcp`；传输层用现有的 stub ACP agent（`write_stub_agent` 同款）；Studio UI 用 `node --test`。

| ID | 用例 | 必须观察到的结果 | 层 |
| --- | --- | --- | --- |
| **TG-E01** | 带 grant 的进程调用白名单外工具（commit / publish / install / 截图 / 任务面 / 数据面） | `permission_denied`；工具未执行；未占预算；无证据 | Rust |
| **TG-E02** | 跨 Project / City / Story；**跨作品种类且 id 同名**；旧 `baseRevision` | 分别返回 `creator_task_scope_mismatch`、`creator_task_scope_mismatch`、`revision_conflict` | Rust |
| **TG-E03** | 修改不在 `candidateIds` 里的候选 | `permission_denied`，候选未被改动 | Rust |
| **TG-E04** | 连续调用至 `maxToolCalls`；修复轮再来一轮；两个线程并发调用 | 本轮到量即拒；任务累计不超 `maxTaskToolCalls`；并发下实际放行次数不超过上限 | Rust |
| **TG-E05** | token 不存在、已吊销、已过期；任务成功 / 失败 / 取消后再用旧 token | 一律拒绝；三种收尾后旧 token 均失效 | Rust |
| **TG-E06** | 在事件账本、工具返回、进度事件里搜索明文 token | 搜不到；账本主键是 64 位十六进制摘要 | Rust |
| **TG-E07** | 同一作品被别的会话提交后，Agent 再调候选工具 | `revision_conflict`，任务按现有规则收尾 | Rust |
| **TG-E08** | `capture` 未授予；用户同意后授予 | 前者截图工具 `permission_denied`；后者最多成功 `maxCaptures` 次 | Rust |
| **TG-E09** | tool-driven 与 proposal 两种模式各跑一次 stub agent，记录 `session/new` 参数 | 前者带 grant 环境变量、City 任务带 `--enable-city-tools`；后者两者都不带 | 传输层 |
| **TG-E10** | 不带 grant 的普通 `data-mcp serve` | 行为与现在逐字节一致（现有测试套件全绿即回归基线） | Rust |
| **TG-E11** | 真实 Desktop + 真实 ACP Agent：任务结束后从 Agent 侧再发一次工具调用 | 被拒绝；Host 事件里能看到吊销记录 | Desktop E2E |

TG-E11 需要真机；其余都不依赖真实 Agent。

## 9. 迁移方案

### 9.1 与 Proposal 工作流的兼容

- `creator.task.execute` 新增可选参数 `executionMode`，取值 `proposal`（默认，即现状）或 `tool-driven`。不传就是现状。
- Proposal 模式**从不签发 grant**；执行器拉起的 MCP server 不带 grant 环境变量，"默认拒绝"不生效，行为逐字节不变。
- tool-driven 只支持 ACP 通道与受限会话。Codex CLI 通道、Code Game 工件在第一版收到 `executionMode: "tool-driven"` 时返回 `creator_task_execution_mode_unsupported`，不静默降级。

### 9.2 与 COMM-01 的兼容

- COMM-01 的工具调用快照（`data.toolCall`，agent-reported）继续表达"Agent 正在做什么"，不变。
- grant 带来的是另一类记录：Host 在执行点写下的工具证据（host-observed）。两类记录按 `taskId` 与 `attempt` 归并，在 UI 上用不同的来源标记区分（COMM-01 已把 `agent-reported` 与 `host-observed` 分开显示）。
- `grantId` 进入工具证据，用于审计追踪；它不进入 Agent 上报的快照。

### 9.3 分阶段

| 阶段 | 内容 | 可回滚性 |
| --- | --- | --- |
| A | 三份合同评审合并 | 纯文档 |
| B | Host 侧：`executionMode` 参数、grant 签发 / 吊销、MCP 核对、工具证据。只对显式传参的调用生效 | 不传参即完全关闭；新增表均为追加 |
| C | Host 通过 `creator.capabilities.status` 声明 `task.tool-driven`；Studio 据此为支持的 ACP 执行器选择 tool-driven。**在真实 Agent 端到端验证通过前不改默认值** | 去掉能力声明即回到 Proposal |
| D | 扩大能力面：Code Game 的构建与测试（COMM-04）、程序化资产（PROC-05） | 逐项独立开关 |

Schema 变更都是追加的（新表、新可选字段），旧行按默认值读取，不需要数据迁移。

## 10. 待评审的决策

| # | 问题 | 建议 | 备选 |
| --- | --- | --- | --- |
| 1 | grant 的粒度 | **每轮一张，授权清单覆盖任务全部作品**；token 泄露的影响面停在当轮 | 每作品一张（多作品任务徒增复杂度，单作品任务无增益） |
| 2 | `capture` 的同意粒度 | 与今天一致：任务创建时一次勾选覆盖整轮（§4.2） | 按次确认 |
| 3 | 读取是否也要限定在任务的作品内 | **已决（2026-11-30）：分级读取**——公共面 + 任务作品 + 用户指定参考自动允许，其他私人作品需要引用授权。评审原话：不应因为工具是只读就默认开放所有私人作品 | 全开放（评审否决） |
| 4 | 是否让邮箱信封携带 `grantId`、由 Host 路由二次核对 | 列为第二阶段加固。第一版先证明 MCP 侧核对足够 | 第一版就做，改动面扩到 `plugin_calls` |
| 6 | 预算耗尽的相位语义 | **已决（2026-11-30）**：可继续 → `needs-input` 检查点；用户放弃或不可恢复 → `failed`。VerifiedOutcome 与邮轮验收已统一为该语义 | — |
| 7 | `referenceArtifacts` 的授权入口 | Studio 任务创建 UI 提供「参考作品」选择；任务创建参数可带引用清单，Host 记录后进 grant | 运行中动态追加（第一版不做，追加 = 新 grant） |
| 5 | `maxToolCalls` 的初始值 | 120（邮轮走查约 20–30 次调用，留足修复余量）；用尽走检查点而不是硬失败，待真实任务校准 | 更小以强制 Agent 节约 |
