---
lastUpdated: 2026-12-13
title: Agent Vitals App SDK：Agent City 和其他插件怎么读取 Vitals 数据
description: Agent City 作为 Oh Agent 桌面应用的官方插件运行，通过 @agent-vitals/app-sdk 的 PluginRequestV1 向宿主请求 grant 里声明过的只读数据（类型化数据集和 harnesses:v1）。目前只加载编译进应用的官方插件。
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
          {"@type": "ListItem", "position": 3, "name": "Agent Vitals 引擎", "item": "https://ohagent.ai/docs/zh/vitals/overview"},
          {"@type": "ListItem", "position": 4, "name": "App SDK", "item": "https://ohagent.ai/docs/zh/vitals/app-sdk"}
        ]
      }
---

Agent City 是构建在 Agent Vitals 引擎上的第一个应用，以插件的形式运行在 Oh Agent 桌面应用里。插件是一个网页前端，在应用窗口内独立的 WebView 里运行，通过 `plugin_request` 调用宿主提供的固定接口。Rust 负责本地数据授权、typed DTO、状态与对象存储；可信 TS adapter 负责 City 投影和游戏规则。目前插件都是官方的、编译进应用里；想加插件要给仓库贡献代码，而不是安装一个包。

## 关键事实

- **注册表**：`apps/desktop/plugins.json`，登记了 Agent City 和 Creator Studio。两者都声明 typed-data 数据集（`typedDataGrants`）和 state/object/event/call grants；City 另有两个给旧版本存档用的、仅用于迁移的数据集。`dataProjections` 里只有 `harnesses:v1`。
- **隔离**：每个插件在同一窗口里的独立 WebView 中运行（浏览器预览里是 iframe），同一时间只有一个插件处于活动状态。
- **权限**：`dataProjections` 和 `typedDataGrants` 列出插件可以读什么，默认什么都不能读。
- **不能碰数据库**：插件拿不到 SQL、文件路径、原始日志，也拿不到不受限的宿主 IPC。
- **共用 SDK**：`packages/agent-vitals-app-sdk/`（`@agent-vitals/app-sdk`）提供协议类型和界面通信。
- **编译进应用**：注册表在构建时嵌入，改了它就要重新构建应用。

<!-- source: apps/desktop/plugins.json; docs/OFFICIAL_PLUGIN_INTEGRATION_GUIDE.md (同窗独立 Webview; 浏览器预览使用 iframe; 不支持用户动态安装第三方包; include_str! 编译嵌入; 当前一次只运行一个活动插件; dataProjections 默认无数据权限) -->
<!-- source: AGENTS.md policy item 6 -->

## SDK 里有什么？

`@agent-vitals/app-sdk`（私有包，版本 `0.0.0`，没有发布到 npm）导出：

| 导出 | 是什么 |
| --- | --- |
| `PluginRequestV1` | `{version: 1, instanceId, requestId, method, payload}`，插件发给宿主的唯一请求信封 |
| `PluginResponseV1` | `{version: 1, requestId, ok, result, error: {code, retryable}}` |
| `PluginState*` 类型 | 每个插件一个有上限的私有 JSON 存储：每份文档最多 32 KiB，按 revision 做乐观写入 |
| `CityUiProjectionV2` | City 适配器在 WebView 里用类型化数据集组装出的结构，仍带 `city:v2` 标签；宿主不提供它 |
| `CityProjectionV3`、`CitySnapshotV3`、`CityWindowV3`、`CitySessionV3`、`CityModuleV3` | 已退役的分页 `city:v3` 投影的类型，仍有导出：快照上下文、半开窗口、带 `asset_ref` 的会话行，以及模块状态（`ready`、`empty`、`unsupported`、`unavailable`、`stale`） |
| `validateCityProjectionV2`、`validateCityProjectionV3` | 运行时校验。City 对自己组装的结构运行 `validateCityProjectionV2`：安全整数、Token 求和、最多 4000 个会话、`sr_` 快照句柄；`validateCityProjectionV3` 校验已退役的分页形态（每页 500 个会话） |
| `createTypedDataClient`、`createTypedObjectClient` | 发起 `typed-data.read` 请求（固定数据集）和 `typed-object.request` 请求（通用对象）的辅助函数 |
| `HarnessPublicIdentityV1`、`HarnessListV1`、`HarnessSessionsV1` | 通用 `harnesses:v1` 的类型 |
| `createHarnessDataClient(instanceId, send)` | 封装 `list`、`sessions` 和一致性 `snapshot` 的辅助函数 |
| `negotiateProjection` | 选出双方都支持的投影版本 |
| `./ui-host` | 给嵌入页面用的工具栏发布、宿主命令、语言和健康信号 |

