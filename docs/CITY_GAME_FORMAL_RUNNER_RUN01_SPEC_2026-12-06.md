# City Game 正式隔离 Runner（RUN-01）实施 SPEC

> 版本：v1.1 · 2026-12-06（v1.0 草案经评审后修订并实施）  
> 状态：**RUN-01.0–01.3 已实施提交，真机验收（RUN-01.4）待执行。** 下文“已核事实”是对 `dev@1122e4ba` 的静态代码核查；实施结果与检查记录见 §11.4，未执行项见 §11.5。  
> 基线：`dev@1122e4ba`。实施提交：CI-1 `9bbc0df6`、R-1 `b1657c32`、R-2 `6e018efd`、导航守卫 `a894f85d`、U-1 `7729a5f1`、U-2 `69083f7d`。  
> v1.1 修订（评审合同）：保留孤儿回收、City 实例退休与资源释放；新增进程所有权锁（P0-1，§5.2 步 3a）、claim 握手 60 s 超时与 Host 主导清扫（P0-2，§5.3/§8.2）、启动前权限支持检查（P1-5，§5.2 步 3b）、Runner 窗口导航边界（P0-3，§5.6）；明确本窗口不构成完整第三方代码沙箱；RUN-02 前必须让 Runner 消费同一 City revision 的已提交世界快照与 Scene Overlay（P0-4，§13）；验收夹具必须是持续运行、响应输入、读取世界、可主动退出的非 preview V2 游戏（P1-6，§10.2）。  
> 关联：[解耦执行 SPEC](CITY_GAME_DECOUPLING_EXECUTION_SPEC_2026-12-05.md)、[桌面验收记录](CITY_GAME_DESKTOP_ACCEPTANCE_2026-12-05.md)、[数据处理策略](DATA_HANDLING_POLICY.md)、[开发指南](DEVELOPMENT.md)。  
> 范围：RUN-01 把 PR-08 已就绪的授权链接成生产调用链（玩家入口 → 原生确认 → 冻结字节 → 隔离 Runner → 释放）。RUN-02（Flight 真实玩法）在本文只写与 RUN-01 的接口约定，玩法设计另立 SPEC。

## 1. 目标与完成定义

玩家在 City 窗口看到“已安装到某座 City 的游戏”，点启动，看到原生权限确认；游戏在独立窗口里用**准备阶段冻结的字节**运行。City 被编辑、安装被停用或卸载、Run 超时、窗口关闭，运行都立即停止并释放。任何 webview 都不能凭自报身份拿到字节或跳过确认。

RUN-01 完成需同时满足：

1. 生产调用链存在且有测试：`prepare_installed_run → confirm_in_city → activate → take_grant / read_chunk → stop / Drop` 在非测试代码中只有 §6 规定的调用方。
2. §8.1 的授权不变量在接线后仍成立，并有新增测试锁定。
3. Runner 窗口只能调用一个窄命令面；主 City webview 读不到字节；审批文本与决定只来自 Host。
4. 至少一个非 preview 入口的 V2 游戏在真机上走完“启动 → 运行 → 退出 → 释放”，留截图与回执（§10）。
5. Preview 路径行为不变：既有测试通过，真机回归通过。

“构建成功”“窗口打开”“Run 行变成 active”都不等于可玩。

## 2. 已核事实与缺口

### 2.1 事实表

| # | 事实 | 位置 |
|---|---|---|
| F-1 | 授权链四步齐备：`prepare_installed_run(home, city_instance, payload, now)`、`PreparedInstalledRun::confirm_in_city(webview)`（rfd Yes/No，父窗口是 label 等于 `city_instance` 的 webview）、`ApprovedInstalledRun::activate`、`ActivatedInstalledRun::{take_grant, read_chunk, stop}`，`Drop` 兜底 stop | `city_runtime.rs:273–460` |
| F-2 | 非测试代码对上述 API 的调用为**零**。`read_run_bytes` 是显式 stub，恒返回 `game_run_authorization_required`，注释写明须先有“authorized, isolated runner” | `city_runtime.rs:455–464`；调用点只在 `city_game_install.rs:522–546`、`preset_games.rs:476–605` 的测试里 |
| F-3 | launch payload 为 `{installationId, cityId, expectedCityRevision, entry, presentation}`；只认 `city_game_installations` 中 `status='installed'` 的行；City 须是 `creator_cities` 的现行 revision | `city_runtime.rs:464–491` |
| F-4 | 入口绑定：manifest 须为 schemaVersion 2；入口 id 末段为 `preview`（忽略大小写），或与 preview 入口共用 export，即 `game_entry_preview_only` | `city_runtime.rs:251–271` |
| F-5 | grant 为 `{installationId, runId, playerScope, grantedPermissions, status:"active"}`；`take_grant` 一次性；`read_chunk` 每次调用重查 DB 绑定；字节来自 prepare 时载入内存的 `SealedBuild` | `city_runtime.rs:306–352, 407–422` |
| F-6 | 时限：准备 30 s（`INSTALLED_RUN_PREPARE_TTL_MS`，**含对话框停留时间**），Run 30 min（`RUN_TTL_MS`）。`active_slot = city_instance_id` 且 UNIQUE，每个 City 实例同时至多一个 Run | `city_runtime.rs:7, 232, 533–536` |
| F-7 | `read_run` 在同一事务内把绑定失效的 active Run 落为 stopped 并清空 slot | `city_runtime.rs:428–453` |
| F-8 | 首启预置只写 `city_preset_games`（gameId → 钉住的 build），**不写** `city_game_installations`。打包侧 `builtin-games.json` 与 `preset-games.selection.json` 目前都是空的 | `preset_games.rs:181–237`；`apps/desktop/src-tauri/builtin-game-resources/builtin-games.json`；`apps/desktop/preset-games.selection.json` |
| F-9 | 六个游戏包里，四个 Miami 包是 V2 但唯一入口是 `*-preview`（F-4 拒绝）；hello-city 与 tower-defense 是 V1（F-4 拒绝）。**当前没有任何包能被正式启动** | `games/*/game.manifest.json` |
| F-10 | City 插件 `localCalls` 含 `city.game.run.start/stop`，不含 `city.game.run.read` 与 `city.game.run.bytes`，也没有安装列表方法。安装只经 Studio/MCP 面 `creator.code.install.preview/commit` | `apps/desktop/plugins.json`；`creator_projects.rs:2205–2208, 2365–2426` |
| F-11 | 主 City 窗口没有 City Registry 身份：UI 中不存在主窗口的 `cityId`。`city.game.run.start` 的调用方只有 Story 面板与 Preview | `CityStoryPanel.tsx`、`codeGamePreviewV2.ts`、`cityRuntimeCalls.ts` |
| F-12 | 主 City 工具栏现有 11 个工具，等于 `maxToolbarItems: 11`；超限时整次发布被拒（`plugin_toolbar_invalid`） | `CityApp.tsx:1053–1071`；`plugins.json`；`plugin_host.rs:1601` |
| F-13 | Preview 窗口模板：label `code-preview-<previewId>`、`incognito(true)`、关闭后台节流、初始化脚本注入 `__AV_CODE_PREVIEW_ID__ / __AV_PLUGIN_INSTANCE__ / __AV_CODE_PREVIEW_BOOT__`、页面 `plugins/AgentCity.plugin/ui/preview.html`。命令面 `code_game_preview_request` 做 label↔previewId 配对，再加 command / method / type 三层 allowlist | `code_preview_window.rs` |
| F-14 | UI 传输层：`invokeHost` 在设置了 `__AV_CODE_PREVIEW_ID__` 的窗口把一切调用改道到 `code_game_preview_request`，否则走 `plugin_request` | `packages/agent-vitals-app-sdk/src/ui-host.ts:46–60` |
| F-15 | 应用命令闸门只显式约束 `plugin-` 前缀的 webview（只许 `plugin_message`、`plugin_request`）；`capabilities/default.json` 只覆盖 `workbench` | `lib.rs:6061–6070` |
| F-16 | SDK 侧 `storage.game` 只有类型声明（`ctx.storage?`），`CodeGameHostV2` 没有存储接线，游戏包也没有使用；Preview 命令面不含 `plugin.storage.game.*` | `packages/city-game-sdk/src/api/v2.ts:143`；`code_preview_window.rs:74–83` |
| F-17 | City 实例销毁时只调用 `finalize_retired_city_runs`，没有“关闭该实例的运行窗口”的步骤。两个调用点都有 `AppHandle` 在作用域内 | `plugin_host.rs:1294, 1496, 1504–1512` |
| F-18 | `PluginHost` 是 `#[derive(Default)]`，实例 label 为 `plugin-city-<generation>`，每个进程都从 `plugin-city-1` 开始。除 TTL 到期外，没有任何路径回收残留的 active Run 行 | `plugin_host.rs:8–9, 1298–1299`；`city_runtime.rs:64–68` |
| F-19 | 停用或卸载安装时，在同一事务内把该安装的 active Run 落为 stopped | `city_game_install.rs:239–244` |
| F-20 | 实例有在途请求时（`in_flight > 0`），`refresh_fault` 对该实例整体不判故障 | `plugin_host.rs:584–600` |

