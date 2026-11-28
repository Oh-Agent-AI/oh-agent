# Oh Agent Creator Studio：改造执行计划（对应审查规范 V1.1）

**依据：** [CREATOR_STUDIO_CODE_REVIEW_AND_REFACTOR_PLAN_2026-11-27.md](CREATOR_STUDIO_CODE_REVIEW_AND_REFACTOR_PLAN_2026-11-27.md)（V1.1）
**执行基线：** `dev` HEAD `193efa93`，与审查基线完全一致，无基线漂移。
**计划创建时间：** 2026-11-27
**执行方式：** 分波执行（每波结束汇报验收，经确认进入下一波）；波内按"文件不相交"分组用子代理并发，同文件 PR 串行；每个 PR 在 dev 上以 scoped Conventional Commit 提交。

## 0. 基线核实结论（2026-11-27，主会话 + 3 个探查代理逐文件核实）

| 发现 | 核实结论 | 关键位置 |
|---|---|---|
| P0-1 Preview 状态串线 | **部分成立（仅 UI 层）**：Host `studio_status_for`/`studio_stop` 已按 previewId 权威读写；MCP 状态工具双分支；UI `CodeGamePreviewPanel.tsx` 轮询不带 previewId（:40）、不持久化创建返回的 ID（:79-82）、stop 用 legacy 全局状态里的 ID（:90） | `creator_code_game.rs:443-505`、`creator_code.rs:99-108` |
| P0-2 Workspace 幂等 | 成立：`operationId` 读入即丢弃；无外层幂等 | `creator_code_workspace.rs:174`（`project_create` 168-208） |
| P0-3 targetRefs 仅形状校验 | 成立：max 8 条、字段有界，无归属/版本校验；TS `parseStudioTask` 丢弃 targetRefs | `creator_session.rs:1159-1179`、`studioTask.ts:11-26` |
| P0-4 Runner 无资源边界 | 成立：阻塞 `.output()`、无超时/输出上限/env 清理；Tick 上限仅步数 | `creator_code_workspace.rs:734-755`（`run_node`） |
| P0-5 code_test 无 City 绑定 | 成立：无 city/snapshot 入参，响应硬编码 `synthetic:true`；`previewGame.ts` 已支持 `--snapshot/--snapshot-digest` 且带 digest 校验（未被 MCP 使用） | `creator_code_workspace.rs:100-110,476-524`；`previewGame.ts:30-38,151-159` |
| P0-6 无 executionOk/verdict 区分 | 成立：全仓无 `executionOk/verdict/TestScenario/scenarioId` 概念；现仅 `GameTelemetryV1` + `rule_replay::ReplayVerdict` | `city-game-sdk/src/host/types.ts:62`、`rule_replay.rs` |
| P0-7 门禁不一致 | 成立：Host accept 不拒绝 hostDisagreement、不要求 host-verified；`publish_project_release` 无证据门禁；MCP code publish/install 仅查权限与摘要；前端 `city-client-reported` 可过 `canAcceptCandidate` | 桌面 `creator_projects.rs:926-964,858-866`；`creator_code_experience.rs`；`candidate.ts:53-60` |
| P0-8 无自动试玩 | 成立：无输入注入/Playwright；可复用隔离预览窗口（label↔previewId 配对 + 三层方法白名单）、`creator.city.capture` 截图、`creator_playtest_*` 生命周期 | `code_preview_window.rs`、`creator_playtest.rs` |
| P0-9 证据词表混合 | 成立：4 套混用词表（city-client-reported/host-verified/creator-declared/host-observed），无 Source×Verification×Verdict 模型，无按 candidateDigest 的持久化 Review Record | `creator_playtest.rs:442-445`、`creator_session.rs:1281`、`candidate.ts:6` |

**对规范 §10.1 文件索引的勘误：**

1. 候选/发布门禁与模板/挂载 Host 实现在 `apps/desktop/src-tauri/src/creator_projects.rs`；`crates/agent-vitals-mcp/src/mcp/creator_projects.rs` **不存在**。
2. `ProjectsPage.tsx` 实际路径为 `apps/creator-studio/ui/src/features/project/ProjectsPage.tsx`（`features/library/` 下无此文件）。
3. `EvidenceCenterPanel.tsx` 路径确认无误：`features/evidence/EvidenceCenterPanel.tsx`。

## 1. 逐 PR 跟踪表

| PR | 范围 | 状态 | 提交 | 实施记录 |
|---|---|---|---|---|
| 01 · Preview 身份隔离 | UI 绑定 previewId | ✅ 完成（2026-11-27） | `3f2136ba` | 见 §4.1 |
| 02 · Workspace 幂等 | operationId 回执 | ✅ 完成（2026-11-27） | `c4847bc0` | 见 §4.2 |
| 03 · TargetRefs 权威校验 | Host 创建/执行/提交校验 | ✅ 完成（2026-11-27） | `e5293bed` | 见 §4.3 |
| 04 · Runner 资源边界 | 超时/预算/环境清理/进程回收 | ✅ 完成（2026-11-27） | `cbdbf670` | 见 §4.4 |
| 05 · City Snapshot Test | MCP→Host→SDK 冻结快照 | ✅ MCP+桌面臂完成（渲染器导出待 PR08 接线） | `ed3eb4b7` + `4f5cfb90` | 见 §4.6 |
| 06 · Scenario/Evidence | verdict 拆分与断言 | ✅ 完成（2026-11-27） | `3b5ca9eb` | 见 §4.8 |
| 07 · Candidate/Release 门禁 | Host 统一证据检查 | ✅ 完成（2026-11-27） | `d4e14d02` | 见 §4.7 |
| 08 · Automated Visual Playtest | 隔离 Preview 自动试玩 | ✅ 完成（2026-11-28） | `0ab0b7b4` | 见 §4.9 |
| 09 · Candidate Workspace | 基线隔离 + CAS 接受 | ✅ 完成（2026-11-28） | `f9047a00` | 见 §4.11 |
| 10 · Code Game Task Adapter | StudioArtifactRef 统一 | ✅ 完成（2026-11-28） | `ef498f2b` | 见 §4.12 |
| 11 · 有预算的自动修复 | 冻结验收标准 | ✅ 完成（2026-11-28） | `4c58ee3a` | 见 §4.13 |
| 12 · Template Registry | 统一模板元数据 | ✅ 完成（2026-11-28） | `a33719cc` | 见 §4.14 |
| 13 · Binding Resolver/Migration | 绑定提案与迁移 | ✅ 完成（2026-11-28） | `553ce1ef` | 见 §4.15 |
| 14 · Gallery/Remix/E2E | 纵向闭环 | ✅ 代码交付完成（2026-11-28） | `6557a383`+`dea20fba` | 见 §4.16（真机 E2E 待验收） |

**波次与并发分组：**

- Wave 1（PR 01–04）：`[PR01 UI] ∥ [PR03 creator_session.rs+studioTask.ts] ∥ [PR02 → PR04（同文件 creator_code_workspace.rs，串行）]`
- Wave 2（PR 05–08）：初定 `[PR05] ∥ [PR07]`，随后 `[PR06 → PR08]`（`creator_playtest.rs` 重叠）；启动时按实际文件重叠复核。
- Wave 3（PR 09–11）：基本串行 09 → 10 → 11。
- Wave 4（PR 12–14）：12 → 13（同触 MCP 工具注册），14 最后。

