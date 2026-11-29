//! 真机验收驱动（十步清单步骤④⑥的数据面）：对验收工作区跑候选链全流程
//! fork → 修改 → 构建 → 无头测试 verdict → awaiting-review。
//!
//! 门控：设置 `AGENT_VITALS_ACCEPTANCE_HOME` 与 `AGENT_VITALS_ACCEPTANCE_WORKSPACE` 后，
//! 候选链还要求 `AGENT_VITALS_ACCEPTANCE_CITY_ID`、`AGENT_VITALS_ACCEPTANCE_CITY_REVISION`
//! 及从同一 Host 冻结快照取得的 `AGENT_VITALS_ACCEPTANCE_SNAPSHOT_DIGEST`。
//! 人工接受有单独的候选 ID 门控。普通 `cargo test` 不修改验收数据。
//! 证据 JSON 落 `AGENT_VITALS_ACCEPTANCE_EVIDENCE`（缺省 /tmp）。

use serde_json::{json, Value};

fn acceptance_home() -> Option<std::path::PathBuf> {
    let home = std::env::var("AGENT_VITALS_ACCEPTANCE_HOME").ok()?;
    if home.trim().is_empty() { return None; }
    Some(std::path::PathBuf::from(home))
}

fn dispatch(name: &str, args: &Value) -> Result<Value, agent_vitals_mcp::mcp::ToolError> {
    let home = acceptance_home().expect("acceptance home gate");
    agent_vitals_mcp::mcp::dispatch_with_permissions_options(name, args, &home, true, false)
        .map(|value| value["data"].clone())
}

fn check_city_test_evidence(
    tested: &Value, expected_source: &Value, candidate_id: &str, build_id: &str, scenario: &Value,
) -> Result<(), &'static str> {
    let telemetry = &tested["telemetry"];
    if &tested["source"] != expected_source
        || tested["worldSnapshotDigest"] != expected_source["snapshotDigest"]
        || ["cityId", "cityRevision", "snapshotDigest"].iter().any(|&key| telemetry[key] != expected_source[key])
    {
        return Err("test must record and actually run the requested Host-frozen City snapshot");
    }
    if tested["candidateId"] != candidate_id || tested["buildId"] != build_id
        || tested["scenarioId"] != scenario["scenarioId"] || tested["executionOk"] != true || tested["verdict"] != "passed"
    {
        return Err("the exact candidate build and scenario must pass");
    }
    let expected = scenario["assertions"].as_array().expect("acceptance scenario assertions");
    let actual = tested["assertions"].as_array().ok_or("test did not return assertions")?;
    if actual.len() != expected.len() || !expected.iter().all(|entry| actual.iter().any(|result|
        result["id"] == entry["id"] && result["kind"] == entry["kind"] && result["status"] == "passed"))
    {
        return Err("all requested assertions must return passed");
    }
    if telemetry["counters"]["errors"].as_u64() != Some(0) {
        return Err("runner telemetry must report zero errors");
    }
    Ok(())
}

