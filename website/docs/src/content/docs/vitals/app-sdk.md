---
lastUpdated: 2026-12-13
title: "Agent Vitals App SDK: how Agent City and other plugins read Vitals data"
description: Agent City is an official built-in plugin. Plugins run in their own WebView and read only the data they are granted in plugins.json, through the host, never the database.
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
          {"@type": "ListItem", "position": 2, "name": "Docs", "item": "https://ohagent.ai/docs"},
          {"@type": "ListItem", "position": 3, "name": "Agent Vitals engine", "item": "https://ohagent.ai/docs/vitals/overview"},
          {"@type": "ListItem", "position": 4, "name": "App SDK", "item": "https://ohagent.ai/docs/vitals/app-sdk"}
        ]
      }
---

Agent City is the first app built on the Agent Vitals engine, and it runs as a plugin of the Oh Agent desktop app. A plugin is a web frontend that runs in its own WebView inside the app window and calls fixed host interfaces through `plugin_request`. Rust owns local data authorization, typed DTOs, state/object storage, and transport primitives; the trusted TypeScript adapter owns City projections and game rules. Today plugins are official and compiled into the app. You add one by contributing to the repo, not by installing a package.

## Key facts

- **Registry:** `apps/desktop/plugins.json`. Agent City and Creator Studio are registered. Each declares typed-data datasets (`typedDataGrants`) and state/object/event/call grants. City also has two migration-only datasets for saves from older builds. The only entry in `dataProjections` is `harnesses:v1`.
- **Isolation:** each plugin runs in a separate WebView in the same window (an iframe in the browser preview), and only one plugin is active at a time.
- **Permissions:** `dataProjections` and `typedDataGrants` list what a plugin may read. The default is nothing.
- **No database access:** plugins never get SQL, file paths, raw logs or unrestricted host IPC.
- **Shared SDK:** `packages/agent-vitals-app-sdk/` (`@agent-vitals/app-sdk`) holds the protocol types and the UI transport.
- **Compiled in:** the registry is embedded at build time, so changing it means rebuilding the app.

<!-- source: apps/desktop/plugins.json; docs/OFFICIAL_PLUGIN_INTEGRATION_GUIDE.md (同窗独立 Webview; 浏览器预览使用 iframe; 不支持用户动态安装第三方包; include_str! 编译嵌入; 当前一次只运行一个活动插件; dataProjections 默认无数据权限) -->
<!-- source: AGENTS.md policy item 6 ("plugins never access the authority DB or harness logs directly and never receive arbitrary SQL or unrestricted host IPC") -->

## What is in the SDK?

`@agent-vitals/app-sdk` (private, version `0.0.0`, not published to npm) exports:

| Export | What it is |
| --- | --- |
| `PluginRequestV1` | `{version: 1, instanceId, requestId, method, payload}`, the only request envelope from plugin to host |
| `PluginResponseV1` | `{version: 1, requestId, ok, result, error: {code, retryable}}` |
| `PluginState*` types | A bounded private JSON store per plugin: up to 32 KiB per document, with revision-based optimistic writes |
| `CityUiProjectionV2` | The structure City's adapter builds in the WebView from typed datasets, still labelled `city:v2`. The host does not serve it |
| `CityProjectionV3`, `CitySnapshotV3`, `CityWindowV3`, `CitySessionV3`, `CityModuleV3` | Types of the retired paged `city:v3` projection, still exported: snapshot context, half-open window, session rows with `asset_ref`, and module states (`ready`, `empty`, `unsupported`, `unavailable`, `stale`) |
| `validateCityProjectionV2`, `validateCityProjectionV3` | Runtime validators. City runs `validateCityProjectionV2` on the structure it builds: safe integers, token sums, at most 4,000 sessions, `sr_` snapshot handles. `validateCityProjectionV3` checks the retired paged form (500 sessions per page) |
| `createTypedDataClient`, `createTypedObjectClient` | Helpers for `typed-data.read` requests (fixed datasets) and `typed-object.request` requests (generic objects) |
| `HarnessPublicIdentityV1`, `HarnessListV1`, `HarnessSessionsV1` | The generic `harnesses:v1` types |
| `createHarnessDataClient(instanceId, send)` | A helper for `list`, `sessions` and a consistent `snapshot` |
| `negotiateProjection` | Picks a projection version both sides support |
| `./ui-host` | Toolbar publishing, host commands, locale and health signals for the embedded page |

