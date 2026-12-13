//! 正式隔离 Runner（RUN-01 SPEC v1.1）：把 PR-08 就绪的授权链接进生产调用链。
//!
//! 主体是两个：City webview 发起 `city.game.run.launch`（所有权锁 → 孤儿回收 →
//! prepare → 权限支持检查 → 原生 rfd 确认 → 事务内 activate），Runner 窗口
//! （label `city-run-<runId>`）只到达本模块的窄命令面（一次性 claim、冻结字节
//! read_chunk、状态轮询、时钟、停止）。授权的每一步判定都在可测的同步函数里；
//! tauri 命令入口只做窗口接线。信封自报的 runId 只用于与窗口 label 配对，绝不
//! 作为身份采信：字节与状态查询的 runId 一律由配对结果注入。Runner 自停是正常
//! 路径；Host 的周期清扫（sweep）负责握手超时、撤销兜底与强制关窗。
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Webview, WebviewWindow};
use crate::isolated_webview_store::{try_lock_exclusive, FileLockError, WindowStore};

const RUNNER_WINDOW_PREFIX: &str = "city-run-";
/// Runner 的按 Run WebView 存储（F19；目录/锁/清扫逻辑与 Preview 共用，见
/// `isolated_webview_store`）。Linux 根目录：`<home>/state/creator/code-games/runner-webview`。
static RUNNER_STORE: WindowStore = WindowStore::new("runner-webview", "city_run", "run_request_invalid", "run_window_unavailable");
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
///
/// RUN-02 W-B（SPEC §5.6 / §6.1 W-B 行）：新增 `terrain.sample`——宿主注入的地形
/// 采样器以米入、以米出（C-11），SDK 侧按 `terrain.sample → terrain.heightfield`
/// 判定能力（`city-game-sdk/src/protocol/permissions.ts`）。未接线的权限继续显式
/// 拒绝：`storage.game`（无 storage 端口）与 `audio.play.assets`（无音频端口）。
///
/// RUN-02 W-D（SPEC §5.2）：新增 `camera.control`——宿主拥有相机内核，游戏只请求跟随
/// 指定实体与受限注视点，Run 结束时宿主强制归还相机（I-5）。
// RUN-03 W3-C / §5.6「先实现后放开」：支撑面公共面与宿主编译落地后才放行
// navigation.query；未实现的权限一律留在本集之外（进确认框之前就被拒）。
const SUPPORTED_RUN_PERMISSIONS: [&str; 8] = ["world.read", "roads.read", "input.read", "ui.hud", "entities.write.owned", "terrain.sample", "camera.control", "navigation.query"];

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
    /// RUN-02A：启动时冻结的已提交世界（Scene Overlay + 可选资产）。
    world: crate::creator_city_scene_overlay::FrozenCitySceneForRun,
}

/// 进程级 Run 宿主所有权（SPEC v1.1 P0-1）：同一数据目录只允许一个进程持有
/// 宿主身份。实例 label 每次启动都从 `plugin-city-1` 重来，两个并发进程会互相
/// 同名；只有持有排他文件锁的进程才被允许回收“孤儿”，未持有的进程一律拒绝
/// 启动。持锁句柄存活整个进程生命周期，进程退出即释放。
static RUN_HOST_LOCK: Mutex<Option<(PathBuf, std::fs::File)>> = Mutex::new(None);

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

    fn insert(&self, run_id: String, run: crate::city_runtime::ActivatedInstalledRun,
        world: crate::creator_city_scene_overlay::FrozenCitySceneForRun, now: u64) {
        let entry = CityRunEntry { run, claimed: false, claim_deadline_ms: now.saturating_add(RUN_CLAIM_TIMEOUT_MS), world };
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
pub(crate) fn runner_bootstrap(run: &Value, city: &Value, world: &crate::creator_city_scene_overlay::FrozenCitySceneForRun) -> Value {
    let scene_digest = world.overlay.as_ref().and_then(|overlay| overlay.get("sceneDigest").cloned()).unwrap_or(Value::Null);
    let world_package = world.world_package.clone().unwrap_or(Value::Null);
    json!({"runId":run["runId"],"cityId":run["cityId"],"cityRevision":run["cityRevision"],"gameId":run["gameId"],
        "entry":run["entry"],"entryExport":run["entryExport"],"presentation":run["presentation"],
        "contentDigest":run["contentDigest"],
        "source":{"cityId":run["cityId"],"cityRevision":run["cityRevision"],"seed":city["seed"],
            "profile":city["profile"],"planPatch":city.get("planPatch").cloned().unwrap_or(Value::Null),
            "sceneDigest":scene_digest,"worldPackage":world_package}})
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
    let (installation, game, city) = prepared.log_ids();
    let approved = prepared.confirm_in_city(&webview).await?;
    // P1-a：用户已授权，之后的激活/开窗结果单独记一条 result 行。
    let launched: Result<Value, &'static str> = async {
        let activated = {
            let city_instance = city_instance.clone();
            tauri::async_runtime::spawn_blocking(move || approved.activate(&city_instance, crate::creator_store::now_ms()))
                .await.map_err(|_| "creator_store_unavailable")?
        }?;
        let run_id = activated.run()["runId"].as_str().ok_or("game_run_mismatch")?.to_owned();
        let summary = activated.run().clone();
        let (bootstrap, world) = {
            let city_id = activated.run()["cityId"].as_str().ok_or("game_run_mismatch")?;
            let revision = activated.run()["cityRevision"].as_u64().ok_or("game_run_mismatch")?;
            let city = crate::creator_cities::read_city_revision(&home, city_id, revision)
                .map_err(|_| "run_city_source_unavailable")?;
            // RUN-02A P0-4：冻结同一 revision 的已提交 Scene Overlay；损坏 fail-closed。
            let world = crate::creator_city_scene_overlay::freeze_city_scene_for_run(&home, city_id, revision)
                .map_err(|code| if matches!(code, "run_city_scene_invalid" | "city_scene_invalid"
                    | "city_scene_identity_invalid" | "city_scene_budget_exceeded"
                    | "city_scene_asset_grant_required" | "city_scene_asset_grant_unavailable")
                    { "run_city_scene_invalid" } else { "run_city_source_unavailable" })?;
            let scene_digest = world.overlay.as_ref().and_then(|overlay| overlay.get("sceneDigest").and_then(Value::as_str));
            // scene_digest 列是身份旁证，写失败不阻断启动，但必须记日志（否则静默丢身份）。
            if let Err(code) = crate::city_runtime::record_run_scene_digest(&home, &run_id, scene_digest) {
                #[cfg(not(test))]
                agent_vitals_runtime::logging::log_info("city_run", &format!(
                    "world-digest-failed run={run_id} city={city_id} revision={revision} code={code} sceneDigest={}",
                    scene_digest.unwrap_or("none")));
                #[cfg(test)]
                let _digest_record_err = code;
            }
            #[cfg(not(test))]
            agent_vitals_runtime::logging::log_info("city_run", &format!(
                "world run={run_id} city={city_id} revision={revision} sceneDigest={}",
                scene_digest.unwrap_or("none")));
            (runner_bootstrap(activated.run(), &city, &world), world)
        };
        registry.insert(run_id.clone(), activated, world, now);
        if let Err(error) = open(&app, &run_id, &bootstrap) {
            registry.release(&run_id);
            return Err(error);
        }
        Ok(summary)
    }.await;
    crate::city_runtime::log_city_run(match &launched {
        Ok(summary) => crate::city_runtime::launch_result_line(&installation, &game, &city, "started", "ok", summary["runId"].as_str()),
        Err(code) => crate::city_runtime::launch_result_line(&installation, &game, &city, "rejected", code, None),
    });
    launched
}

