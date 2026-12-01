# COMM-02 验收状态

日期：2026-12-01  
分支：`feat/studio-tool-driven-executor` → 已合入 `dev`  
集成 merge：`45b4dde0 merge: integrate living world studio task changes`  
最后一次执行器边界修复：`5076ae73 fix(studio): accept tool-driven task requests`

## 一句话结论

**代码已合入 `dev`；COMM-02 的验收未完成。** 不能把本文件当作 COMM-02 完成声明，也不能据此宣称 W06/W00 通过。

## 已合入的能力

| 合同条目 | 代码状态 | 证据（代码/自动测试） |
| --- | --- | --- |
| Tool Grant 数据结构、token 只存 SHA-256 | 已合入 | `creator_task_grants.rs`；8 项 grant 测试 |
| artifact/revision scope、分级读取、当前任务/引用作品 | 已合入 | `authorize_allows_tiered_reads_and_scoped_candidate_writes_only` |
| 候选写 allowlist；commit/publish/install/capture 默认拒绝 | 已合入 | 同上，显式断言 commit/publish/install 均 `permission_denied` |
| TTL、revoke、轮次预算、任务累计预算 | 已合入 | `grant_lifecycle_is_bound_to_token_ttl_and_revocation`、`task_total_budget_spans_revoked_rounds` |
| `executionMode: proposal / tool-driven` | 已合入 | `creator_session.rs` 的 task execute；`5076ae73` 补 Host 边界 |
| ACP 单轮直驱、不解析 JSON Proposal | 已合入 | `creator_agent_executor.rs` |
| Host verified outcome 只信本轮 grant 的 host-observed 证据 | 已合入 | `verified_outcome` + tool-driven 测试 |
| W05 render receipt 写入 task evidence | 已合入 | `creator.task.render_evidence`、receipt 逐字段绑定 |
| W06 City scene candidate 可信确认 | 已合入 | `502fa8bd`；Host 重读自己的 render receipt，agent-side commit 仍拒绝 |
| Studio task panel 工具驱动开关/工具调用列表 | 已合入 | `useStudioTasks.ts`、`StudioTaskPanel.tsx`、session timeline |

## 自动测试：作者提交记录

| 提交 | 记录的检查 |
| --- | --- |
| `da299af4` | `cargo test -p agent-vitals-mcp` 251 + 3；clippy dev+release |
| `63f11f65` | Studio typecheck + tests 158；MCP crate |
| `502fa8bd` | desktop lib 610 + 2 ignored；MCP 254 + 3；clippy |
| `b6af4f8f` | MCP 254 + 3；Studio 159；clippy |
| `5076ae73` | 只改了 Host dispatch row + 边界测试；边界测试在 2026-12-01 独立复跑通过 |

> 这些是历史提交信息里的作者记录。本次只独立复跑了下面列出的子集，不是全量套件。

## 2026-12-01 独立复跑

代码 HEAD：`dev@16209798`（COMM-02 实现与 `8d8457c0` 相同，之后只有文档提交）。

| 命令 | 结果 |
| --- | --- |
| `cargo test -p agent-vitals-mcp --lib creator_task_grants` | **9 passed** |
| `cargo test -p agent-vitals-mcp --lib tool_driven` | **5 passed** |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib task_execute_accepts_tool_driven_field_at_host_boundary` | **1 passed** |
| `cd apps/creator-studio/ui && npm test` | **160 passed** |

未跑：MCP 全量 crate、desktop 全量 lib、clippy、真实 ACP/Desktop E2E。

## 未完成 / 未验证

1. **真实 ACP + Desktop 工具驱动 E2E 未跑。** 验收要求 ACP 用 2–4 个真实工具生成候选预览；当前主要依赖 `FakeExecutor`/单元测试。
2. **跨任务/跨作品/跨项目/过期 grant/拒绝权限/无 MCP 能力降级**只有自动测试覆盖，没有真实执行器证据。
3. **真实 W05 renderer receipt** 未在 Desktop 的 live Three.js 帧循环中验收；W06 确认点击链路未真机走通。
4. **没有独立 PR/review。** 代码通过 `45b4dde0` 集成 merge 进入 `dev`，没有单独 PR 的 review/CI 结论可引用。
5. **合同文档原先写“代码未实现”**，本次已改为“实现已合入 dev，验收进行中”；`COMM-02-E2E-CRUISE-SHIP-SCENARIO.md` 的联合走查仍未运行。
6. **没有正式验收签字**（验收人、设备、HEAD、命令、截图、digest、资源计数）。

## 下一步（按顺序）

1. 补齐 MCP/desktop 全量测试与 clippy（当前只复跑了 COMM-02 相关子集）。
2. 用真实 ACP 执行器跑一次 tool-driven 任务：读取作品、写候选、生成预览；验证拒绝/过期/跨 scope。
3. 在真实 Desktop 中走一遍 W06：候选热更新 → live render receipt → 用户确认 → City commit → 重启恢复。
4. 更新本文件和三份合同的状态；只有真实 E2E 通过后才把 COMM-02 标为完成。
5. 清理旧 worktree/branch 时保留本文件与 merge/commit 记录；不要在验收完成前删除唯一证据。
