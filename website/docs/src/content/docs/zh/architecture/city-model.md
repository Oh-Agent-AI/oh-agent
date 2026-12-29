---
lastUpdated: 2026-12-13
title: Agent City 怎么把会话变成楼？城市模型
description: Agent City 从 Agent Vitals 宿主的固定类型化数据集读取最近最多 4000 个会话，包括 Token 和模型；费用在打开楼时按需加载。楼高按总 Token 取对数计算，公共建筑可以打开数据面板。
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
          {"@type": "ListItem", "position": 3, "name": "城市模型", "item": "https://ohagent.ai/docs/zh/architecture/city-model"}
        ]
      }
---

Agent City 是建在 Agent Vitals 之上的游戏层。它向宿主读取固定的、按权限授予的类型化数据集（所选时间窗内你最近的最多 4000 个会话，加上整个时间窗的汇总），再由 City 内部受信任的 TypeScript 适配器组合起来。纯 TypeScript 的模型（`cityModel.ts`）把每个会话映射成一栋楼，再由规划器和渲染器排布岛屿、用 three.js 画出来。本页讲数据这一侧；每栋楼长什么样，见[城市里每栋楼代表什么](/docs/zh/city-guide)。

## 关键事实

- **时间窗**：7、30、90 或 366 天，滚动计算，并固定在同一个数据修订上。每日活动按你电脑的时区分桶。
- **会话上限**：每个时间窗 4000 个。按最后活动时间保留最近的，再按开始时间从早到晚排，城市因此由内向外生长。
- **1 个会话 = 1 栋楼**。渲染上限同样是 4000，所以载入的每个会话都有自己的楼。
- **楼高 = 总 Token**：未缓存输入 + 缓存读 + 缓存写 + 输出。
- **楼高公式**：`clamp(0.75 × (log10(tokens) − 1)^2.2, 2.6, 48)`。1K Token 约 3.4，100K 约 15.8，10M 约 38.6（场景单位）。
- **岛屿档位**：`ceil(窗口会话数 / 400)`，1 到 10 档，按全窗数量规划，后续分页不会换档重排；每档规划 `ceil(400 × 档位 × 1.35)` 块地。
- **城区 = 数据源**（Claude Code、Codex……），按总 Token 排序。
- **费用以估算显示，且按需加载**。列表行不带费用：状态是 `unavailable`、原因 `load_on_demand`，楼卡提示打开详情查看估价；打开某栋楼时才读取 `session-cost:v1`。无法完整计价时，City 显示原因而不是数字。费用不影响楼高。
- **数据设施**：部分公共建筑可以打开数据面板（城市总览、活动与模型、Findings、Skills）。

<!-- source: apps/desktop/plugins.json（city 的 typedDataGrants：windowDays [7,30,90,366]；harness-sessions maxTotalRows 4000）；apps/agent-city/ui/src/data/typedCitySessionAdapter.ts（PAGE_SIZE = 50；MAX_SESSIONS = 4_000）；crates/agent-vitals-data/src/session_statistics.rs（按最后事件倒序取页；layout_order 按首个事件升序）；apps/agent-city/ui/src/data/provider.ts（时区取 Intl 解析结果；cost_status load_on_demand）；data/sessionCostLabel.ts -->

## City 读取哪些数据？

宿主提供固定、带版本的数据集，插件只能读它在 `plugins.json` 里被授予（`typedDataGrants`）的那些。City 通过 `plugin_request` 发 `typed-data.read` 请求，再由受信任的 TypeScript 适配器（`data/provider.ts`）把返回内容组装成模型使用的内存结构。这个结构在 WebView 里仍带 `city:v2` 的标签，但宿主已经不再提供 `city:v2` 投影（见下文）。City 每次读 50 个会话，最多 4000 个。

| 数据集 | City 用它做什么 |
| --- | --- |
| `harnesses:v1`（`harnesses.list`） | 数据源的公开身份：id、显示名、能力 |
| `harness-sessions:v3` | 会话行：不透明的 `id`、数据源、截断后的 `title` 和 `title_source`、窗口内和整个会话的首末事件时间、`window_order`、事件数、Token 拆分（`input`、`uncached_input`、`cache_read`、`cache_write`、`output`、`total`）、`model_ids` |
| `harness-sessions:v4` | 每个会话的 `stable_ref`（`srp_` + 32 位十六进制） |
| `usage-summary:v1` | 整个时间窗的合计（会话数、用量事件数、Token），不只是已载入的会话 |
| `activity-summary:v1` | 按你的时区统计的每日活跃会话、用量行数和 Token，以及最忙的一天 |
| `model-usage:v1` | 整个时间窗里出现的模型 ID，以及模型未知或旧数据的用量计数 |
| `time-coverage:v1` | 时间戳未知或混合的会话数 |
| `finding-summary:v1` | 按数据源和严重度统计的未关闭行为发现（不细到单个会话） |
| `harness-session-detail:v1`、`session-excerpts:v1`、`session-cost:v1` | 打开某栋楼时读取：详情、最多 2 条摘录和费用 |
| `skill-usage-summary:v1`、`workflow-activity-summary:v1` | Skills 和 Workflow 数据面板，各最多 200 行 |