### 2.2 由事实得到的缺口

| 缺口 | 结论 |
|---|---|
| G-1 没有启动主体 | `confirm_in_city` 要求一个 label 等于 `city_instance` 的存活 webview。F-11 说明主窗口不是 Registry 城市，但它仍是唯一的“已认证 City webview”（§4、D-1） |
| G-2 没有玩家入口 | F-10：City 窗口既列不出安装，也读不到 Run 状态。F-12：加入口必须同时动 `maxToolbarItems` |
| G-3 没有字节通道的生产调用方 | F-2：stub 仍在 City 面上。Runner 需要自己的命令面调用 `read_chunk` |
| G-4 没有可启动的内容 | F-9：仓库内所有包都被 F-4 拒绝。RUN-01 验收需要一个非 preview 入口的夹具游戏（§10.2） |
| G-5 预置与安装是两套记录 | F-8：预置游戏永远拿不到 `city_game_installations` 行，因此即使有了真实入口也启动不了（D-2、RUN-01b） |
| G-6 Runner 窗口的命令面没有闸门 | F-15：承载游戏代码的新窗口若不显式加闸，按代码阅读可调用所有已注册应用命令（待运行验证，§10 A9） |
| G-7 声明了却不存在的权限 | F-16：审批对话框会列出 `storage.game`，但 SDK 不提供任何存储实现 |
| G-8 崩溃残留会占住 slot | F-6 + F-18：App 被强杀时留下的 active Run 行，与重启后的同名 City 实例撞 `active_slot`，最长 30 min 内正式启动恒得 `game_activity_busy`。已安装 Run 的字节只存在于进程内存，残留行不可能再有人服务（§5.2 步 3、D-9） |

## 3. 非目标

- 不在主 City webview 内渲染 `overlay` 入口；RUN-01 只启动 `exclusive`（D-3）。
- 不新增“预置游戏 → 城市安装行”的桥（RUN-01b）。
- 不接 Story 写入、Story Run 绑定，也不改 `prepare_installed_run` 的 payload。
- 不做 `storage.game` 的 SDK 接线。
- 不改 City 模型，不给主 City 窗口造 Registry 身份。
- 不做“同安装同权限的会话内免重复确认”；每次启动都确认。
- 不收窄 `city.game.run.start`：Story 面板仍依赖它。
- 不改 Preview 的授权语义。Preview 窗口的命令闸门是否同批收紧见 D-5。
- 不动游戏包内容，不做 Windows/Linux 真机（本轮 macOS，其余平台只有 CI）。
- 不新增持久化状态、数据库迁移或 golden 变更。

## 4. 架构：两个主体

```
主 City webview（plugin-city-N，可信 UI）          Runner 窗口（city-run-<runId>）
  plugin_request                                    可信启动页 → 动态 import 游戏 bundle
    city.game.install.list                            city_game_run_request（唯一可达命令）
    city.game.run.launch ──┐                            claim（一次性）/ plugin_request / plugin_message / close
    city.game.run.read       │                                  │
    city.game.run.stop       │                                  ▼
      ▼                      │                     city_run_window::handle_run_request
  prepare（30 s 内完成确认）   │                        label↔runId 配对 → allowlist
  rfd 原生确认                │                                  │
  activate（事务内复核绑定）    │                        take_grant      read_chunk（内存冻结字节）
      │                      │                                  │      read_run / stop / time.read
      └─ 注册表[runId] = ActivatedInstalledRun ──开窗───────────────┘
                                             每次 Host 调用都重查 DB 绑定
```

信任陈述：

- 游戏 bundle 只在 Runner 窗口执行，永不在 `plugin-*` webview 执行。
- 对话框文本、权限清单、批准决定全部在 Host。任何 IPC 都不能表达“同意”。
- 字节只出自内存里的 `SealedBuild`。prepare 之后磁盘上的 build 目录被改动，不影响已启动的 Run；下一次 prepare 会失败。既有测试已覆盖前半句。
- Runner 的身份是窗口 label。信封里的 `runId` 只用于与 label 配对，不被采信为身份。

## 5. 合同

### 5.1 `city.game.install.list`（新增，City 面调用）

调用方：City webview。经 `dispatch_city_runtime`，同步。

- payload：`{}`、`{cityId}`、`{limit}` 或 `{cityId, limit}`，精确匹配键集。`limit` 取 1–50，默认 20。
- 只返回 `status='installed'` 的行；停用与已卸载的行不出现在玩家面。
- 每行形状：

```json
{"installationId":"…","cityId":"…","cityName":"…","gameId":"…","displayName":"…","buildId":"…",
 "installedCityRevision":3,"currentCityRevision":3,"status":"installed",
 "installedAtMs":0,"updatedAtMs":0,"entries":[{"id":"main","presentation":["exclusive"]}],
 "launchable":true,"reason":null}
```

- `launchable:false` 的情形与 `reason`：City 已归档 `creator_city_already_archived`；City 不存在 `creator_city_not_found`；manifest 不可读或非法 `game_package_integrity_failed`；V1 manifest `game_entry_invalid`；没有非 preview 的 `exclusive` 入口 `game_entry_preview_only`；City 缺少能力 `city_game_incompatible`。
- `displayName` 与 `entries` 来自**只解析、不做摘要校验**的 manifest，是展示数据。权威校验在 prepare：对话框显示的是校验后的 manifest 内容（F-3）。列表不调用 `load_sealed_build`，避免每次刷新工具栏都哈希上几十 MB。

