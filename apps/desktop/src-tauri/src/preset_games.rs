//! 首启预置安装（CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC §8.2 / §11）：桌面打包在
//! 资源目录携带 `builtin-games.json`（游戏 ID + pinned ref + buildId + contentDigest
//! 白名单，SPEC §8.2.3——宿主侧唯一允许出现预置游戏 ID 的配置）与各 pinned sealed
//! bundle（`games/` 资源键，与 code-game/ 同层）。首启（lib.rs setup）与 Studio 触发
//! （`plugin.preset_games.install`）走同一条幂等安装链：注册表逐条 → 预置 bundle
//! sealed digest 核验（与 CAS 运行时共用 creator_code_game::verify_sealed_build，
//! 不长第二份校验）→ 注册表 pin（buildId/contentDigest）与实际产物比对 → 临时
//! staging 目录核验后原子改名进 CAS `code-games/builds/<buildId>` → 安装注册表落行。
//! 幂等边界：`city_preset_games` 以 game_id 为主键——已预置同 build 不重装；
//! 注册表钉住的打包构建变了时（F34，Bear 2026-12-08 批准，偏离原 SPEC 的“只走
//! updateConfirmation”）启动即把内置预置行与仍停在旧预置构建上的城市安装升级到
//! 打包构建，安装 status（含 disabled）原样保留；存在用户自装/改动过的同 ID 安装
//! 或正式 Run 进行中时整条跳过（见 upgrade_entry）；用户已在
//! `city_game_installations` 装过同 ID（任意城市/任意 build）时跳过，绝不覆盖用户
//! 安装；CAS 内已有同 buildId 目录时只核验不覆盖，损坏即 fail-closed 拒装上报
//! （§11 game_package_missing / builtin_games_config_invalid 语义，不回退任何内嵌
//! 路径）。注册表缺失=无预置（首启记日志继续）；注册表损坏/与 bundle 不一致=
//! fail-closed 拒装并在方法面/status 上报。本模块不实现游戏规则，也不进 authority DB。
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use crate::creator_store::{database, now_ms};

/// 单 bundle 核验后的落盘枚举：固定四件 + manifest.assets 声明的资产路径
/// （verify 阶段已做 traversal/symlink/大小防护，这里只按同一清单复制）。
const SEALED_FIXED_FILES: [&str; 4] = ["manifest.json", "build.json", "game.js", "game.js.map"];
/// 复制上限：单文件 2 MiB（与 verify_sealed_build 的 sealed_file 上限一致），
/// 总量 6 MiB（verify 的 5 MiB 预览包络 + 信封余量，防御性收口）。
const COPY_FILE_MAX_BYTES: usize = 2_000_000;
const COPY_TOTAL_MAX_BYTES: usize = 6_000_000;

/// 全部预置安装操作的进程级串行锁：首启钩子与 plugin.preset_games.install 可能
/// 并发，CAS staging/改名与注册表落行在互斥下串行（跨进程由 SQLite Immediate
/// 事务兜底）。
fn preset_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 预置注册表（builtin-games.json）解析结果；字段在 load_registry 处 fail-closed 校验。
struct PresetRegistry {
    games: Vec<PresetEntry>,
}
struct PresetEntry {
    game_id: String,
    pinned_ref: String,
    build_id: String,
    content_digest: String,
    bundle_dir: String,
}

pub(crate) fn migrate(db: &rusqlite::Connection) -> Result<(), &'static str> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS city_preset_games (
        game_id TEXT PRIMARY KEY, build_id TEXT NOT NULL, content_digest TEXT NOT NULL,
        pinned_ref TEXT NOT NULL, status TEXT NOT NULL,
        installed_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
    );").map_err(|_| "creator_store_unavailable")?;
    Ok(())
}

fn valid_game_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && value.starts_with(|c: char| c.is_ascii_alphanumeric())
        && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '_' | '-'))
}
fn valid_pinned_ref(value: &str) -> bool {
    !value.is_empty() && value.len() <= 200
        && value.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'@' | b'.' | b':' | b'/' | b'-' | b'_' | b'+'))
}
fn valid_build_id(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}
fn valid_content_digest(value: &str) -> bool {
    value.len() == 71 && value.starts_with("sha256:") && valid_build_id(&value[7..])
}
/// bundleDir 是资源根下的相对路径：段非空、无「.」「..」、无反斜杠/前导分隔符、
/// 字符集收口——join 后不含路径遍历。
fn valid_bundle_dir(value: &str) -> bool {
    !value.is_empty() && value.len() <= 200 && !value.starts_with('/') && !value.contains('\\')
        && value.split('/').all(|segment| !segment.is_empty() && segment != "." && segment != ".."
            && segment.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-')))
}

fn exact_payload(payload: &Value, keys: &[&str]) -> bool {
    payload.as_object().is_some_and(|map| map.len() == keys.len() && keys.iter().all(|key| map.contains_key(*key)))
}

/// 有界读取 + fail-closed 解析（注册表损坏=invalid，缺失=missing；SPEC §11）。
fn read_bounded(path: &Path, max: usize) -> Result<Vec<u8>, &'static str> {
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(|error| if error.kind() == std::io::ErrorKind::NotFound {
        "builtin_games_config_missing"
    } else {
        "builtin_games_config_invalid"
    })?;
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes).map_err(|_| "builtin_games_config_invalid")?;
    if bytes.len() > max { return Err("builtin_games_config_invalid"); }
    Ok(bytes)
}

/// 注册表契约（存在即读）：顶层恰为 {schemaVersion, kind, games}；schemaVersion 1、
/// kind "builtin-games"、games ≤16 条；每条恰为 {gameId, pinnedRef, buildId,
/// contentDigest, bundleDir}，gameId 唯一。任何偏差都是 builtin_games_config_invalid，
/// 绝不部分采纳。
fn load_registry(resource_dir: Option<&Path>) -> Result<PresetRegistry, &'static str> {
    const MAX_REGISTRY_BYTES: usize = 64 * 1024;
    const MAX_GAMES: usize = 16;
    let resource_dir = resource_dir.ok_or("builtin_games_config_missing")?;
    let bytes = read_bounded(&resource_dir.join("builtin-games.json"), MAX_REGISTRY_BYTES)?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| "builtin_games_config_invalid")?;
    if !exact_payload(&value, &["schemaVersion", "kind", "games"])
        || value["schemaVersion"].as_u64() != Some(1)
        || value["kind"].as_str() != Some("builtin-games") {
        return Err("builtin_games_config_invalid");
    }
    let entries = value["games"].as_array().filter(|games| games.len() <= MAX_GAMES).ok_or("builtin_games_config_invalid")?;
    let mut games = Vec::new();
    for entry in entries {
        if !exact_payload(entry, &["gameId", "pinnedRef", "buildId", "contentDigest", "bundleDir"]) {
            return Err("builtin_games_config_invalid");
        }
        let (game_id, pinned_ref, build_id, content_digest, bundle_dir) = (
            entry["gameId"].as_str(), entry["pinnedRef"].as_str(), entry["buildId"].as_str(),
            entry["contentDigest"].as_str(), entry["bundleDir"].as_str());
        let (Some(game_id), Some(pinned_ref), Some(build_id), Some(content_digest), Some(bundle_dir)) =
            (game_id, pinned_ref, build_id, content_digest, bundle_dir) else { return Err("builtin_games_config_invalid") };
        if !valid_game_id(game_id) || !valid_pinned_ref(pinned_ref) || !valid_build_id(build_id)
            || !valid_content_digest(content_digest) || !valid_bundle_dir(bundle_dir) {
            return Err("builtin_games_config_invalid");
        }
        if games.iter().any(|game: &PresetEntry| game.game_id == game_id) { return Err("builtin_games_config_invalid"); }
        games.push(PresetEntry {
            game_id: game_id.to_owned(), pinned_ref: pinned_ref.to_owned(), build_id: build_id.to_owned(),
            content_digest: content_digest.to_owned(), bundle_dir: bundle_dir.to_owned(),
        });
    }
    Ok(PresetRegistry { games })
}

fn cas_build_dir(data_home: &Path, build_id: &str) -> PathBuf {
    data_home.join("code-games").join("builds").join(build_id)
}

/// plugin 方法面：`plugin.preset_games.status`（查询注册表与安装状态）与
/// `plugin.preset_games.install`（触发幂等预置安装）。enabled 由 plugins.json 的
/// `presetGames` 声明（描述表声明即边界）；两方法 payload 均恰为空对象。
pub fn handle(enabled: bool, data_home: &Path, resource_dir: Option<&Path>, method: &str, payload: &Value) -> Result<Value, &'static str> {
    let _serialized = preset_lock();
    if !enabled { return Err("permission_denied"); }
    if !exact_payload(payload, &[]) { return Err("game_argument_invalid"); }
    match method {
        "plugin.preset_games.status" => status(data_home, resource_dir),
        "plugin.preset_games.install" => install_all_locked(data_home, resource_dir),
        _ => Err("method_unavailable"),
    }
}

