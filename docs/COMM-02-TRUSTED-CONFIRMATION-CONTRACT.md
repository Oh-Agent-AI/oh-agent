# Oh Agent COMM-02 · Trusted Confirmation Contract（可信确认合同）

> 版本：v0.3 · 已合入 dev，验收进行中  
> 日期：2026-11-30（v0.3 修正事务接口：逐项事务）  
> 状态：**实现已合入 dev（45b4dde0 / 5076ae73），真实验收待完成。**  
> 评审记录：2026-11-30 原则批准；v0.2 采纳三项决定与四处收口；v0.3 修正 §3.2/§4 的整组单事务表述，改为逐项事务（评审指出接口草案与 §6 的部分成功语义矛盾）。 文中标"拟新增"的类型、函数与工具行为都是建议；标"现有"的符号已在 `dev`（`16649309`）或 #67 分支的源码上核对。  
> 关联：[Tool Grant Contract](COMM-02-TOOL-GRANT-CONTRACT.md) · [VerifiedOutcome Contract](COMM-02-VERIFIED-OUTCOME-CONTRACT.md) · [端到端场景：可驾驶的邮轮](COMM-02-E2E-CRUISE-SHIP-SCENARIO.md)  
> 贯穿原则：**Studio 负责授权和验证，Agent 负责创作和迭代。**

## 0. 这份合同解决什么

它是安全边界。一句话：

**`confirmed: true` 不能来自 Agent 生成的文本、JSON，或不可信的 MCP 返回结果。**

现状（均已核对源码）：

| 入口 | 现状 | 问题 |
| --- | --- | --- |
| `creator_city_scene_commit`（MCP 面） | 入参要求 `confirmed: true`；Host 路由 `run_city_scene_commit` 是一个**始终拒绝的桩**，返回 `city_scene_trusted_confirmation_required` | 缺口已被 PR #65 用"一律拒绝"关闭。桩上的注释写明：调用方给的布尔值和 JSON 渲染回执都不能证明用户意图，保持关闭直到可信的确认能把两者绑定到确切的候选。**本合同就是重新打开它的前提。** |
| `creator.task.confirm_save`（Studio → Host） | 已是三步确认意图：登记 `pending` 意图 → 调可信的 commit 闭包 → 置 `committed`；崩溃后凭同一 `operationId` 恢复；回执按 `operationId` + 请求摘要幂等 | 机制是对的，但意图只绑定 `previewId`，没有绑定候选修订与内容摘要，也没有有效期。Code Game 在这里被明确拒绝（`creator_task_scope_unsupported`） |
| `creator_project_commit`（MCP 面） | 需要 `--allow-local-writes`；语义是"请求确认"，由 Studio 界面等待用户 | 语义正确，但没有形式化"确认记录" |
| `creator_code_candidate_commit`（MCP 面） | 需要 `--allow-local-writes` | **只靠一个进程级开关把门**，没有绑定到用户的确认 |

本合同定义 **Confirmation Authorization（确认授权）**：Studio 界面上的一次真实点击，经 Host 特权通道变成一条一次性的授权记录；Commit API 只认这条记录。

## 1. 原则

1. **用户意图只有一个来源：Studio 界面上的真实操作。** 它经 Host 特权通道到达（今天 `creator.task.confirm_save` 走的那条路）。MCP 参数、Agent 文本、工具返回值里的任何"确认"都不算。
2. **确认绑定到确切的候选。** 作品、`candidateId`、`candidateRevision`、`contentDigest`、操作类型，五者齐全。候选被修改后，旧确认立即失效。
3. **一次性、短时效、可审计。** 用过即废；重放拿回原回执，不产生第二次提交。
4. **渲染回执与用户确认各管各的。** 回执证明"渲染过这一版"，不证明"用户同意保存"；确认证明"用户同意保存这一版"，不证明"渲染过"。City Scene 两者都要。
5. **确认的是看到的东西。** 确认卡必须包含真实渲染的候选（W05 预览，可交互查看），差异与摘要只是辅助。用户批准的是画面，不是文字。

