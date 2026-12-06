//! 游戏作用域 KV（CITY_BUILTIN_GAMES_SDK_MIGRATION_SPEC §6.3 / R5）：
//! city-game-sdk `GameStorageAPIV1`（get/compareAndSet/delete + revision CAS）的宿主实现。
//! 作用域 = installationId + playerScope + gameId，文档落盘
//! `state/game-storage/<installationId>/<gameId>/<kind>-<playerId>/<key>.json`——路径全部
//! 由宿主组合，调用方只传有界 id；宿主会话上下文没有 installationId，作用域三元组由
//! 可信 City 适配器声明（与 plugin.state 的 key 声明同一信任层级），宿主只做形状与
//! 遍历防护。CAS 语义与 plugin.state / creator_code_workspace 的 expectedRevision 惯例
//! 一致：revision 不匹配时 fail-closed 拒绝（revision_conflict，retryable），当前
//! revision 由调用方 get 重读取得（插件信封错误通道只携带 code，不带数据）。
//! 预算对齐 creator_code_workspace：单值 256 KiB（MAX_WRITE_BYTES 惯例）、每作用域
//! 键数 128（MAX_FILES 惯例）、每作用域总量 4 MiB。方法面
//! plugin.storage.game.get/put/cas/delete/listKeys 仅对 plugins.json 声明
//! `gameStorage` 的插件开放（描述表声明即边界）。listKeys 返回文件名投影
//! （键中冒号存储为连字符），供有界盘点与巡检，不参与游戏读路径。
//! 损坏文件读取报错、写入前保留 `.corrupt-*` 可恢复副本（§9 不静默覆盖）。
//! 本模块不实现游戏规则，也不进 authority DB。
use serde_json::Value;
use rusqlite::{params, Connection, OptionalExtension};
use std::sync::MutexGuard;

/// 单值预算：与 creator_code_workspace 的 MAX_WRITE_BYTES 同量级，覆盖既有
/// flight 档案（48 KiB）与 mecha 检查点（41 KiB）包络并留出增长余量。
const MAX_VALUE_BYTES: usize = 256 * 1024;
/// 信封余量：revision 字段与 JSON 结构开销的防御性上限。
const ENVELOPE_SLACK_BYTES: usize = 1024;
/// 每作用域键数上限：对齐 creator_code_workspace 的 MAX_FILES 惯例。
const MAX_KEYS: usize = 128;
/// 每作用域总量上限（键数 × 典型文档的保守组合，防御手动落盘的失控增长）。
const MAX_SCOPE_BYTES: usize = 4 * 1024 * 1024;
/// listKeys 单次返回上限；超出部分以 truncated 标记（正常写入受 MAX_KEYS 约束）。
const MAX_LIST_KEYS: usize = 128;
/// Match the typed object store's durable idempotency ledger budget.
const MAX_OPERATION_RECEIPTS: u64 = 200_000;

/// 全部游戏存储操作的串行化锁：CAS 的「读版本→校验→临时文件→原子替换」在进程级
/// 互斥下串行执行，同 key 并发请求不会同时通过同一 revision 检查。
fn storage_lock() -> MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// key 形如 `flight-profile:v1`，与 plugin.state 同一约定（小写字母/数字/连字符 +
/// 冒号 + v + 数字）。
fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.split(':').count() == 2 && {
        let mut parts = key.split(':');
        let name = parts.next().unwrap_or("");
        let version = parts.next().unwrap_or("");
        !name.is_empty() && name.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            && version.len() >= 2 && version.starts_with('v') && version[1..].bytes().all(|c| c.is_ascii_digit())
    }
}

/// 作用域组件（gameId / installationId / playerId）：有界、小写、无分隔符、
/// 拒绝「.」「..」——保证 join 后不含路径遍历。
fn valid_scope_component(value: &str, max: usize) -> bool {
    let bytes = value.as_bytes();
    !value.is_empty() && bytes.len() <= max && value != "." && value != ".."
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'-' | b'_'))
}

/// operationId（GameStorageAPIV1 契约字段）：校验重放账本使用的标识。
fn valid_operation_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128
        && value.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
}

/// listKeys 前缀：键字符集的子串（小写/数字/连字符/冒号）。
fn valid_prefix(value: &str) -> bool {
    !value.is_empty() && value.len() <= 64
        && value.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'-' | b':'))
}

/// 解析并校验作用域三元组：installationId + playerScope + gameId。
fn scope(payload: &Value) -> Result<(String, String, String), &'static str> {
    let game_id = payload["gameId"].as_str().ok_or("invalid_storage_scope")?;
    let installation_id = payload["installationId"].as_str().ok_or("invalid_storage_scope")?;
    let player_scope = payload["playerScope"].as_object().ok_or("invalid_storage_scope")?;
    let player_id = player_scope["playerId"].as_str().ok_or("invalid_storage_scope")?;
    let kind = player_scope["kind"].as_str().ok_or("invalid_storage_scope")?;
    if !matches!(kind, "local-profile" | "preview") { return Err("invalid_storage_scope"); }
    if !valid_scope_component(game_id, 128) || !valid_scope_component(installation_id, 128)
        || !valid_scope_component(player_id, 128) { return Err("invalid_storage_scope"); }
    Ok((installation_id.to_owned(), format!("{kind}-{player_id}"), game_id.to_owned()))
}