/// 首启钩子入口（lib.rs setup）：幂等安装全部注册表条目。注册表缺失/损坏时返回
/// 结构化错误码，由调用方记日志继续启动（§11：预置缺席不影响其余功能）。
pub fn install_all(data_home: &Path, resource_dir: Option<&Path>) -> Result<Value, &'static str> {
    let _serialized = preset_lock();
    install_all_locked(data_home, resource_dir)
}

fn install_all_locked(data_home: &Path, resource_dir: Option<&Path>) -> Result<Value, &'static str> {
    let registry = load_registry(resource_dir)?;
    // load_registry 对 None 已返回 missing；这里取实参供逐条核验使用。
    let resource_dir = resource_dir.ok_or("builtin_games_config_missing")?;
    let mut installed = Vec::new();
    let mut upgraded = Vec::new();
    let mut skipped = Vec::new();
    let mut failed = Vec::new();
    for entry in &registry.games {
        match install_entry(data_home, resource_dir, entry) {
            Ok(outcome) => match outcome["outcome"].as_str() {
                Some("installed") => installed.push(outcome),
                Some("upgraded") => upgraded.push(outcome),
                _ => skipped.push(outcome),
            },
            Err(code) => failed.push(json!({"gameId": entry.game_id, "code": code})),
        }
    }
    Ok(json!({"schemaVersion":1,"registry":{"status":"ok","count":registry.games.len()},
        "installed":installed,"upgraded":upgraded,"skipped":skipped,"failed":failed}))
}

/// 单条目安装：幂等检查（已预置/用户已装即跳过）→ bundle 核验与 pin 比对 →
/// CAS staging + 原子改名 → 安装注册表落行（Immediate 事务内复检兜底跨进程）。
fn install_entry(data_home: &Path, resource_dir: &Path, entry: &PresetEntry) -> Result<Value, &'static str> {
    // 幂等第一道：已预置（任意 build）与用户已装（任意城市、任意 build）都不动。
    {
        let db = database(data_home)?;
        migrate(&db)?;
        if let Some((build_id, status)) = preset_row(&db, &entry.game_id)? {
            if build_id == entry.build_id {
                return Ok(json!({"gameId": entry.game_id, "outcome": "skipped", "reason": "preset_installed",
                    "presetBuildId": build_id, "presetStatus": status}));
            }
            drop(db);
            // F34：打包的预置构建变了 → 升级内置预置安装（用户安装/改动过的绝不动）。
            return upgrade_entry(data_home, resource_dir, entry, &build_id);
        }
        if user_installed(&db, &entry.game_id)? {
            return Ok(json!({"gameId": entry.game_id, "outcome": "skipped", "reason": "user_installed"}));
        }
    }
    stage_entry(data_home, resource_dir, entry)?;
    // 安装注册表落行；进程锁 + Immediate 事务内复检（跨进程并发兜底）。
    let now = now_ms();
    let mut db = database(data_home)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    if tx.query_row("SELECT 1 FROM city_preset_games WHERE game_id=?1", [&entry.game_id], |_| Ok(())).optional()
        .map_err(|_| "creator_store_unavailable")?.is_some() {
        return Ok(skip(entry, "preset_installed"));
    }
    if tx.query_row("SELECT 1 FROM city_game_installations WHERE game_id=?1", [&entry.game_id], |_| Ok(()))
        .optional().map_err(|_| "creator_store_unavailable")?.is_some() {
        return Ok(skip(entry, "user_installed"));
    }
    tx.execute("INSERT INTO city_preset_games(game_id,build_id,content_digest,pinned_ref,status,installed_at_ms,updated_at_ms)
        VALUES (?1,?2,?3,?4,'installed',?5,?5)",
        rusqlite::params![entry.game_id, entry.build_id, entry.content_digest, entry.pinned_ref, now])
        .map_err(|_| "creator_store_unavailable")?;
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    Ok(json!({"gameId": entry.game_id, "outcome": "installed", "buildId": entry.build_id,
        "contentDigest": entry.content_digest}))
}

/// bundle 核验 + pin 比对 + CAS 发布（首装与 F34 升级共用）。返回核验过的产物。
fn stage_entry(data_home: &Path, resource_dir: &Path, entry: &PresetEntry) -> Result<crate::creator_code_game::SealedBuild, &'static str> {
    // bundle 根：资源根 + 注册表声明的 bundleDir；canonicalize 后必须仍在资源根下
    // （bundleDir 已收口字符集，这里再防符号链接逃逸；sealed_file 在文件层也拒绝
    // symlink，双保险）。
    let bundle_root = {
        let root = resource_dir.canonicalize().map_err(|_| "game_package_integrity_failed")?;
        let resolved = resource_dir.join(&entry.bundle_dir).canonicalize().map_err(|_| "game_package_integrity_failed")?;
        if !resolved.starts_with(&root) { return Err("game_package_integrity_failed"); }
        resolved
    };
    // sealed 核验 + pin 比对：注册表（buildId/contentDigest/gameId）必须与实际产物
    // 一致，不一致即 builtin_games_config_invalid（§11），绝不装进 CAS。
    let verified = crate::creator_code_game::verify_sealed_build(&bundle_root)
        .map_err(|_| "game_package_integrity_failed")?;
    if verified.record.get("buildId").and_then(Value::as_str) != Some(entry.build_id.as_str())
        || verified.content_digest != entry.content_digest
        || verified.manifest.get("gameId").and_then(Value::as_str) != Some(entry.game_id.as_str()) {
        return Err("builtin_games_config_invalid");
    }
    // CAS 收口：同 buildId 目录已存在只核验不覆盖（损坏 fail-closed，绝不动字节）；
    // 缺失则 staging 复制 → 复核 → 原子改名（崩溃残留 staging 不占正式位）。
    let target = cas_build_dir(data_home, &entry.build_id);
    if !publish_to_cas(&target, &bundle_root, &verified)? {
        return Err("game_package_integrity_failed");
    }
    Ok(verified)
}

/// F34 升级阻断条件（只读判定，事务内复检）：
/// - `user_installed`：该 gameId 存在不是旧/新预置构建的城市安装（用户自装或改过）；
/// - `run_active`：该 gameId 有未过期的正式 Run。
fn upgrade_blocker(db: &rusqlite::Connection, game_id: &str, old_build: &str, new_build: &str, now: u64) -> Result<Option<&'static str>, &'static str> {
    let foreign: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM city_game_installations WHERE game_id=?1 AND build_id NOT IN (?2,?3))",
        rusqlite::params![game_id, old_build, new_build], |row| row.get(0)).map_err(|_| "creator_store_unavailable")?;
    if foreign { return Ok(Some("user_installed")); }
    let running: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM city_game_runs WHERE game_id=?1 AND status='active' AND expires_at_ms>?2)",
        rusqlite::params![game_id, now], |row| row.get(0)).map_err(|_| "creator_store_unavailable")?;
    if running { return Ok(Some("run_active")); }
    Ok(None)
}

/// F34：打包的预置构建与已装预置不同 → 把内置预置（city_preset_games 行 + 仍
/// 停在旧预置构建上的城市安装）升级到打包构建。用户自装/改动过的安装、
/// 正式 Run 进行中、新构建与某城市不兼容时整条跳过；安装 status（含
/// disabled）与 city_revision 原样保留；旧 CAS 构建不删。
fn upgrade_entry(data_home: &Path, resource_dir: &Path, entry: &PresetEntry, old_build: &str) -> Result<Value, &'static str> {
    let skip_upgrade = |reason: &'static str| {
        agent_vitals_runtime::logging::log_info("preset_games", &format!(
            "upgrade skipped game={} from={} to={} reason={reason}", entry.game_id, old_build, entry.build_id));
        Ok(json!({"gameId": entry.game_id, "outcome": "skipped", "reason": reason,
            "presetBuildId": old_build, "packagedBuildId": entry.build_id}))
    };
    {
        let db = database(data_home)?;
        crate::city_runtime::migrate(&db)?;
        if let Some(reason) = upgrade_blocker(&db, &entry.game_id, old_build, &entry.build_id, now_ms())? { return skip_upgrade(reason); }
    }
    let verified = stage_entry(data_home, resource_dir, entry)?;
    let now = now_ms();
    let mut db = database(data_home)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    // 事务内复检：预置行仍停在旧构建、阻断条件仍不成立。
    if preset_row(&tx, &entry.game_id)?.map(|(build, _)| build).as_deref() != Some(old_build) {
        return skip_upgrade("preset_changed");
    }
    if let Some(reason) = upgrade_blocker(&tx, &entry.game_id, old_build, &entry.build_id, now)? { return skip_upgrade(reason); }
    let installations = {
        let mut statement = tx.prepare("SELECT installation_id,city_id,city_revision,status FROM city_game_installations
            WHERE game_id=?1 AND build_id=?2 ORDER BY installation_id")
            .map_err(|_| "creator_store_unavailable")?;
        let rows = statement.query_map(rusqlite::params![entry.game_id, old_build], |row| Ok((
            row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, u64>(2)?, row.get::<_, String>(3)?)))
            .map_err(|_| "creator_store_unavailable")?
            .collect::<Result<Vec<_>, _>>().map_err(|_| "creator_store_unavailable")?;
        rows
    };
    for (_, city_id, revision, status) in &installations {
        if status != "installed" { continue; }
        let compatible = crate::city_game_install::compatibility(&tx, &verified.manifest, city_id, *revision)
            .map(|(compatible, _)| compatible).unwrap_or(false);
        if !compatible { return skip_upgrade("city_game_incompatible"); }
    }
    tx.execute("UPDATE city_preset_games SET build_id=?2,content_digest=?3,pinned_ref=?4,updated_at_ms=MAX(updated_at_ms+1,?5)
        WHERE game_id=?1 AND build_id=?6",
        rusqlite::params![entry.game_id, entry.build_id, entry.content_digest, entry.pinned_ref, now, old_build])
        .map_err(|_| "creator_store_unavailable")?;
    let upgraded = tx.execute("UPDATE city_game_installations SET build_id=?3,updated_at_ms=MAX(updated_at_ms+1,?4)
        WHERE game_id=?1 AND build_id=?2",
        rusqlite::params![entry.game_id, old_build, entry.build_id, now]).map_err(|_| "creator_store_unavailable")?;
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    let ids: Vec<&str> = installations.iter().map(|(id, _, _, _)| id.as_str()).collect();
    agent_vitals_runtime::logging::log_info("preset_games", &format!(
        "upgrade game={} from={} to={} installations={} ids={}", entry.game_id, old_build, entry.build_id, upgraded, ids.join(",")));
    Ok(json!({"gameId": entry.game_id, "outcome": "upgraded", "fromBuildId": old_build, "buildId": entry.build_id,
        "contentDigest": entry.content_digest, "installations": upgraded}))
}