## 2. 每 PR 实施记录模板（按规范 §10.2）

每个 PR 合入时在本文件对应行补记：

- 修改文件与复用的 Host/SDK/API 合同；新增合同需说明为何现有合同不能覆盖。
- 是否涉及 SQLite schema/迁移、MCP schema、TS/Rust 生成资产、golden 更新。
- 新增/修改的测试与实际执行命令（含输出摘要）。
- Preview/Run/Build/Candidate 身份贯通说明；可复核日志/截图路径。
- 故障恢复、回滚、降级行为；真机才能验证的项明确标注"待真机验证"。
- Rust 改动：`git diff --check` 结果与 diff stat。

## 3. 检查命令（规范 §10.3）

| 改动范围 | 命令 |
|---|---|
| Studio UI | `npm run typecheck --prefix apps/creator-studio/ui`；`npm test --prefix apps/creator-studio/ui` |
| Creator MCP | `cargo test -p agent-vitals-mcp` |
| Desktop Host | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` |
| city-game-sdk | `npm test && npm run typecheck`（必要时 `npm run build`） |
| agent-vitals-city-sdk | `npm test && npm run typecheck`（嵌入式校验变更另跑 `node apps/desktop/src-tauri/embedded_city_sdk/build.mjs --check`） |
| 全部 Rust 改动 | `git diff --check` + 人工核对完整 diff/diff stat；**禁止运行重写 Rust 的格式化器** |

Tool spec 变更必须通过 `crates/agent-vitals-mcp/src/mcp/mod.rs` 的注册一致性测试（`tool_specs_and_dispatch_agree` 等）。Golden（`golden/`，vitals 数据面）仅在审查过的合同变更时刷新，本改造预计不触及。

## 4. Wave 1 设计要点（已批准）与实施记录（已完成）

**设计要点：**

- **PR01**：`start()` 保存 `previewId`（组件态 + localStorage 按 build 持久化，支持重开恢复）；轮询/停止均带已存 ID；ID 失效显示未运行，不回退 legacy 全局状态；Host 双写保持兼容。
- **PR02**：`state/creator/code-games/operations/<operationId>.json` 回执（请求 sha256 + 结果快照）；同 ID 同 hash 重放返回原结果，同 ID 异载荷报 `operation_id_conflict`；`WorkspaceMeta` 戳记 `operationId` 覆盖"已建未写回执"崩溃窗口。移植 `task_receipt` 模式。
- **PR03**：task_create 校验 ref 归属（preview 属于任务 artifact scope、revision 一致，复用 `task_check_artifact` scope 表模式）；执行前复检；submit 校验 base revision + scope；错误码 `creator_target_ref_not_found/_stale/_scope_conflict`；TS 定义 `StudioTargetRef` tagged union 并保留 targetRefs。
- **PR04**：`run_node` 移植 `creator_agent_executor.rs` 模式（env 白名单、墙钟超时轮询 + 进程回收、有界输出 + 截断标记、结构化超时诊断），build/test 分别设预算；SDK `previewGame.ts`/`headless.ts` 加自身 ticks 上界与墙钟保护。

### 4.1 PR01 实施记录（`3f2136ba`）

- **修改**：`src/codeGamePreview.ts`（新增 `CodePreviewCreatedV1`/`parseCodePreviewCreated`、previewId 校验、localStorage 绑定助手 `read/remember/clearCodePreviewId`、`boundCodePreviewRequest`、`isTerminalCodePreviewStatus`）；`features/preview/CodeGamePreviewPanel.tsx`（start 保存 previewId、轮询/停止仅走绑定身份、未绑定不发请求、终态解绑）；`tests/code-game-preview.test.ts`（+5 测试）。
- **复用合同**：Host `studio_preview`/`studio_status_for`/`studio_stop`（均已有 per-previewId 权威面）；legacy 响应形状解析保持兼容。**无新合同**。
- **Schema/golden**：无。localStorage 键 `oh-agent.studio.code-preview.v1:<buildId>`。
- **检查**：UI typecheck 干净；`npm test` 131 通过（含 5 个新测试）。身份贯通：create 响应 previewId → localStorage → 轮询/停止载荷。
- **残留**：绑定键为面板选中 buildId（组件无 workspaceId prop）；同一 build 的两个并行 Preview 共享一键（后 start 者获胜）；真实窗口级并行隔离**待真机验证**。

### 4.2 PR02 实施记录（`c4847bc0`）

- **修改**：仅 `creator_code_workspace.rs`。`OperationReceipt`（`state/creator/code-games/operations/<operationId>.json`，请求 sha256 覆盖 `{template,title}`）；重放同 hash 返回原结果，异载荷 `operation_id_conflict`；`WorkspaceMeta.operationId`（Option，向后兼容）先于回执落盘，崩溃扫描按 meta 补写回执；operationId 增加宿主 preview-id 同款字符集规则（回执文件名防路径注入）。
- **复用**：creator_session `task_receipt`/`task_canonical_json` 模式与 `operation_id_conflict` 错误码；无新表（MCP 文件态，不经宿主 SQLite）。
- **检查**：`cargo test -p agent-vitals-mcp` 173 通过（+5 新测试：重放/冲突/崩溃恢复/meta 兼容/字符集）。
- **残留**：回执重放不复查工作区目录仍存在（回执即完成凭证）；幂等仅覆盖 project_create，工作区删除/改名不在合同内。

### 4.3 PR03 实施记录（`e5293bed`）

- **修改**：`creator_session.rs`（新 `task_check_target_refs`：projectRevision 对照 artifact 权威 revision；entityId 成员资格对照 project scene 文档 / story graph+canon；entityKind 域检查；cityRevision/worldRevision 对照绑定 City 快照；previewId 经 `creator.task.preview.verify` broker 核对台账。接入 create / execute 启动前 / submit 三段式复核（事务外，不持写锁））；`contracts/studioTask.ts`（类型化 `StudioTargetRef` union，线上扁平形状不变，`parseStudioTask` 保留 targetRefs）；`StudioTaskPanel.tsx`（仅带 previewId 的引用构造结构化绑定）；`useStudioTasks.ts`（签名类型化）；`tests/studio-task.test.ts`（+1）。
- **新错误码**：`creator_target_ref_not_found / _stale / _scope_conflict`；宿主缺席 fail-closed `plugin_unavailable`。
- **Schema/MCP spec**：无（`target_refs_json` 列已存在；tool spec 不变）。
- **检查**：`cargo test -p agent-vitals-mcp` 179 通过（+3 新测试矩阵：伪造/过期/跨项目/scope 冲突 × 三种 artifact、fail-closed、全链路）；UI typecheck + 132 测试。
- **残留（如实）**：① creator-city 的 city-building/city-decor 成员库在 City 运行时，本层只做 kind 域检查；② city/story preview 无 project 场景台账面，不做台账核对（scope+revision 仍强制）；③ 旧 City 文档无 worldRevision 时跳过该项（cityRevision 仍核对）；④ task_claim 不复检（拉取任务可超出 preview TTL，submit 是裁决闸）。
- **UI 行为说明**：从 live 视口选取（无 previewId）不再发送结构化 ref（以前会 create 失败），人读名称保留在目标文本。

### 4.4 PR04 实施记录（`cbdbf670`）

- **修改**：`creator_code_workspace.rs`（`run_node` → `run_node_with_limits`：墙钟预算 build 120s / test 60s 常量、`env_clear` + `PATH/HOME/TMPDIR/TEMP/TMP/AGENT_VITALS_HOME` 白名单（NODE_OPTIONS 永不透传）、单流 256KiB 有界采集+截断标记、unix `process_group(0)`、超时 kill+wait、读取线程 2s 有界 join；build 超时 → `status=failed` + `game_execution_timeout` 结构化 diagnostics；test 超时 → 同码 ToolError 并入脚本错误码映射）；`previewGame.ts`（本地 3600 ticks 上限 + 50s 墙钟 deadline，双循环检查）；`headless.ts`（`TickGuardV1` 注入时钟，`advanceTicks` 可选守卫，默认行为不变）；`tests/runner-boundary.test.ts`（新）。
- **偏差说明**：复用封闭诊断词表既有 `game_execution_timeout`，未新造 `runner_timeout`（诊断 union 不在本次范围）。
- **Schema/MCP spec**：无（输入 schema 不变）。
- **检查**：`cargo test -p agent-vitals-mcp` 179 通过（+3：死循环脚本预算内被杀、300KB 输出截断标记、env 泄漏探针）；city-game-sdk 79 通过 + typecheck 干净。
- **残留（如实）**：未实现 CPU/内存 rlimit（需 libc/wait4，未引入新依赖）；孙进程（esbuild/tsc）不随进程组被信号终止，靠管道关闭退出、2s 有界 join 保证 MCP 不挂死。

### 4.5 Wave 1 边界全套检查（2026-11-27，全部通过）

| 检查 | 结果 |
|---|---|
| `cargo test -p agent-vitals-mcp` | 179 passed / 0 failed |
| `npm run typecheck --prefix apps/creator-studio/ui` | 干净 |
| `npm test --prefix apps/creator-studio/ui` | 132 passed / 0 failed |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` | 566 passed / 0 failed |
| `packages/city-game-sdk` npm test + typecheck | 79 passed / typecheck 干净 |
| `cargo clippy -p agent-vitals-mcp --all-targets -- -D warnings` | 干净（修一处 PR03 测试 `single_match` lint：match→if let） |
| `git diff --check`（每次 Rust 提交前后） | 干净；未运行任何 Rust 格式化器 |