fn scope_dir(data_home: &std::path::Path, installation_id: &str, player: &str, game_id: &str) -> std::path::PathBuf {
    data_home.join(format!("state/game-storage/{installation_id}/{game_id}/{player}"))
}

fn doc_path(dir: &std::path::Path, key: &str) -> std::path::PathBuf {
    dir.join(format!("{}.json", key.replace(':', "-")))
}

/// payload 键集合必须与声明完全一致（fail-closed，拒绝未知与缺失字段）。
fn exact_payload(payload: &Value, keys: &[&str]) -> bool {
    payload.as_object().is_some_and(|map| map.len() == keys.len() && keys.iter().all(|key| map.contains_key(*key)))
}

/// 有界读取：`take(MAX+1)` 截断读取流——超大/损坏文件的内存分配封顶，超限即判
/// 损坏，不整读进内存后再检查。
fn load(path: &std::path::Path) -> Result<Option<(u64, Value)>, &'static str> {
    use std::io::Read;
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("storage_unavailable"),
    };
    let bound = MAX_VALUE_BYTES + ENVELOPE_SLACK_BYTES;
    let mut bytes = Vec::new();
    let mut bounded = file.take(bound as u64 + 1);
    bounded.read_to_end(&mut bytes).map_err(|_| "storage_unavailable")?;
    if bytes.len() > bound { return Err("storage_unavailable"); }
    let parsed: Value = serde_json::from_slice(&bytes).map_err(|_| "storage_unavailable")?;
    let revision = parsed["revision"].as_u64().ok_or("storage_unavailable")?;
    let value = parsed.get("value").cloned().ok_or("storage_unavailable")?;
    if !value.is_null() && !value.is_object() { return Err("storage_unavailable"); }
    Ok(Some((revision, value)))
}

/// 损坏文档：保留可恢复副本（不静默覆盖，§9），按空作用域继续。
fn preserve_corrupt(path: &std::path::Path) -> Result<(), &'static str> {
    // Distinct names prevent two repairs in the same second overwriting the
    // previous backup. If preservation fails, do not replace the original.
    let backup = path.with_extension(format!("corrupt-{}", std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos()));
    if backup.exists() { return Err("storage_unavailable"); }
    std::fs::rename(path, &backup).map_err(|_| "storage_unavailable")
}

/// 当前 revision：缺失按 0；损坏先备份再按 0（写入自愈路径与 plugin.state 一致）。
fn current_revision(path: &std::path::Path) -> Result<u64, &'static str> {
    match load(path) {
        Ok(Some((revision, _))) => Ok(revision),
        Ok(None) => Ok(0),
        Err(_) => {
            preserve_corrupt(path)?;
            Ok(0)
        }
    }
}

/// 预算检查（单值、键数、作用域总量）：只统计常规 .json 文档。
fn check_budgets(dir: &std::path::Path, key: &str, value: &Value, document: &Value) -> Result<(), &'static str> {
    let document_bytes = serde_json::to_vec(document).map_err(|_| "storage_unavailable")?.len();
    if serde_json::to_vec(value).map_err(|_| "storage_unavailable")?.len() > MAX_VALUE_BYTES
        || document_bytes > MAX_VALUE_BYTES + ENVELOPE_SLACK_BYTES {
        return Err("storage_value_too_large");
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("storage_unavailable"),
    };
    let target = format!("{}.json", key.replace(':', "-"));
    let mut count = 0usize;
    let mut total = 0u64;
    let mut existing_bytes = 0u64;
    let mut exists = false;
    let mut target_deleted = false;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy().to_string();
        if !name.ends_with(".json") { continue; }
        let is_deleted = matches!(load(&entry.path()), Ok(Some((_, Value::Null))));
        if !is_deleted { count += 1; }
        let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
        total += size;
        if name == target { exists = true; target_deleted = is_deleted; existing_bytes = size; }
    }
    if !value.is_null() && (!exists || target_deleted) && count + 1 > MAX_KEYS { return Err("storage_key_budget"); }
    if total - existing_bytes + document_bytes as u64 > MAX_SCOPE_BYTES as u64 {
        return Err("storage_scope_full");
    }
    Ok(())
}

/// 纳秒后缀的独立临时文件 + 原子替换（锁已串行化，双保险，同 plugin_state）。
fn commit_document(path: &std::path::Path, document: &Value) -> Result<(), &'static str> {
    let bytes = serde_json::to_vec(document).map_err(|_| "storage_unavailable")?;
    std::fs::create_dir_all(path.parent().expect("game storage dir")).map_err(|_| "storage_unavailable")?;
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    let temp = path.with_extension(format!("tmp-{nanos}"));
    use std::io::Write;
    let mut file = std::fs::File::create(&temp).map_err(|_| "storage_unavailable")?;
    file.write_all(&bytes).map_err(|_| "storage_unavailable")?;
    file.sync_all().map_err(|_| "storage_unavailable")?;
    std::fs::rename(&temp, path).map_err(|_| "storage_unavailable")?;
    #[cfg(unix)]
    std::fs::File::open(path.parent().expect("game storage dir"))
        .and_then(|directory| directory.sync_all()).map_err(|_| "storage_unavailable")?;
    Ok(())
}

