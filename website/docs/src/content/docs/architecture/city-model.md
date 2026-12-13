---
lastUpdated: 2026-12-13
title: How does Agent City turn sessions into buildings? The city model
description: Agent City reads up to 4,000 recent sessions, with tokens and models, from fixed typed-data datasets of the Agent Vitals host. Cost loads when you open a building. Height follows total tokens on a log curve, and public buildings open data panels.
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
          {"@type": "ListItem", "position": 3, "name": "City model", "item": "https://ohagent.ai/docs/architecture/city-model"}
        ]
      }
---

Agent City is the game layer on top of Agent Vitals. It reads fixed, permission-scoped typed-data datasets from the host (up to 4,000 of your most recent sessions in the chosen time window, plus whole-window summaries), and a trusted TypeScript adapter inside City combines them. A pure TypeScript model (`cityModel.ts`) maps each session to one building. Then the planner and renderer lay out the island and draw it with three.js. This page covers the data side. For what each building looks like, see [What each building means](/docs/city-guide).

## Key facts

- **Time windows:** 7, 30, 90 or 366 days, rolling and pinned to one data revision. Daily activity is bucketed in your computer's time zone.
- **Session cap:** 4,000 per window. The most recent ones by last activity are kept, then ordered oldest first so the city grows outward.
- **1 session = 1 building.** The render cap is also 4,000, so every loaded session gets its own building.
- **Height = total tokens**: uncached input + cache read + cache write + output.
- **Height curve:** `clamp(0.75 × (log10(tokens) − 1)^2.2, 2.6, 48)`, so about 3.4 units at 1K tokens, 15.8 at 100K and 38.6 at 10M.
- **Island tier:** `ceil(windowSessions / 400)`, from 1 to 10, using the full window count so later pages do not retier the island. Each tier plans `ceil(400 × tier × 1.35)` lots.
- **Districts = sources** (Claude Code, Codex, …), ordered by total tokens.
- **Cost is shown as an estimate, and loads on demand.** List rows carry no cost: their status is `unavailable` with reason `load_on_demand`, and the building card tells you to open details. Opening a building reads `session-cost:v1`. When a session can't be priced in full, City shows the reason instead of a number. Cost never affects height.
- **Data facilities:** some public buildings open data panels (city overview, activity and models, findings, skills).

<!-- source: apps/desktop/plugins.json (city typedDataGrants: windowDays [7,30,90,366]; harness-sessions maxTotalRows 4000); apps/agent-city/ui/src/data/typedCitySessionAdapter.ts (PAGE_SIZE = 50; MAX_SESSIONS = 4_000); crates/agent-vitals-data/src/session_statistics.rs (session_page_for_keys: ORDER BY last DESC; layout_order = ROW_NUMBER by first event ASC) -->
<!-- source: apps/agent-city/ui/src/data/provider.ts (timezone = Intl.DateTimeFormat().resolvedOptions().timeZone passed to activity-summary; cost_status load_on_demand) -->
<!-- source: apps/agent-city/ui/src/cityModel.ts (RENDER_CAP = 4_000; tokensToHeight; harnessIds sorted by tokens desc) -->
<!-- source: apps/agent-city/ui/src/engine/scaleTier.ts (SESSIONS_PER_TIER = 400; MAX_TIER = 10; scaleTierFor; targetParcels) -->
<!-- source: apps/agent-city/ui/src/data/sessionCostLabel.ts (load_on_demand → "Open details for estimate"; estimated → amount; otherwise status reason) -->

## What data does City read?

The host serves fixed, versioned datasets, and a plugin can read only the ones its entry in `plugins.json` grants (`typedDataGrants`). City sends `typed-data.read` requests through `plugin_request`, and a trusted TypeScript adapter (`data/provider.ts`) assembles the answers into the in-memory structure the model uses. That structure still carries the label `city:v2` inside the WebView, but the host no longer serves a `city:v2` projection (see below). City reads sessions 50 at a time, up to 4,000.

| Dataset | What City uses it for |
| --- | --- |
| `harnesses:v1` (`harnesses.list`) | Public source identities: id, display name, capabilities |
| `harness-sessions:v3` | Session rows: an opaque `id`, source, bounded `title` and `title_source`, window and lifetime first/last event times, `window_order`, event count, token split (`input`, `uncached_input`, `cache_read`, `cache_write`, `output`, `total`), `model_ids` |
| `harness-sessions:v4` | A per-session `stable_ref` (`srp_` + 32 hex) |
| `usage-summary:v1` | Totals for the whole window (sessions, usage events, tokens), not just the loaded sessions |
| `activity-summary:v1` | Per-day active sessions, usage rows and tokens, in your time zone, and the busiest day |
| `model-usage:v1` | Model IDs seen in the whole window, plus counts of usage with an unknown model or legacy data |
| `time-coverage:v1` | How many sessions have unknown or mixed timestamps |
| `finding-summary:v1` | Open findings counted per source and severity (not per session) |
| `harness-session-detail:v1`, `session-excerpts:v1`, `session-cost:v1` | One building's details, up to 2 excerpts, and its cost, read when you open it |
| `skill-usage-summary:v1`, `workflow-activity-summary:v1` | The Skills and Workflow data panels, up to 200 rows each |

