//! W03 City scene candidate + atomic commit core.
//!
//! `ReviewedScene` stays private: only this module can construct it, and only after a
//! short-lived candidate, a renderer receipt bound to that candidate's exact digest and
//! the caller's explicit confirmation have all been checked. The route handlers in
//! `creator_projects.rs` never accept a raw scene + "commit" claim from a caller.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use crate::creator_store::{canonical_json, database, digest, new_id, now_ms, valid_id};

const MAX_SCENE_BYTES: usize = 1024 * 1024;
const MAX_SAFE_REVISION: u64 = 9_007_199_254_740_991;
// Keep the Host's early budget aligned with CREATOR_LIMITS_V1 and Scene V2.
const MAX_SCENE_OPERATIONS: usize = 128;
const MAX_SCENE_OPERATION_BYTES: usize = 256 * 1024;
const MAX_SCENE_CANDIDATES: usize = 64;
// Give a human time to inspect the scene without making candidates permanent.
const SCENE_CANDIDATE_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_RECEIPT_ENTITY_IDS: usize = 10_000;

// Deliberately private: routes cannot turn a raw client scene + "commit" claim
// into review proof. `commit_city_scene` constructs it only after candidate,
// receipt and asset-grant checks; tests construct it directly.
#[derive(Clone)]
struct ReviewedScene {
    reviewed_actor: String,
    city_id: String,
    candidate_id: String,
    candidate_revision: u64,
    base_revision: u64,
    scene_digest: String,
    scene: Value,
}

/// Resolve one immutable City revision. Missing overlay is the legacy empty
/// world; malformed or no-longer-resolvable overlays fail closed. This helper
/// does not grant access to a caller and is not registered as a host route.
fn read_scene_overlay(home: &Path, city_id: &str, city_revision: u64) -> Result<Option<Value>, &'static str> {
    if !valid_id(city_id) || city_revision > MAX_SAFE_REVISION { return Err("city_scene_identity_invalid"); }
    let document = crate::creator_cities::read_city_revision(home, city_id, city_revision)?;
    let Some(overlay) = document.get("sceneOverlay") else { return Ok(None); };
    let raw = overlay.as_object().ok_or("city_scene_invalid")?;
    if raw.len() != 3 || overlay["schemaVersion"] != 1 || !raw.contains_key("scene") || !raw.contains_key("sceneDigest") {
        return Err("city_scene_invalid");
    }
    let scene = &overlay["scene"];
    if serde_json::to_vec(scene).map_err(|_| "city_scene_invalid")?.len() > MAX_SCENE_BYTES {
        return Err("city_scene_budget_exceeded");
    }
    let checked = crate::embedded_city_sdk::invoke("scene.v2.validate", &json!({"raw":scene}))?;
    if checked["ok"] != true || checked["sceneDigest"].as_str() != overlay["sceneDigest"].as_str() {
        return Err("city_scene_invalid");
    }
    Ok(Some(json!({"schemaVersion":1,"sceneDigest":checked["sceneDigest"],"scene":checked["value"]})))
}

#[cfg(test)]
fn commit_reviewed_scene(home: &Path, actor: &str, operation_id: &str, proof: &ReviewedScene) -> Result<Value, &'static str> {
    commit_reviewed_scene_with(home, actor, operation_id, proof, None)
}

fn commit_reviewed_scene_with(home: &Path, actor: &str, operation_id: &str, proof: &ReviewedScene,
    receipt: Option<&Value>) -> Result<Value, &'static str> {
    if !valid_id(actor) || !valid_id(operation_id) || !valid_id(&proof.city_id) || !valid_id(&proof.candidate_id)
        || proof.base_revision >= MAX_SAFE_REVISION || proof.candidate_revision > MAX_SAFE_REVISION {
        return Err("city_scene_identity_invalid");
    }
    // The proof actor must match the authenticated Host principal. An idempotency
    // key is not an authorization grant.
    if proof.reviewed_actor != actor { return Err("permission_denied"); }
    // Receipt evidence is part of the idempotency key: replaying the same operationId
    // with a different receipt is a conflict, not a free pass to swap evidence.
    let receipt_digest = match receipt {
        Some(value) => Some(digest(&canonical_json(value).map_err(|_| "city_scene_receipt_invalid")?)),
        None => None,
    };
    let request_hash = digest(&canonical_json(&json!({"kind":"city.scene.commit.v1","cityId":proof.city_id,
        "candidateId":proof.candidate_id,"candidateRevision":proof.candidate_revision,"baseRevision":proof.base_revision,
        "sceneDigest":proof.scene_digest,"receiptDigest":receipt_digest})).map_err(|_| "city_scene_invalid")?);
    let mut db = database(home)?;
    // A replay remains stable even if an asset catalog was updated after the
    // commit. Recheck under the write lock below to handle racing first calls.
    let previous: Option<(String, String)> = db.query_row("SELECT operation_hash,result_json FROM creator_city_operations WHERE actor_id=?1 AND operation_id=?2",
        params![actor,operation_id], |row| Ok((row.get(0)?,row.get(1)?))).optional().map_err(|_| "creator_store_unavailable")?;
    if let Some((hash, raw)) = previous {
        if hash != request_hash { return Err("operation_id_conflict"); }
        return serde_json::from_str(&raw).map_err(|_| "creator_store_corrupt");
    }
    let bytes = serde_json::to_vec(&proof.scene).map_err(|_| "city_scene_invalid")?;
    if bytes.len() > MAX_SCENE_BYTES { return Err("city_scene_budget_exceeded"); }
    // The embedded SDK checks structure, graph, official factory and animation
    // pins; the project-scoped GLB grant must be verified before review proof.
    let checked = crate::embedded_city_sdk::invoke("scene.v2.validate", &json!({"raw":proof.scene}))?;
    if checked["ok"] != true || checked["sceneDigest"].as_str() != Some(&proof.scene_digest) {
        return Err("city_scene_invalid");
    }
    let scene = checked.get("value").ok_or("city_scene_invalid")?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    let previous: Option<(String, String)> = tx.query_row("SELECT operation_hash,result_json FROM creator_city_operations WHERE actor_id=?1 AND operation_id=?2",
        params![actor,operation_id], |row| Ok((row.get(0)?,row.get(1)?))).optional().map_err(|_| "creator_store_unavailable")?;
    if let Some((hash, raw)) = previous {
        if hash != request_hash { return Err("operation_id_conflict"); }
        return serde_json::from_str(&raw).map_err(|_| "creator_store_corrupt");
    }
    let archived: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM creator_city_archives WHERE city_id=?1)",
        [&proof.city_id], |row| row.get(0)).map_err(|_| "creator_store_unavailable")?;
    if archived { return Err("creator_city_already_archived"); }
    let (current, raw): (u64, String) = tx.query_row("SELECT revision,document_json FROM creator_cities WHERE city_id=?1", [&proof.city_id],
        |row| Ok((row.get(0)?,row.get(1)?))).optional().map_err(|_| "creator_store_unavailable")?.ok_or("creator_city_not_found")?;
    if current != proof.base_revision { return Err("revision_conflict"); }
    let mut document: Value = serde_json::from_str(&raw).map_err(|_| "creator_store_corrupt")?;
    if document["cityId"].as_str() != Some(&proof.city_id) || document["revision"].as_u64() != Some(current) { return Err("creator_store_corrupt"); }
    let next = current + 1;
    document["revision"] = json!(next);
    document["sceneOverlay"] = json!({"schemaVersion":1,"sceneDigest":proof.scene_digest,"scene":scene});
    let serialized = canonical_json(&document).map_err(|_| "city_scene_invalid")?;
    let now = now_ms();
    tx.execute("INSERT OR IGNORE INTO creator_city_revisions(city_id,revision,document_json,created_at_ms) SELECT city_id,revision,document_json,updated_at_ms FROM creator_cities WHERE city_id=?1 AND revision=?2",
        params![proof.city_id,current]).map_err(|_| "creator_store_unavailable")?;
    let retained: String = tx.query_row("SELECT document_json FROM creator_city_revisions WHERE city_id=?1 AND revision=?2",
        params![proof.city_id,current], |row| row.get(0)).map_err(|_| "creator_store_unavailable")?;
    if retained != raw { return Err("creator_store_corrupt"); }
    let count = tx.execute("UPDATE creator_cities SET revision=?2,document_json=?3,updated_at_ms=?4 WHERE city_id=?1 AND revision=?5",
        params![proof.city_id,next,serialized,now,current]).map_err(|_| "creator_store_unavailable")?;
    if count != 1 { return Err("revision_conflict"); }
    tx.execute("INSERT INTO creator_city_revisions(city_id,revision,document_json,created_at_ms) VALUES(?1,?2,?3,?4)",
        params![proof.city_id,next,serialized,now]).map_err(|_| "creator_store_unavailable")?;
    let mut result = json!({"cityId":proof.city_id,"revision":next,"sceneDigest":proof.scene_digest,
        "runtimeStatus": if receipt.is_some() { "rendered" } else { "not_loaded" }});
    if let Some(receipt) = receipt {
        result["receipt"] = receipt.clone();
    }
    let result_json = canonical_json(&result).map_err(|_| "city_scene_invalid")?;
    tx.execute("INSERT INTO creator_city_operations(actor_id,operation_id,operation_hash,city_id,result_json,created_at_ms) VALUES(?1,?2,?3,?4,?5,?6)",
        params![actor,operation_id,request_hash,proof.city_id,result_json,now]).map_err(|_| "creator_store_unavailable")?;
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    Ok(result)
}


