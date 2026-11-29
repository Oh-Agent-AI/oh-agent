//! Unwired W03 transaction core. No IPC or MCP route constructs `ReviewedScene`.
//! A future integration must bind a trusted renderer receipt and authorization
//! to the exact candidate before it can construct this private proof.

use std::path::Path;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use crate::creator_store::{canonical_json, database, digest, now_ms, valid_id};

const MAX_SCENE_BYTES: usize = 1024 * 1024;
const MAX_SAFE_REVISION: u64 = 9_007_199_254_740_991;

// Deliberately private: arbitrary callers cannot convert client claims into
// review proof. Only tests construct this until the W00 gate is complete.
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

fn commit_reviewed_scene(home: &Path, actor: &str, operation_id: &str, proof: &ReviewedScene) -> Result<Value, &'static str> {
    if !valid_id(actor) || !valid_id(operation_id) || !valid_id(&proof.city_id) || !valid_id(&proof.candidate_id)
        || proof.base_revision >= MAX_SAFE_REVISION || proof.candidate_revision > MAX_SAFE_REVISION {
        return Err("city_scene_identity_invalid");
    }
    // The future proof constructor must bind this to the authenticated Host
    // principal after review. An idempotency key is not an authorization grant.
    if proof.reviewed_actor != actor { return Err("permission_denied"); }
    let request_hash = digest(&canonical_json(&json!({"kind":"city.scene.commit.v1","cityId":proof.city_id,
        "candidateId":proof.candidate_id,"candidateRevision":proof.candidate_revision,"baseRevision":proof.base_revision,
        "sceneDigest":proof.scene_digest})).map_err(|_| "city_scene_invalid")?);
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
    let result = json!({"cityId":proof.city_id,"revision":next,"sceneDigest":proof.scene_digest,"runtimeStatus":"not_loaded"});
    let result_json = canonical_json(&result).map_err(|_| "city_scene_invalid")?;
    tx.execute("INSERT INTO creator_city_operations(actor_id,operation_id,operation_hash,city_id,result_json,created_at_ms) VALUES(?1,?2,?3,?4,?5,?6)",
        params![actor,operation_id,request_hash,proof.city_id,result_json,now]).map_err(|_| "creator_store_unavailable")?;
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    Ok(result)
}

#[cfg(test)]
mod tests {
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
}