### 5.2 `city.game.run.launch`（新增，City 面调用）

调用方：City webview，且 `plugin_id == "city"`、实例 ready、方法在 `localCalls` 内。在 `plugin_request` 内分流，不经过同步的 `dispatch_city_runtime`。

- payload 与 `prepare_installed_run` 完全一致（F-3），精确匹配键集。
- 成功返回 Run 摘要：`{runId, cityId, gameId, installationId, buildId, entry, presentation, cityRevision, contentDigest, status:"active", expiresAtMs, playerScope}`。不含 grant，不含字节。
- 步骤：

| 步 | 动作 | 失败码 |
|---|---|---|
| 1 | 校验 payload 形状；`presentation` 不是 `exclusive` 直接拒绝 | `game_argument_invalid`、`game_presentation_unsupported` |
| 2 | 同一 `city_instance` 已有启动在进行 → 拒绝，不弹第二个对话框 | `game_activity_busy` |
| 3 | `spawn_blocking`：**3a 所有权锁**（下文）；**3b 孤儿回收**（下文）；`prepare_installed_run`；**3c 权限支持检查**：manifest 声明了 Runner 未实现的权限 → `game_permission_unsupported`（确认框之前拒绝，绝不请用户批准没有实现的能力；RUN-01 支持集 = `world.read`/`roads.read`/`input.read`/`ui.hud`） | 见 §5.4 |
| 4 | `confirm_in_city(&webview).await`：原生对话框。**此期间不持有任何 Host 锁** | `game_run_authorization_required`（选 No）、`game_launch_expired`、`game_run_mismatch` |
| 5 | `spawn_blocking`：`activate`，事务内复核安装行、revision 与兼容性 | 见 §5.4；失败则无 Run 行 |
| 6 | 写入注册表 `[runId] = ActivatedInstalledRun` | — |
| 7 | 读 City 来源（`read_city_revision`，按 Run 绑定的 revision）并组装 bootstrap；失败则移出注册表（`Drop` 即 stop） | `run_city_source_unavailable` |
| 8 | 创建 Runner 窗口；失败则移出注册表 | `run_window_unavailable` |

**所有权锁（步 3a，P0-1）**：实例 label 每个进程都从 `plugin-city-1` 起算，两个并发进程会互相同名；“仅凭本进程注册表不存在就判孤儿”会误杀另一进程的活 Run。因此同一数据目录只允许一个进程持有宿主身份：`state/creator/code-games/run-host.lock` 上的进程生命周期 `flock(LOCK_EX|LOCK_NB)`（`city_run_window::acquire_run_host_lock`），未持有者连孤儿回收都不进入，直接 `game_run_host_busy`。持锁进程内，“active 且不在本进程注册表内”才严格等于无人服务。

**孤儿回收**（步 3b，`city_runtime.rs` 新增 `reconcile_orphan_installed_runs(home, city_instance, live_run_ids)`）：已安装 Run 的字节只存在于发起它的进程的注册表里。因此“绑定到本 `city_instance`、状态 active、但不在本进程注册表内”的已安装 Run 不可能有人服务，在一个 Immediate 事务内把它们落为 stopped 并清空 slot。只动 `installation_id IS NOT NULL` 的行；自由 Run 的残留是既有行为，本轮不改（D-9）。

- bootstrap 由初始化脚本注入，键集固定为 `{runId, cityId, cityRevision, gameId, entry, entryExport, presentation, contentDigest, source:{cityId, cityRevision, seed, profile, planPatch}}`。**不含 grant，不含权限，不含字节。**

### 5.3 Runner 命令面 `city_game_run_request`（新增）

`#[tauri::command] city_game_run_request(window: WebviewWindow, request: Value)`。判定逻辑放在同步函数 `handle_run_request` 里，命令入口只接线 label（与 `code_game_preview_request` 同构）。

- `request.runId` 必须与 `window.label() == "city-run-<runId>"` 配对，否则整体拒绝 `game_run_mismatch`。
- `request.command`：

| command | 处理 |
|---|---|
| `claim` | 一次性。取注册表条目调用 `take_grant`，成功返回 `{run, grant, manifest, contentDigest}` 并标记已领取；已领取或条目不存在返回 `game_run_authorization_required`。**握手超时**：窗口创建后 60 s（`RUN_CLAIM_TIMEOUT_MS`）内未 claim，Host 清扫释放条目并强制关窗（§8.2）——未成功启动的窗口不得占用运行槽 30 分钟 |
| `plugin_request` | `args.request.{requestId, method, payload}`，method 白名单见下表；结果按 `{version:1, requestId, ok, result | error}` 信封返回 |
| `plugin_message` | `args.message.type` 白名单：`code-game.state`、`plugin.performance` |
| `close` | 关闭本窗口 |

- `plugin_request` 的 method 白名单：

| method | 处理 | 附加约束 |
|---|---|---|
| `city.game.run.bytes` | 注册表条目 `read_chunk`（冻结字节） | `payload.runId` 须等于 label 的 runId |
| `city.game.run.read` | `read_run(home, city_instance, payload)`：状态轮询，含撤销落库 | 同上 |
| `city.game.run.stop` | 注册表条目 `stop()`，幂等 | 同上 |
| `city.time.read` | `read_clock`（正式时钟，与主窗口自由 Run 一致） | `payload.cityId` 须等于 Run 的 `cityId`，否则 `game_run_mismatch` |
| 其他 | `run_method_unavailable` | 含 `city.game.run.start`、`city.game.run.launch`、`city.story.*`、`plugin.storage.game.*`、`city.code.preview.*` |

- `code-game.state` 消息：Host 把 label 的 runId 写入消息，记录有界字段（status、reason ≤ 120 字符、tick、entities）到本地日志；状态为 `finished` 或 `error` 时把条目移出注册表（`Drop` 兜底 stop）。不落新的持久化状态。
- 其余 command → `run_command_unavailable`；其余消息类型 → `run_message_unavailable`；信封形状错误 → `run_request_invalid`。

**Host 主导清扫（P0-2）**：`lib.rs::start_city_run_sweep_tick` 每 5 s 调 `city_run_window::sweep_pending`——未按期 claim 的条目、claimed 但绑定已失效（撤销/过期/停用）的条目由 Host 释放（条目 `Drop` 即 stop）并强制关闭窗口。Runner 自停是正常路径；Runner 死循环、主线程阻塞或忽略撤销时，这条兜底仍然生效。状态读取瞬时失败不误杀，下个周期重试。

### 5.4 稳定错误码

复用既有码，不新增同义码：`game_argument_invalid`、`game_launch_expired`、`game_run_authorization_required`、`game_run_mismatch`、`game_run_cancelled`、`game_run_not_found`、`game_activity_busy`、`game_entry_invalid`、`game_entry_preview_only`、`game_presentation_unsupported`、`game_package_integrity_failed`、`game_manifest_invalid`、`game_asset_invalid`、`city_game_installation_not_found`、`city_game_incompatible`、`creator_city_revision_conflict`、`creator_city_not_found`、`creator_city_already_archived`、`creator_store_unavailable`、`plugin_instance_mismatch`。