#[derive(Clone)]
struct CitySceneCandidate {
    home: PathBuf,
    owner: String,
    instance: String,
    city_id: String,
    candidate_id: String,
    preview_id: String,
    base_revision: u64,
    candidate_revision: u64,
    scene_digest: String,
    scene: Value,
    created: Instant,
}

fn candidates() -> &'static Mutex<HashMap<String, CitySceneCandidate>> {
    static CANDIDATES: OnceLock<Mutex<HashMap<String, CitySceneCandidate>>> = OnceLock::new();
    CANDIDATES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn sweep_candidates(candidates: &mut HashMap<String, CitySceneCandidate>) {
    candidates.retain(|_, candidate| candidate.created.elapsed() <= SCENE_CANDIDATE_TTL);
}

fn empty_scene() -> Value {
    json!({"schemaVersion":2,"objects":[],"paths":[]})
}

fn valid_scene_digest(value: &str) -> bool {
    value.len() == 71 && value.starts_with("sha256:") && value["sha256:".len()..].bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn read_committed_scene(home: &Path, city_id: &str, revision: u64) -> Result<Value, &'static str> {
    match read_scene_overlay(home, city_id, revision)? {
        Some(overlay) => overlay.get("scene").cloned().ok_or("city_scene_invalid"),
        None => Ok(empty_scene()),
    }
}

fn apply_scene_operations(base: &Value, operations: &Value) -> Result<(Value, String), &'static str> {
    let result = crate::embedded_city_sdk::invoke("scene.v2.apply", &json!({"scene": base, "operations": operations}))
        .map_err(|_| "city_scene_validation_unavailable")?;
    if result.get("ok") != Some(&Value::Bool(true)) {
        return Err("city_scene_invalid");
    }
    let scene = result.get("value").cloned().ok_or("city_scene_invalid")?;
    if canonical_json(&scene).map_err(|_| "city_scene_invalid")?.len() > MAX_SCENE_BYTES {
        return Err("city_scene_budget_exceeded");
    }
    let scene_digest = result.get("sceneDigest").and_then(Value::as_str)
        .filter(|digest| valid_scene_digest(digest)).ok_or("city_scene_invalid")?.to_owned();
    Ok((scene, scene_digest))
}

fn scene_object_map(scene: &Value) -> Result<std::collections::BTreeMap<String, Value>, &'static str> {
    let objects = scene.get("objects").and_then(Value::as_array).ok_or("city_scene_invalid")?;
    let mut map = std::collections::BTreeMap::new();
    for object in objects {
        let id = object.get("id").and_then(Value::as_str).ok_or("city_scene_invalid")?;
        map.insert(id.to_owned(), object.clone());
    }
    Ok(map)
}

fn scene_path_map(scene: &Value) -> Result<std::collections::BTreeMap<String, Value>, &'static str> {
    let paths = scene.get("paths").and_then(Value::as_array).ok_or("city_scene_invalid")?;
    let mut map = std::collections::BTreeMap::new();
    for path in paths {
        let id = path.get("id").and_then(Value::as_str).ok_or("city_scene_invalid")?;
        map.insert(id.to_owned(), path.clone());
    }
    Ok(map)
}

fn scene_diff(before: &Value, after: &Value) -> Result<Value, &'static str> {
    let before_objects = scene_object_map(before)?;
    let after_objects = scene_object_map(after)?;
    let before_paths = scene_path_map(before)?;
    let after_paths = scene_path_map(after)?;
    let mut added = 0usize;
    let mut removed = 0usize;
    let mut updated = 0usize;
    let mut changed_objects = Vec::new();
    for (id, object) in &after_objects {
        match before_objects.get(id) {
            None => { added += 1; changed_objects.push(json!({"id":id,"action":"added"})); }
            Some(previous) => {
                if canonical_json(previous).map_err(|_| "city_scene_invalid")? != canonical_json(object).map_err(|_| "city_scene_invalid")? {
                    updated += 1;
                    changed_objects.push(json!({"id":id,"action":"updated"}));
                }
            }
        }
    }
    for id in before_objects.keys() {
        if !after_objects.contains_key(id) {
            removed += 1;
            changed_objects.push(json!({"id":id,"action":"removed"}));
        }
    }
    let mut paths_added = 0usize;
    let mut paths_removed = 0usize;
    let mut paths_updated = 0usize;
    for (id, path) in &after_paths {
        match before_paths.get(id) {
            None => paths_added += 1,
            Some(previous) => if canonical_json(previous).map_err(|_| "city_scene_invalid")? != canonical_json(path).map_err(|_| "city_scene_invalid")? {
                paths_updated += 1;
            },
        }
    }
    for id in before_paths.keys() {
        if !after_paths.contains_key(id) { paths_removed += 1; }
    }
    changed_objects.sort_by(|left, right| left["id"].as_str().cmp(&right["id"].as_str()));
    changed_objects.truncate(256);
    Ok(json!({
        "objects": {"added": added, "updated": updated, "removed": removed},
        "paths": {"added": paths_added, "updated": paths_updated, "removed": paths_removed},
        "changedObjects": changed_objects,
    }))
}

type WorldAssetGrant = (String, String, Value, std::collections::BTreeMap<String, Vec<u8>>);

/// Resolve the City's pinned world package into a trusted asset catalog. Model
/// refs in the overlay may only point at this package; factory refs are pinned
/// against the official catalog by the embedded SDK.
fn world_asset_grant(home: &Path, city_id: &str) -> Result<Option<WorldAssetGrant>, &'static str> {
    let reference = crate::creator_cities::read_world_package_ref(home, city_id)?;
    let Some(package) = reference.get("worldPackage").and_then(Value::as_object) else { return Ok(None); };
    let package_id = package.get("packageId").and_then(Value::as_str).ok_or("creator_store_corrupt")?;
    let version = package.get("version").and_then(Value::as_str).ok_or("creator_store_corrupt")?;
    let content_digest = package.get("contentDigest").and_then(Value::as_str).ok_or("creator_store_corrupt")?;
    let checked = crate::creator_content_install::read_installed_world(home, package_id, version)
        .map_err(|_| "city_scene_asset_grant_unavailable")?;
    if checked.manifest.get("contentDigest").and_then(Value::as_str) != Some(content_digest) {
        return Err("city_scene_asset_grant_unavailable");
    }
    let assets_path = checked.manifest.get("entry").and_then(|entry| entry.get("assets"))
        .and_then(Value::as_str).ok_or("content_store_corrupt")?;
    let raw = checked.files.get(assets_path).ok_or("content_store_corrupt")?;
    let catalog: Value = serde_json::from_slice(raw).map_err(|_| "content_store_corrupt")?;
    Ok(Some((package_id.to_owned(), version.to_owned(), catalog, checked.files)))
}

fn validate_scene_assets_with_grant(scene: &Value, grant: Option<&WorldAssetGrant>) -> Result<(), &'static str> {
    for object in scene.get("objects").and_then(Value::as_array).into_iter().flatten() {
        if object.get("kind").and_then(Value::as_str) != Some("model") { continue; }
        let asset = object.get("asset").ok_or("city_scene_invalid")?;
        match asset.get("kind").and_then(Value::as_str) {
            Some("factory") => {}
            Some("model") => {
                let (package_id, version, catalog, files) = grant.ok_or("city_scene_asset_grant_required")?;
                let reference = asset.get("ref").and_then(Value::as_object).ok_or("city_scene_asset_grant_required")?;
                let package = reference.get("package").and_then(Value::as_object).ok_or("city_scene_asset_grant_required")?;
                if package.get("kind").and_then(Value::as_str) != Some("city-world")
                    || package.get("id").and_then(Value::as_str) != Some(package_id.as_str())
                    || package.get("version").and_then(Value::as_str) != Some(version.as_str()) {
                    return Err("city_scene_asset_grant_required");
                }
                let asset_id = reference.get("assetId").and_then(Value::as_str).ok_or("city_scene_asset_grant_required")?;
                let digest = reference.get("digest").and_then(Value::as_str).ok_or("city_scene_asset_grant_required")?;
                let entries = catalog.get("entries").and_then(Value::as_array).ok_or("content_store_corrupt")?;
                let entry = entries.iter().find(|entry| entry.get("assetId").and_then(Value::as_str) == Some(asset_id)
                    && entry.get("sha256").and_then(Value::as_str) == Some(digest)).ok_or("city_scene_asset_grant_required")?;
                let relative_path = entry.get("relativePath").and_then(Value::as_str).ok_or("content_store_corrupt")?;
                let expected_length = entry.get("byteLength").and_then(Value::as_u64).ok_or("content_store_corrupt")?;
                let bytes = files.get(relative_path).ok_or("city_scene_asset_grant_required")?;
                if bytes.len() as u64 != expected_length { return Err("city_scene_asset_grant_unavailable"); }
            }
            _ => return Err("city_scene_asset_grant_required"),
        }
    }
    Ok(())
}

