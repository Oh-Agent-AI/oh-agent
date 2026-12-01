# Oh Agent COMM-02 · VerifiedOutcome Contract（已核验结果合同）

> 版本：v0.2 · 已合入 dev，验收进行中  
> 日期：2026-11-30（v0.2 按评审修订）  
> 状态：**实现已合入 dev（45b4dde0 / 5076ae73），真实验收待完成。** 文中标"拟新增"的类型、函数与证据种类都是建议；标"现有"的符号已在 `dev`（`16649309`）或 #67 分支的源码上核对。  
> 关联：[Tool Grant Contract](COMM-02-TOOL-GRANT-CONTRACT.md) · [Trusted Confirmation Contract](COMM-02-TRUSTED-CONFIRMATION-CONTRACT.md) · [端到端场景：可驾驶的邮轮](COMM-02-E2E-CRUISE-SHIP-SCENARIO.md)  
> 贯穿原则：**Studio 负责授权和验证，Agent 负责创作和迭代。**

## 0. 这份合同解决什么

**Agent 声称成功，不等于 Studio 已经验证成功。**

今天的任务成功判据有两条，都是"Host 自己动手核对"：

- Proposal 模式：执行器返回 JSON，Host 用它生成 Preview，再记一条 host-observed 的 preview 证据。
- Code Game 模式：执行器报一个 `buildId`，Host 用 `verify_code_game_build` 复核密封构建链与无头测试记录。

Tool-driven 模式下工具是 Agent 自己调的，这两条判据都不直接适用。本合同定义 **VerifiedOutcome**：任务产出的五个状态、每个状态唯一有效的证据来源、判定规则，以及不满足时怎样如实收尾。

非目标：不定义授权（见 Tool Grant Contract），不定义正式保存的确认流程（见 Trusted Confirmation Contract）。`Committed` 状态在本合同里只定义含义，它的产生方式归 Trusted Confirmation Contract。

体验视角：本合同本身就是创作体验的一部分。用户敢让 Agent 放手迭代，靠的是「已保存」「渲染通过」「测试通过」这些字样背后有 Host 核对的证据。同时迭代在 UI 上必须是连续的：修复轮显示为「修复中（2/3）」而不重置进度；五个状态在任务面板翻译成「生成 → 渲染 → 验证 → 待确认」的友好阶段（沿用 PROC RFC §6 的语言），不向用户暴露状态机的内部名。

## 1. 五个状态

| 状态 | 含义 | 唯一有效的证据来源 | 现有对应物 |
| --- | --- | --- | --- |
| **Applied** | 修改实际写入了候选 | MCP server 在执行点记录的候选写工具的**真实返回**：候选 id、修订号、内容摘要 | W03 `preview_city_scene` 返回的 `candidateRef`（含 `candidateRevision`、`sceneDigest`）；`creator_scene_preview` 的 `previewId`；Code Game 候选的文件写入 |
| **Built** | 相关代码或资源构建成功 | 密封构建账本：`buildId` 与输入摘要，Host 复核构建链 | `verify_code_game_build`、`creator_code_test_record` |
| **Rendered** | 真实引擎已经渲染了这个候选修订 | W05 渲染回执：`generation`、`frameId`、`renderedEntityIds`，绑定候选修订与 `sceneDigest`；Host 用 `validate_scene_receipt` 校验 | `worldSceneCandidateLayer` 的 `onReceipt` |
| **Validated** | 测试与验收条件通过 | 静态校验报告 + 无头测试 `verdict` + 冻结的验收标准 | PR11 的 `acceptanceCriteria`、`creator_scene_validate`、`task_freeze_criteria` |
| **Committed** | 用户确认后保存为正式版本 | 可信确认产生的提交回执 | `confirm_task_save`、`creator_studio_task_receipts` |

一条总规则：**任何证据都必须绑定同一个 `CandidateRef`——`candidateId`、`candidateRevision`、`contentDigest` 三者齐全。** 缺任一字段、或与当前候选不一致的证据，不能推进状态。

### 1.1 交付候选的选择（评审决定 2026-11-30）

Applied 只表示修改写入成功，**不等于可交付**；也不能按创建时间挑"最新的 Applied"。每件作品维护一个 **`selectedCandidateId`**：

