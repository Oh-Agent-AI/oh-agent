# RUN-01b 预置安装桥 SPEC

> 版本：v1.0 · 2026-12-06  
> 状态：**实施规格**（按 RUN-01 v1.1 评审确立的队列：RUN-01b → RUN-02）。事实表是对 `dev@7e697a30` 的静态核查。  
> 前置：RUN-01 已实施（`9bbc0df6..7e697a30`）：正式授权链、Runner 命令面、`city.game.install.list` 玩家面、宿主所有权锁。  
> 关联：[RUN-01 SPEC v1.1](CITY_GAME_FORMAL_RUNNER_RUN01_SPEC_2026-12-06.md)、[解耦执行 SPEC](CITY_GAME_DECOUPLING_EXECUTION_SPEC_2026-12-05.md)、[开发指南](DEVELOPMENT.md)。

## 1. 目标与完成定义

首启预置把官方游戏钉进了 `city_preset_games`（gameId → buildId，构建在 CAS），但这条记录**不产生**城市安装行，正式启动链只认 `city_game_installations`——因此预置游戏今天既不出现在玩家的「已安装游戏」面板，也无法正式启动（RUN-01 SPEC v1.0 F-8/G-5）。RUN-01b 把两者接起来：**玩家可以在 City 窗口把预置游戏安装到自己的城市**，之后走与任何安装完全相同的正式启动链。

完成定义：

1. City 面能列出预置目录（含每城的安装状态与钉住构建），能发起安装；安装复用既有 `preview + commit` 管线（同一套幂等回执、兼容性、修订校验），不新建第二套安装语义。
2. 安装后的预置游戏出现在「已安装游戏」面板，走 RUN-01 的原生确认 → 隔离 Runner 链启动。
3. 更新、卸载、替换仍走 Studio 面（`creator.code.install.*`），玩家面不新增这些能力。
4. 全部检查绿；真机步骤（§7）待人工执行。

**已知限制（如实声明）**：四个 Miami 预置包的入口仍是 `*-preview`（RUN-01 F-9），安装成功后 `launchable=false reason=game_entry_preview_only`，直到 RUN-02 换上真实入口。桥的完整价值在 RUN-02 落地时兑现；本任务的验收以目录、安装、安装行正确性为准，不宣称 Miami 游戏可玩。

## 2. 已核事实

| # | 事实 | 位置 |
|---|---|---|
| F-1 | `city_preset_games(game_id PK, build_id, content_digest, pinned_ref, status)`；首启幂等安装已把钉住构建放入 CAS `code-games/builds/<buildId>` | `preset_games.rs:50–54, 181–237` |
| F-2 | `city_game_install::preview(home, {buildId, targetCityId, expectedCityRevision, operationId, …flags=false})` 直接吃 buildId：核验密封构建、读 manifest、校验城市修订与兼容性、写预览行与幂等回执 | `city_game_install.rs:128–165` |
| F-3 | `commit(home, {previewId, operationId})` 完成安装行落库；全新安装不需要 `updateConfirmation`（仅替换已有安装时要求） | `city_game_install.rs:167+` |
| F-4 | 两个函数都是 `pub(crate)` 的 `home` 纯函数，creator 面的 `creator.code.install.preview/commit` 只是 dispatch 行包装 | `city_game_install.rs:128, 249+` |
| F-5 | RUN-01 的 `city.game.install.list` 只列 `city_game_installations`；City 插件 `localCalls` 现有 `city.game.install.list / run.launch / run.read` 等 | `city_game_install.rs player_list`；`plugins.json` |
| F-6 | 打包资源 `builtin-games.json` 与 `preset-games.selection.json` 当前均为空数组（本机未预置任何游戏；`status()` 能看到注册表状态） | `apps/desktop/src-tauri/builtin-game-resources/builtin-games.json`；`apps/desktop/preset-games.selection.json` |
| F-7 | `read_build_manifest(home, buildId)` 只读解析 manifest（RUN-01 引入），可安全用于目录展示 | `creator_code_game.rs` |
| F-8 | manifest 里没有 `preview` 末段入口的 V2 游戏才能过 `installed_run_entry`（`game_entry_preview_only`）；当前六个包全部不满足 | `city_runtime.rs:251–271` |