fn open(app: &AppHandle, run_id: &str, bootstrap: &Value) -> Result<(), &'static str> {
    let window_label = format!("{RUNNER_WINDOW_PREFIX}{run_id}");
    let bootstrap = serde_json::to_string(bootstrap).map_err(|_| "run_request_invalid")?;
    let mut script = format!("window.__AV_RUN_ID__={};window.__AV_PLUGIN_INSTANCE__={};window.__AV_RUN_BOOT__={};",
        serde_json::to_string(run_id).map_err(|_| "run_request_invalid")?,
        serde_json::to_string(&window_label).map_err(|_| "run_request_invalid")?, bootstrap);
    // 验收开关（默认关闭）：Runner 对准 overlay 实体并提亮。
    script.push_str(&crate::acceptance_hooks::acceptance_init_script(false));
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
                // 有界技术状态只进宿主日志（RUN-01 SPEC §5.3）；F37 起唯一的持久化是
                // 胜负结局（city_game_run_outcomes，首个判定为准）。
                Some("code-game.state") => {
                    let state = message.get("state").cloned().unwrap_or_else(|| json!({}));
                    let status = state.get("status").and_then(Value::as_str).unwrap_or_default();
                    let reason: String = state.get("reason").and_then(Value::as_str).unwrap_or_default()
                        .chars().take(120).collect();
                    // P1-11：回执身份（游戏构建 / 城市 revision / 快照摘要 / 交互 revision /
                    // 碰撞索引 revision）。这些字段是**客户端上报值**（reported）——只是待
                    // 核验的声明，不是宿主已验证的事实；只取有界字符串，不落额外表结构。
                    let reported_identity: String = [
                        "buildId", "contentDigest", "cityId", "cityRevision", "worldRevision",
                        "snapshotDigest", "interactionRevision", "collisionRevision",
                    ]
                    .iter()
                    .filter_map(|key| match state.get(*key) {
                        Some(Value::String(value)) if !value.is_empty() && value.len() <= 128 => {
                            Some(format!(" reported_{key}={value}"))
                        }
                        Some(Value::Number(value)) => Some(format!(" reported_{key}={value}")),
                        _ => None,
                    })
                    .collect();
                    let outcome = state.get("outcome").and_then(Value::as_str).unwrap_or_default();
                    // RUN-02 Closeout P0-3 收口：这条消息**不再负责结算**——它只是有界
                    // 遥测（reported_* 措辞），不写 city_game_run_outcomes。结算的唯一入口
                    // 是 city.game.run.finalize：授权与身份核验、首个终态判定、结果落库、
                    // Run 终止与活动槽释放都在宿主的一个事务里完成；宿主日志里 reported
                    // （本行）与 verified（结算判定行）分得开。
                    agent_vitals_runtime::logging::log_info("city_run", &format!(
                        "state run={run_id} reported_status={status} reported_outcome={outcome} reported_reason={reason}{reported_identity}"));
                    if matches!(status, "finished" | "error") { registry.release(&run_id); }
                    Ok(json!({"ok":true}))
                }
                // F23：Runner 帧率 / 墙钟-游戏时钟比，只取有界数字进宿主日志，不落库。
                Some("code-game.timing") => {
                    let timing = message.get("timing").cloned().unwrap_or_else(|| json!({}));
                    let num = |key: &str| timing.get(key).and_then(Value::as_f64).filter(|value| value.is_finite())
                        .map(|value| value.clamp(-1.0e9, 1.0e9)).unwrap_or(0.0);
                    agent_vitals_runtime::logging::log_info("city_run", &format!(
                        "timing run={run_id} frames={} wall_ms={} game_ms={} fps={:.1} ratio={:.3} max_frame_ms={} pauses={}",
                        num("frames") as i64, num("wallMs") as i64, num("gameMs") as i64, num("fps"), num("ratio"),
                        num("maxFrameMs") as i64, num("pauses") as i64));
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
        // 宿主原子结算（RUN-02 Closeout P0-3 收口）：核验身份与授权 → 首个终态判定
        // → 结果落库 → Run 终止 → 活动槽释放，全在宿主的一个事务里。回执形状固定：
        // {runId, terminal, result, outcome, reason, recorded, verification{…}, code}。
        // 身份字段是**客户端上报值**：宿主冻结过哪一项，客户端就必须声明哪一项（缺项
        // game_run_identity_incomplete / 非法 game_run_mismatch）。sceneDigest 是 RUN-02A
        // 冻结的世界身份，参与核验；snapshotDigest / collisionRevision 仍只是上报遥测。
        "city.game.run.finalize" => {
            let object = payload.as_object().ok_or("game_argument_invalid")?;
            for key in object.keys() {
                if !matches!(key.as_str(), "outcome" | "reason" | "buildId" | "contentDigest"
                    | "cityId" | "cityRevision" | "sceneDigest" | "runId") {
                    return Err("game_argument_invalid");
                }
            }
            if let Some(claimed) = object.get("runId").and_then(Value::as_str) {
                if claimed != run_id { return Err("game_run_mismatch"); }
            }
            let outcome = match object.get("outcome") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) if value == "success" || value == "failure" => Some(value.as_str()),
                Some(_) => return Err("game_argument_invalid"),
            };
            let reason = match object.get("reason") {
                None | Some(Value::Null) => "",
                Some(Value::String(value)) => value.as_str(),
                Some(_) => return Err("game_argument_invalid"),
            };
            let reported = crate::city_runtime::ReportedRunIdentity {
                build_id: reported_identity_field(&payload, "buildId")?,
                content_digest: reported_identity_field(&payload, "contentDigest")?,
                city_id: reported_identity_field(&payload, "cityId")?,
                city_revision: match object.get("cityRevision") {
                    None | Some(Value::Null) => None,
                    Some(Value::Number(value)) => value.as_u64(),
                    Some(_) => return Err("game_argument_invalid"),
                },
                scene_digest: reported_identity_field(&payload, "sceneDigest")?,
            };
            let instance = bound_instance(registry, run_id)?;
            crate::city_runtime::finalize_run_outcome(home, &instance, run_id, outcome, reason, &reported)
        }
        "city.time.read" => {
            let city_id = bound_city_id(registry, run_id)?;
            if payload.get("cityId").and_then(Value::as_str) != Some(city_id.as_str()) { return Err("game_run_mismatch"); }
            crate::city_runtime::read_clock(home, &payload)
        }
        // RUN-02A：只读冻结世界（Scene Overlay + 资产目录）。键集 {} 或 {runId}（须匹配 label）。
        "city.game.run.world.read" => {
            let object = payload.as_object().ok_or("game_argument_invalid")?;
            if !(object.is_empty() || (object.len() == 1 && object.contains_key("runId"))) { return Err("game_argument_invalid"); }
            if let Some(claimed) = object.get("runId").and_then(Value::as_str) {
                if claimed != run_id { return Err("game_run_mismatch"); }
            }
            let runs = registry.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(entry) = runs.get(run_id) else { return Err("game_run_authorization_required") };
            let city_id = entry.run.run()["cityId"].as_str().ok_or("game_run_mismatch")?;
            let city_revision = entry.run.run()["cityRevision"].as_u64().ok_or("game_run_mismatch")?;
            let scene_digest = entry.world.overlay.as_ref().and_then(|overlay| overlay.get("sceneDigest").cloned()).unwrap_or(Value::Null);
            Ok(json!({
                "cityId": city_id,
                "cityRevision": city_revision,
                "sceneDigest": scene_digest,
                "sceneOverlay": entry.world.overlay.clone().unwrap_or(Value::Null),
                "worldPackage": entry.world.world_package.clone().unwrap_or(Value::Null),
                "assets": entry.world.assets.clone().unwrap_or(Value::Null),
            }))
        }
        // RUN-02A：分块读冻结的 world-package 文件（path 为包内相对路径）。
        "city.game.run.world.asset" => {
            if !payload.as_object().is_some_and(|object| object.len() == 2 && object.contains_key("path") && object.contains_key("offset")) {
                return Err("game_argument_invalid");
            }
            let asset_path = payload["path"].as_str().filter(|value| !value.is_empty() && value.len() <= 512).ok_or("game_argument_invalid")?;
            let offset = payload["offset"].as_u64().ok_or("game_argument_invalid")?;
            let runs = registry.runs.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(entry) = runs.get(run_id) else { return Err("game_run_authorization_required") };
            let bytes = entry.world.files.get(asset_path).ok_or("game_asset_invalid")?;
            let offset = usize::try_from(offset).map_err(|_| "game_argument_invalid")?;
            if offset > bytes.len() { return Err("game_argument_invalid"); }
            let end = offset.saturating_add(512 * 1024).min(bytes.len());
Ok(json!({"contentBase64": BASE64.encode(&bytes[offset..end]),
                "byteLength": bytes.len(), "nextOffset": end, "complete": end == bytes.len()}))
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

/// 结算上报的身份字段：有界字符串；缺失 / null = 未声明（声明缺项不算冲突）。
fn reported_identity_field(payload: &Value, key: &str) -> Result<Option<String>, &'static str> {
    match payload.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.len() <= 128 => Ok(Some(value.clone())),
        Some(_) => Err("game_argument_invalid"),
    }
}