fn skip(entry: &PresetEntry, reason: &str) -> Value {
    json!({"gameId": entry.game_id, "outcome": "skipped", "reason": reason})
}

/// CAS 发布。返回 false 表示目标已存在但核验失败（fail-closed，调用方拒装上报）。
fn publish_to_cas(target: &Path, source_root: &Path, verified: &crate::creator_code_game::SealedBuild) -> Result<bool, &'static str> {
    let matches_expected = |existing: &crate::creator_code_game::SealedBuild| {
        existing.content_digest == verified.content_digest
            && existing.record.get("buildId") == verified.record.get("buildId")
    };
    if target.exists() {
        return match crate::creator_code_game::verify_sealed_build(target) {
            Ok(existing) => Ok(matches_expected(&existing)),
            Err(_) => Ok(false),
        };
    }
    let builds_dir = target.parent().ok_or("storage_unavailable")?;
    std::fs::create_dir_all(builds_dir).map_err(|_| "storage_unavailable")?;
    // 其他进程可能正在发布同一 build；只能清理由本次请求独占创建的目录。
    let unique = crate::creator_store::new_id("preset-tmp-").map_err(|_| "storage_unavailable")?;
    let staging = builds_dir.join(format!("{}.{unique}", target.file_name().and_then(|name| name.to_str()).unwrap_or_default()));
    std::fs::create_dir(&staging).map_err(|_| "storage_unavailable")?;
    let cleanup = |staging: &Path| { let _ = std::fs::remove_dir_all(staging); };
    let result = (|| -> Result<(), &'static str> {
        let mut files: Vec<String> = SEALED_FIXED_FILES.iter().map(|s| s.to_string()).collect();
        for asset in verified.manifest.get("assets").and_then(Value::as_array).cloned().unwrap_or_default() {
            if let Some(path) = asset.get("path").and_then(Value::as_str) { files.push(path.to_string()); }
        }
        let mut total = 0usize;
        for relative in &files {
            // 复制走与核验同一 sealed_file（symlink/traversal/大小防护同源）。
            let bytes = crate::creator_code_game::sealed_file(source_root, relative, COPY_FILE_MAX_BYTES).map_err(|_| "game_package_integrity_failed")?;
            total += bytes.len();
            if total > COPY_TOTAL_MAX_BYTES { return Err("game_package_integrity_failed"); }
            let destination = staging.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
            if let Some(parent) = destination.parent() { std::fs::create_dir_all(parent).map_err(|_| "storage_unavailable")?; }
            std::fs::write(&destination, &bytes).map_err(|_| "storage_unavailable")?;
        }
        // 复核 staging：拷贝必须与核验产物逐字一致才允许进 CAS。
        let staged = crate::creator_code_game::verify_sealed_build(&staging).map_err(|_| "game_package_integrity_failed")?;
        if staged.content_digest != verified.content_digest { return Err("game_package_integrity_failed"); }
        Ok(())
    })();
    if let Err(code) = result { cleanup(&staging); return Err(code); }
    match std::fs::rename(&staging, target) {
        Ok(()) => Ok(true),
        Err(_) => {
            // 改名失败（目标已出现等）：复核现有目标，一致即视为已就位。
            cleanup(&staging);
            match crate::creator_code_game::verify_sealed_build(target) {
                Ok(existing) => Ok(matches_expected(&existing)),
                Err(_) => Ok(false),
            }
        }
    }
}

fn preset_row(db: &rusqlite::Connection, game_id: &str) -> Result<Option<(String, String)>, &'static str> {
    db.query_row("SELECT build_id,status FROM city_preset_games WHERE game_id=?1", [game_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .optional().map_err(|_| "creator_store_unavailable")
}

/// 已安装预置的钉住构建 ID（玩家面安装编排使用；不可安装即找不到）。
pub(crate) fn preset_build_id(home: &Path, game_id: &str) -> Result<String, &'static str> {
    let db = database(home)?;
    migrate(&db)?;
    let (build_id, status) = preset_row(&db, game_id)?.ok_or("city_game_preset_not_found")?;
    if status != "installed" { return Err("city_game_preset_not_found"); }
    Ok(build_id)
}

fn user_installed(db: &rusqlite::Connection, game_id: &str) -> Result<bool, &'static str> {
    db.query_row("SELECT 1 FROM city_game_installations WHERE game_id=?1 LIMIT 1", [game_id], |_| Ok(()))
        .optional().map(|found| found.is_some()).map_err(|_| "creator_store_unavailable")
}

/// Read-only Studio projection of locally installed presets. CAS is reverified
/// before a build is offered for preview/install; no filesystem paths leave Host.
pub(crate) fn studio_builds(home: &Path) -> Result<Vec<Value>, &'static str> {
    let db = database(home)?;
    migrate(&db)?;
    let mut statement = db.prepare("SELECT game_id,build_id,content_digest,installed_at_ms FROM city_preset_games WHERE status='installed' ORDER BY installed_at_ms DESC,game_id LIMIT 16")
        .map_err(|_| "creator_store_unavailable")?;
    let rows = statement.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, i64>(3)?)))
        .map_err(|_| "creator_store_unavailable")?;
    let mut result = Vec::new();
    for row in rows {
        let (game_id, build_id, digest, installed_at) = row.map_err(|_| "creator_store_unavailable")?;
        if !valid_game_id(&game_id) || !valid_build_id(&build_id) || !valid_content_digest(&digest) { continue; }
        let Ok(build) = crate::creator_code_game::verify_sealed_build(&cas_build_dir(home, &build_id)) else { continue; };
        if build.record.get("buildId").and_then(Value::as_str) != Some(build_id.as_str())
            || build.manifest.get("gameId").and_then(Value::as_str) != Some(game_id.as_str())
            || build.content_digest != digest { continue; }
        result.push(json!({"buildId":build_id,"gameId":game_id,
            "gameVersion":build.manifest.get("version").and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 32),
            "displayName":build.manifest.get("displayName").and_then(Value::as_str).filter(|s| s.chars().count() <= 80 && s.len() <= 320),
            "byteLength":build.record.get("byteLength").and_then(Value::as_u64),"createdAtMs":u64::try_from(installed_at).ok()}));
    }
    Ok(result)
}