The adapter's output also has `coverage` (`total`, `returned`, `truncated`, unknown-time counts), `window`, `data_revision` and a `status` of `ready` or `empty`.

- **Session IDs are one-way.** Each is a salted handle (`sr_` + 32 hex), scoped to the plugin. The plugin never sees native session IDs, paths or database keys.
- **Costs are estimates.** When you open a building, `cost_status.state` is `estimated`, `subscription`, `unpriced` or `unavailable`. Mixed currencies and partly priced sessions get no single total.
- **Excerpts are short and filtered.** At most 2 per session, read when you open a building and covering the whole session, not only the window: the first up to 200 characters, a later one up to 120. System wrappers, bare file paths and one-word replies such as "ok" or "继续" are skipped.
- **Reads are consistent.** Every page carries the same window and data revision. If the data changes mid-read (`revision_changed`) or the plugin instance isn't ready yet, City retries up to 5 times with a growing delay. Other errors fail immediately.
- **No fake fallback for real data.** If the host read fails, City shows "unavailable" and keeps a city that was already drawn. The website demo and browser preview, which have no host, use a synthetic fixture and label it as such.

<!-- source: apps/agent-city/ui/src/data/provider.ts (readTypedProjection: sessions, harnesses.list, stable refs, promoteCityTypedWindowValues; validateCityProjectionV2 label "city:v2"; fixture for standalone/preview; fallback: "none") -->
<!-- source: apps/desktop/plugins.json (city typedDataGrants and maxRows: skill-usage-summary:v1 200, workflow-activity-summary:v1 200, session-excerpts:v1 2); packages/agent-vitals-app-sdk/src/typed-data.ts (typed-data.read dataset names) -->
<!-- source: apps/agent-city/ui/src/data/projectionRetry.ts (RETRYABLE: plugin_instance_unavailable, plugin_instance_mismatch, revision_changed; maxAttempts 5); apps/agent-city/ui/src/CityApp.tsx (keeps rendered city on error) -->
<!-- source: crates/agent-vitals-query/src/query/session_ref.rs ("sr_" + hex(HMAC(salt, key)[..16])); crates/agent-vitals-domain/src/domain/enrichment.rs (excerpt limits 200 / 120; make_presentation_excerpt) -->

### What happened to `city:v2` and `city:v3`?

Earlier builds read City through two host projections: `city:v2` (one JSON object) and a paged `city:v3`. On current `dev` the host serves neither. A `data.read` call for `city:v2` or `city:v3` ends in `projection_unavailable`, the City entry in `plugins.json` lists only `harnesses:v1` under `dataProjections`, and the `city:v3` code stays in the query crate only for in-crate regression tests.

What remains of `city:v3` is a one-way migration of old saves. Bookmarks and building overrides made on older builds used a City asset ID (`ca_` + 32 hex). City reads them from two migration-only datasets, `city-legacy-store:v1` and `city-asset-crosswalk:v1`, and maps each old asset ID onto the new session `stable_ref`. From then on City keeps its asset IDs as generic `city.asset:v1` objects in the plugin object store. New code should not use the migration datasets.