fn validate_city_scene_assets(home: &Path, city_id: &str, scene: &Value) -> Result<(), &'static str> {
    let needs_model = scene.get("objects").and_then(Value::as_array).into_iter().flatten().any(|object|
        object.get("kind").and_then(Value::as_str) == Some("model")
            && object.get("asset").and_then(|asset| asset.get("kind")).and_then(Value::as_str) == Some("model"));
    let grant = if needs_model { world_asset_grant(home, city_id)? } else { None };
    validate_scene_assets_with_grant(scene, grant.as_ref())
}

fn validate_scene_receipt(receipt: &Value, candidate: &CitySceneCandidate) -> Result<(), &'static str> {
    let receipt = receipt.as_object().ok_or("city_scene_receipt_invalid")?;
    let allowed = ["cityId", "previewId", "candidateId", "baseRevision", "candidateRevision", "sceneDigest",
        "generation", "frameId", "status", "renderedEntityIds", "errors"];
    if receipt.keys().any(|key| !allowed.contains(&key.as_str())) { return Err("city_scene_receipt_invalid"); }
    if receipt.get("cityId").and_then(Value::as_str) != Some(candidate.city_id.as_str())
        || receipt.get("previewId").and_then(Value::as_str) != Some(candidate.preview_id.as_str())
        || receipt.get("candidateId").and_then(Value::as_str) != Some(candidate.candidate_id.as_str())
        || receipt.get("baseRevision").and_then(Value::as_u64) != Some(candidate.base_revision)
        || receipt.get("candidateRevision").and_then(Value::as_u64) != Some(candidate.candidate_revision)
        || receipt.get("sceneDigest").and_then(Value::as_str) != Some(candidate.scene_digest.as_str()) {
        return Err("city_scene_receipt_mismatch");
    }
    if receipt.get("status").and_then(Value::as_str) != Some("rendered") {
        return Err("city_scene_receipt_invalid");
    }
    if receipt.get("generation").and_then(Value::as_u64).filter(|value| *value > 0).is_none()
        || receipt.get("frameId").and_then(Value::as_u64).filter(|value| *value > 0).is_none() {
        return Err("city_scene_receipt_invalid");
    }
    let errors = receipt.get("errors").and_then(Value::as_array).ok_or("city_scene_receipt_invalid")?;
    if !errors.is_empty() { return Err("city_scene_receipt_errors"); }
    if let Some(ids) = receipt.get("renderedEntityIds") {
        let ids = ids.as_array().filter(|ids| ids.len() <= MAX_RECEIPT_ENTITY_IDS).ok_or("city_scene_receipt_invalid")?;
        if ids.iter().any(|id| id.as_str().is_none_or(|id| id.is_empty() || id.len() > 256)) {
            return Err("city_scene_receipt_invalid");
        }
    }
    Ok(())
}

/// Preview one atomic Scene V2 candidate revision against the City's committed
/// overlay. The returned candidate is in-memory, owner/instance scoped and
/// short-lived; it is not a committed City write.
#[allow(clippy::too_many_arguments)] // Route fields are a flat payload by design; a wrapper struct would only duplicate the JSON contract.
pub(crate) fn preview_city_scene(home: &Path, owner: &str, instance: &str, city_id: &str,
    base_revision: u64, candidate_id: Option<&str>, candidate_revision: Option<u64>, operations: &Value) -> Result<Value, &'static str> {
    if !valid_id(owner) || !valid_id(instance) || !valid_id(city_id) || base_revision > MAX_SAFE_REVISION {
        return Err("city_scene_identity_invalid");
    }
    let operations_array = operations.as_array().filter(|items| !items.is_empty() && items.len() <= MAX_SCENE_OPERATIONS)
        .ok_or("city_scene_operations_invalid")?;
    if canonical_json(operations).map_err(|_| "city_scene_operations_invalid")?.len() > MAX_SCENE_OPERATION_BYTES {
        return Err("city_scene_operations_budget_exceeded");
    }
    if candidate_id.is_some() != candidate_revision.is_some() { return Err("creator_request_invalid"); }
    let city = crate::creator_cities::read_city(home, city_id)?;
    if city.get("revision").and_then(Value::as_u64) != Some(base_revision) { return Err("revision_conflict"); }

    let existing_candidate = candidate_id.is_some();
    let (candidate_id, base_scene, next_revision) = match candidate_id {
        Some(id) => {
            if !valid_id(id) { return Err("creator_request_invalid"); }
            let expected = candidate_revision.unwrap_or(0);
            let mut store = candidates().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            sweep_candidates(&mut store);
            let candidate = store.get(id).ok_or("city_scene_candidate_expired")?.clone();
            if candidate.created.elapsed() > SCENE_CANDIDATE_TTL { store.remove(id); return Err("city_scene_candidate_expired"); }
            if candidate.home != home || candidate.owner != owner || candidate.instance != instance { return Err("permission_denied"); }
            if candidate.city_id != city_id { return Err("city_scene_candidate_scope_mismatch"); }
            if candidate.base_revision != base_revision { return Err("revision_conflict"); }
            if candidate.candidate_revision != expected { return Err("city_scene_candidate_stale"); }
            (id.to_owned(), candidate.scene, expected + 1)
        }
        None => (new_id("city-scene-candidate-")?, read_committed_scene(home, city_id, base_revision)?, 1),
    };
    if next_revision > MAX_SAFE_REVISION { return Err("city_scene_revision_exhausted"); }
    let (next_scene, scene_digest) = apply_scene_operations(&base_scene, &Value::Array(operations_array.clone()))?;
    validate_city_scene_assets(home, city_id, &next_scene)?;
    let diff = scene_diff(&base_scene, &next_scene)?;
    let preview_id = new_id("city-scene-preview-")?;
    let candidate = CitySceneCandidate {
        home: home.to_path_buf(),
        owner: owner.to_owned(),
        instance: instance.to_owned(),
        city_id: city_id.to_owned(),
        candidate_id: candidate_id.clone(),
        preview_id: preview_id.clone(),
        base_revision,
        candidate_revision: next_revision,
        scene_digest: scene_digest.clone(),
        scene: next_scene,
        created: Instant::now(),
    };
    let mut store = candidates().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    sweep_candidates(&mut store);
    // A scene commit may have advanced the City while this candidate was being
    // prepared outside the lock. Do not publish an already-obsolete preview.
    if crate::creator_cities::read_city(home, city_id)?.get("revision").and_then(Value::as_u64) != Some(base_revision) {
        return Err("revision_conflict");
    }
    if let Some(previous) = store.get(&candidate_id) {
        if previous.candidate_revision + 1 != next_revision { return Err("city_scene_candidate_stale"); }
    } else if existing_candidate {
        return Err("city_scene_candidate_expired");
    } else if store.len() >= MAX_SCENE_CANDIDATES {
        return Err("city_scene_candidate_budget_exceeded");
    }
    store.insert(candidate_id.clone(), candidate);
    Ok(json!({
        "cityId": city_id,
        "previewId": preview_id,
        "candidateId": candidate_id,
        "candidateRef": {
            "cityId": city_id,
            "candidateId": candidate_id,
            "baseRevision": base_revision,
            "candidateRevision": next_revision,
            "sceneDigest": scene_digest,
        },
        "baseRevision": base_revision,
        "candidateRevision": next_revision,
        "sceneDigest": scene_digest,
        "diff": diff,
        "expiresInMs": SCENE_CANDIDATE_TTL.as_millis(),
        "checks": {"static": "passed", "runtime": "unchecked"},
    }))
}

/// Verify one entity against a live W03 candidate preview for task targetRefs.
/// The previewId is the Host-issued per-revision handle, not the stable candidateId.
pub(crate) fn verify_city_scene_candidate(home: &Path, owner: &str, instance: &str,
    city_id: &str, preview_id: &str, entity_id: &str) -> Result<Value, &'static str> {
    if !valid_id(owner) || !valid_id(instance) || !valid_id(city_id) || !valid_id(preview_id) || !valid_id(entity_id) {
        return Err("city_scene_identity_invalid");
    }
    let mut store = candidates().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    sweep_candidates(&mut store);
    let candidate = store.values().find(|candidate| candidate.home == home
        && candidate.owner == owner && candidate.instance == instance
        && candidate.city_id == city_id && candidate.preview_id == preview_id)
        .ok_or("city_scene_candidate_expired")?;
    let present = candidate.scene.get("objects").and_then(Value::as_array)
        .is_some_and(|objects| objects.iter().any(|object| object.get("id").and_then(Value::as_str) == Some(entity_id)));
    if !present { return Err("city_scene_candidate_entity_missing"); }
    Ok(json!({
        "ok": true,
        "cityId": city_id,
        "previewId": preview_id,
        "candidateId": candidate.candidate_id,
        "candidateRevision": candidate.candidate_revision,
        "baseRevision": candidate.base_revision,
        "sceneDigest": candidate.scene_digest,
        "entityId": entity_id,
    }))
}