## 2. 用户确认流程

```mermaid
sequenceDiagram
  participant A as Agent
  participant H as Host
  participant S as Studio
  participant U as 用户
  A->>H: 通过工具完成候选（候选修订 N，摘要 D）
  H->>H: VerifiedOutcome：该修订上必需状态全部满足
  H-->>S: 任务进入 awaiting-review，附证据
  S->>U: 显示修改摘要、差异、真实预览、测试结论
  Note over S: 没有必需证据时不显示「确认保存」
  U->>S: 点击「确认保存」
  S->>H: creator.task.confirm_save（taskId、commitSet、reviewerNote）
  H->>H: 生成一次性确认授权：绑定每个候选的 (id, 修订 N, 摘要 D)、作品修订号、操作类型
  H->>H: Commit API 逐项校验（§4）并提交，同一事务里把授权置为 consumed
  H-->>S: 提交回执（每项一个）+ 新的正式修订号
  S->>U: 「已保存（版本 r）」
  H-->>A: 任务 accepted；授权已消费，不可重放
```

中间步骤不需要用户确认：Agent 在 Tool Grant 的范围内自主迭代（见端到端场景）。**整个过程只有第 6 步一次明确授权，针对正式保存。**

## 3. 数据结构

### 3.1 TypeScript 草案

```ts
import type { ArtifactRef, CandidateRef } from "./COMM-02-TOOL-GRANT-CONTRACT";
import type { OutcomeState } from "./COMM-02-VERIFIED-OUTCOME-CONTRACT";

export type ConfirmationOperation = "commit" | "publish" | "install";

/** 一次授权覆盖的若干候选，按依赖顺序排列（资产 → 场景 → 游戏）。 */
export type CommitItem = Readonly<{
  artifact: ArtifactRef;
  candidate: CandidateRef;
  /** 需要渲染证据的作品必须带：与同一候选修订绑定的渲染回执。 */
  renderReceipt?: Readonly<{ generation: number; frameId: number }>;
  /** 支持这次提交的证据：每个必需状态一条。 */
  evidence: Readonly<Record<OutcomeState, string | null>>;
}>;

export type ConfirmationState = "pending" | "consumed" | "partially-consumed" | "stale" | "expired" | "revoked";

export type ConfirmationAuthorizationV1 = Readonly<{
  schemaVersion: 1;
  /** 一次性标识。只存在于 Host 账本与 Studio 内存；不写入事件、工具返回或任务 payload。 */
  confirmationId: string;
  taskId: string | null;            // Proposal 模式的确认可以没有 tool-driven 任务
  operation: ConfirmationOperation;
  commitSet: readonly CommitItem[];
  /** 用户手势的来源：哪个 Studio 实例。与 Host 路由的 owner/instance 身份对齐。 */
  issuedBy: Readonly<{ channel: "studio-confirm"; studioInstance: string }>;
  reviewerNote: string;
  issuedAtMs: number;
  expiresAtMs: number;
  state: ConfirmationState;
  /** 每一项的提交结果；按 commitSet 的下标对应。 */
  receipts: readonly (Readonly<{ committedRevision: number | string; operationId: string }> | null)[];
}>;
```

### 3.2 Rust 草案