### 4.6 PR05 实施记录（MCP 侧 `ed3eb4b7`；桌面服务臂进行中）

- **解析机制（已核实三选一）**：`creator_cities.document_json` 是配方（name/seed/profile/planPatch）而非 `CityWorldSnapshotV4`；唯一快照生产者是 live 渲染器（`citySnapshot.ts::createCitySnapshotV4`，需活体 terrain sampler）。选择 **broker 模式**：MCP 本地权威 revision 复核（`creator_cities.revision`，PR03 同源）→ broker `creator-studio`/`creator.code.test.city_snapshot`（3s fail-closed）→ 回执自洽复核（声明的 digest/cityId/cityRevision 必须等于快照 header）→ 有界暂存（`MAX_SNAPSHOT_BYTES`，tmp+rename）→ runner `--snapshot/--snapshot-digest`（runner 侧 `validateCityWorldSnapshot` + header digest 对照是密码学校验执行点，不匹配经 `game_package_integrity_failed` 透出）。
- **响应**：移除硬编码 `synthetic:true`，改为 `source:{source:"synthetic"}` 或 `{source:"city",cityId,cityRevision,snapshotDigest}`（优先回显 runner telemetry 报告的世界身份）。
- **新错误码**：`creator_city_revision_stale`、`creator_city_snapshot_unavailable`、`creator_city_snapshot_too_large`、`creator_city_snapshot_invalid`；cityId/cityRevision 必须成对；无任何静默回退合成。
- **测试记录**：`state/creator/code-games/tests/<buildId>.json`（{buildId, workspaceRevision, ok, seed, ticks, source, atMs}），每次真正跑到 runner 的测试都落一条（含失败），供 PR07 发布门消费；PR06 扩展 verdict/scenario/assertions。
- **检查**：`cargo test -p agent-vitals-mcp` 188（+9）；clippy 干净。
- **残留/缺口**：① 桌面宿主尚未提供 `creator.code.test.city_snapshot` 服务臂（本 PR 范围内 MCO 侧 fail-closed 诚实报错；宿主臂另行补全，见跟踪表）；② broker 默认 64KiB 响应预算，真实快照超限会以 `creator_city_snapshot_unavailable` 报错直到宿主提高每方法预算；③ 单测覆盖解析/暂存/参数/记录 seam，真实端到端 runner 运行待宿主臂落地后验证。

### 4.7 PR07 实施记录（`d4e14d02`）

- **门禁矩阵**：桌面 accept 拒绝 `hostDisagreement`（`creator_candidate_host_disagreement`，本地接受仍容忍 city-client-reported）；桌面直接发布强闸（仅新建 Release 过闸，幂等重发布与 `creator_release_conflict` 保持原行为）要求同 (project, revision) 候选 + 快照摘要一致 + 最新 run completed + 证据一致 + `evidenceSource=host-verified` + 无 hostDisagreement（`creator_release_evidence_required`）；MCP `creator_code_publish` 要求同 buildId 的通过测试记录且 workspaceRevision 现势（`creator_code_test_evidence_required/_stale`）；install 不设冗余闸（只登记已发布包，发布闸不可绕过）。
- **流程盘点**：`publish_project_release`/`insert_project_release` 无模板引导/迁移导入等生产旁路（全仓检索确认）；全部非测试调用点已审计。
- **UI**：`canAcceptCandidate` 增加 hostDisagreement 拒绝；新增 `canReleaseCandidate`（host-verified 档）；`CandidatePanel` 直接发布按钮按发布档禁用并给出解释文案（仅呈现，宿主仍为裁决者）。
- **测试种子**：`seed_host_verified_candidate` 助手（return_consumed=1、created_at_ms=1，不进 return_context、历史排序恒最旧）；`plugin_host.rs` headless 臂测试按协调者批准做仅测试代码最小修改（保持"无特例"性质，走同一道闸）。
- **检查**：桌面 lib 567（+1 门禁矩阵测试）、MCP 188、UI 133、`git diff --check` 干净。
- **残留（如实）**：人工评审记录（Review Record）未建模（PR06/PR09 落地时扩展）；MCP 门绑定 workspaceRevision，PR05 记录带 snapshotDigest 后可加强为摘要相等；桌面门禁错误码为 `&'static str`，面板展示宿主拒绝码需要新的状态线（范围外）。

### 4.8 PR06 实施记录（`3b5ca9eb`；含 digest 对齐）与 PR05 桌面服务臂（`4f5cfb90`）

