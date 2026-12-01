//! COMM-02.1：任务作用域的工具授权（Tool Grant）与 Host 核验的工具结果。
//!
//! 对应《COMM-02-TOOL-GRANT-CONTRACT.md》v0.2 与《COMM-02-VERIFIED-OUTCOME-CONTRACT.md》：
//! tool-driven 执行里，Agent 通过执行器拉起的 creator MCP server 自主调用工具。
//! 授权不由模型可改写的参数提供：Host 在任务进入 executing 时为**本轮**签发一张
//! grant（覆盖任务声明的全部作品 + 用户指定的参考作品），经该 server 进程的环境
//! 变量交给它；server 在每次 `tools/call` 前按 token 取回授权记录并核对能力层、
//! 作品作用域、TTL 与调用预算，任一不符即拒绝，然后把这次调用的真实结果记为
//! host-observed 的工具证据。回合结束（成功/失败/取消）即吊销。
//!
//! 不变量（Tool Grant Contract §1）：
//! - grant 只覆盖「只读」与「候选写」；commit / publish / install 不可授权，
//!   正式保存只走 Trusted Confirmation。
//! - 带 grant 的进程默认拒绝：不在授权范围内的工具一律 permission_denied。
//! - 读取分级（评审决定 2026-11-30）：公共面自动允许；任务作品与用户指定的
//!   参考作品自动允许；**其他私人作品不因工具只读而默认可读**。
//! - 回合结束后 Host 只认这里记录的工具证据判定结果；Agent 的最终文本（包括它
//!   自称「已保存」）不构成任何完成依据。
//! - 视口截图能力（capture）02.1 不授予：把画面交给远端模型需要用户逐次授权，
//!   Studio 现有「附上当前视口截图」勾选继续按原样工作（Host 侧生成，不经 grant）。

use std::path::Path;

use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::creator_session::{append_event, ensure_schema, new_id, notify_event_subscribers, open_db, sessions_db, valid_playtest_run_id};
use super::ToolError;

/// 执行器把 grant token 交给 creator MCP server 的环境变量名。
pub const GRANT_ENV: &str = "AGENT_VITALS_CREATOR_TASK_GRANT";
/// 一次 tool-driven 回合允许的工具调用上限；超出即拒绝，由 Host 核验已产出的工作。
/// 修复轮为同一任务签发新 grant，任务累计预算在 consume 时跨 grant 汇总核对。
pub const DEFAULT_MAX_TOOL_CALLS: i64 = 120;
/// 任务累计上限（合同 §2.1 `maxTaskToolCalls`；02.1 先按常量执行，待真实任务校准）。
pub const DEFAULT_MAX_TASK_TOOL_CALLS: i64 = 200;
/// 工具证据里结果投影的上限：只保留可核对的标识与结论，不搬运完整载荷。
const MAX_EVIDENCE_BYTES: usize = 16 * 1024;

/// 公共面读取：官方目录/模板/能力清单，与任何作品无关，始终允许。
const CATALOG_TOOLS: &[&str] = &[
    "creator_capabilities_list", "creator_template_list", "creator_game_type_list", "creator_vehicle_list",
];

/// 作品作用域读取：工具 → (所属作品种类, 作品 id 参数名)。放行范围 = grant 的
/// artifacts ∪ referenceArtifacts 中同种类且同 id 的条目。
const SCOPED_READ_TOOLS: &[(&str, &str, &str)] = &[
    ("creator_project_read", "creator-project", "projectId"),
    ("creator_scene_describe", "creator-project", "projectId"),
    ("creator_scene_inspect", "creator-project", "projectId"),
    ("creator_scene_validate", "creator-project", "projectId"),
    ("creator_city_read", "creator-city", "cityId"),
    ("creator_city_diagnostics", "creator-city", "cityId"),
    ("creator_city_scene_read", "creator-city", "cityId"),
    ("creator_city_view_status", "creator-city", "cityId"),
    ("creator_city_anchor_list", "creator-city", "cityId"),
    ("creator_story_project_read", "creator-story", "storyId"),
    ("creator_story_graph_inspect", "creator-story", "storyId"),
];

/// 候选写层：只产生短命预览/候选（可过期、可丢弃），不写正式作品。
/// 元组是 (工具, 所属作品种类, 作品 id 参数名)。种类与 id 必须同时命中 grant
/// 清单里的同一件作品；带 baseRevision 的工具还必须钉在该作品的 expectedRevision 上。
const CANDIDATE_TOOLS: &[(&str, &str, &str)] = &[
    ("creator_scene_preview", "creator-project", "projectId"),
    ("creator_city_edit_preview", "creator-city", "cityId"),
    ("creator_city_patch_preview", "creator-city", "cityId"),
    ("creator_city_scene_preview", "creator-city", "cityId"),
    ("creator_story_preview", "creator-story", "storyId"),
];

/// 交付工具：成功结果能充当任务的 Applied 证据（VerifiedOutcome §1）。
/// creator_city_scene_preview 只写候选、其正式提交被 Host 关闭（PR #65），在
/// 02.1 里作为 City 候选线的 Applied 证据来源；Rendered/Validated 与正式提交
/// 由 Trusted Confirmation + W05 回执在后续切片接入。
fn deliverable_kind(tool: &str) -> Option<&'static str> {
    match tool {
        "creator_scene_preview" => Some("creator-project"),
        "creator_city_edit_preview" | "creator_city_patch_preview" | "creator_city_scene_preview" => Some("creator-city"),
        "creator_story_preview" => Some("creator-story"),
        _ => None,
    }
}