/// Commit one exact candidate revision after validating the renderer receipt
/// bound to it. The durable overlay, revision row and idempotency receipt are
/// written in one City transaction; a failure leaves the baseline untouched.
#[allow(clippy::too_many_arguments)] // Commit payload fields are validated individually before the transaction.
pub(crate) fn commit_city_scene(home: &Path, owner: &str, instance: &str, city_id: &str,
    candidate_id: &str, candidate_revision: u64, scene_digest: &str, preview_id: &str,
    expected_revision: u64, operation_id: &str, confirmed: bool, receipt: &Value) -> Result<Value, &'static str> {
    if !valid_id(owner) || !valid_id(instance) || !valid_id(city_id) || !valid_id(candidate_id)
        || !valid_id(preview_id) || !valid_id(operation_id) || !valid_scene_digest(scene_digest)
        || candidate_revision == 0 || expected_revision > MAX_SAFE_REVISION {
        return Err("city_scene_identity_invalid");
    }
    if !confirmed { return Err("city_scene_confirmation_required"); }
    // Recover a completed City transaction before consulting the in-memory
    // candidate: a restart or TTL expiry can remove it after the write landed.
    let receipt_digest = digest(&canonical_json(receipt).map_err(|_| "city_scene_receipt_invalid")?);
    let request_hash = digest(&canonical_json(&json!({"kind":"city.scene.commit.v1","cityId":city_id,
        "candidateId":candidate_id,"candidateRevision":candidate_revision,"baseRevision":expected_revision,
        "sceneDigest":scene_digest,"receiptDigest":receipt_digest})).map_err(|_| "city_scene_invalid")?);
    let db = database(home)?;
    let previous: Option<(String, String)> = db.query_row("SELECT operation_hash,result_json FROM creator_city_operations WHERE actor_id=?1 AND operation_id=?2",
        params![owner,operation_id], |row| Ok((row.get(0)?,row.get(1)?))).optional().map_err(|_| "creator_store_unavailable")?;
    if let Some((hash, raw)) = previous {
        if hash != request_hash { return Err("operation_id_conflict"); }
        return serde_json::from_str(&raw).map_err(|_| "creator_store_corrupt");
    }
    let candidate = {
        let mut store = candidates().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        sweep_candidates(&mut store);
        let candidate = store.get(candidate_id).ok_or("city_scene_candidate_expired")?.clone();
        if candidate.created.elapsed() > SCENE_CANDIDATE_TTL { store.remove(candidate_id); return Err("city_scene_candidate_expired"); }
        if candidate.home != home || candidate.owner != owner || candidate.instance != instance { return Err("permission_denied"); }
        if candidate.city_id != city_id { return Err("city_scene_candidate_scope_mismatch"); }
        if candidate.candidate_revision != candidate_revision { return Err("city_scene_candidate_stale"); }
        if candidate.scene_digest != scene_digest { return Err("city_scene_candidate_stale"); }
        if candidate.preview_id != preview_id { return Err("city_scene_candidate_stale"); }
        if candidate.base_revision != expected_revision { return Err("revision_conflict"); }
        candidate
    };
    validate_scene_receipt(receipt, &candidate)?;
    // Re-check the grant at commit time: the world package may have been uninstalled or
    // re-pinned between preview and commit, and the receipt only proves the old bytes.
    validate_city_scene_assets(home, city_id, &candidate.scene)?;
    // Preview preparation is deliberately outside the mutex. Revalidate after
    // expensive asset checks and serialize the final check with preview/discard
    // until the City CAS has committed; otherwise an older revision can be
    // committed after a newer candidate has already been published.
    let store = candidates().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let current = store.get(candidate_id).ok_or("city_scene_candidate_expired")?;
    if current.created.elapsed() > SCENE_CANDIDATE_TTL { return Err("city_scene_candidate_expired"); }
    if current.home != home || current.owner != owner || current.instance != instance { return Err("permission_denied"); }
    if current.city_id != city_id { return Err("city_scene_candidate_scope_mismatch"); }
    if current.base_revision != expected_revision { return Err("revision_conflict"); }
    if current.candidate_revision != candidate_revision || current.scene_digest != scene_digest || current.preview_id != preview_id {
        return Err("city_scene_candidate_stale");
    }
    let proof = ReviewedScene {
        reviewed_actor: owner.to_owned(),
        city_id: candidate.city_id.clone(),
        candidate_id: candidate.candidate_id.clone(),
        candidate_revision: candidate.candidate_revision,
        base_revision: candidate.base_revision,
        scene_digest: candidate.scene_digest.clone(),
        scene: candidate.scene.clone(),
    };
    // Keep the candidate until TTL so an idempotent replay of the same operationId can
    // reconstruct the proof; a second commit with a new operationId is stopped by the
    // City revision CAS (baseRevision no longer equals the current revision). Discard
    // or expiry is the only way an uncommitted candidate disappears.
    let result = commit_reviewed_scene_with(home, owner, operation_id, &proof, Some(receipt))?;
    drop(store);
    Ok(result)
}

/// Discard an uncommitted candidate. Never touches the City document.
pub(crate) fn discard_city_scene(home: &Path, owner: &str, instance: &str, city_id: &str,
    candidate_id: &str) -> Result<Value, &'static str> {
    if !valid_id(owner) || !valid_id(instance) || !valid_id(city_id) || !valid_id(candidate_id) {
        return Err("city_scene_identity_invalid");
    }
    let mut store = candidates().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    sweep_candidates(&mut store);
    let Some(candidate) = store.get(candidate_id) else { return Ok(json!({"discarded": false})); };
    if candidate.home != home || candidate.owner != owner || candidate.instance != instance { return Err("permission_denied"); }
    if candidate.city_id != city_id { return Err("city_scene_candidate_scope_mismatch"); }
    store.remove(candidate_id);
    Ok(json!({"discarded": true}))
}

/// Read the committed City scene overlay at one revision. Missing overlay is a
/// legacy City with an empty Scene V2, not an error.

/// RUN-02A：按 City revision 冻结已提交 Scene Overlay（及可选 world-package 资产）给正式 Run。
/// 无 overlay → Ok(空)；overlay 损坏 → Err（fail-closed）。不新建世界状态协议。
#[derive(Clone, Debug)]
pub(crate) struct FrozenCitySceneForRun {
    pub overlay: Option<Value>,
    pub world_package: Option<Value>,
    pub assets: Option<Value>,
    pub files: std::collections::BTreeMap<String, Vec<u8>>,
}

pub(crate) fn freeze_city_scene_for_run(home: &Path, city_id: &str, revision: u64) -> Result<FrozenCitySceneForRun, &'static str> {
    let read = read_city_scene(home, city_id, Some(revision))?;
    let overlay = match read.get("sceneOverlay") {
        None | Some(Value::Null) => None,
        Some(value) if value.is_object() => Some(value.clone()),
        _ => return Err("run_city_scene_invalid"),
    };
    let Some(overlay_value) = overlay.clone() else {
        return Ok(FrozenCitySceneForRun { overlay: None, world_package: None, assets: None, files: std::collections::BTreeMap::new() });
    };
    let scene = overlay_value.get("scene").ok_or("run_city_scene_invalid")?;
    let needs_model = scene.get("objects").and_then(Value::as_array).into_iter().flatten().any(|object|
        object.get("kind").and_then(Value::as_str) == Some("model")
            && object.get("asset").and_then(|asset| asset.get("kind")).and_then(Value::as_str) == Some("model"));
    if !needs_model {
        return Ok(FrozenCitySceneForRun { overlay, world_package: None, assets: None, files: std::collections::BTreeMap::new() });
    }
    let grant = world_asset_grant(home, city_id)?.ok_or("run_city_scene_invalid")?;
    validate_scene_assets_with_grant(scene, Some(&grant))?;
    let (package_id, version, catalog, files) = grant;
    let content_digest = crate::creator_cities::read_world_package_ref(home, city_id).ok()
        .and_then(|value| value.get("worldPackage").cloned())
        .and_then(|pkg| pkg.get("contentDigest").and_then(Value::as_str).map(str::to_owned));
    let world_package = json!({"packageId": package_id, "version": version, "contentDigest": content_digest});
    let mut kept = std::collections::BTreeMap::new();
    for object in scene.get("objects").and_then(Value::as_array).into_iter().flatten() {
        if object.get("kind").and_then(Value::as_str) != Some("model") { continue; }
        let asset = match object.get("asset") { Some(asset) => asset, None => continue };
        if asset.get("kind").and_then(Value::as_str) != Some("model") { continue; }
        let reference = asset.get("ref").and_then(Value::as_object).ok_or("run_city_scene_invalid")?;
        let asset_id = reference.get("assetId").and_then(Value::as_str).ok_or("run_city_scene_invalid")?;
        let digest = reference.get("digest").and_then(Value::as_str).ok_or("run_city_scene_invalid")?;
        let entries = catalog.get("entries").and_then(Value::as_array).ok_or("content_store_corrupt")?;
        let entry = entries.iter().find(|entry| entry.get("assetId").and_then(Value::as_str) == Some(asset_id)
            && entry.get("sha256").and_then(Value::as_str) == Some(digest)).ok_or("run_city_scene_invalid")?;
        let relative_path = entry.get("relativePath").and_then(Value::as_str).ok_or("content_store_corrupt")?;
        if let Some(bytes) = files.get(relative_path) { kept.insert(relative_path.to_owned(), bytes.clone()); }
    }
    Ok(FrozenCitySceneForRun { overlay, world_package: Some(world_package), assets: Some(catalog), files: kept })
}