## 3. 合同

### 3.1 `city.game.preset.list`（新增，City 面调用）

payload：`{}`、`{cityId}`、`{limit}`、`{cityId, limit}`（键集精确匹配；`limit` 1–50 默认 20）。

返回 `{"presets":[…]}`，每行：

```json
{"gameId":"…","displayName":"…","buildId":"…","pinnedRef":"…","contentDigest":"…",
 "presetStatus":"installed","permissions":["…"],
 "entries":[{"id":"…","presentation":["…"]}],
 "cities":[{"cityId":"…","installationId":"…","installedCityRevision":3,"status":"installed"}],
 "installable":true,"reason":null}
```

- 来源 = `city_preset_games` 中 `status='installed'` 的行（F-1）；manifest 只读解析（F-7），失败 → `installable:false reason:game_package_integrity_failed`，字段降级为 gameId/空表。
- `cities` 给出该预置在各城市的安装状态（`city_game_installations` 按 game_id 反查，含已停用行以便展示“已停用”态）。
- `installable:false` 的原因：`game_package_integrity_failed`（manifest 不可读）；预置缺失/停用不出现或按 `presetStatus` 展示。

### 3.2 `city.game.install.preset`（新增，City 面调用）

payload：`{gameId, cityId, expectedCityRevision, operationId}`（精确键集）。

行为（全部复用既有管线，RUN-01b 不写新的安装落库逻辑）：

1. 读预置行：不存在或非 `installed` → `city_game_preset_not_found`（新码）。
2. `preview(home, {buildId: 钉住构建, targetCityId, expectedCityRevision, operationId: "<operationId>-preview", runAfterInstall:false, replaceCurrentView:false, allowOfficialStoryWrites:false})`。该城已装同一 gameId → 走既有 `city_install_existing_game` 路径原样返回错误（更新走 Studio，玩家面不做替换）。
3. `canInstall=false` → 原样返回预览结果（诊断列在 `diagnostics`），不 commit。
4. `commit(home, {previewId, operationId: "<operationId>-commit"})`。
5. 返回 commit 结果（`installationId, cityId, gameId, buildId, cityRevision, status`）。

授权语义：安装动作本身由玩家在面板点击发起（复用既有幂等回执），权限的批准门仍是启动时的原生确认（RUN-01）。**不加第二个安装对话框**；安装可经 Studio `deactivate` 逆转。

### 3.3 `city.game.city.list`（新增，City 面调用，安装目标选择）

主 City 窗口没有 Registry 城市身份（RUN-01 F-11），玩家安装预置游戏时需要选择目标城市。payload：`{}` 或 `{limit}`（`limit` 1–50 默认 20）。返回 `{"cities":[{"cityId","name","revision","archived"}]}`——只读元数据（id/名称/当前修订/归档态），按 `updated_at_ms DESC` 截断；不含文档内容。归档城市照列但面板禁选（`creator_city_already_archived` 是安装的既定失败码）。

### 3.4 面板 UI（`InstalledGamesShelf` 扩展）

面板分两段：「已安装」（现 `city.game.install.list`）与「可安装的官方游戏」（新 `city.game.preset.list`，过滤掉已在当前列表城市安装的行）。可安装行显示 displayName + 「安装」按钮 → `city.game.install.preset` → 成功后刷新两段列表。安装失败显示 Host 原因码文案（复用 `launchBlockers` 模式，新增映射：`city_game_preset_not_found`、`city_install_existing_game`、`city_install_revision_conflict`、`city_game_incompatible` 已有）。

## 4. 实现清单

### Rust（遵循 AGENTS.md：不动既有格式，改后审 diff；判定进可测同步函数）

| 文件 | 改动 |
|---|---|
| `src/preset_games.rs` | `player_catalog(home, payload)`：§3.1 的有界 DTO（复用 `read_build_manifest`、安装行反查） |
| `src/city_game_install.rs` | `install_preset(home, payload)`：§3.2 的 preview→commit 编排（纯函数，可测） |
| `src/creator_projects.rs` | `dispatch_city_runtime` 增加两个分支（键集精确匹配） |
| `src/creator_city_host.rs` | `classify_local_call` 增加两个方法 + 测试 |
| `apps/desktop/plugins.json` | City `localCalls` 增加 `city.game.preset.list`、`city.game.install.preset`（工具栏上限不动） |
| 测试 | preset 目录（含 manifest 损坏降级、跨城安装状态）；install_preset 全链（成功/未预置/已装/修订冲突/不兼容/幂等 operationId）；classify 覆盖 |