Contract types are generated from JSON Schemas in `docs/schemas/` (`npm run generate:contracts`) and checked by `verify:contracts`.

<!-- source: packages/agent-vitals-app-sdk/package.json ("private": true, "version": "0.0.0", exports "." and "./ui-host", generate:contracts / verify:contracts); src/plugin-rpc.ts (PluginRequestV1, PluginResponseV1, PluginState* "单文档 ≤ 32 KiB，revision 乐观并发"); src/index.ts (dev: export * from "./city-ui-projection.js"); src/city-ui-projection.ts (CityProjectionV3 …, validateCityProjectionV2/V3); src/harness-data.ts; src/negotiation.ts; src/ui-host.ts -->

## How does Agent City use it?

1. City's provider combines descriptor-authorized typed-data DTOs in its trusted TS adapter and maps them into the City scene model.
2. The host validates plugin instance, dataset grants, fields, query bounds and response size before returning local data.
3. Persistent City state and game objects use the generic state/object APIs; City-specific schema interpretation remains in TypeScript.
4. Saves from older builds are matched to the new stable session refs through two migration-only datasets, `city-legacy-store:v1` and `city-asset-crosswalk:v1`. The old `city:v3` host route is retired.
5. In the browser (website demo, standalone preview), the same provider returns a synthetic fixture with `source: "fixture"` and never calls a host.

<!-- source: apps/agent-city/ui/src/data/provider.ts (CityDataProvider; PluginRequestV1/PluginResponseV1 import; fixtureProjection source: "fixture"); apps/agent-city/ui/src/CityApp.tsx (projection → buildCityModel); docs/CITY_LOCAL_DATA_PROJECTION.md (MVP 契约: method "data.read", payload { projection: "city", version: 2, windowDays }) -->

## What data interfaces can a plugin read?