/// Journal the intended file replacement before applying it. The caller holds
/// the cross-process storage lock until both the file and receipt are durable.
fn journal(data_home: &std::path::Path) -> Result<Connection, &'static str> {
    let db = Connection::open(data_home.join("state/game-storage/.operations.sqlite")).map_err(|_| "storage_unavailable")?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS operations (
            installation TEXT NOT NULL, player TEXT NOT NULL, game TEXT NOT NULL, operation TEXT NOT NULL,
            request_hash TEXT NOT NULL, key TEXT NOT NULL, document TEXT, result TEXT NOT NULL,
            PRIMARY KEY(installation,player,game,operation)
        );
        CREATE INDEX IF NOT EXISTS operations_pending ON operations(document) WHERE document IS NOT NULL;").map_err(|_| "storage_unavailable")?;
    Ok(db)
}

fn recover_operations(data_home: &std::path::Path, db: &Connection) -> Result<(), &'static str> {
    let mut stmt = db.prepare("SELECT installation,player,game,operation,key,document FROM operations WHERE document IS NOT NULL")
        .map_err(|_| "storage_unavailable")?;
    let rows = stmt.query_map([], |row| Ok((row.get::<_,String>(0)?, row.get::<_,String>(1)?,
        row.get::<_,String>(2)?, row.get::<_,String>(3)?, row.get::<_,String>(4)?, row.get::<_,String>(5)?)))
        .map_err(|_| "storage_unavailable")?;
    for row in rows {
        let (installation, player, game, operation, key, raw) = row.map_err(|_| "storage_unavailable")?;
        if !valid_scope_component(&installation, 128) || !valid_scope_component(&game, 128)
            || !valid_scope_component(&player, 256) || !valid_operation_id(&operation) || !valid_key(&key) {
            return Err("storage_unavailable");
        }
        if raw.len() > MAX_VALUE_BYTES + ENVELOPE_SLACK_BYTES { return Err("storage_unavailable"); }
        let document: Value = serde_json::from_str(&raw).map_err(|_| "storage_unavailable")?;
        if document["revision"].as_u64().filter(|revision| *revision > 0).is_none()
            || !document.get("value").is_some_and(|value| value.is_null() || value.is_object()) {
            return Err("storage_unavailable");
        }
        commit_document(&doc_path(&scope_dir(data_home, &installation, &player, &game), &key), &document)?;
        db.execute("UPDATE operations SET document=NULL WHERE installation=?1 AND player=?2 AND game=?3 AND operation=?4",
            params![installation,player,game,operation]).map_err(|_| "storage_unavailable")?;
    }
    Ok(())
}

fn previous_operation(db: &Connection, payload: &Value, action: &str) -> Result<Option<Value>, &'static str> {
    let (installation, player, game) = scope(payload)?;
    let operation = payload["operationId"].as_str().filter(|id| valid_operation_id(id)).ok_or("invalid_operation_id")?;
    let hash = crate::creator_store::digest(&format!("{action}:{}", crate::creator_store::canonical_json(payload).map_err(|_| "storage_unavailable")?));
    let row: Option<(String, String)> = db.query_row(
        "SELECT request_hash,result FROM operations WHERE installation=?1 AND player=?2 AND game=?3 AND operation=?4",
        params![installation,player,game,operation], |row| Ok((row.get(0)?,row.get(1)?)))
        .optional().map_err(|_| "storage_unavailable")?;
    match row {
        Some((existing, result)) if existing == hash => serde_json::from_str(&result).map(Some).map_err(|_| "storage_unavailable"),
        Some(_) => Err("operation_id_conflict"),
        None => Ok(None),
    }
}

fn commit_operation(data_home: &std::path::Path, db: &Connection, payload: &Value, action: &str,
    document: &Value, result: &Value) -> Result<(), &'static str> {
    let (installation, player, game) = scope(payload)?;
    let operation = payload["operationId"].as_str().filter(|id| valid_operation_id(id)).ok_or("invalid_operation_id")?;
    let key = payload["key"].as_str().filter(|key| valid_key(key)).ok_or("invalid_storage_key")?;
    let hash = crate::creator_store::digest(&format!("{action}:{}", crate::creator_store::canonical_json(payload).map_err(|_| "storage_unavailable")?));
    let count: u64 = db.query_row("SELECT COUNT(*) FROM operations", [], |row| row.get(0))
        .map_err(|_| "storage_unavailable")?;
    if count >= MAX_OPERATION_RECEIPTS { return Err("idempotency_capacity"); }
    db.execute("INSERT INTO operations(installation,player,game,operation,request_hash,key,document,result) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![installation,player,game,operation,hash,key,document.to_string(),result.to_string()]).map_err(|_| "storage_unavailable")?;
    #[cfg(test)]
    if std::env::var_os("OH_CITY_STORAGE_CRASH_AFTER_JOURNAL").is_some() { std::process::exit(27); }
    recover_operations(data_home, db)
}

/// 通用入口：`plugin.storage.game.<action>`，enabled 由 plugins.json 描述表声明。
pub fn handle(enabled: bool, data_home: &std::path::Path, method: &str, payload: &Value) -> Result<Value, &'static str> {
    let _serialized = storage_lock();
    if !enabled { return Err("permission_denied"); }
    let action = method.strip_prefix("plugin.storage.game.").ok_or("method_unavailable")?;
    // Serialise file-backed revision checks across desktop processes. SQLite
    // releases this lock when a process exits, including after a crash.
    let directory = data_home.join("state/game-storage");
    std::fs::create_dir_all(&directory).map_err(|_| "storage_unavailable")?;
    let mut lock_db = rusqlite::Connection::open(directory.join(".storage-lock.sqlite"))
        .map_err(|_| "storage_unavailable")?;
    lock_db.busy_timeout(std::time::Duration::from_secs(3)).map_err(|_| "storage_unavailable")?;
    let _transaction = lock_db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| "storage_unavailable")?;
    let journal = journal(data_home)?;
    recover_operations(data_home, &journal)?;
    match action {
        "get" => get(data_home, payload),
        "put" => put(data_home, payload),
        "cas" => compare_and_set(data_home, &journal, payload),
        "delete" => delete(data_home, &journal, payload),
        "listKeys" => list_keys(data_home, payload),
        _ => Err("method_unavailable"),
    }
}

