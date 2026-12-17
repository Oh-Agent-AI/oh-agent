use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;
use crate::creator_store::{canonical_json, database, digest, new_id, now_ms};

const PREVIEW_TTL_MS: u64 = 10 * 60 * 1_000;

pub(crate) fn migrate(db: &Connection) -> Result<(), &'static str> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS city_game_installations (
        installation_id TEXT PRIMARY KEY, city_id TEXT NOT NULL, game_id TEXT NOT NULL,
        build_id TEXT NOT NULL, city_revision INTEGER NOT NULL, status TEXT NOT NULL,
        installed_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
        UNIQUE(city_id,game_id)
    );
    CREATE TABLE IF NOT EXISTS city_game_install_previews (
        preview_id TEXT PRIMARY KEY, build_id TEXT NOT NULL, target_city_id TEXT NOT NULL,
        expected_city_revision INTEGER NOT NULL, request_json TEXT NOT NULL, can_install INTEGER NOT NULL,
        diagnostics_json TEXT NOT NULL, status TEXT NOT NULL, current_build_id TEXT,
        created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS city_game_install_receipts (
        operation_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, result_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL
    );").map_err(|_| "creator_store_unavailable")?;
    if !has_column(db, "city_game_installations", "city_revision")?
        || !has_column(db, "city_game_install_previews", "current_build_id")? {
        // Healthy databases remain read-only here, including on nested opens.
        // Old schemas are rechecked under a write lock; ALTER and backfill
        // commit together so a crash cannot leave a half-migrated database.
        let tx = rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate)
            .map_err(|_| "creator_store_unavailable")?;
        if !has_column(&tx, "city_game_installations", "city_revision")? {
            tx.execute("ALTER TABLE city_game_installations ADD COLUMN city_revision INTEGER", []).map_err(|_| "creator_store_unavailable")?;
            tx.execute("UPDATE city_game_installations SET city_revision=COALESCE((SELECT revision FROM creator_cities WHERE city_id=city_game_installations.city_id),0) WHERE city_revision IS NULL", [])
                .map_err(|_| "creator_store_unavailable")?;
        }
        if !has_column(&tx, "city_game_install_previews", "current_build_id")? {
            tx.execute("ALTER TABLE city_game_install_previews ADD COLUMN current_build_id TEXT", []).map_err(|_| "creator_store_unavailable")?;
        }
        tx.commit().map_err(|_| "creator_store_unavailable")?;
    }
    Ok(())
}

fn has_column(db: &Connection, table: &str, column: &str) -> Result<bool, &'static str> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
        params![table,column], |row| row.get(0)).map_err(|_| "creator_store_unavailable")
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && value.starts_with(|c: char| c.is_ascii_alphanumeric())
        && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '_' | '-'))
}
fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str, &'static str> {
    value.get(key).and_then(Value::as_str).filter(|value| valid_id(value)).ok_or("game_argument_invalid")
}
fn flag(request: &Value, key: &str) -> Result<bool, &'static str> {
    match request.get(key) { None => Ok(false), Some(value) => value.as_bool().ok_or("game_argument_invalid") }
}

pub(crate) fn requested_permissions(manifest: &Value) -> Result<Vec<String>, &'static str> {
    let permissions = manifest.get("permissions").and_then(Value::as_array).ok_or("game_manifest_invalid")?;
    if permissions.len() > 64 { return Err("game_manifest_invalid"); }
    let mut result = Vec::with_capacity(permissions.len());
    for permission in permissions {
        let value = permission.as_str().filter(|value| !value.is_empty() && value.len() <= 64
            && value.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-' | b'_')))
            .ok_or("game_manifest_invalid")?;
        if result.iter().any(|existing| existing == value) { return Err("game_manifest_invalid"); }
        result.push(value.to_owned());
    }
    Ok(result)
}

fn receipt(db: &Connection, operation: &str, hash: &str) -> Result<Option<Value>, &'static str> {
    let row = db.query_row("SELECT request_hash,result_json FROM city_game_install_receipts WHERE operation_id=?1", [operation],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).optional().map_err(|_| "creator_store_unavailable")?;
    match row {
        Some((existing, result)) if existing == hash => Ok(Some(serde_json::from_str(&result).map_err(|_| "creator_store_unavailable")?)),
        Some(_) => Err("operation_id_conflict"),
        None => Ok(None),
    }
}
fn save_receipt(tx: &rusqlite::Transaction<'_>, operation: &str, hash: &str, result: &Value, now: u64) -> Result<(), &'static str> {
    tx.execute("INSERT INTO city_game_install_receipts(operation_id,request_hash,result_json,created_at_ms) VALUES (?1,?2,?3,?4)",
        params![operation,hash,canonical_json(result).map_err(|_| "game_argument_invalid")?,now]).map_err(|_| "creator_store_unavailable")?;
    Ok(())
}

pub(crate) fn current_city_revision(db: &Connection, city_id: &str) -> Result<u64, &'static str> {
    let (revision, raw, archived) = db.query_row("SELECT revision,document_json,
        EXISTS(SELECT 1 FROM creator_city_archives WHERE city_id=?1) FROM creator_cities WHERE city_id=?1", [city_id],
        |row| Ok((row.get::<_, u64>(0)?, row.get::<_, String>(1)?, row.get::<_, bool>(2)?))).optional().map_err(|_| "creator_store_unavailable")?
        .ok_or("creator_city_not_found")?;
    if archived { return Err("creator_city_already_archived"); }
    let document: Value = serde_json::from_str(&raw).map_err(|_| "creator_store_unavailable")?;
    if document.get("cityId").and_then(Value::as_str) != Some(city_id) || document.get("revision").and_then(Value::as_u64) != Some(revision) {
        return Err("creator_store_corrupt");
    }
    Ok(revision)
}

pub(crate) fn compatibility(db: &Connection, manifest: &Value, city_id: &str, revision: u64) -> Result<(bool, Vec<String>), &'static str> {
    let required = manifest.get("world").and_then(Value::as_object).and_then(|world| world.get("requiredCapabilities"))
        .and_then(Value::as_array).ok_or("game_manifest_invalid")?;
    let snapshot = db.query_row("SELECT snapshot_json FROM creator_city_layouts_v2 WHERE city_id=?1 AND city_revision=?2", params![city_id,revision],
        |row| row.get::<_, String>(0)).optional().map_err(|_| "creator_store_unavailable")?;
    let anchors = snapshot.as_deref().and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|snapshot| snapshot.get("layout").and_then(Value::as_object).and_then(|layout| layout.get("anchors")).and_then(Value::as_array).cloned())
        .unwrap_or_default();
    let has_drive = anchors.iter().any(|anchor| anchor.get("capabilities").and_then(Value::as_array)
        .is_some_and(|capabilities| capabilities.iter().any(|capability| capability == "drive")));
    let has_fly = anchors.iter().any(|anchor| anchor.get("capabilities").and_then(Value::as_array)
        .is_some_and(|capabilities| capabilities.iter().any(|capability| capability == "fly")));
    let mut diagnostics = Vec::new();
    for capability in required.iter().filter_map(Value::as_str) {
        let supported = match capability {
            "world.read" | "world.snapshot" => true,
            "roads.read" | "roads.graph" => has_drive,
            "volumes.indexed" => has_fly,
            _ => false,
        };
        if !supported { diagnostics.push(format!("city_capability_missing:{capability}")); }
    }
    if required.iter().any(|capability| !capability.is_string()) { return Err("game_manifest_invalid"); }
    Ok((diagnostics.is_empty(), diagnostics))
}

pub(crate) fn preview(home: &Path, payload: &Value) -> Result<Value, &'static str> {
    let build_id = text(payload, "buildId")?;
    let city_id = text(payload, "targetCityId")?;
    let revision = payload.get("expectedCityRevision").and_then(Value::as_u64).ok_or("game_argument_invalid")?;
    let operation = text(payload, "operationId")?;
    if flag(payload, "runAfterInstall")? || flag(payload, "replaceCurrentView")? || flag(payload, "allowOfficialStoryWrites")? {
        return Err("preview_approval_required");
    }
    let hash = digest(&canonical_json(payload).map_err(|_| "game_argument_invalid")?);
    let now = now_ms();
    let mut db = database(home)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    if let Some(result) = receipt(&tx, operation, &hash)? { return Ok(result); }
    let manifest = crate::creator_code_game::sealed_build_manifest(home, build_id)?;
    let game_id = manifest.get("gameId").and_then(Value::as_str).ok_or("game_manifest_invalid")?;
    let requested_permissions = requested_permissions(&manifest)?;
    if current_city_revision(&tx, city_id)? != revision { return Err("city_install_revision_conflict"); }
    let (can_install, diagnostics) = compatibility(&tx, &manifest, city_id, revision)?;
    let existing = tx.query_row("SELECT installation_id,build_id,updated_at_ms,status FROM city_game_installations WHERE city_id=?1 AND game_id=?2", [city_id,game_id],
        |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,u64>(2)?,row.get::<_,String>(3)?))).optional().map_err(|_| "creator_store_unavailable")?;
    let current_build = existing.as_ref().map(|(_, build, _, _)| build.as_str());
    let existing_status = existing.as_ref().map(|(_, _, _, status)| status.as_str());
    // F29：disabled/uninstalled 行仍占 UNIQUE(city_id,game_id)，但不算“已装冲突”；
    // 只有 status=installed 才要求 Studio updateConfirmation。
    let requires_update = existing_status == Some("installed");
    let mut request = payload.clone();
    if let Some((id, _, updated_at, status)) = &existing {
        request["installationAtPreview"] = json!({"id":id,"updatedAtMs":updated_at,"status":status});
    }
    let preview_id = new_id("install-preview-")?;
    let diagnostic_rows: Vec<Value> = diagnostics.iter().map(|code| json!({"code":code,"severity":"error","message":code,"path":"world.requiredCapabilities"})).collect();
    let result = json!({"previewId":preview_id,"buildId":build_id,"targetCityId":city_id,"expectedCityRevision":revision,
        "gameId":game_id,"canInstall":can_install,"diagnostics":diagnostic_rows,"requiresUpdateConfirmation":requires_update,
        "currentBuildId":current_build,"existingStatus":existing_status,"requestedPermissions":requested_permissions,"expiresAtMs":now + PREVIEW_TTL_MS});
    tx.execute("INSERT INTO city_game_install_previews(preview_id,build_id,target_city_id,expected_city_revision,request_json,can_install,diagnostics_json,status,current_build_id,created_at_ms,expires_at_ms)
        VALUES (?1,?2,?3,?4,?5,?6,?7,'pending',?8,?9,?10)", params![preview_id,build_id,city_id,revision,canonical_json(&request).map_err(|_| "game_argument_invalid")?,
        can_install,canonical_json(&json!(diagnostics)).map_err(|_| "game_argument_invalid")?,current_build,now,now + PREVIEW_TTL_MS])
        .map_err(|_| "creator_store_unavailable")?;
    save_receipt(&tx, operation, &hash, &result, now)?;
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    Ok(result)
}

fn require_update_confirmation(payload: &Value, current_build_id: &str, target_build_id: &str) -> Result<(), &'static str> {
    let confirmation = payload.get("updateConfirmation").and_then(Value::as_object).ok_or("city_install_existing_game")?;
    if confirmation.len() != 2
        || confirmation.get("currentBuildId").and_then(Value::as_str) != Some(current_build_id)
        || confirmation.get("buildId").and_then(Value::as_str) != Some(target_build_id) {
        return Err("city_install_existing_game");
    }
    Ok(())
}