新增 8 个：`run_window_unavailable`、`run_city_source_unavailable`、`run_command_unavailable`、`run_method_unavailable`、`run_message_unavailable`、`run_request_invalid`、`game_run_host_busy`（另一进程持有宿主身份）、`game_permission_unsupported`（声明了未实现的权限）。

### 5.5 窗口命令闸门

把 `lib.rs` 里的匿名闭包判断抽成纯函数并加测试：

```rust
fn command_allowed(webview_label: &str, command: &str) -> bool {
    if webview_label.starts_with("plugin-") { return matches!(command, "plugin_message" | "plugin_request"); }
    if webview_label.starts_with("city-run-") { return command == "city_game_run_request"; }
    true
}
```

Runner 前缀的闸门是 RUN-01 的必做项。Preview 前缀是否同批收紧见 D-5。

### 5.6 安全边界与“不是完整沙箱”的声明（v1.1 P0-3）

隔离窗口 + 命令闸门是必要条件，不是充分条件。RUN-01 已建立与已声明的边界：

| 维度 | RUN-01 状态 |
|---|---|
| IPC | `city-run-*` 窗口只达 `city_game_run_request`（§5.5，T-R9 + 真机 A9） |
| Navigation | `on_navigation` 只放行应用自身页面与 `about:blank`（`a894f85d`）；游戏代码导航任意 URL 被拒绝 |
| Identity | 游戏代码只能消费 Host 一次性签发并配对校验的 grant；bootstrap 不含授权信息（T-R10） |
| Host 权威 | 字节/状态/时钟全部经 Host 逐请求重查绑定（I-4）；第三方代码不能改 Host 权威状态 |
| Filesystem | Runner 页面与应用其余窗口同等（Tauri 默认），**无额外文件授权**；游戏字节只能经 `read_chunk` 流出 |
| Network | **无专项限制**：窗口继承应用默认网络栈（全局 CSP 为 null）。有节制的游戏下载面属后续任务 |
| Realm | 可信启动页与游戏 bundle 运行在同一 JS Realm——游戏代码技术上可干扰页面内状态与轮询。**因此本窗口不构成完整的第三方代码沙箱**； realm 分离/CSP 是 UGC 阶段的独立任务 |

## 6. 实现清单：Rust

遵循 AGENTS.md：保持周边格式，不跑格式化器，Rust 改动后立即审完整 diff 与 diff stat；harness I/O 留在适配层，判定逻辑进可测的同步函数；新代码不含 `miami` 标识符（GR-01），不含 `Command::new`。

| 文件 | 改动 |
|---|---|
| `src/city_run_window.rs`（新） | `CityRunRegistry { runs: Mutex<BTreeMap<String, ActivatedInstalledRun>>, launching: Mutex<BTreeSet<String>> }`（`manage`）。`launch(app, webview, home, city_instance, payload)`（异步，§5.2）。`handle_run_request(home, &registry, window_label, request)`（同步可测，§5.3）。`validate_launch_payload`、`runner_bootstrap`、`command_allowed` 三个纯函数。`open`：label `city-run-<runId>`、`incognito(true)`、关闭后台节流、1100×760、页面 `plugins/AgentCity.plugin/ui/run.html`、初始化脚本注入 `__AV_RUN_ID__`、`__AV_PLUGIN_INSTANCE__`（= 窗口 label）、`__AV_RUN_BOOT__`。`close_for_window`。`retire_city_instance(app, city_instance)`。全部判定配 `#[cfg(test)]` |
| `src/lib.rs` | `mod city_run_window;`；`.manage(CityRunRegistry::default())`；`generate_handler!` 注册 `city_game_run_request`；闸门改用 `command_allowed`；`WindowEvent::Destroyed` 增加 `city_run_window::close_for_window(window.label())` |
| `src/plugin_host.rs` | `plugin_request`：在通用 Runtime 分支之前识别 `city.game.run.launch`，复用 `city_creator_runtime_authorized`，调用 `launch`。`settle_destroyed_city_instance` 的两个调用点之后调用 `retire_city_instance` |
| `src/creator_projects.rs` | `dispatch_city_runtime` 增加 `city.game.install.list` 分支。`city.game.run.bytes` 的 stub 分支保留不动：City 面继续 fail-closed |
| `src/city_game_install.rs` | `player_list(home, payload)`：§5.1 的有界 DTO |
| `src/creator_city_host.rs` | `classify_local_call` 加入两个新方法，并补测试 |
| `src/city_runtime.rs` | 新增 `reconcile_orphan_installed_runs`（§5.2 步 3）；给 `ActivatedInstalledRun` 加只读访问器 `manifest()`、`city_instance()`。既有函数的行为不变 |
| `apps/desktop/plugins.json` | City 插件 `localCalls` 增加 `city.game.install.list`、`city.game.run.launch`、`city.game.run.read`；`maxToolbarItems` 11 → 12（D-7） |

锁规则：`PluginHost` 的第二个字段是 `Mutex<()>`，它的 guard 不是 `Send`，所以不得跨 `.await` 持有，也不得跨对话框持有。做法是在两段 `spawn_blocking` 闭包内各自经 `app.state::<PluginHost>()` 取锁。

## 7. 实现清单：TypeScript

| 文件 | 改动 |
|---|---|
| `packages/agent-vitals-app-sdk/src/ui-host.ts` | `invokeHost`：设置了 `__AV_RUN_ID__` 的窗口改道到 `city_game_run_request`，信封 `{request:{runId, command, args}}`。与 Preview 改道互斥 |
| `apps/agent-city/ui/vite.config.js`、`run.html` | 新入口 `run`，加载 `/src/run/main.tsx` |
| `apps/agent-city/ui/src/run/boot.ts` | `readCodeRunBoot`：校验 `__AV_RUN_BOOT__` 形状，复用 `preview/boot.ts` 的 profile 与 planPatch 校验 |
| `apps/agent-city/ui/src/run/RunnerApp.tsx`、`run.css` | 页面：隔离 `CityViewport`（来源 = bootstrap.source）、状态条、**已授予权限清单**（来自 claim 结果）、关闭按钮。状态：claiming → preparing-city → starting → running → finished / error / revoked |
| `apps/agent-city/ui/src/run/useCodeGameRun.ts` | 从 `useCodeGamePreview` 派生，去掉队列与 playtest：claim → 等引擎首帧（≤ 60 s）→ 读字节 → 启动 → 每秒轮询 `city.game.run.read`。状态不是 `active` 即 `stop("authorization_revoked")`。连续 5 次轮询失败按 fail-closed 停止（`authorization_unknown`）。`pagehide` 时 stop |
| `apps/agent-city/ui/src/game/codeGameHost/codeGameRunV2.ts`（新） | `startCodeGameRunV2`：**原样消费 Host 给的 grant 与 run**，拒绝 runId 或 playerScope 不一致。不调用 `city.game.run.start`，不传 story |
| `apps/agent-city/ui/src/game/codeGameHost/codeGamePreviewV2.ts` | 把“构造 grant 之后”的启动部分抽成与 Runner 共用的内部函数。Preview 仍自行构造 preview 作用域的 grant，行为不变 |
| `apps/agent-city/ui/src/game/codeGameHost/cityRuntimeCalls.ts` | 新增 `claimCityGameRun`、`readCityGameRunBytes`、`readCityGameRunStatus`、`listCityGameInstallations`、`launchCityGameRun`、`closeCityGameRun`。分块读取循环从 `readCityCodePreviewBytes` 泛化后两处共用 |
| `apps/agent-city/ui/src/game/codeGameHost/InstalledGamesShelf.tsx`（新） | 主窗口面板：列出安装行，`launchable:false` 的行禁用并显示原因；有活动 Run 时显示“运行中 / 停止” |
| `apps/agent-city/ui/src/CityApp.tsx`、`src/i18n.tsx` | 工具 `city.games`（“已安装游戏”，overflow）与 `execute` 分支；补英文文案 |