适配器的输出还带 `coverage`（`total`、`returned`、`truncated`、时间未知的计数）、`window`、`data_revision`，以及取值为 `ready` 或 `empty` 的 `status`。

- **会话 ID 不可反推**：每个都是加盐的单向句柄（`sr_` + 32 位十六进制），作用域是该插件。插件拿不到原生会话 ID、路径或数据库主键。
- **费用是估算**：打开一栋楼时，`cost_status.state` 取值为 `estimated`、`subscription`、`unpriced` 或 `unavailable`。多币种或只部分定价的会话不给单一总价。
- **摘录很短，且经过过滤**：每个会话最多 2 条，打开某栋楼时才读取，范围是整个会话而不只是时间窗：第一条最多 200 字符，后续一条最多 120 字符。系统包装内容、单独的文件路径和“ok”“继续”这类一词回复会被跳过。
- **读取是一致的**：每一页都带同一个时间窗和数据修订。读取中途数据变了（`revision_changed`）或插件实例还没就绪时，City 以递增的延迟最多重试 5 次；其他错误立即失败。
- **真实数据不会用假数据顶替**：宿主读取失败时，City 显示“不可用”，并保留已经画出来的城市。没有宿主的网站演示和浏览器预览使用合成 fixture，并明确标注。

<!-- source: apps/agent-city/ui/src/data/provider.ts（readTypedProjection；validateCityProjectionV2 标签 "city:v2"；standalone/预览用 fixture；fallback: "none"）；apps/desktop/plugins.json（city 的 typedDataGrants 和 maxRows）；packages/agent-vitals-app-sdk/src/typed-data.ts；data/projectionRetry.ts（最多 5 次）；CityApp.tsx；crates/agent-vitals-query/src/query/session_ref.rs；crates/agent-vitals-domain/src/domain/enrichment.rs（摘录 200 / 120） -->

### `city:v2` 和 `city:v3` 后来怎么了？

早期版本通过两个宿主投影读取 City：`city:v2`（一个 JSON 对象）和分页的 `city:v3`。当前 `dev` 上宿主两个都不再提供：对 `city:v2` 或 `city:v3` 的 `data.read` 调用会以 `projection_unavailable` 结束，`plugins.json` 里 City 的 `dataProjections` 只剩 `harnesses:v1`，`city:v3` 的代码只留在查询 crate 里供 crate 内回归测试使用。

`city:v3` 剩下的是一条旧存档的单向迁移。旧版本里的书签和楼体覆盖用的是 City 资产 ID（`ca_` + 32 位十六进制）。City 通过两个仅用于迁移的数据集 `city-legacy-store:v1` 和 `city-asset-crosswalk:v1` 读取它们，把每个旧资产 ID 对应到新的会话 `stable_ref`。之后 City 把资产 ID 作为通用的 `city.asset:v1` 对象保存在插件对象存储里。新代码不应再使用这些迁移数据集。

<!-- source: apps/desktop/src-tauri/src/plugin_projections.rs（read_for_plugin 返回 projection_unavailable）；crates/agent-vitals-query/src/query/mod.rs（city_v3 "no longer dispatched by the desktop host"，仅 #[cfg(test)]）；apps/desktop/plugins.json（dataProjections、legacyDataGrants、objectGrants）；provider.ts（cityDataProtocol 返回 "typed"；readTypedProjectionWithLegacyMigration） -->

## 哪些建筑能打开数据面板？

公共建筑是数据入口，不是额外的会话，也不是游戏收入。每座建筑对应 `cityDataPlaces.ts` 里的一个数据设施：

| 数据设施（`id`） | 建筑（catalog id） | 显示什么 | dev 上的状态 |
| --- | --- | --- | --- |
| 市政厅 · 城市总览（`overview`） | `civic-hall` | 整个时间窗的统计和载入覆盖情况 | 真实数据 |
| 城市观测站 · 活动与模型（`activity`） | `observation-tower` | 每日活跃会话、用量行数和 Token；出现过的模型 ID | 真实数据 |
| 诊断中心 · Findings（`findings`） | `hospital` | 当前未关闭的积压和窗口内新增，按数据源和严重度 | 按需读取（`finding-summary:v1`） |
| 技能学院 · Skills（`skills`） | `school` | 有调用证据的 skill：次数、会话数、结果、最近使用时间 | 按需读取（`skill-usage-summary:v1`），最多 200 行 |
| 调度站 · Workflow（`workflow`） | `station` | 已观测的工作流事件：按类型统计次数、会话数、失败数和最近事件时间 | 按需读取（`workflow-activity-summary:v1`），最多 200 行 |