- Host 只允许把**满足该作品验收条件**（必需状态在该候选修订上全部有通过证据）的候选设为选中；不满足的候选设选请求被拒绝。
- 只有一个合格候选时自动选中；有多个时 Agent 可以推荐默认方案，**用户在确认界面可以切换**（Trusted Confirmation 的确认卡列出全部合格候选）。
- 未选中的候选**保留用于回退与排障**，任务收尾时不删除；它们随任务账本一起过期。

交付判定（`satisfied`、`Committed`）只对每件作品的**选中候选**进行。

## 2. 状态机

```mermaid
stateDiagram-v2
  [*] --> Applied: 候选写被 Host 接受
  Applied --> Built: 构建回执
  Applied --> Rendered: 渲染回执
  Built --> Rendered: 渲染回执
  Applied --> Validated: 校验与测试通过
  Built --> Validated: 校验与测试通过
  Rendered --> Validated: 校验与测试通过
  Validated --> Committed: 可信确认 + 提交回执
  Applied --> Superseded: 候选产生新修订
  Built --> Superseded: 候选产生新修订
  Rendered --> Superseded: 候选产生新修订
  Validated --> Superseded: 候选产生新修订
  Superseded --> Applied: 新修订的 Applied 证据
```

三条推进规则：

1. **只有 host-observed 证据能推进状态。** 其余信任级（见 §4）只是信息，不参与判定。
2. **下游证据必须指向当前的候选修订。** 候选一旦产生新修订，旧修订上的 Built / Rendered / Validated 全部转为 `Superseded`，新修订从 Applied 重新开始。改了代码就要重测，这是没有例外的。
3. **Committed 只能由 Trusted Confirmation 产生。** 任何工具、任何证据、任何 Agent 文本都不能让状态进入 Committed。

## 3. 验收判据

任务的必需状态由它冻结的验收标准决定。PR11 已经把标准冻结成带摘要的 `acceptanceCriteria`，每条带一个 `requiredEvidenceKind`；映射如下：

| `requiredEvidenceKind` | 对应状态 |
| --- | --- |
| `preview` | Applied（由 Host 核验的预览或候选） |
| `build` | Built |
| `test` | Validated（无头测试 `verdict = passed`） |
| `human-note` | 不映射到机器状态；它是人的决定，归 Trusted Confirmation |

按工件种类的默认组合：

| 工件 | 必需状态 | 说明 |
| --- | --- | --- |
| Project 场景 | Applied + Validated | Validated 来自 Studio 的语义校验 |
| City Scene 候选 | Applied + Rendered + Validated | Rendered 必需：Host 现有立场就是"没有渲染来源证明不提交" |
| Story | Applied + Validated | |
| Code Game | Applied + Built + Validated | Validated 的内容是无头测试通过 |
| 程序化资产（PROC） | Applied + Validated | Validated 来自 Asset Stage 的尺寸 / 面数 / 部件 / 封闭性检查 |

任务的 **VerifiedOutcome = satisfied**，当且仅当：每条机器可验证的冻结标准，都有一条 `verdict = passed` 的 host-observed 证据，且这些证据全部指向同一件作品的**当前候选修订**。

多工件任务（例如邮轮场景：资产 + 场景 + 游戏逻辑）按工件各算一条候选线，任务的结论是所有候选线的合取。

## 4. 信任级

| `trustLevel` | 来源 | 能否推进状态机 |
| --- | --- | --- |
| `host-observed` | Host、MCP server、引擎在执行点写下的记录 | **能** |
| `agent-reported` | 执行器转述的 Agent 活动与文本（COMM-01 的工具调用快照） | 不能。用于展示"Agent 在做什么" |
| `creator-declared` | 人在 Studio 里追加的验收意见 | 不能。它是人的决定 |
| `city-client-reported` | 客户端回报的试玩状态 | 不能。UI 继续把它显示为"试玩通过（客户端回报）" |

### W05 渲染回执的边界

渲染回执是 Rendered 的唯一来源，也是本合同里最容易用错的东西，所以把边界写清楚：