<!-- source: apps/desktop/src-tauri/src/plugin_projections.rs (read_for_plugin: "Err(projection_unavailable)"; test "The retired City projection is unavailable even if a stale descriptor still names it"); crates/agent-vitals-query/src/query/mod.rs (city_v3 "no longer dispatched by the desktop host", #[cfg(test)]) -->
<!-- source: apps/desktop/plugins.json (city: dataProjections ["harnesses:v1"], legacyDataGrants city-legacy-store:v1 / city-asset-crosswalk:v1, objectGrants city.asset:v1); apps/agent-city/ui/src/data/provider.ts (cityDataProtocol returns "typed"; readTypedProjectionWithLegacyMigration; resolveCityAssetRefsByStableRef) -->

## Which buildings open data panels?

Public buildings are entry points to data, not extra sessions or game income. Each one maps to a data place in `cityDataPlaces.ts`:

| Data place (`id`) | Building (catalog id) | What it shows | State on dev |
| --- | --- | --- | --- |
| City Hall · Overview (`overview`) | `civic-hall` | Whole-window statistics and loading coverage | Live data |
| Observatory · Activity & models (`activity`) | `observation-tower` | Daily active sessions, usage rows and tokens; model IDs seen | Live data |
| Diagnostics · Findings (`findings`) | `hospital` | Current open backlog and findings new in the window, by source and severity | Loaded on demand (`finding-summary:v1`) |
| Academy · Skills (`skills`) | `school` | Skill invocations with recorded evidence: count, sessions, outcomes, last used | Loaded on demand (`skill-usage-summary:v1`); up to 200 rows |
| Station · Workflow (`workflow`) | `station` | Observed workflow events: counts, sessions, failures, last event time per type | Loaded on demand (`workflow-activity-summary:v1`); up to 200 rows |

If a building doesn't exist yet because the city is small, its panel still opens from the **Data facilities** list in the city summary.

<!-- source: apps/agent-city/ui/src/cityDataPlaces.ts (CITY_DATA_PLACES; cityDataPlaceForDecor); apps/agent-city/ui/src/CityDataFacility.tsx; apps/agent-city/ui/src/data/provider.ts (readCityModule: findings, skills, workflow read from typed datasets); apps/desktop/plugins.json (maxRows 200) -->
<!-- source: docs/CITY_DATA_FACILITIES_PRESENTATION_SPEC.md (§2 table; "当前规模尚未生成该设施"); commits 3405a36, d4479f2 -->

## How is a building computed?

For each session row, `buildCityModel` computes:

| Property | Rule |
| --- | --- |
| `height` | `tokensToHeight(total)` (log curve above). The top ~12 sessions by tokens get ×1.12 as landmarks |
| `seed` | FNV-1a hash of the session ID, so appearance is stable between refreshes |
| `archetype` | Initial form from height and seed: tower, slab, midrise, block or landmark |
| `active` | The session had an event today (local day), the same rule as the menu bar |
| `builtFraction` | 1 for finished sessions; for active ones, tokens ÷ the district's p95, clamped to 0.08–0.92 |
| `busyness` | Recent tokens per hour, which drives crane animation on active sites |
| `startedAt` | First event time, which decides when the building appears during replay |

**Final form follows land value.** `cityModel.ts` only sets the initial archetype. When the city is drawn, `formOf` in `engine/cityParts.ts` ranks lots by land value within each district: the top 25% become towers, the bottom 30% become slabs or blocks (chosen by seed), and the middle keeps the archetype from the model. Landmarks stay landmarks. Height is unchanged, so tokens still decide size.

<!-- source: cityModel.ts (buildCityModel: landmarkThreshold = percentile(1 − 12/n); finalHeight = height × 1.12; hashSeed FNV-1a; archetypeFor; isActiveToday; builtFraction clamp 0.08–0.92; busyness) -->
<!-- source: apps/agent-city/ui/src/engine/cityParts.ts (formOf: district landValue percentile >= 0.75 tower, < 0.3 slab/block by seed < 0.5) -->
<!-- source: apps/agent-city/ui/src/i18n.tsx ("区内地价最高 … 长成玻璃幕墙塔楼"; "形态只随地价变化，楼高仍由 token 决定") -->

## What if there are more than 4,000 sessions?

The host serves at most 4,000 sessions per window (the grant's `maxTotalRows`), most recent first. When the window holds more, City's `coverage.truncated` is true. The model has a fallback for more rows than the render cap: it splits 4,000 building slots among districts by session share, and merges the rest into 2 to 26 low-detail "aggregated blocks" per district. Because the host cap equals the render cap, that path doesn't run with real data today.

<!-- source: cityModel.ts (quotaOf largest-remainder; fillerCount = min(26, max(2, round(overflow/24)))); apps/agent-city/ui/src/data/provider.ts (coverage.total / returned / truncated from the typed session read) -->

## How does replay work?

Each building grows from its first to its last event. The model has no per-event token series, so growth over a session is a linear approximation. During replay, each rise is clamped to 0.9–3.5 wall-clock seconds so short sessions don't flash and long ones don't crawl.

<!-- source: cityModel.ts (builtFractionAt: "token 在会话生命周期内线性累计是可视化近似"; floor (0.9 + seed × 0.6) × pace, cap 3.5 × pace) -->

## How are findings shown?

Findings are only counted per source, so they appear as a district anomaly marker, not on single buildings. The list is partial: an empty list doesn't prove there were no problems. Findings cover Claude Code, Codex and DSH only. For more detail, open the Diagnostics panel (hospital).

<!-- source: cityModel.ts header ("finding 只到 harness 粒度，因此在 harness 区上标记"); provider.ts (coverage.findings_state: "partial"); session_harnesses.rs (findings evaluators: claude-code, codex, dsh; workbuddy None) -->

## Where does the rendering happen?

After the model, City runs a planner (terrain, roads, lots), a layout step (sessions to lots) and a three.js renderer, under `apps/agent-city/ui/src/engine/`. The target is layers L0 (model) → L5 (runtime) where only L4 knows three.js. That design is still a proposal and only partly carried out.

<!-- source: docs/CITY_ARCHITECTURE.md ("状态：提案"; L0–L5 layering); apps/agent-city/ui/src/engine/ (cityPlan.ts, cityLayout.ts, planner/, render/, systems/) -->

## Related

- [What each building means](/docs/city-guide)
- [Architecture overview](/docs/architecture/overview)
- [Data pipeline](/docs/architecture/data-pipeline)
- [Plugins and the data interface](/docs/vitals/app-sdk)