fn artifact_id_key(kind: &str) -> Option<&'static str> {
    match kind {
        "creator-project" => Some("projectId"), "creator-city" => Some("cityId"), "creator-story" => Some("storyId"), _ => None,
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct TaskToolGrant {
    pub grant_id: String,
    pub token_hash: String,
    pub task_id: String,
    pub attempt: u64,
    pub plan_revision: u64,
    /// 任务声明的作品集合（合同 §3：每轮一张 grant 覆盖全部；02.1 的任务模型
    /// 是单工件，这里按合同存清单）。
    pub artifacts: Vec<Value>,
    /// 用户明确指定要参考的其他私人作品（分级读取的第二层）。
    pub reference_artifacts: Vec<Value>,
    pub max_tool_calls: i64,
    pub tool_calls: i64,
}

impl TaskToolGrant {
    /// 作品 id 是否在本 grant 的清单（artifacts ∪ reference）里且种类一致。
    fn covers(&self, kind: &str, id: &str) -> bool {
        let matches = |artifact: &Value| {
            artifact["kind"].as_str() == Some(kind)
                && artifact_id_key(kind).and_then(|key| artifact[key].as_str()) == Some(id)
        };
        self.artifacts.iter().any(&matches) || self.reference_artifacts.iter().any(&matches)
    }


    /// 作品的期望修订号（只在 artifacts 里找；参考作品不提供修订锚点）。
    fn expected_revision(&self, kind: &str, id: &str) -> Option<u64> {
        let matches = |artifact: &Value| {
            artifact["kind"].as_str() == Some(kind)
                && artifact_id_key(kind).and_then(|key| artifact[key].as_str()) == Some(id)
        };
        self.artifacts.iter().find(|artifact| matches(artifact))
            .and_then(|artifact| artifact["expectedRevision"].as_u64())
    }
}

fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|duration| duration.as_millis() as u64).unwrap_or(0)
}

fn storage_error(error: rusqlite::Error) -> ToolError { ToolError::new("storage_unavailable", error.to_string()) }

fn grants_db(data_home: &Path) -> Result<rusqlite::Connection, ToolError> {
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    Ok(db)
}

/// Host 在任务进入 executing 时签发，返回只交给执行器的 token。token 不进事件、
/// 不进日志：库里的主键是它的 SHA-256，模型即使看到 token 也无法伪造一条授权记录。
#[allow(clippy::too_many_arguments)]
pub fn issue(data_home: &Path, task_id: &str, plan_revision: u64, artifacts: &[Value], reference_artifacts: &[Value],
    attempt: u64, ttl_ms: u64, max_tool_calls: i64) -> Result<String, ToolError> {
    let mut db = grants_db(data_home)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(storage_error)?;
    let (token, _grant_id) = issue_in_tx(&tx, task_id, plan_revision, artifacts, reference_artifacts, attempt, ttl_ms, max_tool_calls)?;
    tx.commit().map_err(storage_error)?;
    Ok(token)
}

/// 事务内签发：任务流在置 executing 的同一事务里调用，保证「进入执行」与
/// 「授权存在」原子落盘。返回 (token, grant_id)——grant_id 同时写进本轮工具证据
/// （evidence.step_id），回合结果只认带本轮 grantId 的证据。
#[allow(clippy::too_many_arguments)]
pub fn issue_in_tx(tx: &rusqlite::Transaction<'_>, task_id: &str, plan_revision: u64, artifacts: &[Value],
    reference_artifacts: &[Value], attempt: u64, ttl_ms: u64, max_tool_calls: i64) -> Result<(String, String), ToolError> {
    let mut secret = [0u8; 32];
    getrandom::fill(&mut secret).map_err(|_| ToolError::new("creator_task_grant_unavailable", "Secure randomness is unavailable."))?;
    let token: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
    let grant_id = new_id("task-grant-");
    let now = now_ms();
    tx.execute(
        "INSERT INTO creator_task_tool_grants(token_hash,grant_id,task_id,attempt,plan_revision,artifacts_json,reference_json,max_tool_calls,tool_calls,expires_at_ms,revoked,created_at_ms)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,0,?9,0,?10)",
        rusqlite::params![sha256_hex(&token), grant_id, task_id, attempt as i64, plan_revision,
            json!(artifacts).to_string(), json!(reference_artifacts).to_string(),
            max_tool_calls.max(1), now.saturating_add(ttl_ms), now],
    ).map_err(storage_error)?;
    Ok((token, grant_id))
}

/// 取回授权记录：token 不存在、已吊销或已过期都返回 None（调用方按拒绝处理）。
pub fn load(data_home: &Path, token: &str, now: u64) -> Result<Option<TaskToolGrant>, ToolError> {
    let row = grants_db(data_home)?.query_row(
        "SELECT grant_id,task_id,attempt,plan_revision,artifacts_json,reference_json,max_tool_calls,tool_calls
         FROM creator_task_tool_grants WHERE token_hash=?1 AND revoked=0 AND expires_at_ms>?2",
        rusqlite::params![sha256_hex(token), now],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?,
            row.get::<_, String>(4)?, row.get::<_, String>(5)?, row.get::<_, i64>(6)?, row.get::<_, i64>(7)?)),
    ).optional().map_err(storage_error)?;
    let Some((grant_id, task_id, attempt, plan_revision, artifacts_json, reference_json, max_tool_calls, tool_calls)) = row else { return Ok(None) };
    let (Ok(artifacts), Ok(reference_artifacts)) = (serde_json::from_str::<Vec<Value>>(&artifacts_json), serde_json::from_str::<Vec<Value>>(&reference_json)) else {
        return Err(ToolError::new("creator_task_grant_invalid", "Task grant payloads are malformed."));
    };
    let attempt = u64::try_from(attempt).map_err(|_| ToolError::new("creator_task_grant_invalid", "Task grant has an invalid attempt."))?;
    let plan_revision = u64::try_from(plan_revision).map_err(|_| ToolError::new("creator_task_grant_invalid", "Task grant has an invalid plan revision."))?;
    Ok(Some(TaskToolGrant { grant_id, token_hash: sha256_hex(token), task_id, attempt, plan_revision, artifacts, reference_artifacts, max_tool_calls, tool_calls }))
}

/// 执行器拉起的 server 进程由环境变量得知自己的 grant；未设置即普通进程，行为不变。
pub fn token_from_env() -> Option<String> { std::env::var(GRANT_ENV).ok().filter(|token| !token.is_empty()) }