```rust
pub struct CommitItem {
    pub artifact: ArtifactRef,
    pub candidate: CandidateRef,
    pub render_receipt: Option<RenderReceiptRef>,
}

pub struct ConfirmationAuthorization {
    pub confirmation_id: String,
    pub task_id: Option<String>,
    pub operation: ConfirmationOperation,
    pub commit_set: Vec<CommitItem>,
    pub studio_instance: String,
    pub expires_at_ms: u64,
    pub state: ConfirmationState,
}

/// 只允许 Studio 桥调用；其它通道在进入这个函数之前就被拒绝。
/// 读校验（§4 第 1–2、5–6 项）并生成授权记录。
pub fn authorize_confirmation(db: &rusqlite::Connection, request: &ConfirmRequest) -> Result<ConfirmationAuthorization, ToolError>;

/// 逐项提交（v0.3 修正：**每个 CommitItem 一个独立事务**，整组不进同一个事务）：
/// 单项事务内原子完成「该作品存储里的提交 + 该项回执 + 授权状态推进」；
/// 第 k 项失败即停止——已成功项不回滚，授权置为 partially-consumed。
/// 重试只处理 receipts 里仍为 null 的项；整组状态由
/// pending / partially-consumed / consumed 管理，全部项成功才 consumed。
/// 跨存储（作品存储 / 任务账本）的崩溃恢复沿用既有三步意图 + operationId 幂等。
pub fn commit_with_confirmation(
    db: &rusqlite::Connection,
    confirmation: &mut ConfirmationAuthorization,
    commit: &dyn Fn(&CommitItem) -> Result<CommitReceipt, &'static str>,
) -> Vec<Result<CommitReceipt, ToolError>>;
```

## 4. Host 验证机制

Commit API 在执行任何写入之前，按顺序核对：

| # | 检查 | 不通过时 |
| --- | --- | --- |
| 1 | **调用通道。** 只接受 Studio 桥（`creator.task.confirm_save` 一类）。Agent 侧 MCP 面上的 commit 工具只能"请求确认"，不能"执行提交" | `permission_denied` |
| 2 | 确认授权存在，状态为 `pending` 或 `partially-consumed`（续做剩余项），且未过期（有效期绑定候选与会话，见 §6） | `creator_confirmation_invalid` / `creator_confirmation_expired` |
| 3 | **候选仍然是授权时的那一版。** 候选存在，且它当前的 `candidateRevision` 与 `contentDigest` 等于授权里绑定的值 | `creator_confirmation_stale` |
| 4 | 作品的当前修订号等于候选的 `baseRevision`（CAS） | `revision_conflict` |
| 5 | 操作类型一致 | `creator_confirmation_operation_mismatch` |
| 6 | 发起确认的 Studio 实例与授权记录里的一致 | `permission_denied` |
| 7 | 需要渲染证据的作品：渲染回执与同一候选修订绑定，并通过 `validate_scene_receipt` | `city_scene_receipt_required` / `city_scene_receipt_mismatch` |
| 8 | VerifiedOutcome 的必需状态在该候选修订上全部满足。**验证结果分级复用（评审决定）**：候选 id/修订号/摘要全部一致、证据与该版本匹配、验收标准未变（`criteriaRevision` 相同）、作品基础修订号无冲突 → **直接复用验证结果，不重跑**；版本变化 → 只重做受影响的验证；无法判断影响范围 → 完整测试 | `creator_confirmation_evidence_missing` |
| 9 | **幂等。** 同一 `operationId` + 同一请求摘要已有回执，则原样返回 | 不报错 |

第 3 项是"候选被修改后旧授权立即失效"的落点：不需要主动去作废每一条旧授权，候选的修订号或摘要一变，比较就不成立。

事务边界与 §6 一致（v0.3 修正）：**每个提交项一个独立事务**，项内原子完成该作品的提交与其回执/授权状态推进；第 k 项失败即停止，已成功项不回滚，授权置为 `partially-consumed`；全部项成功才 `consumed`。跨存储崩溃恢复延续现有 `confirm_task_save` 的三步意图模式（登记意图 → 提交 → 落定），中途崩溃由同一 `operationId` 的重试收尾——这与"整组放进同一个事务"是两种合同，v0.2 的接口草案曾错误地写成后者，v0.3 已对齐 §6。

## 5. 防伪造

| 伪造方式 | 为什么不成立 |
| --- | --- |
| Agent 在工具参数里传 `confirmed: true` | 第 1 项检查在先：Agent 侧的 MCP 面根本到不了提交路径。参数本身不再具有任何信任含义 |
| Agent 伪造一份渲染回执 JSON | 回执只认渲染器经 Studio 桥交来的那一份（第 7 项）。这正是 Host 现有桩关闭的理由 |
| Agent 读到 `confirmationId` 后重放 | 标识不写入事件账本、工具返回、任务 payload，Agent 读不到。即使读到，第 1 项的通道检查仍然拒绝 |
| Agent 修改候选后沿用旧确认 | 第 3 项：修订号或摘要对不上，`creator_confirmation_stale` |
| 别的 Studio 实例拿去用 | 第 6 项 |
| 在授权过期后使用 | 第 2 项 |