fn get(data_home: &std::path::Path, payload: &Value) -> Result<Value, &'static str> {
    if !exact_payload(payload, &["gameId", "installationId", "playerScope", "key"]) { return Err("invalid_storage_scope"); }
    let (installation_id, player, game_id) = scope(payload)?;
    let key = payload["key"].as_str().ok_or("invalid_storage_key")?;
    if !valid_key(key) { return Err("invalid_storage_key"); }
    match load(&doc_path(&scope_dir(data_home, &installation_id, &player, &game_id), key)) {
        Ok(Some((revision, value))) => Ok(serde_json::json!({"value": value, "revision": revision})),
        Ok(None) => Ok(serde_json::json!({"value": Value::Null, "revision": 0})),
        Err(code) => Err(code),
    }
}

fn put(data_home: &std::path::Path, payload: &Value) -> Result<Value, &'static str> {
    if !exact_payload(payload, &["gameId", "installationId", "playerScope", "key", "value"]) { return Err("invalid_storage_scope"); }
    write_at_current(data_home, None, payload, None)
}

fn compare_and_set(data_home: &std::path::Path, db: &Connection, payload: &Value) -> Result<Value, &'static str> {
    if !exact_payload(payload, &["gameId", "installationId", "playerScope", "key", "expectedRevision", "value", "operationId"]) {
        return Err("invalid_storage_scope");
    }
    let expected = payload["expectedRevision"].as_u64().ok_or("revision_required")?;
    if let Some(result) = previous_operation(db, payload, "cas")? { return Ok(result); }
    write_at_current(data_home, Some(db), payload, Some(expected))
}

/// put（无条件覆盖）与 cas（expectedRevision 命中才写）共用落盘路径；冲突时
/// fail-closed 拒绝，当前 revision 由调用方 get 重读取得。
fn write_at_current(data_home: &std::path::Path, db: Option<&Connection>, payload: &Value, expected: Option<u64>) -> Result<Value, &'static str> {
    let (installation_id, player, game_id) = scope(payload)?;
    let key = payload["key"].as_str().ok_or("invalid_storage_key")?;
    if !valid_key(key) { return Err("invalid_storage_key"); }
    // value 只收 JSON object：get 的 `value: null` 语义保留给「缺失」。
    let value = payload["value"].as_object().ok_or("invalid_storage_value")?;
    if expected.is_some() {
        let operation_id = payload["operationId"].as_str().ok_or("invalid_operation_id")?;
        if !valid_operation_id(operation_id) { return Err("invalid_operation_id"); }
    }
    let path = doc_path(&scope_dir(data_home, &installation_id, &player, &game_id), key);
    let current = if expected.is_some() {
        load(&path)?.map_or(0, |(revision, _)| revision)
    } else {
        current_revision(&path)?
    };
    if let Some(expected) = expected {
        if current != expected { return Err("revision_conflict"); }
    }
    let next = current.checked_add(1).ok_or("storage_unavailable")?;
    let document = serde_json::json!({"revision": next, "value": value});
    check_budgets(&path.parent().expect("game storage dir"), key, &Value::Object(value.clone()), &document)?;
    let result = serde_json::json!({"revision": next});
    if let Some(db) = db { commit_operation(data_home, db, payload, "cas", &document, &result)?; }
    else { commit_document(&path, &document)?; }
    Ok(result)
}

fn delete(data_home: &std::path::Path, db: &Connection, payload: &Value) -> Result<Value, &'static str> {
    if !exact_payload(payload, &["gameId", "installationId", "playerScope", "key", "expectedRevision", "operationId"]) {
        return Err("invalid_storage_scope");
    }
    let (installation_id, player, game_id) = scope(payload)?;
    let key = payload["key"].as_str().ok_or("invalid_storage_key")?;
    if !valid_key(key) { return Err("invalid_storage_key"); }
    let expected = payload["expectedRevision"].as_u64().ok_or("revision_required")?;
    let operation_id = payload["operationId"].as_str().ok_or("invalid_operation_id")?;
    if !valid_operation_id(operation_id) { return Err("invalid_operation_id"); }
    if let Some(result) = previous_operation(db, payload, "delete")? { return Ok(result); }
    let path = doc_path(&scope_dir(data_home, &installation_id, &player, &game_id), key);
    let current = load(&path)?.map_or(0, |(revision, _)| revision);
    if current != expected { return Err("revision_conflict"); }
    let next = current.checked_add(1).ok_or("storage_unavailable")?;
    let result = serde_json::json!({"deleted": true});
    let document = serde_json::json!({"revision": next, "value": null});
    check_budgets(path.parent().expect("game storage dir"), key, &Value::Null, &document)?;
    commit_operation(data_home, db, payload, "delete", &document, &result)?;
    Ok(result)
}

