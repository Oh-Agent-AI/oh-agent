---
lastUpdated: 2026-12-13
title: Oh Agent 怎么把 Agent 会话日志变成数据？数据管线
description: Oh Agent 找到 Claude Code、Codex、DeepSeek Harness 和 WorkBuddy 的日志，每 5 分钟只解析有变化的文件，把用量事实写进本机 SQLite 数据库。
head:
  - tag: script
    attrs:
      type: application/ld+json
    content: |
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
          {"@type": "ListItem", "position": 1, "name": "Oh Agent", "item": "https://ohagent.ai/"},
          {"@type": "ListItem", "position": 2, "name": "文档", "item": "https://ohagent.ai/docs/zh"},
          {"@type": "ListItem", "position": 3, "name": "数据管线", "item": "https://ohagent.ai/docs/zh/architecture/data-pipeline"}
        ]
      }
---

Oh Agent 的数据管线分四步：**发现**各 Agent 的日志文件，和已导入的记录**对比**，把新事件**解析**成用量事实，再在一个事务里**写入**本机 SQLite 数据库。每 5 分钟同步一次；桌面版还有文件监听，日志一变就能提前触发同步。

## 关键事实

- **数据源**来自同一张注册表，顺序固定：`claude-code` → `codex` → `dsh` → `workbuddy`。
- **只解析有变化的文件**：每个文件的大小和修改时间记在 `source_files` 表里。
- **每条事实都有稳定 ID**：同一个文件重复导入，只会产生被丢弃的重复项，不会重复计数。
- **一个同步批次 = 一个 SQLite 事务**，数据库不会出现写了一半的状态。
- **默认同步间隔** 300 秒。日志变化后约 1.2 秒（持续增长时最长 5 秒），文件监听会唤醒同步；它自己从不写数据库。
- **City 会自动刷新**：每次同步让数据有变化后，City 重新读取自己的数据并重建场景。
- **数据库存计数和锚点，不存对话原文**。原文留在各 Agent 自己的日志里。

<!-- source: crates/agent-vitals-harnesses/src/sources/session_harnesses.rs (SESSION_HARNESSES order); crates/agent-vitals-ingest/src/ingest/sync_service.rs (source_files fingerprint, fact_id exactly-once); sql_sync.rs (one with_immediate_txn); scheduler.rs (tick_period 300 s); watch.rs (watcher only wakes the tick); AGENTS.md policy item 4 -->

## 读哪些目录？

| 来源 | harness id | 读取的文件 |
| --- | --- | --- |
| Claude Code | `claude-code` | `~/.claude/projects/**/*.jsonl` |
| Codex | `codex` | `~/.codex/sessions/**/rollout-*.jsonl` 和 `~/.codex/archived_sessions/**/rollout-*.jsonl` |
| DeepSeek Harness | `dsh` | `$DSH_HOME/sessions/**/session.jsonl`（或 `.jsonl.zstd`）；`DSH_HOME` 默认是 `~/.dsh` |
| WorkBuddy | `workbuddy` | `~/.workbuddy/traces/` 下的 `trace_*.json` |
| 本地 manifest 数据源 | `harness:<slug>` | `harnesses.d/<slug>/manifest.json` 里声明的文件 |

Claude Code、Codex 和 DSH 还可以在设置里添加其他目录。

<!-- source: session_harnesses.rs (usage_source_roots); claude_code/sources/mod.rs; codex/sources/mod.rs; dsh/sources/discovery.rs; crates/agent-vitals-query/src/sessions/discovery.rs (DSH_HOME → ~/.dsh); workbuddy/sources/mod.rs, traces.rs; harness_registry.rs (harnesses.d); source_controls.rs (harness:{slug}) -->

## 一次同步发生了什么？

```mermaid
sequenceDiagram
  participant T as 定时（每 5 分钟）/ 文件监听
  participant S as sync_service
  participant H as 各数据源解析器
  participant DB as agent-vitals.sqlite3
  T->>S: 开始同步
  S->>H: 列出每个已注册数据源的文件（含其他目录）
  S->>DB: 对比 source_files 里的大小和修改时间
  S->>H: 只解析新增或变化的文件
  H-->>S: 用量事实（Token、模型、时间、会话）
  S->>DB: 一个事务写入 sync_runs、source_files、sessions、usage_facts
```

<!-- 说明：mermaid 代码块以高亮源码形式输出，同架构总览页。 -->

1. **发现**：按注册表逐个列出数据源在默认目录和你添加的目录下的文件。
2. **对比**：大小和修改时间都没变的文件直接跳过。指纹丢了最多导致重新解析，重复项会按事实 ID 丢弃。
3. **解析**：解析器把日志行变成用量事实：输入 Token（未缓存、缓存读、缓存写）、输出 Token、模型、时间和会话。
4. **写入**：一个批次的事实、文件指纹和会话行，在一个立即事务里一起提交。
5. **补充**：从 Agent 自己的索引里读会话标题，并对 Claude Code、Codex 和 DSH 评估行为发现。

<!-- source: sync_service.rs (registry loop + custom_sources loop); sql_sync.rs -->

## 有新会话时 Agent City 怎么更新？

Agent 写入日志后几秒，City 会自己刷新。但这还不是 Vite 那样的增量热更新：每次刷新都会重新读取 City 的全部数据，并重建整个城市场景。