审计：每条确认授权都记录了来源实例、时间、`reviewerNote`、每个候选的 `(id, 修订, 摘要)` 与提交回执。事后可以回答"这一版正式内容是谁在什么时候确认的"。

## 6. 防重放

- **一次性消费。** 授权在提交事务里从 `pending` 变为 `consumed`。再次使用返回 `creator_confirmation_invalid`。
- **幂等回执。** 同一 `operationId` 的重试返回原回执，不产生第二次写入。现有 `creator_studio_task_receipts` 已经按 `operationId` + 请求摘要实现了这一点。
- **有效期绑定候选，不绑定时钟。** 候选未变、任务会话未结束，授权就有效（审计上限建议 24 小时）。防陈旧由 §4 第 3 项（修订号 + 摘要）承担，时钟只是兜底。审阅一艘邮轮的差异与预览可能要几分钟——让用户和倒计时赛跑是纯粹的体验伤害。
- **绑定候选修订。** 见 §4 第 3 项。
- **崩溃恢复。** 提交进行到一半进程退出：重启后用同一 `operationId` 重试，凭 `pending` 意图与领域回执收尾。这是现有行为，不新增机制。

### 多工件提交

一次授权可以覆盖多个候选（`commitSet`），这是"只做一次明确授权"的前提。执行规则：

- 按 `commitSet` 的顺序逐项提交，每项独立做 CAS、独立拿回执。
- 第 k 项失败：**停止**，授权置为 `partially-consumed`。前 k−1 项已经提交的事实不回滚（跨存储没有分布式事务，这一点与执行 RFC 的 COMM-05 非目标一致）。
- Studio 必须明示：哪些已提交（带修订号）、哪些没有、原因是什么；并提供"重试剩余项"。重试只处理未完成的项，已完成的按幂等返回原回执。
- 不做静默补偿。是否需要撤销已提交的项，由用户决定。
- **事务边界（评审要求写明）**：本合同只保证**每个提交项的原子性**——单项要么全成、要么全不动；**不承诺整个 `commitSet` 的原子性**，部分成功是设计内的可能结果，不是故障。状态（`partially-consumed`）、界面与测试（TC-E08）均按此描述，不使用"要么全成要么全败"的措辞。

## 7. 接入位置

| 层 | 位置 | 现状 | 本合同要求 |
| --- | --- | --- | --- |
| **Studio** | `StudioTaskPanel` 的确认卡 → `useStudioTasks.confirmSave` | 现在对 Proposal 模式可用：读 preview 证据，调 `creator.task.confirm_save` | 请求里带上 `commitSet`；只在必需证据齐全时显示「确认保存」；处理 `partially-consumed` 的展示与续做 |
| **Host** | `creator_session::confirm_task_save` 与 `creator_studio_task_confirm_intents` | 三步意图，绑定 `previewId` | 意图表追加候选绑定（`candidate_id`、`candidate_revision`、`content_digest`）、操作类型、`expires_at_ms`；状态增加 `partially-consumed` 与 `stale` |
| **Host** | `creator_projects::run_city_scene_commit` | 始终拒绝的桩 | §4 的校验实现并通过验收测试后重新打开；实际提交逻辑复用已实现的 `commit_city_scene`（它已经做了回执校验与事务） |
| **MCP** | `creator_city_scene_commit` | 入参 `confirmed`（枚举只有 `true`） | 改为**只请求确认**：Agent 提交候选引用与证据，Host 校验后交给 Studio 审核，不在 MCP 面上执行提交。`confirmed` 字段为兼容保留，但不再具有任何作用 |
| **MCP** | `creator_project_commit` | 语义已是"请求确认" | 形式化：它的返回是"已进入待确认"，不是"已提交" |
| **MCP** | `creator_code_candidate_commit` | 只靠 `--allow-local-writes` 把门 | 对齐到同一模型：MCP 面只请求确认，提交由 Studio 确认触发。**这是一个行为变更**，见 §10 |
| **W03** | `commit_city_scene`、`validate_scene_receipt` | 已实现回执校验与单事务提交；候选 TTL 300 秒 | 不改。确认时候选必须仍然存活，否则按现有 `city_scene_candidate_expired` 处理 |
| **W05** | 渲染回执 | 已有完整字段 | 不改。回执是 Rendered 证据，由 VerifiedOutcome Contract 接入 |