| Projection | Method | What it returns | Who uses it |
| --- | --- | --- | --- |
| `harnesses:v1` | `harnesses.list` | Sources: opaque id, display name, capabilities | Any plugin that declares it |
| `harnesses:v1` | `harnesses.sessions` | Per-source session stats for a 7/30/90/366-day window, at most 500 sessions per source, no excerpts or cost | Any plugin that declares it |
| Typed datasets | `typed-data.read` | Fixed, versioned datasets granted per plugin in `typedDataGrants`: sessions (`harness-sessions:v1` to `v5`), `usage-summary:v1`, `activity-summary:v1`, `model-usage:v1`, `time-coverage:v1`, `finding-summary:v1`, skill and workflow summaries, and per-session detail, excerpts and cost. Each grant fixes the allowed fields, windows (7/30/90/366 days) and row and byte limits | Plugins that declare the grant (City and Creator Studio today) |
| Generic objects | `typed-object.request` | Descriptor-scoped objects, aliases and scopes (for example City's `city.asset:v1`) | Plugins that declare the grant |
| `plugin.state` | `plugin.state.read/write` | Descriptor-scoped versioned state documents with revision/CAS and size limits | Plugins that declare the state key |

Fixed typed-data datasets and `plugin.state/object/event/call` are reusable Rust boundaries for plugins. `city:v2` and `city:v3` are no longer served by the host: a `data.read` call for either ends in `projection_unavailable`. Game state belongs in the game's trusted TS adapter on the generic object/state interfaces.

Reads take a consistent snapshot. If the data changes between `harnesses.list` and `harnesses.sessions`, the host returns `revision_changed` and the SDK retries up to three times.

<!-- source: apps/desktop/src-tauri/src/plugin_projections.rs (data.read → projection_unavailable); apps/desktop/src-tauri/src/typed_data.rs; apps/desktop/src-tauri/src/plugin_state.rs; apps/desktop/plugins.json (city and creator-studio typedDataGrants; legacyDataGrants; objectGrants); packages/agent-vitals-app-sdk/src/typed-data.ts, object-data.ts; apps/desktop/src-tauri/src/plugin_host.rs (typed-data.read, typed-object.request, plugin.state.read/write) -->
<!-- source: docs/APP_PLUGIN_HARNESS_DATA_CONTRACT.md (每个来源最多 500 个 session; 不提供 task excerpts、成本、模型…; revision_changed; createHarnessDataClient … 最多重试三轮) -->

## What else can a plugin ask the host for?

- **Open a session in the workbench** (`navigationTargets: ["session"]`). The plugin sends its opaque handle; Rust resolves it and only returns `{opened: true}`.
- **Save a file** (`allowLocalExports: true`). The file is a blob download, and the user picks the destination in a native save dialog. No network downloads, no arbitrary file writes.
- **Private state keys** (`stateKeys`), for example City's `flight-profile:v1`.

<!-- source: docs/CITY_LOCAL_DATA_PROJECTION.md (ui.open-session, allowLocalExports); apps/desktop/plugins.json (stateKeys: ["flight-profile:v1"]); apps/desktop/src-tauri/src/plugin_state.rs -->

## How do I add a new official plugin?

The repo's guide (`docs/OFFICIAL_PLUGIN_INTEGRATION_GUIDE.md`) covers the full steps. In short:

1. Create the frontend at `apps/<name>/ui/` with a `build` script and a dependency on `@agent-vitals/app-sdk`. Commit the lockfile.
2. Add an entry to `apps/desktop/plugins.json` with `id`, `name`, `entry` (`plugins/<Name>.plugin/ui/index.html`), `commandNamespace`, `source` and `dataProjections`.
3. If it needs data beyond `harnesses:v1`, it needs a fixed typed dataset: a grant under `typedDataGrants` in its entry, plus a dataset handler in `apps/desktop/src-tauri/src/typed_data.rs` backed by a query in `crates/agent-vitals-query`. `data.read` in `plugin_projections.rs` has no registered projections today, so a `dataProjections` entry other than `harnesses:v1` ends in `projection_unavailable`.
4. Rebuild the desktop app. The registry is compiled in.

`id` can't clash with host tabs such as `overview`, `usage`, `sessions`, `findings`, `trust`, `skills` or `settings`.

<!-- source: docs/OFFICIAL_PLUGIN_INTEGRATION_GUIDE.md §1–§3 ("登记权限不等于实现处理器") -->

## Can third parties publish plugins?

Not today. The desktop plugin host loads only the official UI plugins compiled into the app from `plugins.json`. There are no third-party native plugins and no dynamic install. Independent or externally installed apps would need package signing, process identity, sandboxing and per-request data grants. The repo has specs for these (`docs/APP_PACKAGE_SIGNATURE_CONTRACT_V1.md`, `docs/AGENT_VITALS_EXTENSION_ARCHITECTURE_SPEC.md`), but the policy says it doesn't certify their implementation. A third-party plugin path is not available in the current product.

<!-- source: AGENTS.md policy item 6 ("Independent or externally installed applications: retain package verification, platform process identity, sandbox restrictions …"); AGENTS.md ("this policy does not certify their implementation") -->

## Related

- [Agent Vitals engine overview](/docs/vitals/overview)
- [City model](/docs/architecture/city-model)
- [Architecture overview](/docs/architecture/overview)
- [Integrations overview](/docs/integrations)
