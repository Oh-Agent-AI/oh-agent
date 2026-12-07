//! 正式隔离 Runner（RUN-01 SPEC v1.1）：把 PR-08 就绪的授权链接进生产调用链。
//!
//! 主体是两个：City webview 发起 `city.game.run.launch`（所有权锁 → 孤儿回收 →
//! prepare → 权限支持检查 → 原生 rfd 确认 → 事务内 activate），Runner 窗口
//! （label `city-run-<runId>`）只到达本模块的窄命令面（一次性 claim、冻结字节
//! read_chunk、状态轮询、时钟、停止）。授权的每一步判定都在可测的同步函数里；
//! tauri 命令入口只做窗口接线。信封自报的 runId 只用于与窗口 label 配对，绝不
//! 作为身份采信：字节与状态查询的 runId 一律由配对结果注入。Runner 自停是正常
//! 路径；Host 的周期清扫（sweep）负责握手超时、撤销兜底与强制关窗。
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Webview, WebviewWindow};

const RUNNER_WINDOW_PREFIX: &str = "city-run-";
/// Linux Runner WebView 的按 Run 存储根目录名（数据根下，见 apply_runner_webview_storage）。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const RUNNER_WEBVIEW_DIR: &str = "runner-webview";
/// 握手超时（SPEC v1.1 P0-2）：窗口创建后必须在此期限内 claim，否则视为未成功
/// 启动的残留，由 Host 清扫释放条目并关闭窗口，而不是占住运行槽 30 分钟。
const RUN_CLAIM_TIMEOUT_MS: u64 = 60_000;
/// RUN-01 Runner 实际提供的权限（SPEC v1.1 P1-5）：正式启动前拒绝声明之外的
/// 权限，绝不请用户批准一个没有实现的能力。storage.game、story、音频等由后续
/// 任务接线后在此扩充。
///
/// `entities.write.owned`（F13）：Runner 页面经 `startCodeGameRunV2` →
/// `CodeGameHostV2` 提供 entities 端口——只操作本次 Run 自己 spawn 的实体
///（EntityStoreV1，受 manifest `limits.maxEntities` 约束，dispose 时全部销毁），
/// 渲染进 Runner 自己的场景，不写 City 数据、不落盘。确认框逐条说明该范围。
/// `storage.game` 仍未接线（Runner 不注入 storage 端口），继续显式拒绝。
const SUPPORTED_RUN_PERMISSIONS: [&str; 5] = ["world.read", "roads.read", "input.read", "ui.hud", "entities.write.owned"];

/// Host 侧正式 Run 的状态：激活后的 Run 句柄（持有冻结字节与一次性 grant）
/// 加上进行中的启动守卫。条目离开注册表即 stop（Drop 释放 Run 行与活动槽）。
#[derive(Default)]
pub struct CityRunRegistry {
    runs: Mutex<BTreeMap<String, CityRunEntry>>,
    launching: Mutex<BTreeSet<String>>,
}

struct CityRunEntry {
    run: crate::city_runtime::ActivatedInstalledRun,
    claimed: bool,
    claim_deadline_ms: u64,
}

/// 进程级 Run 宿主所有权（SPEC v1.1 P0-1）：同一数据目录只允许一个进程持有
/// 宿主身份。实例 label 每次启动都从 `plugin-city-1` 重来，两个并发进程会互相
/// 同名；只有持有排他文件锁的进程才被允许回收“孤儿”，未持有的进程一律拒绝
/// 启动。持锁句柄存活整个进程生命周期，进程退出即释放。
static RUN_HOST_LOCK: Mutex<Option<(PathBuf, std::fs::File)>> = Mutex::new(None);

/// 非阻塞排他文件锁的结果（F21：跨平台，替代 Unix 专属的 rustix flock）。
#[derive(Debug, PartialEq, Eq)]
enum FileLockError { Busy, Unavailable }

/// 打开（必要时创建）锁文件并非阻塞取排他锁。用 std `File::try_lock`
///（Rust 1.89 稳定）：Unix 上是 flock，Windows 上是 LockFileEx——两端都是
/// 按句柄判定的强制互斥，Windows 不会被跳过。同进程内第二个句柄同样拿不到锁，
/// 测试据此模拟并发进程。
fn try_lock_exclusive(path: &Path) -> Result<std::fs::File, FileLockError> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
    let file = options.open(path).map_err(|_| FileLockError::Unavailable)?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(std::fs::TryLockError::WouldBlock) => Err(FileLockError::Busy),
        Err(std::fs::TryLockError::Error(_)) => Err(FileLockError::Unavailable),
    }
}

/// 该数据目录的宿主所有权：已持有（同路径）直接成功；未持有则非阻塞尝试，
/// 被其他进程占用返回 `game_run_host_busy`。
fn acquire_run_host_lock(home: &Path) -> Result<(), &'static str> {
    let path = home.join("state/creator/code-games/run-host.lock");
    if let Some(parent) = path.parent() { std::fs::create_dir_all(parent).map_err(|_| "storage_unavailable")?; }
    let mut guard = RUN_HOST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if guard.as_ref().is_some_and(|(locked, _)| *locked == path) { return Ok(()); }
    let file = try_lock_exclusive(&path).map_err(|error| match error {
        FileLockError::Busy => "game_run_host_busy",
        FileLockError::Unavailable => "storage_unavailable",
    })?;
    *guard = Some((path, file));
    Ok(())
}

impl CityRunRegistry {
    /// 绑定到该 City 实例、且仍在本进程注册表内的 runId（孤儿回收的存活名单）。
    fn live_run_ids(&self, city_instance: &str) -> Vec<String> {
        let runs = self.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        runs.values().filter(|entry| entry.run.city_instance() == city_instance)
            .filter_map(|entry| entry.run.run()["runId"].as_str().map(str::to_owned)).collect()
    }

    fn insert(&self, run_id: String, run: crate::city_runtime::ActivatedInstalledRun, now: u64) {
        let entry = CityRunEntry { run, claimed: false, claim_deadline_ms: now.saturating_add(RUN_CLAIM_TIMEOUT_MS) };
        self.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(run_id, entry);
    }

    /// 条目离开注册表即释放（Drop 兜底 stop）。
    fn release(&self, run_id: &str) {
        self.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(run_id);
    }

    /// retire 的可测核心：返回该 City 实例条目的窗口 label 并移出注册表。
    fn retire_labels(&self, city_instance: &str) -> Vec<String> {
        let run_ids = self.live_run_ids(city_instance);
        for run_id in &run_ids { self.release(run_id); }
        run_ids.iter().map(|run_id| format!("{RUNNER_WINDOW_PREFIX}{run_id}")).collect()
    }
}

/// RUN-01 Runner 实际提供的权限之外的声明（P1-5）：launch 在弹确认框之前调用，
/// 任何越权声明都以 `game_permission_unsupported` 显式拒绝。
pub(crate) fn unsupported_run_permissions(manifest: &Value) -> Vec<String> {
    let requested = crate::city_game_install::requested_permissions(manifest).unwrap_or_default();
    requested.into_iter().filter(|permission| !SUPPORTED_RUN_PERMISSIONS.contains(&permission.as_str())).collect()
}

/// 启动进行中守卫：无论成功、失败还是 panic，都把 city_instance 从守卫集合移除。
struct LaunchingGuard<'a> { set: &'a Mutex<BTreeSet<String>>, key: String }
impl Drop for LaunchingGuard<'_> {
    fn drop(&mut self) {
        self.set.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&self.key);
    }
}