- **它能证明**：官方 Studio 里的真实 Three.js 引擎画出了一帧，这一帧对应确切的候选修订（`sceneDigest`、`candidateRevision`）与确切的呈现代次（`generation`、`frameId`），列出的实体被画出，且没有错误。
- **它不能证明**：游戏逻辑正确（那是测试的事）、用户授权了保存（那是 Trusted Confirmation 的事）、任何东西已经持久化（提交前候选只在内存里）。
- **它不能由调用方提供。** Agent 或任何 MCP 客户端传进来的 JSON 回执一律不接受——Host 现有的 `run_city_scene_commit` 正是因为这一点才保持关闭。回执只能由渲染器经 Studio 桥产生。
- **过期作废。** 旧 `generation` 的回执、`sceneDigest` 不符的回执、`errors` 非空的回执，都不计入 Rendered。

## 5. 数据结构

### 5.1 TypeScript 草案

```ts
import type { ArtifactRef, CandidateRef } from "./COMM-02-TOOL-GRANT-CONTRACT";

export type OutcomeState = "applied" | "built" | "rendered" | "validated" | "committed";

export type EvidenceKind = "applied" | "build" | "render" | "test" | "validation" | "commit";

export type ToolEvidenceV1 = Readonly<{
  schemaVersion: 1;
  evidenceId: string;
  taskId: string;
  grantId: string | null;            // Proposal 模式没有 grant
  artifact: ArtifactRef;
  candidate: CandidateRef;           // 证据绑定的候选修订与内容摘要
  kind: EvidenceKind;
  trustLevel: "host-observed";       // 状态机只接受这一级
  producer: Readonly<{ component: string; version: string }>; // 例：creator-mcp / creator-session / world-scene-layer
  verdict: "passed" | "failed";
  detail: Readonly<Record<string, unknown>>; // 有界投影：标识与结论，不含完整载荷
  criteriaRevision: string | null;   // Validated 证据必须带冻结标准的摘要
  createdAtMs: number;
}>;

export type OutcomeReason =
  | { code: "no-evidence"; state: OutcomeState }
  | { code: "stale-evidence"; state: OutcomeState; evidenceRevision: number; currentRevision: number }
  | { code: "evidence-mismatch"; evidenceId: string; field: "candidateId" | "contentDigest" }
  | { code: "render-failed"; generation: number }
  | { code: "validation-failed"; assertion: string }
  | { code: "budget-exhausted" }
  | { code: "executor-lost" }
  | { code: "cancelled" };

export type CandidateLine = Readonly<{
  artifact: ArtifactRef;
  /** 该作品的选中候选（评审决定）：Host 只允许选中满足验收条件的候选。 */
  selectedCandidateId: string | null;
  /** 全部活跃候选（含未选中的，保留用于回退与排障），按修订号新到旧。 */
  candidates: readonly CandidateRef[];
  candidate: CandidateRef | null;                            // 结论针对的选中候选修订（无合格候选时为 null）
  states: Readonly<Record<OutcomeState, string | null>>;     // 每个已达状态由哪条证据支撑
  satisfied: boolean;
  unresolved: readonly OutcomeReason[];
}>;

export type VerifiedOutcomeV1 = Readonly<{
  schemaVersion: 1;
  taskId: string;
  criteriaRevision: string;
  lines: readonly CandidateLine[];       // 多工件任务每个工件一条
  satisfied: boolean;                     // 所有候选线的合取（每条线按其选中候选判定）
  evaluatedAtMs: number;
}>;
```

### 5.2 Rust 草案

```rust
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum OutcomeState { Applied, Built, Rendered, Validated, Committed }

pub struct Evidence {
    pub evidence_id: String,
    pub task_id: String,
    pub candidate: CandidateRef,
    pub kind: EvidenceKind,
    pub verdict: Verdict,
    pub criteria_revision: Option<String>,
}

/// 纯函数：输入当前候选修订、该任务的全部证据与冻结标准，输出结论。不做 I/O。
pub fn evaluate(
    artifact: &ArtifactRef,
    current: &CandidateRef,
    evidence: &[Evidence],
    required: &[OutcomeState],
    criteria_revision: &str,
) -> VerifiedOutcome;

/// Host 在回合结束后调用：从账本读本轮证据，逐工件求值。只认 host-observed。
pub fn verified_outcome(
    tx: &rusqlite::Transaction<'_>,
    task_id: &str,
    plan_revision: u64,
    since_ms: u64,
) -> Result<VerifiedOutcome, ToolError>;
```

`evaluate` 是纯函数这一点是硬要求：状态机的全部规则（绑定、过期、信任级、合取）都要能在不启动 Host、不启动引擎的情况下单测。

## 6. 证据从哪里写入