/// 纯函数：能力层 + 作品作用域 + 预算。不做 I/O，拒绝矩阵可以完整测一遍。
pub fn authorize(grant: &TaskToolGrant, tool: &str, args: &Value) -> Result<(), ToolError> {
    if grant.tool_calls >= grant.max_tool_calls {
        return Err(ToolError::new("creator_task_tool_budget_exhausted", format!(
            "This task's tool-call budget ({}) is used up; the Host will now verify the work produced so far.", grant.max_tool_calls)));
    }
    if CATALOG_TOOLS.contains(&tool) { return Ok(()); }
    // 作品作用域读取（分级）：id 必须命中任务作品或用户指定参考。
    if let Some((_, kind, id_key)) = SCOPED_READ_TOOLS.iter().find(|(name, _, _)| *name == tool) {
        let id = args[id_key].as_str().unwrap_or_default();
        if grant.covers(kind, id) { return Ok(()); }
        return Err(ToolError::new("creator_task_scope_mismatch", format!(
            "`{tool}` may only read the task's own artifacts or user-named references; other private works need an explicit reference grant.")));
    }
    // 候选写：种类与 id 命中同一件作品，baseRevision 钉在该作品的 expectedRevision。
    if let Some((_, tool_kind, id_key)) = CANDIDATE_TOOLS.iter().find(|(name, _, _)| *name == tool) {
        let id = args[id_key].as_str().unwrap_or_default();
        // 候选写只认任务自己的作品：参考作品（referenceArtifacts）只可读、不可写。
        let in_task_artifacts = grant.artifacts.iter().any(|artifact| {
            artifact["kind"].as_str() == Some(*tool_kind)
                && artifact_id_key(tool_kind).and_then(|key| artifact[key].as_str()) == Some(id)
        });
        if !in_task_artifacts {
            return Err(ToolError::new("creator_task_scope_mismatch", format!(
                "`{tool}` must target one of the task's own artifacts; references are read-only and other works are outside this task's grant.")));
        }
        if let Some(revision) = args.get("baseRevision") {
            let expected = grant.expected_revision(tool_kind, id);
            if revision.as_u64().is_none() || revision.as_u64() != expected {
                return Err(ToolError::new("revision_conflict", format!("`{tool}` must use the task's expected revision; the artifact scope of this grant is fixed.")));
            }
        }
        return Ok(());
    }
    // 默认拒绝：commit / publish / install / 截图 / 任务面 / 数据面等一律不授权。
    Err(ToolError::new("permission_denied", format!(
        "`{tool}` is not granted to this task. The grant covers read tools and candidate previews only; saving stays with the user's confirmation in Studio.")))
}

/// 执行工具前原子地占用一次预算（本轮 + 任务累计）。累计统计**包含已吊销的
/// 历史 grant**——吊销只关闭未来的调用，不抹掉已发生的用量，否则修复轮等于
/// 免费重置任务预算（评审 P0）。递增与累计检查在同一个事务里完成；超限时
/// 回滚递增（被拒的调用不占预算）并给出具体拒绝原因。
pub fn consume(data_home: &Path, grant: &TaskToolGrant, now: u64) -> Result<(), ToolError> {
    let mut db = grants_db(data_home)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(storage_error)?;
    let used = tx.execute(
        "UPDATE creator_task_tool_grants SET tool_calls=tool_calls+1 WHERE token_hash=?1 AND revoked=0 AND expires_at_ms>?2 AND tool_calls<max_tool_calls",
        rusqlite::params![grant.token_hash, now],
    ).map_err(storage_error)?;
    if used == 1 {
        let task_total: i64 = tx.query_row(
            "SELECT COALESCE(SUM(tool_calls),0) FROM creator_task_tool_grants WHERE task_id=?1",
            [&grant.task_id], |row| row.get(0)).map_err(storage_error)?;
        if task_total <= DEFAULT_MAX_TASK_TOOL_CALLS {
            tx.commit().map_err(storage_error)?;
            return Ok(());
        }
        tx.rollback().map_err(storage_error)?;
        return Err(ToolError::new("creator_task_tool_budget_exhausted", format!(
            "This task's total tool-call budget ({DEFAULT_MAX_TASK_TOOL_CALLS} across repair rounds) is used up; the Host will now verify the work produced so far.")));
    }
    tx.rollback().map_err(storage_error)?;
    let state = db.query_row("SELECT tool_calls,max_tool_calls,revoked FROM creator_task_tool_grants WHERE token_hash=?1", [&grant.token_hash],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?))).optional().map_err(storage_error)?;
    Err(match state {
        None => ToolError::new("creator_task_grant_invalid", "The task grant no longer exists."),
        Some((_, _, revoked)) if revoked != 0 => ToolError::new("creator_task_grant_revoked", "This task's grant was revoked; the execution is over."),
        Some((calls, max_tool_calls, _)) if calls >= max_tool_calls => ToolError::new("creator_task_tool_budget_exhausted",
            format!("This task's tool-call budget ({max_tool_calls}) is used up; the Host will now verify the work produced so far.")),
        Some(_) => ToolError::new("creator_task_grant_expired", "This task's grant expired; the execution is over."),
    })
}

/// 把一次真实工具调用的结果写成 host-observed 证据。成功与失败都记：失败同样是
/// 宿主观察到的事实。ok / code 来自 dispatch 的真实返回，不是 Agent 的自述。
pub fn record_outcome(data_home: &Path, grant: &TaskToolGrant, tool: &str, result: &Result<Value, ToolError>) -> Result<(), ToolError> {
    let (ok, code, projected) = match result {
        Ok(value) => {
            let projected = project_result(value);
            // 投影仍超出预算时只留「有结果」的事实，不搬细节。
            (true, Value::Null, if projected.to_string().len() <= MAX_EVIDENCE_BYTES { projected } else { json!({"truncated":true}) })
        }
        Err(error) => (false, json!(error.code), Value::Null),
    };
    let summary = match result {
        Ok(_) => format!("工具调用 {tool}：成功"),
        Err(error) => format!("工具调用 {tool}：未通过（{}）", error.code),
    };
    let mut db = grants_db(data_home)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(storage_error)?;
    tx.execute("INSERT INTO creator_studio_task_evidence(evidence_id,task_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data_json,created_at_ms)
        VALUES(?1,?2,?3,?4,'tool-call','tool-call','host-observed',?5,?6,?7)",
        rusqlite::params![new_id("evidence-"), grant.task_id, grant.plan_revision, grant.grant_id, summary, json!({"tool":tool,"ok":ok,"code":code,"grantId":grant.grant_id,"result":projected}).to_string(), now_ms()])
        .map_err(storage_error)?;
    // 时间线上给一条有界的 host-observed 进度（与 Agent 上报的工具调用事件区分信任级）。
    let mut event_data = json!({"toolResult":{"tool":tool,"ok":ok,"code":code}});
    for key in ["previewId", "baseRevision", "candidateId", "candidateRevision"] {
        if let Some(value) = projected.get(key) { event_data["toolResult"][key] = value.clone(); }
    }
    append_event(&tx, &grant.task_id, "progress", "host", "host-observed", &summary, &event_data)?;
    tx.commit().map_err(storage_error)?;
    notify_event_subscribers();
    Ok(())
}