/// 玩家面预置目录（RUN-01b SPEC §3.1）：`city_preset_games` 的已安装行 +
/// 只读 manifest 展示字段 + 各城市安装状态。manifest 只解析不做摘要校验
/// （权威校验在 install preview 的 sealed 核验），失败降级为不可安装原因，
/// 绝不产生字节通道。
pub(crate) fn player_catalog(home: &Path, payload: &Value) -> Result<Value, &'static str> {
    let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(20);
    if !(1..=50).contains(&limit) { return Err("game_argument_invalid"); }
    // cityId 键存在就必须是合法字符串；非法类型不接受静默降级为“不过滤”。
    let city = payload.get("cityId").and_then(Value::as_str);
    if payload.get("cityId").is_some() && city.is_none_or(|value| !crate::city_runtime::valid_id(value)) {
        return Err("game_argument_invalid");
    }
    let mut db = database(home)?;
    migrate(&db)?;
    let tx = db.transaction().map_err(|_| "creator_store_unavailable")?;
    let mut statement = tx.prepare("SELECT game_id,build_id,content_digest,pinned_ref,status FROM city_preset_games
        WHERE status='installed' ORDER BY installed_at_ms DESC,game_id LIMIT ?1")
        .map_err(|_| "creator_store_unavailable")?;
    let presets = statement.query_map(params![limit], |row| Ok((
        row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?,
        row.get::<_, String>(3)?, row.get::<_, String>(4)?)))
        .map_err(|_| "creator_store_unavailable")?
        .collect::<Result<Vec<_>, _>>().map_err(|_| "creator_store_unavailable")?;
    drop(statement);
    let mut rows = Vec::with_capacity(presets.len());
    for (game_id, build_id, content_digest, pinned_ref, preset_status) in presets {
        let (installable, reason, display, permissions, entries) =
            preset_display(home, &game_id, &build_id);
        let mut cities = Vec::new();
        let mut city_statement = tx.prepare("SELECT installation_id,city_id,COALESCE(city_revision,0),status FROM city_game_installations
            WHERE game_id=?1 AND (?2 IS NULL OR city_id=?2) ORDER BY updated_at_ms DESC,installation_id LIMIT 50")
            .map_err(|_| "creator_store_unavailable")?;
        let city_rows = city_statement.query_map(params![game_id, city], |row| Ok((
            row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, u64>(2)?, row.get::<_, String>(3)?)))
            .map_err(|_| "creator_store_unavailable")?
            .collect::<Result<Vec<_>, _>>().map_err(|_| "creator_store_unavailable")?;
        drop(city_statement);
        for (installation_id, city_id, city_revision, status) in city_rows {
            cities.push(json!({"installationId":installation_id,"cityId":city_id,
                "installedCityRevision":city_revision,"status":status}));
        }
        rows.push(json!({"gameId":game_id,"displayName":display,"buildId":build_id,
            "pinnedRef":pinned_ref,"contentDigest":content_digest,"presetStatus":preset_status,
            "permissions":permissions,"entries":entries,"cities":cities,
            "installable":installable,"reason":reason}));
    }
    Ok(json!({"presets":rows}))
}

/// 单个预置条目的展示与可安装性：manifest 只读解析；失败按完整性原因降级。
fn preset_display(home: &Path, game_id: &str, build_id: &str) -> (bool, Option<&'static str>, String, Value, Value) {
    let manifest = match crate::creator_code_game::read_build_manifest(home, build_id) {
        Ok(manifest) => manifest,
        Err(_) => return (false, Some("game_package_integrity_failed"), game_id.to_owned(), json!([]), json!([])),
    };
    if manifest.get("gameId").and_then(Value::as_str) != Some(game_id) {
        return (false, Some("game_package_integrity_failed"), game_id.to_owned(), json!([]), json!([]));
    }
    let display = manifest.get("displayName").and_then(Value::as_str).filter(|name| !name.is_empty() && name.len() <= 96)
        .unwrap_or(game_id).to_owned();
    let permissions = manifest.get("permissions").cloned().unwrap_or_else(|| json!([]));
    let entries = manifest.get("entries").and_then(Value::as_array)
        .map(|list| json!(list.iter().filter_map(|entry| entry.get("id").and_then(Value::as_str)
            .map(|id| json!({"id":id,"presentation":entry.get("presentation").cloned().unwrap_or(json!([]))})))
            .collect::<Vec<_>>()))
        .unwrap_or_else(|| json!([]));
    (true, None, display, permissions, entries)
}

/// status：注册表可读时逐条投影 {presetStatus, casStatus, userInstalled}；注册表
/// 缺失/损坏也如实上报（registry.status），不抛错——查询面永远可见失败原因。
fn status(data_home: &Path, resource_dir: Option<&Path>) -> Result<Value, &'static str> {
    let (registry, entries) = match load_registry(resource_dir) {
        Ok(registry) => (json!({"status": "ok", "count": registry.games.len()}), registry.games),
        Err("builtin_games_config_missing") => (json!({"status": "missing"}), Vec::new()),
        Err(_) => (json!({"status": "invalid", "code": "builtin_games_config_invalid"}), Vec::new()),
    };
    let db = database(data_home)?;
    migrate(&db)?;
    let mut games = Vec::new();
    for entry in &entries {
        let preset = preset_row(&db, &entry.game_id)?;
        let (preset_status, preset_build_id) = match &preset {
            Some((build_id, _)) => ("installed", Some(build_id.clone())),
            None => ("absent", None),
        };
        let cas_status = {
            let target = cas_build_dir(data_home, &entry.build_id);
            if !target.exists() { "absent" }
            else if crate::creator_code_game::verify_sealed_build(&target).is_ok_and(|build|
                build.record.get("buildId").and_then(Value::as_str) == Some(entry.build_id.as_str())
                    && build.content_digest == entry.content_digest
                    && build.manifest.get("gameId").and_then(Value::as_str) == Some(entry.game_id.as_str())) { "present" }
            else { "corrupt" }
        };
        games.push(json!({"gameId": entry.game_id, "pinnedRef": entry.pinned_ref,
            "buildId": entry.build_id, "contentDigest": entry.content_digest, "bundleDir": entry.bundle_dir,
            "presetStatus": preset_status, "presetBuildId": preset_build_id,
            "casStatus": cas_status, "userInstalled": user_installed(&db, &entry.game_id)?}));
    }
    Ok(json!({"schemaVersion":1,"registry":registry,"games":games}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::creator_store::{bytes_digest, canonical_json};
    use serde_json::json;

    fn temp_home(tag: &str) -> PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("preset-games-{tag}-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
            + u128::from(NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed))));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 在资源根写一个完整合法的 sealed bundle（与 city_game_install 测试同一配方），
    /// 返回 (buildId, contentDigest)。root 即 `games/<gameId>` 资源键布局。
    fn write_bundle(root: &Path, game_id: &str, version: &str, bundle_text: &str) -> (String, String) {
        let manifest = json!({"schemaVersion":2,"kind":"code-game","gameId":game_id,"displayName":"Preset Test","version":version,
            "entry":"src/index.ts","sdk":{"name":"@oh-agent/city-game-sdk","apiMajor":2},"world":{"requiredCapabilities":["world.snapshot"],"binding":"capability-based"},
            "citySdk":{"name":"@oh-agent/city-sdk","schemaMajor":2},"render":{"compatibleProfiles":[]},
            "presentation":{"supported":["exclusive"],"default":"exclusive"},"entries":[{"id":"main","export":"default","presentation":["exclusive"]}],
            "permissions":["world.read"],"limits":{"maxEntities":1,"maxProjectiles":0},"assets":[]});
        let bundle = bundle_text.as_bytes();
        let map = b"{}";
        let manifest_digest = bytes_digest(canonical_json(&manifest).unwrap().as_bytes());
        let bundle_digest = bytes_digest(bundle);
        let map_digest = bytes_digest(map);
        let content_digest = bytes_digest(canonical_json(&json!({"manifestDigest":manifest_digest,"bundleDigest":bundle_digest,
            "sourceMapDigest":map_digest,"assetDigests":{}})).unwrap().as_bytes());
        let identity = json!({"domain":"oh-agent-code-game-build-v2","gameId":game_id,"gameVersion":version,
            "manifestDigest":manifest_digest,"contentDigest":content_digest,"sourceRevision":"source","sdkVersion":"1","toolchainVersion":"tool"});
        let build_id = bytes_digest(canonical_json(&identity).unwrap().as_bytes()).trim_start_matches("sha256:").to_string();
        let dir = root.join("games").join(game_id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("manifest.json"), canonical_json(&manifest).unwrap()).unwrap();
        std::fs::write(dir.join("game.js"), bundle).unwrap();
        std::fs::write(dir.join("game.js.map"), map).unwrap();
        let record = json!({"schemaVersion":2,"kind":"code-game-build","buildId":build_id,"gameId":game_id,"gameVersion":version,
            "manifestSchemaVersion":2,"sdk":manifest["sdk"],"entry":"src/index.ts","bundle":"game.js","byteLength":bundle.len(),
            "bundleDigest":bundle_digest,"sourceMapDigest":map_digest,"manifestDigest":manifest_digest,"assetDigests":{},
            "contentDigest":content_digest,"sourceRevision":"source","sdkVersion":"1","toolchainVersion":"tool","bundler":"test"});
        std::fs::write(dir.join("build.json"), canonical_json(&record).unwrap()).unwrap();
        (build_id, content_digest)
    }

    fn entry_json(game_id: &str, build_id: &str, content_digest: &str) -> Value {
        json!({"gameId":game_id,"pinnedRef":"agent-city-games@abc123","buildId":build_id,
            "contentDigest":content_digest,"bundleDir":format!("games/{game_id}")})
    }

    fn write_registry(root: &Path, games: &[Value]) {
        std::fs::write(root.join("builtin-games.json"),
            serde_json::to_vec(&json!({"schemaVersion":1,"kind":"builtin-games","games":games})).unwrap()).unwrap();
    }

    struct Fixture { home: PathBuf, resource: PathBuf }
    impl Fixture {
        fn new(tag: &str) -> Self {
            let fixture = Fixture { home: temp_home(tag), resource: temp_home(&format!("{tag}-res")) };
            fixture
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.home).ok();
            std::fs::remove_dir_all(&self.resource).ok();
        }
    }

    #[test]
    fn preset_build_can_be_confirmed_as_a_city_scoped_installation() {
        use crate::creator_city_scene_overlay::{commit_city_scene, preview_city_scene, read_city_scene, tests::{receipt_for, scene_ops}};

        let fixture = Fixture::new("city-install");
        let (build_id, content_digest) = write_bundle(&fixture.resource, "preset.city", "1.0.0", "export default {};");
        write_registry(&fixture.resource, &[entry_json("preset.city", &build_id, &content_digest)]);
        let preinstalled = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(preinstalled["installed"][0]["buildId"], build_id);
        let discoverable = crate::creator_code_game::studio_builds(&fixture.home, 20).unwrap();
        assert_eq!(discoverable["builds"].as_array().unwrap().len(), 1);
        assert_eq!(discoverable["builds"][0]["buildId"], build_id);
        assert_eq!(discoverable["builds"][0]["gameId"], "preset.city");
        let profile = json!({"schemaVersion":1,"id":"desert","version":1,"biome":"arid",
            "geography":{"generator":"arid-dunes-v1","parameters":{"dunes":{"duneScale":190,"duneAmplitude":11,"orientationDeg":18}}},
            "visuals":{"themeId":"desert"}});
        let city = crate::creator_cities::create_city(&fixture.home, "local", "city-op", "Preset City", 42, &profile).unwrap();
        let city_id = city["cityId"].as_str().unwrap();
        let scene = preview_city_scene(&fixture.home, "local", "studio-test", city_id, 0, None, None, &scene_ops("scenic-plane", 30)).unwrap();
        commit_city_scene(&fixture.home, "local", "studio-test", city_id, scene["candidateId"].as_str().unwrap(), 1,
            scene["sceneDigest"].as_str().unwrap(), scene["previewId"].as_str().unwrap(), 0, "confirm-scenery", true, &receipt_for(&scene)).unwrap();
        let city = crate::creator_cities::read_city(&fixture.home, city_id).unwrap();
        let read_scenery = || read_city_scene(&fixture.home, city_id, None).unwrap();
        let scenery = read_scenery();
        assert_eq!(scenery["revision"], 1);
        assert_eq!(scenery["sceneOverlay"]["scene"]["objects"][0]["id"], "scenic-plane");
        assert_eq!(scenery["sceneOverlay"]["scene"]["objects"][0]["components"]["motion"]["kind"], "orbit");
        let request = json!({"buildId":build_id,"targetCityId":city["cityId"],"expectedCityRevision":city["revision"],
            "operationId":"preview-op","runAfterInstall":false,"replaceCurrentView":false,"allowOfficialStoryWrites":false});
        let preview = crate::city_game_install::preview(&fixture.home, &request).unwrap();
        assert_eq!(preview["canInstall"], true);
        let committed = crate::city_game_install::commit(&fixture.home, &json!({"previewId":preview["previewId"],"operationId":"commit-op"})).unwrap();
        assert_eq!(committed["status"], "installed");
        assert_eq!(committed["buildId"], build_id);
        let listed = crate::city_game_install::list(&fixture.home, &json!({"cityId":city["cityId"]})).unwrap();
        assert_eq!(listed["installations"][0]["buildId"], build_id);
        let installation_id = committed["installationId"].as_str().unwrap();
        let revision = city["revision"].as_u64().unwrap();
        let launch = json!({"installationId":installation_id,"cityId":city_id,"expectedCityRevision":revision,"entry":"main","presentation":"exclusive"});
        let now = crate::creator_store::now_ms();
        let request_approval = |payload: &Value| crate::city_runtime::prepare_installed_run(&fixture.home, "city-instance", payload, now);
        let prepare = |payload: &Value| request_approval(payload)?.approve_for_test(Some(&["world.read"]));
        let mut foreign = launch.clone();
        foreign["cityId"] = json!("city-other");
        assert_eq!(prepare(&foreign).err(), Some("city_game_installation_not_found"));
        let mut stale = launch.clone();
        stale["expectedCityRevision"] = json!(revision + 1);
        assert_eq!(prepare(&stale).err(), Some("creator_city_revision_conflict"));
        let mut bad_entry = launch.clone();
        bad_entry["entry"] = json!("other");
        assert_eq!(request_approval(&bad_entry).err(), Some("game_entry_invalid"));
        let mut wrong_mode = launch.clone();
        wrong_mode["presentation"] = json!("overlay");
        assert_eq!(request_approval(&wrong_mode).err(), Some("game_presentation_unsupported"));
        assert_eq!(prepare(&launch).unwrap().activate("other-instance", now).unwrap_err(), "game_run_mismatch");
        assert_eq!(prepare(&launch).unwrap().activate("city-instance", now + 31_000).unwrap_err(), "game_launch_expired");
        drop(prepare(&launch).unwrap());
        let db = database(&fixture.home).unwrap();
        let run_count = || db.query_row("SELECT COUNT(*) FROM city_game_runs", [], |row| row.get::<_, u64>(0)).unwrap();
        for rejected in [None, Some(&[][..]), Some(&["roads.read"][..]), Some(&["world.read", "roads.read"][..])] {
            assert_eq!(request_approval(&launch).unwrap().approve_for_test(rejected).err(), Some("game_run_authorization_required"));
        }
        assert_eq!(run_count(), 0);

        let prepared = prepare(&launch).unwrap();
        let competing = prepare(&launch).unwrap();
        std::fs::write(cas_build_dir(&fixture.home, &build_id).join("game.js"), b"tampered").unwrap();
        let (snapshot, entry) = prepared.snapshot();
        assert_eq!(snapshot.bundle.as_slice(), b"export default {};");
        assert_eq!(snapshot.content_digest, content_digest);
        assert_eq!(entry.export, "default");
        assert!(crate::creator_code_game::studio_builds(&fixture.home, 20).unwrap()["builds"].as_array().unwrap().is_empty());
        assert_eq!(prepare(&launch).err(), Some("game_package_integrity_failed"));

        let activated = prepared.activate("city-instance", now).unwrap();
        std::fs::write(cas_build_dir(&fixture.home, &build_id).join("game.js"), b"tampered-again").unwrap();
        let run = activated.run();
        assert_eq!(competing.activate("city-instance", now).unwrap_err(), "game_activity_busy");
        assert_eq!(run_count(), 1);
        assert_eq!(run["installationId"], installation_id);
        assert_eq!(run["buildId"], build_id);
        assert_eq!(run["gameId"], "preset.city");
        assert_eq!(run["entry"], "main");
        assert_eq!(run["entryExport"], "default");
        assert_eq!(run["presentation"], "exclusive");
        assert_eq!(run["contentDigest"], content_digest);
        let run_id = run["runId"].as_str().unwrap();
        let original = activated.read_chunk("city-instance", run_id, "game.js", 0, now).unwrap();
        assert_eq!(original, json!({"contentBase64":"ZXhwb3J0IGRlZmF1bHQge307","byteLength":18,"nextOffset":18,"complete":true}));
        assert_eq!(activated.read_chunk("other-instance", run_id, "game.js", 0, now).unwrap_err(), "game_run_mismatch");
        assert_eq!(activated.read_chunk("city-instance", "another-run", "game.js", 0, now).unwrap_err(), "game_run_mismatch");
        assert_eq!(activated.read_chunk("city-instance", run_id, "../game.js", 0, now).unwrap_err(), "game_asset_invalid");
        assert_eq!(activated.read_chunk("city-instance", run_id, "game.js", u64::MAX, now).unwrap_err(), "game_argument_invalid");
        assert_eq!(activated.read_chunk("city-instance", run_id, "game.js", 0, now + crate::city_runtime::RUN_TTL_MS).unwrap_err(), "game_run_cancelled");
        let stored_id: String = db.query_row("SELECT installation_id FROM city_game_runs WHERE run_id=?1", [run_id], |row| row.get(0)).unwrap();
        assert_eq!(stored_id, installation_id);
        let identity = crate::city_runtime::active_installed_run(&db, "city-instance", run_id, now).unwrap();
        assert_eq!(identity.installation_id, installation_id);
        assert_eq!(identity.city_id, city_id);
        assert_eq!(identity.game_id, "preset.city");
        assert_eq!(identity.build_id, build_id);
        assert_eq!(identity.player_id, run["playerScope"]["playerId"].as_str().unwrap());
        assert_eq!(identity.city_revision, revision);
        assert_eq!(crate::city_runtime::active_installed_run(&db, "other-instance", run_id, now).unwrap_err(), "game_run_mismatch");
        assert_eq!(crate::city_runtime::active_installed_run(&db, "city-instance", run_id, now + crate::city_runtime::RUN_TTL_MS).unwrap_err(), "game_run_cancelled");
        db.execute("UPDATE city_game_installations SET build_id='different-build' WHERE installation_id=?1", [installation_id]).unwrap();
        assert_eq!(crate::city_runtime::active_installed_run(&db, "city-instance", run_id, now).unwrap_err(), "game_run_cancelled");
        db.execute("UPDATE city_game_installations SET build_id=?2 WHERE installation_id=?1", rusqlite::params![installation_id,build_id]).unwrap();
        db.execute("UPDATE creator_cities SET revision=?2,document_json=json_set(document_json,'$.revision',?2) WHERE city_id=?1",
            rusqlite::params![city_id,revision + 1]).unwrap();
        assert_eq!(crate::city_runtime::active_installed_run(&db, "city-instance", run_id, now).unwrap_err(), "creator_city_revision_conflict");
        let scope = json!({"runId":run_id});
        assert_eq!(crate::city_runtime::read_run(&fixture.home, "other-instance", &scope).unwrap_err(), "game_run_not_found");
        assert_eq!(crate::city_runtime::read_run(&fixture.home, "city-instance", &scope).unwrap()["status"], "stopped");
        assert_eq!(activated.read_chunk("city-instance", run_id, "game.js", 0, now).unwrap_err(), "game_run_cancelled");
        let slot: Option<String> = db.query_row("SELECT active_slot FROM city_game_runs WHERE run_id=?1", [run_id], |row| row.get(0)).unwrap();
        assert_eq!(slot, None);
        db.execute("UPDATE creator_cities SET revision=?2,document_json=json_set(document_json,'$.revision',?2) WHERE city_id=?1",
            rusqlite::params![city_id,revision]).unwrap();
        assert_eq!(crate::city_runtime::read_run(&fixture.home, "city-instance", &scope).unwrap()["status"], "stopped");

        assert_eq!(crate::city_runtime::read_story(&fixture.home, "city-instance", &scope).unwrap_err(), "game_run_not_found");
        assert_eq!(crate::city_runtime::read_story_run(&fixture.home, "city-instance", &scope).unwrap_err(), "game_run_not_found");
        assert_eq!(crate::city_runtime::stop_run(&fixture.home, "other-instance", &scope).unwrap_err(), "game_run_mismatch");
        for _ in 0..2 {
            assert_eq!(crate::city_runtime::stop_run(&fixture.home, "city-instance", &scope).unwrap()["status"], "stopped");
        }
        assert_eq!(crate::city_runtime::active_installed_run(&db, "city-instance", run_id, now).unwrap_err(), "game_run_cancelled");

        assert_eq!(read_scenery(), scenery);
        std::fs::write(cas_build_dir(&fixture.home, &build_id).join("game.js"), b"export default {};").unwrap();
        let mut update_request = request;
        update_request["operationId"] = json!("pending-update");
        let pending = crate::city_game_install::preview(&fixture.home, &update_request).unwrap();
        let prepared_before_archive = prepare(&launch).unwrap();
        let archive = crate::creator_city_lifecycle::archive_preview(&fixture.home, "local",
            &json!({"cityId":city_id,"expectedCityRevision":revision,"operationId":"archive-preview"})).unwrap();
        crate::creator_city_lifecycle::archive_commit(&fixture.home, "local",
            &json!({"previewId":archive["previewId"],"operationId":"archive-commit","dependencyDigest":archive["dependencyDigest"]})).unwrap();
        assert_eq!(prepare(&launch).err(), Some("creator_city_already_archived"));
        assert_eq!(prepared_before_archive.activate("city-instance", now).unwrap_err(), "creator_city_already_archived");
        let install_while_archived = json!({"previewId":pending["previewId"],"operationId":"commit-archived",
            "updateConfirmation":{"currentBuildId":build_id,"buildId":build_id}});
        assert_eq!(crate::city_game_install::commit(&fixture.home, &install_while_archived).unwrap_err(), "creator_city_already_archived");
        crate::creator_city_lifecycle::archive_restore(&fixture.home, "local",
            &json!({"cityId":city_id,"operationId":"archive-restore"})).unwrap();
        assert_eq!(read_scenery(), scenery);
        let mut explicit = prepare(&launch).unwrap().activate("city-instance", now).unwrap();
        assert_eq!(explicit.stop().unwrap()["status"], "stopped");
        assert_eq!(explicit.stop().unwrap()["status"], "stopped");
        drop(explicit);
        let disposable = prepare(&launch).unwrap().activate("city-instance", now).unwrap();
        let disposable_id = disposable.run()["runId"].as_str().unwrap().to_owned();
        drop(disposable);
        let dropped_status: String = db.query_row("SELECT status FROM city_game_runs WHERE run_id=?1", [disposable_id], |row| row.get(0)).unwrap();
        assert_eq!(dropped_status, "stopped");
        let waiting = prepare(&launch).unwrap();
        let second = prepare(&launch).unwrap().activate("city-instance", now).unwrap();
        let city_before = crate::creator_cities::read_city(&fixture.home, city_id).unwrap();
        let deactivate = |payload: &Value| crate::creator_projects::dispatch_as(&fixture.home, "local", "plugin-creator-studio-1",
            "creator.code.install.deactivate", payload);
        let disabled = json!({"installationId":installation_id,"cityId":city_id,"buildId":build_id,"action":"disable",
            "expectedUpdatedAtMs":listed["installations"][0]["updatedAtMs"],"operationId":"disable-installation"});
        let mut foreign = disabled.clone();
        foreign["cityId"] = json!("city-other");
        assert_eq!(deactivate(&foreign).unwrap_err(), "city_game_installation_not_found");
        assert_eq!(deactivate(&disabled).unwrap()["status"], "disabled");
        assert_eq!(deactivate(&disabled).unwrap()["status"], "disabled");
        assert_eq!(prepare(&launch).err(), Some("city_game_installation_not_found"));
        assert_eq!(waiting.activate("city-instance", now).unwrap_err(), "city_game_installation_not_found");
        let second_status: String = db.query_row("SELECT status FROM city_game_runs WHERE run_id=?1",
            [second.run()["runId"].as_str().unwrap()], |row| row.get(0)).unwrap();
        assert_eq!(second_status, "stopped");
        assert_eq!(crate::city_runtime::active_installed_run(&db, "city-instance", second.run()["runId"].as_str().unwrap(), now).unwrap_err(), "game_run_cancelled");
        assert_eq!(read_scenery(), scenery);

        assert_eq!(crate::city_game_install::commit(&fixture.home, &json!({"previewId":pending["previewId"],"operationId":"stale-commit",
            "updateConfirmation":{"currentBuildId":build_id,"buildId":build_id}})).unwrap_err(), "city_install_existing_game");
        let mut uninstall = disabled;
        uninstall["action"] = json!("uninstall");
        uninstall["operationId"] = json!("uninstall-installation");
        assert_eq!(deactivate(&uninstall).unwrap_err(), "city_game_installation_changed");
        let listed = crate::city_game_install::list(&fixture.home, &json!({"cityId":city_id})).unwrap();
        uninstall["expectedUpdatedAtMs"] = listed["installations"][0]["updatedAtMs"].clone();
        let removed = deactivate(&uninstall).unwrap();
        assert_eq!(removed["status"], "uninstalled");
        assert_eq!(deactivate(&uninstall).unwrap(), removed);
        assert_eq!(crate::city_game_install::list(&fixture.home, &json!({"cityId":city_id})).unwrap()["installations"], json!([]));
        drop(db);
        assert_eq!(crate::creator_cities::read_city(&fixture.home, city_id).unwrap(), city_before);
        assert_eq!(read_scenery(), scenery);
        assert!(crate::creator_code_game::sealed_build_manifest(&fixture.home, &build_id).is_ok());

    }

    #[test]
    fn a_valid_build_with_the_wrong_identity_is_not_accepted_in_cas() {
        let fixture = Fixture::new("wrong-build-identity");
        let (build_id, content_digest) = write_bundle(&fixture.resource, "preset.identity", "1.0.0", "export default {};");
        write_registry(&fixture.resource, &[entry_json("preset.identity", &build_id, &content_digest)]);
        let source = fixture.resource.join("games/preset.identity");
        let target = cas_build_dir(&fixture.home, &build_id);
        std::fs::create_dir_all(&target).unwrap();
        for name in SEALED_FIXED_FILES { std::fs::copy(source.join(name), target.join(name)).unwrap(); }
        let mut record: Value = serde_json::from_slice(&std::fs::read(target.join("build.json")).unwrap()).unwrap();
        record["sourceRevision"] = json!("another-source");
        let identity = json!({"domain":"oh-agent-code-game-build-v2","gameId":record["gameId"],
            "gameVersion":record["gameVersion"],"manifestDigest":record["manifestDigest"],"contentDigest":record["contentDigest"],
            "sourceRevision":record["sourceRevision"],"sdkVersion":record["sdkVersion"],"toolchainVersion":record["toolchainVersion"]});
        record["buildId"] = json!(bytes_digest(canonical_json(&identity).unwrap().as_bytes()).trim_start_matches("sha256:"));
        std::fs::write(target.join("build.json"), canonical_json(&record).unwrap()).unwrap();
        assert!(crate::creator_code_game::verify_sealed_build(&target).is_ok());
        assert_eq!(status(&fixture.home, Some(&fixture.resource)).unwrap()["games"][0]["casStatus"], "corrupt");
        let outcome = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(outcome["failed"][0]["code"], "game_package_integrity_failed");
        assert_eq!(outcome["installed"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn install_does_not_delete_another_process_staging_directory() {
        let fixture = Fixture::new("concurrent-stage");
        let (build_id, content_digest) = write_bundle(&fixture.resource, "preset.race", "1.0.0", "export default {};");
        write_registry(&fixture.resource, &[entry_json("preset.race", &build_id, &content_digest)]);
        let builds = fixture.home.join("code-games").join("builds");
        let other_stage = builds.join(format!("{build_id}.preset-tmp-other-process"));
        std::fs::create_dir_all(&other_stage).unwrap();
        std::fs::write(other_stage.join("in-progress"), b"owned by another process").unwrap();
        let result = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(result["installed"].as_array().unwrap().len(), 1);
        assert_eq!(std::fs::read(other_stage.join("in-progress")).unwrap(), b"owned by another process");
        assert!(crate::creator_code_game::verify_sealed_build(&cas_build_dir(&fixture.home, &build_id)).is_ok());
    }

    #[test]
    fn first_launch_install_is_idempotent_and_upgrades_only_when_the_pinned_build_changes() {
        let fixture = Fixture::new("idempotent");
        let (build_id, content_digest) = write_bundle(&fixture.resource, "preset.alpha", "1.0.0", "export default {};");
        write_registry(&fixture.resource, &[entry_json("preset.alpha", &build_id, &content_digest)]);
        let first = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(first["installed"].as_array().unwrap().len(), 1, "{first}");
        assert_eq!(first["installed"][0]["buildId"], build_id.as_str());
        assert_eq!(first["skipped"].as_array().unwrap().len(), 0);
        // CAS 收口：staging 复核后原子改名进正式位，可直接通过运行时核验。
        let cas = cas_build_dir(&fixture.home, &build_id);
        assert!(crate::creator_code_game::verify_sealed_build(&cas).is_ok());
        assert!(!cas.parent().unwrap().read_dir().unwrap().any(|entry|
            entry.unwrap().file_name().to_string_lossy().contains("preset-tmp-")));
        let db = database(&fixture.home).unwrap();
        let row: (String, String) = db.query_row("SELECT build_id,status FROM city_preset_games WHERE game_id='preset.alpha'", [],
            |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        assert_eq!(row, (build_id.to_string(), "installed".to_string()));
        drop(db);

        // 重复首启：资源 bundle 内容被改（模拟重打包）也绝不重装/覆盖 CAS。
        let replaced = format!("export default REPLACED; // {build_id}");
        write_bundle(&fixture.resource, "preset.alpha", "1.0.0", &replaced);
        let second = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(second["installed"].as_array().unwrap().len(), 0);
        assert_eq!(second["skipped"][0]["reason"], "preset_installed");
        assert_eq!(second["skipped"][0]["presetBuildId"], build_id.as_str());
        assert_eq!(std::fs::read(cas.join("game.js")).unwrap(), b"export default {};");
        let listed = status(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(listed["registry"]["status"], "ok");
        assert_eq!(listed["games"][0]["presetStatus"], "installed");
        assert_eq!(listed["games"][0]["casStatus"], "present");
        assert_eq!(listed["games"][0]["userInstalled"], false);

        // F34：注册表钉住的打包构建真的变了（新 buildId）→ 启动时升级内置预置；
        // 旧 CAS 构建不删不改。
        let (new_build, new_digest) = write_bundle(&fixture.resource, "preset.alpha", "1.0.1", "export default {v:2};");
        write_registry(&fixture.resource, &[entry_json("preset.alpha", &new_build, &new_digest)]);
        let third = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(third["upgraded"][0]["fromBuildId"], build_id.as_str(), "{third}");
        assert_eq!(third["upgraded"][0]["buildId"], new_build.as_str());
        assert!(crate::creator_code_game::verify_sealed_build(&cas_build_dir(&fixture.home, &new_build)).is_ok());
        assert_eq!(std::fs::read(cas.join("game.js")).unwrap(), b"export default {};");
        assert_eq!(preset_build_id(&fixture.home, "preset.alpha").unwrap(), new_build);
    }

    fn seed_installation(home: &Path, id: &str, city: &str, game_id: &str, build_id: &str, status: &str) {
        let db = database(home).unwrap();
        db.execute("INSERT INTO city_game_installations(installation_id,city_id,game_id,build_id,city_revision,status,installed_at_ms,updated_at_ms)
            VALUES (?1,?2,?3,?4,0,?5,10,10)", rusqlite::params![id, city, game_id, build_id, status]).unwrap();
    }

    fn installation(home: &Path, id: &str) -> (String, String, u64) {
        database(home).unwrap().query_row("SELECT build_id,status,updated_at_ms FROM city_game_installations WHERE installation_id=?1", [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).unwrap()
    }

    /// F34 夹具：旧构建已预置并装进两个城市（一个 installed、一个 disabled），
    /// 资源根随后换成新的打包构建。返回 (旧, 新) buildId。
    fn stale_preset(fixture: &Fixture, game_id: &str) -> (String, String) {
        let (old_build, old_digest) = write_bundle(&fixture.resource, game_id, "1.0.0", "export default {};");
        write_registry(&fixture.resource, &[entry_json(game_id, &old_build, &old_digest)]);
        assert_eq!(install_all(&fixture.home, Some(&fixture.resource)).unwrap()["installed"][0]["buildId"], old_build.as_str());
        seed_installation(&fixture.home, "installation-a", "city-a", game_id, &old_build, "installed");
        seed_installation(&fixture.home, "installation-b", "city-b", game_id, &old_build, "disabled");
        let (new_build, new_digest) = write_bundle(&fixture.resource, game_id, "1.1.0", "export default {upgraded:true};");
        write_registry(&fixture.resource, &[entry_json(game_id, &new_build, &new_digest)]);
        (old_build, new_build)
    }

    #[test]
    fn stale_builtin_preset_upgrades_on_launch_keeps_disabled_and_is_idempotent() {
        let fixture = Fixture::new("preset-upgrade");
        let (old_build, new_build) = stale_preset(&fixture, "preset.upgrade");
        let outcome = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(outcome["upgraded"].as_array().unwrap().len(), 1, "{outcome}");
        assert_eq!(outcome["upgraded"][0]["installations"], 2);
        assert_eq!(preset_build_id(&fixture.home, "preset.upgrade").unwrap(), new_build);
        let (build_a, status_a, updated_a) = installation(&fixture.home, "installation-a");
        assert_eq!((build_a.as_str(), status_a.as_str()), (new_build.as_str(), "installed"));
        assert!(updated_a > 10);
        let (build_b, status_b, _) = installation(&fixture.home, "installation-b");
        assert_eq!((build_b.as_str(), status_b.as_str()), (new_build.as_str(), "disabled"), "disabled stays disabled");
        assert!(cas_build_dir(&fixture.home, &old_build).exists(), "the old CAS build is never deleted");
        // 幂等：再次启动只跳过，不再改任何行。
        let again = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(again["upgraded"].as_array().unwrap().len(), 0);
        assert_eq!(again["skipped"][0]["reason"], "preset_installed");
        assert_eq!(installation(&fixture.home, "installation-a").2, updated_a);
    }

    #[test]
    fn preset_upgrade_never_touches_a_user_install_of_the_same_game() {
        let fixture = Fixture::new("preset-upgrade-user");
        let (old_build, new_build) = stale_preset(&fixture, "preset.user");
        seed_installation(&fixture.home, "installation-user", "city-user", "preset.user", &"e".repeat(64), "installed");
        let outcome = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(outcome["skipped"][0]["reason"], "user_installed", "{outcome}");
        assert_eq!(preset_build_id(&fixture.home, "preset.user").unwrap(), old_build);
        assert_eq!(installation(&fixture.home, "installation-a").0, old_build);
        assert_eq!(installation(&fixture.home, "installation-user").0, "e".repeat(64));
        assert!(!cas_build_dir(&fixture.home, &new_build).exists());
    }

    #[test]
    fn preset_upgrade_waits_while_a_formal_run_is_active() {
        let fixture = Fixture::new("preset-upgrade-run");
        let (old_build, new_build) = stale_preset(&fixture, "preset.run");
        let db = database(&fixture.home).unwrap();
        crate::city_runtime::migrate(&db).unwrap();
        let now = now_ms();
        db.execute("INSERT INTO city_game_runs(run_id,city_instance_id,city_id,game_id,player_id,build_id,installation_id,status,active_slot,created_at_ms,expires_at_ms)
            VALUES ('run-live','city-instance','city-a','preset.run','player',?1,'installation-a','active','slot-a',?2,?3)",
            rusqlite::params![old_build, now, now + 600_000]).unwrap();
        drop(db);
        let outcome = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(outcome["skipped"][0]["reason"], "run_active", "{outcome}");
        assert_eq!(installation(&fixture.home, "installation-a").0, old_build);
        // Run 结束后的下一次启动才升级。
        database(&fixture.home).unwrap().execute("UPDATE city_game_runs SET status='stopped',active_slot=NULL WHERE run_id='run-live'", []).unwrap();
        let later = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(later["upgraded"][0]["buildId"], new_build.as_str(), "{later}");
        assert_eq!(installation(&fixture.home, "installation-a").0, new_build);
    }

    #[test]
    fn registry_bundle_digest_mismatch_rejects_install_and_reports() {
        let fixture = Fixture::new("digest-mismatch");
        let (build_id, content_digest) = write_bundle(&fixture.resource, "preset.beta", "1.0.0", "export default {};");
        let mut pinned = entry_json("preset.beta", &build_id, &content_digest);
        pinned["contentDigest"] = json!(format!("sha256:{}", "0".repeat(64)));
        write_registry(&fixture.resource, &[pinned]);
        let outcome = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(outcome["failed"][0]["code"], "builtin_games_config_invalid");
        assert_eq!(outcome["failed"][0]["gameId"], "preset.beta");
        assert_eq!(outcome["installed"].as_array().unwrap().len(), 0);
        assert!(!cas_build_dir(&fixture.home, &build_id).exists());
        let db = database(&fixture.home).unwrap();
        let rows: u64 = db.query_row("SELECT COUNT(*) FROM city_preset_games", [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 0);
        drop(db);
        // 反向不一致：build.json 内部数字被改（bundleDigest 失真）→ sealed 核验失败。
        let fixture = Fixture::new("digest-corrupt");
        let (build_id, content_digest) = write_bundle(&fixture.resource, "preset.gamma", "1.0.0", "export default {};");
        write_registry(&fixture.resource, &[entry_json("preset.gamma", &build_id, &content_digest)]);
        let record_path = fixture.resource.join("games/preset.gamma/build.json");
        let mut record: Value = serde_json::from_slice(&std::fs::read(&record_path).unwrap()).unwrap();
        record["bundleDigest"] = json!(format!("sha256:{}", "1".repeat(64)));
        std::fs::write(&record_path, canonical_json(&record).unwrap()).unwrap();
        let outcome = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(outcome["failed"][0]["code"], "game_package_integrity_failed");
        assert!(!cas_build_dir(&fixture.home, &build_id).exists());
    }

    #[test]
    fn corrupt_registry_fails_closed_for_both_install_and_first_launch() {
        let fixture = Fixture::new("registry-corrupt");
        write_bundle(&fixture.resource, "preset.delta", "1.0.0", "export default {};");
        for (tag, games) in [
            ("not-json", json!([])),
            ("wrong-schema", json!({"schemaVersion":2,"kind":"builtin-games","games":[]})),
            ("unknown-field", json!({"schemaVersion":1,"kind":"builtin-games","games":[],"extra":true})),
            ("bad-build-id", json!([entry_json("preset.delta", "zz", "sha256:0")])),
            ("duplicate-id", json!([
                entry_json("preset.delta", &"a".repeat(64), &format!("sha256:{}", "b".repeat(64))),
                entry_json("preset.delta", &"c".repeat(64), &format!("sha256:{}", "d".repeat(64)))])),
            ("traversal-dir", json!([{
                "gameId":"preset.delta","pinnedRef":"ref","buildId":"a".repeat(64),
                "contentDigest":format!("sha256:{}", "b".repeat(64)),"bundleDir":"games/../escape"}])),
        ] {
            std::fs::write(fixture.resource.join("builtin-games.json"), games.to_string()).unwrap();
            assert_eq!(install_all(&fixture.home, Some(&fixture.resource)).unwrap_err(), "builtin_games_config_invalid", "{tag}");
            assert_eq!(handle(true, &fixture.home, Some(&fixture.resource), "plugin.preset_games.install", &json!({})).unwrap_err(), "builtin_games_config_invalid", "{tag}");
            let listed = handle(true, &fixture.home, Some(&fixture.resource), "plugin.preset_games.status", &json!({})).unwrap();
            assert_eq!(listed["registry"]["status"], "invalid", "{tag}");
            assert_eq!(listed["registry"]["code"], "builtin_games_config_invalid", "{tag}");
        }
        let db = database(&fixture.home).unwrap();
        let rows: u64 = db.query_row("SELECT COUNT(*) FROM city_preset_games", [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn missing_registry_is_reported_and_installs_nothing() {
        let fixture = Fixture::new("registry-missing");
        assert_eq!(install_all(&fixture.home, Some(&fixture.resource)).unwrap_err(), "builtin_games_config_missing");
        assert_eq!(install_all(&fixture.home, None).unwrap_err(), "builtin_games_config_missing");
        let listed = handle(true, &fixture.home, None, "plugin.preset_games.status", &json!({})).unwrap();
        assert_eq!(listed["registry"]["status"], "missing");
        assert_eq!(listed["games"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn user_installed_game_is_never_overwritten_or_double_registered() {
        let fixture = Fixture::new("user-installed");
        let (build_id, content_digest) = write_bundle(&fixture.resource, "preset.epsilon", "1.0.0", "export default {};");
        write_registry(&fixture.resource, &[entry_json("preset.epsilon", &build_id, &content_digest)]);
        // 用户已自行安装同 ID（任意城市、任意 build）→ 预置跳过，不写行不进 CAS。
        let db = database(&fixture.home).unwrap();
        db.execute("INSERT INTO city_game_installations(installation_id,city_id,game_id,build_id,city_revision,status,installed_at_ms,updated_at_ms)
            VALUES ('installation-user','city-user','preset.epsilon','user-build-1',3,'installed',1,1)", []).unwrap();
        drop(db);
        let outcome = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(outcome["skipped"][0]["reason"], "user_installed");
        assert!(!cas_build_dir(&fixture.home, &build_id).exists());
        let db = database(&fixture.home).unwrap();
        let rows: u64 = db.query_row("SELECT COUNT(*) FROM city_preset_games", [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 0);
        // 用户安装记录原样保留。
        let kept: String = db.query_row("SELECT build_id FROM city_game_installations WHERE game_id='preset.epsilon'", [], |row| row.get(0)).unwrap();
        assert_eq!(kept, "user-build-1");
    }

    #[test]
    fn corrupt_existing_cas_build_is_reported_and_never_overwritten() {
        let fixture = Fixture::new("cas-corrupt");
        let (build_id, content_digest) = write_bundle(&fixture.resource, "preset.zeta", "1.0.0", "export default {};");
        write_registry(&fixture.resource, &[entry_json("preset.zeta", &build_id, &content_digest)]);
        let cas = cas_build_dir(&fixture.home, &build_id);
        std::fs::create_dir_all(&cas).unwrap();
        std::fs::write(cas.join("game.js"), b"tampered bytes").unwrap();
        std::fs::write(cas.join("manifest.json"), b"{}").unwrap();
        std::fs::write(cas.join("build.json"), b"{}").unwrap();
        std::fs::write(cas.join("game.js.map"), b"{}").unwrap();
        let outcome = install_all(&fixture.home, Some(&fixture.resource)).unwrap();
        assert_eq!(outcome["failed"][0]["code"], "game_package_integrity_failed");
        assert_eq!(std::fs::read(cas.join("game.js")).unwrap(), b"tampered bytes");
        let db = database(&fixture.home).unwrap();
        let rows: u64 = db.query_row("SELECT COUNT(*) FROM city_preset_games", [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn method_surface_gates_payloads_and_reports_status() {
        let fixture = Fixture::new("method-surface");
        let (build_id, content_digest) = write_bundle(&fixture.resource, "preset.eta", "1.0.0", "export default {};");
        write_registry(&fixture.resource, &[entry_json("preset.eta", &build_id, &content_digest)]);
        // 未声明 presetGames 的插件（描述表声明即边界）与未知 action 拒绝。
        assert_eq!(handle(false, &fixture.home, Some(&fixture.resource), "plugin.preset_games.status", &json!({})), Err("permission_denied"));
        assert_eq!(handle(true, &fixture.home, Some(&fixture.resource), "plugin.preset_games.purge", &json!({})), Err("method_unavailable"));
        // payload 非空对象拒绝。
        assert_eq!(handle(true, &fixture.home, Some(&fixture.resource), "plugin.preset_games.install", &json!({"gameId":"preset.eta"})), Err("game_argument_invalid"));
        // install 触发幂等安装；重复触发跳过。
        let first = handle(true, &fixture.home, Some(&fixture.resource), "plugin.preset_games.install", &json!({})).unwrap();
        assert_eq!(first["installed"][0]["gameId"], "preset.eta");
        let second = handle(true, &fixture.home, Some(&fixture.resource), "plugin.preset_games.install", &json!({})).unwrap();
        assert_eq!(second["installed"].as_array().unwrap().len(), 0);
        assert_eq!(second["skipped"][0]["reason"], "preset_installed");
        let listed = handle(true, &fixture.home, Some(&fixture.resource), "plugin.preset_games.status", &json!({})).unwrap();
        assert_eq!(listed["games"][0]["presetStatus"], "installed");
        assert_eq!(listed["games"][0]["presetBuildId"], build_id.as_str());
    }
}