pub(crate) fn commit(home: &Path, payload: &Value) -> Result<Value, &'static str> {    let preview_id = text(payload, "previewId")?;
    let operation = text(payload, "operationId")?;
    let hash = digest(&canonical_json(payload).map_err(|_| "game_argument_invalid")?);
    let now = now_ms();
    let mut db = database(home)?;
    migrate(&db)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    if let Some(result) = receipt(&tx, operation, &hash)? { return Ok(result); }
    let preview = tx.query_row("SELECT build_id,target_city_id,expected_city_revision,request_json,can_install,expires_at_ms,status,current_build_id FROM city_game_install_previews WHERE preview_id=?1",
        [preview_id], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,u64>(2)?,row.get::<_,String>(3)?,
            row.get::<_,bool>(4)?,row.get::<_,u64>(5)?,row.get::<_,String>(6)?,row.get::<_,Option<String>>(7)?)))
        .optional().map_err(|_| "creator_store_unavailable")?.ok_or("creator_preview_not_found")?;
    let (build_id, city_id, expected_revision, request_json, can_install, expires_at, status, preview_current_build) = preview;
    if expires_at <= now || status != "pending" { return Err("preview_expired"); }
    let request: Value = serde_json::from_str(&request_json).map_err(|_| "creator_store_unavailable")?;
    if !can_install { return Err("city_game_incompatible"); }
    if flag(&request, "runAfterInstall")? || flag(&request, "replaceCurrentView")? || flag(&request, "allowOfficialStoryWrites")? {
        return Err("preview_approval_required");
    }
    let manifest = crate::creator_code_game::sealed_build_manifest(home, &build_id)?;
    let game_id = manifest.get("gameId").and_then(Value::as_str).ok_or("game_manifest_invalid")?;
    if current_city_revision(&tx, &city_id)? != expected_revision { return Err("city_install_revision_conflict"); }
    let (compatible, _) = compatibility(&tx, &manifest, &city_id, expected_revision)?;
    if !compatible { return Err("city_game_incompatible"); }
    let existing = tx.query_row("SELECT installation_id,build_id,updated_at_ms,status FROM city_game_installations WHERE city_id=?1 AND game_id=?2", [&city_id, game_id],
        |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,u64>(2)?,row.get::<_,String>(3)?))).optional().map_err(|_| "creator_store_unavailable")?;
    if existing.as_ref().map(|(_, current, _, _)| current.as_str()) != preview_current_build.as_deref() {
        return Err(if existing.is_some() { "city_install_existing_game" } else { "city_game_installation_not_found" });
    }
    let installation_id = match existing {
        Some((installation_id, current_build_id, updated_at, status)) => {
            let preview_marker = request.get("installationAtPreview").cloned().unwrap_or(Value::Null);
            let marker_ok = preview_marker == json!({"id":installation_id,"updatedAtMs":updated_at,"status":status})
                // 兼容旧 preview 回执（无 status 字段）。
                || preview_marker == json!({"id":installation_id,"updatedAtMs":updated_at});
            if !marker_ok { return Err("city_install_existing_game"); }
            // F29：disabled/uninstalled → 重新启用，不要求 updateConfirmation；
            // installed → 仍走 Studio 确认更新。
            if status == "installed" {
                require_update_confirmation(payload, &current_build_id, &build_id)?;
            } else if !matches!(status.as_str(), "disabled" | "uninstalled") {
                return Err("city_game_installation_not_found");
            } else if payload.get("updateConfirmation").is_some() {
                // 允许带确认的重启用（Studio 路径），也允许不带（玩家 preset）。
                require_update_confirmation(payload, &current_build_id, &build_id)?;
            }
            let changed = tx.execute("UPDATE city_game_installations SET build_id=?2,city_revision=?3,status='installed',updated_at_ms=MAX(updated_at_ms+1,?4)
                WHERE installation_id=?1 AND city_id=?5 AND game_id=?6 AND build_id=?7",
                params![installation_id,build_id,expected_revision,now,city_id,game_id,current_build_id]).map_err(|_| "creator_store_unavailable")?;
            if changed != 1 { return Err("city_install_existing_game"); }
            stop_installation_runs(&tx, &installation_id, now)?;
            installation_id
        }
        None => {
            if payload.get("updateConfirmation").is_some() { return Err("game_argument_invalid"); }
            let installation_id = new_id("installation-")?;
            tx.execute("INSERT INTO city_game_installations(installation_id,city_id,game_id,build_id,city_revision,status,installed_at_ms,updated_at_ms)
                VALUES (?1,?2,?3,?4,?5,'installed',?6,?6)",
                params![installation_id,city_id,game_id,build_id,expected_revision,now]).map_err(|_| "creator_store_unavailable")?;
            installation_id
        }
    };
    let changed = tx.execute("UPDATE city_game_install_previews SET status='committed' WHERE preview_id=?1 AND status='pending'", [preview_id])
        .map_err(|_| "creator_store_unavailable")?;
    if changed != 1 { return Err("preview_expired"); }
    let result = json!({"installationId":installation_id,"cityId":city_id,"cityRevision":expected_revision,"gameId":game_id,"buildId":build_id,
        "status":"installed","runAfterInstall":false,"replaceCurrentView":false,"officialStoryWrites":false});
    save_receipt(&tx, operation, &hash, &result, now)?;
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    Ok(result)
}

/// 玩家面城市列表（RUN-01b SPEC §3.3）：预置安装的目标选择。只读元数据
/// （id/名称/当前修订/归档态），不含文档内容；归档城市照列，面板禁选。
pub(crate) fn player_city_list(home: &Path, payload: &Value) -> Result<Value, &'static str> {
    let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(20);
    if !(1..=50).contains(&limit) { return Err("game_argument_invalid"); }
    let mut db = database(home)?;
    migrate(&db)?;
    let tx = db.transaction().map_err(|_| "creator_store_unavailable")?;
    let mut statement = tx.prepare("SELECT c.city_id,COALESCE(json_extract(c.document_json,'$.name'),''),c.revision,
        EXISTS(SELECT 1 FROM creator_city_archives a WHERE a.city_id=c.city_id)
        FROM creator_cities c ORDER BY c.updated_at_ms DESC,c.city_id LIMIT ?1")
        .map_err(|_| "creator_store_unavailable")?;
    let rows = statement.query_map(params![limit], |row| Ok((
        row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, u64>(2)?, row.get::<_, bool>(3)?)))
        .map_err(|_| "creator_store_unavailable")?
        .collect::<Result<Vec<_>, _>>().map_err(|_| "creator_store_unavailable")?;
    drop(statement);
    let cities = rows.into_iter().map(|(city_id, name, revision, archived)| {
        json!({"cityId":city_id,"name":name,"revision":revision,"archived":archived})
    }).collect::<Vec<_>>();
    Ok(json!({"cities":cities}))
}

/// 玩家面预置安装（RUN-01b SPEC §3.2）：把 `city_preset_games` 的钉住构建经
/// 既有 preview→commit 管线装进指定城市。安装落库、幂等回执、兼容性与修订
/// 校验全部复用既有语义，本函数只做预置解析与编排。status=installed 的同
/// game 冲突仍返回 `city_install_existing_game`（更新走 Studio）；F29：若只是
/// disabled/uninstalled 行，commit 会重新启用并保留 installation_id。权限的
/// 批准门仍是启动时的原生确认（RUN-01）。
pub(crate) fn install_preset(home: &Path, payload: &Value) -> Result<Value, &'static str> {
    let game_id = text(payload, "gameId")?;
    let city_id = text(payload, "cityId")?;
    let revision = payload.get("expectedCityRevision").and_then(Value::as_u64).ok_or("game_argument_invalid")?;
    let operation = text(payload, "operationId")?;
    // 预置构建已在 CAS（首启预置核验过）；preview 再次完整核验密封产物。
    // preset_build_id 对缺失/停用预置返回 city_game_preset_not_found。
    let preview_request = json!({"buildId":crate::preset_games::preset_build_id(home, game_id)?,
        "targetCityId":city_id,"expectedCityRevision":revision,
        "operationId":format!("{operation}-preview"),
        "runAfterInstall":false,"replaceCurrentView":false,"allowOfficialStoryWrites":false});
    let checked = preview(home, &preview_request)?;
    if checked.get("canInstall").and_then(Value::as_bool) != Some(true) { return Ok(checked); }
    if checked.get("requiresUpdateConfirmation").and_then(Value::as_bool) == Some(true) {
        return Err("city_install_existing_game");
    }
    commit(home, &json!({"previewId":checked["previewId"],"operationId":format!("{operation}-commit")}))
}

fn stop_installation_runs(tx: &Connection, installation_id: &str, now: u64) -> Result<(), &'static str> {
    tx.execute("UPDATE city_game_runs SET status='stopped',active_slot=NULL,finished_at_ms=?2
        WHERE installation_id=?1 AND status='active'", params![installation_id,now])
        .map_err(|_| "creator_store_unavailable")?;
    Ok(())
}

/// Studio confirms the exact installation version the user acted on. The
/// installation and its active runs change together; City documents and shared
/// build bytes are outside the scope of this transaction.
pub(crate) fn deactivate(home: &Path, payload: &Value) -> Result<Value, &'static str> {
    let installation_id = text(payload, "installationId")?;
    let city_id = text(payload, "cityId")?;
    let build_id = text(payload, "buildId")?;
    let operation = text(payload, "operationId")?;
    let expected_updated_at = payload["expectedUpdatedAtMs"].as_u64().ok_or("game_argument_invalid")?;
    let action = match payload["action"].as_str() {
        Some(action @ ("disable" | "uninstall")) => action,
        _ => return Err("game_argument_invalid"),
    };
    let hash = digest(&canonical_json(payload).map_err(|_| "game_argument_invalid")?);
    let mut db = database(home)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    if let Some(result) = receipt(&tx, operation, &hash)? { return Ok(result); }
    let (status, updated_at): (String, u64) = tx.query_row(
        "SELECT status,updated_at_ms FROM city_game_installations WHERE installation_id=?1 AND city_id=?2 AND build_id=?3",
        params![installation_id,city_id,build_id], |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional().map_err(|_| "creator_store_unavailable")?.ok_or("city_game_installation_not_found")?;
    if updated_at != expected_updated_at { return Err("city_game_installation_changed"); }
    if !matches!(status.as_str(), "installed" | "disabled") { return Err("city_game_installation_not_found"); }
    let now = now_ms();
    let result_status = if action == "uninstall" {
        tx.execute("UPDATE city_game_installations SET status='uninstalled',updated_at_ms=MAX(updated_at_ms+1,?2) WHERE installation_id=?1",
            params![installation_id,now]).map_err(|_| "creator_store_unavailable")?;
        "uninstalled"
    } else {
        tx.execute("UPDATE city_game_installations SET status='disabled',updated_at_ms=MAX(updated_at_ms+1,?2) WHERE installation_id=?1 AND status='installed'",
            params![installation_id,now]).map_err(|_| "creator_store_unavailable")?;
        "disabled"
    };
    stop_installation_runs(&tx, installation_id, now)?;
    let result = json!({"installationId":installation_id,"cityId":city_id,"buildId":build_id,"status":result_status});
    save_receipt(&tx, operation, &hash, &result, now)?;
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    Ok(result)
}

pub(crate) fn list(home: &Path, payload: &Value) -> Result<Value, &'static str> {
    let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(50).min(100);
    let city = payload.get("cityId").and_then(Value::as_str);
    let game = payload.get("gameId").and_then(Value::as_str);
    if city.is_some_and(|value| !valid_id(value)) || game.is_some_and(|value| !valid_id(value)) { return Err("game_argument_invalid"); }
    let mut db = database(home)?;
    migrate(&db)?;
    let tx = db.transaction().map_err(|_| "creator_store_unavailable")?;
    let installed_count: u64 = tx.query_row("SELECT COUNT(*) FROM city_game_installations
        WHERE (?1 IS NULL OR city_id=?1) AND (?2 IS NULL OR game_id=?2) AND status='installed'", params![city,game], |row| row.get(0))
        .map_err(|_| "creator_store_unavailable")?;
    let sql = "SELECT installation_id,city_id,game_id,build_id,COALESCE(city_revision,0),status,installed_at_ms,updated_at_ms FROM city_game_installations
        WHERE (?1 IS NULL OR city_id=?1) AND (?2 IS NULL OR game_id=?2) AND status<>'uninstalled' ORDER BY updated_at_ms DESC,installation_id LIMIT ?3";
    let mut statement = tx.prepare(sql).map_err(|_| "creator_store_unavailable")?;
    let rows = statement.query_map(params![city,game,limit], |row| Ok(json!({"installationId":row.get::<_,String>(0)?,
        "cityId":row.get::<_,String>(1)?,"gameId":row.get::<_,String>(2)?,"buildId":row.get::<_,String>(3)?,
        "cityRevision":row.get::<_,u64>(4)?,"status":row.get::<_,String>(5)?,"createdAtMs":row.get::<_,u64>(6)?,
        "installedAtMs":row.get::<_,u64>(6)?,"updatedAtMs":row.get::<_,u64>(7)?})))
        .map_err(|_| "creator_store_unavailable")?.collect::<Result<Vec<_>,_>>().map_err(|_| "creator_store_unavailable")?;
    Ok(json!({"installations":rows,"installedCount":installed_count}))
}