/// City / Runner 窗口销毁时的释放入口：条目离开注册表即 stop（Drop）。
pub(crate) fn close_for_window(app: &AppHandle, window_label: &str) {
    let Some(run_id) = window_label.strip_prefix(RUNNER_WINDOW_PREFIX) else { return };
    app.state::<CityRunRegistry>().release(run_id);
    // Linux：删除本 Run 的 WebView 目录与锁（WebKit 收尾删不掉的残留由下一次 open 的清扫兜底）。
    RUNNER_STORE.release(run_id);
}

/// F26：City 货架「停止」——先落停 DB，再关 Runner 窗口（与用户点窗口关闭同路径）。
pub(crate) fn stop_and_close(app: &AppHandle, city_instance: &str, run_id: &str) -> Result<Value, &'static str> {
    let home = crate::overview::data_home();
    let result = crate::city_runtime::stop_run(&home, city_instance, &json!({"runId": run_id}))?;
    let label = format!("{RUNNER_WINDOW_PREFIX}{run_id}");
    app.state::<CityRunRegistry>().release(run_id);
    RUNNER_STORE.release(run_id);
    let window = match app.get_webview_window(&label) {
        Some(window) => close_runner_window(&window, run_id),
        None => RunnerWindowClose::AlreadyGone,
    };
    agent_vitals_runtime::logging::log_info("city_run", &format!("decision stop run={run_id} outcome=stopped reason=city_shelf window={}", window.label()));
    let mut result = result;
    if let Some(object) = result.as_object_mut() { object.insert("runnerWindow".into(), json!(window.label())); }
    Ok(result)
}

/// P1-b：关闭 Runner 窗口的结果。DB 已先落停、注册表条目已释放（grant 失效、
/// 字节通道关闭），所以即使窗口关不掉，游戏也拿不到任何新的 Host 能力；
/// 这里再保证窗口本身不残留：close 失败 → destroy（不走 close-requested，
/// 直接销毁 webview）；destroy 也失败才记 ERROR 为 orphan。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RunnerWindowClose { Closed, Destroyed, Orphaned, AlreadyGone }

impl RunnerWindowClose {
    pub(crate) fn label(self) -> &'static str {
        match self { Self::Closed => "closed", Self::Destroyed => "destroyed", Self::Orphaned => "orphaned", Self::AlreadyGone => "already_gone" }
    }
}

pub(crate) trait RunnerWindowHandle {
    fn close_window(&self) -> Result<(), String>;
    fn destroy_window(&self) -> Result<(), String>;
}

impl RunnerWindowHandle for WebviewWindow {
    fn close_window(&self) -> Result<(), String> {
        crate::isolated_webview_store::terminate_web_process(self, "city_run");
        self.close().map_err(|error| error.to_string())
    }
    fn destroy_window(&self) -> Result<(), String> {
        crate::isolated_webview_store::terminate_web_process(self, "city_run");
        self.destroy().map_err(|error| error.to_string())
    }
}

pub(crate) fn close_runner_window(window: &impl RunnerWindowHandle, run_id: &str) -> RunnerWindowClose {
    let close_error = match window.close_window() {
        Ok(()) => return RunnerWindowClose::Closed,
        Err(error) => error,
    };
    log_runner_close("warn", &format!("runner window close failed run={run_id} error={close_error}; destroying"));
    match window.destroy_window() {
        Ok(()) => RunnerWindowClose::Destroyed,
        Err(error) => {
            log_runner_close("error", &format!("runner window orphaned run={run_id} close_error={close_error} destroy_error={error}"));
            RunnerWindowClose::Orphaned
        }
    }
}

fn log_runner_close(level: &str, line: &str) {
    #[cfg(not(test))]
    {
        if level == "error" { agent_vitals_runtime::logging::log_error("city_run", line); }
        else { agent_vitals_runtime::logging::log_warn("city_run", line); }
    }
    #[cfg(test)]
    let _ = (level, line);
}

/// Runner WebView 存储的平台差异（F19，RUN-01 Linux 真机验收；F28 把同一套逻辑抽成共享的
/// `isolated_webview_store::WindowStore`，Preview 窗口同样使用）。
///
/// Linux WebKitGTK：`.incognito(true)` 会让 `tauri://` 自定义协议不注册，run.html 显示
/// "The URL can't be shown"。这里给每个 Run 一个独立 data directory 并关闭 incognito：
/// 存储仍按 Run 隔离，根目录在有效数据根（AGENT_VITALS_HOME）之下，清扫只删能拿到
/// `<runId>.lock` 的目录。macOS / Windows 保持非持久存储。
fn apply_runner_webview_storage<'a>(app: &AppHandle, run_id: &str,
    builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, AppHandle>) -> Result<tauri::WebviewWindowBuilder<'a, tauri::Wry, AppHandle>, &'static str> {
    let _ = app;
    RUNNER_STORE.apply(&crate::overview::data_home(), run_id, builder)
}