**PR06（执行成功 ≠ 测试通过）：**
- **SDK**：`src/testing/scenario.ts` 定义 `GameTestScenarioV1`（封闭断言词表 7 种：outcome / entityCountAtLeast / entityCountAtMost / hudFlag / counterAtLeast / counterEquals / finishedWithinTicks，全部 end-of-run 确定性求值；不可评定的断言报 `unknown`，verdict 降级 `inconclusive`，绝不静默通过；`entityPresent` 因 telemetry 无实体清单而明确不设）。evaluator 取结构化 `GameTestRunObservationV1`，`src/` 保持边界干净（无墙钟）。verdict 决策表：断言有 unknown → inconclusive；有 failed → failed（即使预算截断）；全过但游戏仍在 running → inconclusive/tick_budget_exhausted；全过且游戏自达终态 → passed。
- **MCP**：`creator_code_test` 接受 ≤8KiB inline `scenario`（MCP 小形状检查，深度校验在 runner），响应恒有 `executionOk + verdict`（无场景 → inconclusive/no_scenario）；MCP 交叉复核 runner 的 verdict（不可信的 passed 降级 inconclusive）；失败路径记录 executionOk=false + verdict=failed。测试记录扩展同字段；PR07 发布门收紧为 `verdict==="passed"`（pre-PR06 无 verdict 记录 → stale）。新增只读 `creator_code_test_record` 工具（仅 buildId 入参，64KiB 界）。
- **UI**：Evidence Center fail-closed 解析记录并渲染 executionOk/verdict/scenarioId/来源身份与逐断言结果（折叠）。
- **digest 对齐（同提交）**：真实 SDK 快照 `snapshotDigest` 为 `sha256:<64hex>` 前缀格式——回执声明必须与 header 逐字相等（新增 verbatim 测试），原样传给 runner `--snapshot-digest`，接受前缀或裸 64-hex（兼容）。
- **检查**：SDK 87（+7，含真实 sealed-build 无头运行）、MCP 192、UI 135、clippy 干净。
- **残留**：无逐 tick 断言（runner 无历史）；场景仅请求级，无持久化库（PR09/PR11）；UI 经桌面路由回读记录（路由见下）。

**PR05 桌面服务臂（`4f5cfb90`）：**
- **事实链（已核实）**：`CityWorldSnapshotV4` 唯一生产者是 live 渲染器（`createCitySnapshotV4`，需活体 terrain sampler + generator identity digests）；宿主此前只持久化 layout 快照（`CityLayoutSnapshotV3`），渲染器从不向宿主发送世界快照。
- **实现**：预览窗口新增窄白名单 `plugin_message` 通道 `city.snapshot.export`（label↔previewId 配对守卫）；宿主缓存 `state/creator/code-games/city-snapshots/<cityId>-<revision>.json`（原子写，≤1MiB−4KiB，每城保留最新 2 版），入库三重绑定（preview source 非合成且同城 + 权威 revision 现势 + header 身份自洽）；broker 服务 `creator.code.test.city_snapshot`（`creator_row` 管线 + Studio 在场 poll 拦截 + headless 臂三面同答），描述符响应预算提至 1MiB（§5.5 IPC 钳制上限），超限 `plugin_call_too_large` → MCP `creator_city_snapshot_unavailable`；同时新增 `creator.code.test.record` 桌面路由（UI 证据中心回读记录）。
- **检查**：桌面 lib 576（+8，含 1MiB 满预算真实 respond_with_budget 回旋）。
- **残留**：① 渲染器导出发射端（`startCodeGamePreviewV2` 物化快照后发一条 `city.snapshot.export`）**待 PR08 接线**——未接线前 City 路径诚实 fail-closed（PR08 已接线，见 §4.9）；② >1MiB 快照按策略钳制拒绝（调高需改 §5.5 钳制，桌面策略决定，本波不动）；③ 宿主校验为结构/身份一致性，密码学校验仍在 runner。

### 4.9 PR08 实施记录（`0ab0b7b4`）

- **渲染器/SDK**：`CodeGameHostV2.setInput()`（≤32 个有界标量键、run 域、dispose 清空，游戏仅经 `ctx.input.actions()` 读取）；`CodeGameRunV2.setInput` 透传；`codeGamePreviewV2` 在真实城市快照物化后发射一次 `city.snapshot.export`（**PR05 导出环闭合**，仅带 `__AV_CODE_PREVIEW_ID__` 且非合成源）；playtest 控制信封并入既有 `city.code.preview.next` 拉取联合（`playtest.input/capture/end`）；`useCodeGamePreview` 防御性形状复核 + 应用到本窗口自己的 run + ack 发布（V1 run 诚实回 `game_run_not_found`）+ 经 `CityEngine.captureFrame` 截图 + `playtest.end` 释放按住键。
- **桌面宿主**：每 preview 的会话层（`playtest.json`/`capture-request.json`/`screenshot.json`）；封闭动作词表（1..8 键、`[A-Za-z0-9_.-]`、bool 或有限数 ≤1e6）+ 常量上限（64 动作、120s 窗口、4 批队列、5s 按住、64 steps，预算计入排队动作）；每 preview 单活跃会话；run `finished/error` 时会话终态化并撤销截屏请求；serve 臂搭既有 `city.code.preview.next` 拉取（优先级 end→capture→input）；按 sessionId+seq 记录 ack；有界截屏存储（350K dataUrl 字符/512KiB 文件，绑 previewId/buildId/tick）；`studio_status_for` 增加 `playtest` 投影（lastInputAcceptedAtMs/lastError/acceptedActions）。**永不自动断言 passed**（结论留给 PR06 场景机制）。`code_preview_window.rs` 新增两个白名单 `plugin_message` 类型（`playtest.input.result`/`playtest.screenshot`，置于既有 label↔previewId 配对之后）。
- **MCP**：新模块 `creator_code_playtest.rs`——`creator_code_playtest_input`（词表+上限，需 `--allow-local-writes`，preview 缺失/未运行 → `not_found`/`failed_precondition`）、`creator_code_playtest_screenshot`（有界，复用 `capture_result_envelope` 图像块纪律，诚实 `creator_capture_unavailable`）、`creator_code_playtest_stop`（幂等）、`creator_code_playtest_result`（只读，绑 previewId/buildId + 缓存时的城市快照摘要；**verdict-safe，无 passed/failed 字段**，断言指向 `creator_code_test`）；`mod.rs` 注册+权限闸；`creator_code_preview_status` 增加可选 playtest 投影。MCP 写侧与宿主 serve 侧独立执行同一封闭词表（篡改队列文件无法夹带越权动作）。
- **关键设计**：无新宿主→webview 通道（控制搭既有轮询拉取；焦点隔离是结构性的——只有配对窗口的轮询能认领，setInput 只达本窗口的 run）；MCP 会话文件直写 `previews/<previewId>/`（`stage_preview` 先例，Studio 关闭时可用，不占 creator-studio 信箱）。
- **检查**：桌面 lib 580（+4）、MCP 196（+5）、SDK 87 + typecheck、agent-city typecheck、UI 135（未触及）+ typecheck、clippy、`git diff --check` 全部干净。
- **残留/待真机验证**：① webview 跳跃无法在宿主单元测试运行——input→serve→setInput→ack 全链按宿主侧测试（队列/serve/ack/预算/终态清理）+ 渲染器逻辑 typecheck 验证；**input/截屏往返、预览窗口截图、渲染器导出发射均待真机验证**；② 主 City 窗口导出接线按计划暂缓（合成与主窗口路径有意跳过导出，宿主无 previewId 无法配对）；③ apps/agent-city 对此 hook 无单元测试 harness（window/DOM 依赖），如实记为缺口；④ 自动试玩的输入/断言预算尚未与 PR11 的修复轮次预算挂钩（Wave 3 工作）。