/// launch payload 与 prepare 的入参完全一致（RUN-01 SPEC §5.2 步 1）。这里只做
/// 形状与 presentation 预检；权威校验（安装行、revision、入口、兼容性）在
/// prepare_installed_run 内部完成。
pub(crate) fn validate_launch_payload(payload: &Value) -> Result<(), &'static str> {
    let object = payload.as_object().ok_or("game_argument_invalid")?;
    if object.len() != 5 || !["installationId", "cityId", "expectedCityRevision", "entry", "presentation"]
        .iter().all(|key| object.contains_key(*key)) { return Err("game_argument_invalid"); }
    for key in ["installationId", "cityId", "entry"] {
        if object[key].as_str().is_none_or(|value| value.is_empty() || value.len() > 256) { return Err("game_argument_invalid"); }
    }
    if !object["expectedCityRevision"].is_u64() { return Err("game_argument_invalid"); }
    if object["presentation"].as_str() != Some("exclusive") { return Err("game_presentation_unsupported"); }
    Ok(())
}

/// 注入 Runner 窗口的引导参数：键集固定，绝不含 grant、权限清单或任何字节
///（RUN-01 SPEC §5.2 / T-R10）。
pub(crate) fn runner_bootstrap(run: &Value, city: &Value) -> Value {
    json!({"runId":run["runId"],"cityId":run["cityId"],"cityRevision":run["cityRevision"],"gameId":run["gameId"],
        "entry":run["entry"],"entryExport":run["entryExport"],"presentation":run["presentation"],
        "contentDigest":run["contentDigest"],
        "source":{"cityId":run["cityId"],"cityRevision":run["cityRevision"],"seed":city["seed"],
            "profile":city["profile"],"planPatch":city.get("planPatch").cloned().unwrap_or(Value::Null)}})
}

/// 应用命令闸门（RUN-01 SPEC §5.5）：隔离 Runner 窗口只能到达本模块命令面；
/// `plugin-*` webview 维持既有窄名单；其余窗口（工作台、Preview 等依赖的应用
/// 面命令）行为不变。
pub(crate) fn command_allowed(webview_label: &str, command: &str) -> bool {
    if webview_label.starts_with("plugin-") { return matches!(command, "plugin_message" | "plugin_request"); }
    if webview_label.starts_with(RUNNER_WINDOW_PREFIX) { return command == "city_game_run_request"; }
    true
}

/// 生产授权链（RUN-01 SPEC §5.2）：City webview 发起 → 孤儿回收 + prepare →
/// 原生 rfd 确认（期间不持有任何宿主锁）→ 事务内 activate → Runner 窗口。
/// 任一步失败都不留下 Run 行（confirm 前失败无行；activate 后失败条目 Drop 即 stop）。
pub async fn launch(app: AppHandle, webview: Webview, city_instance: String, payload: Value) -> Result<Value, &'static str> {
    validate_launch_payload(&payload)?;
    let registry = app.state::<CityRunRegistry>();
    {
        let mut launching = registry.launching.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if !launching.insert(city_instance.clone()) { return Err("game_activity_busy"); }
    }
    let _guard = LaunchingGuard { set: &registry.launching, key: city_instance.clone() };
    let home = crate::overview::data_home();
    let now = crate::creator_store::now_ms();
    let live = registry.live_run_ids(&city_instance);
    let prepared = {
        let home = home.clone();
        let payload = payload.clone();
        let city_instance = city_instance.clone();
        tauri::async_runtime::spawn_blocking(move || {
            // 所有权锁（v1.1 P0-1）先行：未持有宿主身份的进程既不回收孤儿也不启动。
            acquire_run_host_lock(&home)?;
            crate::city_runtime::reconcile_orphan_installed_runs(&home, &city_instance, &live)?;
            let prepared = crate::city_runtime::prepare_installed_run(&home, &city_instance, &payload, now)?;
            // 权限支持检查（v1.1 P1-5）在确认框之前：越权声明显式拒绝，绝不请
            // 用户批准一个没有实现的能力。
            if !unsupported_run_permissions(prepared.manifest()).is_empty() { return Err("game_permission_unsupported"); }
            Ok(prepared)
        }).await.map_err(|_| "creator_store_unavailable")?
    }?;
    // 原生 rfd 确认（期间不持有任何宿主锁）。
    let approved = prepared.confirm_in_city(&webview).await?;
    let activated = {
        let city_instance = city_instance.clone();
        tauri::async_runtime::spawn_blocking(move || approved.activate(&city_instance, crate::creator_store::now_ms()))
            .await.map_err(|_| "creator_store_unavailable")?
    }?;
    let run_id = activated.run()["runId"].as_str().ok_or("game_run_mismatch")?.to_owned();
    let summary = activated.run().clone();
    let bootstrap = {
        let city_id = activated.run()["cityId"].as_str().ok_or("game_run_mismatch")?;
        let revision = activated.run()["cityRevision"].as_u64().ok_or("game_run_mismatch")?;
        let city = crate::creator_cities::read_city_revision(&home, city_id, revision)
            .map_err(|_| "run_city_source_unavailable")?;
        runner_bootstrap(activated.run(), &city)
    };
    registry.insert(run_id.clone(), activated, now);
    if let Err(error) = open(&app, &run_id, &bootstrap) {
        registry.release(&run_id);
        return Err(error);
    }
    Ok(summary)
}

fn open(app: &AppHandle, run_id: &str, bootstrap: &Value) -> Result<(), &'static str> {
    let window_label = format!("{RUNNER_WINDOW_PREFIX}{run_id}");
    let bootstrap = serde_json::to_string(bootstrap).map_err(|_| "run_request_invalid")?;
    let script = format!("window.__AV_RUN_ID__={};window.__AV_PLUGIN_INSTANCE__={};window.__AV_RUN_BOOT__={};",
        serde_json::to_string(run_id).map_err(|_| "run_request_invalid")?,
        serde_json::to_string(&window_label).map_err(|_| "run_request_invalid")?, bootstrap);
    let builder = tauri::WebviewWindowBuilder::new(app, &window_label,
        tauri::WebviewUrl::App("plugins/AgentCity.plugin/ui/run.html".into()))
        .title("City Game")
        .inner_size(1100.0, 760.0);
    apply_runner_webview_storage(app, run_id, builder)?
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        // 导航边界（SPEC v1.1 P0-3 的一部分）：Runner 窗口只允许应用自身页面
        // 与空页；第三方游戏代码把页面导航到任意 URL 的尝试一律拒绝。IPC/文件/
        // 网络的其余边界见 SPEC §5.6，本窗口不因此宣称完整沙箱。
        .on_navigation(|url| url.as_str() == "about:blank"
            || url.scheme() == "tauri" && url.host_str() == Some("localhost")
            || url.scheme() == "http" && url.host_str() == Some("tauri.localhost")
            || url.scheme() == "https" && url.host_str() == Some("tauri.localhost"))
        .initialization_script(&script)
        .build().map_err(|_| "run_window_unavailable")?;
    Ok(())
}

#[tauri::command]
pub async fn city_game_run_request(window: WebviewWindow, request: Value) -> Result<Value, String> {
    let label = window.label().to_owned();
    if request.get("command").and_then(Value::as_str) == Some("close") {
        paired_run_id(&label, &request)?;
        window.close().map_err(|_| "run_window_unavailable".to_string())?;
        return Ok(json!({"ok":true}));
    }
    let home = crate::overview::data_home();
    handle_run_request(&window.state::<CityRunRegistry>(), &home, &label, &request).map_err(str::to_owned)
}

/// label↔runId 配对（RUN-01 SPEC §5.3 的第一道防线）：跨窗口伪造一律拒绝。
fn paired_run_id(window_label: &str, request: &Value) -> Result<String, &'static str> {
    let run_id = request.get("runId").and_then(Value::as_str)
        .filter(|value| !value.is_empty() && value.len() <= 128).ok_or("run_request_invalid")?;
    if window_label != format!("{RUNNER_WINDOW_PREFIX}{run_id}") { return Err("game_run_mismatch"); }
    Ok(run_id.to_owned())
}