/// 有界键盘点：文件名投影（键中冒号存储为连字符），prefix 按投影匹配。
fn list_keys(data_home: &std::path::Path, payload: &Value) -> Result<Value, &'static str> {
    let with_prefix = exact_payload(payload, &["gameId", "installationId", "playerScope", "prefix"]);
    if !with_prefix && !exact_payload(payload, &["gameId", "installationId", "playerScope"]) {
        return Err("invalid_storage_scope");
    }
    let prefix = if with_prefix {
        let prefix = payload["prefix"].as_str().ok_or("invalid_storage_key")?;
        if !valid_prefix(prefix) { return Err("invalid_storage_key"); }
        prefix.to_owned()
    } else { String::new() };
    let (installation_id, player, game_id) = scope(payload)?;
    let entries = match std::fs::read_dir(scope_dir(data_home, &installation_id, &player, &game_id)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(serde_json::json!({"keys": [], "truncated": false})),
        Err(_) => return Err("storage_unavailable"),
    };
    let mut keys: Vec<String> = entries.flatten()
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".json"))
        .filter(|entry| !matches!(load(&entry.path()), Ok(Some((_, Value::Null)))))
        .map(|entry| entry.file_name().to_string_lossy().trim_end_matches(".json").to_owned())
        .filter(|stem| stem.starts_with(&prefix))
        .take(MAX_LIST_KEYS + 1)
        .collect();
    let truncated = keys.len() > MAX_LIST_KEYS;
    keys.truncate(MAX_LIST_KEYS);
    keys.sort();
    Ok(serde_json::json!({"keys": keys, "truncated": truncated}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_home() -> std::path::PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("game-storage-{}-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn scope_payload(key: &str) -> Value {
        json!({"gameId": "fixture-flight", "installationId": "installation-abc123", "playerScope": {
            "playerId": "local-profile-v1", "kind": "local-profile"}, "key": key})
    }

    fn list_payload(prefix: Option<&str>) -> Value {
        let mut payload = json!({"gameId": "fixture-flight", "installationId": "installation-abc123", "playerScope": {
            "playerId": "local-profile-v1", "kind": "local-profile"}});
        if let Some(prefix) = prefix { payload["prefix"] = json!(prefix); }
        payload
    }

    fn extend(payload: &Value, fields: Value) -> Value {
        let mut next = payload.clone();
        let fields = fields.as_object().unwrap();
        for (key, value) in fields { next[key] = value.clone(); }
        next
    }

    #[test]
    fn cas_round_trip_and_conflict_fail_closed() {
        let home = temp_home();
        // 未启用声明的方法面拒绝（描述表声明即边界）；未知 action 拒绝。
        assert_eq!(handle(false, &home, "plugin.storage.game.get", &scope_payload("flight-profile:v1")), Err("permission_denied"));
        assert_eq!(handle(true, &home, "plugin.storage.game.purge", &scope_payload("flight-profile:v1")), Err("method_unavailable"));
        // 缺失 → revision 0 + null。
        let empty = handle(true, &home, "plugin.storage.game.get", &scope_payload("flight-profile:v1")).unwrap();
        assert_eq!(empty, json!({"value": Value::Null, "revision": 0}));
        // CAS 首写 expected 0 → revision 1。
        let written = handle(true, &home, "plugin.storage.game.cas", &extend(&scope_payload("flight-profile:v1"),
            json!({"expectedRevision": 0, "value": {"best": 120}, "operationId": "city-flight-write-1"}))).unwrap();
        assert_eq!(written, json!({"revision": 1}));
        // 旧 revision CAS 冲突 fail-closed，拒绝落盘。
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &extend(&scope_payload("flight-profile:v1"),
            json!({"expectedRevision": 0, "value": {"best": 1}, "operationId": "city-flight-write-2"}))), Err("revision_conflict"));
        // 命中 revision 推进；get 读回。
        handle(true, &home, "plugin.storage.game.cas", &extend(&scope_payload("flight-profile:v1"),
            json!({"expectedRevision": 1, "value": {"best": 90}, "operationId": "city-flight-write-3"}))).unwrap();
        let read = handle(true, &home, "plugin.storage.game.get", &scope_payload("flight-profile:v1")).unwrap();
        assert_eq!(read["revision"], 2);
        assert_eq!(read["value"]["best"], 90);
        // put 无条件覆盖并推进 revision。
        let overwritten = handle(true, &home, "plugin.storage.game.put", &extend(&scope_payload("flight-profile:v1"),
            json!({"value": {"best": 80}}))).unwrap();
        assert_eq!(overwritten, json!({"revision": 3}));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn scopes_are_isolated_across_installation_player_and_game() {
        let home = temp_home();
        let base = scope_payload("progress:v1");
        handle(true, &home, "plugin.storage.game.cas", &extend(&base,
            json!({"expectedRevision": 0, "value": {"mark": "a"}, "operationId": "op-a"}))).unwrap();
        // 不同 installationId 互不可见。
        let other_installation = extend(&base, json!({"installationId": "installation-def456"}));
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &other_installation).unwrap(), json!({"value": Value::Null, "revision": 0}));
        // 不同 playerScope 互不可见。
        let other_player = extend(&base, json!({"playerScope": {"playerId": "local-profile-v1", "kind": "preview"}}));
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &other_player).unwrap(), json!({"value": Value::Null, "revision": 0}));
        // 不同 gameId 互不可见。
        let other_game = extend(&base, json!({"gameId": "fixture-mecha"}));
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &other_game).unwrap(), json!({"value": Value::Null, "revision": 0}));
        // 非法作用域组件与遍历拒绝。
        for mutation in [
            json!({"gameId": "../escape"}),
            json!({"installationId": "With Upper"}),
            json!({"installationId": ".."}),
            json!({"playerScope": {"playerId": "p", "kind": "admin"}}),
        ] {
            assert_eq!(handle(true, &home, "plugin.storage.game.get", &extend(&base, mutation)), Err("invalid_storage_scope"));
        }
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn budgets_reject_oversize_value_and_key_count() {
        let home = temp_home();
        let base = scope_payload("blob:v1");
        // 单值超预算拒绝（256 KiB 单值预算，同 creator_code_workspace MAX_WRITE_BYTES 量级）。
        let big = "x".repeat(300 * 1024);
        assert_eq!(handle(true, &home, "plugin.storage.game.put", &extend(&base, json!({"value": {"blob": big}}))), Err("storage_value_too_large"));
        // 键数预算拒绝（每作用域 128 键，同 creator_code_workspace MAX_FILES 量级）。
        for index in 0..MAX_KEYS {
            let key = format!("slot{index}:v1");
            handle(true, &home, "plugin.storage.game.put", &extend(&scope_payload(&key), json!({"value": {"n": index}}))).unwrap();
        }
        assert_eq!(handle(true, &home, "plugin.storage.game.put", &extend(&scope_payload("overflow:v1"), json!({"value": {"n": 1}}))), Err("storage_key_budget"));
        // 已存在键的覆盖不触发键数预算。
        handle(true, &home, "plugin.storage.game.put", &extend(&scope_payload("slot0:v1"), json!({"value": {"n": -1}}))).unwrap();
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn operation_replay_and_interrupted_write_recover() {
        let home = temp_home();
        let base = scope_payload("journal:v1");
        let request = extend(&base, json!({"expectedRevision": 0, "value": {"n": 1}, "operationId": "op-one"}));
        let expected = json!({"revision": 1});
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &request).unwrap(), expected);
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &request).unwrap(), expected);
        let mut changed = request.clone();
        changed["value"] = json!({"n": 2});
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &changed), Err("operation_id_conflict"));
        let db = journal(&home).unwrap();
        let (installation, player, game) = scope(&base).unwrap();
        let pending = extend(&base, json!({"expectedRevision": 1, "value": {"n": 2}, "operationId": "op-two"}));
        let hash = crate::creator_store::digest(&format!("cas:{}", crate::creator_store::canonical_json(&pending).unwrap()));
        db.execute("INSERT INTO operations(installation,player,game,operation,request_hash,key,document,result) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![installation,player,game,"op-two",hash,"journal:v1",json!({"revision":2,"value":{"n":2}}).to_string(),json!({"revision":2}).to_string()]).unwrap();
        drop(db);
        // A new request first completes the persisted operation, then returns
        // its original receipt on replay.
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &pending).unwrap(), json!({"revision":2}));
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &base).unwrap(), json!({"revision":2,"value":{"n":2}}));
        let delete_request = extend(&base, json!({"expectedRevision":2,"operationId":"op-delete"}));
        assert_eq!(handle(true, &home, "plugin.storage.game.delete", &delete_request).unwrap(), json!({"deleted":true}));
        assert_eq!(handle(true, &home, "plugin.storage.game.delete", &delete_request).unwrap(), json!({"deleted":true}));
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &base).unwrap(), json!({"revision":3,"value":null}));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn recovery_uses_pending_operation_index() {
        let home = temp_home();
        std::fs::create_dir_all(home.join("state/game-storage")).unwrap();
        let db = journal(&home).unwrap();
        let mut stmt = db.prepare("EXPLAIN QUERY PLAN SELECT installation,player,game,operation,key,document FROM operations WHERE document IS NOT NULL").unwrap();
        let plan: Vec<String> = stmt.query_map([], |row| row.get(3)).unwrap().collect::<Result<_, _>>().unwrap();
        assert!(plan.iter().any(|line| line.contains("operations_pending")), "unexpected plan: {plan:?}");
        drop(stmt);
        drop(db);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn journal_crash_worker() {
        let Some(home) = std::env::var_os("OH_CITY_STORAGE_CRASH_HOME") else { return; };
        let home = std::path::Path::new(&home);
        let base = scope_payload("crash:v1");
        let request = extend(&base, json!({"expectedRevision": 0, "value": {"n": 7}, "operationId": "crash-op"}));
        handle(true, home, "plugin.storage.game.cas", &request).expect("worker should exit during commit");
        panic!("crash injection was not triggered");
    }

    #[test]
    fn process_exit_after_journal_commit_recovers_the_write() {
        let home = temp_home();
        let base = scope_payload("crash:v1");
        let request = extend(&base, json!({"expectedRevision": 0, "value": {"n": 7}, "operationId": "crash-op"}));
        let status = crate::cli_process::cli_command(std::env::current_exe().unwrap())
            .args(["--exact", "game_storage::tests::journal_crash_worker", "--nocapture"])
            .env("OH_CITY_STORAGE_CRASH_HOME", &home)
            .env("OH_CITY_STORAGE_CRASH_AFTER_JOURNAL", "1").status().unwrap();
        assert_eq!(status.code(), Some(27));
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &request).unwrap(), json!({"revision":1}));
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &base).unwrap(), json!({"revision":1,"value":{"n":7}}));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn cross_process_cas_worker() {
        let Some(home) = std::env::var_os("OH_CITY_STORAGE_TEST_HOME") else { return; };
        let base = scope_payload("concurrent:v1");
        let result = handle(true, std::path::Path::new(&home), "plugin.storage.game.cas", &extend(&base,
            json!({"expectedRevision": 0, "value": {"n": 1}, "operationId": format!("cross-process-{}", std::process::id())})));
        match result {
            Ok(_) => println!("CROSS_PROCESS_WRITE_WON"),
            Err("revision_conflict") => println!("CROSS_PROCESS_WRITE_CONFLICT"),
            other => panic!("unexpected result: {other:?}"),
        }
    }

    #[test]
    fn cross_process_cas_serializes_revision_checks() {
        let home = temp_home();
        let binary = std::env::current_exe().unwrap();
        let start = || crate::cli_process::cli_command(&binary)
            .args(["--exact", "game_storage::tests::cross_process_cas_worker", "--nocapture"])
            .env("OH_CITY_STORAGE_TEST_HOME", &home)
            .stdout(std::process::Stdio::piped()).spawn().unwrap();
        let first = start();
        let second = start();
        let output = [first.wait_with_output().unwrap(), second.wait_with_output().unwrap()];
        assert!(output.iter().all(|child| child.status.success()));
        let texts: Vec<_> = output.iter().map(|child| String::from_utf8_lossy(&child.stdout)).collect();
        assert_eq!(texts.iter().filter(|text| text.contains("CROSS_PROCESS_WRITE_WON")).count(), 1);
        assert_eq!(texts.iter().filter(|text| text.contains("CROSS_PROCESS_WRITE_CONFLICT")).count(), 1);
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn deleting_a_key_frees_live_capacity_without_resetting_its_revision() {
        let home = temp_home();
        for index in 0..MAX_KEYS {
            let key = format!("slot{index}:v1");
            handle(true, &home, "plugin.storage.game.put", &extend(&scope_payload(&key), json!({"value": {}}))).unwrap();
        }
        let first = scope_payload("slot0:v1");
        handle(true, &home, "plugin.storage.game.delete", &extend(&first,
            json!({"expectedRevision": 1, "operationId": "delete-slot"}))).unwrap();
        handle(true, &home, "plugin.storage.game.put", &extend(&scope_payload("new:v1"), json!({"value": {}}))).unwrap();
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &first).unwrap()["revision"], 2);
        assert_eq!(handle(true, &home, "plugin.storage.game.put", &extend(&first, json!({"value": {}}))), Err("storage_key_budget"));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn delete_semantics_match_revision_and_missing_key() {
        let home = temp_home();
        let base = scope_payload("checkpoint:v1");
        handle(true, &home, "plugin.storage.game.put", &extend(&base, json!({"value": {"revision": 7, "raw": "r"}}))).unwrap();
        // stale revision 删除拒绝。
        assert_eq!(handle(true, &home, "plugin.storage.game.delete", &extend(&base,
            json!({"expectedRevision": 0, "operationId": "op-del-1"}))), Err("revision_conflict"));
        // 正确 revision 删除成功；get 回到缺失语义。
        assert_eq!(handle(true, &home, "plugin.storage.game.delete", &extend(&base,
            json!({"expectedRevision": 1, "operationId": "op-del-2"}))).unwrap(), json!({"deleted": true}));
        let read = handle(true, &home, "plugin.storage.game.get", &base).unwrap();
        assert_eq!(read, json!({"value": Value::Null, "revision": 2}));
        assert_eq!(handle(true, &home, "plugin.storage.game.listKeys", &list_payload(None)).unwrap(),
            json!({"keys": [], "truncated": false}));
        let path = doc_path(&scope_dir(&home, "installation-abc123", "local-profile-local-profile-v1", "fixture-flight"), "checkpoint:v1");
        assert_eq!(load(&path).unwrap(), Some((2, Value::Null)));
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &extend(&base,
            json!({"expectedRevision": 0, "value": {"stale": true}, "operationId": "op-stale"}))), Err("revision_conflict"));
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &extend(&base,
            json!({"expectedRevision": 2, "value": {"fresh": true}, "operationId": "op-recreate"}))).unwrap(), json!({"revision": 3}));
        // 已删除键的版本不会回到 0。
        assert_eq!(handle(true, &home, "plugin.storage.game.delete", &extend(&base,
            json!({"expectedRevision": 0, "operationId": "op-del-3"}))), Err("revision_conflict"));
        assert_eq!(handle(true, &home, "plugin.storage.game.delete", &extend(&base,
            json!({"expectedRevision": 5, "operationId": "op-del-4"}))), Err("revision_conflict"));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn concurrent_cas_writes_serialize_through_the_revision_check() {
        let home = temp_home();
        let base = scope_payload("counter:v1");
        let home_clone = home.clone();
        let handles: Vec<_> = (0..8).map(|index| {
            let payload = extend(&base, json!({"expectedRevision": 0, "value": {"n": 1}, "operationId": format!("op-race-{index}")}));
            let home = home_clone.clone();
            std::thread::spawn(move || handle(true, &home, "plugin.storage.game.cas", &payload))
        }).collect();
        let outcomes: Vec<_> = handles.into_iter().map(|handle| handle.join().unwrap()).collect();
        let winners = outcomes.iter().filter(|outcome| outcome.is_ok()).count();
        assert_eq!(winners, 1, "exactly one cas(expected 0) wins: {outcomes:?}");
        assert!(outcomes.iter().all(|outcome| match outcome {
            Ok(_) => true,
            Err(code) => code == &"revision_conflict",
        }));
        let read = handle(true, &home, "plugin.storage.game.get", &base).unwrap();
        assert_eq!(read["revision"], 1);
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn corrupt_files_back_up_then_self_heal_and_list_stays_bounded() {
        let home = temp_home();
        let base = scope_payload("flight-profile:v1");
        let path = doc_path(&scope_dir(&home, "installation-abc123", "local-profile-local-profile-v1", "fixture-flight"), "flight-profile:v1");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, r#"{"revision":1}"#).unwrap();
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &base), Err("storage_unavailable"));
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &extend(&base,
            json!({"expectedRevision": 1, "value": {"fresh": true}, "operationId": "missing-value"}))), Err("storage_unavailable"));
        std::fs::write(&path, "not json").unwrap();
        // 读路径：损坏报错（retryable），不整读进内存。
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &base), Err("storage_unavailable"));
        // CAS must fail closed: corruption cannot reset a known revision to 0.
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &extend(&base,
            json!({"expectedRevision": 0, "value": {"fresh": true}, "operationId": "op-heal"}))), Err("storage_unavailable"));
        // Explicit unconditional put retains the existing backup and recovery behavior.
        handle(true, &home, "plugin.storage.game.put", &extend(&base,
            json!({"value": {"fresh": true}}))).unwrap();
        assert!(path.parent().unwrap().read_dir().unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().contains("corrupt-")));
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &base).unwrap()["value"]["fresh"], true);
        std::fs::write(&path, "damaged again").unwrap();
        handle(true, &home, "plugin.storage.game.put", &extend(&base, json!({"value": {"fresh": true}}))).unwrap();
        let backups: Vec<_> = path.parent().unwrap().read_dir().unwrap().map(|entry| entry.unwrap().path())
            .filter(|entry| entry.file_name().unwrap().to_string_lossy().contains("corrupt-")).collect();
        assert_eq!(backups.len(), 2);
        assert!(backups.iter().any(|path| std::fs::read(path).unwrap() == b"not json"));
        assert!(backups.iter().any(|path| std::fs::read(path).unwrap() == b"damaged again"));
        // 不残留临时文件。
        assert!(!path.parent().unwrap().read_dir().unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().contains("tmp-")));
        // listKeys 前缀过滤 + 投影说明（键中冒号存储为连字符）。
        handle(true, &home, "plugin.storage.game.put", &extend(&scope_payload("mecha-checkpoint:v1"), json!({"value": {}}))).unwrap();
        let listed = handle(true, &home, "plugin.storage.game.listKeys", &list_payload(None)).unwrap();
        assert_eq!(listed, json!({"keys": ["flight-profile-v1", "mecha-checkpoint-v1"], "truncated": false}));
        let filtered = handle(true, &home, "plugin.storage.game.listKeys", &list_payload(Some("mecha"))).unwrap();
        assert_eq!(filtered, json!({"keys": ["mecha-checkpoint-v1"], "truncated": false}));
        // 非法前缀拒绝。
        assert_eq!(handle(true, &home, "plugin.storage.game.listKeys", &list_payload(Some("../x"))), Err("invalid_storage_key"));
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn malformed_payloads_are_rejected_fail_closed() {
        let home = temp_home();
        // 未知 / 缺失字段拒绝。
        let extra = extend(&scope_payload("flight-profile:v1"), json!({"expectedRevision": 0, "value": {}, "operationId": "op", "unexpected": true}));
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &extra), Err("invalid_storage_scope"));
        let missing = {
            let mut next = extend(&scope_payload("flight-profile:v1"), json!({"expectedRevision": 0, "value": {}, "operationId": "op"}));
            next.as_object_mut().unwrap().remove("operationId");
            next
        };
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &missing), Err("invalid_storage_scope"));
        // 非法 key 拒绝。
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &scope_payload("../escape")), Err("invalid_storage_key"));
        assert_eq!(handle(true, &home, "plugin.storage.game.get", &scope_payload("no-version")), Err("invalid_storage_key"));
        // 非法 operationId（契约字段）拒绝。
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &extend(&scope_payload("flight-profile:v1"),
            json!({"expectedRevision": 0, "value": {}, "operationId": "bad op"}))), Err("invalid_operation_id"));
        assert_eq!(handle(true, &home, "plugin.storage.game.cas", &extend(&scope_payload("flight-profile:v1"),
            json!({"expectedRevision": 0, "value": {}, "operationId": "x".repeat(129)}))), Err("invalid_operation_id"));
        // value 只收 JSON object（null 保留给「缺失」语义）。
        assert_eq!(handle(true, &home, "plugin.storage.game.put", &extend(&scope_payload("flight-profile:v1"),
            json!({"value": 42}))), Err("invalid_storage_value"));
        assert_eq!(handle(true, &home, "plugin.storage.game.put", &extend(&scope_payload("flight-profile:v1"),
            json!({"value": Value::Null}))), Err("invalid_storage_value"));
        std::fs::remove_dir_all(&home).unwrap();
    }
}