/// City 实例被移除（既有 finalize_retired_city_runs 的补充步骤）：释放该实例的
/// 注册表条目并关闭其 Runner 窗口。DB 侧落停由 finalize_retired_city_runs 完成；
/// 条目 Drop 对已停 Run 幂等。
pub(crate) fn retire_city_instance(app: &AppHandle, city_instance: &str) {
    let labels = app.state::<CityRunRegistry>().retire_labels(city_instance);
    for label in labels {
        if let Some(window) = app.get_webview_window(&label) { close_runner_window(&window, label.strip_prefix(RUNNER_WINDOW_PREFIX).unwrap_or(&label)); }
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
        if let Some(window) = app.get_webview_window(&label) { close_runner_window(&window, label.strip_prefix(RUNNER_WINDOW_PREFIX).unwrap_or(&label)); }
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

    fn empty_world() -> crate::creator_city_scene_overlay::FrozenCitySceneForRun {
        crate::creator_city_scene_overlay::FrozenCitySceneForRun {
            overlay: None, world_package: None, assets: None, files: Default::default(),
        }
    }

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

    /// 结算请求（宿主 plugin_request 通道）。
    fn finalize_request(run_id: &str, payload: Value) -> Value {
        run_request(run_id, "plugin_request", json!({"request":{"requestId":"req-finalize","method":"city.game.run.finalize","payload":payload}}))
    }

    /// **完整身份**的结算声明（RUN-02 最终审核 P1-01）：宿主冻结过 buildId / contentDigest /
    /// cityId / cityRevision，客户端就必须逐项声明。sceneDigest 只有宿主冻结过（真 overlay）
    /// 才声明——这些用例的 world 是空的，宿主没冻结世界身份。
    fn complete_identity_payload(run: &Value, outcome: &str, reason: &str) -> Value {
        json!({"outcome":outcome,"reason":reason,"buildId":run["buildId"],"contentDigest":run["contentDigest"],
            "cityId":run["cityId"],"cityRevision":run["cityRevision"]})
    }

    /// 终态行（outcome, result, reason, terminal）。
    fn terminal_row(home: &Path, run_id: &str) -> Option<(String, String, String, Option<String>)> {
        let db = database(home).unwrap();
        rusqlite::OptionalExtension::optional(db.query_row(
            "SELECT outcome,result,reason,terminal FROM city_game_run_outcomes WHERE run_id=?1", [run_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))).unwrap()
    }

    /// Run 行（status, active_slot, stop_reason, finished_at_ms）。
    fn run_row(home: &Path, run_id: &str) -> (String, Option<String>, Option<String>, Option<i64>) {
        database(home).unwrap().query_row(
            "SELECT status,active_slot,stop_reason,finished_at_ms FROM city_game_runs WHERE run_id=?1", [run_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).unwrap()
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
        let bootstrap = runner_bootstrap(&run, &city, &empty_world());
        let keys: Vec<&str> = bootstrap.as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(keys, ["runId","cityId","cityRevision","gameId","entry","entryExport","presentation","contentDigest","source"]);
        let source = bootstrap["source"].as_object().unwrap();
        assert_eq!(source.keys().map(String::as_str).collect::<Vec<_>>(), ["cityId","cityRevision","seed","profile","planPatch","sceneDigest","worldPackage"]);
        assert!(source["sceneDigest"].is_null());
        assert!(source["worldPackage"].is_null());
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
        registry.insert(run_id.clone(), activated, empty_world(), now);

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
        // F23：timing 只写有界日志，不释放 Run，也不接受非数字字段造成异常。
        let timing = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_message",
            json!({"message":{"type":"code-game.timing","timing":{"frames":12,"wallMs":2004,"gameMs":416,"fps":6.0,"ratio":0.208,"maxFrameMs":"x"}}}))).unwrap();
        assert_eq!(timing["ok"], true);
        assert!(registry.runs.lock().unwrap().contains_key(&run_id));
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

    /// F37 + RUN-02 Closeout P0-3 收口：code-game.state 只是**有界遥测**——它不再写
    /// 结局（结算的唯一入口是 city.game.run.finalize）；状态消息仍按 finished / error
    /// 释放 Run。判定规则（win / loss / timeout / unverified）不变。
    #[test]
    fn runner_state_is_telemetry_only_and_releases_the_run() {
        let home = temp_home("city-run-outcome");
        let build_id = write_build(&home, "community.runner-outcome", "1.0.0");
        let city = create_install_city(&home, "Runner Outcome", "city-create");
        let installation = install(&home, &build_id, &city, "outcome");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        let state = |state: Value| run_request(&run_id, "plugin_message", json!({"message":{"type":"code-game.state","state":state}}));
        let read = |run_id: &str| {
            let db = crate::creator_store::database(&home).unwrap();
            rusqlite::OptionalExtension::optional(db.query_row("SELECT outcome,result,reason FROM city_game_run_outcomes WHERE run_id=?1", [run_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))).unwrap()
        };
        // 无胜负的停止：只写 state 日志，不落库、不释放。
        handle_run_request(&registry, &home, &label, &state(json!({"status":"stopped","outcome":null,"reason":"page_hidden"}))).unwrap();
        assert_eq!(read(&run_id), None);
        assert!(registry.runs.lock().unwrap().contains_key(&run_id));
        // 带胜负的结束：状态消息本身**不写胜负**（结算的唯一入口是 finalize）——所以
        // 客户端交出的 crash 不会变成一条 loss 终态行。它照样释放 Run：释放即把 Run
        // 句柄 drop 掉，宿主终止路径因此替这一局落一条 cancelled 终态（没结算的 Run
        // 由宿主收尾，既不是 win/loss 也不是崩溃）。
        handle_run_request(&registry, &home, &label, &state(json!({"status":"finished","outcome":"failure","reason":"flight_trial_ground_crash"}))).unwrap();
        assert_eq!(read(&run_id), Some(("cancelled".into(), "cancelled".into(), "host_stopped".into())));
        assert!(!registry.runs.lock().unwrap().contains_key(&run_id));
        // 未核验的写入入口只留给测试：写进去的是客户端交出的胜负，重复写不覆盖首个结局。
        // 用另一条 Run——上一条已经有终态（首个终态为准），演示不了「首次写入」。
        let settled = activate_run(&home, &city, &installation, "city-instance-2", now);
        let settled_id = settled.run()["runId"].as_str().unwrap().to_owned();
        registry.insert(settled_id.clone(), settled, empty_world(), now);
        assert_eq!(crate::city_runtime::record_run_outcome(&home, &settled_id, "success", "flight_trial_complete"), Ok(true));
        assert_eq!(read(&settled_id), Some(("success".into(), "win".into(), "flight_trial_complete".into())));
        assert_eq!(crate::city_runtime::record_run_outcome(&home, &settled_id, "success", "flight_trial_complete"), Ok(false));
        assert_eq!(read(&settled_id).unwrap().1, "win");
        // 不存在的 Run / 非法 outcome 不落库。
        assert_eq!(crate::city_runtime::record_run_outcome(&home, "game-run-none", "success", "x"), Ok(false));
        assert_eq!(crate::city_runtime::record_run_outcome(&home, &settled_id, "draw", "x"), Err("game_argument_invalid"));
        use crate::city_runtime::classify_run_result as classify;
        assert_eq!(classify("success", "flight_trial_complete"), Some("win"));
        assert_eq!(classify("failure", "flight_trial_timeout"), Some("timeout"));
        assert_eq!(classify("failure", "race.time-up"), Some("timeout"));
        assert_eq!(classify("failure", "flight_trial_failed"), Some("loss"));
        assert_eq!(classify("failure", "timeoutish"), Some("loss"));
        assert_eq!(classify("", "flight_trial_timeout"), None);
        std::fs::remove_dir_all(home).ok();
    }

    /// RUN-02 Closeout P0-3：宿主可信结算——上报身份必须与冻结记录一致，否则拒绝
    /// 结算（verified=false + game_run_mismatch，不写结局）；一致才落库。声明缺项
    /// 不算冲突（Runner 可以不回显）。
    #[test]
    fn settlement_requires_the_reported_identity_to_match_the_frozen_one() {
        let home = temp_home("city-run-settle");
        let build_id = write_build(&home, "community.runner-settle", "1.0.0");
        let city = create_install_city(&home, "Runner Settle", "city-create");
        let installation = install(&home, &build_id, &city, "settle");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let frozen_digest = activated.run()["contentDigest"].as_str().unwrap().to_owned();
        let summary = activated.run().clone();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        // 冻结的内容摘要确实落在 Run 行里——宿主冻结值，不是客户端上报值。
        let frozen_in_db: String = database(&home).unwrap().query_row(
            "SELECT content_digest FROM city_game_runs WHERE run_id=?1", [&run_id], |row| row.get(0)).unwrap();
        assert_eq!(frozen_in_db, frozen_digest);
        let complete = complete_identity_payload(&summary, "success", "flight_trial_complete");
        // 身份完整但内容摘要**伪造**（非法值）→ 拒绝结算，不写结局。
        let mut forged_payload = complete.clone();
        forged_payload["contentDigest"] = json!("sha256:forged");
        let forged = handle_run_request(&registry, &home, &label, &finalize_request(&run_id, forged_payload)).unwrap();
        assert_eq!(forged["ok"], true);
        assert_eq!(forged["result"]["verification"]["identityVerified"], json!(false));
        assert_eq!(forged["result"]["code"], json!("game_run_mismatch"));
        assert_eq!(forged["result"]["recorded"], json!(false));
        assert_eq!(terminal_row(&home, &run_id), None);
        // 伪造构建身份 → 同样拒绝（非法值码）。
        let mut forged_build_payload = complete.clone();
        forged_build_payload["buildId"] = json!("forged-build");
        let forged_build = handle_run_request(&registry, &home, &label, &finalize_request(&run_id, forged_build_payload)).unwrap();
        assert_eq!(forged_build["result"]["code"], json!("game_run_mismatch"));
        assert_eq!(forged_build["result"]["verification"]["identityVerified"], json!(false));
        assert_eq!(terminal_row(&home, &run_id), None);
        // 声明**缺项**不再是「不算冲突」：正式结算要求完整身份，缺项是另一个码。
        let partial = handle_run_request(&registry, &home, &label, &finalize_request(&run_id,
            json!({"outcome":"success","reason":"flight_trial_complete","contentDigest":frozen_digest}))).unwrap();
        assert_eq!(partial["result"]["code"], json!("game_run_identity_incomplete"));
        assert_eq!(partial["result"]["verification"]["identityVerified"], json!(false));
        assert_eq!(terminal_row(&home, &run_id), None);
        // 宿主没冻结过世界身份（空 world）→ 客户端声明 sceneDigest 即无从核验 → 拒绝。
        let mut unverified_world = complete.clone();
        unverified_world["sceneDigest"] = json!("sha256:0000000000000000000000000000000000000000000000000000000000000000");
        let world_rejected = handle_run_request(&registry, &home, &label, &finalize_request(&run_id, unverified_world)).unwrap();
        assert_eq!(world_rejected["result"]["code"], json!("game_run_mismatch"));
        assert_eq!(terminal_row(&home, &run_id), None);
        // 完整身份 → 结算成立；宿主没冻结世界身份时 worldVerified 必须显式为 false。
        let settled = handle_run_request(&registry, &home, &label, &finalize_request(&run_id, complete)).unwrap();
        assert_eq!(settled["result"]["verification"]["identityVerified"], json!(true));
        assert_eq!(settled["result"]["verification"]["settlementRecorded"], json!(true));
        assert_eq!(settled["result"]["verification"]["worldVerified"], json!(false));
        assert_eq!(settled["result"]["verification"]["rulesVerified"], json!(true));
        assert_eq!(settled["result"]["terminal"], json!("completed"));
        assert_eq!(settled["result"]["result"], json!("win"));
        assert_eq!(terminal_row(&home, &run_id).unwrap().3, Some("completed".into()));
        std::fs::remove_dir_all(home).ok();
    }

    /// 授权撤销（安装停用）→ 不接受胜利；宿主记的终态是 revoked，不是 win/loss。
    #[test]
    fn revoked_authorization_is_never_settled_as_a_win() {
        let home = temp_home("city-run-revoked");
        let build_id = write_build(&home, "community.runner-revoked", "1.0.0");
        let city = create_install_city(&home, "Runner Revoked", "city-create");
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let installation = install(&home, &build_id, &city, "revoked");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let summary = activated.run().clone();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        // 停用安装 = 撤销授权。
        let deactivation = json!({"installationId":installation["installationId"],"cityId":city_id,"buildId":build_id,
            "action":"disable","expectedUpdatedAtMs":crate::city_game_install::list(&home, &json!({"cityId":city_id})).unwrap()["installations"][0]["updatedAtMs"],
            "operationId":"disable-settle"});
        let disabled = crate::creator_projects::dispatch_as(&home, "local-profile-v1", "studio-test",
            "creator.code.install.deactivate", &deactivation).unwrap();
        assert_eq!(disabled["status"], "disabled");
        // 撤销之后的结算 → 终态 revoked（宿主判定），不得成为 win。
        let response = handle_run_request(&registry, &home, &label, &finalize_request(&run_id,
            complete_identity_payload(&summary, "success", "flight_trial_complete"))).unwrap();
        assert_eq!(response["ok"], true);
        assert_eq!(response["result"]["terminal"], json!("revoked"));
        assert_eq!(response["result"]["result"], json!(null));
        assert_eq!(response["result"]["recorded"], json!(true));
        // 身份核验通过、终态确实落库，但**没有**规则判定——撤销不是 win/loss。
        assert_eq!(response["result"]["verification"]["identityVerified"], json!(true));
        assert_eq!(response["result"]["verification"]["settlementRecorded"], json!(true));
        assert_eq!(response["result"]["verification"]["rulesVerified"], json!(false));
        assert_eq!(response["result"]["code"], json!("game_run_cancelled"));
        assert_eq!(terminal_row(&home, &run_id),
            Some(("revoked".into(), "revoked".into(), "authorization_revoked".into(), Some("revoked".into()))));
        // 宿主轮询看到的是已终止的 Run。
        let status = handle_run_request(&registry, &home, &label, &status_request(&run_id)).unwrap();
        assert_eq!(status["result"]["status"], "stopped");
        std::fs::remove_dir_all(home).ok();
    }

    /// 回归（RUN-02 Closeout P0-3）：用户取消先落终态，随后到达的结算**不得**把
    /// cancelled 改成 win——回执如实报告已存在的终态。
    #[test]
    fn user_cancelled_run_is_never_settled_as_a_win() {
        let home = temp_home("city-run-cancel");
        let build_id = write_build(&home, "community.runner-cancel", "1.0.0");
        let city = create_install_city(&home, "Runner Cancel", "city-create");
        let installation = install(&home, &build_id, &city, "cancel");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let summary = activated.run().clone();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        // 用户取消走宿主终止路径（city.game.run.stop）→ 先落 cancelled 终态。
        crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.stop",
            &json!({"runId":run_id})).unwrap();
        assert_eq!(terminal_row(&home, &run_id),
            Some(("cancelled".into(), "cancelled".into(), "host_stopped".into(), Some("cancelled".into()))));
        // Runner 随后交出的胜负不被接受（取消不是 win/loss）。
        let response = handle_run_request(&registry, &home, &label, &finalize_request(&run_id,
            complete_identity_payload(&summary, "success", "flight_trial_complete"))).unwrap();
        assert_eq!(response["ok"], true);
        assert_eq!(response["result"]["terminal"], json!("cancelled"));
        assert_eq!(response["result"]["result"], json!(null));
        assert_eq!(response["result"]["recorded"], json!(false));
        // 首个终态为准：本次没有新写，但库里确实已有终态行。
        assert_eq!(response["result"]["verification"]["settlementRecorded"], json!(true));
        assert_eq!(response["result"]["verification"]["rulesVerified"], json!(false));
        assert_eq!(response["result"]["code"], json!("game_run_cancelled"));
        assert_eq!(terminal_row(&home, &run_id).unwrap().3, Some("cancelled".into()));
        std::fs::remove_dir_all(home).ok();
    }

    /// RUN-02 Closeout P0-3 收口：宿主原子结算——正常通关 → 终态 completed、结果 win、
    /// recorded/verified 为真；Run 已终止（活动槽释放、status=finished、stop_reason 记
    /// 终态来源），落库行 terminal=completed。
    #[test]
    fn finalize_records_a_completed_win_and_terminates_the_run() {
        let home = temp_home("city-run-finalize");
        let build_id = write_build(&home, "community.runner-finalize", "1.0.0");
        let city = create_install_city(&home, "Runner Finalize", "city-create");
        let installation = install(&home, &build_id, &city, "finalize");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let frozen_build = activated.run()["buildId"].as_str().unwrap().to_owned();
        let frozen_digest = activated.run()["contentDigest"].as_str().unwrap().to_owned();
        let frozen_city = activated.run()["cityId"].as_str().unwrap().to_owned();
        let frozen_revision = activated.run()["cityRevision"].as_u64().unwrap();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        let response = handle_run_request(&registry, &home, &label, &finalize_request(&run_id, json!({
            "outcome":"success","reason":"flight_trial_complete","buildId":frozen_build,
            "contentDigest":frozen_digest,"cityId":frozen_city,"cityRevision":frozen_revision,
        }))).unwrap();
        assert_eq!(response["ok"], true);
        let receipt = &response["result"];
        assert_eq!(receipt["runId"], json!(run_id));
        assert_eq!(receipt["terminal"], json!("completed"));
        assert_eq!(receipt["result"], json!("win"));
        assert_eq!(receipt["outcome"], json!("success"));
        assert_eq!(receipt["reason"], json!("flight_trial_complete"));
        assert_eq!(receipt["recorded"], json!(true));
        // 四级证据各自只回答一个问题（RUN-02 最终审核 P1-02）；宿主没冻结世界身份 →
        // worldVerified 显式为 false，不得冒充已验证。
        assert_eq!(receipt["verification"]["identityVerified"], json!(true));
        assert_eq!(receipt["verification"]["settlementRecorded"], json!(true));
        assert_eq!(receipt["verification"]["worldVerified"], json!(false));
        assert_eq!(receipt["verification"]["rulesVerified"], json!(true));
        assert_eq!(receipt["code"], json!("ok"));
        // Run 已终止：活动槽释放、status=finished、stop_reason 记终态来源。
        let (status, slot, stop_reason, finished) = run_row(&home, &run_id);
        assert_eq!(status, "finished");
        assert_eq!(slot, None);
        assert_eq!(stop_reason.as_deref(), Some("finalized"));
        assert!(finished.is_some());
        // 落库行带 terminal=completed。
        assert_eq!(terminal_row(&home, &run_id),
            Some(("success".into(), "win".into(), "flight_trial_complete".into(), Some("completed".into()))));
        // 前端收尾序列：finalize → stop → 释放 Run。释放会把 Run 句柄 drop 掉，宿主
        // 终止路径不得因此覆盖已落库的 completed 终态（Run 已终止 → stop 是 no-op）。
        registry.release(&run_id);
        assert_eq!(terminal_row(&home, &run_id),
            Some(("success".into(), "win".into(), "flight_trial_complete".into(), Some("completed".into()))));
        assert_eq!(run_row(&home, &run_id).0, "finished");
        std::fs::remove_dir_all(home).ok();
    }

    /// 取消与结算竞争（RUN-02 Closeout P0-3）：先结算、后取消——已落库的 completed 终态
    /// 不被取消覆盖（首个终态为准）。
    #[test]
    fn finalize_before_cancel_keeps_the_completed_terminal() {
        let home = temp_home("city-run-finalize-first");
        let build_id = write_build(&home, "community.runner-finalize-first", "1.0.0");
        let city = create_install_city(&home, "Runner Finalize First", "city-create");
        let installation = install(&home, &build_id, &city, "finalize-first");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let summary = activated.run().clone();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        let response = handle_run_request(&registry, &home, &label, &finalize_request(&run_id,
            complete_identity_payload(&summary, "success", "flight_trial_complete"))).unwrap();
        assert_eq!(response["result"]["terminal"], json!("completed"));
        assert_eq!(response["result"]["result"], json!("win"));
        // 随后的取消不得覆盖成 cancelled。
        crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.stop",
            &json!({"runId":run_id})).unwrap();
        assert_eq!(terminal_row(&home, &run_id),
            Some(("success".into(), "win".into(), "flight_trial_complete".into(), Some("completed".into()))));
        let (status, _, stop_reason, _) = run_row(&home, &run_id);
        assert_eq!(status, "finished");
        assert_eq!(stop_reason.as_deref(), Some("finalized"));
        std::fs::remove_dir_all(home).ok();
    }

    /// 重复结算：第二次 recorded=false，terminal/result 不变（首个终态为准）。
    #[test]
    fn duplicate_finalize_reports_the_first_terminal() {
        let home = temp_home("city-run-finalize-twice");
        let build_id = write_build(&home, "community.runner-finalize-twice", "1.0.0");
        let city = create_install_city(&home, "Runner Finalize Twice", "city-create");
        let installation = install(&home, &build_id, &city, "finalize-twice");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let summary = activated.run().clone();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        let first = handle_run_request(&registry, &home, &label, &finalize_request(&run_id,
            complete_identity_payload(&summary, "success", "flight_trial_complete"))).unwrap();
        assert_eq!(first["result"]["recorded"], json!(true));
        let second = handle_run_request(&registry, &home, &label, &finalize_request(&run_id,
            complete_identity_payload(&summary, "failure", "flight_trial_timeout"))).unwrap();
        assert_eq!(second["result"]["recorded"], json!(false));
        assert_eq!(second["result"]["terminal"], json!("completed"));
        assert_eq!(second["result"]["result"], json!("win"));
        assert_eq!(second["result"]["outcome"], json!("success"));
        assert_eq!(terminal_row(&home, &run_id),
            Some(("success".into(), "win".into(), "flight_trial_complete".into(), Some("completed".into()))));
        std::fs::remove_dir_all(home).ok();
    }

    /// Runner 自停（plugin_request 面的 city.game.run.stop）不是取消：它不落终态，
    /// 随后的结算仍能记 completed——正常通关的胜利不会被拒收（Runner 自停后随后的
    /// 结算行决定终态，这是既有语义）。
    #[test]
    fn runner_self_stop_does_not_preempt_the_finalize() {
        let home = temp_home("city-run-self-stop");
        let build_id = write_build(&home, "community.runner-self-stop", "1.0.0");
        let city = create_install_city(&home, "Runner Self Stop", "city-create");
        let installation = install(&home, &build_id, &city, "self-stop");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let summary = activated.run().clone();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        let stopped = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
            json!({"request":{"requestId":"s1","method":"city.game.run.stop","payload":{}}}))).unwrap();
        assert_eq!(stopped["ok"], true);
        assert_eq!(terminal_row(&home, &run_id), None);
        // 随后的结算仍成立。
        let response = handle_run_request(&registry, &home, &label, &finalize_request(&run_id,
            complete_identity_payload(&summary, "success", "flight_trial_complete"))).unwrap();
        assert_eq!(response["result"]["terminal"], json!("completed"));
        assert_eq!(response["result"]["result"], json!("win"));
        assert_eq!(response["result"]["recorded"], json!(true));
        assert_eq!(response["result"]["verification"]["identityVerified"], json!(true));
        assert_eq!(response["result"]["verification"]["settlementRecorded"], json!(true));
        std::fs::remove_dir_all(home).ok();
    }

    /// RUN-02 最终审核 P0-03：状态轮询必须能区分「授权被撤销」与「Run 已正常结束」。
    /// read_run 回包带终态（terminal）与终止原因（stopReason）——前端不再把任何非 active
    /// 状态一律判成撤销，正常通关与撤销之间的竞态因此在数据面上可判。
    #[test]
    fn status_read_reports_the_terminal_so_a_finished_run_is_not_mistaken_for_a_revocation() {
        let home = temp_home("city-run-status-terminal");
        let build_id = write_build(&home, "community.runner-status", "1.0.0");
        let city = create_install_city(&home, "Runner Status", "city-create");
        let installation = install(&home, &build_id, &city, "status");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let summary = activated.run().clone();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        // 运行中：没有终态、没有终止原因。
        let active = handle_run_request(&registry, &home, &label, &status_request(&run_id)).unwrap();
        assert_eq!(active["result"]["status"], json!("active"));
        assert_eq!(active["result"]["terminal"], json!(null));
        assert_eq!(active["result"]["stopReason"], json!(null));
        // 正常通关结算后：status=finished、terminal=completed、stopReason=finalized。
        handle_run_request(&registry, &home, &label, &finalize_request(&run_id,
            complete_identity_payload(&summary, "success", "flight_trial_complete"))).unwrap();
        let settled = handle_run_request(&registry, &home, &label, &status_request(&run_id)).unwrap();
        assert_eq!(settled["result"]["status"], json!("finished"));
        assert_eq!(settled["result"]["terminal"], json!("completed"));
        assert_eq!(settled["result"]["stopReason"], json!("finalized"));
        std::fs::remove_dir_all(home).ok();
    }

    /// 数据库不可用 → creator_store_unavailable，且不写半截数据（终态行与 Run 都不动）。
    #[test]
    fn finalize_reports_store_unavailable_without_writing() {
        let home = temp_home("city-run-store-down");
        let build_id = write_build(&home, "community.runner-store-down", "1.0.0");
        let city = create_install_city(&home, "Runner Store Down", "city-create");
        let installation = install(&home, &build_id, &city, "store-down");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("city-run-{run_id}");
        // 宿主数据目录不可用：state/creator 是个文件，不是目录。
        let broken = temp_home("city-run-store-down-broken");
        std::fs::create_dir_all(broken.join("state")).unwrap();
        std::fs::write(broken.join("state/creator"), b"not a directory").unwrap();
        let response = handle_run_request(&registry, &broken, &label, &finalize_request(&run_id,
            json!({"outcome":"success","reason":"flight_trial_complete"}))).unwrap();
        assert_eq!(response["ok"], false);
        assert_eq!(response["error"]["code"], json!("creator_store_unavailable"));
        // 没有半截数据：真身目录里既没有终态行，Run 也仍是活跃的。
        assert_eq!(terminal_row(&home, &run_id), None);
        assert_eq!(run_row(&home, &run_id).0, "active");
        std::fs::remove_dir_all(broken).ok();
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
        registry.insert(run_id.clone(), activated, empty_world(), now);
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
        registry.insert(second_id.clone(), second, empty_world(), now);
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
        registry.insert(run_id.clone(), activated, empty_world(), now);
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
        registry.insert(mine_id.clone(), mine, empty_world(), now);
        registry.insert(other_id.clone(), other, empty_world(), now);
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
        // RUN-02 W-B：terrain.sample 已由 Runner 提供（米入米出的采样器），随正式入口一起放行。
        assert!(unsupported_run_permissions(&json!({"permissions":["world.read","entities.write.owned","input.read","ui.hud","terrain.sample"]})).is_empty());
        assert_eq!(unsupported_run_permissions(&json!({"permissions":["world.read","entities.write.owned","storage.game"]})),
            vec!["storage.game".to_owned()]);
        // 未接线的权限即使与已放行项并列，也必须逐条点名拒绝。
        assert_eq!(unsupported_run_permissions(&json!({"permissions":["world.read","terrain.sample","storage.game","audio.play.assets"]})),
            vec!["storage.game".to_owned(), "audio.play.assets".to_owned()]);
        assert_eq!(unsupported_run_permissions(&json!({"permissions":["world.read","storage.game"]})), vec!["storage.game".to_owned()]);
        assert_eq!(unsupported_run_permissions(&json!({"permissions":["world.read","story.write","audio.play.assets"]})),
            vec!["story.write".to_owned(), "audio.play.assets".to_owned()]);
        assert_eq!(unsupported_run_permissions(&json!({"permissions":"bad"})), Vec::<String>::new());
    }

    /// RUN-02 W-D：camera.control 已由 Runner 提供（宿主相机端口），随正式入口一起放行。
    #[test]
    fn camera_control_is_supported_for_formal_runs() {
        assert!(unsupported_run_permissions(&json!({"permissions":["world.read","camera.control"]})).is_empty());
        // 未接线的权限即使与已放行项并列，也必须逐条点名拒绝。
        assert_eq!(unsupported_run_permissions(&json!({"permissions":["camera.control","storage.game"]})),
            vec!["storage.game".to_owned()]);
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
        registry.insert(stale_id.clone(), stale, empty_world(), now);
        assert_eq!(sweep_expired_runs(&registry, &home, now + 1_000), Vec::<String>::new());
        assert_eq!(sweep_expired_runs(&registry, &home, now + RUN_CLAIM_TIMEOUT_MS + 1), vec![stale_id.clone()]);
        assert!(sweep_expired_runs(&registry, &home, now + RUN_CLAIM_TIMEOUT_MS + 2).is_empty());
        // claimed 且 active：保留；Run 落停（撤销）后被释放。
        let active = activate_run(&home, &city, &installation, "city-instance", now);
        let active_id = active.run()["runId"].as_str().unwrap().to_owned();
        registry.insert(active_id.clone(), active, empty_world(), now);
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

    /// F19 回归：Runner 窗口不再无条件 `.incognito(true)`——Linux WebKitGTK 上那会
    /// 跳过 custom protocol 注册，run.html 显示 "The URL can't be shown"。
    #[test]
    fn runner_window_uses_platform_storage_policy() {
        let source = include_str!("city_run_window.rs");
        let open = source.split("fn open(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(open.contains("apply_runner_webview_storage(app, run_id, builder)"));
        assert!(!open.contains(".incognito("), "open() must delegate storage policy to apply_runner_webview_storage");
        let policy = source.split("fn apply_runner_webview_storage").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(policy.contains("RUNNER_STORE.apply("), "storage policy lives in the shared WindowStore");
        assert!(source.contains("WindowStore::new(\"runner-webview\""));
        let shared = include_str!("isolated_webview_store.rs");
        assert!(shared.contains(".data_directory(dir).incognito(false)"));
    }

    /// RUN-02A：启动冻结的 Scene Overlay 经 world.read 原样返回；无 overlay 时为空；
    /// creator.* 与其它 Run 的数据一律拒绝；损坏的 overlay 在 freeze 时 fail-closed。
    #[test]
    fn frozen_scene_overlay_is_served_on_world_read() {
        use crate::creator_city_scene_overlay::{commit_city_scene, preview_city_scene, tests::{receipt_for, scene_ops}};
        let home = temp_home("city-run-world-read");
        let build_id = write_build(&home, "community.world-read", "1.0.0");
        let city = create_install_city(&home, "World Read", "city-create");
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        // 无 overlay：freeze 为空。
        let empty = crate::creator_city_scene_overlay::freeze_city_scene_for_run(&home, &city_id, 0).unwrap();
        assert!(empty.overlay.is_none());
        // 提交 factory 场景飞机。
        let scene = preview_city_scene(&home, "local", "studio-test", &city_id, 0, None, None, &scene_ops("scenic-plane", 30)).unwrap();
        commit_city_scene(&home, "local", "studio-test", &city_id, scene["candidateId"].as_str().unwrap(), 1,
            scene["sceneDigest"].as_str().unwrap(), scene["previewId"].as_str().unwrap(), 0, "confirm-scenery", true, &receipt_for(&scene)).unwrap();
        let city = crate::creator_cities::read_city(&home, &city_id).unwrap();
        let revision = city["revision"].as_u64().unwrap();
        assert_eq!(revision, 1);
        // Scene commit 升 revision 后补一份同布局，供 install / activate 的兼容性检查。
        {
            let db = database(&home).unwrap();
            let snapshot: String = db.query_row(
                "SELECT snapshot_json FROM creator_city_layouts_v2 WHERE city_id=?1 AND city_revision=0",
                [&city_id], |row| row.get(0)).unwrap();
            db.execute(
                "INSERT INTO creator_city_layouts_v2(city_id,city_revision,world_revision,layout_id,snapshot_json,snapshot_digest,created_at_ms)
                 VALUES (?1,?2,'world-1','layout-1',?3,'digest',2)",
                rusqlite::params![city_id, revision, snapshot]).unwrap();
        }
        let frozen = crate::creator_city_scene_overlay::freeze_city_scene_for_run(&home, &city_id, revision).unwrap();
        assert_eq!(frozen.overlay.as_ref().unwrap()["sceneDigest"], scene["sceneDigest"]);
        assert_eq!(frozen.overlay.as_ref().unwrap()["scene"]["objects"][0]["id"], "scenic-plane");
        // 损坏：改 sceneDigest 后 freeze fail-closed。
        {
            let db = database(&home).unwrap();
            let mut raw: String = db.query_row(
                "SELECT document_json FROM creator_city_revisions WHERE city_id=?1 AND revision=?2",
                rusqlite::params![city_id, revision], |row| row.get(0)).unwrap();
            let mut doc: Value = serde_json::from_str(&raw).unwrap();
            doc["sceneOverlay"]["sceneDigest"] = json!(format!("sha256:{}", "0".repeat(64)));
            raw = doc.to_string();
            db.execute(
                "UPDATE creator_city_revisions SET document_json=?1 WHERE city_id=?2 AND revision=?3",
                rusqlite::params![raw, city_id, revision]).unwrap();
            db.execute(
                "UPDATE creator_cities SET document_json=?1 WHERE city_id=?2",
                rusqlite::params![raw, city_id]).unwrap();
        }
        assert_eq!(
            crate::creator_city_scene_overlay::freeze_city_scene_for_run(&home, &city_id, revision).unwrap_err(),
            "city_scene_invalid");
        // 恢复正确 digest 再装 Run，验证 world.read / 越权。
        {
            let db = database(&home).unwrap();
            let mut doc: Value = serde_json::from_str(&db.query_row(
                "SELECT document_json FROM creator_city_revisions WHERE city_id=?1 AND revision=?2",
                rusqlite::params![city_id, revision], |row| row.get::<_, String>(0)).unwrap()).unwrap();
            doc["sceneOverlay"]["sceneDigest"] = scene["sceneDigest"].clone();
            let raw = doc.to_string();
            db.execute(
                "UPDATE creator_city_revisions SET document_json=?1 WHERE city_id=?2 AND revision=?3",
                rusqlite::params![raw, city_id, revision]).unwrap();
            db.execute(
                "UPDATE creator_cities SET document_json=?1 WHERE city_id=?2",
                rusqlite::params![raw, city_id]).unwrap();
        }
        let installation = install(&home, &build_id, &city, "install-world");
        let registry = CityRunRegistry::default();
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "plugin-city-1", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let world = crate::creator_city_scene_overlay::freeze_city_scene_for_run(&home, &city_id, revision).unwrap();
        let digest = world.overlay.as_ref().unwrap()["sceneDigest"].as_str().unwrap().to_owned();
        crate::city_runtime::record_run_scene_digest(&home, &run_id, Some(&digest)).unwrap();
        registry.insert(run_id.clone(), activated, world, now);
        let label = format!("city-run-{run_id}");
        let read = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
            json!({"request":{"requestId":"w1","method":"city.game.run.world.read","payload":{}}}))).unwrap();
        assert_eq!(read["ok"], true);
        assert_eq!(read["result"]["sceneDigest"], scene["sceneDigest"]);
        assert_eq!(read["result"]["sceneOverlay"]["scene"]["objects"][0]["id"], "scenic-plane");
        assert_eq!(read["result"]["cityRevision"], revision);
        // DB 身份列。
        let stored: Option<String> = database(&home).unwrap().query_row(
            "SELECT scene_digest FROM city_game_runs WHERE run_id=?1", [&run_id], |row| row.get(0)).unwrap();
        assert_eq!(stored.as_deref(), Some(digest.as_str()));
        // 越权：creator.* / 错误 runId。
        let forged = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
            json!({"request":{"requestId":"w2","method":"creator.city.scene.read","payload":{"cityId":city_id}}}))).unwrap();
        assert_eq!(forged["error"]["code"], "run_method_unavailable");
        let wrong = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
            json!({"request":{"requestId":"w3","method":"city.game.run.world.read","payload":{"runId":"game-run-other"}}}))).unwrap();
        assert_eq!(wrong["error"]["code"], "game_run_mismatch");
        // 资产路径不存在 → game_asset_invalid。
        let missing = handle_run_request(&registry, &home, &label, &run_request(&run_id, "plugin_request",
            json!({"request":{"requestId":"w4","method":"city.game.run.world.asset","payload":{"path":"missing.bin","offset":0}}}))).unwrap();
        assert_eq!(missing["error"]["code"], "game_asset_invalid");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// PR #71 review：entities.write.owned 只活在 Runner 页面的 TS host 里
    ///（packages/city-game-sdk/tests/host-v2-owned-entities.test.ts 钉住范围），
    /// Runner 窗口到 Rust 的唯一通道是本模块命令面，这里钉住它没有任何 City
    /// 写方法：方法名单恰好是只读字节/状态/时钟/冻结世界加停止自己的 Run。
    #[test]
    fn runner_method_surface_has_no_city_write() {
        let source = include_str!("city_run_window.rs");
        let body = source.split("fn run_plugin_request(").nth(1).unwrap().split("\n}\n").next().unwrap();
        let arms: Vec<&str> = body.lines().filter_map(|line| line.trim().strip_prefix('"'))
            .filter_map(|rest| rest.split_once("\" =>").map(|(name, _)| name)).collect();
        assert_eq!(arms, ["city.game.run.bytes", "city.game.run.read", "city.game.run.stop", "city.game.run.finalize",
            "city.time.read", "city.game.run.world.read", "city.game.run.world.asset"]);
        assert!(command_allowed("city-run-game-run-x", "city_game_run_request"));
        for command in ["plugin_request", "plugin_message", "creator_city_save", "city_plan_apply", "data_query"] {
            assert!(!command_allowed("city-run-game-run-x", command), "{command}");
        }
    }

    /// P1-b：stop_and_close 的 DB/注册表半——先落停、再释放条目，然后才关窗。
    /// 即便关窗失败（窗口残留），该 Run 已 stopped，claim / bytes 一律拒绝，游戏
    /// 拿不到任何新的 Host 能力；relaunch 也不会被旧条目卡住。
    #[test]
    fn stop_then_release_revokes_the_runner_even_if_its_window_survives() {
        let home = temp_home("city-run-stop-orphan");
        let build_id = write_build(&home, "community.stop-orphan", "1.0.0");
        let city = create_install_city(&home, "Stop Orphan", "city-create");
        let installation = install(&home, &build_id, &city, "stop-orphan");
        let now = now_ms();
        let activated = activate_run(&home, &city, &installation, "city-instance", now);
        let run_id = activated.run()["runId"].as_str().unwrap().to_owned();
        let registry = CityRunRegistry::default();
        registry.insert(run_id.clone(), activated, empty_world(), now);
        let label = format!("{RUNNER_WINDOW_PREFIX}{run_id}");
        crate::city_runtime::stop_run(&home, "city-instance", &json!({"runId": run_id})).unwrap();
        registry.release(&run_id);
        // 窗口假设没关掉：它继续发请求。
        assert_eq!(handle_run_request(&registry, &home, &label, &run_request(&run_id, "claim", json!({}))).unwrap_err(), "game_run_authorization_required");
        let bytes = handle_run_request(&registry, &home, &label, &bytes_request(&run_id)).unwrap();
        assert_eq!(bytes["ok"], json!(false));
        assert_eq!(bytes["error"]["code"], json!("game_run_authorization_required"));
        let status = crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.read", &json!({"runId":run_id})).unwrap();
        assert_eq!(status["status"], "stopped");
        assert!(registry.live_run_ids("city-instance").is_empty(), "no live entry keeps the slot");
        std::fs::remove_dir_all(home).ok();
    }
}