/// Runner 命令面的判定核心（RUN-01 SPEC §5.3）：配对、command / method / message
/// 三层窄名单与宿主派发都在这个可测的同步函数里。home 由调用方显式传入，
/// 不读进程全局状态。
pub(crate) fn handle_run_request(registry: &CityRunRegistry, home: &Path, window_label: &str, request: &Value) -> Result<Value, &'static str> {
    let run_id = paired_run_id(window_label, request)?;
    let command = request.get("command").and_then(Value::as_str).ok_or("run_request_invalid")?;
    match command {
        "claim" => {
            let mut runs = registry.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(entry) = runs.get_mut(&run_id) else { return Err("game_run_authorization_required"); };
            let instance = entry.run.city_instance().to_owned();
            let grant = entry.run.take_grant(&instance, &run_id, crate::creator_store::now_ms())?;
            entry.claimed = true;
            Ok(json!({"run":entry.run.run(),"grant":grant,"manifest":entry.run.manifest(),
                "contentDigest":entry.run.run()["contentDigest"]}))
        }
        "plugin_request" => {
            let call = request.get("args").and_then(|args| args.get("request")).cloned().ok_or("run_request_invalid")?;
            let method = call.get("method").and_then(Value::as_str).ok_or("run_request_invalid")?;
            let payload = call.get("payload").cloned().unwrap_or_else(|| json!({}));
            let result = run_plugin_request(registry, home, &run_id, method, payload);
            Ok(match result {
                Ok(value) => json!({"version":1,"requestId":call["requestId"],"ok":true,"result":value}),
                Err(code) => json!({"version":1,"requestId":call["requestId"],"ok":false,"error":{"code":code}}),
            })
        }
        "plugin_message" => {
            let message = request.get("args").and_then(|args| args.get("message")).cloned().ok_or("run_request_invalid")?;
            match message.get("type").and_then(Value::as_str) {
                // 有界技术状态只进宿主日志，不新增持久化状态（RUN-01 SPEC §5.3）。
                Some("code-game.state") => {
                    let state = message.get("state").cloned().unwrap_or_else(|| json!({}));
                    let status = state.get("status").and_then(Value::as_str).unwrap_or_default();
                    let reason: String = state.get("reason").and_then(Value::as_str).unwrap_or_default()
                        .chars().take(120).collect();
                    agent_vitals_runtime::logging::log_info("city_run", &format!("state run={run_id} status={status} reason={reason}"));
                    if matches!(status, "finished" | "error") { registry.release(&run_id); }
                    Ok(json!({"ok":true}))
                }
                Some("plugin.performance") => Ok(json!({"ok":true})),
                _ => Err("run_message_unavailable"),
            }
        }
        _ => Err("run_command_unavailable"),
    }
}

/// Runner 的 plugin_request 白名单（RUN-01 SPEC §5.3）：字节只出自内存冻结的
/// SealedBuild 且每次重查绑定；状态轮询复用 read_run（含撤销落库）；stop 幂等
/// 且保留条目（窗口关闭时 Drop 对已停 Run 是 no-op）；时钟限定本 Run 的城市。
fn run_plugin_request(registry: &CityRunRegistry, home: &Path, run_id: &str, method: &str, mut payload: Value) -> Result<Value, &'static str> {
    match method {
        "city.game.run.bytes" => {
            if !payload.as_object().is_some_and(|object| object.len() == 2 && object.contains_key("path") && object.contains_key("offset")) {
                return Err("game_argument_invalid");
            }
            let mut runs = registry.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(entry) = runs.get_mut(run_id) else { return Err("game_run_authorization_required") };
            let path = payload["path"].as_str().ok_or("game_argument_invalid")?;
            let offset = payload["offset"].as_u64().ok_or("game_argument_invalid")?;
            let instance = entry.run.city_instance().to_owned();
            entry.run.read_chunk(&instance, run_id, path, offset, crate::creator_store::now_ms())
        }
        "city.game.run.read" => {
            payload["runId"] = json!(run_id);
            let instance = bound_instance(registry, run_id)?;
            crate::city_runtime::read_run(home, &instance, &payload)
        }
        "city.game.run.stop" => {
            payload["runId"] = json!(run_id);
            let mut runs = registry.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(entry) = runs.get_mut(run_id) else { return Err("game_run_authorization_required") };
            entry.run.stop()
        }
        "city.time.read" => {
            let city_id = bound_city_id(registry, run_id)?;
            if payload.get("cityId").and_then(Value::as_str) != Some(city_id.as_str()) { return Err("game_run_mismatch"); }
            crate::city_runtime::read_clock(home, &payload)
        }
        _ => Err("run_method_unavailable"),
    }
}

fn bound_instance(registry: &CityRunRegistry, run_id: &str) -> Result<String, &'static str> {
    let runs = registry.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(entry) = runs.get(run_id) else { return Err("game_run_authorization_required") };
    Ok(entry.run.city_instance().to_owned())
}

fn bound_city_id(registry: &CityRunRegistry, run_id: &str) -> Result<String, &'static str> {
    let runs = registry.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(entry) = runs.get(run_id) else { return Err("game_run_authorization_required") };
    Ok(entry.run.run()["cityId"].as_str().ok_or("game_run_mismatch")?.to_owned())
}

/// City / Runner 窗口销毁时的释放入口：条目离开注册表即 stop（Drop）。
pub(crate) fn close_for_window(app: &AppHandle, window_label: &str) {
    let Some(run_id) = window_label.strip_prefix(RUNNER_WINDOW_PREFIX) else { return };
    app.state::<CityRunRegistry>().release(run_id);
    #[cfg(target_os = "linux")]
    {
        let held = RUNNER_WEBVIEW_LOCKS.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(run_id);
        // WebKit 进程可能还在收尾；删不掉的残留由下一次 open 的清扫兜底。
        if let Some((root, lock)) = held { release_runner_webview_dir(&root, run_id, lock); }
    }
    let _ = app;
}

/// 本进程持有的 Runner WebView 目录锁（runId → (root, 锁句柄)）。窗口销毁时
/// 释放；进程崩溃时由 OS 释放，下一次 open 的清扫才可能删除该目录。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
static RUNNER_WEBVIEW_LOCKS: Mutex<BTreeMap<String, (PathBuf, std::fs::File)>> = Mutex::new(BTreeMap::new());

/// Runner WebView 存储的平台差异（F19，RUN-01 Linux 真机验收）。
///
/// Linux WebKitGTK：`.incognito(true)` 让 wry 丢弃共享 WebContext 另建临时
/// 上下文，tauri-runtime-wry 随之跳过 custom protocol 注册，`tauri://localhost/
/// …/run.html` 没有处理器，WebKit 显示 "The URL can't be shown"（与
/// `plugin_host::apply_plugin_webview_platform` 修过的是同一个坑）。这里给
/// **每个 Run** 一个独立的 data directory 并关闭 incognito：协议得以注册，
/// 存储仍按 Run 隔离——不与工作台、插件或其他 Run 共用 OS 用户级存储（F1）。
///
/// 隔离范围（PR #71 review）：根目录在**有效数据根**（AGENT_VITALS_HOME /
/// `overview::data_home()`）之下，而不是 OS 用户级 app cache，不同 HOME 的
/// 进程永远看不到彼此的目录；同一根下每个 Run 目录还有一把排他锁
///（`<runId>.lock`），清扫只删能拿到锁的目录，存活 Runner 的数据绝不会被删。
/// macOS / Windows 没有这个跳过，保持非持久存储。
fn apply_runner_webview_storage<'a>(app: &AppHandle, run_id: &str,
    builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, AppHandle>) -> Result<tauri::WebviewWindowBuilder<'a, tauri::Wry, AppHandle>, &'static str> {
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        let root = runner_webview_root(&crate::overview::data_home());
        purge_stale_runner_webview_dirs(&root, run_id);
        let (dir, lock) = claim_runner_webview_dir(&root, run_id).inspect_err(|error| {
            agent_vitals_runtime::logging::log_warn("city_run", &format!("runner webview data dir: {error}"));
        })?;
        RUNNER_WEBVIEW_LOCKS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(run_id.to_owned(), (root, lock));
        Ok(builder.data_directory(dir).incognito(false))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, run_id);
        Ok(builder.incognito(true))
    }
}