Runner 的启动页不使用 Preview 的队列轮询，也不上报 `city.snapshot.export`。

## 8. 生命周期、不变量与竞态

### 8.1 不变量（新增测试逐条锁定）

| # | 不变量 |
|---|---|
| I-1 | 没有 Host 发起的原生确认，就没有 Run 行、没有 grant、没有字节。选 No 之后 `city_game_runs` 行数不变 |
| I-2 | grant 只能被领取一次，且只能被 label 配对的 Runner 窗口领取 |
| I-3 | Runner 读到的字节等于 prepare 时校验过的字节，与磁盘后续变化无关 |
| I-4 | 每一次 Runner 请求都重新核对 Run 绑定：City 实例、安装行、City revision、玩家主体、过期 |
| I-5 | 主 City webview 调 `city.game.run.bytes` 恒得 `game_run_authorization_required` |
| I-6 | 审批之后、activate 之前安装被停用或 City 被编辑，activate 失败且不留下 Run 行 |
| I-7 | 注册表条目离开注册表即 stop（`Drop`），`active_slot` 随之释放 |
| I-8 | 不在本进程注册表内的 active 已安装 Run 会在下一次启动前被回收；回收只涉及已安装 Run，不碰自由 Run；**仅限持有宿主所有权锁的进程**（v1.1 P0-1） |
| I-9 | 未在 60 s 内 claim 的窗口由 Host 清扫释放并强制关窗（v1.1 P0-2） |
| I-10 | claimed 条目的绑定失效（撤销/过期/停用）由 Host 清扫兜底释放，不依赖 Runner 自身轮询（v1.1 P0-2） |

### 8.2 终止与释放矩阵

| 触发 | Host | Runner |
|---|---|---|
| 游戏自己 `finish` | 收到 `code-game.state` 终态 → 移出注册表 → stop | 显示结果，窗口保留到用户关闭 |
| 用户关闭 Runner 窗口 | `Destroyed` → `close_for_window` → 移出注册表 | — |
| 用户在主窗口点“停止” | `city.game.run.stop`（City 面，既有方法） | 下一次轮询看到 stopped → 自停 |
| 安装被停用或卸载 | `deactivate` 在同一事务内把该安装的 Run 落为 stopped（既有行为，F-19） | 自停，显示“运行已撤销” |
| City revision 变化 | `read_run` 在轮询时把 Run 落为 stopped（F-7） | 自停，显示“运行已撤销” |
| City 实例被移除 | `finalize_retired_city_runs` + `retire_city_instance`（移出条目并关闭其 Runner 窗口） | 窗口被关闭 |
| Run 超时（30 min） | `expire_runs` | 轮询看到 expired → 自停 |
| Runner 死循环 / 忽略撤销 / 主线程挂死 | Host 清扫（每 5 s）发现绑定失效 → 释放条目并**强制关窗**（v1.1 P0-2） | 窗口被 Host 关闭 |
| 窗口打开后未 claim | 60 s 握手超时 → Host 清扫释放并关窗（I-9） | 窗口被 Host 关闭 |
| App 被强杀 | Run 行残留为 active。下一次启动时由持有所有权锁的进程孤儿回收落为 stopped（§5.2 步 3a/3b） | 随进程消失 |

### 8.3 竞态处理

| 场景 | 处理 |
|---|---|
| 连续点击启动 | `launching` 集合按 `city_instance` 去重，第二个请求得到 `game_activity_busy` |
| 对话框打开期间 City 实例被移除 | `confirm_in_city` 在对话框返回后复查 webview 存在 → `game_run_mismatch` |
| 对话框打开超过 30 s | `game_launch_expired`，无 Run 行。UI 提示“请重新启动”（D-4） |
| Runner 窗口创建后迟迟不 claim | 条目与 Run 行保留到窗口销毁或 TTL，与 Preview 的残留语义一致 |
| Runner 页面被刷新或导航 | grant 已被消费 → `game_run_authorization_required` → 终止态，不会再次拿到 grant |
| 撤销后继续读字节 | `read_chunk` 重查 → `game_run_cancelled` 或 `creator_city_revision_conflict` |
| App 被强杀后重启 | 新进程的 City 实例与残留 Run 同名（F-18）。步 3 的孤儿回收先清掉残留，再 prepare，因此正式启动不受影响。自由 Run 的残留仍会阻塞到 TTL，属既有行为 |
| 同一数据目录有两个 App 进程 | 宿主所有权锁（P0-1）：只有持有 flock 的进程能启动/回收；后启动方 `game_run_host_busy`，不会误杀先启动方的活 Run。锁随进程退出释放 |
| 对话框打开期间 | 发起请求处于在途，`refresh_fault` 对该 City 实例整体不判故障（F-20）：不会误报无响应，也检测不到真实故障。对话框结束后恢复 |

## 9. 测试计划

### 9.1 Rust（`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib`）

| # | 测试 | 锁定 |
|---|---|---|
| T-R1 | launch payload 键集精确匹配；`overlay` 在 prepare 之前被拒 | §5.2 步 1 |
| T-R2 | 安装列表只含 installed 行；归档 City、V1 manifest、preview-only 入口、能力缺失各自得到正确的 `launchable:false` 与 reason | §5.1 |
| T-R3 | `claim` 一次性；label 与 runId 不配对整体拒绝 | I-2 |
| T-R4 | activate 之后篡改 CAS 目录，Runner 读到的字节不变 | I-3 |
| T-R5 | City revision 变化、安装被停用两种撤销：`read` 返回 stopped，随后 `bytes` 得 `game_run_cancelled` | I-4 |
| T-R6 | Runner method / message 白名单：伪造 `city.story.commit`、`city.game.run.start`、`plugin.storage.game.put` 得 `run_method_unavailable`；`city.time.read` 带别的 cityId 得 `game_run_mismatch` | §5.3 |
| T-R7 | `close_for_window` 之后 Run 行 stopped、slot 为空，同一实例可再次 activate | I-7 |
| T-R8 | `retire_city_instance` 释放该实例的全部条目 | §8.2 |
| T-R9 | `command_allowed`：`plugin-*`、`city-run-*`、其他 label 三类矩阵 | §5.5 |
| T-R10 | bootstrap 键集固定，且不含 grant、权限、字节 | §5.2 |
| T-R11 | `classify_local_call` 覆盖两个新方法 | §6 |
| T-R12 | 孤儿回收：存活名单保护、空名单回收、自由 Run 豁免、按实例隔离、非法实例名拒绝 | I-8 |
| T-R13 | 宿主所有权锁：同进程幂等；第二个 fd（模拟并发进程）非阻塞加锁失败；多 Home 各自持有 | P0-1 |
| T-R14 | Host 清扫：未 claim 超时释放；claimed 且失效释放；claimed 且 active 保留；清扫后字节面拒绝 | I-9、I-10 |
| T-R15 | 权限支持检查：支持集内为空；`storage.game`/`story.write`/`audio.play.assets` 被列出 | P1-5 |
| T-R16 | Runner 窗口导航守卫（实现于 `open()`；窗口构建不可单测，行为由真机 A9 覆盖） | §5.6 |