城市规模小、某座建筑还没生成时，也可以从城市摘要里的“数据设施”目录打开对应面板。

<!-- source: apps/agent-city/ui/src/cityDataPlaces.ts；CityDataFacility.tsx；provider.ts（readCityModule）；plugins.json（maxRows 200）；docs/CITY_DATA_FACILITIES_PRESENTATION_SPEC.md；commits 3405a36、d4479f2 -->

## 一栋楼怎么算出来？

`buildCityModel` 对每个会话计算：

| 属性 | 规则 |
| --- | --- |
| `height` | `tokensToHeight(total)`（见上面的公式）。Token 最多的约 12 个会话作为地标，再乘 1.12 |
| `seed` | 会话 ID 的 FNV-1a 哈希，刷新后外观不变 |
| `archetype` | 按高度和 seed 定的初始形态：塔楼、板楼、中层、街坊楼或地标 |
| `active` | 今天（本机本地日）有过事件，和菜单栏同一口径 |
| `builtFraction` | 已结束的会话为 1；进行中的会话 = Token ÷ 本区 p95，限制在 0.08–0.92 |
| `busyness` | 近期每小时 Token 量，驱动工地吊车的节奏 |
| `startedAt` | 第一条事件的时间，决定回放时楼什么时候出现 |

**最终形态跟随地价**：`cityModel.ts` 只定初始形态。画城市时，`engine/cityParts.ts` 里的 `formOf` 在每个城区内按地价给地块排名：前 25% 长成塔楼，后 30% 长成板楼或街坊楼（由 seed 决定），中间保留模型给的形态；地标始终是地标。楼高不变，所以仍由 Token 决定大小。

<!-- source: cityModel.ts (buildCityModel); apps/agent-city/ui/src/engine/cityParts.ts（formOf：区内地价百分位 >= 0.75 塔楼，< 0.3 板楼/街坊楼）；apps/agent-city/ui/src/i18n.tsx (地价 strings) -->

## 超过 4000 个会话怎么办？

宿主每个时间窗最多提供 4000 个会话（授权里的 `maxTotalRows`），按最近优先；多于这个数时，City 的 `coverage.truncated` 为 true。模型本身也能处理多于渲染上限的情况：按各城区会话占比分配 4000 个楼位，多出来的每个城区合并成 2 到 26 栋低细节的“聚合楼群”。由于宿主上限等于渲染上限，目前真实数据走不到这条分支。

<!-- source: cityModel.ts (quotaOf largest-remainder; fillerCount); provider.ts (coverage.total / returned / truncated) -->

## 回放怎么实现？

每栋楼从第一条事件长到最后一条事件。模型没有逐事件的 Token 序列，所以会话内的生长是线性近似。回放时，每栋楼的升起时长被限制在 0.9–3.5 秒（墙钟时间），短会话不会一闪而过，长会话也不会一直慢慢爬。

<!-- source: cityModel.ts (builtFractionAt) -->

## 行为发现怎么显示？

行为发现只按数据源统计，所以显示为城区异常标记，而不是落到某一栋楼上。这份列表是不完整的：列表为空不能证明没有问题。目前只覆盖 Claude Code、Codex 和 DSH。更多细节可以打开诊断中心（医院）的面板。

<!-- source: cityModel.ts header; provider.ts (coverage.findings_state: "partial"); session_harnesses.rs (findings 评估：claude-code、codex、dsh；workbuddy 无) -->

## 渲染在哪里做？

模型之后，City 依次运行规划器（地形、道路、地块）、布局（会话分配到地块）和 three.js 渲染器，代码在 `apps/agent-city/ui/src/engine/`。目标架构是 L0（模型）到 L5（运行时）分层，只有 L4 认识 three.js。这套设计目前还是提案，只落地了一部分。

<!-- source: docs/CITY_ARCHITECTURE.md ("状态：提案"); apps/agent-city/ui/src/engine/ -->

## 相关

- [城市里每栋楼代表什么](/docs/zh/city-guide)
- [架构总览](/docs/zh/architecture/overview)
- [数据管线](/docs/zh/architecture/data-pipeline)
- [App SDK：插件怎么读 Vitals 数据](/docs/zh/vitals/app-sdk)