/// 按数据根划分的 Runner WebView 存储根：`<home>/state/creator/code-games/runner-webview`。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn runner_webview_root(home: &Path) -> PathBuf {
    home.join("state/creator/code-games").join(RUNNER_WEBVIEW_DIR)
}

/// Runner WebView 存储目录：`<root>/<runId>`。runId 只接受
/// `[A-Za-z0-9_-]`（1..=128），拒绝任何路径成分，目录永远落在 root 之下。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn runner_webview_data_dir(root: &Path, run_id: &str) -> Option<PathBuf> {
    let valid = !run_id.is_empty() && run_id.len() <= 128
        && run_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    valid.then(|| root.join(run_id))
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn runner_webview_lock_path(root: &Path, run_id: &str) -> Option<PathBuf> {
    runner_webview_data_dir(root, run_id).map(|_| root.join(format!("{run_id}.lock")))
}

/// 为即将打开的 Run 取得目录：先拿 `<runId>.lock` 排他锁（被占用即拒绝，绝不
/// 抢别人的目录），再清空同名残留并新建，保证每次 Run 从空存储开始。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn claim_runner_webview_dir(root: &Path, run_id: &str) -> Result<(PathBuf, std::fs::File), &'static str> {
    let dir = runner_webview_data_dir(root, run_id).ok_or("run_request_invalid")?;
    let lock_path = runner_webview_lock_path(root, run_id).ok_or("run_request_invalid")?;
    std::fs::create_dir_all(root).map_err(|_| "run_window_unavailable")?;
    let lock = try_lock_exclusive(&lock_path).map_err(|_| "run_window_unavailable")?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|_| "run_window_unavailable")?;
    Ok((dir, lock))
}

/// 窗口销毁：删除目录与锁文件，再放锁。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn release_runner_webview_dir(root: &Path, run_id: &str, lock: std::fs::File) {
    if let Some(dir) = runner_webview_data_dir(root, run_id) { let _ = std::fs::remove_dir_all(dir); }
    if let Some(path) = runner_webview_lock_path(root, run_id) { let _ = std::fs::remove_file(path); }
    drop(lock);
}

/// 清扫残留（崩溃或删除失败留下的）：只动 root 下名字合法的子目录，`keep`
/// 是即将打开的 Run；只有能拿到 `<runId>.lock` 排他锁的目录才删——锁被任何
/// 进程（含本进程的其他句柄）持有即视为存活 Runner，原样保留。
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn purge_stale_runner_webview_dirs(root: &Path, keep: &str) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name == keep || runner_webview_data_dir(root, name).is_none() { continue; }
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) { continue; }
        let Some(lock_path) = runner_webview_lock_path(root, name) else { continue };
        let Ok(lock) = try_lock_exclusive(&lock_path) else { continue };
        release_runner_webview_dir(root, name, lock);
    }
}

/// City 实例被移除（既有 finalize_retired_city_runs 的补充步骤）：释放该实例的
/// 注册表条目并关闭其 Runner 窗口。DB 侧落停由 finalize_retired_city_runs 完成；
/// 条目 Drop 对已停 Run 幂等。
pub(crate) fn retire_city_instance(app: &AppHandle, city_instance: &str) {
    let labels = app.state::<CityRunRegistry>().retire_labels(city_instance);
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) { let _ = window.close(); }
    }
}

/// Host 主导清理的判定核心（SPEC v1.1 P0-2）：Runner 自停是正常路径，这里是
/// 兜底——未在期限内 claim 的窗口、绑定已失效的 claimed Run（撤销、过期、停
/// 用）由 Host 释放条目；Runner 死循环或忽略撤销时，配套的强制关窗仍然生效。
/// read 失败（存储瞬时不可用）不误杀，下个周期重试。可测核心返回被释放的
/// runId；`sweep_pending` 负责关闭窗口与日志。
pub(crate) fn sweep_expired_runs(registry: &CityRunRegistry, home: &Path, now: u64) -> Vec<String> {
    let mut expired = Vec::new();
    {
        let runs = registry.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for (run_id, entry) in runs.iter() {
            if !entry.claimed && now > entry.claim_deadline_ms { expired.push(run_id.clone()); continue; }
            if entry.claimed {
                let payload = json!({"runId": run_id});
                if let Ok(status) = crate::city_runtime::read_run(home, entry.run.city_instance(), &payload) {
                    if status["status"].as_str() != Some("active") { expired.push(run_id.clone()); }
                }
            }
        }
    }
    for run_id in &expired { registry.release(run_id); }
    expired
}