T-R3 到 T-R8、T-R12 用 `approve_for_test` 走通授权链，不依赖 rfd。对话框路径无法单测，由 §10 覆盖。

### 9.2 TypeScript

| # | 测试 | 位置 |
|---|---|---|
| T-U1 | `invokeHost` 在 Runner 窗口改道到 `city_game_run_request`（实现评审通过；改道逻辑与 Preview 分支互斥） | `packages/agent-vitals-app-sdk/src/ui-host.ts`；行为由真机 A9 覆盖 |
| T-U2 | `readCodeRunBoot` 的形状校验（身份不完整/来源缺失/补丁不匹配全部拒绝） | `apps/agent-city/ui/tests/code-run-boot.test.ts` ✅ 2 用例 |
| T-U3 | 状态轮询：非 active 即撤销；瞬时失败计数、连续到上限才 fail-closed；null（宿主不可达）按失败计数 | `apps/agent-city/ui/tests/code-run-status-poller.test.ts` ✅ 2 用例 |
| T-U4 | `validateRunGrantPairing`：runId/installationId/playerScope/status 任一不一致即拒绝 | `apps/agent-city/ui/tests/code-run-grant.test.ts` ✅ |
| T-U5 | 共用分块读取：按序拼接；畸形 base64/错序 offset → `game_package_integrity_failed` | 同上 ✅ |
| T-U6 | 原因码到文案映射（`launchBlockers.ts`，未知码透传） | 同上 ✅ |

回归：`verify:game-runtime-host`、`verify:code-game-browser`、`tests/preview-launch-poller.test.ts`、GR-01 守卫、i18n 目录守卫。

## 10. 真机验收（macOS）

### 10.1 第一步是探针，不是功能

`confirm_in_city` 从未在生产路径运行过。实施前先做最小探针：在 `plugin_request` 里对主 City webview 调用一次 `confirm_in_city`，确认三点——future 满足 Tauri 的 `Send` 要求能编译；对话框以主窗口为父弹出；选 Yes/No 都正确返回。探针不过，§5.2 步 4 需要改实现方式（例如改用主线程同步对话框加通道），合同不变。

### 10.2 夹具

仓库内没有可正式启动的包（F-9）。**夹具必须是真实的非 preview V2 游戏（v1.1 P1-6），不允许只把 `flight-preview` 改名为 `main`**。夹具要求：实际进入 running 并持续 tick；HUD 显示实时计数；至少响应一种输入（`ctx.input`）；经 SDK 读取一项世界数据（实体/地表）；提供主动结束入口（`finish`）；不声明未实现权限（不含 `storage.game`）。夹具源码与构建、安装、验收步骤见 `artifacts/acceptance-2026-12-06/run01/`（README + 构建/驱动脚本）。全程使用隔离的 `AGENT_VITALS_HOME` 与 `target/release/agent-vitals`（不是 menubar 二进制）。

### 10.3 步骤

| # | 操作 | 预期 |
|---|---|---|
| A1 | 启动分支 App，打开主 City 窗口 | 工具栏出现“已安装游戏”；面板列出 1 行，可启动 |
| A2 | 点启动，对话框选 No | 面板提示已取消；`city_game_runs` 行数不变；无新窗口 |
| A3 | 点启动，选 Yes | Runner 窗口打开，城市来源为该 City 的 Registry 快照，游戏运行；主窗口可继续操作 |
| A4 | 运行中改写 CAS 目录的 `game.js` | Runner 继续运行；关闭后再次启动得 `game_package_integrity_failed` |
| A5 | 运行中经 Studio 面 deactivate 该安装 | 2 个轮询周期内 Runner 自停并显示“运行已撤销”；Run 行 stopped、slot 为空 |
| A6 | 关闭 Runner 窗口后再次启动 | Run 行 stopped；不再出现 `game_activity_busy` |
| A7 | 对话框停留超过 30 s 再选 Yes | `game_launch_expired`；面板提示重新启动；无 Run 行 |
| A8 | 快速连续点击启动 | 只出现一个对话框 |
| A9 | 在 Runner 窗口页面脚本里直接调用 `invoke("plugin_request", …)`、`invoke("code_game_preview_request", …)`、`invoke("plugin_command", …)` | 均被拒。若 D-5 同批，对 Preview 窗口做同样验证 |
| A10 | 主窗口点“停止” | Runner 自停 |
| A11 | 运行中 `kill -9` 结束 App，重启后再次启动 | 残留 Run 行被回收为 stopped；正式启动成功，不出现 `game_activity_busy` |
| A12 | Preview 回归：四个模板预览 | 仍为 `finished/success` |
| A13 | 对话框打开状态下关闭主窗口再重新打开 | 记录对话框返回值与 City 实例状态；不应留下 active Run 行 |
| A14 | （v1.1）夹具在 Runner 内：tick 计数持续增长、按键有反应、世界读取返回值、点“结束”后 `finished` | 证明正式入口跑的是真实玩法，不是改名壳（P1-6） |
| A15 | （v1.1）Runner 运行中用页面脚本 `location.href` 导航到外部 URL | 导航被拒绝，页面保持在应用页（§5.6） |
| A16 | （v1.1）启动后不做任何操作，等 60 s | Host 清扫释放未 claim 条目并关窗；Run 行 stopped |
| A17 | （v1.1）同一 `AGENT_VITALS_HOME` 起第二个 App 实例并尝试启动 | 第二实例 `game_run_host_busy`；第一实例运行不受影响（P0-1） |

### 10.4 证据与缺口声明

- 证据目录：`artifacts/acceptance-<日期>/run01/`。截图：面板、对话框、Runner 运行、撤销后的状态。回执：各步骤前后的 `city_game_runs` 行。日志：`city_run` 行。
- AGENTS.md 要求 UI 变更在 PR 里记录命令与截图。
- Windows 与 Linux 本轮**不执行**，只有 CI 覆盖。在 PR 里明确写出。
- A4 结束后必须把夹具的 CAS 目录恢复并重新校验，避免污染（2026-12-05 验收曾误写 sealed 目录）。

## 11. 提交与检查

### 11.1 提交序列（已实施，v1.1 记录）