#[cfg(test)]
mod runner_close_tests {
    use super::*;
    use std::cell::Cell;

    struct FakeWindow { close_ok: bool, destroy_ok: bool, closes: Cell<u32>, destroys: Cell<u32> }
    impl FakeWindow {
        fn new(close_ok: bool, destroy_ok: bool) -> Self { Self { close_ok, destroy_ok, closes: Cell::new(0), destroys: Cell::new(0) } }
    }
    impl RunnerWindowHandle for FakeWindow {
        fn close_window(&self) -> Result<(), String> {
            self.closes.set(self.closes.get() + 1);
            if self.close_ok { Ok(()) } else { Err("close refused".into()) }
        }
        fn destroy_window(&self) -> Result<(), String> {
            self.destroys.set(self.destroys.get() + 1);
            if self.destroy_ok { Ok(()) } else { Err("destroy refused".into()) }
        }
    }

    #[test]
    fn a_normal_close_does_not_destroy() {
        let window = FakeWindow::new(true, true);
        assert_eq!(close_runner_window(&window, "run-1"), RunnerWindowClose::Closed);
        assert_eq!((window.closes.get(), window.destroys.get()), (1, 0));
    }

    #[test]
    fn a_failed_close_falls_back_to_destroy_so_no_window_is_left() {
        let window = FakeWindow::new(false, true);
        assert_eq!(close_runner_window(&window, "run-2"), RunnerWindowClose::Destroyed);
        assert_eq!((window.closes.get(), window.destroys.get()), (1, 1));
    }

    #[test]
    fn a_window_that_cannot_be_destroyed_is_reported_as_orphaned() {
        let window = FakeWindow::new(false, false);
        let outcome = close_runner_window(&window, "run-3");
        assert_eq!(outcome, RunnerWindowClose::Orphaned);
        assert_eq!(outcome.label(), "orphaned");
    }
}