/// 玩家面安装列表（RUN-01 SPEC §5.1）：City 主窗口据此列出可启动的安装。
/// 只含 status='installed' 的行；manifest 只解析、不做摘要校验（权威校验在
/// prepare 的 load_sealed_build），失败只体现为 launchable=false 的原因码。
/// `launchable` 逐条复用 city_runtime 的入口校验与布局兼容性判定，不在这里
/// 另立一套规则。
pub(crate) fn player_list(home: &Path, payload: &Value) -> Result<Value, &'static str> {
    let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(20);
    if !(1..=50).contains(&limit) { return Err("game_argument_invalid"); }
    let city = payload.get("cityId").and_then(Value::as_str);
    if city.is_some_and(|value| !valid_id(value)) { return Err("game_argument_invalid"); }
    let mut db = database(home)?;
    migrate(&db)?;
    let tx = db.transaction().map_err(|_| "creator_store_unavailable")?;
    let sql = "SELECT i.installation_id,i.city_id,i.game_id,i.build_id,COALESCE(i.city_revision,0),
        i.installed_at_ms,i.updated_at_ms,COALESCE(json_extract(c.document_json,'$.name'),'')
        FROM city_game_installations i LEFT JOIN creator_cities c ON c.city_id=i.city_id
        WHERE i.status='installed' AND (?1 IS NULL OR i.city_id=?1)
        ORDER BY i.updated_at_ms DESC,i.installation_id LIMIT ?2";
    let mut statement = tx.prepare(sql).map_err(|_| "creator_store_unavailable")?;
    let raw = statement.query_map(params![city,limit], |row| Ok((
        row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?,
        row.get::<_, u64>(4)?, row.get::<_, u64>(5)?, row.get::<_, u64>(6)?, row.get::<_, String>(7)?)))
        .map_err(|_| "creator_store_unavailable")?.collect::<Result<Vec<_>,_>>().map_err(|_| "creator_store_unavailable")?;
    drop(statement);
    let mut rows = Vec::with_capacity(raw.len());
    for (installation_id, city_id, game_id, build_id, installed_revision, installed_at, updated_at, city_name) in raw {
        let (launchable, reason, current_revision, display, entries, assets) =
            launch_readiness(&tx, home, &city_id, installed_revision, &game_id, &build_id);
        // F26：货架据此显示「停止」；无 active run 时为 null。
        let active_run_id: Option<String> = tx.query_row(
            "SELECT run_id FROM city_game_runs WHERE installation_id=?1 AND status='active' ORDER BY created_at_ms DESC, run_id LIMIT 1",
            [&installation_id], |row| row.get(0),
        ).optional().map_err(|_| "creator_store_unavailable")?;
        rows.push(json!({"installationId":installation_id,"cityId":city_id,"cityName":city_name,
            "gameId":game_id,"displayName":display,"buildId":build_id,
            "installedCityRevision":installed_revision,"currentCityRevision":current_revision,
            "status":"installed","installedAtMs":installed_at,"updatedAtMs":updated_at,
            "activeRunId":active_run_id,"entries":entries,"assets":assets,"launchable":launchable,"reason":reason}));
    }
    Ok(json!({"installations":rows}))
}

/// 单行的可启动性判定（RUN-01 SPEC §5.1）：归档/缺城 → 原因码；manifest 只读
/// 解析 → 完整性原因码；入口与布局能力沿用 city_runtime::installed_run_entry
/// 与 city_game_install::compatibility，保证列表口径与启动口径一致。
fn launch_readiness(tx: &Connection, home: &Path, city_id: &str, installed_revision: u64,
    game_id: &str, build_id: &str) -> (bool, Option<&'static str>, Option<u64>, String, Value, Value) {
    let current = match current_city_revision(tx, city_id) {
        Ok(revision) => Some(revision),
        Err(reason) => return (false, Some(reason), None, game_id.to_owned(), json!([]), json!([])),
    };
    let manifest = match crate::creator_code_game::read_build_manifest(home, build_id) {
        Ok(manifest) => manifest,
        Err(_) => return (false, Some("game_package_integrity_failed"), current, game_id.to_owned(), json!([]), json!([])),
    };
    let display = manifest.get("displayName").and_then(Value::as_str).filter(|name| !name.is_empty() && name.len() <= 96)
        .unwrap_or(game_id).to_owned();
    let entries = manifest.get("entries").and_then(Value::as_array)
        .map(|list| json!(list.iter().filter_map(|entry| entry.get("id").and_then(Value::as_str)
            .map(|id| json!({"id":id,"presentation":entry.get("presentation").cloned().unwrap_or(json!([]))})))
            .collect::<Vec<_>>()))
        .unwrap_or_else(|| json!([]));
    // C5-01：资产清单与 entries 同出一份 manifest，但摘要/长度来自 build 记录
    // 与文件 stat，**仅供展示**（I5-08）——字节通道每次都重新核验。
    // 资产索引走按 buildId 的进程级 memo：本函数在 5 s 轮询路径上、且还持有 SQLite
    // 事务，不能每轮对全机安装行重做 build.json 读取 + 逐资产 stat。命中时缓存只交出
    // 共同所有权，下面这次深拷贝（Arc → JSON 行字段）发生在锁外，不会串行化并发 list。
    let index = crate::creator_code_game::build_asset_index(home, build_id, &manifest);
    let assets = Value::Array(index.as_slice().to_vec());
    let mut entry_reason = None;
    let mut launchable = false;
    if let Some(list) = manifest.get("entries").and_then(Value::as_array) {
        for entry in list {
            let Some(id) = entry.get("id").and_then(Value::as_str) else { continue };
            match crate::city_runtime::installed_run_entry(&manifest, id, "exclusive") {
                Ok(_) => { launchable = true; entry_reason = None; break; }
                Err(reason) => { entry_reason.get_or_insert(reason); }
            }
        }
    } else { entry_reason = Some("game_manifest_invalid"); }
    if !launchable {
        return (false, entry_reason.or(Some("game_entry_invalid")), current, display, entries, assets);
    }
    match compatibility(tx, &manifest, city_id, installed_revision) {
        Ok((true, _)) => (true, None, current, display, entries, assets),
        Ok((false, _)) | Err("city_game_incompatible") => (false, Some("city_game_incompatible"), current, display, entries, assets),
        Err(reason) => (false, Some(reason), current, display, entries, assets),
    }
}

/// 出口断言：单次响应最多能给出多少资产字节。
///
/// 与 `verify_sealed_build` 的每资产上限**逐字对齐**（`creator_code_game.rs` 的
/// `sealed_file(root, path, 2_000_000)`）。原先写 8 MiB 是假的第二道闸：seal 已按
/// 2 MB 封顶，`> 8 MiB` 永不可达，`game_asset_too_large`/413 于是成了死错误码
/// （RUN-05 W5-A 复审 F-3）。对齐之后它仍不是限流层，而是**出口上界**：只有 seal 的
/// 每资产上限将来被放宽时它先红，把通道重新锁在 2 MB 内（fail-closed，不发字节）。
/// 对齐用十进制 2_000_000 而不是 2 MiB = 2_097_152——差 97 KB 的对齐等于没对齐。
const MAX_INSTALL_ASSET_BYTES: usize = 2_000_000;