| # | 提交 | 内容 | 状态 |
|---|---|---|---|
| D-0 | `96552f00` | SPEC v1.0 草案 | ✅ 已推送 |
| CI-1 | `9bbc0df6` | `ci(verify): run the workflow on dev pushes` | ✅ |
| R-1 | `b1657c32` | `feat(city-game): list installed games on the City player face` | ✅ |
| R-2 | `6e018efd` | `feat(city-game): launch approved installed runs in an isolated runner`（含所有权锁、权限检查、清扫 tick、T-R1–R15） | ✅ |
| N-1 | `a894f85d` | `feat(city-game): restrict runner window navigation to app pages` | ✅ |
| U-1 | `7729a5f1` | `feat(city-game): add the formal runner page`（含 verify.yml 新测试步骤） | ✅ |
| U-2 | `69083f7d` | `feat(city-game): add the installed games shelf to the City toolbar` | ✅ |
| D-1 | 本次提交 | SPEC v1.1 | ✅ |
| A-1 | 后续 | `docs(city-game): record RUN-01 acceptance evidence` | ⏳ 待真机 |

### 11.2 检查与实际结果（2026-12-06，本机 macOS arm64）

| 对象 | 命令 | 结果 |
|---|---|---|
| Desktop host | `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` | ✅ **665 通过 / 0 失败**（基线 654；新增 11 个 `city_run_window` 测试 + 既有测试随迁移 +1） |
| Desktop lint | clippy `--all-targets -D warnings` | ⏳ 未执行（CI `desktop-platforms.yml` 覆盖；本地未跑） |
| City UI typecheck | `npm run typecheck --prefix apps/agent-city/ui` | ✅ **0 错误**（需先补齐环境：`npm ci` 于 ui / miami-driving / miami-flight，`npm run build` 于 asset-runtime——此为本地环境既有缺失，非本次引入） |
| 新增 RUN-01 测试 | `node --test code-run-{boot,status-poller,grant}.test.ts` | ✅ **7/7** |
| Preview/会话/存储回归 | `preview-launch-poller` + `code-game-session-v2` + `game-storage-migration` | ✅ **17/17** |
| 运行时宿主回归 | `game-runtime-host` + `builtin-games-registry` | ✅ **23/23**（registry 需先 `node scripts/seal-builtin-games.mjs` 重建本地未跟踪的 sealed dist；buildId 与 pin 逐位一致，未改动 tracked 文件） |
| app-sdk contracts | `npm run verify:contracts --prefix packages/agent-vitals-app-sdk` | ✅ **53/53**（ui-host 增加改道分支未破坏契约） |
| 守卫 | GR-01、i18n 目录守卫 | ✅ 新代码无 `miami` 标识符；catalog 未动 |

city-game-sdk 与 city-game-runtime 在 RUN-01 内不改代码，未重跑。

### 11.3 PR 里必须写明的合同变更

- `plugins.json`：City 插件 `localCalls` 新增 3 个方法；`maxToolbarItems` 11 → 12。
- 新 Tauri 命令 `city_game_run_request`；新 Vite 入口 `run.html`；应用命令闸门扩展到 `city-run-` 前缀。
- City 面新增 `city.game.install.list`、`city.game.run.launch`。
- 无数据库迁移、无 golden 变更。
- 新增稳定错误码：`game_run_host_busy`、`game_permission_unsupported`。
- 新增宿主所有权锁文件：`<home>/state/creator/code-games/run-host.lock`（flock，进程生命周期）。
- 降级与未执行项见 §11.5。

### 11.4 实施与 SPEC 的已知偏差（如实记录）

| # | 偏差 | 说明 |
|---|---|---|
| B-1 | claim 握手超时 60 s 是新增常量，SPEC v1.0 没有此参数 | 评审 P0-2 要求；超时值 60 s 为实施取值，可在真机后调整 |
| B-2 | `player_list` 保留了 `launchable/reason` 计算（评审说“可以简化”） | 评审 P1-5/入口需要不可启动原因；实现按 §5.1 轻量口径（只读 manifest、复用既有判定），未建缓存/索引 |
| B-3 | 清扫 tick 的 DB 轮询发生在主线程（与 preview tick 同模式） | 每 5 s 每条目一次 SQLite 读；条目数受 `active_slot` 唯一约束天然有界 |
| B-4 | `city.game.run.stop` 保留注册表条目（v1.0 SPEC 写的是移出） | 保留让 Runner 继续能读到 stopped 状态展示终态；窗口关闭时 Drop 对已停 Run 幂等 |
| B-5 | ui-host 改道未加单元测试（T-U1） | 改道是三行路由，真机 A9 直接验证端到端行为；node 侧 stub `__TAURI__` 的收益低于成本。如实记录 |

### 11.5 未执行项

| # | 项 | 原因 |
|---|---|---|
| P-1 | 真机验收 A1–A17（含原生 rfd 对话框交互） | 需要人在桌面点击系统对话框；runbook 与夹具见 `artifacts/acceptance-2026-12-06/run01/` |
| P-2 | Windows / Linux 桌面 | 本轮仅 macOS；CI 覆盖其余平台编译 |
| P-3 | clippy `--all-targets -D warnings` 本地执行 | CI 覆盖；`cargo check --lib --tests` 无新警告（`snapshot` 未用警告为 test-only 方法的既有现象） |
| P-4 | 四组 Golden | RUN-01 未触碰输出契约；`golden_runner` 未重跑 |
| P-5 | storage.game SDK 接线、Story 绑定、预置桥（RUN-01b）、Scene Overlay 消费（RUN-02 前） | 按评审范围裁出 |

## 12. 决策点（v1.1：全部已由评审裁定）

评审决定：D-1/D-2/D-3/D-4/D-5/D-7/D-8 按建议执行；D-6 有条件同意（RUN-01 夹具用基础城市，RUN-02 前必须补齐已提交世界快照与 Scene Overlay，复用 W05，不建平行世界状态协议）；D-9 必须保留孤儿回收并先明确进程所有权（→ §5.2 步 3a）。以下为原建议存档。

| # | 决策 | 建议 | 理由与代价 |
|---|---|---|---|
| D-1 | 谁是启动主体 | 主 City webview（`plugin-city-N`） | 它是唯一的“已认证 City webview”，`confirm_in_city` 与 `finalize_retired_city_runs` 都以它为锚。由 Studio 发起会把创作工具当成玩家主体，违反 AGENTS.md 的层边界 |
| D-2 | 预置游戏怎么获得城市安装行 | RUN-01 不做，另立 RUN-01b | 这是新的安装语义（幂等、回执、与 `city_preset_games` 的关系），需要单独评审。代价：RUN-01 完成后预置游戏仍不可启动，验收只能用夹具 |
| D-3 | `overlay` 入口 | launch 前直接拒绝 | 在主 City webview 内运行游戏代码等于把不可信代码放进高权限 webview。独立 overlay 宿主另立任务 |
| D-4 | 对话框停留上限 30 s | 本轮保持 | 改它会动 `city_runtime.rs` 的既有时限语义和测试。30 s 对阅读权限清单偏短，列为后续项 |
| D-5 | Preview 窗口是否同批收紧命令闸门 | 同批做，但作为独立提交，并做 A12 回归 | Preview 页面只调用一个命令，按代码阅读收紧不影响功能。若回归出问题可单独回退 |
| D-6 | Runner 的城市来源 | 沿用 Preview 的隔离草稿引擎（seed / profile / planPatch） | 与 Preview 同源，改动最小。**已知差异**：不含 City Scene overlay 的提交物。验收 A3 时确认夹具城市是否受影响 |
| D-7 | 入口位置与工具栏上限 | 新增 overflow 工具 `city.games`，`maxToolbarItems` 11 → 12 | 有先例（每次加入口都调过上限）。备选：嵌进“城市设置”面板，不动上限 |
| D-8 | Story 与时钟 | Runner 不接 story；`city.time.read` 走正式时钟 | 与 Preview 的 fail-closed 一致。安装绑定的 Run 启动时不推进时钟，这是既有行为，本轮不改，待确认是否有意 |
| D-9 | 崩溃残留的已安装 Run 怎么处理 | RUN-01 内做孤儿回收（§5.2 步 3），只针对已安装 Run | 已安装 Run 的字节只在进程内存，残留行确定不可服务，回收是安全的。副作用见 §8.3 的双进程一行。自由 Run 的残留是否同样回收需要单独决定，本轮不动 |