| 证据种类 | 写入点 | 现状 | 本合同要求 |
| --- | --- | --- | --- |
| `applied` | MCP server，候选写工具执行之后 | 没有记录 | 把真实返回投影成有界证据写入 `creator_studio_task_evidence`（`kind = "tool-call"`，`trust_level = "host-observed"`） |
| `build` / `test` | Code Game 构建与测试账本 | 已有密封构建记录与测试记录 | 复核后写成任务证据（现有 code-game 路径已经这样做） |
| `render` | 渲染器 → Studio 桥 → Host | `validate_scene_receipt` 已能校验 | 校验通过后写成任务证据 |
| `validation` | Host：静态校验 + 验收标准 | PR11 的冻结标准已存在 | 结果带 `criteriaRevision` |
| `commit` | Trusted Confirmation | — | 见 Trusted Confirmation Contract |

证据里只放**有界投影**：候选 id、修订号、摘要、结论、断言名。完整的场景文档、故事图、差异明细不进证据——它们留在候选本身里，由 Studio 预览展示。

存储故障的处理：如果一次工具调用成功了，但证据写不进去，这次调用按失败返回。**调用成功却留不下证据，事后就无法核验**，这比让 Agent 看到一个存储错误更糟。

## 7. 接入位置

| 层 | 位置 | 现状 | 本合同要求 |
| --- | --- | --- | --- |
| **Host** | `creator_session::task_execute_with_executor` | 执行器返回后：Proposal 走 preview 证据路径，Code Game 走 `verify_code_game_build` | 两条现有路径不变。tool-driven 模式新增第三条：用 `verified_outcome` 读本轮工具证据并求值；不满足则按 §8 收尾 |
| **Host** | `creator_studio_task_evidence`、`creator_task_events` | 证据种类：`preview` / `build` / `test` / `human-note` | 追加 `tool-call`、`render`。现有解析器对 `kind` 不做枚举限制，旧数据不受影响 |
| **MCP** | `mcp::dispatch_with_permissions_options` | 不记录 | 在 grant 的授权通过、工具执行之后写 `applied` 证据（与 Tool Grant Contract §6 是同一个接入点） |
| **W03** | `CitySceneCandidate`（内存，TTL 300 秒） | 已有 `candidate_revision`、`scene_digest` | 直接充当 City 候选线的 `CandidateRef`，不改 |
| **W05** | `worldSceneCandidateLayer` → `onReceipt` | 回执已有完整字段 | 回执经 Studio 桥交给 Host，由 `validate_scene_receipt` 校验后落 `render` 证据 |
| **Studio** | `StudioTaskPanel` 的验证状态条 | 三级：Host 验证通过 / 试玩通过（客户端回报）/ 未验证 | 扩成五个状态，每个状态显示支撑它的证据；"调用成功 ≠ 已保存"的标注保留 |

## 8. 失败处理

| 情况 | 结论 | 任务相位 |
| --- | --- | --- |
| Agent 没有产出任何 Applied 证据 | `no-evidence`。失败原因里列出 Agent 实际调过哪些工具（来自 COMM-01 的快照），方便判断是没调工具还是调错了 | `failed` |
| 有 Applied，渲染失败或回执无效 | `render-failed` | `failed` |
| 测试或校验不通过 | `validation-failed`，带断言名 | 预算内进 `repairing`，诊断回灌给下一轮；修复预算耗尽走检查点（`needs-input`，与 Tool Grant §5 统一），用户放弃才 `failed` |
| 候选产生新修订，但下游证据没有重做 | `stale-evidence`，指明哪条证据属于哪个旧修订 | 同上 |
| 证据与当前候选的 id 或摘要对不上 | `evidence-mismatch` | `failed`，并作为安全事件记录 |
| Agent 预算用尽仍未 Validated | 任务进入 `needs-input` 检查点（可一键追加预算继续，与 Tool Grant §5 统一）；**用户放弃后**才以 `budget-exhausted` 收尾为 `failed` |
| 执行器进程失联 | `executor-lost` | `failed`（现有行为） |
| 用户取消 | `cancelled`；在途工具调用按 COMM-01 收尾为已取消 | `cancelled` |
| Agent 在最终文本里说"已完成并保存"，但证据不全 | 按上面对应的条目处理。Agent 文本只作为 agent-reported 的说明保留，不参与判定 | 同对应条目 |