/// 已安装游戏的只读资产字节通道（C5-02 的校验顺序，出口走 C5-03 的 scheme）。
///
/// 只认三样东西：安装行（status=installed）、该行当前的 `buildId`、manifest 里的
/// `assetId`；字节必须属于该 sealed 构建，且摘要同时命中 build 记录与字节本身
/// （I5-01）。任何一步失败都返回错误码，**不返回任何字节**（I5-03）。
///
/// 与 `city.game.run.bytes` 的关系：那条通道绑定活跃 Run 的 grant，语义一字不改
/// （C5-08 红线 1）；本通道不要求 grant，因为它读的是安装态 sealed build，属于只读
/// 景观数据，不产生任何执行能力（D5-B = B-1）。它不能写、不能启动、不能读别的安装、
/// 不能读用户数据。
pub(crate) fn read_installed_asset(home: &Path, installation_id: &str, build_id: &str,
    asset_id: &str, digest: &str) -> Result<Vec<u8>, &'static str> {
    if !valid_id(installation_id) || !crate::creator_code_game::valid_asset_id(asset_id) {
        return Err("game_asset_invalid");
    }
    // 1. 安装必须存在且启用。安装行本身就是 city 维度的（P5-05）：作用域取自行里的
    //    cityId——scheme 请求不带 cityId，也不允许跨安装取字节。
    let db = database(home)?;
    migrate(&db)?;
    let row = db.query_row("SELECT city_id,game_id,build_id FROM city_game_installations
        WHERE installation_id=?1 AND status='installed'", [installation_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))
        .optional().map_err(|_| "creator_store_unavailable")?;
    let Some((city_id, game_id, installed_build)) = row else { return Err("city_game_installation_not_found"); };
    // 城市已归档/消失 → 该安装不再有景观意义，按「未安装」fail-closed。
    match current_city_revision(&db, &city_id) {
        Ok(_) => {}
        Err("creator_store_unavailable" | "creator_store_corrupt") => return Err("creator_store_unavailable"),
        Err(_) => return Err("city_game_installation_not_found"),
    }
    // 2. buildId 必须是这一行当前的构建：换 build 之后旧 URL 不再服务（R5-07）。
    if installed_build != build_id { return Err("city_game_installation_changed"); }
    // 3. 完整核验该 sealed 构建（bundle/map/manifest/资产摘要/contentDigest/身份闭合）。
    let sealed = crate::creator_code_game::load_sealed_build(home, &installed_build)
        .map_err(|_| "game_package_integrity_failed")?;
    if sealed.manifest.get("gameId").and_then(Value::as_str) != Some(game_id.as_str()) {
        return Err("game_package_integrity_failed");
    }
    // 4. assetId 必须属于该 manifest，且是一条 model/glb（不借通道传音频/脚本）。
    let asset = sealed.manifest.get("assets").and_then(Value::as_array)
        .and_then(|assets| assets.iter().find(|asset| asset.get("id").and_then(Value::as_str) == Some(asset_id)))
        .ok_or("game_asset_invalid")?;
    if asset.get("type").and_then(Value::as_str) != Some("model/glb") { return Err("game_asset_invalid"); }
    let path = asset.get("path").and_then(Value::as_str).ok_or("game_asset_invalid")?;
    // 5. 摘要 pin 来自客户端，是不可信输入：它必须等于 build 记录对该路径的权威摘要。
    let recorded = sealed.record.get("assetDigests").and_then(Value::as_object)
        .and_then(|digests| digests.get(path)).and_then(Value::as_str)
        .ok_or("game_package_integrity_failed")?;
    if recorded != digest { return Err("game_asset_invalid"); }
    let bytes = sealed.assets.iter().find(|(id, _)| id.as_str() == asset_id).map(|(_, bytes)| bytes)
        .ok_or("game_asset_invalid")?;
    if bytes.len() > MAX_INSTALL_ASSET_BYTES { return Err("game_asset_too_large"); }
    // 6. 字节本身必须复算出同一摘要。`load_sealed_build` 已经核过一遍；这里再核一次
    //    是为了让「发出去的就是核过的」在本地可读，而不是靠调用方的记忆。
    if crate::creator_store::bytes_digest(bytes) != recorded { return Err("game_package_integrity_failed"); }
    Ok(bytes.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::creator_store::bytes_digest;

    fn write_build(home: &Path, game_id: &str, game_version: &str) -> String {
        write_build_with_assets(home, game_id, game_version, &[])
    }

    /// assets: (id, path, type, bytes)。摘要进 build 记录、字节落盘，与真实构建同形，
    /// 因此 install（preview）会走完整的 verify_sealed_build。
    fn write_build_with_assets(home: &Path, game_id: &str, game_version: &str,
        assets: &[(&str, &str, &str, &[u8])]) -> String {
        let manifest_assets: Vec<Value> = assets.iter()
            .map(|(id, path, kind, _)| json!({"id":id,"path":path,"type":kind})).collect();
        let mut asset_digests = serde_json::Map::new();
        for (_, path, _, bytes) in assets { asset_digests.insert((*path).to_string(), json!(bytes_digest(bytes))); }
        let manifest = json!({"schemaVersion":2,"kind":"code-game","gameId":game_id,"displayName":"Install Test","version":game_version,
            "entry":"src/index.ts","sdk":{"name":"@oh-agent/city-game-sdk","apiMajor":2},"world":{"requiredCapabilities":["world.snapshot","roads.graph"],"binding":"capability-based"},
            "citySdk":{"name":"@oh-agent/city-sdk","schemaMajor":2},"render":{"compatibleProfiles":[]},
            "presentation":{"supported":["exclusive"],"default":"exclusive"},"entries":[{"id":"main","export":"default","presentation":["exclusive"]}],
            "permissions":["world.read","roads.read"],"limits":{"maxEntities":1,"maxProjectiles":0},"assets":manifest_assets});
        let bundle = b"export default {}";
        let map = b"{}";
        let manifest_digest = bytes_digest(canonical_json(&manifest).unwrap().as_bytes());
        let bundle_digest = bytes_digest(bundle);
        let map_digest = bytes_digest(map);
        let content_digest = bytes_digest(canonical_json(&json!({"manifestDigest":manifest_digest,"bundleDigest":bundle_digest,
            "sourceMapDigest":map_digest,"assetDigests":Value::Object(asset_digests.clone())})).unwrap().as_bytes());
        let identity = json!({"domain":"oh-agent-code-game-build-v2","gameId":game_id,"gameVersion":game_version,
            "manifestDigest":manifest_digest,"contentDigest":content_digest,"sourceRevision":"source","sdkVersion":"1","toolchainVersion":"tool"});
        let build_id = bytes_digest(canonical_json(&identity).unwrap().as_bytes()).trim_start_matches("sha256:").to_string();
        let root = home.join("code-games/builds").join(&build_id);
        std::fs::create_dir_all(&root).unwrap();
        let record = json!({"schemaVersion":2,"kind":"code-game-build","buildId":build_id,"gameId":game_id,"gameVersion":game_version,
            "manifestSchemaVersion":2,"sdk":manifest["sdk"],"entry":"src/index.ts","bundle":"game.js","byteLength":bundle.len(),
            "bundleDigest":bundle_digest,"sourceMapDigest":map_digest,"manifestDigest":manifest_digest,"assetDigests":Value::Object(asset_digests),
            "contentDigest":content_digest,"sourceRevision":"source","sdkVersion":"1","toolchainVersion":"tool","bundler":"test"});
        std::fs::write(root.join("manifest.json"), serde_json::to_vec(&manifest).unwrap()).unwrap();
        std::fs::write(root.join("game.js"), bundle).unwrap();
        std::fs::write(root.join("game.js.map"), map).unwrap();
        std::fs::write(root.join("build.json"), serde_json::to_vec(&record).unwrap()).unwrap();
        for (_, path, _, bytes) in assets {
            // 含遍历段的资产也**照真落盘**：`root.join("../escape.glb")` 由 OS 解析到
            // 构建目录之外。这里绝不能跳过它们——跳过之后「段检查被删掉」只会因为目标
            // 文件不存在而仍然报 integrity_failed，逃逸测试就变成假绿（复审 F-1）。
            let target = root.join(path);
            if let Some(parent) = target.parent() { std::fs::create_dir_all(parent).unwrap(); }
            std::fs::write(target, bytes).unwrap();
        }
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
            VALUES (?1,?2,'world-1','layout-1',?3,'digest',1)", params![city_id, revision, snapshot.to_string()]).unwrap();
        city
    }

    fn install_request(build_id: &str, city: &Value, operation: &str) -> Value {
        json!({"buildId":build_id,"targetCityId":city["cityId"],"expectedCityRevision":city["revision"],"operationId":operation,
            "runAfterInstall":false,"replaceCurrentView":false,"allowOfficialStoryWrites":false})
    }

    fn table_count(home: &Path, table: &str) -> u64 {
        database(home).unwrap().query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0)).unwrap()
    }

    fn install(home: &Path, build_id: &str, city: &Value, operation: &str) -> Value {
        let checked = preview(home, &install_request(build_id, city, &format!("{operation}-preview"))).unwrap();
        commit(home, &json!({"previewId":checked["previewId"],"operationId":format!("{operation}-commit")})).unwrap()
    }

    // ---- RUN-05 W5-A：安装态资产清单（C5-01）与字节通道（C5-02/C5-03） ----

    const CAR_BYTES: &[u8] = b"glTF\x02\x00\x00\x00car-proxy";
    const BIG_ASSET_LEN: usize = 600_000;

    fn test_home(tag: &str) -> std::path::PathBuf {
        let home = std::env::temp_dir().join(format!("city-install-asset-{tag}-{}", now_ms()));
        std::fs::remove_dir_all(&home).ok();
        std::fs::create_dir_all(&home).unwrap();
        home
    }

    /// 一个已安装的构建：一个 model/glb、一个 audio、一个跨 512 KiB 分块边界的大模型。
    fn installed_asset_fixture(home: &Path) -> (String, String, String) {
        let big = vec![7u8; BIG_ASSET_LEN];
        let build_id = write_build_with_assets(home, "community.assets", "1.0.0", &[
            ("car", "assets/car.glb", "model/glb", CAR_BYTES),
            ("horn", "assets/horn.wav", "audio", &b"RIFF-horn"[..]),
            ("big", "assets/big.glb", "model/glb", &big[..]),
        ]);
        let city = create_install_city(home, "Asset City", "city-assets");
        let installed = install(home, &build_id, &city, "asset-install");
        (build_id.clone(), installed["installationId"].as_str().unwrap().to_owned(),
         city["cityId"].as_str().unwrap().to_owned())
    }

    /// C5-03 的安装态资产 URL 形状。
    fn install_asset_url(installation_id: &str, build_id: &str, asset_id: &str, digest: &str) -> String {
        format!("/v1/install/{installation_id}/{build_id}/{asset_id}/{}.glb", digest.trim_start_matches("sha256:"))
    }

    fn asset_request(method: &str, url: &str, range: Option<&str>) -> tauri::http::Request<Vec<u8>> {
        let mut builder = tauri::http::Request::builder().method(method)
            .uri(format!("ohcityasset://localhost{url}"));
        if let Some(range) = range { builder = builder.header("range", range); }
        builder.body(Vec::new()).unwrap()
    }

    fn asset_fetch(home: &Path, url: &str) -> tauri::http::Response<Vec<u8>> {
        crate::plugin_host::city_asset_protocol_response(home, true, asset_request("GET", url, None))
    }

    fn asset_fetch_range(home: &Path, url: &str, range: &str) -> tauri::http::Response<Vec<u8>> {
        crate::plugin_host::city_asset_protocol_response(home, true, asset_request("GET", url, Some(range)))
    }

    fn header<'a>(response: &'a tauri::http::Response<Vec<u8>>, name: tauri::http::header::HeaderName) -> &'a str {
        response.headers()[name].to_str().unwrap()
    }

    #[test]
    fn player_list_projects_assets_from_manifest_and_build_record() {
        let home = test_home("projection");
        let (build_id, installation_id, city_id) = installed_asset_fixture(&home);
        let rows = player_list(&home, &json!({"cityId":city_id})).unwrap();
        let row = &rows["installations"][0];
        assert_eq!(row["installationId"], installation_id.as_str());
        assert_eq!(row["buildId"], build_id.as_str());
        let assets = row["assets"].as_array().expect("row carries an asset list");
        assert_eq!(assets.len(), 3);
        // 顺序 = manifest 顺序；摘要来自 build 记录的 assetDigests，长度来自文件 stat。
        assert_eq!(assets[0]["assetId"], "car");
        assert_eq!(assets[0]["path"], "assets/car.glb");
        assert_eq!(assets[0]["type"], "model/glb");
        assert_eq!(assets[0]["sha256"], bytes_digest(CAR_BYTES));
        assert_eq!(assets[0]["byteLength"], CAR_BYTES.len() as u64);
        assert_eq!(assets[2]["byteLength"], BIG_ASSET_LEN as u64);
        // 清单是展示面：它照样列出 audio，但字节通道只发 model/glb（见 scope 测试）。
        assert_eq!(assets[1]["assetId"], "horn");
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn installed_asset_channel_serves_the_installed_build_bytes() {
        let home = test_home("serve");
        let (build_id, installation_id, _) = installed_asset_fixture(&home);
        let url = install_asset_url(&installation_id, &build_id, "car", &bytes_digest(CAR_BYTES));
        let response = asset_fetch(&home, &url);
        assert_eq!(response.status().as_u16(), 200);
        assert_eq!(response.body().as_slice(), CAR_BYTES);
        assert_eq!(header(&response, tauri::http::header::CONTENT_TYPE), "model/gltf-binary");
        assert_eq!(header(&response, tauri::http::header::CONTENT_LENGTH), CAR_BYTES.len().to_string());
        // HEAD 不发字节但给出长度（GLTFLoader 的预检路径）。
        let head = crate::plugin_host::city_asset_protocol_response(&home, true, asset_request("HEAD", &url, None));
        assert_eq!(head.status().as_u16(), 200);
        assert!(head.body().is_empty());
        assert_eq!(header(&head, tauri::http::header::CONTENT_LENGTH), CAR_BYTES.len().to_string());
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn installed_asset_channel_refuses_unknown_and_disabled_installations() {
        let home = test_home("install-state");
        let (build_id, installation_id, city_id) = installed_asset_fixture(&home);
        let digest = bytes_digest(CAR_BYTES);
        let unknown = install_asset_url("installation-unknown", &build_id, "car", &digest);
        let response = asset_fetch(&home, &unknown);
        assert_eq!(response.status().as_u16(), 404);
        assert_eq!(response.body().as_slice(), b"city_game_installation_not_found");
        // 停用（F27 玩家面）：行还在但 status != installed → 同一 fail-closed 口径。
        let rows = player_list(&home, &json!({"cityId":city_id})).unwrap();
        let updated_at = rows["installations"][0]["updatedAtMs"].clone();
        deactivate(&home, &json!({"installationId":installation_id,"cityId":city_id,"buildId":build_id,
            "expectedUpdatedAtMs":updated_at,"operationId":"asset-disable","action":"disable"})).unwrap();
        let url = install_asset_url(&installation_id, &build_id, "car", &digest);
        let disabled = asset_fetch(&home, &url);
        assert_eq!(disabled.status().as_u16(), 404);
        assert_eq!(disabled.body().as_slice(), b"city_game_installation_not_found");
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn installed_asset_channel_rejects_a_superseded_build_id() {
        let home = test_home("build-swap");
        let first_build = write_build_with_assets(&home, "community.assets", "1.0.0", &[
            ("car", "assets/car.glb", "model/glb", CAR_BYTES)]);
        let city = create_install_city(&home, "Swap City", "city-swap");
        let installed = install(&home, &first_build, &city, "swap-first");
        let installation_id = installed["installationId"].as_str().unwrap().to_owned();
        const SECOND_CAR: &[u8] = b"glTF-second-car";
        let second_build = write_build_with_assets(&home, "community.assets", "2.0.0", &[
            ("car", "assets/car.glb", "model/glb", SECOND_CAR)]);
        let checked = preview(&home, &install_request(&second_build, &city, "swap-preview")).unwrap();
        assert_eq!(checked["requiresUpdateConfirmation"], true);
        commit(&home, &json!({"previewId":checked["previewId"],"operationId":"swap-commit",
            "updateConfirmation":{"currentBuildId":first_build,"buildId":second_build}})).unwrap();
        // 旧 buildId 的 URL 在升级后不再服务（缓存键必须含 buildId，R5-07）。
        let stale = install_asset_url(&installation_id, &first_build, "car", &bytes_digest(CAR_BYTES));
        let response = asset_fetch(&home, &stale);
        assert_eq!(response.status().as_u16(), 409);
        assert_eq!(response.body().as_slice(), b"city_game_installation_changed");
        // 新 buildId 的 URL 才能取到字节。
        let current = install_asset_url(&installation_id, &second_build, "car", &bytes_digest(SECOND_CAR));
        assert_eq!(asset_fetch(&home, &current).body().as_slice(), SECOND_CAR);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn installed_asset_channel_refuses_digest_mismatch_and_tampered_bytes() {
        let home = test_home("digest");
        let (build_id, installation_id, _) = installed_asset_fixture(&home);
        // 摘要 pin 是客户端输入：换成别的资产的摘要 → 403，不发字节。
        let wrong = install_asset_url(&installation_id, &build_id, "car", &bytes_digest(b"another model"));
        let response = asset_fetch(&home, &wrong);
        assert_eq!(response.status().as_u16(), 403);
        assert_eq!(response.body().as_slice(), b"game_asset_invalid");
        // 构建落盘后被改一个字节 → 完整核验失败，即使 URL 里的摘要是对的。
        let asset_path = home.join("code-games/builds").join(&build_id).join("assets/car.glb");
        let mut tampered = std::fs::read(&asset_path).unwrap();
        tampered[0] ^= 1;
        std::fs::write(&asset_path, &tampered).unwrap();
        let url = install_asset_url(&installation_id, &build_id, "car", &bytes_digest(CAR_BYTES));
        let tampered_response = asset_fetch(&home, &url);
        assert_eq!(tampered_response.status().as_u16(), 403);
        assert_eq!(tampered_response.body().as_slice(), b"game_package_integrity_failed");
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn installed_asset_channel_refuses_non_model_assets_and_traversal_urls() {
        let home = test_home("scope");
        let (build_id, installation_id, _) = installed_asset_fixture(&home);
        let digest = bytes_digest(CAR_BYTES);
        // 通道只发 model/glb：audio 资产按格式拒绝，不借通道传任意文件。
        let audio = install_asset_url(&installation_id, &build_id, "horn", &bytes_digest(b"RIFF-horn"));
        let audio_response = asset_fetch(&home, &audio);
        assert_eq!(audio_response.status().as_u16(), 403);
        assert_eq!(audio_response.body().as_slice(), b"game_asset_invalid");
        // 未声明的 assetId。
        let unknown = install_asset_url(&installation_id, &build_id, "missing", &digest);
        assert_eq!(asset_fetch(&home, &unknown).status().as_u16(), 403);
        // URL 里塞 .. 不能变成路径遍历：段字符集不成立 → 错误页，绝不是字节。
        let traversal = format!("/v1/install/{installation_id}/{build_id}/../{}.glb", digest.trim_start_matches("sha256:"));
        let escaped = asset_fetch(&home, &traversal);
        assert_eq!(escaped.status().as_u16(), 403);
        assert_eq!(escaped.body().as_slice(), b"game_asset_invalid");
        // 段数不成立的路径直接 404，且不泄露是否存在（先判路径再判授权）。
        assert_eq!(asset_fetch(&home, &format!("/v1/install/{installation_id}/{build_id}.glb")).status().as_u16(), 404);
        // 非本 City 官方 webview（authorized=false）一律 403。
        let url = install_asset_url(&installation_id, &build_id, "car", &digest);
        let denied = crate::plugin_host::city_asset_protocol_response(&home, false, asset_request("GET", &url, None));
        assert_eq!(denied.status().as_u16(), 403);
        assert_eq!(denied.body().as_slice(), b"permission_denied");
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn installed_asset_channel_chunks_ranges_and_rejects_out_of_bounds_offsets() {
        let home = test_home("range");
        let (build_id, installation_id, _) = installed_asset_fixture(&home);
        let big_digest = bytes_digest(&vec![7u8; BIG_ASSET_LEN]);
        let url = install_asset_url(&installation_id, &build_id, "big", &big_digest);
        let full = asset_fetch(&home, &url);
        assert_eq!(full.status().as_u16(), 200);
        assert_eq!(full.body().len(), BIG_ASSET_LEN);
        // 单次最多 512 KiB（C5-02 的分块上限）。
        let chunk = asset_fetch_range(&home, &url, "bytes=0-");
        assert_eq!(chunk.status().as_u16(), 206);
        assert_eq!(chunk.body().len(), 512 * 1024);
        assert_eq!(header(&chunk, tauri::http::header::CONTENT_RANGE),
            format!("bytes 0-{}/{BIG_ASSET_LEN}", 512 * 1024 - 1));
        // 末字节可取。
        let tail = asset_fetch_range(&home, &url, &format!("bytes={}-", BIG_ASSET_LEN - 1));
        assert_eq!(tail.status().as_u16(), 206);
        assert_eq!(tail.body().len(), 1);
        // 起点越界 → 416，且没有任何资产字节。
        let beyond = asset_fetch_range(&home, &url, &format!("bytes={BIG_ASSET_LEN}-"));
        assert_eq!(beyond.status().as_u16(), 416);
        assert_eq!(beyond.body().as_slice(), b"range_not_satisfiable");
        assert_eq!(header(&beyond, tauri::http::header::CONTENT_RANGE), format!("bytes */{BIG_ASSET_LEN}"));
        std::fs::remove_dir_all(home).ok();
    }

    /// F-4a（复审）：城市归档后安装行仍是 `status='installed'`，但该安装已经不再有
    /// 景观意义——通道按「未安装」fail-closed（404），不再发一个字节。
    #[test]
    fn installed_asset_channel_refuses_installations_of_archived_cities() {
        let home = test_home("archived-city");
        let (build_id, installation_id, city_id) = installed_asset_fixture(&home);
        let url = install_asset_url(&installation_id, &build_id, "car", &bytes_digest(CAR_BYTES));
        assert_eq!(asset_fetch(&home, &url).status().as_u16(), 200);
        // 走真实归档面（preview → commit）而不是手工塞表：归档语义归生命周期模块，
        // 这条测试只钉通道的反应。
        let rows = player_list(&home, &json!({"cityId":city_id})).unwrap();
        let revision = rows["installations"][0]["currentCityRevision"].as_u64().unwrap();
        let archived = crate::creator_city_lifecycle::archive_preview(&home, "owner",
            &json!({"cityId":city_id,"expectedCityRevision":revision,"operationId":"asset-archive-preview"})).unwrap();
        crate::creator_city_lifecycle::archive_commit(&home, "owner",
            &json!({"previewId":archived["previewId"],"operationId":"asset-archive-commit",
                "dependencyDigest":archived["dependencyDigest"]})).unwrap();
        let refused = asset_fetch(&home, &url);
        assert_eq!(refused.status().as_u16(), 404);
        // 词表上就是「这个安装不再服务」：不是权限错，也不是包坏了（I5-03）。
        assert_eq!(refused.body().as_slice(), b"city_game_installation_not_found");
        std::fs::remove_dir_all(home).ok();
    }

    /// F-4b（复审）：多区间、后缀区间与畸形语法一律当「没有 Range」→ 200 整份。
    /// RFC 9110 §14.2 允许服务器忽略这类 Range；这里把它钉死成**决定**，防止后人
    /// 当成 bug「修」成 416 或 multipart/byteranges（2 MB 资产做多区间只有 churn）。
    #[test]
    fn installed_asset_channel_ignores_malformed_and_multi_ranges() {
        let home = test_home("range-ignore");
        let (build_id, installation_id, _) = installed_asset_fixture(&home);
        let url = install_asset_url(&installation_id, &build_id, "car", &bytes_digest(CAR_BYTES));
        for ignored in ["bytes=-5", "bytes=0-1,3-4", "bytes=0", "bytes=abc-", "items=0-1"] {
            let response = asset_fetch_range(&home, &url, ignored);
            assert_eq!(response.status().as_u16(), 200, "{ignored}");
            assert_eq!(response.body().as_slice(), CAR_BYTES, "{ignored}");
            assert_eq!(header(&response, tauri::http::header::CONTENT_LENGTH), CAR_BYTES.len().to_string(), "{ignored}");
        }
        std::fs::remove_dir_all(home).ok();
    }

    /// F-4c（复审）：HEAD + Range 仍按区间回 206，body 为空，`content-length` 是
    /// **裁块后的区间长度**而不是资产全长（GLTFLoader 的预检就这么问）。
    #[test]
    fn head_with_range_returns_the_chunk_length_and_no_body() {
        let home = test_home("head-range");
        let (build_id, installation_id, _) = installed_asset_fixture(&home);
        let url = install_asset_url(&installation_id, &build_id, "big", &bytes_digest(&vec![7u8; BIG_ASSET_LEN]));
        let chunk = crate::plugin_host::city_asset_protocol_response(&home, true, asset_request("HEAD", &url, Some("bytes=0-")));
        assert_eq!(chunk.status().as_u16(), 206);
        assert!(chunk.body().is_empty());
        assert_eq!(header(&chunk, tauri::http::header::CONTENT_LENGTH), (512 * 1024).to_string());
        assert_eq!(header(&chunk, tauri::http::header::CONTENT_RANGE),
            format!("bytes 0-{}/{BIG_ASSET_LEN}", 512 * 1024 - 1));
        // 显式小区间同理：长度跟着区间走，不是资产长度。
        let small = crate::plugin_host::city_asset_protocol_response(&home, true, asset_request("HEAD", &url, Some("bytes=10-19")));
        assert_eq!(small.status().as_u16(), 206);
        assert!(small.body().is_empty());
        assert_eq!(header(&small, tauri::http::header::CONTENT_LENGTH), "10");
        std::fs::remove_dir_all(home).ok();
    }

    /// F-1（复审）：这条测试必须「防了才绿」。
    ///
    /// 逃逸目标**真的落盘**在它可解析到的位置（`builds/<buildId>/../escape.glb` ⇒
    /// `builds/escape.glb`），内容与正常资产不同、可辨认。于是删掉 `sealed_file` 的段
    /// 检查后，这个包会核验通过 → 安装成功 → 逃逸字节可被服务，断言立刻红；而不是
    /// 因为目标文件不存在仍然报 integrity_failed（那是假绿）。
    #[test]
    fn builds_with_escaping_asset_paths_are_never_installable() {
        let home = test_home("escape");
        const ESCAPED_BYTES: &[u8] = b"glTF-escaped-outside-the-sealed-root";
        let build_id = write_build_with_assets(&home, "community.escape", "1.0.0", &[
            ("car", "../escape.glb", "model/glb", ESCAPED_BYTES)]);
        let city = create_install_city(&home, "Escape City", "city-escape");
        // 陷阱上膛：逃逸目标确实存在且可读（否则这条测试对「删掉段检查」没有判别力）。
        assert_eq!(std::fs::read(home.join("code-games/builds/escape.glb")).unwrap(), ESCAPED_BYTES);
        // 逃逸路径在 sealed 核验就被挡下：这样的包根本没有安装行，通道也就无从服务。
        let checked = preview(&home, &install_request(&build_id, &city, "escape-preview"));
        assert_eq!(checked.unwrap_err(), "game_package_integrity_failed");
        assert_eq!(table_count(&home, "city_game_installations"), 0);
        // 没有安装行 ⇒ 那 3 份字节的 URL 也拿不到（连真实安装 id 都不存在）。
        let url = install_asset_url("installation-escape", &build_id, "car", &bytes_digest(ESCAPED_BYTES));
        let refused = asset_fetch(&home, &url);
        assert_eq!(refused.status().as_u16(), 404);
        assert_eq!(refused.body().as_slice(), b"city_game_installation_not_found");
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn install_preview_commit_and_receipts_use_real_build_and_city() {
        let home = std::env::temp_dir().join(format!("city-install-flow-{}", now_ms()));
        let build_id = write_build(&home, "community.install-test", "1.0.0");
        let city = create_install_city(&home, "Install City", "city-create");
        let city_id = city["cityId"].as_str().unwrap();
        let revision = city["revision"].as_u64().unwrap();
        let request = install_request(&build_id, &city, "install-preview-1");
        let checked = crate::creator_projects::dispatch_as(&home, "local-profile-v1", "studio-test", "creator.code.install.preview", &request).unwrap();
        assert_eq!(checked["canInstall"], true);
        assert_eq!(checked["requestedPermissions"], json!(["world.read","roads.read"]));
        assert!(checked.get("ok").is_none());
        assert_eq!(checked["requiresUpdateConfirmation"], false);
        assert_eq!(checked["currentBuildId"], Value::Null);
        let commit_request = json!({"previewId":checked["previewId"],"operationId":"install-commit-1"});
        let committed = crate::creator_projects::dispatch_as(&home, "local-profile-v1", "studio-test", "creator.code.install.commit", &commit_request).unwrap();
        assert_eq!(committed["status"], "installed");
        assert_eq!(committed["cityRevision"], revision);
        assert_eq!(commit(&home, &commit_request).unwrap(), committed);
        assert_eq!(commit(&home, &json!({"previewId":"install-preview-other","operationId":"install-commit-1"})).unwrap_err(), "operation_id_conflict");
        let rows = list(&home, &json!({"cityId":city_id})).unwrap();
        assert_eq!(rows["installations"].as_array().unwrap().len(), 1);
        assert_eq!(rows["installations"][0]["buildId"], build_id);
        assert_eq!(rows["installations"][0]["cityRevision"], revision);
        assert_eq!(rows["installations"][0]["createdAtMs"], rows["installations"][0]["installedAtMs"]);
        assert_eq!(table_count(&home, "city_game_installations"), 1);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn update_requires_bound_confirmation_and_does_not_touch_other_city() {
        let home = std::env::temp_dir().join(format!("city-install-update-{}", now_ms()));
        let game_id = "community.install-test";
        let build_v1 = write_build(&home, game_id, "1.0.0");
        let build_v2 = write_build(&home, game_id, "2.0.0");
        let first_city = create_install_city(&home, "First City", "city-first");
        let second_city = create_install_city(&home, "Second City", "city-second");
        let first = install(&home, &build_v1, &first_city, "first-install");
        let second = install(&home, &build_v1, &second_city, "second-install");
        assert_ne!(first["installationId"], second["installationId"]);

        let checked = preview(&home, &install_request(&build_v2, &first_city, "update-preview")).unwrap();
        assert_eq!(checked["requiresUpdateConfirmation"], true);
        assert_eq!(checked["currentBuildId"], build_v1);
        let without_confirmation = json!({"previewId":checked["previewId"],"operationId":"update-commit-missing"});
        assert_eq!(commit(&home, &without_confirmation).unwrap_err(), "city_install_existing_game");
        let wrong_confirmation = json!({"previewId":checked["previewId"],"operationId":"update-commit-wrong",
            "updateConfirmation":{"currentBuildId":build_v2,"buildId":build_v2}});
        assert_eq!(commit(&home, &wrong_confirmation).unwrap_err(), "city_install_existing_game");
        assert_eq!(list(&home, &json!({"cityId":first_city["cityId"]})).unwrap()["installations"][0]["buildId"], build_v1);

        let confirmed_request = json!({"previewId":checked["previewId"],"operationId":"update-commit",
            "updateConfirmation":{"currentBuildId":build_v1,"buildId":build_v2}});
        let updated = crate::creator_projects::dispatch_as(&home, "local-profile-v1", "studio-test", "creator.code.install.commit", &confirmed_request).unwrap();
        assert_eq!(updated["installationId"], first["installationId"]);
        assert_eq!(updated["buildId"], build_v2);
        assert_eq!(commit(&home, &confirmed_request).unwrap(), updated);
        assert_eq!(commit(&home, &json!({"previewId":checked["previewId"],"operationId":"update-commit-replay",
            "updateConfirmation":{"currentBuildId":build_v1,"buildId":build_v2}})).unwrap_err(), "preview_expired");
        let first_rows = list(&home, &json!({"cityId":first_city["cityId"]})).unwrap();
        let second_rows = list(&home, &json!({"cityId":second_city["cityId"]})).unwrap();
        assert_eq!(first_rows["installations"][0]["buildId"], build_v2);
        assert_eq!(second_rows["installations"][0]["buildId"], build_v1);
        assert_eq!(second_rows["installations"][0]["installationId"], second["installationId"]);
        assert_eq!(table_count(&home, "city_game_installations"), 2);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn update_confirmation_cannot_overwrite_a_changed_current_build() {
        let home = std::env::temp_dir().join(format!("city-install-update-race-{}", now_ms()));
        let build_v1 = write_build(&home, "community.install-test", "1.0.0");
        let build_v2 = write_build(&home, "community.install-test", "2.0.0");
        let city = create_install_city(&home, "Install City", "city-create");
        install(&home, &build_v1, &city, "initial-install");
        let checked = preview(&home, &install_request(&build_v2, &city, "update-preview")).unwrap();
        let db = database(&home).unwrap();
        db.execute("UPDATE city_game_installations SET build_id=?1 WHERE city_id=?2", params![build_v2,city["cityId"].as_str().unwrap()]).unwrap();
        drop(db);
        let request = json!({"previewId":checked["previewId"],"operationId":"update-commit",
            "updateConfirmation":{"currentBuildId":build_v1,"buildId":build_v2}});
        assert_eq!(commit(&home, &request).unwrap_err(), "city_install_existing_game");
        assert_eq!(list(&home, &json!({"cityId":city["cityId"]})).unwrap()["installations"][0]["buildId"], build_v2);
        assert_eq!(table_count(&home, "city_game_installations"), 1);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn expired_and_replayed_commits_leave_no_partial_installation() {
        let home = std::env::temp_dir().join(format!("city-install-expiry-{}", now_ms()));
        let build_id = write_build(&home, "community.install-test", "1.0.0");
        let city = create_install_city(&home, "Install City", "city-create");
        let checked = preview(&home, &install_request(&build_id, &city, "expired-preview")).unwrap();
        database(&home).unwrap().execute("UPDATE city_game_install_previews SET expires_at_ms=0 WHERE preview_id=?1", [checked["previewId"].as_str().unwrap()]).unwrap();
        let expired_commit = json!({"previewId":checked["previewId"],"operationId":"expired-commit"});
        assert_eq!(commit(&home, &expired_commit).unwrap_err(), "preview_expired");
        assert_eq!(table_count(&home, "city_game_installations"), 0);
        let db = database(&home).unwrap();
        let status: String = db.query_row("SELECT status FROM city_game_install_previews WHERE preview_id=?1", [checked["previewId"].as_str().unwrap()], |row| row.get(0)).unwrap();
        assert_eq!(status, "pending");
        let commit_receipts: u64 = db.query_row("SELECT COUNT(*) FROM city_game_install_receipts WHERE operation_id='expired-commit'", [], |row| row.get(0)).unwrap();
        assert_eq!(commit_receipts, 0);
        drop(db);

        let checked = preview(&home, &install_request(&build_id, &city, "valid-preview")).unwrap();
        let committed = commit(&home, &json!({"previewId":checked["previewId"],"operationId":"valid-commit"})).unwrap();
        assert_eq!(committed["status"], "installed");
        assert_eq!(commit(&home, &json!({"previewId":checked["previewId"],"operationId":"valid-commit-other"})).unwrap_err(), "preview_expired");
        assert_eq!(table_count(&home, "city_game_installations"), 1);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn city_revision_conflict_is_atomic_and_preview_replay_is_idempotent() {
        let home = std::env::temp_dir().join(format!("city-install-revision-{}", now_ms()));
        let build_id = write_build(&home, "community.install-test", "1.0.0");
        let city = create_install_city(&home, "Install City", "city-create");
        let request = install_request(&build_id, &city, "revision-preview");
        let checked = preview(&home, &request).unwrap();
        let city_id = city["cityId"].as_str().unwrap();
        let next_revision = city["revision"].as_u64().unwrap() + 1;
        let mut document = crate::creator_cities::read_city(&home, city_id).unwrap();
        document["revision"] = json!(next_revision);
        let db = database(&home).unwrap();
        db.execute("UPDATE creator_cities SET revision=?2,document_json=?3 WHERE city_id=?1",
            params![city_id,next_revision,canonical_json(&document).unwrap()]).unwrap();
        drop(db);
        let commit_request = json!({"previewId":checked["previewId"],"operationId":"revision-commit"});
        assert_eq!(commit(&home, &commit_request).unwrap_err(), "city_install_revision_conflict");
        assert_eq!(preview(&home, &request).unwrap(), checked);
        let newer = preview(&home, &install_request(&build_id, &document, "newer-revision-preview")).unwrap();
        assert_eq!(newer["canInstall"], false);
        assert_eq!(newer["diagnostics"][0]["code"], "city_capability_missing:roads.graph");
        assert_eq!(table_count(&home, "city_game_installations"), 0);
        let db = database(&home).unwrap();
        let status: String = db.query_row("SELECT status FROM city_game_install_previews WHERE preview_id=?1", [checked["previewId"].as_str().unwrap()], |row| row.get(0)).unwrap();
        assert_eq!(status, "pending");
        let commit_receipts: u64 = db.query_row("SELECT COUNT(*) FROM city_game_install_receipts WHERE operation_id='revision-commit'", [], |row| row.get(0)).unwrap();
        assert_eq!(commit_receipts, 0);
        drop(db);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn installed_run_requires_a_compatible_layout_at_preparation_and_activation() {
        let home = std::env::temp_dir().join(crate::creator_store::new_id("city-install-layout-").unwrap());
        let build_id = write_build(&home, "community.install-test", "1.0.0");
        let city = create_install_city(&home, "Install City", "city-create");
        let city_id = city["cityId"].as_str().unwrap();
        let installed = install(&home, &build_id, &city, "install");
        let launch = json!({"cityId":city_id,"installationId":installed["installationId"],"expectedCityRevision":city["revision"],"entry":"main","presentation":"exclusive"});
        let now = now_ms();
        let prepared = crate::city_runtime::prepare_installed_run(&home, "city-instance", &launch, now).unwrap();
        database(&home).unwrap().execute("DELETE FROM creator_city_layouts_v2 WHERE city_id=?1", [city_id]).unwrap();
        assert_eq!(prepared.approve_for_test(Some(&["world.read", "roads.read"])).unwrap().activate("city-instance", now).unwrap_err(), "city_game_incompatible");
        assert_eq!(crate::city_runtime::prepare_installed_run(&home, "city-instance", &launch, now).err(), Some("city_game_incompatible"));
        assert_eq!(table_count(&home, "city_game_runs"), 0);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn installed_run_status_is_visible_but_bytes_require_authorization() {
        let home = std::env::temp_dir().join(format!("city-install-grant-{}", now_ms()));
        let build_id = write_build(&home, "community.grant-test", "1.0.0");
        let city = create_install_city(&home, "Grant City", "city-create");
        let city_id = city["cityId"].as_str().unwrap().to_string();
        let installed = install(&home, &build_id, &city, "grant");
        let now = now_ms();
        let prepared = crate::city_runtime::prepare_installed_run(&home, "city-instance",
            &json!({"cityId":city_id,"installationId":installed["installationId"],"expectedCityRevision":city["revision"],"entry":"main","presentation":"exclusive"}), now).unwrap();
        let mut activated = prepared.approve_for_test(Some(&["world.read", "roads.read"])).unwrap().activate("city-instance", now).unwrap();
        let run = activated.run().clone();
        assert!(run.get("grant").is_none());
        let run_id = run["runId"].as_str().unwrap();
        assert_eq!(activated.take_grant("other-instance", run_id, now).unwrap_err(), "game_run_mismatch");
        let grant = activated.take_grant("city-instance", run_id, now).unwrap();
        assert_eq!(activated.take_grant("city-instance", run_id, now).unwrap_err(), "game_run_authorization_required");
        assert_eq!(grant["installationId"], installed["installationId"]);
        assert_eq!(grant["runId"], run["runId"]);
        assert_eq!(grant["playerScope"], run["playerScope"]);
        assert_eq!(grant["grantedPermissions"], json!(["world.read", "roads.read"]));

        // F3：Run 状态轮询是运行期生命周期信令的 Host 半。
        let read = crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.game.run.read", &json!({"runId":run["runId"]})).unwrap();
        assert_eq!(read["status"], "active");
        assert_eq!(read["installationId"], installed["installationId"]);

        // Installation consent is not execution authorization.
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.game.run.bytes", &json!({"runId":run["runId"],"path":"game.js","offset":0})).unwrap_err(), "game_run_authorization_required");
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.game.run.bytes", &json!({"runId":run["runId"],"path":"asset:missing","offset":0})).unwrap_err(), "game_run_authorization_required");
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.game.run.bytes", &json!({"runId":run["runId"],"path":"../escape","offset":0})).unwrap_err(), "game_run_authorization_required");

        // 自由入口的 Run（无安装绑定）不在安装绑定的字节通道里。
        // active_slot 单槽：另一个 city_instance 才能同时持有一个 active Run。
        let free = crate::creator_projects::dispatch_city_runtime(&home, "city-instance-2", "city.game.run.start",
            &json!({"cityId":city_id,"gameId":"community.grant-test","buildId":build_id})).unwrap();
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance-2",
            "city.game.run.bytes", &json!({"runId":free["runId"],"path":"game.js","offset":0})).unwrap_err(), "game_run_authorization_required");

        // 停用安装翻转 Run 记录：轮询看到 stopped，字节通道失败关闭。
        let listed = list(&home, &json!({"cityId":city_id})).unwrap();
        deactivate(&home, &json!({"installationId":installed["installationId"],"cityId":city_id,"buildId":build_id,
            "action":"disable","expectedUpdatedAtMs":listed["installations"][0]["updatedAtMs"],"operationId":"disable-grant"})).unwrap();
        let after = crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.game.run.read", &json!({"runId":run["runId"]})).unwrap();
        assert_eq!(after["status"], "stopped");
        assert_eq!(activated.take_grant("city-instance", run_id, now).unwrap_err(), "game_run_cancelled");
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.game.run.bytes", &json!({"runId":run["runId"],"path":"game.js","offset":0})).unwrap_err(), "game_run_authorization_required");
        drop(activated);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn free_run_starts_only_accept_build_ids_that_seal_to_a_real_build() {
        let home = std::env::temp_dir().join(format!("city-install-freerun-{}", now_ms()));
        let build_id = write_build(&home, "community.freerun-test", "1.0.0");
        let run = crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.start",
            &json!({"cityId":"city-freerun","gameId":"community.freerun-test","buildId":build_id})).unwrap();
        let stored: String = database(&home).unwrap().query_row("SELECT build_id FROM city_game_runs WHERE run_id=?1",
            [run["runId"].as_str().unwrap()], |row| row.get(0)).unwrap();
        assert_eq!(stored, build_id);
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.start",
            &json!({"cityId":"city-freerun","gameId":"community.other-game","buildId":build_id})).unwrap_err(), "game_package_integrity_failed");
        let forged = format!("{:064}", 0xf);
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.start",
            &json!({"cityId":"city-freerun","gameId":"community.freerun-test","buildId":forged})).unwrap_err(), "game_package_integrity_failed");
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.start",
            &json!({"cityId":"city-freerun","gameId":"community.freerun-test","buildId":"not-a-build"})).unwrap_err(), "game_argument_invalid");
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn receipt_failure_rolls_back_installation_and_preview_status() {
        let home = std::env::temp_dir().join(format!("city-install-rollback-{}", now_ms()));
        let build_id = write_build(&home, "community.install-test", "1.0.0");
        let city = create_install_city(&home, "Install City", "city-create");
        let checked = preview(&home, &install_request(&build_id, &city, "rollback-preview")).unwrap();
        let db = database(&home).unwrap();
        db.execute_batch("CREATE TRIGGER reject_install_commit_receipt BEFORE INSERT ON city_game_install_receipts
            WHEN NEW.operation_id='rollback-commit' BEGIN SELECT RAISE(ABORT,'rejected'); END;").unwrap();
        drop(db);
        assert_eq!(commit(&home, &json!({"previewId":checked["previewId"],"operationId":"rollback-commit"})).unwrap_err(), "creator_store_unavailable");
        assert_eq!(table_count(&home, "city_game_installations"), 0);
        let db = database(&home).unwrap();
        let status: String = db.query_row("SELECT status FROM city_game_install_previews WHERE preview_id=?1", [checked["previewId"].as_str().unwrap()], |row| row.get(0)).unwrap();
        assert_eq!(status, "pending");
        drop(db);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn installation_list_preserves_status_revision_and_limit() {
        let home = std::env::temp_dir().join(format!("city-install-list-{}", now_ms()));
        let city = create_install_city(&home, "Install City", "city-create");
        let city_id = city["cityId"].as_str().unwrap();
        let revision = city["revision"].as_u64().unwrap();
        let db = database(&home).unwrap();
        for index in 0..105 {
            db.execute("INSERT INTO city_game_installations(installation_id,city_id,game_id,build_id,city_revision,status,installed_at_ms,updated_at_ms)
                VALUES (?1,?2,?3,?4,?5,'disabled',?6,?6)",
                params![format!("installation-{index}"),city_id,format!("community.game-{index}"),format!("build-{index}"),revision,index]).unwrap();
        }
        db.execute("UPDATE city_game_installations SET status='installed' WHERE game_id IN ('community.game-1','community.game-2')", []).unwrap();
        drop(db);
        let first = list(&home, &json!({"cityId":city_id,"limit":1})).unwrap();
        assert_eq!(first["installations"].as_array().unwrap().len(), 1);
        assert_eq!(first["installedCount"], 2);
        let bounded = list(&home, &json!({"limit":1000})).unwrap();
        assert_eq!(bounded["installations"].as_array().unwrap().len(), 100);
        let filtered = list(&home, &json!({"cityId":city_id,"gameId":"community.game-7"})).unwrap();
        assert_eq!(filtered["installations"].as_array().unwrap().len(), 1);
        assert_eq!(filtered["installations"][0]["cityRevision"], revision);
        assert_eq!(filtered["installations"][0]["status"], "disabled");
        assert_eq!(filtered["installedCount"], 0);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn unsupported_install_side_effects_fail_closed() {
        let home = std::env::temp_dir().join(format!("city-install-approval-{}", now_ms()));
        let build_id = write_build(&home, "community.install-test", "1.0.0");
        let city = create_install_city(&home, "Install City", "city-create");
        for (index, key) in ["runAfterInstall", "replaceCurrentView", "allowOfficialStoryWrites"].iter().enumerate() {
            let mut request = install_request(&build_id, &city, &format!("approval-preview-{index}"));
            request[*key] = json!(true);
            assert_eq!(preview(&home, &request).unwrap_err(), "preview_approval_required");
        }
        assert_eq!(table_count(&home, "city_game_install_previews"), 0);
        assert_eq!(table_count(&home, "city_game_install_receipts"), 0);
        assert_eq!(table_count(&home, "city_game_installations"), 0);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn schema_is_player_scoped_by_city_and_game() {
        let home = std::env::temp_dir().join(format!("city-install-schema-{}", now_ms()));
        let db = database(&home).unwrap();
        migrate(&db).unwrap();
        let columns: Vec<String> = db.prepare("PRAGMA table_info(city_game_installations)").unwrap()
            .query_map([], |row| row.get(1)).unwrap().collect::<Result<_,_>>().unwrap();
        assert!(columns.contains(&"city_id".to_string()));
        assert!(columns.contains(&"game_id".to_string()));
        assert!(columns.contains(&"build_id".to_string()));
        assert!(columns.contains(&"city_revision".to_string()));
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn requested_permissions_are_bounded_and_unambiguous() {
        assert_eq!(requested_permissions(&json!({"permissions":["world.read","storage.game"]})).unwrap(), vec!["world.read", "storage.game"]);
        for manifest in [json!({}), json!({"permissions":["world.read", "world.read"]}),
            json!({"permissions":["bad permission"]}), json!({"permissions":[1]}), json!({"permissions":vec!["world.read"; 65]})] {
            assert_eq!(requested_permissions(&manifest), Err("game_manifest_invalid"));
        }
    }

    #[test]
    fn old_schema_backfill_is_atomic_and_retryable() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE creator_cities(city_id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
            INSERT INTO creator_cities VALUES ('city',7);
            CREATE TABLE city_game_installations(installation_id TEXT PRIMARY KEY,city_id TEXT NOT NULL,game_id TEXT NOT NULL,build_id TEXT NOT NULL,status TEXT NOT NULL,installed_at_ms INTEGER NOT NULL,updated_at_ms INTEGER NOT NULL);
            INSERT INTO city_game_installations VALUES ('install','city','game','build','installed',1,1);
            CREATE TRIGGER fail_backfill BEFORE UPDATE ON city_game_installations BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
        assert_eq!(migrate(&db), Err("creator_store_unavailable"));
        assert!(!has_column(&db, "city_game_installations", "city_revision").unwrap());
        db.execute_batch("DROP TRIGGER fail_backfill").unwrap();
        migrate(&db).unwrap();
        migrate(&db).unwrap();
        let revision: u64 = db.query_row("SELECT city_revision FROM city_game_installations WHERE installation_id='install'", [], |row| row.get(0)).unwrap();
        assert_eq!(revision, 7);
    }

    #[test]
    fn concurrent_old_schema_migrations_keep_backfilled_revision() {
        let home = std::env::temp_dir().join(format!("city-install-migration-{}-{}", std::process::id(), now_ms()));
        std::fs::create_dir_all(&home).unwrap();
        let path = home.join("legacy.sqlite");
        let db = Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE creator_cities(city_id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
            INSERT INTO creator_cities VALUES ('city',7);
            CREATE TABLE city_game_installations(installation_id TEXT PRIMARY KEY,city_id TEXT NOT NULL,game_id TEXT NOT NULL,build_id TEXT NOT NULL,status TEXT NOT NULL,installed_at_ms INTEGER NOT NULL,updated_at_ms INTEGER NOT NULL);
            INSERT INTO city_game_installations VALUES ('install','city','game','build','installed',1,1);").unwrap();
        drop(db);
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let workers: Vec<_> = (0..2).map(|_| {
            let path = path.clone(); let barrier = barrier.clone();
            std::thread::spawn(move || {
                let db = Connection::open(path).unwrap();
                db.busy_timeout(std::time::Duration::from_secs(3)).unwrap();
                barrier.wait();
                migrate(&db)
            })
        }).collect();
        for worker in workers { assert_eq!(worker.join().unwrap(), Ok(())); }
        let db = Connection::open(&path).unwrap();
        let revision: u64 = db.query_row("SELECT city_revision FROM city_game_installations WHERE installation_id='install'", [], |row| row.get(0)).unwrap();
        assert_eq!(revision, 7);
        drop(db);
        std::fs::remove_dir_all(home).unwrap();
    }

    /// 把一条已安装预置行注入夹具（RUN-01b：钉住构建已在 CAS，模拟首启预置完成态）。
    fn seed_preset(home: &Path, game_id: &str, build_id: &str, content_digest: &str) {
        let db = database(home).unwrap();
        crate::preset_games::migrate(&db).unwrap();
        let now = now_ms();
        db.execute("INSERT INTO city_preset_games(game_id,build_id,content_digest,pinned_ref,status,installed_at_ms,updated_at_ms)
            VALUES (?1,?2,?3,'agent-city-games@test','installed',?4,?4)", params![game_id,build_id,content_digest,now]).unwrap();
    }

    /// T-P1：预置目录列出钉住构建与 manifest 展示字段；manifest 损坏降级为
    /// 不可安装；跨城安装状态正确反映。
    #[test]
    fn player_catalog_lists_presets_with_install_state_and_degrades_on_corrupt_manifest() {
        let home = std::env::temp_dir().join(format!("city-preset-catalog-{}", now_ms()));
        let build_id = write_build(&home, "community.preset-test", "1.0.0");
        let city = create_install_city(&home, "Preset City", "city-create");
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        seed_preset(&home, "community.preset-test", &build_id, "sha256:digest");
        let catalog = crate::preset_games::player_catalog(&home, &json!({})).unwrap();
        let row = &catalog["presets"][0];
        assert_eq!(row["gameId"], json!("community.preset-test"));
        assert_eq!(row["displayName"], json!("Install Test"));
        assert_eq!(row["buildId"], json!(build_id));
        assert_eq!(row["installable"], true);
        assert_eq!(row["reason"], Value::Null);
        assert_eq!(row["permissions"], json!(["world.read", "roads.read"]));
        assert_eq!(row["entries"][0]["id"], json!("main"));
        assert_eq!(row["cities"], json!([]));
        // 装进一座城后目录反映安装状态；cityId 过滤生效。
        let installed = install(&home, &build_id, &city, "preset");
        let catalog = crate::preset_games::player_catalog(&home, &json!({"cityId": city_id})).unwrap();
        assert_eq!(catalog["presets"][0]["cities"][0]["installationId"], json!(installed["installationId"]));
        assert_eq!(catalog["presets"][0]["cities"][0]["status"], json!("installed"));
        // manifest 损坏：降级为不可安装 + 完整性原因，不抛错。
        let manifest_path = home.join("code-games/builds").join(&build_id).join("manifest.json");
        std::fs::write(&manifest_path, b"{ broken").unwrap();
        let catalog = crate::preset_games::player_catalog(&home, &json!({})).unwrap();
        assert_eq!(catalog["presets"][0]["installable"], false);
        assert_eq!(catalog["presets"][0]["reason"], json!("game_package_integrity_failed"));
        // 键集与 limit 守卫。
        assert_eq!(crate::preset_games::player_catalog(&home, &json!({"limit": 51})).unwrap_err(), "game_argument_invalid");
        assert_eq!(crate::preset_games::player_catalog(&home, &json!({"cityId": 7})).unwrap_err(), "game_argument_invalid");
        std::fs::remove_dir_all(home).ok();
    }

    /// T-P2 + T-P3：install_preset 成功链与全部失败路径。
    #[test]
    fn install_preset_runs_the_existing_pipeline_and_fails_closed() {
        let home = std::env::temp_dir().join(format!("city-preset-install-{}", now_ms()));
        let build_id = write_build(&home, "community.preset-install", "1.0.0");
        let city = create_install_city(&home, "Preset Install City", "city-create");
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let revision = city["revision"].as_u64().unwrap();
        seed_preset(&home, "community.preset-install", &build_id, "sha256:digest");
        let request = |operation: &str| json!({"gameId":"community.preset-install","cityId":city_id,
            "expectedCityRevision":revision,"operationId":operation});
        // 未预置 gameId：fail-closed。
        let missing = json!({"gameId":"community.none","cityId":city_id,"expectedCityRevision":revision,"operationId":"missing"});
        assert_eq!(install_preset(&home, &missing).unwrap_err(), "city_game_preset_not_found");
        // 成功链：安装行落库、返回形状、幂等回执。
        let installed = install_preset(&home, &request("preset-op")).unwrap();
        assert_eq!(installed["status"], json!("installed"));
        assert_eq!(installed["gameId"], json!("community.preset-install"));
        assert_eq!(installed["buildId"], json!(build_id));
        assert_eq!(installed["cityRevision"], json!(revision));
        let replay = install_preset(&home, &request("preset-op")).unwrap();
        assert_eq!(replay, installed);
        let db = database(&home).unwrap();
        let count: u64 = db.query_row("SELECT COUNT(*) FROM city_game_installations WHERE city_id=?1", [&city_id], |row| row.get(0)).unwrap();
        assert_eq!(count, 1);
        // 已装同 gameId：既有 city_install_existing_game 原样返回（更新走 Studio）。
        assert_eq!(install_preset(&home, &request("again-op")).unwrap_err(), "city_install_existing_game");
        // 修订过期：既有冲突码。
        let stale = json!({"gameId":"community.preset-install","cityId":city_id,
            "expectedCityRevision":revision + 1,"operationId":"stale-op"});
        assert_eq!(install_preset(&home, &stale).unwrap_err(), "city_install_revision_conflict");
        // 能力缺失：返回 canInstall=false 的预览结果，不落安装行。
        let home_b = std::env::temp_dir().join(format!("city-preset-incompat-{}", now_ms()));
        let build_b = write_build(&home_b, "community.preset-incompat", "1.0.0");
        let city_b = create_install_city(&home_b, "Preset Incompat City", "city-create");
        seed_preset(&home_b, "community.preset-incompat", &build_b, "sha256:digest");
        database(&home_b).unwrap().execute("DELETE FROM creator_city_layouts_v2 WHERE city_id=?1", [city_b["cityId"].as_str().unwrap()]).unwrap();
        let blocked = install_preset(&home_b, &json!({"gameId":"community.preset-incompat",
            "cityId":city_b["cityId"],"expectedCityRevision":city_b["revision"],"operationId":"blocked-op"})).unwrap();
        assert_eq!(blocked["canInstall"], json!(false));
        let count_b: u64 = database(&home_b).unwrap().query_row("SELECT COUNT(*) FROM city_game_installations", [], |row| row.get(0)).unwrap();
        assert_eq!(count_b, 0);
        std::fs::remove_dir_all(home).ok();
        std::fs::remove_dir_all(home_b).ok();
    }

    /// F29：停用后再走玩家面 install.preset，应重新启用同一 installationId。
    #[test]
    fn install_preset_re_enables_a_disabled_installation() {
        let home = std::env::temp_dir().join(format!("city-preset-reenable-{}", now_ms()));
        let build_id = write_build(&home, "community.preset-reenable", "1.0.0");
        let city = create_install_city(&home, "Reenable City", "city-create");
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let revision = city["revision"].as_u64().unwrap();
        seed_preset(&home, "community.preset-reenable", &build_id, "sha256:digest");
        let installed = install_preset(&home, &json!({"gameId":"community.preset-reenable","cityId":city_id,
            "expectedCityRevision":revision,"operationId":"first-install"})).unwrap();
        let installation_id = installed["installationId"].as_str().unwrap().to_owned();
        let listed = list(&home, &json!({"cityId":city_id})).unwrap();
        deactivate(&home, &json!({"installationId":installation_id,"cityId":city_id,"buildId":build_id,
            "action":"disable","expectedUpdatedAtMs":listed["installations"][0]["updatedAtMs"],
            "operationId":"disable-for-reenable"})).unwrap();
        let status: String = database(&home).unwrap().query_row(
            "SELECT status FROM city_game_installations WHERE installation_id=?1", [&installation_id], |row| row.get(0)).unwrap();
        assert_eq!(status, "disabled");
        assert!(player_list(&home, &json!({"cityId":city_id})).unwrap()["installations"].as_array().unwrap().is_empty());
        let previewed = preview(&home, &install_request(&build_id, &city, "reenable-preview")).unwrap();
        assert_eq!(previewed["requiresUpdateConfirmation"], false);
        assert_eq!(previewed["existingStatus"], "disabled");
        let reenabled = install_preset(&home, &json!({"gameId":"community.preset-reenable","cityId":city_id,
            "expectedCityRevision":revision,"operationId":"reenable-install"})).unwrap();
        assert_eq!(reenabled["status"], "installed");
        assert_eq!(reenabled["installationId"], installation_id);
        let player = player_list(&home, &json!({"cityId":city_id})).unwrap();
        assert_eq!(player["installations"].as_array().unwrap().len(), 1);
        assert_eq!(player["installations"][0]["installationId"], installation_id);
        // 已重新启用后再次安装仍冲突。
        assert_eq!(install_preset(&home, &json!({"gameId":"community.preset-reenable","cityId":city_id,
            "expectedCityRevision":revision,"operationId":"again"})).unwrap_err(), "city_install_existing_game");
        std::fs::remove_dir_all(home).ok();
    }

    /// T-P3b：城市列表玩家面——只读元数据、归档态、limit 守卫。
    #[test]
    fn player_city_list_reports_read_only_metadata() {
        let home = std::env::temp_dir().join(format!("city-preset-cities-{}", now_ms()));
        let city = create_install_city(&home, "Catalog City", "city-create");
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let listed = player_city_list(&home, &json!({})).unwrap();
        assert_eq!(listed["cities"][0]["cityId"], json!(city_id));
        assert_eq!(listed["cities"][0]["name"], json!("Catalog City"));
        assert_eq!(listed["cities"][0]["archived"], json!(false));
        assert_eq!(player_city_list(&home, &json!({"limit": 0})).unwrap_err(), "game_argument_invalid");
        std::fs::remove_dir_all(home).ok();
    }

    // ---- P1-c：安装/运行生命周期（审查补测）。全部走真实 SQLite 与密封构建。----

    fn lifecycle_home(tag: &str) -> (std::path::PathBuf, String, Value) {
        let home = std::env::temp_dir().join(format!("city-lifecycle-{tag}-{}-{}", std::process::id(), now_ms()));
        let build_id = write_build(&home, "community.lifecycle", "1.0.0");
        let city = create_install_city(&home, "Lifecycle City", "city-create");
        seed_preset(&home, "community.lifecycle", &build_id, "sha256:digest");
        (home, build_id, city)
    }

    fn preset_install(home: &Path, city: &Value, operation: &str) -> Result<Value, &'static str> {
        install_preset(home, &json!({"gameId":"community.lifecycle","cityId":city["cityId"],
            "expectedCityRevision":city["revision"],"operationId":operation}))
    }

    fn current_row(home: &Path, city: &Value) -> Value {
        list(home, &json!({"cityId":city["cityId"]})).unwrap()["installations"][0].clone()
    }

    fn deactivate_row(home: &Path, row: &Value, action: &str, operation: &str) -> Result<Value, &'static str> {
        deactivate(home, &json!({"installationId":row["installationId"],"cityId":row["cityId"],"buildId":row["buildId"],
            "action":action,"expectedUpdatedAtMs":row["updatedAtMs"],"operationId":operation}))
    }

    fn start_installed(home: &Path, city: &Value, installation_id: &Value) -> crate::city_runtime::ActivatedInstalledRun {
        let now = now_ms();
        crate::city_runtime::prepare_installed_run(home, "city-instance",
            &json!({"cityId":city["cityId"],"installationId":installation_id,"expectedCityRevision":city["revision"],
                "entry":"main","presentation":"exclusive"}), now).unwrap()
            .approve_for_test(Some(&["world.read", "roads.read"])).unwrap()
            .activate("city-instance", now).unwrap()
    }

    fn run_status(home: &Path, run_id: &str) -> String {
        crate::creator_projects::dispatch_city_runtime(home, "city-instance", "city.game.run.read", &json!({"runId":run_id}))
            .unwrap()["status"].as_str().unwrap().to_owned()
    }

    #[test]
    fn lifecycle_uninstall_then_reinstall_is_launchable_again() {
        let (home, _build, city) = lifecycle_home("reinstall");
        let first = preset_install(&home, &city, "install-1").unwrap();
        assert_eq!(first["status"], "installed");
        deactivate_row(&home, &current_row(&home, &city), "uninstall", "uninstall-1").unwrap();
        assert!(player_list(&home, &json!({"cityId":city["cityId"]})).unwrap()["installations"].as_array().unwrap().is_empty());
        let again = preset_install(&home, &city, "install-2").unwrap();
        assert_eq!(again["status"], "installed", "reinstall after uninstall must succeed: {again}");
        let player = player_list(&home, &json!({"cityId":city["cityId"]})).unwrap();
        let rows = player["installations"].as_array().unwrap();
        assert_eq!(rows.len(), 1, "exactly one live installation after reinstall");
        assert_eq!(rows[0]["launchable"], json!(true));
        let mut run = start_installed(&home, &city, &rows[0]["installationId"]);
        let run_id = run.run()["runId"].as_str().unwrap().to_owned();
        assert_eq!(run_status(&home, &run_id), "active");
        run.take_grant("city-instance", &run_id, now_ms()).unwrap();
        drop(run);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn lifecycle_disable_or_uninstall_while_running_stops_the_run_and_revokes_its_grant() {
        for action in ["disable", "uninstall"] {
            let (home, _build, city) = lifecycle_home(action);
            let installed = preset_install(&home, &city, "install").unwrap();
            let mut run = start_installed(&home, &city, &installed["installationId"]);
            let run_id = run.run()["runId"].as_str().unwrap().to_owned();
            assert_eq!(run_status(&home, &run_id), "active");
            deactivate_row(&home, &current_row(&home, &city), action, &format!("{action}-running")).unwrap();
            assert_eq!(run_status(&home, &run_id), "stopped", "{action} must stop the active run");
            assert_eq!(run.take_grant("city-instance", &run_id, now_ms()).unwrap_err(), "game_run_cancelled", "{action}");
            assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.bytes",
                &json!({"runId":run_id,"path":"game.js","offset":0})).unwrap_err(), "game_run_authorization_required");
            let active: u64 = database(&home).unwrap().query_row(
                "SELECT COUNT(*) FROM city_game_runs WHERE active_slot IS NOT NULL", [], |row| row.get(0)).unwrap();
            assert_eq!(active, 0, "{action} leaves no active slot");
            drop(run);
            std::fs::remove_dir_all(home).ok();
        }
    }

    /// Studio 与 City 货架拿着同一 updatedAtMs 并发改：先到者生效，后到者得到
    /// city_game_installation_changed，状态不被覆盖；同一 operationId 重放幂等。
    #[test]
    fn lifecycle_concurrent_studio_and_city_changes_do_not_overwrite_each_other() {
        let (home, _build, city) = lifecycle_home("concurrent");
        preset_install(&home, &city, "install").unwrap();
        let seen_by_studio = current_row(&home, &city);
        let seen_by_city = seen_by_studio.clone();
        let city_result = deactivate_row(&home, &seen_by_city, "disable", "city-shelf-disable").unwrap();
        assert_eq!(city_result["status"], "disabled");
        assert_eq!(deactivate_row(&home, &seen_by_studio, "uninstall", "studio-uninstall").unwrap_err(), "city_game_installation_changed");
        assert_eq!(current_row(&home, &city)["status"], "disabled", "the stale Studio write must not land");
        // 重放 City 的同一操作：返回原回执，不再变更。
        assert_eq!(deactivate_row(&home, &seen_by_city, "disable", "city-shelf-disable").unwrap(), city_result);
        // 真正的并发：先重新启用（installed），两个线程同时对同一版本提交会改状态的操作，恰好一个成功。
        // （对已 disabled 的行再 disable 是幂等 no-op，不改 updatedAtMs，不算冲突。）
        preset_install(&home, &city, "reenable-for-race").unwrap();
        let fresh = current_row(&home, &city);
        assert_eq!(fresh["status"], "installed");
        let handles: Vec<_> = ["uninstall", "disable"].into_iter().enumerate().map(|(index, action)| {
            let home = home.clone();
            let row = fresh.clone();
            std::thread::spawn(move || deactivate_row(&home, &row, action, &format!("race-{index}")))
        }).collect();
        let results: Vec<_> = handles.into_iter().map(|handle| handle.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1, "exactly one concurrent writer wins: {results:?}");
        assert!(results.iter().filter_map(|result| result.as_ref().err()).all(|code| *code == "city_game_installation_changed"
            || *code == "city_game_installation_not_found" || *code == "creator_store_unavailable"), "{results:?}");
        std::fs::remove_dir_all(home).ok();
    }

    /// 旧 Run 授权失效：停用前已准备/已激活的 Run，重装后不得复活；
    /// 停用前准备、停用后才激活的启动也必须失败关闭。
    #[test]
    fn lifecycle_stale_run_authorization_never_survives_deactivate_and_reinstall() {
        let (home, _build, city) = lifecycle_home("stale");
        let installed = preset_install(&home, &city, "install").unwrap();
        let mut old_run = start_installed(&home, &city, &installed["installationId"]);
        let old_run_id = old_run.run()["runId"].as_str().unwrap().to_owned();
        old_run.take_grant("city-instance", &old_run_id, now_ms()).unwrap();
        deactivate_row(&home, &current_row(&home, &city), "disable", "disable").unwrap();
        // 一个在停用前准备好的启动（确认框还开着），停用后再激活。
        drop(old_run);
        preset_install(&home, &city, "reenable").unwrap();
        let now = now_ms();
        let pending = crate::city_runtime::prepare_installed_run(&home, "city-instance",
            &json!({"cityId":city["cityId"],"installationId":installed["installationId"],"expectedCityRevision":city["revision"],
                "entry":"main","presentation":"exclusive"}), now).unwrap()
            .approve_for_test(Some(&["world.read", "roads.read"])).unwrap();
        deactivate_row(&home, &current_row(&home, &city), "disable", "disable-again").unwrap();
        assert!(pending.activate("city-instance", now_ms()).is_err(), "a launch approved before disable must not activate after it");
        preset_install(&home, &city, "reenable-2").unwrap();
        assert_eq!(run_status(&home, &old_run_id), "stopped", "reinstall does not resurrect the old run");
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.bytes",
            &json!({"runId":old_run_id,"path":"game.js","offset":0})).unwrap_err(), "game_run_authorization_required");
        std::fs::remove_dir_all(home).ok();
    }
}