## 8. 安全边界与失败场景

| 场景 | 结果 |
| --- | --- |
| Agent 传 `confirmed: true`、伪造回执、或自称"用户已确认" | 不进入提交路径 |
| 候选在确认之后、提交之前被修改 | `creator_confirmation_stale`，用户需要重新审阅并再次点击 |
| 作品被别的会话提交过 | `revision_conflict` |
| 确认后用户离开很久才回来 | 授权仍有效（候选未变即可提交）；候选若已被修改，得到 `creator_confirmation_stale`，需重新确认 |
| 提交到一半 Host 崩溃 | 重启后同一 `operationId` 重试收尾；不会出现半提交 |
| 多工件提交在第 2 项失败 | 第 1 项已提交并可见；授权 `partially-consumed`；界面明示并可续做 |
| 两个 Studio 实例同时打开同一任务 | 授权绑定发起确认的实例，另一个实例不能使用 |
| 用户取消任务或关闭 Studio | 未使用的 `pending` 授权随过期作废 |
| W03 候选在用户审阅期间过期（300 秒） | 提交时 `city_scene_candidate_expired`；界面提示重新生成候选。**这是现有 TTL 带来的体验问题，见 §11** |

## 9. 关于自动保存

本合同**不提供**自动保存，也不为它留后门。如果将来要引入自动保存策略，它必须是：

- 用户显式授予的一份**长期授权**，独立于任何 tool grant，不从 tool grant 派生；
- 带作用域、上限、可撤销；
- 只覆盖可逆操作；
- 仍然要求 VerifiedOutcome 满足。

在那之前，正式保存只有一个来源：用户的一次点击。

## 10. 验收测试

| ID | 用例 | 必须观察到的结果 | 层 |
| --- | --- | --- | --- |
| **TC-E01** | 从 Agent 侧 MCP 面调用三种 commit 工具，带 `confirmed: true` | 都不产生正式写入；返回的是"已请求确认"或 `permission_denied` | Rust |
| **TC-E02** | 伪造渲染回执 JSON 后请求提交 | 拒绝；Host 桩的现有用例继续成立，直到 §4 实现并通过 TC-E05 | Rust |
| **TC-E03** | 确认后修改候选（修订号 +1），再用原授权提交 | `creator_confirmation_stale`；正式作品未变 | Rust |
| **TC-E04** | 同一修订号、不同内容摘要 | `creator_confirmation_stale` | Rust |
| **TC-E05** | 合法确认：Studio 通道、候选一致、修订号一致、回执有效 | 提交成功；授权变为 `consumed`；回执可按 `operationId` 重放返回同一结果 | Rust |
| **TC-E06** | 授权用过之后再提交；过期后提交 | `creator_confirmation_invalid` / `creator_confirmation_expired` | Rust |
| **TC-E07** | 提交中途模拟进程退出，再以同一 `operationId` 重试 | 不出现半提交；重试后得到与首次一致的回执 | Rust |
| **TC-E08** | 两个候选的 `commitSet`，第二项强制 CAS 失败 | 第一项已提交；授权 `partially-consumed`；续做只处理第二项 | Rust |
| **TC-E09** | 在事件账本、工具返回、任务 payload 里搜索 `confirmationId` | 搜不到 | Rust |
| **TC-E10** | 必需证据不齐（缺 Rendered 或缺 Validated）时发起确认 | Host 拒绝生成授权；Studio 不显示「确认保存」 | Rust + Studio UI |
| **TC-E11** | Studio 确认卡：证据齐全 / 不齐 / `partially-consumed` 三种状态 | 分别显示可确认、不可确认（并说明缺什么）、已提交与未提交明细 | Studio UI（`node --test`） |
| **TC-E12** | 真实 Desktop：City 场景候选 → 渲染 → 点击确认 → 关闭重开 | 正式 overlay 存在且摘要一致；旧授权不可重放 | Desktop E2E |
| **TC-E13** | 任务进入「等待确认」后，用户审阅 10 分钟再点击确认 | 候选未过期（保活生效）；提交成功 | Desktop E2E |
| **TC-E14** | 「等待确认」期间关闭 Studio 再重开 | 候选仍可确认（已持久化），或基于同一状态重新生成并重新验证；已有验证不静默失效 | Desktop E2E |