```mermaid
flowchart LR
  W["文件监听<br/>(去抖 1.2 秒，最长 5 秒)"] --> S["sync_service<br/>(一个事务)"]
  S --> R{"revision 前进了？"}
  R -- 是 --> E["Invalidated 事件<br/>发给工作台"]
  E --> P["plugin_invalidate"]
  P --> C["City 重新读取<br/>类型化数据集"]
  C --> B["整体重建场景<br/>布局稳定、楼高动画"]
```

1. **监听**：最后一次写入后等 1.2 秒；日志持续增长时最长等 5 秒，然后唤醒同步。5 分钟一次的 tick 兜底。
2. **同步**：新事实在一个事务里提交，数据库 revision 前进。
3. **失效通知**：每个新 revision，桌面应用只发一次 `Invalidated` 事件，同一 revision 重复出现会被吞掉，这一步不靠时间去抖。
4. **通知 City**：工作台调用 `plugin_invalidate`，在 City 的 WebView 里触发 `__AV_PLUGIN_INVALIDATED__`。如果 City 标签页之前被隐藏，切回来时也会收到同样的调用。
5. **重新读取**：City 重新读取自己的类型化数据集：会话列表每次 50 行（最多 4000 个会话）以及整个时间窗的汇总，全部固定在同一个数据修订上。不是只取变化的会话。
6. **重建**：地理信息变了才丢掉旧场景重新构建。上一次的布局会被复用，所以在同一岛屿档位内，已有的楼保持在原来的地块上。重新读取进行中或失败时，屏幕上已有的城市会保留。看过的楼保持原高度，新楼从地面长出来。

- **每次读取只用一个修订**：City 载入过程中如果数据变了（`revision_changed`），会丢掉已读到的页重新开始，最多 5 次，而不是把两个版本拼在一起。宿主已不再提供旧的 `city:v2` 和 `city:v3` 投影。
- **尚未实现**：增量差异（只传变化的会话）和单栋楼的局部更新。见 [Roadmap](/docs/zh/integrations#roadmap--规划中)。

<!-- source: crates/agent-vitals-ingest/src/ingest/watch.rs（DEBOUNCE = 1_200 ms；MAX_DEBOUNCE = 5 s）；apps/desktop/src-tauri/src/lib.rs（InvalidationPublisher：revision 严格前进才发 Invalidated）；apps/desktop/ui-dev/react/src/app/plugins/usePlugin.tsx；apps/desktop/src-tauri/src/plugin_host.rs（plugin_invalidate）；apps/agent-city/ui/src/CityApp.tsx；apps/agent-city/ui/src/engine/CityEngine.ts（displaySnapshot）；engine/cityLayout.ts（档位内刷新不改地图）；data/provider.ts（cityDataProtocol 返回 "typed"）；data/projectionRetry.ts（revision_changed，最多 5 次）；data/typedCitySessionAdapter.ts（PAGE_SIZE = 50） -->

## 会话标题从哪来？

| 来源 | 标题来源 |
| --- | --- |
| Codex | `~/.codex/session_index.jsonl`（`thread_name`） |
| Claude Code | 会话日志里 AI 生成的标题 |
| DSH | `<DSH_HOME>/storages/workspace.json`（工作区标题） |
| WorkBuddy | 暂未接入 |

标题在进入 City 之前会脱敏并截断长度。

<!-- source: session_harnesses.rs (title_index); apps/agent-city/ui/src/cityModel.ts (title_source) -->

## 费用怎么保证诚实？

费用估算和城市是分开的。如果一条请求的服务商或线路无法证实，用量会保留下来，标成**按量估算**（`metered_estimate`）并带 `has_unresolved = true`，绝不悄悄丢掉或算成零。打开某栋楼时，City 才读取该会话的估算费用和状态（估算、订阅、未定价或不可用）；费用不会改变楼高。

<!-- source: AGENTS.md (Billing fallback rule); apps/agent-city/ui/src/data/provider.ts（cost_status load_on_demand；打开时读 session-cost:v1）；apps/agent-city/ui/src/data/sessionCostLabel.ts -->

## 哪些东西永远不存？

- 凭据和 API Key，不会写进 Oh Agent 的任何文件。
- 完整对话。数据库只存来源锚点和简短的脱敏摘录；只有你在本机查看时，才会从原始日志里读全文。
- Agent 删除或轮换了日志时，Oh Agent 会显示“源已过期”，不会编造数据。

<!-- source: AGENTS.md policy items 3 and 4 -->

## 数据目录在哪？

默认是 `~/.agent-vitals/`，也可以用 `AGENT_VITALS_HOME` 指定。数据库文件是里面的 `agent-vitals.sqlite3`。City 种子等插件状态在 `state/plugins/city/state/` 下（种子是 `city-seed-v1.json`），其他目录的列表在 `state/custom-sources.json`。

<!-- source: crates/agent-vitals-runtime-core/src/core/home.rs; crates/agent-vitals-data/src/authority.rs; apps/desktop/src-tauri/src/plugin_state.rs（state_path）；apps/agent-city/ui/src/data/seed.ts（city-seed:v1）；custom_sources.rs -->

**数据保留多久？** 默认 13 个月，可以在设置里改成 1 到 60 个月。City 可以显示 366 天的时间窗，在默认保留期之内。

<!-- source: crates/agent-vitals-runtime-core/src/core/retention.rs (DEFAULT_RETENTION_MONTHS = 13, MIN 1, MAX 60) -->

## 相关

- [架构总览](/docs/zh/architecture/overview)
- [城市模型：会话怎么变成楼](/docs/zh/architecture/city-model)
- [Claude Code 数据来源](/docs/zh/data-sources/claude-code) · [Codex 数据来源](/docs/zh/data-sources/codex)