契约类型由 `docs/schemas/` 里的 JSON Schema 生成（`npm run generate:contracts`），并由 `verify:contracts` 检查。

<!-- source: packages/agent-vitals-app-sdk/package.json; src/plugin-rpc.ts; src/index.ts; src/harness-data.ts; src/negotiation.ts; src/ui-host.ts -->

## Agent City 怎么用它？

1. City provider 通过 SDK 读取 descriptor 授权的通用 typed DTO，由可信 TS adapter 组合成 City UI projection。
2. Rust 校验活动插件实例、dataset grant、字段、查询范围、分页与字节上限，再返回固定 DTO。
3. City seed、收藏、建筑状态与玩法数据分别通过通用 state/object/event/call API 保存；规则和业务 schema 由 TS adapter 负责。
4. 旧版本留下的存档，通过两个仅用于迁移的数据集 `city-legacy-store:v1` 和 `city-asset-crosswalk:v1` 对应到新的会话稳定引用。旧的 `city:v3` 宿主路由已退役。
5. 在浏览器里（官网演示、独立预览），同一个 provider 返回 `source: "fixture"` 的合成数据，从不调用宿主。

<!-- source: apps/agent-city/ui/src/data/provider.ts; apps/agent-city/ui/src/CityApp.tsx; docs/CITY_LOCAL_DATA_PROJECTION.md (MVP 契约) -->

## 插件能读哪些数据接口？

| 投影 | 方法 | 返回什么 | 谁能用 |
| --- | --- | --- | --- |
| `harnesses:v1` | `harnesses.list` | 数据源：不透明 id、显示名、能力 | 声明了它的任何插件 |
| `harnesses:v1` | `harnesses.sessions` | 7/30/90/366 天窗口内每个数据源的会话统计，每个数据源最多 500 个会话，不含摘录和费用 | 声明了它的任何插件 |
| 类型化数据集 | `typed-data.read` | 按插件在 `typedDataGrants` 里授予的固定、带版本的数据集：会话（`harness-sessions:v1` 到 `v5`）、`usage-summary:v1`、`activity-summary:v1`、`model-usage:v1`、`time-coverage:v1`、`finding-summary:v1`、skill 和 workflow 汇总，以及单个会话的详情、摘录和费用。每份授权都固定了允许的字段、时间窗（7/30/90/366 天）以及行数和字节上限 | 声明了对应授权的插件（目前是 City 和 Creator Studio） |
| 通用对象 | `typed-object.request` | 按描述符划定范围的对象、别名和作用域（例如 City 的 `city.asset:v1`） | 声明了对应授权的插件 |
| `plugin.state` | `plugin.state.read/write` | 按 descriptor 授权的版本化状态文档，带 revision/CAS 和大小限制 | 声明了对应 state key 的插件 |

固定 typed-data datasets 和 `plugin.state/object/event/call` 是插件可复用的 Rust 边界。宿主已不再提供 `city:v2` 和 `city:v3`：对任何一个的 `data.read` 调用都以 `projection_unavailable` 结束。玩法数据由游戏自己的 TS adapter 写入通用对象/state 接口。