#[test]
fn acceptance_candidate_chain_round1() {
    if acceptance_home().is_none() {
        eprintln!("skip: AGENT_VITALS_ACCEPTANCE_HOME not set");
        return;
    }
    let workspace_id = std::env::var("AGENT_VITALS_ACCEPTANCE_WORKSPACE")
        .expect("AGENT_VITALS_ACCEPTANCE_WORKSPACE must name the acceptance workspace");
    let city_id = std::env::var("AGENT_VITALS_ACCEPTANCE_CITY_ID").expect("a saved City ID is required");
    let city_revision = std::env::var("AGENT_VITALS_ACCEPTANCE_CITY_REVISION")
        .expect("the saved City revision is required").parse::<u64>().expect("City revision must be an integer");
    let snapshot_digest = std::env::var("AGENT_VITALS_ACCEPTANCE_SNAPSHOT_DIGEST")
        .expect("the Host-frozen City snapshot digest is required");
    assert!(snapshot_digest.strip_prefix("sha256:").is_some_and(|hex| hex.len() == 64
        && hex.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))), "invalid snapshot digest");
    let expected_source = json!({"source":"city","cityId":city_id,"cityRevision":city_revision,"snapshotDigest":snapshot_digest});
    let evidence_dir = std::path::PathBuf::from(
        std::env::var("AGENT_VITALS_ACCEPTANCE_EVIDENCE")
            .unwrap_or_else(|_| "/tmp/acceptance-evidence".into()),
    );
    std::fs::create_dir_all(&evidence_dir).unwrap();
    let mut evidence = json!({ "workspaceId": workspace_id, "round": 1, "expectedSource": expected_source, "steps": [] });
    let mut record = |step: &str, payload: Value| {
        evidence["steps"].as_array_mut().unwrap().push(json!({"step": step, "result": payload}));
        std::fs::write(evidence_dir.join("candidate-chain-round1.json"),
            serde_json::to_vec_pretty(&evidence).unwrap()).unwrap();
    };

    // ① 现势基线摘要（expectedBaseRevision CAS 的锚）。
    let info = dispatch("creator_code_workspace_info", &json!({"workspaceId": workspace_id})).unwrap();
    let base_revision = info["gameRevision"].as_str().unwrap().to_owned();
    println!("base revision: {base_revision}");
    record("baseline", info.clone());

    // ② 候选 fork（PR09：基线全树副本，读写绑定 candidateId+baseRevision）。
    let created = dispatch("creator_code_candidate_create", &json!({
        "workspaceId": workspace_id, "expectedBaseRevision": base_revision,
        "operationId": format!("acceptance-round-{}", base_revision),
        "title": "TD v2：HUD 标题 + 敌速 20%",
    })).unwrap();
    let candidate_id = created["candidateId"].as_str().unwrap().to_owned();
    assert_eq!(created["status"], "draft");
    println!("candidate: {candidate_id}");
    record("candidate_create", created.clone());

    // ③ 候选内读取 TD 源码（CAS 基线 = 候选 revision）。
    let source = dispatch("creator_code_file_read",
        &json!({"workspaceId": workspace_id, "candidateId": candidate_id, "relativePath": "src/index.ts"})).unwrap();
    let content = source["content"].as_str().unwrap().to_owned();
    let candidate_revision = source["candidateRevision"].as_str().unwrap().to_owned();

    // ④ 修改：HUD 加 "Tower Defense v2"（断言面）+ 敌速放慢 20%。幂等重放时
    // 候选已含修改（PR09：同 operationId 返回同一候选）——检测到即跳过写入。
    let already_modified = content.contains("Tower Defense v2") && content.contains("ENEMY_SPEED * 0.8 * dt");
    let written = if already_modified {
        println!("modifications already present (idempotent replay); skipping write");
        json!({"candidateRevision": candidate_revision, "replayed": true})
    } else {
        let mut modified = content.replace(
            "      context.ui.setHud({\n        wave,",
            "      context.ui.setHud({\n        version: \"Tower Defense v2\",\n        wave,");
        assert!(modified != content, "HUD anchor not found; template drift?");
        modified = modified.replace("let remaining = ENEMY_SPEED * dt;", "let remaining = ENEMY_SPEED * 0.8 * dt;");
        assert!(modified != content, "speed anchor not found");
        dispatch("creator_code_file_write", &json!({
            "workspaceId": workspace_id, "candidateId": candidate_id,
            "relativePath": "src/index.ts", "content": modified,
            "expectedRevision": candidate_revision,
        })).unwrap()
    };
    assert!(written["candidateRevision"].is_string(), "write/read must return the candidate revision");
    record("file_write", written.clone());

    // ⑤ 构建候选（PR04 预算内真实 tsc/esbuild；sealed candidate:<id>:<digest>）。
    let built = dispatch("creator_code_build", &json!({"workspaceId": workspace_id, "candidateId": candidate_id})).unwrap();
    assert_eq!(built["status"], "succeeded", "build failed: {built}");
    let build_id = built["buildId"].as_str().unwrap().to_owned();
    println!("build: {build_id}");
    record("build", built.clone());

    // ⑥ 无头测试 + 场景断言（PR06）：三波清空 = outcome success；HUD 断言 v2 标题。
    let scenario = json!({
        "schemaVersion": 1, "scenarioId": "acceptance-td-v2", "maxTicks": 2400,
        "assertions": [
            {"id": "game-clears", "kind": "outcome", "expectOutcome": "success"},
            {"id": "hud-shows-v2", "kind": "hudFlag", "key": "version", "equals": "Tower Defense v2"},
            {"id": "no-runtime-errors", "kind": "counterEquals", "key": "errors", "value": 0},
        ],
    });
    let tested = dispatch("creator_code_test", &json!({
        "workspaceId": workspace_id, "buildId": build_id, "candidateId": candidate_id,
        "seed": 7, "ticks": 2400, "cityId": city_id, "cityRevision": city_revision,
        "scenario": serde_json::to_string(&scenario).unwrap(),
    })).unwrap();
    check_city_test_evidence(&tested, &expected_source, &candidate_id, &build_id, &scenario)
        .expect("City-backed scenario evidence");
    println!("verdict: passed; all requested assertions verified");
    let saved_test = dispatch("creator_code_test_record", &json!({"buildId":build_id})).unwrap();
    for field in ["buildId", "candidateId", "source", "worldSnapshotDigest", "scenarioId", "executionOk", "verdict", "assertions"] {
        assert_eq!(saved_test[field], tested[field], "persisted evidence differs at {field}");
    }
    assert_eq!(saved_test["workspaceRevision"], tested["gameRevision"]);
    record("test", tested);
    record("test_record", saved_test);

    // ⑦ 提交人工评审（awaiting-review；reviewBasis 诚实标注 tests-passed）。
    let submitted = dispatch("creator_code_candidate_submit", &json!({"candidateId": candidate_id})).unwrap();
    assert_eq!(submitted["status"], "awaiting-review");
    assert_eq!(submitted["reviewBasis"], "tests-passed");
    record("submit", submitted.clone());

    // 停在 awaiting-review：接受（CAS commit 回基线）或拒绝是用户决策（十步⑧）。
    println!("candidate {candidate_id} awaiting-review; build {build_id}; verdict passed");
}