/// 清扫的应用臂：在主线程调用（窗口关闭要求主线程），配合 lib.rs 的周期 tick。
pub(crate) fn sweep_pending(app: &AppHandle, now: u64) {
    let registry = app.state::<CityRunRegistry>();
    let expired = {
        let home = crate::overview::data_home();
        sweep_expired_runs(&registry, &home, now)
    };
    for run_id in expired {
        let label = format!("{RUNNER_WINDOW_PREFIX}{run_id}");
        if let Some(window) = app.get_webview_window(&label) { let _ = window.close(); }
        agent_vitals_runtime::logging::log_info("city_run", &format!("sweep released run={run_id}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::creator_store::{bytes_digest, canonical_json, database, new_id, now_ms};
    use std::path::Path;

    fn temp_home(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("{tag}-{}-{}", now_ms(), std::process::id()))
    }

    /// 与 city_game_install / preset_games 测试同款夹具：写一个可核验的 V2 密封
    /// 构建并装进一座带 drive 锚点的 Registry 城市。
    fn write_build(home: &Path, game_id: &str, version: &str) -> String {
        let manifest = json!({"schemaVersion":2,"kind":"code-game","gameId":game_id,"displayName":"Runner Test","version":version,
            "entry":"src/index.ts","sdk":{"name":"@oh-agent/city-game-sdk","apiMajor":2},"world":{"requiredCapabilities":["world.snapshot","roads.graph"],"binding":"capability-based"},
            "citySdk":{"name":"@oh-agent/city-sdk","schemaMajor":2},"render":{"compatibleProfiles":[]},
            "presentation":{"supported":["exclusive"],"default":"exclusive"},"entries":[{"id":"main","export":"default","presentation":["exclusive"]}],
            "permissions":["world.read","roads.read"],"limits":{"maxEntities":1,"maxProjectiles":0},"assets":[]});
        let bundle = b"export default {}";
        let map = b"{}";
        let manifest_digest = bytes_digest(canonical_json(&manifest).unwrap().as_bytes());
        let bundle_digest = bytes_digest(bundle);
        let map_digest = bytes_digest(map);
        let content_digest = bytes_digest(canonical_json(&json!({"manifestDigest":manifest_digest,"bundleDigest":bundle_digest,
            "sourceMapDigest":map_digest,"assetDigests":{}})).unwrap().as_bytes());
        let identity = json!({"domain":"oh-agent-code-game-build-v2","gameId":game_id,"gameVersion":version,
            "manifestDigest":manifest_digest,"contentDigest":content_digest,"sourceRevision":"source","sdkVersion":"1","toolchainVersion":"tool"});
        let build_id = bytes_digest(canonical_json(&identity).unwrap().as_bytes()).trim_start_matches("sha256:").to_string();
        let root = home.join("code-games/builds").join(&build_id);
        std::fs::create_dir_all(&root).unwrap();
        let record = json!({"schemaVersion":2,"kind":"code-game-build","buildId":build_id,"gameId":game_id,"gameVersion":version,
            "manifestSchemaVersion":2,"sdk":manifest["sdk"],"entry":"src/index.ts","bundle":"game.js","byteLength":bundle.len(),
            "bundleDigest":bundle_digest,"sourceMapDigest":map_digest,"manifestDigest":manifest_digest,"assetDigests":{},
            "contentDigest":content_digest,"sourceRevision":"source","sdkVersion":"1","toolchainVersion":"tool","bundler":"test"});
        std::fs::write(root.join("manifest.json"), serde_json::to_vec(&manifest).unwrap()).unwrap();
        std::fs::write(root.join("game.js"), bundle).unwrap();
        std::fs::write(root.join("game.js.map"), map).unwrap();
        std::fs::write(root.join("build.json"), serde_json::to_vec(&record).unwrap()).unwrap();
        build_id
    }

    fn create_install_city(home: &Path, name: &str, operation: &str) -> Value {
        let profile = json!({"schemaVersion":1,"id":"desert","version":1,"biome":"arid",
            "geography":{"generator":"arid-dunes-v1","parameters":{"dunes":{"duneScale":190,"duneAmplitude":11,"orientationDeg":18}}},
            "visuals":{"themeId":"desert"}});
        let city = crate::creator_cities::create_city(home, "local", operation, name, 42, &profile).unwrap();
        let city_id = city["cityId"].as_str().unwrap();
        let revision = city["revision"].as_u64().unwrap();
        let db = database(home).unwrap();
        let snapshot = json!({"layout":{"anchors":[{"id":"road-spawn:a","capabilities":["drive"]}]}});
        db.execute("INSERT INTO creator_city_layouts_v2(city_id,city_revision,world_revision,layout_id,snapshot_json,snapshot_digest,created_at_ms)
            VALUES (?1,?2,'world-1','layout-1',?3,'digest',1)", rusqlite::params![city_id, revision, snapshot.to_string()]).unwrap();
        city
    }

    fn install(home: &Path, build_id: &str, city: &Value, operation: &str) -> Value {
        let request = json!({"buildId":build_id,"targetCityId":city["cityId"],"expectedCityRevision":city["revision"],
            "operationId":format!("{operation}-preview"),"runAfterInstall":false,"replaceCurrentView":false,"allowOfficialStoryWrites":false});
        let checked = crate::city_game_install::preview(home, &request).unwrap();
        crate::city_game_install::commit(home, &json!({"previewId":checked["previewId"],"operationId":format!("{operation}-commit")})).unwrap()
    }

    /// prepare → approve_for_test → activate 的测试快捷链（不依赖 rfd）。
    fn activate_run(home: &Path, city: &Value, installation: &Value, city_instance: &str, now: u64) -> crate::city_runtime::ActivatedInstalledRun {
        let launch = json!({"installationId":installation["installationId"],"cityId":city["cityId"],
            "expectedCityRevision":city["revision"],"entry":"main","presentation":"exclusive"});
        crate::city_runtime::prepare_installed_run(home, city_instance, &launch, now).unwrap()
            .approve_for_test(Some(&["world.read", "roads.read"])).unwrap()
            .activate(city_instance, now).unwrap()
    }

    fn cas_game_js(home: &Path, build_id: &str) -> std::path::PathBuf {
        home.join("code-games").join("builds").join(build_id).join("game.js")
    }

    fn run_request(run_id: &str, command: &str, args: Value) -> Value {
        json!({"runId":run_id,"command":command,"args":args})
    }

    fn bytes_request(run_id: &str) -> Value {
        run_request(run_id, "plugin_request", json!({"request":{"requestId":"req-bytes","method":"city.game.run.bytes",
            "payload":{"path":"game.js","offset":0}}}))
    }

    fn status_request(run_id: &str) -> Value {
        run_request(run_id, "plugin_request", json!({"request":{"requestId":"req-read","method":"city.game.run.read","payload":{}}}))
    }

    /// T-R1：launch payload 键集精确匹配；overlay 在 prepare 之前被拒。
    #[test]
    fn launch_payload_requires_exact_keys_and_exclusive_presentation() {
        let base = json!({"installationId":"inst-1","cityId":"city:one","expectedCityRevision":3,"entry":"main","presentation":"exclusive"});
        assert_eq!(validate_launch_payload(&base), Ok(()));
        let overlay = json!({"installationId":"inst-1","cityId":"city:one","expectedCityRevision":3,"entry":"main","presentation":"overlay"});
        assert_eq!(validate_launch_payload(&overlay), Err("game_presentation_unsupported"));
        for mutated in [
            json!({"installationId":"inst-1","cityId":"city:one","expectedCityRevision":3,"entry":"main"}),
            json!({"installationId":"inst-1","cityId":"city:one","expectedCityRevision":3,"entry":"main","presentation":"exclusive","extra":1}),
            json!({"installationId":"inst-1","cityId":"city:one","expectedCityRevision":"3","entry":"main","presentation":"exclusive"}),
            json!({"installationId":"","cityId":"city:one","expectedCityRevision":3,"entry":"main","presentation":"exclusive"}),
            Value::Null,
        ] {
            assert!(validate_launch_payload(&mutated).is_err(), "{mutated}");
        }
    }

    /// T-R10：bootstrap 键集固定，且不含 grant、权限、字节。
    #[test]
    fn runner_bootstrap_has_a_fixed_key_set_without_authorization_or_bytes() {
        let run = json!({"runId":"game-run-1","cityId":"city:one","cityRevision":7,"gameId":"game.test",
            "entry":"main","entryExport":"default","presentation":"exclusive","contentDigest":"sha256:abc",
            "playerScope":{"playerId":"p","kind":"local-profile"}});
        let city = json!({"seed":42,"profile":{"schemaVersion":1},"planPatch":{"seed":42}});
        let bootstrap = runner_bootstrap(&run, &city);
        let keys: Vec<&str> = bootstrap.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(keys, ["runId","cityId","cityRevision","gameId","entry","entryExport","presentation","contentDigest","source"]);
        let source = bootstrap["source"].as_object().unwrap();
        assert_eq!(source.keys().map(String::as_str).collect::<Vec<_>>(), ["cityId","cityRevision","seed","profile","planPatch"]);
        let text = bootstrap.to_string();
        assert!(!text.contains("grant") && !text.contains("grantedPermissions") && !text.contains("contentBase64"));
    }

    /// T-R9：命令闸门三类矩阵。
    #[test]
    fn command_gate_scopes_plugin_and_runner_webviews() {
        for command in ["plugin_message", "plugin_request"] {
            assert!(command_allowed("plugin-city-3", command));
            assert!(!command_allowed("plugin-city-3", "city_game_run_request"));
            assert!(!command_allowed("plugin-city-3", "plugin_open"));
        }
        assert!(command_allowed("city-run-game-run-1", "city_game_run_request"));
        for command in ["plugin_request", "plugin_message", "code_game_preview_request", "plugin_open"] {
            assert!(!command_allowed("city-run-game-run-1", command), "{command}");
        }
        assert!(command_allowed("workbench", "plugin_open"));
        assert!(command_allowed("code-preview-x", "code_game_preview_request"));
    }

    /// T-R3 + T-R6 + I-2：claim 一次性；label 不配对整体拒绝；伪造 method /
    /// message / command 走窄名单拒绝；time.read 带别的城市得 mismatch。
    #[test]
    fn runner_surface_pairs_labels_and_allowlists_commands_methods_and_messages() {
        let home = temp_home("city-run-surface");
        let build_id = write_build(&home, "community.runner-surface", "1.0.0");
        let city = create_install_city(&home, "Runner Surface", "city-create");
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let installation = install(&home, &build_id, &city, "surface");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, now);

        // label ≠ city-run-<runId>：整体拒绝（伪造窗口）。
        for label in ["code-preview-x", "city-run-other", "plugin-city-1"] {
            assert_eq!(handle_run_request(&registry, &home, label, &bytes_request(&run_id)).unwrap_err(), "game_run_mismatch");
        }
        // claim：拿到 grant；重复 claim 得 authorization_required（一次性）。
        let claim = handle_run_request(&registry, &home, &format!("city-run-{run_id}"), &run_request(&run_id, "claim", json!({}))).unwrap();
        assert_eq!(claim["grant"]["runId"], json!(run_id));
        assert_eq!(claim["run"]["runId"], json!(run_id));
        assert_eq!(claim["manifest"]["gameId"], json!("community.runner-surface"));
        assert_eq!(claim["contentDigest"], json!(claim["run"]["contentDigest"]));
        assert_eq!(handle_run_request(&registry, &home, &format!("city-run-{run_id}"), &run_request(&run_id, "claim", json!({}))).unwrap_err(), "game_run_authorization_required");
        // 不存在的条目同样拒绝。
        assert_eq!(handle_run_request(&registry, &home, "city-run-game-run-none", &run_request("game-run-none", "claim", json!({}))).unwrap_err(), "game_run_authorization_required");

        let label = format!("city-run-{run_id}");
        // method / message / command 窄名单。
        let denied = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
            json!({"request":{"requestId":"forged","method":"city.story.commit","payload":{"runId":run_id}}}))
        ).unwrap();
        assert_eq!(denied["ok"], false);
        assert_eq!(denied["error"]["code"], "run_method_unavailable");
        for method in ["city.game.run.start", "city.game.run.launch", "plugin.storage.game.put", "city.code.preview.next"] {
            let forged = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
                json!({"request":{"requestId":"f","method":method,"payload":{}}}))).unwrap();
            assert_eq!(forged["error"]["code"], "run_method_unavailable", "{method}");
        }
        assert_eq!(handle_run_request(&registry, &home, &label, &run_request(&run_id, "other", json!({}))).unwrap_err(), "run_command_unavailable");
        let message = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_message",
            json!({"message":{"type":"city.snapshot.export"}}))).unwrap_err();
        assert_eq!(message, "run_message_unavailable");
        // time.read 带别的 cityId → mismatch；本 cityId → 正常信封。
        let wrong_city = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
            json!({"request":{"requestId":"t1","method":"city.time.read","payload":{"cityId":"city:other"}}}))).unwrap();
        assert_eq!(wrong_city["error"]["code"], "game_run_mismatch");
        let clock = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
            json!({"request":{"requestId":"t2","method":"city.time.read","payload":{"cityId":city_id}}}))).unwrap();
        assert_eq!(clock["ok"], true);
        assert_eq!(clock["requestId"], json!("t2"));
        // bytes payload 形状：缺 offset / 多余键 → 形状拒绝。
        let malformed = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
            json!({"request":{"requestId":"b","method":"city.game.run.bytes","payload":{"path":"game.js"}}}))).unwrap();
        assert_eq!(malformed["error"]["code"], "game_argument_invalid");
        std::fs::remove_dir_all(home).ok();
    }

    /// T-R4 + T-R5 + I-3/I-4：activate 后篡改 CAS 目录，Runner 读到的字节不变；
    /// City revision 变化与安装停用两种撤销都让轮询落停并切断字节。
    #[test]
    fn frozen_bytes_survive_tampering_and_revocations_cut_the_runner_off() {
        let home = temp_home("city-run-frozen");
        let build_id = write_build(&home, "community.runner-frozen", "1.0.0");
        let city = create_install_city(&home, "Runner Frozen", "city-create");
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let revision = city["revision"].as_u64().unwrap();
        let installation = install(&home, &build_id, &city, "frozen");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, now);
        let label = format!("city-run-{run_id}");

        std::fs::write(cas_game_js(&home, &build_id), b"tampered").unwrap();
        let chunk = handle_run_request(&registry, &home, &label, &bytes_request(&run_id)).unwrap();
        assert_eq!(chunk["ok"], true);
        assert_eq!(chunk["result"]["contentBase64"], json!("ZXhwb3J0IGRlZmF1bHQge30="));
        assert_eq!(chunk["result"]["complete"], true);

        // City revision 变化：轮询把 Run 落停，随后的字节读被切断。
        let db = database(&home).unwrap();
        db.execute("UPDATE creator_cities SET revision=?2,document_json=json_set(document_json,'$.revision',?2) WHERE city_id=?1",
            rusqlite::params![city_id, revision + 1]).unwrap();
        let status = handle_run_request(&registry, &home, &label, &status_request(&run_id)).unwrap();
        assert_eq!(status["ok"], true);
        assert_eq!(status["result"]["status"], "stopped");
        let cut = handle_run_request(&registry, &home, &label, &bytes_request(&run_id)).unwrap();
        assert_eq!(cut["error"]["code"], "game_run_cancelled");

        // 安装停用的撤销（复原 CAS 字节、restore revision 后重建，再走 deactivate 路径）。
        std::fs::write(cas_game_js(&home, &build_id), b"export default {}").unwrap();
        db.execute("UPDATE creator_cities SET revision=?2,document_json=json_set(document_json,'$.revision',?2) WHERE city_id=?1",
            rusqlite::params![city_id, revision]).unwrap();
        let second = activate_run(&home, &city, &installation, "city-instance", now);
        let second_id = second.run()["runId"].as_str().unwrap().to_owned();
        registry.insert(second_id.clone(), second, now);
        let second_label = format!("city-run-{second_id}");
        let deactivation = json!({"installationId":installation["installationId"],"cityId":city_id,"buildId":build_id,
            "action":"disable","expectedUpdatedAtMs":crate::city_game_install::list(&home, &json!({"cityId":city_id})).unwrap()["installations"][0]["updatedAtMs"],
            "operationId":"disable-run"});
        let disabled = crate::creator_projects::dispatch_as(&home, "local-profile-v1", "studio-test", "creator.code.install.deactivate", &deactivation).unwrap();
        assert_eq!(disabled["status"], "disabled");
        let status = handle_run_request(&registry, &home, &second_label, &status_request(&second_id)).unwrap();
        assert_eq!(status["result"]["status"], "stopped");
        let cut = handle_run_request(&registry, &home, &second_label, &bytes_request(&second_id)).unwrap();
        assert_eq!(cut["error"]["code"], "game_run_cancelled");
        std::fs::remove_dir_all(home).ok();
    }

    /// T-R7 + I-7：条目离开注册表即 stop；活动槽释放后同一实例可再次 activate。
    #[test]
    fn releasing_the_registry_entry_stops_the_run_and_frees_the_slot() {
        let home = temp_home("city-run-release");
        let build_id = write_build(&home, "community.runner-release", "1.0.0");
        let city = create_install_city(&home, "Runner Release", "city-create");
        let installation = install(&home, &build_id, &city, "release");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, now);
        registry.release(&run_id);
        let db = database(&home).unwrap();
        let (status, slot): (String, Option<String>) = db.query_row(
            "SELECT status,active_slot FROM city_game_runs WHERE run_id=?1", [&run_id],
            |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        assert_eq!(status, "stopped");
        assert_eq!(slot, None);
        // 同一实例可以再次启动（槽已释放）。
        let again = activate_run(&home, &city, &installation, "city-instance", now);
        assert_eq!(again.run()["runId"].as_str().is_some(), true);
        std::fs::remove_dir_all(home).ok();
    }

    /// T-R8 + I-8：retire_labels 只释放该 City 实例的条目；其余实例不受影响。
    #[test]
    fn retiring_a_city_instance_releases_only_its_own_entries() {
        let home = temp_home("city-run-retire");
        let build_id = write_build(&home, "community.runner-retire", "1.0.0");
        let city = create_install_city(&home, "Runner Retire", "city-create");
        let installation = install(&home, &build_id, &city, "retire");
        let now = now_ms();
        let mine = activate_run(&home, &city, &installation, "city-instance-a", now);
        let other = activate_run(&home, &city, &installation, "city-instance-b", now);
        let mine_id = mine.run()["runId"].as_str().unwrap().to_owned();
        let other_id = other.run()["runId"].as_str().unwrap().to_owned();
        let registry = CityRunRegistry::default();
        registry.insert(mine_id.clone(), mine, now);
        registry.insert(other_id.clone(), other, now);
        let labels = registry.retire_labels("city-instance-a");
        assert_eq!(labels, vec![format!("city-run-{mine_id}")]);
        let db = database(&home).unwrap();
        let mine_status: String = db.query_row("SELECT status FROM city_game_runs WHERE run_id=?1", [&mine_id], |row| row.get(0)).unwrap();
        let other_status: String = db.query_row("SELECT status FROM city_game_runs WHERE run_id=?1", [&other_id], |row| row.get(0)).unwrap();
        assert_eq!(mine_status, "stopped");
        assert_eq!(other_status, "active");
        std::fs::remove_dir_all(home).ok();
    }

    /// T-R12：孤儿回收只清掉本实例不在存活名单里的已安装 Run；自由 Run、别的
    /// 实例与存活名单内的 Run 不受影响。同一实例的 active_slot 唯一，因此夹具
    /// 分阶段构造：先用存活名单保护孤儿，再清空名单验证回收。
    #[test]
    fn orphan_reconciliation_retires_only_unserved_installed_runs() {
        let home = temp_home("city-run-orphans");
        let now = now_ms();
        let db = database(&home).unwrap();
        let orphan_id = new_id("game-run").unwrap();
        // 孤儿：本实例上的 active 已安装 Run（模拟上一进程的崩溃残留，持有槽）。
        db.execute("INSERT INTO city_game_runs(run_id,city_instance_id,city_id,game_id,player_id,build_id,status,active_slot,created_at_ms,expires_at_ms,installation_id,city_revision)
            VALUES (?1,'city-instance','city:x','game.orphan','player','b','active','city-instance',?2,?3,'inst-orphan',1)",
            rusqlite::params![orphan_id, now, now + 1]).unwrap();
        // 存活名单保护：孤儿在名单内时不被回收。
        assert_eq!(crate::city_runtime::reconcile_orphan_installed_runs(&home, "city-instance", &[orphan_id.clone()]).unwrap(), 0);
        // 空名单：孤儿被回收、槽释放。
        assert_eq!(crate::city_runtime::reconcile_orphan_installed_runs(&home, "city-instance", &[]).unwrap(), 1);
        let status = |run_id: &str| -> String { db.query_row("SELECT status FROM city_game_runs WHERE run_id=?1", [run_id], |row| row.get(0)).unwrap() };
        assert_eq!(status(&orphan_id), "stopped");
        let slot: Option<String> = db.query_row("SELECT active_slot FROM city_game_runs WHERE run_id=?1", [&orphan_id], |row| row.get(0)).unwrap();
        assert_eq!(slot, None);
        // 自由 Run（installation_id NULL）：active 残留不受回收影响。
        let free_id = new_id("game-run").unwrap();
        db.execute("INSERT INTO city_game_runs(run_id,city_instance_id,city_id,game_id,player_id,build_id,status,active_slot,created_at_ms,expires_at_ms)
            VALUES (?1,'city-instance','city:x','game.free','player',NULL,'active','city-instance',?2,?3)",
            rusqlite::params![free_id, now, now + 1]).unwrap();
        assert_eq!(crate::city_runtime::reconcile_orphan_installed_runs(&home, "city-instance", &[]).unwrap(), 0);
        assert_eq!(status(&free_id), "active");
        // 别的实例：只影响自己的行。
        let other_id = new_id("game-run").unwrap();
        db.execute("INSERT INTO city_game_runs(run_id,city_instance_id,city_id,game_id,player_id,build_id,status,active_slot,created_at_ms,expires_at_ms,installation_id,city_revision)
            VALUES (?1,'city-instance-b','city:x','game.orphan','player','b','active','city-instance-b',?2,?3,'inst-orphan',1)",
            rusqlite::params![other_id, now, now + 1]).unwrap();
        assert_eq!(crate::city_runtime::reconcile_orphan_installed_runs(&home, "city-instance", &[]).unwrap(), 0);
        assert_eq!(status(&other_id), "active");
        assert_eq!(crate::city_runtime::reconcile_orphan_installed_runs(&home, "city-instance-b", &[]).unwrap(), 1);
        assert_eq!(status(&other_id), "stopped");
        // 非法实例名拒绝。
        assert_eq!(crate::city_runtime::reconcile_orphan_installed_runs(&home, "bad id!", &[]).unwrap_err(), "game_argument_invalid");
        std::fs::remove_dir_all(home).ok();
    }

    /// v1.1 P0-1：宿主所有权锁——同进程重复获取成功；并发持有者（第二个 fd
    /// 模拟另一进程）使获取失败；失败不顶掉已持有的锁。
    #[test]
    fn run_host_lock_is_exclusive_per_data_home() {
        let home = temp_home("city-run-lock");
        assert_eq!(acquire_run_host_lock(&home), Ok(()));
        // 同路径重复获取：幂等成功。
        assert_eq!(acquire_run_host_lock(&home), Ok(()));
        // 第二个 fd（模拟并发进程）：非阻塞加锁失败。
        let lock_path = home.join("state/creator/code-games/run-host.lock");
        assert_eq!(try_lock_exclusive(&lock_path).unwrap_err(), FileLockError::Busy);
        let second = std::fs::File::open(&lock_path).unwrap();
        assert!(matches!(second.try_lock(), Err(std::fs::TryLockError::WouldBlock)));
        // 不同数据目录：可以各自持有（多 Home 测试场景；生产单 Home）。
        let other_home = temp_home("city-run-lock-b");
        assert_eq!(acquire_run_host_lock(&other_home), Ok(()));
        drop(second);
        std::fs::remove_dir_all(home).ok();
        std::fs::remove_dir_all(other_home).ok();
    }

    /// v1.1 P1-5：Runner 未实现的权限在启动前拒绝，绝不进入确认框。
    #[test]
    fn unsupported_run_permissions_are_rejected_before_confirmation() {
        assert!(unsupported_run_permissions(&json!({"permissions":["world.read","roads.read","input.read","ui.hud"]})).is_empty());
        // F13：Flight 的正式入口只需 owned 实体写权限，Runner 已提供；storage.game 仍拒。
        assert!(unsupported_run_permissions(&json!({"permissions":["world.read","entities.write.owned","input.read","ui.hud"]})).is_empty());
        assert_eq!(unsupported_run_permissions(&json!({"permissions":["world.read","entities.write.owned","storage.game"]})),
            vec!["storage.game".to_owned()]);
        assert_eq!(unsupported_run_permissions(&json!({"permissions":["world.read","storage.game"]})), vec!["storage.game".to_owned()]);
        assert_eq!(unsupported_run_permissions(&json!({"permissions":["world.read","story.write","audio.play.assets"]})),
            vec!["story.write".to_owned(), "audio.play.assets".to_owned()]);
        assert_eq!(unsupported_run_permissions(&json!({"permissions":"bad"})), Vec::<String>::new());
    }

    /// v1.1 P0-2：Host 清扫——未 claim 超时释放；claimed 且 Run 失效释放；
    /// claimed 且仍 active 保留；read 失败不误杀。
    #[test]
    fn host_sweep_releases_unclaimed_and_revoked_entries() {
        let home = temp_home("city-run-sweep");
        let build_id = write_build(&home, "community.runner-sweep", "1.0.0");
        let city = create_install_city(&home, "Runner Sweep", "city-create");
        let installation = install(&home, &build_id, &city, "sweep");
        let now = now_ms();
        // 未 claim：超过握手期限后被释放。
        let stale = activate_run(&home, &city, &installation, "city-instance", now);
        let stale_id = stale.run()["runId"].as_str().unwrap().to_owned();
        let registry = CityRunRegistry::default();
        registry.insert(stale_id.clone(), stale, now);
        assert_eq!(sweep_expired_runs(&registry, &home, now + 1_000), Vec::<String>::new());
        assert_eq!(sweep_expired_runs(&registry, &home, now + RUN_CLAIM_TIMEOUT_MS + 1), vec![stale_id.clone()]);
        assert!(sweep_expired_runs(&registry, &home, now + RUN_CLAIM_TIMEOUT_MS + 2).is_empty());
        // claimed 且 active：保留；Run 落停（撤销）后被释放。
        let active = activate_run(&home, &city, &installation, "city-instance", now);
        let active_id = active.run()["runId"].as_str().unwrap().to_owned();
        registry.insert(active_id.clone(), active, now);
        let label = format!("city-run-{active_id}");
        let claim = handle_run_request(&registry, &home, &label, &run_request(&active_id, "claim", json!({}))).unwrap();
        assert_eq!(claim["grant"]["runId"], json!(active_id));
        assert_eq!(sweep_expired_runs(&registry, &home, now + RUN_CLAIM_TIMEOUT_MS + 3), Vec::<String>::new());
        let db = database(&home).unwrap();
        db.execute("UPDATE city_game_runs SET status='stopped',active_slot=NULL WHERE run_id=?1", [&active_id]).unwrap();
        assert_eq!(sweep_expired_runs(&registry, &home, now + RUN_CLAIM_TIMEOUT_MS + 4), vec![active_id.clone()]);
        // 清扫后条目已不可访问（字节面拒绝）。
        let cut = handle_run_request(&registry, &home, &label, &bytes_request(&active_id)).unwrap();
        assert_eq!(cut["error"]["code"], "game_run_authorization_required");
        std::fs::remove_dir_all(home).ok();
    }

    /// F19：Runner WebView 存储目录按 Run 隔离，且 runId 不能逃出 root。
    #[test]
    fn runner_webview_dirs_are_per_run_and_confined() {
        let root = std::path::Path::new("/cache/city-run-webview");
        assert_eq!(runner_webview_data_dir(root, "game-run85ba2a41").unwrap(), root.join("game-run85ba2a41"));
        assert_ne!(runner_webview_data_dir(root, "game-run-a"), runner_webview_data_dir(root, "game-run-b"));
        for bad in ["", "..", "../x", "a/b", "a b", ".hidden", &"x".repeat(129)] {
            assert!(runner_webview_data_dir(root, bad).is_none(), "{bad:?} must be rejected");
        }
    }

    /// F19：只清扫残留——即将打开的 Run 与持锁（存活）的 Run 保留，非法名不动。
    #[test]
    fn stale_runner_webview_dirs_are_purged() {
        let home = temp_home("city-run-webview-purge");
        let root = runner_webview_root(&home);
        let (live_dir, live_lock) = claim_runner_webview_dir(&root, "game-run-live").unwrap();
        std::fs::create_dir_all(live_dir.join("WebKit")).unwrap();
        for name in ["game-run-next", "game-run-stale"] { std::fs::create_dir_all(root.join(name).join("WebKit")).unwrap(); }
        std::fs::create_dir_all(root.join("not valid")).unwrap();
        purge_stale_runner_webview_dirs(&root, "game-run-next");
        assert!(root.join("game-run-live/WebKit").is_dir(), "a locked (live) Runner dir is never purged");
        assert!(root.join("game-run-next").is_dir());
        assert!(!root.join("game-run-stale").exists());
        assert!(!root.join("game-run-stale.lock").exists());
        assert!(root.join("not valid").is_dir(), "names outside the runId alphabet are never touched");
        // 第二次 claim 同一个存活 Run：锁被占用即拒绝，不清空别人的目录。
        assert_eq!(claim_runner_webview_dir(&root, "game-run-live").unwrap_err(), "run_window_unavailable");
        assert!(root.join("game-run-live/WebKit").is_dir());
        release_runner_webview_dir(&root, "game-run-live", live_lock);
        assert!(!root.join("game-run-live").exists());
        std::fs::remove_dir_all(home).ok();
    }

    /// F19 隔离（PR #71 review）：两个数据根互不可见；一个 HOME 的清扫绝不删除
    /// 另一个 HOME 存活 Runner 的 WebView 数据，且锁释放后才可被回收。
    #[test]
    fn runner_webview_roots_are_scoped_per_data_home() {
        let home_a = temp_home("city-run-webview-home-a");
        let home_b = temp_home("city-run-webview-home-b");
        let (root_a, root_b) = (runner_webview_root(&home_a), runner_webview_root(&home_b));
        assert!(root_a.starts_with(&home_a) && root_b.starts_with(&home_b));
        assert_ne!(root_a, root_b);
        let (dir_a, lock_a) = claim_runner_webview_dir(&root_a, "game-run-shared").unwrap();
        std::fs::write(dir_a.join("marker"), b"a").unwrap();
        // HOME B 的同名 Run 拿自己的目录与锁，清扫只在自己的根里进行。
        let (dir_b, lock_b) = claim_runner_webview_dir(&root_b, "game-run-shared").unwrap();
        assert_ne!(dir_a, dir_b);
        purge_stale_runner_webview_dirs(&root_b, "game-run-other");
        assert!(dir_a.join("marker").is_file(), "home B never touches home A");
        // 即使在 A 的根里清扫（模拟同根的另一个进程），存活锁也保住 A 的目录。
        purge_stale_runner_webview_dirs(&root_a, "game-run-other");
        assert!(dir_a.join("marker").is_file(), "a live lock protects the Runner's data");
        // 锁释放（进程退出）后才成为可回收残留。
        drop(lock_a);
        purge_stale_runner_webview_dirs(&root_a, "game-run-other");
        assert!(!dir_a.exists());
        release_runner_webview_dir(&root_b, "game-run-shared", lock_b);
        std::fs::remove_dir_all(home_a).ok();
        std::fs::remove_dir_all(home_b).ok();
    }

    /// F21：跨平台排他锁——同一时刻只有一个句柄持有；持有者释放（进程退出）后
    /// 可以重新获取；锁文件不存在时创建。
    #[test]
    fn exclusive_file_lock_is_mutual_and_released_on_drop() {
        let home = temp_home("city-run-file-lock");
        std::fs::create_dir_all(&home).unwrap();
        let path = home.join("probe.lock");
        let first = try_lock_exclusive(&path).unwrap();
        assert_eq!(try_lock_exclusive(&path).unwrap_err(), FileLockError::Busy);
        drop(first);
        let again = try_lock_exclusive(&path).unwrap();
        drop(again);
        assert_eq!(try_lock_exclusive(&home.join("missing-dir/probe.lock")).unwrap_err(), FileLockError::Unavailable);
        std::fs::remove_dir_all(home).ok();
    }

    /// F19 回归：Runner 窗口不再无条件 `.incognito(true)`——Linux WebKitGTK 上那会
    /// 跳过 custom protocol 注册，run.html 显示 "The URL can't be shown"。
    #[test]
    fn runner_window_uses_platform_storage_policy() {
        let source = include_str!("city_run_window.rs");
        let open = source.split("fn open(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(open.contains("apply_runner_webview_storage(app, run_id, builder)"));
        assert!(!open.contains(".incognito("), "open() must delegate storage policy to apply_runner_webview_storage");
        let policy = source.split("fn apply_runner_webview_storage").nth(1).unwrap().split("\n}\n").next().unwrap();
        let linux = policy.split("#[cfg(not(target_os = \"linux\"))]").next().unwrap();
        assert!(linux.contains(".data_directory(dir).incognito(false)"));
    }

    /// PR #71 review：entities.write.owned 只活在 Runner 页面的 TS host 里
    ///（packages/city-game-sdk/tests/host-v2-owned-entities.test.ts 钉住范围），
    /// Runner 窗口到 Rust 的唯一通道是本模块命令面，这里钉住它没有任何 City
    /// 写方法：方法名单恰好是只读字节/状态/时钟加停止自己的 Run。
    #[test]
    fn runner_method_surface_has_no_city_write() {
        let source = include_str!("city_run_window.rs");
        let body = source.split("fn run_plugin_request(").nth(1).unwrap().split("\n}\n").next().unwrap();
        let arms: Vec<&str> = body.lines().filter_map(|line| line.trim().strip_prefix('"'))
            .filter_map(|rest| rest.split_once("\" =>").map(|(name, _)| name)).collect();
        assert_eq!(arms, ["city.game.run.bytes", "city.game.run.read", "city.game.run.stop", "city.time.read"]);
        assert!(command_allowed("city-run-game-run-x", "city_game_run_request"));
        for command in ["plugin_request", "plugin_message", "creator_city_save", "city_plan_apply", "data_query"] {
            assert!(!command_allowed("city-run-game-run-x", command), "{command}");
        }
    }
}