## 11. 迁移方案

1. **先形式化，不改行为。** 给现有 `confirm_task_save` 的意图表补上候选绑定字段（可空），Proposal 模式继续工作。这一步对用户不可见。
2. **打开 City Scene 提交。** 实现 §4 的校验，通过 TC-E03 到 TC-E08 后，把 `run_city_scene_commit` 从桩改成真实实现。它从 PR #65 起一直是关闭的，所以这一步没有回滚负担：出问题就恢复成桩。
3. **`creator_code_candidate_commit` 对齐。** 这是唯一的行为变更：今天带 `--allow-local-writes` 的 MCP 客户端可以直接提交 Code Game 候选。改成分两步：MCP 面请求确认，Studio 点击后提交。需要单独公告，并保留一个过渡期开关。
4. **与 Proposal 工作流的关系。** Proposal 模式的确认流程今天就是"Studio 点击 → Host 提交"，本合同只是给它补上候选绑定与有效期。Host 代为生成的 preview 被当作修订号为 1 的候选，用同一条确认路径。
5. **与 COMM-01 的关系。** COMM-01 让用户看见 Agent 做了什么；本合同保证用户看见之后的"确认"是真的。两者不改彼此的数据。

**候选寿命（评审定为规范性要求，不再留作后续议题）**：W03 候选的 TTL 是 300 秒，人工审阅往往更久。合同要求两条：

1. **审阅期保活**：任务进入「等待确认」后，其候选在 Studio 审阅会话期间不过期（打开即续期）；"用户点击确认时候选已过期"是验收失败项（TC-E13）。
2. **关闭重开策略**：Studio 关闭再重开后，进入审阅的候选仍然可确认——要么候选已持久化（W03 当前为内存存储，需要落盘），要么重开后基于同一作品状态重新生成候选并**重新验证**（证据重做，不自动复用）。采用哪条由实现评审定，但"重开后只能丢弃重来且丢失已有验证"不是可接受结果（TC-E14）。

## 12. 待评审的决策

| # | 问题 | 建议 | 备选 |
| --- | --- | --- | --- |
| 1 | `confirmed` 字段是移除还是保留为无效 | **已决（2026-11-30）**：保留但失去一切授权效力，写进工具说明（评审采纳草稿建议） | — |
| 2 | 授权有效期 | 绑定候选与会话（审计上限 24 小时），不设短时钟 | 固定短 TTL（实现更简单，但用户要和倒计时赛跑） |
| 3 | `commitSet` 部分失败时是否自动补偿 | 不自动。明示并由用户决定，与执行 RFC COMM-05 的非目标一致 | 提供一键撤销（仅限可逆项） |
| 4 | Proposal 模式是否也要求候选绑定 | **已决（2026-11-30）**：要求（评审采纳草稿建议；Host 代为生成的 preview 视为修订号 1 的候选） | — |
| 5 | 进入审阅的 W03 候选是否保活 | 另立议题 | 在本合同里顺带延长 TTL |