/// 步骤⑧（用户决策"接受"）：CAS commit 回基线 + 幂等重放 + 基线前进核验。
#[test]
fn acceptance_commit_round1_user_accepted() {
    if acceptance_home().is_none() { eprintln!("skip"); return; }
    let Ok(candidate_id) = std::env::var("AGENT_VITALS_ACCEPTANCE_ACCEPT_CANDIDATE") else {
        eprintln!("skip: no explicitly accepted candidate ID");
        return;
    };
    let workspace_id = std::env::var("AGENT_VITALS_ACCEPTANCE_WORKSPACE").unwrap();
    let evidence_dir = std::path::PathBuf::from(std::env::var("AGENT_VITALS_ACCEPTANCE_EVIDENCE").unwrap_or_else(|_| "/tmp".into()));
    std::fs::create_dir_all(&evidence_dir).unwrap();

    let record = dispatch("creator_code_candidate_status", &json!({"candidateId":candidate_id})).unwrap();
    assert_eq!(record["workspaceId"], workspace_id, "reviewed candidate belongs to another workspace");
    assert_eq!(record["status"], "awaiting-review");
    let base = record["baseRevision"].as_str().unwrap().to_owned();

    // CAS commit：基线摘要必须仍是 fork 时的摘要。
    let committed = dispatch("creator_code_candidate_commit",
        &json!({"candidateId": record["candidateId"], "expectedBaseRevision": base})).unwrap();
    assert_eq!(committed["status"], "accepted", "{committed}");
    println!("committed: {}", committed);
    std::fs::write(evidence_dir.join("commit-round1.json"),
        serde_json::to_vec_pretty(&json!({"candidateId": record["candidateId"], "commit": committed})).unwrap()).unwrap();

    // 基线前进到候选内容（全树摘要 == 候选 revision）。
    let info = dispatch("creator_code_workspace_info", &json!({"workspaceId": workspace_id})).unwrap();
    assert_eq!(info["gameRevision"].as_str().unwrap(), committed["committedRevision"].as_str().unwrap(),
        "baseline tree must now be the committed candidate content");

    // 幂等重放：同参再 commit 返回同结果、不再换树（PR09 回执语义）。
    let replay = dispatch("creator_code_candidate_commit",
        &json!({"candidateId": record["candidateId"], "expectedBaseRevision": base})).unwrap();
    assert_eq!(replay, committed, "replay must return the original commit result");

    // 基线的源码确实包含修改（HUD v2 + 敌速 0.8）。
    let source = dispatch("creator_code_file_read",
        &json!({"workspaceId": workspace_id, "relativePath": "src/index.ts"})).unwrap();
    let text = source["content"].as_str().unwrap();
    assert!(text.contains("Tower Defense v2") && text.contains("ENEMY_SPEED * 0.8 * dt"));
    println!("baseline now carries the v2 modifications; commit verified idempotent");
}

#[test]
fn city_evidence_cannot_use_a_synthetic_run_or_an_inferred_snapshot() {
    let source = json!({"source":"city","cityId":"city-acceptance","cityRevision":4,"snapshotDigest":"sha256:pinned"});
    let scenario = json!({"scenarioId":"scenario","assertions":[{"id":"quiet","kind":"counterEquals"}]});
    let valid = json!({"source":source,"worldSnapshotDigest":source["snapshotDigest"],"candidateId":"candidate","buildId":"build",
        "executionOk":true,"verdict":"passed","scenarioId":"scenario","assertions":[{"id":"quiet","kind":"counterEquals","status":"passed"}],
        "telemetry":{"cityId":source["cityId"],"cityRevision":4,"snapshotDigest":source["snapshotDigest"],"counters":{"errors":0}}});
    let check = |value: &Value| check_city_test_evidence(value, &source, "candidate", "build", &scenario);
    assert_eq!(check(&valid), Ok(()));
    for (field, replacement) in [
        ("source", json!({"source":"synthetic"})), ("worldSnapshotDigest", json!("sha256:wrong")),
        ("assertions", json!([])), ("candidateId", json!("another-candidate")),
    ] {
        let mut invalid = valid.clone();
        invalid[field] = replacement;
        assert!(check(&invalid).is_err(), "{field}");
    }
    let mut inferred = valid.clone();
    inferred["telemetry"].as_object_mut().unwrap().remove("snapshotDigest");
    assert!(check(&inferred).is_err(), "a Host digest fallback cannot prove runner execution");
    let mut noisy = valid.clone();
    noisy["telemetry"]["counters"]["errors"] = json!(1);
    assert!(check(&noisy).is_err(), "passed verdict cannot hide runner errors");
}