### TypeScript

| 文件 | 改动 |
|---|---|
| `src/game/codeGameHost/cityRuntimeCalls.ts` | `listCityGamePresets(cityId?)`、`installCityGamePreset({gameId, cityId, expectedCityRevision, operationId})` |
| `src/game/codeGameHost/launchBlockers.ts` | 新增两个原因码映射 |
| `src/InstalledGamesShelf.tsx` | 两段列表 + 安装动作 + 安装后刷新 |

### 非目标

- 更新/替换/卸载的玩家面（仍走 Studio）；预置自动安装到新建城市（显式安装即用户动作）；打包资源选品（`preset-games.selection.json` 仍空，选品是发布决策不在代码任务内）；Miami 真实入口（RUN-02）。

## 5. 测试计划

Rust：`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib`（沿用 `city_game_install.rs` 测试夹具：`write_build / create_install_city / install`）。

| # | 测试 |
|---|---|
| T-P1 | 预置目录：列出钉住构建与 manifest 展示字段；manifest 被破坏 → `installable:false` 完整性原因；跨城安装状态正确反映 |
| T-P2 | install_preset 成功链：安装行落库（`installation_id/city_revision/status='installed'`）、幂等回执（同 operationId 重放同结果）、预览行终态 |
| T-P3 | 失败路径：未预置 gameId → `city_game_preset_not_found`；已装 → `city_install_existing_game`；修订过期 → `city_install_revision_conflict`；能力缺失 → `canInstall:false` 且不落安装行 |
| T-P4 | classify_local_call 覆盖两个新方法 |
| T-U | TS：`launchBlockers` 新映射；面板可安装段渲染与安装动作（组件逻辑抽纯函数可测处） |

TS 检查：typecheck、新 node 测试、`verify:game-runtime-host` 回归、GR-01（新代码无游戏名标识符）。

## 6. 提交序列

| # | 提交 | 内容 |
|---|---|---|
| P-1 | `docs(city-game): add the RUN-01b preset bridge spec` | 本文档 |
| P-2 | `feat(city-game): expose the preset catalog on the City player face` | §4 Rust + T-P1/T-P3/T-P4 |
| P-3 | `feat(city-game): let players install preset games from the City panel` | §4 TS + T-U |

全部绿后随下一批一起 push（不单独推送）。

## 7. 真机验收（并入 RUN-01 runbook）

前置：打包资源含至少一个预置游戏（`preset-games.selection.json` 选品 + `builtin-games.json` 注册；本机当前为空 → 用 `city_preset_games` 手工注入一行钉住构建做演练，或先走 Studio 安装夹具构建到城）。

| # | 操作 | 预期 |
|---|---|---|
| B1 | 打开「已安装游戏」面板 | 「可安装的官方游戏」段列出预置行 |
| B2 | 点「安装」 | 安装成功后行移入「已安装」段 |
| B3 | 对已装游戏再装 | `city_install_existing_game` 文案 |
| B4 | 安装后启动（Miami 包预期 `game_entry_preview_only`；夹具包可真启动） | 与 RUN-01 A3 一致 |

## 8. 决策点

| # | 决策 | 建议 |
|---|---|---|
| Q-1 | 安装是否要原生确认对话框 | 不加：安装动作即用户点击、可逆转，权限门在启动（本 SPEC §3.2） |
| Q-2 | 是否自动安装到新建城市 | 不做：显式安装即授权；自动安装留作后续产品决策 |
| Q-3 | `city.game.install.preset` 的 operationId 由谁生成 | City webview 生成（幂等回执键），与 creator 面一致 |
| Q-4 | 面板如何获得安装目标城市 | 新增 `city.game.city.list` 只读元数据面（§3.3）；不做"自动装到所有城" |