无论哪种失败，已产出的候选和已记录的证据都保留，供人复核。

## 9. 验收测试

| ID | 用例 | 必须观察到的结果 | 层 |
| --- | --- | --- | --- |
| **VO-E01** | 依次投入 Applied、Built、Validated 的通过证据 | 状态逐步推进；全部必需状态到齐后 `satisfied = true`；中途缺任何一个都是 `false` 且 `unresolved` 给出具体 `state` | Rust（`evaluate`） |
| **VO-E02** | 候选从修订 3 走到修订 4，但只补了 Applied | 修订 3 的 Built / Rendered / Validated 变为 Superseded；结论 `stale-evidence`，指向修订 3 的证据 | Rust |
| **VO-E03** | 同一修订号、不同 `contentDigest` 的证据 | `evidence-mismatch`，状态不推进 | Rust |
| **VO-E04** | 用 agent-reported、creator-declared、city-client-reported 的证据推进状态 | 全部被忽略 | Rust |
| **VO-E05** | 旧 `generation` 的渲染回执；`sceneDigest` 不符；`errors` 非空 | 都不计入 Rendered | Rust（复用 `validate_scene_receipt`） |
| **VO-E06** | 执行器返回"已完成"的文本，但没有任何工具证据 | 任务 `failed`，原因 `no-evidence`；文本只以 agent-reported 出现 | Rust |
| **VO-E07** | 第一轮测试失败，第二轮通过；以及预算耗尽 | 前者 `repairing` → Validated；后者进入 `needs-input` 检查点，用户放弃后 `failed`，诊断保留 | Rust |
| **VO-E08** | 资产、场景、Code Game 三条候选线，其中一条不满足 | 任务 `satisfied = false`，并指出是哪一条 | Rust |
| **VO-E09** | Proposal 模式与 Code Game 模式的现有用例 | 行为不变（现有测试全绿即回归基线） | Rust |
| **VO-E10** | 五状态条的投影函数：各状态有无证据、证据属于旧修订 | 渲染出对应的状态与"需要重做"标记 | Studio UI（`node --test`） |
| **VO-E11** | 真实 Desktop：渲染回执落账 → 关闭 → 重开 | 重开后 Rendered 证据仍在，且与同一候选修订绑定 | Desktop E2E |

## 10. 迁移方案

- **证据种类只增不改。** `tool-call` 与 `render` 是新种类；`preview` / `build` / `test` / `human-note` 原样保留。
- **Proposal 模式不受影响。** 它不产生工具证据，继续走现有的 preview 证据路径。可以把 Host 代为生成的 preview 理解为"Host 替 Agent 完成的 Applied"——两种模式在 Trusted Confirmation 这一步汇合，用同一套确认流程。
- **与 COMM-01 的关系。** COMM-01 的快照回答"Agent 做了什么"，本合同的证据回答"Host 确认了什么"。两者在同一时间线上相邻显示，信任级标记不同。
- **UI 先扩不改。** 现有三级验证状态条扩成五状态；在真实 Agent 端到端验证通过之前，Studio 的默认执行模式仍是 Proposal，所以用户看不到变化。
- **回滚。** 停止写入新证据种类即可；已写入的行对旧 UI 是普通证据行。

## 11. 待评审的决策

| # | 问题 | 建议 | 备选 |
| --- | --- | --- | --- |
| 1 | 客户端回报的试玩能否算 Validated | 不能。它可以作为附加信息展示，但发布声明只认 Host 复核过的证据 | 允许在特定标准下计入 |
| 2 | City Scene 候选提交前是否强制 Rendered | 强制。与 Host 现有"没有渲染来源证明不提交"一致 | 仅警告 |
| 3 | 一个工件留下多个候选时，哪个是交付物 | **已决（2026-11-30）**：每件作品维护 `selectedCandidateId`，只允许选中满足验收条件的候选；多合格时 Agent 推荐默认、用户可切换；未选中候选保留用于回退与排障，不随收尾删除 | 按创建时间取最新（评审否决：Applied 只表示写入成功，不代表可交付） |
| 4 | 提交时是否重新校验 | 重新核对候选修订与摘要（防陈旧）；不重跑完整测试 | 全量重跑，更慢但更强 |
| 5 | 证据保留多久 | 与任务同生命周期，不额外清理 | 按时间或数量上限裁剪 |