### 4.10 Wave 2 边界全套检查（2026-11-28，全部通过）

| 检查 | 结果 |
|---|---|
| `cargo test -p agent-vitals-mcp` | 196 passed / 0 failed |
| `npm run typecheck --prefix apps/creator-studio/ui` | 干净 |
| `npm test --prefix apps/creator-studio/ui` | 135 passed / 0 failed |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` | 580 passed / 0 failed |
| `packages/city-game-sdk` npm test + typecheck | 87 passed / typecheck 干净 |
| `npm run typecheck --prefix apps/agent-city/ui` | 干净（exit 0） |
| `cargo clippy -p agent-vitals-mcp --all-targets -- -D warnings` | 干净 |
| `git diff --check`（每次 Rust 提交前后） | 干净；未运行任何 Rust 格式化器 |

### 4.11 PR09 实施记录（`f9047a00`）

- **新模块 `creator_code_candidate.rs`**（含 ~600 测试行）：候选层镜像模块约定（中文文档、有界 IO、tmp+rename 原子性、sqlite 写锁、PR02 回执）。存储 `state/creator/code-games/candidates/<candidateId>/{candidate.json, tree/, baseline-pending/（瞬态）, commit.json（回执）}`；创建回执在 `candidate-operations/<operationId>.json`；锁在 `workspace-write-locks/candidate-<id>.sqlite`（同基线机制）。fork 为基线全树副本（≤128 文件/64MiB）；`candidate.json` 先于树副本落盘（中途崩溃可经 operationId 恢复）；树摘要每次操作重算。
- **提交崩溃恢复不变量**：固定锁序（候选锁→基线锁，无环）；换树 = 两次 rename（`workspaces/<id>` → `baseline-pending`，再 `tree` → `workspaces/<id>`，tree 在换树前已补写完整 workspace.json）；崩溃点 (a) 首个 rename 前 = 无变化、(b) 两 rename 之间 = 下次提交补完、(c) 换树后回执前 = 下次提交只记账不重换、(d) 回执后 = 重放成功且绝不覆盖用户后续改动的基线。测试忠实复现 (b)(c)（手工 rename）+ 提交后篡改基线 → 重放原载荷且基线不动。
- **CAS 双条件**：live 基线摘要必须等于调用方声明的 `expectedBaseRevision` 且仍等于 fork 时 `baseRevision`，任一不符 → `creator_candidate_baseline_changed`。
- **工具面**：新增 `creator_code_candidate_create`（operationId 幂等 + expectedBaseRevision CAS + title）/`status`/`commit`/`discard`（幂等墓碑）/`list`（新序）/`submit`（诚实 `reviewBasis: tests-passed|tests-failed|tests-inconclusive|untested`，不因测试阻塞提交）；`file_read/file_write/build/test` 增加可选 `candidateId`（缺省时基线路径字节一致；候选写只取候选锁、CAS 候选摘要；`awaiting-review` 冻结树）；build 经扩展的 `buildGame.ts --candidate-id`（与 `--workspace-id` 互斥）密封 `candidate:<cid>:<digest>`（`candidate:` 前缀使候选构建对基线消费者不可见，防泄漏）。新稳定错误码：`creator_candidate_baseline_changed/_discarded/_committed/_locked_for_review/_limit`。
- **身份链**：candidateId → candidateRevision（全树 sha256，与 workspace 同配方）→ buildId（`sourceRevision=candidate:<cid>:<digest>`，`build_candidate_revision` 校验）→ 测试记录（`tests/<buildId>.json` 携带候选摘要 + candidateId）→ `candidate.json.lastBuildId` 闭环。
- **状态机**：`draft|building|testing|awaiting-review|accepted|rejected` 逐候选持久化；build/test 分别置 building/testing；discard 即删树留墓碑（构建/测试/证据在 state/ 下保留）。
- **检查**：MCP 213（+25）；SDK 87 + typecheck；clippy 干净；真实 hello-city 构建端到端验证 candidate/workspace 两形态密封与 source map 归一化。
- **残留（如实）**：候选写不共享基线锁（隔离按构造成立，仅 commit 取双锁）；fork 为全量副本（≤64MiB 下可接受，`dist/node_modules/.git` 排除并在提交后重建）；archive 即删除 + 墓碑至 prune；无 operationId 的 fork 崩溃可能留下孤立 draft（仅同 operationId 重试可恢复，否则 discard）；`awaiting-review` 不可撤销；`status/list` 为无锁读（与基线 `workspace_info` 同一致性级）；build/test-against-candidate 在身份管道 + 真实 builder CLI 层验证，MCP→Node 候选构建全路径未在 Rust 测试中执行（与既有基线路径测试惯例一致）。

### 4.12 PR10 实施记录（`ef498f2b`）

- **Rust（`creator_session.rs` +768）**：`task_artifact` 增加 `code-game`（`{workspaceId, expectedRevision: 64-hex 工作区内容摘要, 可选 baseBuildId}`；键数规则 project/city/story 恰 3 键、code-game 3 或 4 键且第 4 键仅 baseBuildId）。`task_check_artifact` code-game 分支：权威源是文件系统而非 projects.sqlite（`workspace.json` 是 PR02 原子落盘的注册表，`read_meta` 每次以 `digest_workspace` 现算整树摘要——与 PR02–09 全链共信的同一 CAS token；`baseBuildId` 必须密封绑定摘要否则 `revision_conflict`）。`task_target_refs` code-game 引用 = 工作区文件引用（`entityKind: code-file`、live 树成员资格、digest 形 revision；preview 台账核对如实跳过——code-preview 是独立窗口，项目场景台账无法核对，scope+revision 仍强制）。**真实工作闸 `verify_code_game_build`**（pub(crate)）：task digest → 候选记录（fork 自该摘要）→ 密封候选构建（仅 `candidate:` 前缀——基线构建带不进新工作）→ 测试记录 verdict passed；各失败面独立错误码（`workspace_build_mismatch`/`creator_candidate_discarded`/`creator_task_test_not_passed`）。execute 为 build/test 判据铸造 host-observed 证据、`proposedChangeSetId=buildId`；submit 按类分派（code-game 交 buildId 替代 previewId）；`confirm_task_save` 对 code-game 诚实分流到候选提交桥；执行器提示携带 workspace/候选绑定与只读工具指引。
- **TS**：artifact union + `TaskScope` 增加 `code-game`（严格 3/4 键规则镜像宿主 + digest 校验器 + `studioTaskScopeId` 含 workspaceId）；会话历史面对 digest 输出 `expectedRevision: null`（保持线上兼容的 u64 投影）。
- **Schema**：artifact 以 `artifact_json` 整体存储，无 SQLite 迁移。
- **测试**：MCP +7（pull 全链路含真实 PR09 候选 fork/编辑/提交、create/plan 的过期摘要拒绝、伪造 targetRef、submit 反例矩阵、push execute FakeExecutor、文件系统权威、baseBuildId 锚定）；UI +1（parse 规则含 5 键/坏 baseBuildId/project 带 baseBuildId 拒绝）。
- **检查**：MCP 220（+7）、UI 136（+1）、clippy 干净、`git diff --check` 干净。
- **残留（如实）**：① UI 面板 scope 接线推迟到 PR14（合同 + 控制器已就绪，`CreatorStudioApp.tsx` 与 code-game 会话 scope 未动）；② code-preview 与任务的绑定验证缺口（同上，宿主场景台账看不到 code-preview 窗口）；③ push 执行器无写权限（MCP 不带 `--allow-local-writes`），push execute 仅在候选构建+测试链已存在时成功——生产工作流走 pull 模式；④ 会话历史对 code-game 输出 null 修订号（线上兼容投影）；⑤ 8 个任务 spec 的 `expectedArtifactRevision` 类型放宽为 `["integer","string"]`。

### 4.13 PR11 实施记录（`4c58ee3a`）与 Wave 3 边界全套检查

**PR11（预算化自动修复 + 冻结验收标准）：**
- **冻结护栏（强制而非文档）**：首轮执行冻结 `criteriaRevision = sha256({goal, acceptanceCriteria})`（task_hash 同配方）+ 快照 + 事件；`task_assert_criteria_intact` 每轮执行入口与两个提案工具现场重算 digest——任何绕过提案/审批的判据写入都会以 `creator_task_criteria_frozen` 结构化失败（直接 SQL 篡改测试验证）；唯一合规变更路径是 `creator_task_criteria_propose`（记录提案+digest+理由，不应用）→ `creator_task_criteria_approve`（digest 核验 + bump 版本 + 重冻结，人类决策事件）；修复循环结构性不持有两者。
- **修复轮语义**：attempt = repair_rounds + 1（总尝试 = 1 + maxRounds，默认 3 为初版策略可配置 0..=5）；仅宿主验证失败进入 `repairing` 相位（执行器自身超时/崩溃/取消仍终态失败）；每轮失败落 repair_last_json（PR06 诊断：verdict/reason/断言摘录/buildId/候选链/测试记录 digest）+ 带轮次的 host-observed build/test 失败证据；执行器请求 `repair_diagnostics` + REPAIR ROUND 提示块（冻结红线："只有实现可改"）；候选在失败轮保持活跃（PR09：失败构建不提交），fork-or-reuse 由执行器按诊断决策。
- **预算**：`repairPolicy {maxRounds 0..=5, wallClockMs, maxTokens}` create 时校验；第 2 次起的执行经预算闸（轮次/墙钟/token 门），耗尽 → 任务如实 `failed` + 结构化 failure_json + `creator_task_repair_budget_exhausted`——计划、候选、最后测试记录、逐轮证据全部保持可读；绝不静默放宽。墙钟从首轮 executing 起算（覆盖"先批准后冻结"边界）。Token 会计为诚实常量 0 的 hook（执行器层未向台账暴露用量），未造假。
- **相位移交**：`plan_submit` 接受 `repairing`（用户修订路径），轮次/预算跨计划修订累计；`creator_jobs.status` 镜像 `repairing`。TS：`repairing` 相位 + `StudioTaskRepair` 宽松解析（旧宿主 → null）+ 面板修复状态行与决策卡 + SessionSidebar 标签。
- **Schema**：`creator_studio_tasks` 7 列（pragma-check 迁移模式 + CREATE TABLE 同步）；无桌面改动；pull 模式（claim/submit）保持一次性验证（PR10 语义不变）。
- **检查**：MCP 226（+6：冻结+护栏、修复轮诊断、maxRounds=0 与墙钟耗尽、提案/审批、策略校验）、UI 137（+1）、clippy 干净、`git diff --check` 干净。

**Wave 3 边界全套检查（2026-11-28，全部通过）：**

| 检查 | 结果 |
|---|---|
| `cargo test -p agent-vitals-mcp` | 226 passed / 0 failed |
| `npm run typecheck --prefix apps/creator-studio/ui` | 干净 |
| `npm test --prefix apps/creator-studio/ui` | 137 passed / 0 failed |
| `packages/city-game-sdk` npm test + typecheck | 87 passed / typecheck 干净 |
| `cargo clippy -p agent-vitals-mcp --all-targets -- -D warnings` | 干净 |
| `git diff --check`（每次 Rust 提交前后） | 干净；未运行任何 Rust 格式化器 |

**PR11 残留（如实）**：Token/成本会计待未来执行器集成（仅 hook）；criteria 提案/审批无 UI 面（仅 MCP 工具，面板不显示待审提案 digest）；pull 模式无修复循环；修复轮仅限 code-game（唯一有候选层的 artifact）；墙钟仅在修复轮入口强制（单轮内仍受执行器自身 600s 上限约束）。

### 4.14 PR12 实施记录（`a33719cc`；含 PR08 遗留 clippy 修复 `0160fdbd`）

- **单一数据源**：`games/<id>/template.json` 微片段（封闭词表：schemaVersion/templateId/version/name/description/runtime:"code"/genre/tags/license；生成器交叉校验 name==manifest.displayName、version、kind、templateId==目录名，游戏代码不动）→ 同一 `generate-creator-capabilities.mjs` 管线（`--check` 幂等保留）→ 一份数据集双面孔输出：`assets/creator/code-templates-index.json`（Rust include_str!）+ `creatorCodeTemplates.generated.ts`（UI/TS 面——JSON import attributes 跨 node/tsgo/vite 脆弱）。`source.digest` 为文档化 sha256 配方（镜像 digest_workspace 形状；来源身份，index↔games 锁步由 guard 测试强制而非运行时重算——模板编辑后只需再生成）。
- **MCP**：新离线工具 `creator_template_list`（schemaVersion 1、可选 runtime 过滤、createTool 映射 declarative→creator_project_create / code→creator_code_project_create）；`creator_code_project_create` 从硬编码 hello-city 改为内嵌索引允许清单（未知/逃逸 id → invalid_argument 并列出已注册 id + `next` 恢复指向 creator_template_list），纵深防御：`valid_template_id` 字符集闸（禁 `..`/`/`/`\`/`:`）+ entry 必须恰为 `games/<id>` + 保留 game.manifest.json 存在性检查为真正授权；`rewrite_manifest` 不再硬编码 community.hello-city（按模板替换 gameId）；PR02 回执携带实际模板。打包脚本 vendor 所有注册模板。
- **UI**：统一目录模型（`projectCatalogModel.ts`：TemplateCatalogEntry + 声明式/code 分目录 + runtime 标签）；GameStartForm 声明式下拉改由统一模型驱动（同选项同顺序）+ 新增 Code Game 模板卡片区（runtime 徽章、类型/标签、兼容提示、诚实"以此创建"指引——UI 无宿主通道创建 code workspace，不放假提交按钮）；只读 Installation 绝不伪装成源码模板。
- **Guard 测试**：桌面锁步（index 形状/id 排序/entry 无逃逸/digest 形态/能力 vs games 源）；SDK JSON↔TS 面↔games 锁步；UI 目录测试（3 个）。
- **附带修复（`0160fdbd`）**：PR08 的 `playtest_input/playtest_stop` 是会话文件契约的宿主侧参考实现（生产写路径在 MCP 直写面，serve 再独立校验），仅测试调用——Wave 2 检查范围未含桌面 clippy 遗留的 dead_code 告警，以 `cfg_attr(not(test), allow(dead_code))` + 路由注释诚实标注（保留其钉住预算/队列/回执语义的价值）。桌面 clippy 现已干净。
- **检查**：MCP 230（+4）、桌面 lib 581（+1 锁步）、city-sdk 171（含锁步）、UI 140（+3）+ typecheck + vite build、生成器 `--check` 幂等、clippy（MCP+桌面）干净、`git diff --check` 干净。
- **残留（如实）**：cover 图、逐模板 parameters/bindingSlots 推迟（PR13 绑定工作）；Remix 入口是 PR14；声明式条目的 description/genre/tags 暂为 null（SDK 常量尚无这些字段）；运行时不重算 source.digest（锁步靠 guard 测试）。

### 4.15 PR13 实施记录（`553ce1ef`）

- **执行说明**：子代理实施主体后两次撞配额（5 小时窗 + 每周/月上限，后者 2026-12-03 重置），主会话接手收尾（验证 + EOF 空行修复 + 提交）；子代理遗留改动完整保留（+874 行 9 文件，含其未报告的 UI 切片与 uninstall 钉子测试）。
- **两个只读 Resolver 工具**（宿主权威源 = projects.sqlite + `creator_city_layouts_v2` 快照，headless 臂可作答）：`creator_game_binding_propose`——按选定 City revision 解析声明式游戏的槽位需求为排序候选 + 入口候选 + 画布可操作的语义诊断（槽名与原因，绝无裸坐标），proposalId = digest(游戏身份, cityId, cityRevision, entry, bindings)；`creator_game_binding_check`——§7.2 矩阵：revision 未变复用已验证 Mount；City 更新则逐槽复检（ok / needs_repair：锚点缺失/能力丢失/kind 变化）并分类 `migration.kind: reuse|reconfirm|needs_repair|rebind_required`（game digest 变化但 slots 契约完好 = 兼容可复用；槽集漂移 = 需重绑）。
- **建议性 + 结构性强制**：Resolver 不写入、不自动迁移。强制面：① release 冻结本就 pin cityId+revision+layout（旧绑定无法冒充新绑定——已对照代码核实）；② 新增 `mount.bind` revision 闸 `creator_binding_city_moved`（拒绝在过期钉住快照上写入，错误信息给出可执行下一步：对当前 revision 重提案）。
- **卸载保世界对象（§7.2 末行钉子）**：`uninstall_keeps_city_world_objects_intact` 测试证明卸载只删包行与包字节，City 行/revision/作用域布局锚点逐字未动。
- **UI**：挂载编辑器（`mountEditorModel.ts` + GameEditorPanel）展示语义诊断与排序候选。
- **Legacy 边界**：无 City revision 身份的 legacy 布局项目如实报告 current（无迁移语义可套）。
- **检查**：MCP 232（+4：工具注册只读契约、bind 闸错误可执行性、headless 臂、spec 描述锁步）、桌面 592（+6 含卸载钉子）、UI 141（+1）、clippy（MCP+桌面）干净、`git diff --check` 干净。
- **残留（如实）**：多候选地图标注推迟到画布（诊断含排序候选 id）；code-game 安装不走 City Mount（Code Game Manifest 是 capability-based——本 PR 边界如实声明，code-game 绑定属后续工作）；提案不持久化（proposalId 为纯 digest 引用）。

## 5. 待真机验证项（自动化覆盖不到，最终 MVP 验收由用户在桌面构建执行）

- 并行 A/B Preview 双开的真实窗口隔离、Studio 关闭重开后的 Preview 身份恢复（PR01）。
- Tower Defense 纵向闭环十步（规范 §11）与 §11.1 非功能基准首测（PR14 之后）。

### 4.16 PR14 实施记录（`6557a383` 可靠性修复 + `dea20fba` 交付）与阶段收官

**PR14 三条真实创建/Remix 入口（禁止占位）：**
- `creator_project_remix` MCP 工具桥接宿主幂等克隆事务 `creator.project.remix`（headless 臂同答）。
- 新宿主行 `creator.code.project.create` **逐字复用 MCP crate 的 creator_code_project_create**（模板允许清单、路径逃逸闸、PR02 operationId 回执同源——单一写者，无重复实现），三面可答（Studio 在场拦截 / headless / 行表）；桌面本已依赖 agent-vitals-mcp，直接调用。
- UI 真实操作：Code Game 模板卡片"以此创建"按钮（经宿主行），Candidate 面板已接受 Release"Remix 为新项目"（克隆后刷新列表并打开新草稿）；创建自模板后任务链路切到 code-game scope（PR10 合同：workspaceId + 内容摘要 revision）。
- Token 文案核查：修复卡用户可见文案只提轮数与冻结标准，未声称 Token 已限制（PR11 hook 为诚实常量 0）。

**审查遗留逐条回应（2026-11-28 外部审查）：**

| 遗留 | 处理 |
|---|---|
| PR08 holdMs 未实际控制输入时长 | **已修复**（`6557a383`）：holdMs>0 自动零位释放（run 身份核对防串扰、新批次替换旧定时器）、越界整批拒绝、playtest.end 清理定时器；空壳 releasePlaytestInput 的清空语义保留并补齐 |
| MCP 与宿主并发写试玩状态 | **已修复**（同提交）：双侧统一 sqlite BEGIN IMMEDIATE 文件锁（playtest-locks/<previewId>.sqlite）覆盖全部会话读-改-写；capture-request/screenshot 单向流不纳入（最坏多投递一轮，注释说明）；锁序全程 进程内→跨进程 |
| Token 统计恒为 0 | 维持 hook（执行器层未暴露用量），UI 文案已核查不声称限制 |
| 自动修复仅部分执行模式 | 边界已在 §4.13 声明：修复轮仅 code-game push 模式；pull 保持一次性验证 |
| PR13 Code Game Mount 绑定 | 维持边界：code-game 安装走 capability-based 协议（§4.15 残留声明） |
| 真实 Desktop E2E | **待真机验收**（见下） |

**三态区分（诚实收口）：**
- 自动化测试通过：MCP 233（+1 锁语义测试）、桌面 592、UI 141、SDK 87、agent-city typecheck、clippy（MCP+桌面）、`git diff --check`——全绿。
- 代码交付完成：PR01–14 全部提交；E2E 的自动化子集（模板允许清单→workspace 创建→候选 fork/编辑→build/test verdict 链→remix 幂等）在 PR02/09/10/12 的 Rust 测试中覆盖。
- **真实 Desktop 验收（未完成，需用户执行）**：Tower Defense 十步纵向闭环（规范 §11）需在桌面构建上人工执行：模板创建→Agent 修改→构建/测试/修复→预览/自动试玩→确认/发布→安装运行；附 §11.1 非功能基准首测。UI 创建/Remix 按钮的端到端行为（真实 webview 交互）属此列。

**Tower Defense 端到端自动化实证（`b141a447`）**：`tower_defense_template_runs_the_real_build_and_test_chain`——注册模板创建 → 真实 node 构建（tsc/esbuild 编译 TD 源码）密封 buildId → 真实无头 120 ticks 落 verdict 记录；诚实 verdict（executionOk=true / verdict=inconclusive 无场景，发布门仍要求 passed）。十步中 Agent 修改、视觉试玩、确认、发布、安装、运行仍属真机验收。

**真机验收执行清单（Tower Defense 十步，桌面构建上执行，每步记录：实际操作、宿主/MCP 返回、截图或日志路径、偏差）：** ① 识别 TD 为可试玩样例/可编辑模板（ProjectsPage Code Game 卡片）；② "以此创建"按钮 → 独立工作区（记录 workspaceId）；③ 绑定真实 City（PR13 propose→确认→mount.bind）；④ Studio Agent 请求修改炮塔/敌人/规则（code-game scope 任务）；⑤ 构建 + 候选/Preview（Preview ID 隔离）；⑥ 冻结 City Snapshot 确定性测试 + 自动试玩（截图绑定 Candidate）；⑦ 失败时预算内修复轮（≤3）；⑧ 用户查看 Changes/人工试玩/确认发布（PR07 门禁裁决）；⑨ 拒绝不污染基线、中断可恢复；⑩ 安装不覆盖 City 内容、Revision 更新触发绑定迁移检查。

**真机 Desktop 验收台账（2026-11-28，Oh Agent.app 本地构建）**

构建与启动：`build-macos-app.sh` 全链通过（bundled CLI v1.4.0 / authority v33 / arm64；未签名=诊断模式预期）。

| 十步 | 真机结果 |
|---|---|
| ① 识别样例/模板 | ✅ ProjectsPage Code Game 卡片渲染（runtime 徽章/兼容能力/操作指引） |
| ② 以此创建工作区 | ✅ UI→宿主行→MCP→回执+工作区树双确认（gws-00b356d66cf012d5，template=tower-defense） |
| ③ 绑定 City | code-game 走 capability-based 协议（PR13 边界），preview source 传 cityId——真机未单测 |
| ④⑥⑦ Agent 修改/构建/测试 | ✅ 数据面直驱全链（候选 fork→HUD v2+敌速 0.8→sealed build→3 断言 verdict passed→awaiting-review，`candidate-1d4890ef1761f972`/build `ad89102e…`）；Agent 执行器（ACP/Codex）真机走到诚实闸（push 无写权限=PR10 已知边界，生产走 pull） |
| ⑤ 构建+预览 | ✅ UI 构建按钮真机触发 sealed build（`6538dfe4` hello-city 实证）；TD 构建进列表（`276c3270`/`ad89102e`）；预览窗口打开待用户确认 |
| ⑦ 修复轮 | 数据面由 PR11 测试覆盖（轮次/预算/冻结）；真机 ACP 链路走到冻结文案 |
| ⑧ 接受/发布 | ✅ 用户"接受"→CAS commit 回基线（幂等重放+基线前进+源码含 v2 逐字核验） |
| ⑨ 拒绝不污染 | 数据面由 PR09 测试覆盖 |
| ⑩ 安装迁移 | 随安装流程（PR13 迁移检查已交付） |
| 诚实闸 | ✅ 真机两次正确拒绝：空提案（preview_required）、code-game 提案缺 verified buildId |
| PR11 冻结 | ✅ UI 时间线原文"验收标准已冻结（第 1 版）；修复轮只改实现、不改标准" |

**真机验收抓到并修复的缺陷（全部"自动化测试全绿但真机才暴露"的集成缺口）：**

| # | 缺陷 | 提交 |
|---|---|---|
| ① | descriptor localCalls 漏注 4 方法 → UI permission_denied | `d88b9db0` |
| ② | operationId 冒号 × MCP 词表闸 → creator_request_invalid | `257d84e2` |
| ③ | 创建后无进入工作区入口 + 无构建按钮（creator.code.build 宿主行） | `96ab277e` |
| ④ | code-game 会话作用域缺失 → scope_mismatch（hook 忽略旧 sessionId）| `9ed844fd` |
| ⑤ | 创建后 route 未切工作区 → 用户找不到 code 面板 | `6f74a090` |

**验收证据**：`artifacts/acceptance-2026-11-28/`（候选链/commit JSON）；驱动测试 `crates/agent-vitals-mcp/tests/acceptance_candidate_chain.rs`（环境变量门控，幂等）。

**缺陷⑥（真机验收追加，`7bb2d1f1`）**：独立 Preview 的世界来源下拉列出了从未生成布局的 City 草稿（`creator_city_layouts_v2` 空），选中必然 `layout_preparation_failed`。修复：宿主 `creator.city.list` 携带每城 `hasLayout` 权威信号（布局快照表 EXISTS），UI 来源下拉过滤无布局 City（旧宿主缺省 true 兼容）。失败本身是诚实失败（无布局数据不编造规划）。桌面 lib 592、UI 141。

**遗留（收官后修复）**：缺陷④视图错位的架构级修复（code 工作区视图容器 + 会话作用域列）；执行器环境（ZCode CLI 充值/pull 执行器接入）补验完整 Agent 执行链路；code 面板常驻入口；磁盘空间监控（本轮 99% 满导致两次构建失败，已清理 80G debug 缓存）。

**阶段基线冻结**：Wave 1–4（PR01–14）交付后冻结 Creator Studio 改造的架构基线；Living World Engine（W00–W06）、内容独立化（W07）、开放生态（W08）属下一阶段，不进入本计划。后续修复仅走常规 bug 流程，不再扩 PR 计数。

**Wave 4 边界全套检查（2026-11-28，全部通过）**：MCP 233 / 桌面 592 / UI 141 / SDK 87 / agent-city typecheck / clippy（MCP+桌面）/ `git diff --check`。

**PR14 残留（如实）**：code-game scope 会话内保持（跨重启恢复需工作区列表面 + 摘要重绑策略，属下一阶段）；Remix 入口在 Candidate 面板（项目目录卡片上的 Remix 需 release 数据进目录行，推迟）；E2E 真机验收未执行。

### 旧 worktree 复审（2026-11-28，常规缺陷修复）

- 两个 SDK 归档的主体分别已由 `25ba7bb4`、`d9cbc1b9` 纳入开发线。保留当前冻结快照、Runner 预算与 verdict 合同。旧构建及预览脚本仅留档。
- Studio Preview 保留宿主校验的 `targetRefs`、确认回执和分级证据。旧的通用任务 artifact rebase、客户端接地结果直接追加验收证据、把对象身份拼进任务文本的方案仅留档。
- 基于当前实现修复两处现存行为：取消后同步结束 Task 与 Job，提交新版计划清除旧取消及失败信息。对象引用在相同世界版本下也必须匹配当前已就绪的 `previewId`。旧 Codex 工具允许清单与自动审批配置仅留档，受限执行继续走现有 ACP 路径。
- 场景确认真机回归使用本地调试版 Oh Agent.app 与独立数据目录。Pull 提交首次在 Studio 打开时超时。修复后，在线与无头路径都由宿主复核 Preview，证据包含宿主生成的对象变更分类。修复版收到 `sceneObject` 证据时，项目仍为 revision 0 且没有 `regression-box`。桌面显示「完整场景预览已显示」，点击「确认保存」后，MCP 回读确认任务为 `accepted`、项目为 revision 1、碰撞体已落盘。外部创建的任务通过切换再返回对应 Session 加载。浏览器夹具另行验证取消不写入、确认只提交一次。