/// 结果投影：只留可核对的标识与结论，不把完整载荷（场景/故事文档、差异明细）搬进证据。
fn project_result(value: &Value) -> Value {
    let data = value.get("data").unwrap_or(value);
    let mut out = serde_json::Map::new();
    for key in ["previewId", "baseRevision", "validation", "validationStatus", "status", "candidateId", "candidateRevision", "sceneDigest", "expiresInMs"] {
        if let Some(item) = data.get(key).filter(|item| !item.is_null() && item.to_string().len() <= 512) { out.insert(key.to_owned(), item.clone()); }
    }
    for key in ["candidateRef", "checks"] {
        if let Some(item) = data.get(key).filter(|item| item.is_object() && item.to_string().len() <= 1024) { out.insert(key.to_owned(), item.clone()); }
    }
    Value::Object(out)
}

/// Studio 桥交来的渲染回执（W05 `SceneRenderReceipt` 经 `CitySceneCandidateController`
/// 绑定 Host 候选值后的形状）。这里只做**形状**校验；回执与候选的逐字段一致由
/// `record_render_evidence` 对照候选证据完成。Agent 侧永远到不了这条路径。
#[derive(Clone, Debug)]
pub struct RenderReceipt {
    pub city_id: String,
    pub preview_id: String,
    pub candidate_id: String,
    pub base_revision: u64,
    pub candidate_revision: u64,
    pub scene_digest: String,
    pub generation: u64,
    pub frame_id: u64,
    pub rendered_entity_ids: Vec<String>,
}

pub fn parse_render_receipt(value: &Value) -> Result<RenderReceipt, ToolError> {
    let invalid = || ToolError::new("city_scene_receipt_invalid", "Renderer receipt is malformed.");
    let id = |key: &str| -> Result<String, ToolError> {
        value.get(key).and_then(Value::as_str).filter(|text| !text.is_empty() && text.len() <= 256).map(str::to_owned).ok_or_else(invalid)
    };
    let number = |key: &str| -> Result<u64, ToolError> { value.get(key).and_then(Value::as_u64).ok_or_else(invalid) };
    let generation = number("generation")?;
    // 字段名与 Studio 的 CitySceneRenderReceiptV1（W05 wire 形状）一致：camelCase。
    let frame_id = number("frameId")?;
    if generation == 0 || frame_id == 0 { return Err(invalid()); }
    if value.get("status").and_then(Value::as_str) != Some("rendered") { return Err(invalid()); }
    if let Some(errors) = value.get("errors") {
        if errors.as_array().is_some_and(|items| !items.is_empty()) {
            return Err(ToolError::new("city_scene_receipt_errors", "The renderer reported errors for this frame."));
        }
    }
    let rendered_entity_ids: Vec<String> = value.get("renderedEntityIds").and_then(Value::as_array)
        .map(|ids| ids.iter().filter_map(Value::as_str).filter(|id| !id.is_empty() && id.len() <= 256).map(str::to_owned).collect())
        .unwrap_or_default();
    if rendered_entity_ids.len() > 10_000 { return Err(invalid()); }
    Ok(RenderReceipt {
        city_id: id("cityId")?, preview_id: id("previewId")?, candidate_id: id("candidateId")?,
        base_revision: number("baseRevision")?, candidate_revision: number("candidateRevision")?,
        scene_digest: id("sceneDigest")?, generation, frame_id, rendered_entity_ids,
    })
}