## 13. 已知缺口与后续队列

| 项 | 内容 | 归属 |
|---|---|---|
| 预置桥 | `city_preset_games` → 城市绑定的安装行 | RUN-01b |
| `storage.game` | SDK 无接线，对话框却会列出该权限 | 独立任务；在接线之前，建议新包不要声明它 |
| Story 绑定 | `prepare_installed_run` 不接受 `storyRunId`，正式 Run 无法挂 Story | 后续 |
| overlay | 独立 overlay 宿主 | 后续 |
| 确认时限 | 30 s 含对话框停留 | 后续 |
| 免重复确认 | 同安装同权限的会话内再次启动 | 需要产品决定 |
| Runner 城市来源 | 不含 Scene overlay（D-6） | 验收后定 |
| 挂死窗口 | Runner 主线程挂死时，注册表条目保留到窗口销毁；与 Preview 一致 | 接受 |

### RUN-02 与 RUN-01 的接口约定

Flight 换掉 `flight-preview` 壳时须满足：

- 入口 id 不含 preview 末段，`export: "default"`，`presentation: ["exclusive"]`，manifest 级 `presentation.default` 为 `exclusive`。
- 只声明 SDK 实际提供的权限。当前 Flight 声明了 `storage.game`（F-16）。
- 只使用 Runner 面提供的能力：世界快照、输入、HUD、finish。不依赖 story 与 storage。
- 退出有两条路：游戏 `finish`，或用户关窗 / 主窗口停止；两条都通向 §8.2 的释放。
- 重新封存并更新 `apps/agent-city/ui/src/game/runtime/builtin-games.json`。要进打包预置还需 `preset-games.selection.json`，而预置游戏能启动依赖 RUN-01b。

**Scene Overlay（v1.1 P0-4，RUN-02 的前置条件）**：RUN-01 的 Runner 城市来源是 seed/profile/planPatch（D-6），不含已提交的 Scene Overlay——用户在 City 里创作的实体（邮轮、飞机、建筑）在游戏里不可见。RUN-02 正式玩法验收之前，Runner 必须消费与 Run 绑定的同一 City revision 的已提交世界快照、Scene Overlay 与资产引用，复用 W05 Scene Runtime，不新建世界状态协议。这是 Living World 与 Game 统一世界状态目标的一部分。

`1122e4ba` 把入口绑定与正式启动锁在一起：Flight 换上真实入口的同时，正式启动才对它解锁。

## 14. 风险

| # | 风险 | 应对 |
|---|---|---|
| R-1 | `confirm_in_city` 的 future 可能不满足 `Send`，或 rfd 对话框在 macOS 上有线程要求。它从未在生产路径运行 | §10.1 探针前置 |
| R-2 | 工具栏上限是合同；超过即整次发布失败，所有工具消失 | U-2 同一提交内改 `plugins.json`，T-R 覆盖校验器 |
| R-3 | Runner 城市与已提交的 City 布局可能不一致（D-6） | A3 验证；不一致则列入后续 |
| R-4 | 共用启动函数的重构可能改变 Preview 行为 | Preview 的 grant 构造留在原处；A12 回归 |
| R-5 | 对话框打开期间该 City 实例的故障检测被抑制（F-20），真实故障要到对话框结束才会被发现 | 对话框期间实例无响应的概率低；A13 记录行为。若 unacceptable，可在 `refresh_fault` 里对 launch 请求单独豁免，属 `plugin_host.rs` 的独立改动 |
| R-6 | G-6 的判断来自静态阅读，未经运行验证 | A9 直接验证；D-5 同批时 Preview 也验证 |
| R-7 | 同一数据目录双进程 | 已由宿主所有权锁解决（P0-1，T-R13 + A17）：未持锁进程直接 `game_run_host_busy` |

## 15. 验收状态（2026-12-09，#73 合入 dev 后）

> **RUN-01 未完整验收通过，未达正式发布标准。** 开发分支合并门槛与产品发布门槛分开管理：#73 合入 dev 只表示代码审查通过，不表示 RUN-01 验收关闭。

- `dev` 已包含：#71（merge `b1d436d1`）、#72（merge `172700c9`）、#73（merge `02a61196`，PR head `0495497d`）。
- **Release Gate：9/12。**

| Gate | 状态 | 说明 / 跟踪 |
|---|---|---|
| 1 Windows / Linux 包构建 | ✅ | Packages 48234022655 成功（Windows nsis 仅构建，未在 Windows 运行） |
| 2 Linux 新包真机 | ✅ | bfb37a8b / 0495497d deb，display :9 |
| 3 授权 Yes / No / Timeout / Closed | ✅ | 四种结果均在真机验证；× / Esc 记为 `closed` |
| 4 启动 → 运行 → 手动停止 | ✅ | |
| 5 运行中停用 / 卸载 | ✅ | |
| 6 停用 / 卸载后重装 | ✅ | |
| 7 Studio + City 并发修改安装 | ✅ | 真机：旧卡被拒「安装已变更，请刷新后重试」，DB 一致 |
| 8 轮询乱序 / 延迟 | ✅ | 注入 jitter 0–2000 ms，无回弹 |
| 9 心跳停滞 → 自动恢复 | ✅ | 单次 9 s SIGSTOP；更长/重复停滞未测 |
| 10 Runner 关窗与资源释放 | ❌ 部分 | WebKitWebProcess 关闭后 ≤5 s 退出（F40 已修）；每次运行仍残留 1 个 WebKitNetworkProcess（~53 MB，F43，上游 tauri#14626）→ [#74](https://github.com/Oh-Agent-AI/oh-agent/issues/74) |
| 11 F16 B1–B6 | ❌ | Linux B1/B3/B4/B5 通过；B2 最近一轮未重测；B6 macOS/Windows 未测 → [#76](https://github.com/Oh-Agent-AI/oh-agent/issues/76)、[#77](https://github.com/Oh-Agent-AI/oh-agent/issues/77) |
| 12 F31 软件渲染诊断 | ❌ | 无产品结论 → [#78](https://github.com/Oh-Agent-AI/oh-agent/issues/78) |

其他未结项：F42 Mecha 游戏内确认卡的真机对战验收（测试 City 无 apron）→ [#75](https://github.com/Oh-Agent-AI/oh-agent/issues/75)。

详细记录见 [RUN-01 验收记录 2026-12-09](RUN01_ACCEPTANCE_RECORD_2026-12-09.md)。