pub(crate) fn read_city_scene(home: &Path, city_id: &str, revision: Option<u64>) -> Result<Value, &'static str> {
    if !valid_id(city_id) { return Err("city_scene_identity_invalid"); }
    let revision = match revision {
        Some(revision) => revision,
        None => crate::creator_cities::read_city(home, city_id)?.get("revision").and_then(Value::as_u64)
            .ok_or("creator_store_corrupt")?,
    };
    if revision > MAX_SAFE_REVISION { return Err("city_scene_identity_invalid"); }
    let overlay = read_scene_overlay(home, city_id, revision)?;
    Ok(json!({"cityId": city_id, "revision": revision, "sceneOverlay": overlay, "runtimeStatus": "not_loaded"}))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    fn scenic_scene() -> Value {
        let catalog: Value = serde_json::from_str(include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../assets/creator/capabilities.json"))).unwrap();
        let factory = &catalog["capabilities"]["categories"]["assets"]["factories"][0];
        let objects: Vec<Value> = (0..3).map(|index| json!({"id":format!("plane-{index}"),"kind":"model",
            "asset":{"kind":"factory","id":factory["id"],"version":factory["version"],"digest":factory["digest"],"params":{}},
            "transform":{"positionMeters":{"x":index * 10,"y":50,"z":0},"rotationRadians":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}},
            "components":{"placement":{"kind":"air","minClearanceMeters":10},"motion":{"kind":"path-follow","pathId":format!("route-{index}"),
                "speedMetersPerSecond":10,"loop":true,"orientToPath":true,"phase01":0},"animation":{"id":"propeller","version":"1","enabled":true}}})).collect();
        let paths: Vec<Value> = (0..3).map(|index| json!({"id":format!("route-{index}"),"interpolation":"polyline","closed":true,
            "pointsMeters":[{"x":index * 10,"y":50,"z":0},{"x":index * 10 + 10,"y":50,"z":0},{"x":index * 10,"y":50,"z":10}]})).collect();
        json!({"schemaVersion":2,"objects":objects,"paths":paths})
    }

    #[test]
    fn commits_exact_scene_once_and_recovers_revision_history() {
        let home = std::env::temp_dir().join(crate::creator_store::new_id("w03-overlay-").unwrap());
        let city = crate::creator_cities::create_city(&home, "owner", "create", "Test", 42, &json!({"schemaVersion":1})).unwrap();
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let scene = scenic_scene();
        let checked = crate::embedded_city_sdk::invoke("scene.v2.validate", &json!({"raw":scene})).unwrap();
        let mut proof = ReviewedScene { reviewed_actor: "owner".into(), city_id: city_id.clone(), candidate_id: "candidate-1".into(), candidate_revision: 1,
            base_revision: 0, scene_digest: checked["sceneDigest"].as_str().unwrap().into(), scene };
        assert_eq!(commit_reviewed_scene(&home, "other", "commit", &proof).unwrap_err(), "permission_denied");
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 0);
        let first = commit_reviewed_scene(&home, "owner", "commit", &proof).unwrap();
        assert_eq!(first["revision"], 1);
        assert_eq!(commit_reviewed_scene(&home, "owner", "commit", &proof).unwrap(), first);
        assert_eq!(commit_reviewed_scene(&home, "other", "commit", &proof).unwrap_err(), "permission_denied");
        assert_eq!(crate::creator_cities::read_city_revision(&home, &city_id, 0).unwrap().get("sceneOverlay"), None);
        assert_eq!(crate::creator_cities::read_city_revision(&home, &city_id, 1).unwrap()["sceneOverlay"]["sceneDigest"], proof.scene_digest);
        assert_eq!(read_scene_overlay(&home, &city_id, 0).unwrap(), None);
        let restored = read_scene_overlay(&home, &city_id, 1).unwrap().unwrap();
        assert_eq!(restored["sceneDigest"], proof.scene_digest);
        assert_eq!(restored["scene"]["objects"].as_array().unwrap().len(), 3);
        assert_eq!(restored["scene"]["paths"].as_array().unwrap().len(), 3);
        assert_eq!(commit_reviewed_scene(&home, "owner", "new-op", &proof).unwrap_err(), "revision_conflict");
        proof.candidate_revision = 2;
        assert_eq!(commit_reviewed_scene(&home, "owner", "commit", &proof).unwrap_err(), "operation_id_conflict");
        proof.scene_digest = format!("sha256:{}", "0".repeat(64));
        assert_eq!(commit_reviewed_scene(&home, "owner", "bad", &proof).unwrap_err(), "city_scene_invalid");
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 1);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn city_recipe_edits_preserve_overlay_and_stale_previews_cannot_erase_it() {
        let home = std::env::temp_dir().join(crate::creator_store::new_id("w03-recipe-").unwrap());
        let profile = json!({"schemaVersion":1});
        let city = crate::creator_cities::create_city(&home, "owner", "create", "Test", 42, &profile).unwrap();
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let stale = crate::creator_cities::preview_city(&home, "window", &city_id, 0, "Old", 42, &profile).unwrap();
        let scene = scenic_scene();
        let checked = crate::embedded_city_sdk::invoke("scene.v2.validate", &json!({"raw":scene})).unwrap();
        let proof = ReviewedScene { reviewed_actor: "owner".into(), city_id: city_id.clone(), candidate_id: "candidate-1".into(), candidate_revision: 1,
            base_revision: 0, scene_digest: checked["sceneDigest"].as_str().unwrap().into(), scene };
        commit_reviewed_scene(&home, "owner", "scene-commit", &proof).unwrap();
        assert_eq!(crate::creator_cities::commit_city(&home, "owner", "window", &city_id,
            stale["previewId"].as_str().unwrap(), 0, "stale-recipe").unwrap_err(), "revision_conflict");
        let preview = crate::creator_cities::preview_city(&home, "window", &city_id, 1, "Renamed", 42, &profile).unwrap();
        let result = crate::creator_cities::commit_city(&home, "owner", "window", &city_id,
            preview["previewId"].as_str().unwrap(), 1, "recipe-commit").unwrap();
        assert_eq!(result["revision"], 2);
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["name"], "Renamed");
        assert_eq!(read_scene_overlay(&home, &city_id, 2).unwrap().unwrap()["sceneDigest"], proof.scene_digest);
        assert_eq!(read_scene_overlay(&home, &city_id, 1).unwrap().unwrap()["sceneDigest"], proof.scene_digest);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn restored_overlay_rejects_corrupt_content_and_wrong_revision() {
        let home = std::env::temp_dir().join(crate::creator_store::new_id("w03-restore-").unwrap());
        let city = crate::creator_cities::create_city(&home, "owner", "create", "Test", 42, &json!({"schemaVersion":1})).unwrap();
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let scene = json!({"schemaVersion":2,"objects":[],"paths":[]});
        let checked = crate::embedded_city_sdk::invoke("scene.v2.validate", &json!({"raw":scene})).unwrap();
        let proof = ReviewedScene { reviewed_actor: "owner".into(), city_id: city_id.clone(), candidate_id: "candidate-1".into(), candidate_revision: 1,
            base_revision: 0, scene_digest: checked["sceneDigest"].as_str().unwrap().into(), scene };
        commit_reviewed_scene(&home, "owner", "commit", &proof).unwrap();
        let db = database(&home).unwrap();
        let mut stored = crate::creator_cities::read_city_revision(&home, &city_id, 1).unwrap();
        stored["sceneOverlay"]["sceneDigest"] = json!(format!("sha256:{}", "0".repeat(64)));
        db.execute("UPDATE creator_city_revisions SET document_json=?1 WHERE city_id=?2 AND revision=1",
            params![canonical_json(&stored).unwrap(),city_id]).unwrap();
        drop(db);
        assert_eq!(read_scene_overlay(&home, &city_id, 1).unwrap_err(), "city_scene_invalid");
        assert_eq!(read_scene_overlay(&home, &city_id, 2).unwrap_err(), "creator_city_revision_unavailable");
        assert_eq!(read_scene_overlay(&home, "city-other", 1).unwrap_err(), "creator_city_revision_unavailable");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn database_failure_rolls_back_every_write_and_stale_revision_loses() {
        let home = std::env::temp_dir().join(crate::creator_store::new_id("w03-rollback-").unwrap());
        let city = crate::creator_cities::create_city(&home, "owner", "create", "Test", 42, &json!({"schemaVersion":1})).unwrap();
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let scene = json!({"schemaVersion":2,"objects":[],"paths":[]});
        let checked = crate::embedded_city_sdk::invoke("scene.v2.validate", &json!({"raw":scene})).unwrap();
        let proof = ReviewedScene { reviewed_actor: "owner".into(), city_id: city_id.clone(), candidate_id: "candidate-1".into(), candidate_revision: 1,
            base_revision: 0, scene_digest: checked["sceneDigest"].as_str().unwrap().into(), scene };
        let db = database(&home).unwrap();
        db.execute_batch("CREATE TRIGGER reject_overlay_receipt BEFORE INSERT ON creator_city_operations WHEN NEW.operation_id='blocked' BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
        drop(db);
        assert_eq!(commit_reviewed_scene(&home, "owner", "blocked", &proof).unwrap_err(), "creator_store_unavailable");
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 0);
        assert_eq!(crate::creator_cities::read_city_revision(&home, &city_id, 1).unwrap_err(), "creator_city_revision_unavailable");
        let winner = commit_reviewed_scene(&home, "owner", "winner", &proof).unwrap();
        assert_eq!(winner["revision"], 1);
        assert_eq!(commit_reviewed_scene(&home, "owner", "loser", &proof).unwrap_err(), "revision_conflict");
        let db = database(&home).unwrap();
        let count: u64 = db.query_row("SELECT COUNT(*) FROM creator_city_operations WHERE operation_id IN ('blocked','loser')", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 0);
        drop(db);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn concurrent_commits_to_one_revision_have_one_winner() {
        let home = std::env::temp_dir().join(crate::creator_store::new_id("w03-race-").unwrap());
        let city = crate::creator_cities::create_city(&home, "owner", "create", "Test", 42, &json!({"schemaVersion":1})).unwrap();
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let scene = json!({"schemaVersion":2,"objects":[],"paths":[]});
        let checked = crate::embedded_city_sdk::invoke("scene.v2.validate", &json!({"raw":scene})).unwrap();
        let proof = ReviewedScene { reviewed_actor: "owner".into(), city_id: city_id.clone(), candidate_id: "candidate-1".into(), candidate_revision: 1,
            base_revision: 0, scene_digest: checked["sceneDigest"].as_str().unwrap().into(), scene };
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let workers: Vec<_> = ["race-a", "race-b"].into_iter().map(|operation| {
            let home = home.clone(); let proof = proof.clone(); let barrier = barrier.clone();
            std::thread::spawn(move || { barrier.wait(); commit_reviewed_scene(&home, "owner", operation, &proof) })
        }).collect();
        let results: Vec<_> = workers.into_iter().map(|worker| worker.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert_eq!(results.iter().filter(|result| matches!(result, Err("revision_conflict"))).count(), 1);
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 1);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn archived_city_rejects_new_commits_but_preserves_replay_and_history() {
        let home = std::env::temp_dir().join(crate::creator_store::new_id("w03-archive-").unwrap());
        let city = crate::creator_cities::create_city(&home, "owner", "create", "Test", 42, &json!({"schemaVersion":1})).unwrap();
        let city_id = city["cityId"].as_str().unwrap().to_owned();
        let scene = scenic_scene();
        let checked = crate::embedded_city_sdk::invoke("scene.v2.validate", &json!({"raw":scene})).unwrap();
        let mut proof = ReviewedScene { reviewed_actor: "owner".into(), city_id: city_id.clone(), candidate_id: "candidate-1".into(), candidate_revision: 1,
            base_revision: 0, scene_digest: checked["sceneDigest"].as_str().unwrap().into(), scene };
        let committed = commit_reviewed_scene(&home, "owner", "commit-1", &proof).unwrap();
        let preview = crate::creator_city_lifecycle::archive_preview(&home, "owner",
            &json!({"cityId":city_id,"expectedCityRevision":1,"operationId":"archive-preview"})).unwrap();
        crate::creator_city_lifecycle::archive_commit(&home, "owner",
            &json!({"previewId":preview["previewId"],"operationId":"archive-commit","dependencyDigest":preview["dependencyDigest"]})).unwrap();
        assert_eq!(commit_reviewed_scene(&home, "owner", "commit-1", &proof).unwrap(), committed);
        proof.base_revision = 1;
        assert_eq!(commit_reviewed_scene(&home, "owner", "commit-2", &proof).unwrap_err(), "creator_city_already_archived");
        assert_eq!(read_scene_overlay(&home, &city_id, 1).unwrap().unwrap()["sceneDigest"], proof.scene_digest);
        crate::creator_city_lifecycle::archive_restore(&home, "owner", &json!({"cityId":city_id,"operationId":"archive-restore"})).unwrap();
        assert_eq!(commit_reviewed_scene(&home, "owner", "commit-2", &proof).unwrap()["revision"], 2);
        std::fs::remove_dir_all(home).unwrap();
    }
    fn temp_home(prefix: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(crate::creator_store::new_id(prefix).unwrap())
    }

    fn factory_asset() -> Value {
        let catalog: Value = serde_json::from_str(include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../assets/creator/capabilities.json"))).unwrap();
        catalog["capabilities"]["categories"]["assets"]["factories"][0].clone()
    }

    fn plane_object(id: &str, x: u64) -> Value {
        let factory = factory_asset();
        json!({"id": id, "kind": "model",
            "asset": {"kind": "factory", "id": factory["id"], "version": factory["version"], "digest": factory["digest"], "params": {}},
            "transform": {"positionMeters": {"x": x, "y": 50, "z": 0}, "rotationRadians": {"x": 0, "y": 0, "z": 0}, "scale": {"x": 1, "y": 1, "z": 1}},
            "components": {"placement": {"kind": "air", "minClearanceMeters": 10},
                "motion": {"kind": "orbit", "centerMeters": {"x": 0, "y": 50, "z": 0}, "radiusMeters": 30,
                    "speedMetersPerSecond": 5, "phaseRadians": 0, "orientToPath": true},
                "animation": {"id": "propeller", "version": "1", "enabled": true}}})
    }

    pub(crate) fn scene_ops(id: &str, x: u64) -> Value {
        json!([{"op": "scene.object.upsert", "object": plane_object(id, x)}])
    }

    pub(crate) fn receipt_for(preview: &Value) -> Value {
        json!({"cityId": preview["cityId"].clone(), "previewId": preview["previewId"].clone(),
            "candidateId": preview["candidateId"].clone(), "baseRevision": preview["baseRevision"].clone(),
            "candidateRevision": preview["candidateRevision"].clone(),
            "sceneDigest": preview["sceneDigest"].clone(), "generation": 1, "frameId": 77,
            "status": "rendered", "renderedEntityIds": [], "errors": []})
    }

    fn new_city(home: &std::path::Path) -> String {
        let operation_id = crate::creator_store::new_id("create-").unwrap();
        crate::creator_cities::create_city(home, "owner", &operation_id, "Test", 42, &json!({"schemaVersion":1})).unwrap()
            ["cityId"].as_str().unwrap().to_owned()
    }

    #[test]
    fn candidate_entities_are_verifiable_for_task_target_refs() {
        let home = temp_home("w03-scene-target-ref-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None,
            &scene_ops("plane-1", 0)).unwrap();
        let preview_id = preview["previewId"].as_str().unwrap();
        let candidate_id = preview["candidateId"].as_str().unwrap();
        let verified = verify_city_scene_candidate(&home, "owner", "studio-1", &city_id, preview_id, "plane-1").unwrap();
        assert_eq!(verified["candidateId"], candidate_id);
        assert_eq!(verified["candidateRevision"], 1);
        assert_eq!(verified["sceneDigest"], preview["sceneDigest"]);
        assert_eq!(verify_city_scene_candidate(&home, "owner", "studio-1", &city_id, preview_id, "plane-missing").unwrap_err(),
            "city_scene_candidate_entity_missing");
        assert_eq!(verify_city_scene_candidate(&home, "owner", "studio-1", "city-other", preview_id, "plane-1").unwrap_err(),
            "city_scene_candidate_expired");
        assert_eq!(verify_city_scene_candidate(&home, "other", "studio-1", &city_id, preview_id, "plane-1").unwrap_err(),
            "city_scene_candidate_expired");
        let next = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, Some(candidate_id), Some(1),
            &scene_ops("plane-2", 10)).unwrap();
        assert_eq!(verify_city_scene_candidate(&home, "owner", "studio-1", &city_id, preview_id, "plane-1").unwrap_err(),
            "city_scene_candidate_expired");
        let next_preview_id = next["previewId"].as_str().unwrap();
        assert!(verify_city_scene_candidate(&home, "owner", "studio-1", &city_id, next_preview_id, "plane-1").is_ok());
        assert!(verify_city_scene_candidate(&home, "owner", "studio-1", &city_id, next_preview_id, "plane-2").is_ok());
        assert_eq!(verify_city_scene_candidate(&home, "owner", "studio-1", &city_id, next_preview_id, "plane-missing").unwrap_err(),
            "city_scene_candidate_entity_missing");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// TC-E03/TC-E04（Trusted Confirmation 合同）：确认授权绑定候选修订与内容
    /// 摘要——修订号前进、摘要不符都是 stale，正式作品不动。
    #[test]
    fn confirmation_of_a_modified_candidate_is_stale() {
        let home = temp_home("w03-scene-stale-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        let candidate_id = preview["candidateId"].as_str().unwrap();
        let digest = preview["sceneDigest"].as_str().unwrap();
        let preview_id = preview["previewId"].as_str().unwrap();
        let receipt = receipt_for(&preview);
        // 修订号不符 → stale。
        let stale_revision = commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 2,
            digest, preview_id, 0, "op-stale-rev", true, &receipt).unwrap_err();
        assert_eq!(stale_revision, "city_scene_candidate_stale");
        // 摘要不符 → stale。
        let other_digest = format!("sha256:{}", "b".repeat(64));
        let stale_digest = commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 1,
            &other_digest, preview_id, 0, "op-stale-digest", true, &receipt).unwrap_err();
        assert_eq!(stale_digest, "city_scene_candidate_stale");
        // 正式作品未动。
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"].as_u64(), Some(0));
        std::fs::remove_dir_all(home).ok();
    }

    /// TC-E06（部分）：过期候选的确认 → 明确错误；丢弃后同样不可确认。
    #[test]
    fn confirmation_of_expired_or_discarded_candidates_fails_closed() {
        let home = temp_home("w03-scene-expired-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        let candidate_id = preview["candidateId"].as_str().unwrap();
        let digest = preview["sceneDigest"].as_str().unwrap();
        let preview_id = preview["previewId"].as_str().unwrap();
        let receipt = receipt_for(&preview);
        discard_city_scene(&home, "owner", "studio-1", &city_id, candidate_id).unwrap();
        let error = commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 1,
            digest, preview_id, 0, "op-discarded", true, &receipt).unwrap_err();
        assert_eq!(error, "city_scene_candidate_expired");
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn scene_candidates_allow_a_longer_review_but_still_expire() {
        let home = temp_home("w03-scene-review-time-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        assert_eq!(preview["expiresInMs"], 1_800_000);
        let candidate_id = preview["candidateId"].as_str().unwrap();
        candidates().lock().unwrap().get_mut(candidate_id).unwrap().created = Instant::now() - Duration::from_secs(6 * 60);
        let result = commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 1,
            preview["sceneDigest"].as_str().unwrap(), preview["previewId"].as_str().unwrap(), 0,
            "review-after-six-minutes", true, &receipt_for(&preview)).unwrap();
        assert_eq!(result["revision"], 1);

        let next = preview_city_scene(&home, "owner", "studio-1", &city_id, 1, None, None, &scene_ops("plane-2", 0)).unwrap();
        let next_id = next["candidateId"].as_str().unwrap();
        candidates().lock().unwrap().get_mut(next_id).unwrap().created = Instant::now() - Duration::from_secs(31 * 60);
        let error = commit_city_scene(&home, "owner", "studio-1", &city_id, next_id, 1,
            next["sceneDigest"].as_str().unwrap(), next["previewId"].as_str().unwrap(), 1,
            "review-after-expiry", true, &receipt_for(&next)).unwrap_err();
        assert_eq!(error, "city_scene_candidate_expired");
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 1);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn preview_rejects_more_than_sdk_operation_limit() {
        let home = temp_home("w03-scene-operation-limit-");
        let city_id = new_city(&home);
        let operation = scene_ops("plane-1", 0)[0].clone();
        let operations = Value::Array(vec![operation; 129]);
        assert_eq!(preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &operations)
            .unwrap_err(), "city_scene_operations_invalid");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn preview_commit_and_idempotent_replay_write_one_overlay_revision() {
        let home = temp_home("w03-scene-commit-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        assert_eq!(preview["candidateRevision"], 1);
        assert_eq!(preview["diff"]["objects"]["added"], 1);
        let receipt = receipt_for(&preview);
        let candidate_id = preview["candidateId"].as_str().unwrap();
        let candidate_revision = preview["candidateRevision"].as_u64().unwrap();
        let digest = preview["sceneDigest"].as_str().unwrap();
        let preview_id = preview["previewId"].as_str().unwrap();
        let committed = commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, candidate_revision,
            digest, preview_id, 0, "scene-commit", true, &receipt).unwrap();
        assert_eq!(committed["revision"], 1);
        assert_eq!(committed["runtimeStatus"], "rendered");
        assert_eq!(committed["receipt"]["frameId"], 77);
        let overlay = read_scene_overlay(&home, &city_id, 1).unwrap().unwrap();
        assert_eq!(overlay["scene"]["objects"].as_array().unwrap().len(), 1);
        let read = read_city_scene(&home, &city_id, Some(1)).unwrap();
        assert_eq!(read["sceneOverlay"]["sceneDigest"], preview["sceneDigest"]);
        let replay = commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, candidate_revision,
            digest, preview_id, 0, "scene-commit", true, &receipt).unwrap();
        assert_eq!(replay, committed);
        assert_eq!(commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, candidate_revision,
            digest, preview_id, 0, "scene-commit-2", true, &receipt).unwrap_err(), "revision_conflict");
        discard_city_scene(&home, "owner", "studio-1", &city_id, candidate_id).unwrap();
        let recovered = commit_city_scene(&home, "owner", "studio-2", &city_id, candidate_id, candidate_revision,
            digest, preview_id, 0, "scene-commit", true, &receipt).unwrap();
        assert_eq!(recovered, committed);
        let mut changed_receipt = receipt.clone();
        changed_receipt["frameId"] = json!(78);
        assert_eq!(commit_city_scene(&home, "owner", "studio-2", &city_id, candidate_id, candidate_revision,
            digest, preview_id, 0, "scene-commit", true, &changed_receipt).unwrap_err(), "operation_id_conflict");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn candidate_revisions_are_strict_and_commit_the_latest_only() {
        let home = temp_home("w03-scene-revise-");
        let city_id = new_city(&home);
        let first = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        let candidate_id = first["candidateId"].as_str().unwrap().to_owned();
        let second = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, Some(&candidate_id), Some(1), &scene_ops("plane-2", 10)).unwrap();
        assert_eq!(second["candidateRevision"], 2);
        assert_eq!(second["diff"]["objects"]["added"], 1);
        assert_eq!(second["sceneDigest"] == first["sceneDigest"], false);
        let stale_receipt = receipt_for(&first);
        assert_eq!(commit_city_scene(&home, "owner", "studio-1", &city_id, &candidate_id, 1,
            first["sceneDigest"].as_str().unwrap(), first["previewId"].as_str().unwrap(), 0, "stale", true, &stale_receipt).unwrap_err(),
            "city_scene_candidate_stale");
        let committed = commit_city_scene(&home, "owner", "studio-1", &city_id, &candidate_id, 2,
            second["sceneDigest"].as_str().unwrap(), second["previewId"].as_str().unwrap(), 0, "commit-2", true,
            &receipt_for(&second)).unwrap();
        assert_eq!(committed["revision"], 1);
        assert_eq!(read_scene_overlay(&home, &city_id, 1).unwrap().unwrap()["scene"]["objects"].as_array().unwrap().len(), 2);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn preview_cannot_publish_an_obsolete_revision_during_commit() {
        use std::time::{Duration, Instant};
        let home = temp_home("w03-scene-commit-preview-race-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        let candidate_id = preview["candidateId"].as_str().unwrap().to_owned();
        let receipt = receipt_for(&preview);
        let db = database(&home).unwrap();
        db.execute_batch("BEGIN IMMEDIATE").unwrap();
        let commit_home = home.clone();
        let commit_city = city_id.clone();
        let commit_candidate = candidate_id.clone();
        let commit_preview = preview.clone();
        let worker = std::thread::spawn(move || commit_city_scene(&commit_home, "owner", "studio-1", &commit_city,
            &commit_candidate, 1, commit_preview["sceneDigest"].as_str().unwrap(),
            commit_preview["previewId"].as_str().unwrap(), 0, "race-commit", true, &receipt));
        // The held database write lock makes the final candidate lock observable.
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if candidates().try_lock().is_err() {
                std::thread::sleep(Duration::from_millis(20));
                if candidates().try_lock().is_err() { break; }
            }
            assert!(Instant::now() < deadline, "commit did not acquire candidate lock");
            std::thread::sleep(Duration::from_millis(2));
        }
        let edit_home = home.clone();
        let edit_city = city_id.clone();
        let edit_candidate = candidate_id.clone();
        let editor = std::thread::spawn(move || preview_city_scene(&edit_home, "owner", "studio-1", &edit_city,
            0, Some(&edit_candidate), Some(1), &scene_ops("plane-2", 1)));
        db.execute_batch("COMMIT").unwrap();
        assert_eq!(worker.join().unwrap().unwrap()["revision"], 1);
        assert_eq!(editor.join().unwrap().unwrap_err(), "revision_conflict");
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 1);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn commit_requires_confirmation_and_a_receipt_bound_to_the_exact_candidate() {
        let home = temp_home("w03-scene-receipt-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        let candidate_id = preview["candidateId"].as_str().unwrap();
        let digest = preview["sceneDigest"].as_str().unwrap();
        let preview_id = preview["previewId"].as_str().unwrap();
        assert_eq!(commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 1, digest, preview_id, 0,
            "no-confirm", false, &receipt_for(&preview)).unwrap_err(), "city_scene_confirmation_required");
        let mut no_generation = receipt_for(&preview);
        no_generation["generation"] = json!(0);
        assert_eq!(commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 1, digest, preview_id, 0,
            "bad-generation", true, &no_generation).unwrap_err(), "city_scene_receipt_invalid");
        let mut wrong_preview = receipt_for(&preview);
        wrong_preview["previewId"] = json!("city-scene-preview-other");
        assert_eq!(commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 1, digest, preview_id, 0,
            "wrong-preview", true, &wrong_preview).unwrap_err(), "city_scene_receipt_mismatch");
        for (key, code) in [("candidateId", "city_scene_receipt_mismatch"), ("baseRevision", "city_scene_receipt_mismatch"),
            ("errors", "city_scene_receipt_invalid")] {
            let mut incomplete = receipt_for(&preview);
            incomplete.as_object_mut().unwrap().remove(key);
            assert_eq!(commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 1, digest, preview_id, 0,
                "incomplete", true, &incomplete).unwrap_err(), code);
        }
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 0);
        assert_eq!(read_scene_overlay(&home, &city_id, 0).unwrap(), None);
        commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 1, digest, preview_id, 0,
            "valid", true, &receipt_for(&preview)).unwrap();
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 1);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn model_assets_without_a_world_package_grant_are_rejected_before_staging() {
        let home = temp_home("w03-scene-grant-");
        let city_id = new_city(&home);
        let operations = json!([{"op": "scene.object.upsert", "object": {
            "id": "gate", "kind": "model",
            "asset": {"kind": "model", "ref": {
                "package": {"kind": "city-world", "id": "pkg-desert", "version": "1", "digest": "sha256:package"},
                "assetId": "gate", "digest": format!("sha256:{}", "a".repeat(64))}},
            "transform": {"positionMeters": {"x": 0, "y": 10, "z": 0}, "rotationRadians": {"x": 0, "y": 0, "z": 0}, "scale": {"x": 1, "y": 1, "z": 1}}}
        }]);
        assert_eq!(preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &operations).unwrap_err(),
            "city_scene_asset_grant_required");
        preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 0);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn candidates_are_isolated_by_city_owner_and_instance() {
        let home = temp_home("w03-scene-scope-");
        let city_a = new_city(&home);
        let city_b = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_a, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        let candidate_id = preview["candidateId"].as_str().unwrap();
        assert_eq!(preview_city_scene(&home, "owner", "studio-1", &city_b, 0, Some(candidate_id), Some(1), &scene_ops("plane-2", 0)).unwrap_err(),
            "city_scene_candidate_scope_mismatch");
        assert_eq!(preview_city_scene(&home, "other", "studio-1", &city_a, 0, Some(candidate_id), Some(1), &scene_ops("plane-2", 0)).unwrap_err(),
            "permission_denied");
        assert_eq!(discard_city_scene(&home, "owner", "studio-1", &city_b, candidate_id).unwrap_err(), "city_scene_candidate_scope_mismatch");
        assert_eq!(commit_city_scene(&home, "owner", "studio-1", &city_b, candidate_id, 1,
            preview["sceneDigest"].as_str().unwrap(), preview["previewId"].as_str().unwrap(), 0, "cross-city", true,
            &receipt_for(&preview)).unwrap_err(), "city_scene_candidate_scope_mismatch");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn candidate_cannot_be_discarded_or_committed_from_another_data_home() {
        let home = temp_home("w03-scene-home-a-");
        let other_home = temp_home("w03-scene-home-b-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        let candidate_id = preview["candidateId"].as_str().unwrap();
        assert_eq!(discard_city_scene(&other_home, "owner", "studio-1", &city_id, candidate_id).unwrap_err(), "permission_denied");
        assert_eq!(commit_city_scene(&other_home, "owner", "studio-1", &city_id, candidate_id, 1,
            preview["sceneDigest"].as_str().unwrap(), preview["previewId"].as_str().unwrap(), 0,
            "cross-home", true, &receipt_for(&preview)).unwrap_err(), "permission_denied");
        assert_eq!(discard_city_scene(&home, "owner", "studio-1", &city_id, candidate_id).unwrap()["discarded"], true);
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 0);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn discard_only_drops_the_candidate_and_never_touches_the_city() {
        let home = temp_home("w03-scene-discard-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        let candidate_id = preview["candidateId"].as_str().unwrap();
        assert_eq!(discard_city_scene(&home, "owner", "studio-1", &city_id, candidate_id).unwrap()["discarded"], true);
        assert_eq!(discard_city_scene(&home, "owner", "studio-1", &city_id, candidate_id).unwrap()["discarded"], false);
        assert_eq!(commit_city_scene(&home, "owner", "studio-1", &city_id, candidate_id, 1,
            preview["sceneDigest"].as_str().unwrap(), preview["previewId"].as_str().unwrap(), 0, "after-discard", true,
            &receipt_for(&preview)).unwrap_err(), "city_scene_candidate_expired");
        assert_eq!(crate::creator_cities::read_city(&home, &city_id).unwrap()["revision"], 0);
        assert_eq!(read_scene_overlay(&home, &city_id, 0).unwrap(), None);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_new_candidate_starts_from_the_committed_overlay() {
        let home = temp_home("w03-scene-base-");
        let city_id = new_city(&home);
        let first = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        commit_city_scene(&home, "owner", "studio-1", &city_id, first["candidateId"].as_str().unwrap(), 1,
            first["sceneDigest"].as_str().unwrap(), first["previewId"].as_str().unwrap(), 0, "commit-1", true,
            &receipt_for(&first)).unwrap();
        let second = preview_city_scene(&home, "owner", "studio-1", &city_id, 1, None, None, &scene_ops("plane-2", 10)).unwrap();
        assert_eq!(second["diff"]["objects"]["added"], 1);
        assert_eq!(second["diff"]["objects"]["removed"], 0);
        assert_eq!(second["diff"]["objects"]["updated"], 0);
        commit_city_scene(&home, "owner", "studio-1", &city_id, second["candidateId"].as_str().unwrap(), 1,
            second["sceneDigest"].as_str().unwrap(), second["previewId"].as_str().unwrap(), 1, "commit-2", true,
            &receipt_for(&second)).unwrap();
        assert_eq!(read_scene_overlay(&home, &city_id, 2).unwrap().unwrap()["scene"]["objects"].as_array().unwrap().len(), 2);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_moved_city_revision_rejects_the_candidate_without_writing_it() {
        let home = temp_home("w03-scene-moved-");
        let city_id = new_city(&home);
        let preview = preview_city_scene(&home, "owner", "studio-1", &city_id, 0, None, None, &scene_ops("plane-1", 0)).unwrap();
        let recipe = crate::creator_cities::preview_city(&home, "studio-1", &city_id, 0, "Renamed", 42, &json!({"schemaVersion":1})).unwrap();
        crate::creator_cities::commit_city(&home, "owner", "studio-1", &city_id,
            recipe["previewId"].as_str().unwrap(), 0, "recipe-commit").unwrap();
        assert_eq!(commit_city_scene(&home, "owner", "studio-1", &city_id, preview["candidateId"].as_str().unwrap(), 1,
            preview["sceneDigest"].as_str().unwrap(), preview["previewId"].as_str().unwrap(), 0, "moved", true,
            &receipt_for(&preview)).unwrap_err(), "revision_conflict");
        assert_eq!(read_scene_overlay(&home, &city_id, 1).unwrap(), None);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn dispatch_rejects_caller_supplied_confirmation_and_receipt() {
        let home = temp_home("w03-scene-dispatch-");
        let city_id = new_city(&home);
        let operations = scene_ops("plane-1", 0);
        let preview = crate::creator_projects::dispatch_as(&home, "owner", "studio-1", "creator.city.scene.preview",
            &json!({"cityId":city_id,"baseRevision":0,"operations":operations})).unwrap();
        let receipt = receipt_for(&preview);
        let error = crate::creator_projects::dispatch_as(&home, "owner", "studio-1", "creator.city.scene.commit",
            &json!({"cityId":city_id,"candidateId":preview["candidateId"].clone(),
                "candidateRevision":preview["candidateRevision"].clone(),"sceneDigest":preview["sceneDigest"].clone(),
                "previewId":preview["previewId"].clone(),"expectedRevision":0,"operationId":"scene-dispatch","confirmed":true,
                "receipt":receipt})).unwrap_err();
        assert_eq!(error, "city_scene_trusted_confirmation_required");
        let read = crate::creator_projects::dispatch_as(&home, "owner", "studio-1", "creator.city.scene.read",
            &json!({"cityId":city_id,"revision":0})).unwrap();
        assert!(read["sceneOverlay"].is_null());
        let discarded = crate::creator_projects::dispatch_as(&home, "owner", "studio-1", "creator.city.scene.discard",
            &json!({"cityId":city_id,"candidateId":preview["candidateId"].clone()})).unwrap();
        assert_eq!(discarded["discarded"], true);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn world_package_grant_binds_package_asset_digest_and_bytes() {
        let digest = format!("sha256:{}", "a".repeat(64));
        let scene = json!({"schemaVersion":2,"objects":[{"id":"gate","kind":"model",
            "asset":{"kind":"model","ref":{"package":{"kind":"city-world","id":"pkg-desert","version":"1","digest":"sha256:package"},
                "assetId":"gate","digest":digest}},
            "transform":{"positionMeters":{"x":0,"y":10,"z":0},"rotationRadians":{"x":0,"y":0,"z":0},"scale":{"x":1,"y":1,"z":1}}}],"paths":[]});
        let grant = ("pkg-desert".to_string(), "1".to_string(),
            json!({"schemaVersion":1,"entries":[{"assetId":"gate","sha256":digest,"relativePath":"assets/gate.glb","byteLength":3}]}),
            std::collections::BTreeMap::from([("assets/gate.glb".to_string(), vec![1_u8, 2, 3])]));
        assert_eq!(validate_scene_assets_with_grant(&scene, Some(&grant)), Ok(()));
        assert_eq!(validate_scene_assets_with_grant(&scene, None).unwrap_err(), "city_scene_asset_grant_required");
        let mut wrong_asset = scene.clone();
        wrong_asset["objects"][0]["asset"]["ref"]["digest"] = json!(format!("sha256:{}", "b".repeat(64)));
        assert_eq!(validate_scene_assets_with_grant(&wrong_asset, Some(&grant)).unwrap_err(), "city_scene_asset_grant_required");
        let mut wrong_package = scene.clone();
        wrong_package["objects"][0]["asset"]["ref"]["package"]["version"] = json!("2");
        assert_eq!(validate_scene_assets_with_grant(&wrong_package, Some(&grant)).unwrap_err(), "city_scene_asset_grant_required");
        let mut wrong_length = grant.clone();
        wrong_length.2["entries"][0]["byteLength"] = json!(4);
        assert_eq!(validate_scene_assets_with_grant(&scene, Some(&wrong_length)).unwrap_err(), "city_scene_asset_grant_unavailable");
    }

}