读取是一致性快照。如果数据在 `harnesses.list` 和 `harnesses.sessions` 之间变了，宿主返回 `revision_changed`，SDK 最多重试三次。

<!-- source: apps/desktop/src-tauri/src/plugin_projections.rs (read_for_plugin：data.read → projection_unavailable)；apps/desktop/src-tauri/src/typed_data.rs；apps/desktop/plugins.json（city 与 creator-studio 的 typedDataGrants、legacyDataGrants、objectGrants）；packages/agent-vitals-app-sdk/src/typed-data.ts、object-data.ts；plugin_host.rs（typed-data.read、typed-object.request、plugin.state.read/write） -->
<!-- source: docs/APP_PLUGIN_HARNESS_DATA_CONTRACT.md (每个来源最多 500 个 session; revision_changed; 最多重试三轮) -->

## 插件还能请宿主做什么？

- **在工作台里打开会话**（`navigationTargets: ["session"]`）。插件发送不透明句柄，由 Rust 解析，只返回 `{opened: true}`。
- **保存文件**（`allowLocalExports: true`）。文件以 blob 下载，由用户在系统保存对话框里选位置。没有网络下载，也不能随意写文件。
- **私有状态键**（`stateKeys`），比如 City 的 `flight-profile:v1`。

<!-- source: docs/CITY_LOCAL_DATA_PROJECTION.md (ui.open-session, allowLocalExports); apps/desktop/plugins.json (stateKeys); apps/desktop/src-tauri/src/plugin_state.rs -->

## 怎么加一个新的官方插件？

完整步骤见仓库里的指南 `docs/OFFICIAL_PLUGIN_INTEGRATION_GUIDE.md`。简单说：

1. 在 `apps/<name>/ui/` 建前端，带 `build` 脚本，依赖 `@agent-vitals/app-sdk`，提交 lockfile。
2. 在 `apps/desktop/plugins.json` 里加一个条目，包括 `id`、`name`、`entry`（`plugins/<Name>.plugin/ui/index.html`）、`commandNamespace`、`source` 和 `dataProjections`。
3. 如果需要 `harnesses:v1` 以外的数据，就需要一个固定的类型化数据集：在自己的条目里加 `typedDataGrants` 授权，再在 `apps/desktop/src-tauri/src/typed_data.rs` 里加数据集处理器，背后是 `crates/agent-vitals-query` 里的查询。目前 `plugin_projections.rs` 里的 `data.read` 没有注册任何投影，所以 `harnesses:v1` 以外的 `dataProjections` 条目会以 `projection_unavailable` 结束。
4. 重新构建桌面应用，因为注册表是编译进去的。

`id` 不能和宿主自带的页签冲突，比如 `overview`、`usage`、`sessions`、`findings`、`trust`、`skills`、`settings`。

<!-- source: docs/OFFICIAL_PLUGIN_INTEGRATION_GUIDE.md §1–§3 ("登记权限不等于实现处理器") -->

## 第三方能发布插件吗？

目前不能。桌面插件宿主只加载 `plugins.json` 里编译进应用的官方界面插件，没有第三方原生插件，也不能动态安装。独立安装或外部安装的应用需要包签名、进程身份、沙盒和按请求的数据授权。仓库里有相关规格（`docs/APP_PACKAGE_SIGNATURE_CONTRACT_V1.md`、`docs/AGENT_VITALS_EXTENSION_ARCHITECTURE_SPEC.md`），但政策文件说明它不保证这些已经实现。目前的产品里没有第三方插件的接入路径。

<!-- source: AGENTS.md policy item 6; AGENTS.md ("this policy does not certify their implementation") -->

## 相关

- [Agent Vitals 引擎总览](/docs/zh/vitals/overview)
- [城市模型](/docs/zh/architecture/city-model)
- [架构总览](/docs/zh/architecture/overview)
- [集成总览](/docs/zh/integrations)