/// 把 Studio 桥交来的渲染回执落成任务的 `render` 证据（VerifiedOutcome §4、§6）。
///
/// 绑定检查：回执必须与本任务**本轮**记录的 City 候选 Applied 证据逐字段一致——
/// cityId / candidateId / candidateRevision / baseRevision / sceneDigest 全部对上，
/// 旧 generation、别的候选、别的任务的回执一概 `city_scene_receipt_mismatch`。
/// 只能由 Studio 桥（可信通道）调用；MCP 面不暴露这个入口。
pub fn record_render_evidence(data_home: &Path, task_id: &str, plan_revision: u64, grant_id: &str,
    receipt: &RenderReceipt) -> Result<String, ToolError> {
    let mut db = grants_db(data_home)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(storage_error)?;
    let matched = {
        let mut statement = tx.prepare("SELECT data_json FROM creator_studio_task_evidence
            WHERE task_id=?1 AND plan_revision=?2 AND kind='tool-call' AND trust_level='host-observed' AND step_id=?3 ORDER BY created_at_ms DESC,rowid DESC").map_err(storage_error)?;
        let rows = statement.query_map(rusqlite::params![task_id, plan_revision, grant_id], |row| row.get::<_, String>(0)).map_err(storage_error)?;
        let mut matched = false;
        for row in rows {
            let data_json = row.map_err(storage_error)?;
            let Ok(data) = serde_json::from_str::<Value>(&data_json) else { continue };
            if data["ok"] != true || data["tool"].as_str() != Some("creator_city_scene_preview") { continue; }
            let result = &data["result"];
            let candidate = &result["candidateRef"];
            if candidate["cityId"].as_str() == Some(receipt.city_id.as_str())
                && candidate["candidateId"].as_str() == Some(receipt.candidate_id.as_str())
                && candidate["candidateRevision"].as_u64() == Some(receipt.candidate_revision)
                && candidate["baseRevision"].as_u64() == Some(receipt.base_revision)
                && candidate["sceneDigest"].as_str() == Some(receipt.scene_digest.as_str())
                && result["previewId"].as_str() == Some(receipt.preview_id.as_str()) {
                matched = true;
                break;
            }
        }
        matched
    };
    if !matched {
        return Err(ToolError::new("city_scene_receipt_mismatch",
            "The receipt does not match any City scene candidate this task produced in the current round."));
    }
    let evidence_id = new_id("evidence-");
    tx.execute("INSERT INTO creator_studio_task_evidence(evidence_id,task_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data_json,created_at_ms)
        VALUES(?1,?2,?3,?4,'render','render','host-observed',?5,?6,?7)",
        rusqlite::params![evidence_id, task_id, plan_revision, grant_id, "渲染回执已与候选核对",
            json!({"cityId":receipt.city_id,"previewId":receipt.preview_id,"candidateId":receipt.candidate_id,
                "baseRevision":receipt.base_revision,"candidateRevision":receipt.candidate_revision,
                "sceneDigest":receipt.scene_digest,"generation":receipt.generation,"frameId":receipt.frame_id,
                "status":"rendered","renderedEntityIds":receipt.rendered_entity_ids,"errors":[]}).to_string(), now_ms()])
        .map_err(storage_error)?;
    append_event(&tx, task_id, "progress", "host", "host-observed", "渲染回执已与候选核对",
        &json!({"rendered":{"candidateId":receipt.candidate_id,"candidateRevision":receipt.candidate_revision,"generation":receipt.generation}}))?;
    tx.commit().map_err(storage_error)?;
    notify_event_subscribers();
    Ok(evidence_id)
}

pub struct ToolOutcome { pub tool: String, pub preview_id: String, pub result: Value, pub evidence_id: String }

/// 回合结束后由 Host 调用：只认本轮执行期间记录的、与任务作品种类和期望修订号
/// 绑定的交付工具成功证据，取最新一条。没有则 None——调用方按 preview_required
/// 如实收尾（VerifiedOutcome：no-evidence）。
pub fn verified_outcome(tx: &rusqlite::Transaction<'_>, task_id: &str, plan_revision: u64, grant_id: &str, artifact: &Value) -> Result<Option<ToolOutcome>, ToolError> {
    let kind = artifact["kind"].as_str().unwrap_or_default();
    // 轮次边界由 grantId（evidence.step_id）构造性保证：只有本轮签发的 grant 产出的
    // 证据参与判定，跨轮/跨任务的迟到证据结构上进不来。
    let mut statement = tx.prepare("SELECT evidence_id,data_json FROM creator_studio_task_evidence
        WHERE task_id=?1 AND plan_revision=?2 AND kind='tool-call' AND trust_level='host-observed' AND step_id=?3 ORDER BY created_at_ms DESC,rowid DESC").map_err(storage_error)?;
    let rows = statement.query_map(rusqlite::params![task_id, plan_revision, grant_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(storage_error)?;
    for row in rows {
        let (evidence_id, data_json) = row.map_err(storage_error)?;
        let Ok(data) = serde_json::from_str::<Value>(&data_json) else { continue };
        let Some(tool) = data["tool"].as_str() else { continue };
        if data["ok"] != true || deliverable_kind(tool) != Some(kind) { continue; }
        let result = &data["result"];
        let Some(preview_id) = result["previewId"].as_str().filter(|id| valid_playtest_run_id(id)) else { continue };
        if result["baseRevision"].as_u64().is_none() || result["baseRevision"].as_u64() != artifact["expectedRevision"].as_u64() { continue; }
        return Ok(Some(ToolOutcome { tool: tool.to_owned(), preview_id: preview_id.to_owned(), result: result.clone(), evidence_id }));
    }
    Ok(None)
}

/// 回合结束（成功、失败或取消）后吊销该任务的全部 grant：迟到的调用一律拒绝。
pub fn revoke(data_home: &Path, task_id: &str) -> Result<(), ToolError> {
    grants_db(data_home)?.execute("UPDATE creator_task_tool_grants SET revoked=1 WHERE task_id=?1", [task_id]).map_err(storage_error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_home() -> std::path::PathBuf {
        let home = std::env::temp_dir().join(format!("task-grants-{}-{}", std::process::id(), new_id("")));
        std::fs::create_dir_all(&home).unwrap();
        home
    }

    fn project_artifact() -> Value { json!({"kind":"creator-project","projectId":"project-1","expectedRevision":3}) }

    fn project_grant(home: &Path) -> (String, TaskToolGrant) {
        let token = issue(home, "task-1", 1, &[project_artifact()], &[], 1, 60_000, DEFAULT_MAX_TOOL_CALLS).unwrap();
        let grant = load(home, &token, now_ms()).unwrap().expect("grant loads");
        (token, grant)
    }

    #[test]
    fn authorize_allows_tiered_reads_and_scoped_candidate_writes_only() {
        let home = temp_home();
        let reference = json!({"kind":"creator-city","cityId":"city-ref","expectedRevision":9});
        let token = issue(&home, "task-1", 1, &[project_artifact()], &[reference], 1, 60_000, DEFAULT_MAX_TOOL_CALLS).unwrap();
        let grant = load(&home, &token, now_ms()).unwrap().unwrap();
        // 公共面始终允许。
        for tool in ["creator_capabilities_list", "creator_template_list"] {
            assert!(authorize(&grant, tool, &json!({})).is_ok(), "{tool}");
        }
        for tool in ["creator_layout_list", "creator_story_projects_list", "creator_project_list", "creator_operation_status"] {
            assert_eq!(authorize(&grant, tool, &json!({})).unwrap_err().code, "permission_denied", "{tool}");
        }
        // 任务自己的作品允许读；用户指定的参考作品允许读。
        assert!(authorize(&grant, "creator_project_read", &json!({"projectId":"project-1"})).is_ok());
        assert!(authorize(&grant, "creator_city_read", &json!({"cityId":"city-ref"})).is_ok());
        // 其他私人作品：只读也不放行（评审决定：分级读取）。
        assert_eq!(authorize(&grant, "creator_city_read", &json!({"cityId":"city-other"})).unwrap_err().code, "creator_task_scope_mismatch");
        assert_eq!(authorize(&grant, "creator_project_read", &json!({"projectId":"project-2"})).unwrap_err().code, "creator_task_scope_mismatch");
        // 候选写：命中任务作品 + 修订号。
        assert!(authorize(&grant, "creator_scene_preview", &json!({"projectId":"project-1","baseRevision":3,"operations":[{}]})).is_ok());
        assert_eq!(authorize(&grant, "creator_scene_preview", &json!({"projectId":"project-1","baseRevision":2})).unwrap_err().code, "revision_conflict");
        // 参考作品只可读，不可写。
        assert_eq!(authorize(&grant, "creator_city_scene_preview", &json!({"cityId":"city-ref","baseRevision":9,"operations":[{}]})).unwrap_err().code, "creator_task_scope_mismatch");
        // 默认拒绝：提交/发布/安装/截图/任务面/数据面都不在 grant 里。
        for tool in ["creator_project_commit", "creator_project_publish", "creator_city_edit_commit", "creator_city_scene_commit",
            "creator_story_install_commit", "creator_scene_capture", "creator_city_capture", "creator_task_execute",
            "creator_experience_install", "creator_code_file_write", "sessions_search", "im_publish", "creator_city_view"] {
            assert_eq!(authorize(&grant, tool, &json!({"projectId":"project-1"})).unwrap_err().code, "permission_denied", "{tool}");
        }
        // 预算用尽后连只读也不放行。
        let spent = TaskToolGrant { tool_calls: DEFAULT_MAX_TOOL_CALLS, ..grant.clone() };
        assert_eq!(authorize(&spent, "creator_project_read", &json!({})).unwrap_err().code, "creator_task_tool_budget_exhausted");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn grant_lifecycle_is_bound_to_token_ttl_and_revocation() {
        let home = temp_home();
        let (token, grant) = project_grant(&home);
        assert_eq!(grant.task_id, "task-1");
        assert_eq!(grant.plan_revision, 1);
        assert_eq!(grant.attempt, 1);
        assert!(grant.grant_id.starts_with("task-grant-"));
        assert_eq!(grant.max_tool_calls, DEFAULT_MAX_TOOL_CALLS);
        // 库里只有 SHA-256，没有 token 本身。
        let stored: Vec<String> = grants_db(&home).unwrap().prepare("SELECT token_hash FROM creator_task_tool_grants").unwrap()
            .query_map(rusqlite::params![], |row| row.get::<_, String>(0)).unwrap().map(|row| row.unwrap()).collect();
        assert!(stored.iter().all(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())));
        assert!(!stored.contains(&token));
        assert!(stored.contains(&sha256_hex(&token)));
        assert_eq!(load(&home, "not-the-token", now_ms()).unwrap(), None);
        assert_eq!(load(&home, "", now_ms()).unwrap(), None);
        // 过期即失效。
        assert_eq!(load(&home, &token, now_ms() + 120_000).unwrap(), None);
        // 吊销后失效，且预算也无法再占用。
        let short = issue(&home, "task-2", 1, &[project_artifact()], &[], 1, 60_000, 2).unwrap();
        revoke(&home, "task-2").unwrap();
        assert_eq!(load(&home, &short, now_ms()).unwrap(), None);
        let still = load(&home, &token, now_ms()).unwrap().unwrap();
        assert_eq!(consume(&home, &TaskToolGrant { token_hash: sha256_hex(&short), ..still.clone() }, now_ms()).unwrap_err().code, "creator_task_grant_revoked");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn consume_enforces_the_round_and_task_budgets() {
        let home = temp_home();
        let artifact = json!({"kind":"creator-story","storyId":"story-1","expectedRevision":2});
        let token = issue(&home, "task-3", 4, std::slice::from_ref(&artifact), &[], 1, 60_000, 2).unwrap();
        let grant = load(&home, &token, now_ms()).unwrap().unwrap();
        consume(&home, &grant, now_ms()).unwrap();
        consume(&home, &grant, now_ms()).unwrap();
        assert_eq!(consume(&home, &grant, now_ms()).unwrap_err().code, "creator_task_tool_budget_exhausted");
        // 修复轮新 grant：轮预算重置，但任务累计仍在同一账本里核对。
        let repair = issue(&home, "task-3", 4, std::slice::from_ref(&artifact), &[], 2, 60_000, 2).unwrap();
        let repair_grant = load(&home, &repair, now_ms()).unwrap().unwrap();
        consume(&home, &repair_grant, now_ms()).unwrap();
        // 0 预算的 grant 至少允许一次调用，避免把回合变成无声的空转。
        let floor = issue(&home, "task-4", 1, std::slice::from_ref(&artifact), &[], 1, 60_000, 0).unwrap();
        assert_eq!(load(&home, &floor, now_ms()).unwrap().unwrap().max_tool_calls, 1);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn outcomes_are_recorded_as_host_observed_bounded_evidence() {
        let home = temp_home();
        let (_, grant) = project_grant(&home);
        let bulky = json!({"ok":true,"data":{"previewId":"preview-1","baseRevision":3,"validation":"passed",
            "document":{"scene":"x".repeat(50_000)},"operations":[json!({"op":"scene.object.upsert"})]}});
        record_outcome(&home, &grant, "creator_scene_preview", &Ok(bulky)).unwrap();
        record_outcome(&home, &grant, "creator_scene_validate", &Err(ToolError::new("creator_preview_invalid", "diagnostics"))).unwrap();
        let db = grants_db(&home).unwrap();
        let mut statement = db.prepare("SELECT kind,trust_level,summary,data_json FROM creator_studio_task_evidence WHERE task_id='task-1' ORDER BY rowid").unwrap();
        let rows: Vec<(String, String, String, String)> = statement.query_map(rusqlite::params![], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).unwrap()
            .map(|row| row.unwrap()).collect();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, "tool-call"); assert_eq!(rows[0].1, "host-observed");
        let data: Value = serde_json::from_str(&rows[0].3).unwrap();
        assert_eq!(data["ok"], true); assert_eq!(data["result"]["previewId"], "preview-1"); assert_eq!(data["result"]["baseRevision"], 3);
        assert_eq!(data["grantId"], grant.grant_id);
        assert!(data["result"].get("document").is_none(), "full payloads stay out of evidence");
        assert!(rows[0].3.len() < MAX_EVIDENCE_BYTES);
        let failed: Value = serde_json::from_str(&rows[1].3).unwrap();
        assert_eq!(failed["ok"], false); assert_eq!(failed["code"], "creator_preview_invalid");
        let event = db.query_row("SELECT kind,source,trust_level FROM creator_task_events WHERE task_id='task-1' LIMIT 1", rusqlite::params![],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))).unwrap();
        assert_eq!(event.0, "progress"); assert_eq!(event.1, "host"); assert_eq!(event.2, "host-observed");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn verified_outcome_only_trusts_latest_deliverable_for_this_artifact_and_round() {
        let home = temp_home();
        let artifact = project_artifact();
        let token = issue(&home, "task-5", 2, std::slice::from_ref(&artifact), &[], 2, 60_000, DEFAULT_MAX_TOOL_CALLS).unwrap();
        let grant = load(&home, &token, now_ms()).unwrap().unwrap();
        let preview = |id: &str, revision: u64| Ok(json!({"ok":true,"data":{"previewId":id,"baseRevision":revision}}));
        let since = now_ms();
        record_outcome(&home, &grant, "creator_scene_preview", &preview("preview-stale", 2)).unwrap();
        record_outcome(&home, &grant, "creator_scene_preview", &Err(ToolError::new("creator_preview_invalid", "x"))).unwrap();
        record_outcome(&home, &grant, "creator_scene_validate", &Ok(json!({"ok":true,"data":{"previewId":"not-a-preview"}}))).unwrap();
        record_outcome(&home, &grant, "creator_scene_preview", &preview("preview-ok", 3)).unwrap();
        // City 线：scene 候选是 City 工件的交付证据（02.1；Rendered/提交门在后续切片）。
        let city = json!({"kind":"creator-city","cityId":"city-1","expectedRevision":4});
        let city_token = issue(&home, "task-6", 1, std::slice::from_ref(&city), &[], 1, 60_000, DEFAULT_MAX_TOOL_CALLS).unwrap();
        let city_grant = load(&home, &city_token, now_ms()).unwrap().unwrap();
        record_outcome(&home, &city_grant, "creator_city_scene_preview",
            &Ok(json!({"ok":true,"data":{"previewId":"city-scene-preview-1","baseRevision":4,"candidateRef":{"candidateId":"c","baseRevision":4}}}))).unwrap();
        // 所有写入完成后再开读事务：SQLite 的读事务会挡住同一进程里后续的写入。
        let db = grants_db(&home).unwrap();
        let tx = db.unchecked_transaction().unwrap();
        let outcome = verified_outcome(&tx, "task-5", 2, &grant.grant_id, &artifact).unwrap().expect("deliverable found");
        assert_eq!(outcome.preview_id, "preview-ok"); assert_eq!(outcome.tool, "creator_scene_preview");
        assert!(verified_outcome(&tx, "task-other", 2, &grant.grant_id, &artifact).unwrap().is_none());
        assert!(verified_outcome(&tx, "task-5", 1, &grant.grant_id, &artifact).unwrap().is_none());
        assert!(verified_outcome(&tx, "task-5", 2, &grant.grant_id, &city).unwrap().is_none());
        // 旧时间戳参数已移除：轮次边界由 grantId 构造性保证。
        let _ = since;
        let city_outcome = verified_outcome(&tx, "task-6", 1, &city_grant.grant_id, &city).unwrap().expect("city deliverable found");
        assert_eq!(city_outcome.preview_id, "city-scene-preview-1");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn task_total_budget_spans_revoked_rounds() {
        let home = temp_home();
        let artifact = json!({"kind":"creator-story","storyId":"story-1","expectedRevision":2});
        // 第一轮：用满轮预算（120）并吊销——这些用量必须继续计入任务累计。
        let round1 = issue(&home, "task-budget", 4, std::slice::from_ref(&artifact), &[], 1, 60_000, DEFAULT_MAX_TOOL_CALLS).unwrap();
        let grant1 = load(&home, &round1, now_ms()).unwrap().unwrap();
        for _ in 0..DEFAULT_MAX_TOOL_CALLS { consume(&home, &grant1, now_ms()).unwrap(); }
        revoke(&home, "task-budget").unwrap();
        assert_eq!(load(&home, &round1, now_ms()).unwrap(), None, "round-1 grant is revoked");
        // 第二轮：任务累计只允许 200-120=80 次；81 次起按任务级预算拒绝。
        let round2 = issue(&home, "task-budget", 4, &[artifact], &[], 2, 60_000, DEFAULT_MAX_TOOL_CALLS).unwrap();
        let grant2 = load(&home, &round2, now_ms()).unwrap().unwrap();
        for _ in 0..(DEFAULT_MAX_TASK_TOOL_CALLS - DEFAULT_MAX_TOOL_CALLS) { consume(&home, &grant2, now_ms()).unwrap(); }
        let error = consume(&home, &grant2, now_ms()).unwrap_err();
        assert_eq!(error.code, "creator_task_tool_budget_exhausted");
        assert!(error.message.contains("across repair rounds"), "{}", error.message);
        // 被拒的调用不占预算：账面仍停在任务累计上限。
        let total: i64 = grants_db(&home).unwrap().query_row(
            "SELECT COALESCE(SUM(tool_calls),0) FROM creator_task_tool_grants WHERE task_id='task-budget'",
            rusqlite::params![], |row| row.get(0)).unwrap();
        assert_eq!(total, DEFAULT_MAX_TASK_TOOL_CALLS);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn render_receipts_are_bound_to_this_rounds_city_candidate() {
        let home = temp_home();
        let city = json!({"kind":"creator-city","cityId":"city-1","expectedRevision":4});
        let token = issue(&home, "task-render", 1, std::slice::from_ref(&city), &[], 1, 60_000, DEFAULT_MAX_TOOL_CALLS).unwrap();
        let grant = load(&home, &token, now_ms()).unwrap().unwrap();
        record_outcome(&home, &grant, "creator_city_scene_preview", &Ok(json!({"ok":true,"data":{
            "previewId":"city-scene-preview-1","baseRevision":4,
            "candidateRef":{"cityId":"city-1","candidateId":"cand-1","baseRevision":4,"candidateRevision":2,"sceneDigest":"sha256:aaaa"}}}))).unwrap();
        let good = json!({"cityId":"city-1","previewId":"city-scene-preview-1","candidateId":"cand-1","baseRevision":4,
            "candidateRevision":2,"sceneDigest":"sha256:aaaa","generation":3,"frameId":41,"status":"rendered",
            "renderedEntityIds":["lighthouse"],"errors":[]});
        let receipt = parse_render_receipt(&good).unwrap();
        let evidence_id = record_render_evidence(&home, "task-render", 1, &grant.grant_id, &receipt).unwrap();
        assert!(evidence_id.starts_with("evidence-"));
        // 回执与候选任一字段不符 → 不落证据。
        let mut stale = good.clone(); stale["candidateRevision"] = json!(1);
        let error = record_render_evidence(&home, "task-render", 1, &grant.grant_id, &parse_render_receipt(&stale).unwrap()).unwrap_err();
        assert_eq!(error.code, "city_scene_receipt_mismatch");
        let mut other_digest = good.clone(); other_digest["sceneDigest"] = json!("sha256:bbbb");
        assert_eq!(record_render_evidence(&home, "task-render", 1, &grant.grant_id, &parse_render_receipt(&other_digest).unwrap()).unwrap_err().code, "city_scene_receipt_mismatch");
        // 别的任务 / 别的轮次：没有匹配的候选证据。
        assert_eq!(record_render_evidence(&home, "task-other", 1, &grant.grant_id, &receipt).unwrap_err().code, "city_scene_receipt_mismatch");
        assert_eq!(record_render_evidence(&home, "task-render", 1, "another-grant", &receipt).unwrap_err().code, "city_scene_receipt_mismatch");
        // 形状校验：generation/frameId 必须 > 0、status 必须 rendered、errors 必须为空。
        let mut zero_gen = good.clone(); zero_gen["generation"] = json!(0);
        assert_eq!(parse_render_receipt(&zero_gen).unwrap_err().code, "city_scene_receipt_invalid");
        let mut not_rendered = good.clone(); not_rendered["status"] = json!("failed");
        assert_eq!(parse_render_receipt(&not_rendered).unwrap_err().code, "city_scene_receipt_invalid");
        let mut with_errors = good.clone(); with_errors["errors"] = json!(["boom"]);
        assert_eq!(parse_render_receipt(&with_errors).unwrap_err().code, "city_scene_receipt_errors");
        // 账面：恰好一条 render 证据，全部 host-observed。
        let (renders, trust): (i64, String) = grants_db(&home).unwrap().query_row(
            "SELECT COUNT(*), MIN(trust_level) FROM creator_studio_task_evidence WHERE task_id='task-render' AND kind='render'",
            rusqlite::params![], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        assert_eq!((renders, trust.as_str()), (1, "host-observed"));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn long_task_retains_early_candidate_and_render_evidence() {
        let home = temp_home();
        let city = json!({"kind":"creator-city","cityId":"city-1","expectedRevision":4});
        let token = issue(&home, "task-long", 1, std::slice::from_ref(&city), &[], 1, 60_000, DEFAULT_MAX_TOOL_CALLS).unwrap();
        let grant = load(&home, &token, now_ms()).unwrap().unwrap();
        record_outcome(&home, &grant, "creator_city_scene_preview", &Ok(json!({"ok":true,"data":{
            "previewId":"city-scene-preview-1","baseRevision":4,
            "candidateRef":{"cityId":"city-1","candidateId":"cand-1","baseRevision":4,"candidateRevision":2,"sceneDigest":"sha256:aaaa"}}}))).unwrap();
        for _ in 0..110 {
            record_outcome(&home, &grant, "creator_city_scene_read", &Ok(json!({"ok":true,"data":{}}))).unwrap();
        }
        let receipt = parse_render_receipt(&json!({"cityId":"city-1","previewId":"city-scene-preview-1","candidateId":"cand-1",
            "baseRevision":4,"candidateRevision":2,"sceneDigest":"sha256:aaaa","generation":1,"frameId":1,"status":"rendered","errors":[]})).unwrap();
        record_render_evidence(&home, "task-long", 1, &grant.grant_id, &receipt).unwrap();
        let mut db = grants_db(&home).unwrap();
        let tx = db.transaction().unwrap();
        let outcome = verified_outcome(&tx, "task-long", 1, &grant.grant_id, &city).unwrap().unwrap();
        assert_eq!(outcome.preview_id, "city-scene-preview-1");
        assert!(verified_outcome(&tx, "task-long", 1, "different-grant", &city).unwrap().is_none());
        drop(tx);
        db.execute("UPDATE creator_studio_task_evidence SET trust_level='agent-reported' WHERE task_id='task-long' AND kind='tool-call' AND data_json LIKE '%creator_city_scene_preview%'", []).unwrap();
        assert_eq!(record_render_evidence(&home, "task-long", 1, &grant.grant_id, &receipt).unwrap_err().code, "city_scene_receipt_mismatch");
        let tx = db.transaction().unwrap();
        assert!(verified_outcome(&tx, "task-long", 1, &grant.grant_id, &city).unwrap().is_none());
        drop(tx);
        drop(db);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn dispatch_under_a_grant_runs_only_authorized_tools_and_records_them() {
        let home = temp_home();
        let (token, _) = project_grant(&home);
        assert!(crate::mcp::dispatch_with_grant("creator_capabilities_list", &json!({}), &home, false, true, Some(&token)).is_ok());
        let denied = crate::mcp::dispatch_with_grant("creator_project_commit", &json!({"projectId":"project-1"}), &home, true, true, Some(&token)).unwrap_err();
        assert_eq!(denied.code, "permission_denied");
        let scoped = crate::mcp::dispatch_with_grant("creator_scene_preview", &json!({"projectId":"project-2","baseRevision":3,"operations":[{}]}), &home, true, true, Some(&token)).unwrap_err();
        assert_eq!(scoped.code, "creator_task_scope_mismatch");
        let invalid = crate::mcp::dispatch_with_grant("creator_capabilities_list", &json!({}), &home, false, true, Some("bogus")).unwrap_err();
        assert_eq!(invalid.code, "creator_task_grant_invalid");
        assert!(crate::mcp::dispatch_with_grant("creator_capabilities_list", &json!({}), &home, false, true, None).is_ok());
        let (calls, evidence): (i64, i64) = grants_db(&home).unwrap().query_row(
            "SELECT (SELECT tool_calls FROM creator_task_tool_grants WHERE task_id='task-1'), (SELECT COUNT(*) FROM creator_studio_task_evidence WHERE task_id='task-1')",
            rusqlite::params![], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        // 被拒绝的调用不占用预算、不留证据；只有真正执行过的那一次留痕。
        assert_eq!((calls, evidence), (1, 1));
        std::fs::remove_dir_all(home).unwrap();
    }
}
