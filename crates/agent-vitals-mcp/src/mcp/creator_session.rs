//! Creator 会话与统一作业面（STUDIO_AGENT_FIRST_EDITOR_SPEC §3.1/§3.2/E1/E2）。
//!
//! MCP 侧本地簿记：会话（agentId 重放、未决操作视图）与作业注册表（把试玩等
//! 长作业接成统一状态面）。聚合视图对宿主 `projects.sqlite` **只读**——不修改
//! 宿主 schema、不接管预览/试玩的既有 TTL；无画面/无宿主写路径。
//!
//! 全部工具天然 headless 可用（不依赖 Studio/City webview）。
use std::path::{Path, PathBuf};
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{ToolError, ToolSpec};

/// open 会话上限按 (agentId, Project, City) 作用域计：同一项目内可自由多开，
/// 不同项目互不挤占（Studio 各项目共用同一 agentId，全局计数会误伤正常创作）。
const MAX_SESSIONS_PER_SCOPE: usize = 4;
const JOB_WAIT_MAX_MS: u64 = 30_000;
const JOB_WAIT_POLL_MS: u64 = 500;
const CONNECTION_TTL_MS: u64 = 15_000;
/// executor_lost 判定的心跳缺失阈值：执行线程每 ~5s 一跳，6 跳缺席即判死；
/// 远大于正常节拍，也远小于任何合法执行的 600s 硬上限。
const EXECUTOR_LOST_AFTER_MS: u64 = 30_000;
const EVENT_WAIT_MAX_MS: u64 = 30_000;
const EVENT_WAIT_SLICE_MS: u64 = 250;
const EVENT_LIMIT_MAX: u64 = 100;
/// PR11 预算化修复循环（重构计划 §6.3）：默认 3 轮、上限 5 轮——「3」是初版
/// 策略，不是不可变协议；墙钟预算上限 1 小时。token/成本预算本层拿不到执行器
/// 核算，先落强制点钩子（repair_tokens_used），接入前如实恒 0、不伪造。
const DEFAULT_REPAIR_ROUNDS: u64 = 3;
const MAX_REPAIR_ROUNDS: u64 = 5;
const MAX_REPAIR_WALL_CLOCK_MS: u64 = 3_600_000;
const MAX_REPAIR_TOKENS: u64 = 100_000_000;

fn spec(name: &'static str, description: &'static str, properties: Value, required: &[&str]) -> ToolSpec {
    ToolSpec {
        name,
        description,
        input_schema: json!({"type":"object","properties":properties,"required":required,"additionalProperties":false}),
        output_schema: json!({"type":"object","properties":{"ok":{"type":"boolean"},"data":{"type":"object"}}}),
    }
}

pub fn specs() -> Vec<ToolSpec> {
    vec![
        spec("creator_session_open", "Open (or resume) a Creator Agent session. Resuming an open session with the same agentId and scope returns the same sessionId plus every pending operation and job, so a reconnect restores full context in one call. Read-only bookkeeping; never grants capabilities.", json!({"agentId":{"type":"string","minLength":1,"maxLength":128},"sessionId":{"type":"string","minLength":1,"maxLength":128},"createNew":{"type":"boolean"},"label":{"type":"string","minLength":1,"maxLength":80},"projectId":{"type":"string","minLength":1,"maxLength":128},"cityId":{"type":"string","minLength":1,"maxLength":128},"executor":{"type":"string","enum":["unknown","studio","codex-cli","acp","pull"]},"transport":{"type":"string","enum":["unknown","mcp-stdio","acp-stdio","studio-webview"]},"capabilities":{"type":"array","maxItems":16}}), &["agentId"]),
        spec("creator_session_list", "List Creator Agent sessions for one agent and exact Project/City scope, including restorable closed sessions and their local Studio profile.", json!({"agentId":{"type":"string","minLength":1,"maxLength":128},"projectId":{"type":"string","minLength":1,"maxLength":128},"cityId":{"type":"string","minLength":1,"maxLength":128},"limit":{"type":"integer","minimum":1,"maximum":50}}), &["agentId"]),
        spec("creator_session_update", "Update the local Studio profile for one owned session: display label, unsent composer draft or preferred executor. Task and evidence authority are unchanged.", json!({"agentId":{"type":"string","minLength":1,"maxLength":128},"sessionId":{"type":"string","minLength":1,"maxLength":128},"label":{"type":"string","minLength":1,"maxLength":80},"draft":{"type":"string","maxLength":16000},"preferredExecutor":{"type":"string","maxLength":128}}), &["agentId","sessionId"]),
        spec("creator_session_status", "Read one Creator Agent session: its state, the bounded operation timeline (commits and playtests observed in scope), the bounded studio-task history (newest 30, with tasksTruncated), and open jobs.", json!({"sessionId":{"type":"string","minLength":1,"maxLength":128}}), &["sessionId"]),
        spec("creator_session_close", "Close a Creator Agent session and report how many tracked operations were cleared. Closed sessions are retained for 7 days for auditing, then pruned.", json!({"sessionId":{"type":"string","minLength":1,"maxLength":128}}), &["sessionId"]),
        spec("creator_connection_heartbeat", "Register or refresh one agent connection in the shared local ledger. Connections are scoped by agentId+sessionId and expire offline after 15 seconds without a heartbeat.", json!({"agentId":{"type":"string"},"sessionId":{"type":"string"},"executor":{"type":"string","enum":["unknown","studio","codex-cli","acp","pull"]},"transport":{"type":"string","enum":["unknown","mcp-stdio","acp-stdio","studio-webview"]},"state":{"type":"string","enum":["online","busy","degraded"]},"capabilities":{"type":"array","maxItems":16},"lastStableError":{"type":["string","null"],"maxLength":128}}), &["agentId","sessionId"]),
        spec("creator_connection_disconnect", "Mark one agent connection offline without changing any job or task authority.", json!({"agentId":{"type":"string"},"sessionId":{"type":"string"}}), &["agentId","sessionId"]),
        spec("creator_connection_status", "List live and recently disconnected agent connections, with TTL computed at read time.", json!({"agentId":{"type":"string"},"sessionId":{"type":"string"}}), &[]),
        spec("creator_capabilities_status", "Query the actual headless/Studio capability matrix and current connection availability. This never implies arbitrary remote collaboration.", json!({}), &[]),
        spec("creator_events_subscribe", "Read durable ordered task events after a global event cursor. Waits up to 30 seconds for new events and returns hasMore/waitTimedOut for bounded reconnectable delivery.", json!({"taskId":{"type":"string"},"afterEventId":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":100},"timeoutMs":{"type":"integer","minimum":0,"maximum":30000}}), &["taskId"]),
        spec("creator_job_list", "List Creator jobs (layout-build / world-apply / playtest / capture / studio-task) for a session, optionally filtered by kind or terminal status.", json!({"sessionId":{"type":"string","minLength":1,"maxLength":128},"kind":{"type":"string","enum":["layout-build","world-apply","playtest","capture","studio-task"]}}), &["sessionId"]),
        spec("creator_job_status", "Read one Creator job. Playtest jobs resolve their live status from the host playtest ledger.", json!({"jobId":{"type":"string","minLength":1,"maxLength":128}}), &["jobId"]),
        spec("creator_job_wait", "Block until a Creator job reaches a terminal state or the timeout expires (30 s cap). A timeout returns the running snapshot, not an error.", json!({"jobId":{"type":"string","minLength":1,"maxLength":128},"timeoutMs":{"type":"integer","minimum":100,"maximum":30000}}), &["jobId"]),
        spec("creator_job_cancel", "Request cooperative cancellation of a queued/running Creator job. Cancellation takes effect at the engine's next safe point; playtest jobs route to creator_playtest_cancel.", json!({"jobId":{"type":"string","minLength":1,"maxLength":128}}), &["jobId"]),
        spec("creator_task_create", "Create a durable Studio goal and artifact in the shared Creator session/job ledger. This does not execute an Agent.", json!({"sessionId":{"type":"string"},"goal":{"type":"string"},"humanRequest":{"type":"string"},"artifact":{"type":"object"},"acceptanceCriteria":{"type":"array"},"repairPolicy":{"type":"object","description":"Optional bounded repair budget: maxRounds 0..=5 (default 3), wallClockMs and maxTokens (positive bounded integers)."},"operationId":{"type":"string"}}), &["sessionId","goal","humanRequest","artifact","acceptanceCriteria","operationId"]),
        // PR10：expectedArtifactRevision 在 code-game 工件上是 64-hex 工作区内容摘要
        // （字符串），其余三种工件仍是 u64 修订号；严格性由逐 kind 的 CAS 比对承担。
        spec("creator_task_plan_submit", "Submit or revise a task plan with CAS-checked plan and artifact revisions.", json!({"taskId":{"type":"string"},"expectedPlanRevision":{"type":"integer"},"expectedArtifactRevision":{"type":["integer","string"]},"steps":{"type":"array"},"operationId":{"type":"string"}}), &["taskId","expectedPlanRevision","expectedArtifactRevision","steps","operationId"]),
        spec("creator_task_plan_approve", "Approve the current task plan; this records approval but never claims execution or completion.", json!({"taskId":{"type":"string"},"planRevision":{"type":"integer"},"expectedArtifactRevision":{"type":["integer","string"]},"operationId":{"type":"string"}}), &["taskId","planRevision","expectedArtifactRevision","operationId"]),
        spec("creator_task_status", "Read durable goal, plan, steps and evidence for a Studio task.", json!({"taskId":{"type":"string"}}), &["taskId"]),
        spec("creator_task_execute", "Execute an approved task with a real push executor (default Codex CLI; \"acp\" drives the configured ACP agent, \"acp:<agentId>\" picks one from the acp-agents.json registry) and a read-only Preview-only tool policy. Returns host-generated Preview evidence, never a saved-change claim. Code Game tasks run a read-only workspace analysis instead and succeed only by naming a sealed candidate buildId the host re-verifies.", json!({"taskId":{"type":"string"},"expectedPlanRevision":{"type":"integer"},"expectedArtifactRevision":{"type":["integer","string"]},"operationId":{"type":"string"},"mode":{"type":"string","enum":["restricted","full-access"],"description":"Execution mode; defaults to restricted (ACP agents switch to a restricted proposal mode and codex exec rejects restricted requests; request full-access explicitly to bypass the gate)."},"timeoutMs":{"type":"integer","minimum":100,"maximum":600000},"executor":{"type":"string","description":"codex (default), acp (configured default) or acp:<agentId> from the registry"}}), &["taskId","expectedPlanRevision","expectedArtifactRevision","operationId"]),
        spec("creator_task_evidence_append", "Append typed evidence with explicit trust level. Host verification cannot be self-declared.", json!({"taskId":{"type":"string"},"planRevision":{"type":"integer"},"expectedArtifactRevision":{"type":["integer","string"]},"criterionId":{"type":"string"},"kind":{"type":"string"},"trustLevel":{"type":"string"},"summary":{"type":"string"},"operationId":{"type":"string"}}), &["taskId","planRevision","expectedArtifactRevision","criterionId","kind","trustLevel","summary","operationId"]),
        spec("creator_task_evidence_list", "List durable evidence for a Studio task.", json!({"taskId":{"type":"string"}}), &["taskId"]),
        spec("creator_task_review_accept", "Accept a task only after all acceptance criteria have real evidence and a human reviewer accepts it.", json!({"taskId":{"type":"string"},"planRevision":{"type":"integer"},"expectedArtifactRevision":{"type":["integer","string"]},"reviewerNote":{"type":"string"},"operationId":{"type":"string"}}), &["taskId","planRevision","expectedArtifactRevision","reviewerNote","operationId"]),
        spec("creator_task_review_reject", "Reject the current task plan during human review.", json!({"taskId":{"type":"string"},"planRevision":{"type":"integer"},"expectedArtifactRevision":{"type":["integer","string"]},"reason":{"type":"string"},"operationId":{"type":"string"}}), &["taskId","planRevision","expectedArtifactRevision","reason","operationId"]),
        spec("creator_task_cancel", "Cancel a non-terminal Studio task without deleting its goal, plan or evidence.", json!({"taskId":{"type":"string"},"operationId":{"type":"string"}}), &["taskId","operationId"]),
        // PR11 冻结验收标准的唯一变更路径：Agent/用户可以「提议」新判据（只记录、
        // 不生效），生效必须经人工批准（approve 逐摘要核对提案并 bump 版本重新
        // 冻结）。修复循环永不调用这两个工具。
        spec("creator_task_criteria_propose", "Propose a new acceptance-criteria set for a task. Records the proposal (digest, criteria, reason) without applying it; the frozen criteria keep governing execution and repair rounds until a human approves via creator_task_criteria_approve.", json!({"taskId":{"type":"string"},"acceptanceCriteria":{"type":"array"},"reason":{"type":"string","maxLength":500},"operationId":{"type":"string"}}), &["taskId","acceptanceCriteria","reason","operationId"]),
        spec("creator_task_criteria_approve", "Apply a pending criteria proposal after explicit human approval. Verifies the proposal digest, bumps the criteria revision and re-freezes the snapshot. The repair loop never calls this.", json!({"taskId":{"type":"string"},"expectedProposalDigest":{"type":"string"},"operationId":{"type":"string"}}), &["taskId","expectedProposalDigest","operationId"]),
        spec("creator_task_list_open", "List approved Studio tasks that are ready to be claimed (pull mode). Read-only; an empty list is a truthful empty queue.", json!({"limit":{"type":"integer","minimum":1,"maximum":50}}), &[]),
        spec("creator_task_claim", "Claim an approved task (pull mode) with a plain agentId: no per-CLI spawn adapter is needed, any MCP-capable desktop agent participates. First claim sets phase=executing and binds the claimant; re-claim by the same agentId is idempotent.", json!({"taskId":{"type":"string"},"agentId":{"type":"string","minLength":1,"maxLength":128},"expectedPlanRevision":{"type":"integer"},"expectedArtifactRevision":{"type":["integer","string"]},"operationId":{"type":"string"}}), &["taskId","agentId","expectedPlanRevision","expectedArtifactRevision","operationId"]),
        // PR10：提交产物按工件二选一——creator-project 仍必填 previewId；code-game
        // 必填 buildId（sealed 候选构建）。schema 不再一刀切必填 previewId，严格性
        // 由逐 kind 校验承担。
        spec("creator_task_submit_result", "Submit the claimed task's result: the host re-verifies the submitted work server-side before recording host-observed evidence and moving the task to human review. creator-project tasks submit previewId (the host preview ledger re-checks existence, artifact binding and revision); code-game tasks submit buildId (the host re-checks the sealed candidate build chain and the passing headless test record). Self-declared completion is never accepted.", json!({"taskId":{"type":"string"},"agentId":{"type":"string","minLength":1,"maxLength":128},"planRevision":{"type":"integer"},"expectedArtifactRevision":{"type":["integer","string"]},"summary":{"type":"string","minLength":1,"maxLength":2000},"previewId":{"type":"string"},"buildId":{"type":"string","minLength":64,"maxLength":64,"pattern":"^[0-9a-f]{64}$"},"operationId":{"type":"string"}}), &["taskId","agentId","planRevision","expectedArtifactRevision","summary","operationId"]),
        spec("creator_task_progress", "Append a bounded typed progress projection for a claimed pull task. Only stage codes, step ids and optional percent are accepted; raw prompts, paths, logs and executor output text are not event fields.", json!({"taskId":{"type":"string"},"agentId":{"type":"string"},"planRevision":{"type":"integer"},"kind":{"type":"string","enum":["plan","progress","executor-output"]},"code":{"type":"string","enum":["analysis-started","artifact-read","operations-proposed","preview-requested","preview-ready","validation-started","validation-completed","waiting-host","other"]},"stepId":{"type":"string"},"percent":{"type":"integer","minimum":0,"maximum":100},"operationId":{"type":"string"}}), &["taskId","agentId","planRevision","kind","code","operationId"]),
        spec("creator_game_type_list", "List registered game types with their runtime contract and whether each is actually playable (playtestSupported derives from the app adapter registry state, never from template existence). Read-only and offline.", json!({"status":{"type":"string","enum":["builtin-adapter","prototype","planned"]}}), &[]),
    ]
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub(super) fn new_id(prefix: &str) -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
    let salt = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{prefix}{:016x}{:04x}", nanos ^ (salt << 32), salt & 0xffff)
}

pub(super) fn sessions_db(data_home: &Path) -> Result<PathBuf, ToolError> {
    let directory = data_home.join("state/creator");
    std::fs::create_dir_all(&directory).map_err(|_| ToolError::new("storage_unavailable", "Creator data directory is not writable; session bookkeeping needs it."))?;
    Ok(directory.join("sessions.sqlite"))
}

pub(super) fn open_db(path: &Path, read_only: bool) -> Result<rusqlite::Connection, ToolError> {
    let flags = if read_only {
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
    } else {
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_CREATE
    };
    let db = rusqlite::Connection::open_with_flags(path, flags)
        .map_err(|error| ToolError::new("storage_unavailable", format!("sessions store unavailable: {error}")))?;
    db.busy_timeout(std::time::Duration::from_millis(5_000))
        .map_err(|error| ToolError::new("storage_unavailable", format!("sessions store busy timeout unavailable: {error}")))?;
    Ok(db)
}

pub(super) fn ensure_schema(db: &rusqlite::Connection) -> Result<(), ToolError> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS creator_sessions (
            session_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL,
            scope_project_id TEXT, scope_city_id TEXT,
            state TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS creator_studio_session_profiles (
            session_id TEXT PRIMARY KEY, label TEXT NOT NULL,
            created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS creator_session_operations (
            session_id TEXT NOT NULL, seq INTEGER NOT NULL,
            kind TEXT NOT NULL, ref TEXT NOT NULL, status TEXT NOT NULL,
            summary TEXT NOT NULL, created_at_ms INTEGER NOT NULL,
            PRIMARY KEY(session_id, seq));
        CREATE TABLE IF NOT EXISTS creator_jobs (
            job_id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL,
            subject_json TEXT NOT NULL, progress_json TEXT NOT NULL, failure_json TEXT,
            cancel_requested INTEGER NOT NULL DEFAULT 0, session_id TEXT,
            created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS creator_jobs_session ON creator_jobs(session_id);
        CREATE TABLE IF NOT EXISTS creator_studio_tasks (
            task_id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, goal_revision INTEGER NOT NULL,
            human_request TEXT NOT NULL, acceptance_json TEXT NOT NULL, artifact_json TEXT NOT NULL,
            target_refs_json TEXT, plan_revision INTEGER NOT NULL, step_ids_json TEXT NOT NULL, phase TEXT NOT NULL,
            proposed_change_set_id TEXT, last_evidence_id TEXT,
            -- PR11 冻结验收标准 + 预算化修复循环：criteria_revision>0 表示已在首轮
            -- 执行冻结（快照 + 摘要）；repair_* 记录修复轮计数、预算与上一轮失败
            -- 诊断（执行器请求与 UI 的数据源）。
            criteria_revision INTEGER NOT NULL DEFAULT 0, criteria_frozen_json TEXT,
            criteria_proposed_json TEXT, repair_rounds INTEGER NOT NULL DEFAULT 0,
            repair_budget_json TEXT, repair_started_at_ms INTEGER, repair_last_json TEXT,
            created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS creator_studio_task_steps (
            task_id TEXT NOT NULL, plan_revision INTEGER NOT NULL, step_id TEXT NOT NULL,
            ordinal INTEGER NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL,
            PRIMARY KEY(task_id, plan_revision, step_id));
        CREATE TABLE IF NOT EXISTS creator_studio_task_evidence (
            evidence_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, plan_revision INTEGER NOT NULL,
            step_id TEXT, criterion_id TEXT NOT NULL, kind TEXT NOT NULL, trust_level TEXT NOT NULL,
            summary TEXT NOT NULL, data_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS creator_studio_evidence_task ON creator_studio_task_evidence(task_id,created_at_ms);
        CREATE TABLE IF NOT EXISTS creator_studio_task_claims (
            task_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, claimed_at_ms INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS creator_studio_task_receipts (
            operation_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL,
            result_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL);
        -- R1 确认意图：作品提交前登记（第 1 步），提交后置 committed（第 3 步）。
        -- 进程在第 2 步后退出时，重试凭本表与领域回执完成账本收尾。
        CREATE TABLE IF NOT EXISTS creator_studio_task_confirm_intents (
            operation_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
            plan_revision INTEGER NOT NULL, preview_id TEXT NOT NULL,
            expected_revision INTEGER NOT NULL, artifact_kind TEXT NOT NULL,
            state TEXT NOT NULL, created_at_ms INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS creator_agent_connections (
            agent_id TEXT NOT NULL, session_id TEXT NOT NULL,
            executor TEXT NOT NULL, transport TEXT NOT NULL,
            last_seen_ms INTEGER NOT NULL, state TEXT NOT NULL,
            capabilities_json TEXT NOT NULL, last_stable_error TEXT,
            created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
            PRIMARY KEY(agent_id, session_id));
        CREATE INDEX IF NOT EXISTS creator_agent_connections_seen ON creator_agent_connections(last_seen_ms);
        CREATE TABLE IF NOT EXISTS creator_task_events (
            event_id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id TEXT NOT NULL, seq INTEGER NOT NULL,
            kind TEXT NOT NULL, source TEXT NOT NULL, trust_level TEXT NOT NULL,
            summary TEXT NOT NULL, data_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL,
            UNIQUE(task_id, seq));
        CREATE INDEX IF NOT EXISTS creator_task_events_cursor ON creator_task_events(task_id,event_id);
        -- COMM-02 任务作用域工具授权：token 只以 SHA-256 落库；执行器拉起的 creator
        -- MCP server 按 token 取回记录并在每次 tools/call 前核对作用域/TTL/预算。
        -- 不存在任何含 commit/publish 能力的 grant：正式保存只走用户确认流程。
        CREATE TABLE IF NOT EXISTS creator_task_tool_grants (
            token_hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, task_id TEXT NOT NULL,
            attempt INTEGER NOT NULL, plan_revision INTEGER NOT NULL,
            artifacts_json TEXT NOT NULL, reference_json TEXT NOT NULL DEFAULT '[]',
            max_tool_calls INTEGER NOT NULL, tool_calls INTEGER NOT NULL DEFAULT 0,
            expires_at_ms INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, created_at_ms INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS creator_task_tool_grants_task ON creator_task_tool_grants(task_id);",
    ).map_err(|error| ToolError::new("storage_unavailable", format!("sessions schema unavailable: {error}")))?;
    {
        let exists: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('creator_studio_tasks') WHERE name='target_refs_json')",
            [], |row| row.get(0)).map_err(|error| ToolError::new("storage_unavailable", format!("sessions schema unavailable: {error}")))?;
        if !exists {
            db.execute("ALTER TABLE creator_studio_tasks ADD COLUMN target_refs_json TEXT", [])
                .map_err(|error| ToolError::new("storage_unavailable", format!("sessions schema unavailable: {error}")))?;
        }
    }
    // PR11 冻结验收标准 + 修复预算列：存量库逐列补齐（与 target_refs_json 同模式）。
    for (column, definition) in [
        ("criteria_revision", "INTEGER NOT NULL DEFAULT 0"),
        ("criteria_frozen_json", "TEXT"),
        ("criteria_proposed_json", "TEXT"),
        ("repair_rounds", "INTEGER NOT NULL DEFAULT 0"),
        ("repair_budget_json", "TEXT"),
        ("repair_started_at_ms", "INTEGER"),
        ("repair_last_json", "TEXT"),
    ] {
        let exists: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('creator_studio_tasks') WHERE name=?1)",
            [column], |row| row.get(0)).map_err(|error| ToolError::new("storage_unavailable", format!("sessions schema unavailable: {error}")))?;
        if !exists {
            db.execute(&format!("ALTER TABLE creator_studio_tasks ADD COLUMN {column} {definition}"), [])
                .map_err(|error| ToolError::new("storage_unavailable", format!("sessions schema unavailable: {error}")))?;
        }
    }
    for (column, definition) in [("draft", "TEXT NOT NULL DEFAULT ''"), ("preferred_executor", "TEXT NOT NULL DEFAULT ''")] {
        let exists: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('creator_studio_session_profiles') WHERE name=?1)",
            [column], |row| row.get(0)).map_err(|error| ToolError::new("storage_unavailable", format!("sessions schema unavailable: {error}")))?;
        if !exists {
            db.execute(&format!("ALTER TABLE creator_studio_session_profiles ADD COLUMN {column} {definition}"), [])
                .map_err(|error| ToolError::new("storage_unavailable", format!("sessions schema unavailable: {error}")))?;
        }
    }
    Ok(())
}

fn connection_capabilities(payload: &Value) -> Result<Option<Vec<String>>, ToolError> {
    let Some(values) = payload.get("capabilities") else { return Ok(None) };
    let values = values.as_array().filter(|items| items.len() <= 16)
        .ok_or_else(|| ToolError::new("invalid_argument", "capabilities must contain at most 16 stable ids."))?;
    values.iter().map(|value| value.as_str().filter(|id| valid_playtest_run_id(id)).map(str::to_owned)
        .ok_or_else(|| ToolError::new("invalid_argument", "capabilities must contain stable ids.")))
        .collect::<Result<Vec<_>,_>>().map(Some)
}

fn valid_connection_error(value: &str) -> bool {
    matches!(value,"codex_unavailable" | "codex_output_invalid" | "codex_cancelled" | "codex_timeout" | "codex_failed"
        | "acp_unavailable" | "acp_failed" | "acp_auth_required" | "acp_cancelled" | "acp_timeout" | "acp_output_invalid"
        | "acp_image_unsupported" | "creator_capture_unavailable" | "creator_capture_budget_exceeded"
        | "preview_required" | "preview_expired" | "plugin_unavailable" | "storage_unavailable" | "revision_conflict"
        | "creator_task_invalid_transition" | "creator_task_claim_mismatch" | "creator_task_already_claimed"
        | "creator_task_repair_budget_exhausted" | "creator_task_criteria_frozen"
        | "creator_preview_not_found" | "creator_preview_project_mismatch" | "permission_denied" | "invalid_argument"
        | "busy" | "data_unavailable" | "executor_failed" | "agent_disconnected" | "agent_crashed" | "agent_timeout" | "authentication_required" | "transport_closed")
}

struct ConnectionUpdate<'a> {
    executor: Option<&'a str>,
    transport: Option<&'a str>,
    state: &'a str,
    capabilities: Option<Vec<String>>,
    stable_error: Option<Option<&'a str>>,
    at_ms: u64,
}

fn connection_upsert(db: &rusqlite::Connection, agent_id: &str, session_id: &str, update: ConnectionUpdate<'_>) -> Result<(), ToolError> {
    let ConnectionUpdate { executor,transport,state,capabilities,stable_error,at_ms } = update;
    if !matches!(state, "online" | "busy" | "degraded" | "offline")
        || executor.is_some_and(|value| !matches!(value, "unknown" | "studio" | "codex-cli" | "acp" | "pull"))
        || transport.is_some_and(|value| !matches!(value, "unknown" | "mcp-stdio" | "acp-stdio" | "studio-webview"))
        || stable_error.flatten().is_some_and(|value| !valid_connection_error(value)) {
        return Err(ToolError::new("invalid_argument", "Connection metadata is invalid."));
    }
    let capabilities = capabilities.map(|values| serde_json::to_string(&values).unwrap_or_else(|_| "[]".into()));
    let stable_error = stable_error.map(|value| value.unwrap_or_default());
    db.execute("INSERT INTO creator_agent_connections(agent_id,session_id,executor,transport,last_seen_ms,state,capabilities_json,last_stable_error,created_at_ms,updated_at_ms)
        VALUES(?1,?2,COALESCE(?3,'unknown'),COALESCE(?4,'unknown'),?5,?6,COALESCE(?7,'[]'),NULLIF(?8,''),?5,?5)
        ON CONFLICT(agent_id,session_id) DO UPDATE SET
            executor=COALESCE(?3,creator_agent_connections.executor),
            transport=COALESCE(?4,creator_agent_connections.transport),
            last_seen_ms=?5,state=?6,capabilities_json=COALESCE(?7,creator_agent_connections.capabilities_json),
            last_stable_error=CASE WHEN ?8 IS NULL THEN creator_agent_connections.last_stable_error ELSE NULLIF(?8,'') END,
            updated_at_ms=?5",
        rusqlite::params![agent_id,session_id,executor,transport,at_ms,state,capabilities,stable_error])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    Ok(())
}

fn connection_rows(db: &rusqlite::Connection, agent_id: Option<&str>, session_id: Option<&str>) -> Result<Vec<Value>, ToolError> {
    let now = now_ms();
    let mut statement = db.prepare("SELECT agent_id,session_id,executor,transport,last_seen_ms,state,capabilities_json,last_stable_error,created_at_ms,updated_at_ms
        FROM creator_agent_connections WHERE (?1 IS NULL OR agent_id=?1) AND (?2 IS NULL OR session_id=?2)
        ORDER BY updated_at_ms DESC,agent_id,session_id LIMIT 100")
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let rows = statement.query_map(rusqlite::params![agent_id,session_id], |row| {
        let last_seen = row.get::<_,u64>(4)?;
        let stored = row.get::<_,String>(5)?;
        let expired = stored != "offline" && now.saturating_sub(last_seen) >= CONNECTION_TTL_MS;
        let capabilities: String = row.get(6)?;
        Ok(json!({"agentId":row.get::<_,String>(0)?,"sessionId":row.get::<_,String>(1)?,
            "executor":row.get::<_,String>(2)?,"transport":row.get::<_,String>(3)?,
            "lastSeenMs":last_seen,"state":if expired { "offline" } else { stored.as_str() },
            "expiresAtMs":last_seen.saturating_add(CONNECTION_TTL_MS),"ttlMs":CONNECTION_TTL_MS,
            "capabilities":serde_json::from_str::<Value>(&capabilities).unwrap_or(json!([])),
            "lastStableError":row.get::<_,Option<String>>(7)?,"createdAtMs":row.get::<_,u64>(8)?,"updatedAtMs":row.get::<_,u64>(9)?}))
    }).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?
        .collect::<Result<Vec<_>,_>>().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    Ok(rows)
}

fn connection_status(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let agent_id = payload.get("agentId").and_then(Value::as_str);
    let session_id = payload.get("sessionId").and_then(Value::as_str);
    if payload.get("agentId").is_some() && agent_id.is_none() || payload.get("sessionId").is_some() && session_id.is_none() {
        return Err(ToolError::new("invalid_argument", "agentId and sessionId must be strings."));
    }
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    Ok(json!({"connections":connection_rows(&db,agent_id,session_id)?,"serverTimeMs":now_ms(),"ttlMs":CONNECTION_TTL_MS}))
}

fn connection_heartbeat(data_home: &Path, payload: &Value, disconnect: bool) -> Result<Value, ToolError> {
    let agent_id = task_id_arg(payload,"agentId")?;
    let session_id = task_id_arg(payload,"sessionId")?;
    let capabilities = connection_capabilities(payload)?;
    let executor = payload.get("executor").and_then(Value::as_str);
    let transport = payload.get("transport").and_then(Value::as_str);
    if payload.get("executor").is_some() && executor.is_none() || payload.get("transport").is_some() && transport.is_none() {
        return Err(ToolError::new("invalid_argument", "executor and transport must be supported strings."));
    }
    let state = if disconnect { "offline" } else { payload.get("state").and_then(Value::as_str).unwrap_or("online") };
    if payload.get("state").is_some() && payload.get("state").and_then(Value::as_str).is_none() {
        return Err(ToolError::new("invalid_argument", "state must be a supported string."));
    }
    let stable_error = if payload.as_object().is_some_and(|object| object.contains_key("lastStableError")) {
        Some(payload.get("lastStableError").and_then(Value::as_str))
    } else { None };
    if payload.get("lastStableError").is_some_and(|value| !value.is_string() && !value.is_null()) {
        return Err(ToolError::new("invalid_argument", "lastStableError must be a stable code or null."));
    }
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let (owner,_,_,session_state) = session_scope(&db,&session_id)?;
    if owner != agent_id {
        let claimant: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM creator_studio_task_claims c JOIN creator_jobs j ON j.job_id=c.task_id WHERE c.agent_id=?1 AND j.session_id=?2)",
            rusqlite::params![agent_id,session_id],|row| row.get(0)).map_err(|error| ToolError::new("storage_unavailable",format!("{error}")))?;
        if !claimant { return Err(ToolError::new("permission_denied", "sessionId belongs to a different agentId and has no task claimed by it.")); }
    }
    if session_state != "open" && !disconnect { return Err(ToolError::new("creator_session_closed", "Cannot heartbeat a closed session.")); }
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    connection_upsert(&tx,&agent_id,&session_id,ConnectionUpdate { executor,transport,state,capabilities,stable_error,at_ms:now_ms() })?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let db = open_db(&sessions_db(data_home)?, false)?;
    let connection = connection_rows(&db,Some(&agent_id),Some(&session_id))?.into_iter().next()
        .ok_or_else(|| ToolError::new("storage_unavailable", "Connection update was not readable."))?;
    Ok(json!({"connection":connection,"serverTimeMs":now_ms()}))
}

fn capability_matrix() -> Vec<Value> {
    [
        ("task.ledger",true,false,"会话、任务状态、证据和事件投影使用本地 sessions.sqlite。"),
        ("task.pull",true,false,"可 headless 认领与报告进度；提交仍需 Host 可复核的有效 Preview。"),
        ("execution.codex",false,true,"完整执行需要 Codex CLI 和官方 Studio WebView 的语义 Preview；CLI 可用性在执行时确认。"),
        ("execution.acp",false,true,"完整执行需要 ACP agent 和官方 Studio WebView 的语义 Preview；agent 可用性在执行时确认。"),
        ("preview.scene",false,true,"scene 语义校验与 Preview 签发需要官方 Studio WebView。"),
        ("preview.game",false,true,"game 语义校验与 Preview 签发需要官方 Studio WebView。"),
        ("preview.vehicle",true,false,"Desktop Host 的内嵌 city-sdk 可签发 revision 绑定的 vehicle Preview；不需要 Studio WebView。"),
        ("preview.city-world",true,false,"Desktop Host 的内嵌 city-sdk 可校验 world 编辑并签发 Preview；视口诊断仍需 Studio。"),
        ("preview.host-verification",true,false,"Desktop Host 可独立复核仍有效的 Host Preview；不需要 Studio WebView。"),
        ("operation.review",true,false,"人工可通过 MCP 审核已有 Host 证据；不会自动接受或发布。"),
        ("operation.project-commit",true,false,"显式开启本地写权限后，Host 可提交与其内嵌 Preview 同实例、同 revision 的变更；实时事件不会自动提交。"),
        ("operation.publish",true,false,"显式开启本地写权限后可走既有 Host 发布冻结；实时协作不自动发布。"),
        ("operation.capture",false,true,"画面捕获需要官方 Studio WebView 和 ready 视口。"),
    ].into_iter().map(|(id,headless,studio,note)| json!({"id":id,"headless":headless,
        "requiresStudioWebView":studio,"note":note})).collect()
}

fn capabilities_status(data_home: &Path) -> Result<Value, ToolError> {
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let connections = connection_rows(&db,None,None)?;
    let studio_online = connections.iter().any(|connection| matches!(connection["state"].as_str(),Some("online" | "busy" | "degraded"))
        && connection["transport"] == "studio-webview");
    Ok(json!({"schemaVersion":1,"studioOnline":studio_online,"connections":connections,
        "capabilities":capability_matrix(),"serverTimeMs":now_ms(),
        "acpAgents":super::creator_agent_executor::acp_registry_summary(data_home),
        "executors":super::creator_agent_executor::probe_executors(data_home),
        "boundary":"本地 stdio/Desktop 协作；不是任意远程实时协作，不自动提交、验收或发布。"}))
}

fn event_notifications() -> &'static (Mutex<u64>, Condvar) {
    static NOTIFY: OnceLock<(Mutex<u64>,Condvar)> = OnceLock::new();
    NOTIFY.get_or_init(|| (Mutex::new(0),Condvar::new()))
}

pub(super) fn notify_event_subscribers() {
    let (lock,condition) = event_notifications();
    let mut generation = lock.lock().unwrap_or_else(|error| error.into_inner());
    *generation = generation.saturating_add(1);
    condition.notify_all();
}

pub(super) fn append_event(tx: &rusqlite::Transaction<'_>, task_id: &str, kind: &str, source: &str,
    trust_level: &str, summary: &str, data: &Value) -> Result<Value, ToolError> {
    if !matches!(kind,"accepted" | "plan" | "progress" | "executor-output" | "preview" | "evidence" | "failure" | "cancel" | "review")
        || summary.is_empty() || summary.chars().count() > 240 || task_canonical_json(data)?.len() > 4 * 1024 {
        return Err(ToolError::new("invalid_argument", "Event type, summary or payload is outside the bounded contract."));
    }
    let seq: u64 = tx.query_row("SELECT COALESCE(MAX(seq),0)+1 FROM creator_task_events WHERE task_id=?1",[task_id],|row| row.get(0))
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let created = now_ms();
    tx.execute("INSERT INTO creator_task_events(task_id,seq,kind,source,trust_level,summary,data_json,created_at_ms) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        rusqlite::params![task_id,seq,kind,source,trust_level,summary,task_canonical_json(data)?,created])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let event_id: u64 = tx.query_row("SELECT last_insert_rowid()",[],|row| row.get(0))
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    Ok(json!({"eventId":event_id,"taskId":task_id,"seq":seq,"kind":kind,"source":source,
        "trustLevel":trust_level,"summary":summary,"data":data,"createdAtMs":created}))
}

fn append_event_db(data_home: &Path, task_id: &str, kind: &str, source: &str,
    trust_level: &str, summary: &str, data: &Value) -> Result<Value, ToolError> {
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let event = append_event(&tx,task_id,kind,source,trust_level,summary,data)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    Ok(event)
}

fn read_events(db: &rusqlite::Connection, task_id: &str, after_event_id: u64, limit: u64) -> Result<(Vec<Value>,bool), ToolError> {
    let exists: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM creator_jobs WHERE job_id=?1)",[task_id],|row| row.get(0))
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if !exists { return Err(ToolError::new("creator_task_not_found", "Unknown taskId or jobId.")); }
    if after_event_id > 0 {
        let owner: Option<String> = db.query_row("SELECT task_id FROM creator_task_events WHERE event_id=?1",[after_event_id],|row| row.get(0))
            .optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
        if owner.as_deref() != Some(task_id) { return Err(ToolError::new("invalid_argument", "afterEventId does not belong to this taskId.")); }
    }
    let mut statement = db.prepare("SELECT event_id,seq,kind,source,trust_level,summary,data_json,created_at_ms FROM creator_task_events
        WHERE task_id=?1 AND event_id>?2 ORDER BY event_id LIMIT ?3")
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let mut events = statement.query_map(rusqlite::params![task_id,after_event_id,limit+1],|row| {
        let data: String = row.get(6)?;
        Ok(json!({"eventId":row.get::<_,u64>(0)?,"taskId":task_id,"seq":row.get::<_,u64>(1)?,
            "kind":row.get::<_,String>(2)?,"source":row.get::<_,String>(3)?,"trustLevel":row.get::<_,String>(4)?,
            "summary":row.get::<_,String>(5)?,"data":serde_json::from_str::<Value>(&data).unwrap_or(Value::Null),
            "createdAtMs":row.get::<_,u64>(7)?}))
    }).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?
        .collect::<Result<Vec<_>,_>>().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let has_more = events.len() as u64 > limit;
    if has_more { events.pop(); }
    Ok((events,has_more))
}

fn events_subscribe(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload,"taskId")?;
    let after = payload.get("afterEventId").and_then(Value::as_u64).unwrap_or(0);
    let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(50);
    let timeout = payload.get("timeoutMs").and_then(Value::as_u64).unwrap_or(0);
    if payload.get("afterEventId").is_some() && payload.get("afterEventId").and_then(Value::as_u64).is_none()
        || !(1..=EVENT_LIMIT_MAX).contains(&limit) || timeout > EVENT_WAIT_MAX_MS
        || payload.get("timeoutMs").is_some() && payload.get("timeoutMs").and_then(Value::as_u64).is_none() {
        return Err(ToolError::new("invalid_argument", "afterEventId, limit (1..=100) or timeoutMs (0..=30000) is invalid."));
    }
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout);
    loop {
        let (events,has_more) = read_events(&db,&task_id,after,limit)?;
        if !events.is_empty() || has_more {
            let cursor = events.last().and_then(|event| event["eventId"].as_u64()).unwrap_or(after);
            return Ok(json!({"taskId":task_id,"events":events,"nextAfterEventId":cursor,"hasMore":has_more,"waitTimedOut":false}));
        }
        if timeout == 0 || std::time::Instant::now() >= deadline {
            return Ok(json!({"taskId":task_id,"events":[],"nextAfterEventId":after,"hasMore":false,"waitTimedOut":timeout > 0}));
        }
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        let slice = remaining.min(std::time::Duration::from_millis(EVENT_WAIT_SLICE_MS));
        let (lock,condition) = event_notifications();
        let generation = lock.lock().unwrap_or_else(|error| error.into_inner());
        let (guard,_) = condition.wait_timeout(generation,slice).unwrap_or_else(|error| error.into_inner());
        drop(guard);
    }
}

fn record_legacy_job_projection(data_home: &Path, job: &Value) {
    let Some(job_id) = job["jobId"].as_str() else { return };
    let stage = job["progress"]["stage"].as_str().unwrap_or("unknown");
    let status = job["status"].as_str().unwrap_or("unknown");
    let Ok(db) = open_db(&sessions_db(data_home).unwrap_or_else(|_| PathBuf::from("/dev/null")),false) else { return };
    if ensure_schema(&db).is_err() { return; }
    let previous: Option<String> = db.query_row("SELECT data_json FROM creator_task_events WHERE task_id=?1 ORDER BY seq DESC LIMIT 1",[job_id],|row| row.get(0))
        .optional().ok().flatten();
    let projection = json!({"status":status,"stage":stage});
    if previous.and_then(|raw| serde_json::from_str::<Value>(&raw).ok()).is_some_and(|data| data == projection) { return; }
    let kind = if status == "failed" { "failure" } else if status == "cancelled" { "cancel" } else { "progress" };
    drop(db);
    let _ = append_event_db(data_home,job_id,kind,"legacy-job","host-observed","旧作业状态已投影",&projection);
}

/// 宿主编排库只读聚合：commits（creator_operations）与试玩（creator_playtest_runs）。
/// 缺库/损坏时返回空聚合并在响应里如实标注，而不是让会话状态查询失败。
fn aggregate_host_operations(data_home: &Path, project_id: Option<&str>, city_id: Option<&str>) -> (Vec<Value>, Vec<Value>, bool) {
    let host = data_home.join("state/creator/projects.sqlite");
    // 读连接必须是读写打开：WAL 库在「app 仍持有 writer 连接」时，read-only 连接拿不到
    // shm 读标记，查询以 SQLITE_BUSY 失败（错误被下面的 if let Ok 吞掉，表现成「账本为空」）。
    // W2 真机首次跑就撞上：commit 明明落库，会话时间线却报 kinds=[]。
    let Ok(db) = open_db(&host, false) else { return (Vec::new(), Vec::new(), false) };
    let mut operations = Vec::new();
    if let Ok(mut statement) = db.prepare(
        "SELECT operation_id, project_id, result_json, created_at_ms FROM creator_operations
         WHERE (?1 IS NULL OR project_id = ?1) ORDER BY created_at_ms DESC LIMIT 20") {
        if let Ok(rows) = statement.query_map(rusqlite::params![project_id], |row| {
            let operation_id: String = row.get(0)?;
            let project: String = row.get(1)?;
            let at: i64 = row.get(3)?;
            Ok(json!({"kind":"commit","ref":operation_id,
                "summary":format!("commit @ {project} ({at})"),"status":"ready","atMs":at}))
        }) {
            for item in rows.flatten() { operations.push(item); }
        }
    }
    let mut playtests = Vec::new();
    if let Ok(mut statement) = db.prepare(
        "SELECT run_id, release_id, project_id, status, active_slot, finished_at_ms, failure_code
         FROM creator_playtest_runs WHERE (?1 IS NULL OR project_id = ?1)
         ORDER BY created_at_ms DESC LIMIT 20") {
        if let Ok(rows) = statement.query_map(rusqlite::params![project_id], |row| {
            let status: String = row.get(3)?;
            let active: Option<i64> = row.get(4)?;
            let mapped = match status.as_str() {
                "pending" | "claimed" => "running",
                "completed" => "ready",
                "failed" => "failed",
                "cancelled" => "cancelled",
                "expired" => "expired",
                other => other,
            };
            Ok(json!({"kind":"playtest","ref":row.get::<_, String>(0)?,
                "summary":format!("playtest release={} project={} ({})", row.get::<_, String>(1)?, row.get::<_, String>(2)?, status),
                "status":mapped,"activeSlot":active,"finishedAtMs":row.get::<_, Option<i64>>(5)?,
                "failureCode":row.get::<_, Option<String>>(6)?}))
        }) {
            for item in rows.flatten() { playtests.push(item); }
        }
    }
    let _ = city_id; // 城市 scope 的宿主聚合面（view 事件）仍走 creator_city_diagnostics。
    (operations, playtests, true)
}

type SessionScope = (String, Option<String>, Option<String>, String);

fn session_scope(db: &rusqlite::Connection, session_id: &str) -> Result<SessionScope, ToolError> {
    db.query_row("SELECT agent_id, scope_project_id, scope_city_id, state FROM creator_sessions WHERE session_id=?1",
        [session_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .map_err(|_| ToolError::new("creator_session_not_found", "Unknown sessionId; open a session first (creator_session_open)."))
}

/// E1：打开或恢复会话。默认同 agentId + 同 scope 恢复；Studio 可用
/// createNew 建立独立会话，或按 sessionId 精确恢复，避免多会话互相覆盖。
fn session_open(data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let agent_id = args.get("agentId").and_then(Value::as_str).ok_or_else(|| ToolError::new("invalid_argument", "agentId is required."))?;
    let project_id = args.get("projectId").and_then(Value::as_str);
    let city_id = args.get("cityId").and_then(Value::as_str);
    let requested_session = args.get("sessionId").map(|_| task_id_arg(args, "sessionId")).transpose()?;
    let create_new = match args.get("createNew") { None => false, Some(Value::Bool(value)) => *value,
        _ => return Err(ToolError::new("invalid_argument", "createNew must be boolean.")) };
    let label = match args.get("label") {
        None => None,
        Some(Value::String(value)) if !value.trim().is_empty() && value.chars().count() <= 80 && !value.chars().any(char::is_control) => Some(value.trim()),
        _ => return Err(ToolError::new("invalid_argument", "label must be non-empty, bounded text.")),
    };
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let now = now_ms();
    let existing: Option<String> = if requested_session.is_some() || create_new { None } else { db.query_row(
        "SELECT session_id FROM creator_sessions WHERE agent_id=?1 AND state='open'
         AND scope_project_id IS ?2 AND scope_city_id IS ?3 ORDER BY updated_at_ms DESC LIMIT 1",
        rusqlite::params![agent_id, project_id, city_id],
        |row| row.get(0)).optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))? };
    let session_id = if let Some(session_id) = requested_session {
        let (owner, scope_project, scope_city, state) = session_scope(&db, &session_id)?;
        if owner != agent_id || scope_project.as_deref() != project_id || scope_city.as_deref() != city_id {
            return Err(ToolError::new("creator_session_scope_mismatch", "Session does not belong to this agent and scope."));
        }
        // 恢复历史会话等于重新占用一个 open 名额：闭会话不计入 open_count，
        // 若这里不补同一道闸，归档/恢复就把会话上限变成了摆设。
        if state != "open" {
            let open_count: i64 = db.query_row("SELECT COUNT(*) FROM creator_sessions WHERE agent_id=?1 AND state='open'
                 AND scope_project_id IS ?2 AND scope_city_id IS ?3",
                rusqlite::params![agent_id, project_id, city_id], |row| row.get(0)).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            if open_count as usize >= MAX_SESSIONS_PER_SCOPE {
                return Err(ToolError::new("creator_session_limit_exceeded",
                    format!("This scope already has {open_count} open sessions (max {MAX_SESSIONS_PER_SCOPE}); close one before restoring another."))
                    .with_next(json!({"tool":"creator_session_list","args":{"agentId":agent_id,"projectId":project_id,"cityId":city_id},"note":"归档本作用域的一个 open 会话后再恢复。"})));
            }
        }
        db.execute("UPDATE creator_sessions SET state='open',updated_at_ms=?1 WHERE session_id=?2", rusqlite::params![now, session_id])
            .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
        session_id
    } else { match existing {
        Some(session_id) => {
            db.execute("UPDATE creator_sessions SET updated_at_ms=?1 WHERE session_id=?2", rusqlite::params![now, session_id])
                .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            session_id
        }
        None => {
            let open_count: i64 = db.query_row("SELECT COUNT(*) FROM creator_sessions WHERE agent_id=?1 AND state='open'
                 AND scope_project_id IS ?2 AND scope_city_id IS ?3",
                rusqlite::params![agent_id, project_id, city_id], |row| row.get(0)).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            if open_count as usize >= MAX_SESSIONS_PER_SCOPE {
                return Err(ToolError::new("creator_session_limit_exceeded",
                    format!("This scope already has {open_count} open sessions (max {MAX_SESSIONS_PER_SCOPE}); close one with creator_session_close first."))
                    .with_next(json!({"tool":"creator_session_status","args":{},"note":"列出本作用域的 open 会话后选择关闭。"})));
            }
            let session_id = new_id("csession-");
            db.execute("INSERT INTO creator_sessions(session_id,agent_id,scope_project_id,scope_city_id,state,created_at_ms,updated_at_ms) VALUES(?1,?2,?3,?4,'open',?5,?5)",
                rusqlite::params![session_id, agent_id, project_id, city_id, now])
                .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            session_id
        }
    } };
    if let Some(label) = label {
        db.execute("INSERT INTO creator_studio_session_profiles(session_id,label,created_at_ms,updated_at_ms) VALUES(?1,?2,?3,?3)
            ON CONFLICT(session_id) DO UPDATE SET label=excluded.label,updated_at_ms=excluded.updated_at_ms",
            rusqlite::params![session_id, label, now])
            .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    }
    let capabilities = connection_capabilities(args)?;
    connection_upsert(&db,agent_id,&session_id,ConnectionUpdate {
        executor:Some(args.get("executor").and_then(Value::as_str).unwrap_or("unknown")),
        transport:Some(args.get("transport").and_then(Value::as_str).unwrap_or("mcp-stdio")),
        state:"online",capabilities,stable_error:Some(None),at_ms:now })?;
    session_payload(data_home, &session_id, project_id, city_id)
}

fn session_update(data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let agent_id = task_id_arg(args, "agentId")?;
    let session_id = task_id_arg(args, "sessionId")?;
    let label = match args.get("label") {
        None => None,
        Some(Value::String(value)) if !value.trim().is_empty() && value.chars().count() <= 80 && !value.chars().any(char::is_control) => Some(value.trim().to_owned()),
        _ => return Err(ToolError::new("invalid_argument", "label must be non-empty, bounded text.")),
    };
    let draft = match args.get("draft") {
        None => None,
        Some(Value::String(value)) if value.chars().count() <= 4_000 && !value.chars().any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t')) => Some(value.clone()),
        _ => return Err(ToolError::new("invalid_argument", "draft must be bounded text.")),
    };
    let preferred_executor = match args.get("preferredExecutor") {
        None => None,
        Some(Value::String(value)) if value.is_empty() || valid_playtest_run_id(value) => Some(value.clone()),
        _ => return Err(ToolError::new("invalid_argument", "preferredExecutor must be a stable id or empty.")),
    };
    if label.is_none() && draft.is_none() && preferred_executor.is_none() {
        return Err(ToolError::new("invalid_argument", "A Session profile field is required."));
    }
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let (owner, _, _, _) = session_scope(&db, &session_id)?;
    if owner != agent_id { return Err(ToolError::new("creator_session_scope_mismatch", "Session does not belong to this agent.")); }
    let now = now_ms();
    // 只动档案时间戳，不动 creator_sessions.updated_at_ms：列表按会话活跃度排序，
    // 每敲一个字都刷新排序会让侧栏在输入时上下乱跳。
    db.execute("INSERT INTO creator_studio_session_profiles(session_id,label,draft,preferred_executor,created_at_ms,updated_at_ms)
        VALUES(?1,COALESCE(?2,'创作会话'),COALESCE(?3,''),COALESCE(?4,''),?5,?5)
        ON CONFLICT(session_id) DO UPDATE SET label=COALESCE(?2,creator_studio_session_profiles.label),
            draft=COALESCE(?3,creator_studio_session_profiles.draft),
            preferred_executor=COALESCE(?4,creator_studio_session_profiles.preferred_executor),updated_at_ms=?5",
        rusqlite::params![session_id,label,draft,preferred_executor,now])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    Ok(json!({"ok":true,"data":{"sessionId":session_id,"updated":true}}))
}

fn session_list(data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let agent_id = task_id_arg(args, "agentId")?;
    let project_id = args.get("projectId").and_then(Value::as_str);
    let city_id = args.get("cityId").and_then(Value::as_str);
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(50).clamp(1, 50);
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let mut statement = db.prepare(
        "SELECT s.session_id,s.state,s.created_at_ms,s.updated_at_ms,COALESCE(p.label,'创作会话'),
                COALESCE(p.draft,''),COALESCE(p.preferred_executor,'')
         FROM creator_sessions s LEFT JOIN creator_studio_session_profiles p ON p.session_id=s.session_id
         WHERE s.agent_id=?1 AND s.scope_project_id IS ?2 AND s.scope_city_id IS ?3
         ORDER BY s.updated_at_ms DESC LIMIT ?4") .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let rows = statement.query_map(rusqlite::params![agent_id, project_id, city_id, limit], |row| {
        Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,i64>(2)?,row.get::<_,i64>(3)?,row.get::<_,String>(4)?,
            row.get::<_,String>(5)?,row.get::<_,String>(6)?))
    }).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let mut sessions = Vec::new();
    for row in rows {
        let (session_id, state, created_at_ms, updated_at_ms, label, draft, preferred_executor) = row.map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
        let latest_task = db.query_row(
            "SELECT j.job_id,j.status,t.human_request,t.artifact_json FROM creator_jobs j
             JOIN creator_studio_tasks t ON t.task_id=j.job_id WHERE j.session_id=?1 AND j.kind='studio-task'
             ORDER BY j.updated_at_ms DESC LIMIT 1", [&session_id], |row| {
                let artifact: String = row.get(3)?;
                Ok(json!({"taskId":row.get::<_,String>(0)?,"phase":row.get::<_,String>(1)?,
                    "humanRequest":row.get::<_,String>(2)?,"expectedRevision":serde_json::from_str::<Value>(&artifact).ok()
                        .and_then(|value| value.get("expectedRevision").and_then(Value::as_u64))}))
            }).optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
        sessions.push(json!({"sessionId":session_id,"label":label,"state":state,
            "createdAtMs":created_at_ms,"updatedAtMs":updated_at_ms,"latestTask":latest_task,
            "draft":draft,"preferredExecutor":preferred_executor}));
    }
    Ok(json!({"ok":true,"data":{"sessions":sessions}}))
}

fn session_payload(data_home: &Path, session_id: &str, project_id: Option<&str>, city_id: Option<&str>) -> Result<Value, ToolError> {
    let db = open_db(&sessions_db(data_home)?, false)?;
    let (agent_id, scope_project, scope_city, state) = session_scope(&db, session_id)?;
    let mut operations: Vec<Value> = Vec::new();
    if let Ok(mut statement) = db.prepare(
        "SELECT kind, ref, status, summary, created_at_ms FROM creator_session_operations
         WHERE session_id=?1 ORDER BY seq DESC LIMIT 50") {
        if let Ok(rows) = statement.query_map([session_id], |row| {
            Ok(json!({"kind":row.get::<_, String>(0)?,"ref":row.get::<_, String>(1)?,
                "status":row.get::<_, String>(2)?,"summary":row.get::<_, String>(3)?,"atMs":row.get::<_, i64>(4)?}))
        }) {
            for item in rows.flatten() { operations.push(item); }
        }
    }
    let (host_operations, host_playtests, host_available) = aggregate_host_operations(data_home, scope_project.as_deref(), scope_city.as_deref());
    operations.extend(host_playtests);
    operations.extend(host_operations);
    let jobs = session_jobs(data_home, session_id)?;
    // 会话任务历史（Studio 时间线水合）：newest-first、上限 30 条。多取 1 条
    // 只用于判定截断、不进返回体——有界返回纪律（对比文档 §7-D10）。
    let mut tasks: Vec<Value> = Vec::new();
    let mut tasks_truncated = false;
    if let Ok(mut statement) = db.prepare(
        "SELECT j.job_id, j.status, t.human_request, t.artifact_json, j.updated_at_ms
         FROM creator_jobs j JOIN creator_studio_tasks t ON t.task_id = j.job_id
         WHERE j.session_id=?1 AND j.kind='studio-task'
         ORDER BY j.updated_at_ms DESC, j.job_id DESC LIMIT 31") {
        if let Ok(rows) = statement.query_map([session_id], |row| {
            let artifact: String = row.get(3)?;
            let artifact_value: Value = serde_json::from_str(&artifact).unwrap_or(Value::Null);
            Ok(json!({"taskId":row.get::<_, String>(0)?,"phase":row.get::<_, String>(1)?,
                "humanRequest":row.get::<_, String>(2)?,
                "artifactKind":artifact_value.get("kind").and_then(Value::as_str).unwrap_or("unknown"),
                "expectedRevision":artifact_value.get("expectedRevision").and_then(Value::as_u64),
                "updatedAtMs":row.get::<_, i64>(4)?}))
        }) {
            for item in rows.flatten() { tasks.push(item); }
        }
    }
    if tasks.len() > 30 { tasks_truncated = true; tasks.truncate(30); }
    // 宿主重启的 executing 残任务在水合前惰性收尾：UI 直接看到终态而非卡死的「执行中」。
    for task in tasks.iter_mut() {
        if task["phase"] == json!("executing") {
            let task_id = task["taskId"].as_str().unwrap_or_default().to_owned();
            if !task_id.is_empty() && finalize_executor_lost(&db, &task_id) { task["phase"] = json!("failed"); }
        }
        // 失败回合带上失败码（可选字段）：历史里只有一个「失败」徽标时，用户看不到原因、
        // 也无从判断该重试还是换 Agent（2026-12-06 真机：连续三条「失败」全无说明）。
        // 只取最近一条 failure 事件的 code，且只放行标识符形态——message 等自由文本不进历史面。
        if task["phase"] == json!("failed") {
            let code = task["taskId"].as_str().and_then(|task_id| db.query_row(
                "SELECT data_json FROM creator_task_events WHERE task_id=?1 AND kind='failure' ORDER BY event_id DESC LIMIT 1",
                [task_id], |row| row.get::<_, String>(0)).ok())
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .and_then(|data| data.get("code").and_then(Value::as_str).map(str::to_owned))
                .filter(|code| !code.is_empty() && code.len() <= 64
                    && code.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'));
            if let Some(code) = code { task["failureCode"] = json!(code); }
        }
    }
    Ok(json!({"ok":true,"data":{"sessionId":session_id,"agentId":agent_id,"state":state,
        "scope":{"projectId":scope_project,"cityId":scope_city},
        "operations":operations,"jobs":jobs,
        "tasks":tasks,"tasksTruncated":tasks_truncated,
        "hostLedgerAvailable":host_available,
        "notes":if project_id.is_some() || city_id.is_some() { json!({"projectId":project_id,"cityId":city_id}) } else { Value::Null }}}))
}

/// E1 恢复语义的封装：status 面走同一 payload（重连 = 一次 status 调用恢复全部）。
fn session_status(data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let session_id = args.get("sessionId").and_then(Value::as_str).ok_or_else(|| ToolError::new("invalid_argument", "sessionId is required."))?;
    let db = open_db(&sessions_db(data_home)?, false)?;
    let (_, scope_project, scope_city, _) = session_scope(&db, session_id)?;
    session_payload(data_home, session_id, scope_project.as_deref(), scope_city.as_deref())
}

fn session_close(data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let session_id = args.get("sessionId").and_then(Value::as_str).ok_or_else(|| ToolError::new("invalid_argument", "sessionId is required."))?;
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let (_, _, _, state) = session_scope(&db, session_id)?;
    if state != "open" { return Ok(json!({"ok":true,"data":{"sessionId":session_id,"cleared":0,"state":state}})); }
    let cleared: usize = db.query_row("SELECT COUNT(*) FROM creator_session_operations WHERE session_id=?1", [session_id], |row| row.get(0))
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let now = now_ms();
    db.execute("UPDATE creator_sessions SET state='closed', updated_at_ms=?1 WHERE session_id=?2", rusqlite::params![now, session_id])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let (agent_id,_,_,_) = session_scope(&db,session_id)?;
    connection_upsert(&db,&agent_id,session_id,ConnectionUpdate { executor:None,transport:None,state:"offline",capabilities:None,stable_error:None,at_ms:now })?;
    Ok(json!({"ok":true,"data":{"sessionId":session_id,"cleared":cleared,"state":"closed"}}))
}

/// E2：world-apply 作业注册（creator_city_edit_commit 成功且宿主回报
/// runtimeStatus 时由 dispatch 钩子调用）。活状态经宿主 view_status 解析：
/// 视口 ready → ready；failed → failed；无视口（headless）如实停在 running。
pub fn register_world_apply_job(data_home: &Path, city_id: Option<&str>, revision: Option<u64>) {
    let Some(city_id) = city_id else { return };
    let Ok(db) = open_db(&sessions_db(data_home).unwrap_or_else(|_| PathBuf::from("/dev/null")), false) else { return };
    if ensure_schema(&db).is_err() { return; }
    let now = now_ms();
    let job_id = new_id("cjob-");
    let inserted = db.execute(
        "INSERT INTO creator_jobs(job_id,kind,status,subject_json,progress_json,failure_json,cancel_requested,session_id,created_at_ms,updated_at_ms)
         VALUES(?1,'world-apply','running',?2,'{\"stage\":\"layout-rebuild\"}','{}',0,NULL,?3,?3)",
        rusqlite::params![job_id, json!({"cityId":city_id,"revision":revision}).to_string(), now]);
    drop(db);
    if inserted.is_ok() {
        let _ = append_event_db(data_home,&job_id,"accepted","legacy-job","host-observed","旧 world-apply 作业已登记",&json!({"kind":"world-apply"}));
        let _ = append_event_db(data_home,&job_id,"progress","legacy-job","host-observed","等待布局重建",&json!({"status":"running","stage":"layout-rebuild"}));
    }
}

/// E2：试玩作业注册（creator_playtest_start 成功后由 dispatch 钩子调用）。
///
/// `creator_studio::run` 成功时交来的是 `{ok:true, data:{runId, releaseId, ...}}`。
/// 只读顶层 `runId` 会把成功的 start 静默丢掉，会话和 job_list 就一直是空的。
/// 同一 run 再注册一次不另开作业：幂等 start 回的是同一条试玩。
pub fn register_playtest_job(data_home: &Path, response: &Value) {
    if response.get("ok").is_some_and(|flag| flag != &Value::Bool(true)) { return; }
    let body = response.get("data").filter(|value| value.is_object()).unwrap_or(response);
    let Some(run_id) = body.get("runId").and_then(Value::as_str).filter(|run_id| valid_playtest_run_id(run_id)) else { return };
    let Ok(db) = open_db(&sessions_db(data_home).unwrap_or_else(|_| PathBuf::from("/dev/null")), false) else { return };
    if ensure_schema(&db).is_err() { return; }
    let needle = format!("\"runId\":\"{run_id}\"");
    let existing: i64 = db.query_row(
        "SELECT COUNT(*) FROM creator_jobs WHERE kind='playtest' AND instr(subject_json, ?1) > 0",
        [&needle], |row| row.get(0)).unwrap_or(0);
    if existing > 0 { return; }
    let now = now_ms();
    let job_id = new_id("cjob-");
    let inserted = db.execute(
        "INSERT INTO creator_jobs(job_id,kind,status,subject_json,progress_json,failure_json,cancel_requested,session_id,created_at_ms,updated_at_ms)
         VALUES(?1,'playtest','running',?2,'{\"stage\":\"playtest\"}','{}',0,NULL,?3,?3)",
        rusqlite::params![job_id, json!({"runId":run_id,"releaseId":body.get("releaseId")}).to_string(), now]);
    drop(db);
    if inserted.is_ok() {
        let _ = append_event_db(data_home,&job_id,"accepted","legacy-job","host-observed","旧 playtest 作业已登记",&json!({"kind":"playtest","runId":run_id}));
        let _ = append_event_db(data_home,&job_id,"progress","legacy-job","host-observed","等待试玩结果",&json!({"status":"running","stage":"playtest"}));
    }
}

pub(super) fn valid_playtest_run_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty() && bytes.len() <= 128 && bytes[0].is_ascii_alphanumeric()
        && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'))
}

/// E2：world-apply 作业的活状态经宿主 view_status 解析（ready→ready、failed→failed、
/// 其余/无视口→保持 running——headless 下布局重建不可观察，如实不假装完成）。
fn resolve_world_apply_job(data_home: &Path, job: &Value) -> Value {
    let Some(city_id) = job["subject"].get("cityId").and_then(Value::as_str) else { return job.clone() };
    if job["status"] != json!("running") { return job.clone(); }
    let Ok(state) = super::creator_studio::call(data_home, "creator.city.view.status", &json!({"cityId":city_id}), 5_000) else { return job.clone() };
    let view_state = state.get("status").and_then(Value::as_str).unwrap_or("");
    let mut resolved = job.clone();
    match view_state {
        "ready" => { resolved["status"] = json!("ready"); resolved["progress"]["stage"] = json!("layout-ready"); }
        "failed" => { resolved["status"] = json!("failed"); resolved["failure"] = json!({"code":"creator_layout_build_failed"}); }
        _ => {}
    }
    resolved
}

/// E2：playtest 作业的活状态从宿主编排库只读解析（pending/claimed→running）。
fn resolve_playtest_job(data_home: &Path, job: &Value) -> Value {
    let Some(run_id) = job["subject"].get("runId").and_then(Value::as_str) else { return job.clone() };
    let host = data_home.join("state/creator/projects.sqlite");
    let Ok(db) = open_db(&host, true) else { return job.clone() };
    let Ok((status, failure_code, finished_at)) = db.query_row(
        "SELECT status, failure_code, finished_at_ms FROM creator_playtest_runs WHERE run_id=?1", [run_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, Option<i64>>(2)?)))
    else { return job.clone() };
    let mut resolved = job.clone();
    resolved["status"] = json!(match status.as_str() {
        "pending" | "claimed" => "running",
        "completed" => "ready",
        "failed" => "failed",
        "cancelled" => "cancelled",
        "expired" => "expired",
        other => other,
    });
    resolved["progress"]["stage"] = json!(status);
    if let Some(code) = failure_code { resolved["failure"] = json!({"code": code}); }
    if let Some(at) = finished_at { resolved["finishedAtMs"] = json!(at); }
    resolved
}

fn session_jobs(data_home: &Path, session_id: &str) -> Result<Vec<Value>, ToolError> {
    let db = open_db(&sessions_db(data_home)?, false)?;
    let mut jobs = Vec::new();
    if let Ok(mut statement) = db.prepare(
        "SELECT job_id, kind, status, subject_json, progress_json, failure_json, cancel_requested, created_at_ms, updated_at_ms
         FROM creator_jobs WHERE session_id=?1 OR session_id IS NULL ORDER BY updated_at_ms DESC LIMIT 50") {
        if let Ok(rows) = statement.query_map([session_id], |row| {
            let subject: String = row.get(3)?;
            let progress: String = row.get(4)?;
            let failure: String = row.get(5)?;
            let parse = |text: &str| serde_json::from_str::<Value>(text).unwrap_or(json!({}));
            Ok(json!({"jobId":row.get::<_, String>(0)?,"kind":row.get::<_, String>(1)?,"status":row.get::<_, String>(2)?,
                "subject":parse(&subject),"progress":parse(&progress),
                "failure":parse(&failure).as_object().filter(|object| !object.is_empty()).map(|object| Value::Object(object.clone())).unwrap_or(Value::Null),
                "cancelRequested":row.get::<_, i64>(6)? != 0,"createdAtMs":row.get::<_, i64>(7)?,"updatedAtMs":row.get::<_, i64>(8)?}))
        }) {
            for item in rows.flatten() { jobs.push(item); }
        }
    }
    let jobs: Vec<Value> = jobs.into_iter().map(|job| match job["kind"].as_str() {
        Some("playtest") => resolve_playtest_job(data_home, &job),
        Some("world-apply") => resolve_world_apply_job(data_home, &job),
        Some("studio-task") => task_payload(data_home, job["jobId"].as_str().unwrap_or_default()).unwrap_or(job),
        _ => job,
    }).collect();
    for job in jobs.iter().filter(|job| matches!(job["kind"].as_str(),Some("playtest") | Some("world-apply"))) {
        record_legacy_job_projection(data_home,job);
    }
    Ok(jobs)
}

fn job_payload(data_home: &Path, job_id: &str) -> Result<Value, ToolError> {
    let db = open_db(&sessions_db(data_home)?, false)?;
    let row = db.query_row(
        "SELECT job_id, kind, status, subject_json, progress_json, failure_json, cancel_requested, created_at_ms, updated_at_ms
         FROM creator_jobs WHERE job_id=?1", [job_id],
        |row| {
            let subject: String = row.get(3)?;
            let progress: String = row.get(4)?;
            let failure: String = row.get(5)?;
            let parse = |text: &str| serde_json::from_str::<Value>(text).unwrap_or(json!({}));
            Ok(json!({"jobId":row.get::<_, String>(0)?,"kind":row.get::<_, String>(1)?,"status":row.get::<_, String>(2)?,
                "subject":parse(&subject),"progress":parse(&progress),
                "failure":parse(&failure).as_object().filter(|object| !object.is_empty()).map(|object| Value::Object(object.clone())).unwrap_or(Value::Null),
                "cancelRequested":row.get::<_, i64>(6)? != 0,"createdAtMs":row.get::<_, i64>(7)?,"updatedAtMs":row.get::<_, i64>(8)?}))
        })
        .map_err(|_| ToolError::new("creator_job_not_found", "Unknown jobId; list jobs with creator_job_list."))?;
    let job = match row["kind"].as_str() {
        Some("playtest") => resolve_playtest_job(data_home, &row),
        Some("world-apply") => resolve_world_apply_job(data_home, &row),
        Some("studio-task") => task_payload(data_home, row["jobId"].as_str().unwrap_or_default()).unwrap_or(row),
        _ => row,
    };
    if matches!(job["kind"].as_str(),Some("playtest") | Some("world-apply")) { record_legacy_job_projection(data_home,&job); }
    Ok(job)
}

fn job_list(data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let session_id = args.get("sessionId").and_then(Value::as_str).ok_or_else(|| ToolError::new("invalid_argument", "sessionId is required."))?;
    let kind = args.get("kind").and_then(Value::as_str);
    let mut jobs = session_jobs(data_home, session_id)?;
    if let Some(kind) = kind { jobs.retain(|job| job["kind"] == json!(kind)); }
    Ok(json!({"ok":true,"data":{"jobs":jobs}}))
}

fn job_status(data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let job_id = args.get("jobId").and_then(Value::as_str).ok_or_else(|| ToolError::new("invalid_argument", "jobId is required."))?;
    Ok(json!({"ok":true,"data":job_payload(data_home, job_id)?}))
}

fn job_wait(data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let job_id = args.get("jobId").and_then(Value::as_str).ok_or_else(|| ToolError::new("invalid_argument", "jobId is required."))?;
    let timeout = args.get("timeoutMs").and_then(Value::as_u64).unwrap_or(30_000).min(JOB_WAIT_MAX_MS);
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout);
    loop {
        let job = job_payload(data_home, job_id)?;
        let terminal = if job["kind"] == "studio-task" {
            matches!(job["status"].as_str(), Some("accepted") | Some("rejected") | Some("failed") | Some("cancelled"))
        } else {
            matches!(job["status"].as_str(), Some("ready") | Some("failed") | Some("cancelled") | Some("expired"))
        };
        if terminal { return Ok(json!({"ok":true,"data":job})); }
        if std::time::Instant::now() >= deadline {
            return Ok(json!({"ok":true,"data":{"job":job,"waitTimedOut":true}}));
        }
        std::thread::sleep(std::time::Duration::from_millis(JOB_WAIT_POLL_MS));
    }
}

fn job_cancel(data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let job_id = args.get("jobId").and_then(Value::as_str).ok_or_else(|| ToolError::new("invalid_argument", "jobId is required."))?;
    let job = job_payload(data_home, job_id)?;
    let terminal = if job["kind"] == "studio-task" {
        matches!(job["status"].as_str(), Some("accepted") | Some("rejected") | Some("failed") | Some("cancelled"))
    } else {
        matches!(job["status"].as_str(), Some("ready") | Some("failed") | Some("cancelled") | Some("expired"))
    };
    if terminal { return Err(ToolError::new("creator_job_not_cancellable", format!("Job is already terminal ({}).", job["status"]))); }
    if job["kind"] == "studio-task" {
        return task_cancel(data_home, &json!({"taskId":job_id,"operationId":new_id("task-cancel-")}));
    }
    if job["kind"] == "playtest" {
        // 试玩取消走宿主试玩取消工具（协作式取消位留给其余作业种类）。
        return Err(ToolError::new("creator_job_not_cancellable", "Playtest jobs cancel via creator_playtest_cancel.")
            .with_next(json!({"tool":"creator_playtest_cancel","args":{"runId":job["subject"]["runId"]},"note":"试玩取消走宿主试玩生命周期。"})));
    }
    let db = open_db(&sessions_db(data_home)?, false)?;
    db.execute("UPDATE creator_jobs SET cancel_requested=1, updated_at_ms=?1 WHERE job_id=?2", rusqlite::params![now_ms(), job_id])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    drop(db);
    let _ = append_event_db(data_home,job_id,"cancel","studio","creator-declared","已请求协作式取消",&json!({"cancelRequested":true}));
    Ok(json!({"ok":true,"data":{"jobId":job_id,"cancelRequested":true}}))
}

/// E4：可玩性判别（§3.4）。数据源 = capabilities.json 的 gameTypes 投影（app registry
/// 真实注册状态经生成链），playtestSupported 只认 builtin-adapter——「模板存在」≠「可试玩」。
fn game_type_list(_data_home: &Path, args: &Value) -> Result<Value, ToolError> {
    let descriptor = super::creator_studio::creator_descriptor_public();
    let types = descriptor.get("capabilities").and_then(|c| c.get("categories")).and_then(|c| c.get("gameTypes"))
        .and_then(|g| g.get("types")).and_then(Value::as_array)
        .ok_or_else(|| ToolError::new("data_unavailable", "gameTypes projection is unavailable."))?;
    let status_filter = args.get("status").and_then(Value::as_str);
    let mut game_types = Vec::new();
    for entry in types {
        let status = entry.get("status").and_then(Value::as_str).unwrap_or("planned");
        if status_filter.is_some_and(|filter| filter != status) { continue; }
        let playtest_supported = status == "builtin-adapter";
        game_types.push(json!({
            "id": entry.get("id"), "label": entry.get("label"), "template": entry.get("template"),
            "runtime": entry.get("runtime"), "status": status,
            "playtestSupported": playtest_supported,
            "note": if playtest_supported { Value::Null } else { json!("此类型未注册运行时适配器，不可试玩；模板存在不代表可玩。") },
        }));
    }
    Ok(json!({"ok":true,"data":{"gameTypes":game_types}}))
}


fn task_id_arg(payload: &Value, key: &str) -> Result<String, ToolError> {
    payload.get(key).and_then(Value::as_str).filter(|value| valid_playtest_run_id(value))
        .map(str::to_owned).ok_or_else(|| ToolError::new("invalid_argument", format!("{key} must be a stable id.")))
}
fn task_text_arg(payload: &Value, key: &str, max: usize) -> Result<String, ToolError> {
    let value = payload.get(key).and_then(Value::as_str).unwrap_or_default();
    if value.trim().is_empty() || value.chars().count() > max || value.chars().any(char::is_control) {
        return Err(ToolError::new("invalid_argument", format!("{key} must be non-empty, bounded text.")));
    }
    Ok(value.to_owned())
}
fn task_revision_arg(payload: &Value, key: &str) -> Result<u64, ToolError> {
    payload.get(key).and_then(Value::as_u64).ok_or_else(|| ToolError::new("invalid_argument", format!("{key} must be a non-negative integer.")))
}
fn task_canonical_json(value: &Value) -> Result<String, ToolError> {
    fn write(value: &Value, out: &mut String) {
        match value {
            Value::Object(object) => {
                out.push('{');
                let mut keys: Vec<&String> = object.keys().collect();
                keys.sort();
                for (index, key) in keys.iter().enumerate() {
                    if index > 0 { out.push(','); }
                    out.push_str(&serde_json::to_string(key).unwrap_or_else(|_| "\"\"".into()));
                    out.push(':');
                    write(&object[*key], out);
                }
                out.push('}');
            }
            Value::Array(items) => {
                out.push('[');
                for (index, item) in items.iter().enumerate() {
                    if index > 0 { out.push(','); }
                    write(item, out);
                }
                out.push(']');
            }
            _ => out.push_str(&serde_json::to_string(value).unwrap_or_else(|_| "null".into())),
        }
    }
    let mut out = String::new();
    write(value, &mut out);
    Ok(out)
}
fn task_digest(text: &str) -> String { format!("sha256:{:x}", Sha256::digest(text.as_bytes())) }

fn task_hash(payload: &Value) -> Result<String, ToolError> {
    let canonical = task_canonical_json(payload)?;
    Ok(task_digest(&canonical))
}
fn task_receipt(tx: &rusqlite::Transaction<'_>, operation_id: &str, hash: &str) -> Result<Option<Value>, ToolError> {
    let previous: Option<(String,String)> = tx.query_row("SELECT request_hash,result_json FROM creator_studio_task_receipts WHERE operation_id=?1",
        [operation_id], |row| Ok((row.get(0)?,row.get(1)?))).optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    match previous {
        Some((existing, result)) if existing == hash => Ok(Some(serde_json::from_str(&result).map_err(|_| ToolError::new("storage_unavailable", "Task receipt is damaged."))?)),
        Some(_) => Err(ToolError::new("operation_id_conflict", "operationId was already used for a different task request.")),
        None => Ok(None),
    }
}
fn task_save_receipt(tx: &rusqlite::Transaction<'_>, operation_id: &str, hash: &str, result: &Value) -> Result<(), ToolError> {
    let canonical = task_canonical_json(result)?;
    tx.execute("INSERT INTO creator_studio_task_receipts(operation_id,request_hash,result_json,created_at_ms) VALUES(?1,?2,?3,?4)",
        rusqlite::params![operation_id,hash,canonical,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    Ok(())
}
/// 64 位小写 hex 内容摘要（code-game 工作区 digest_workspace 的输出形态）。
fn valid_content_digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

/// expectedArtifactRevision 的 CAS 读取：creator-project/city/story 是 u64 修订号，
/// code-game 是 64-hex 工作区内容摘要（PR10）。两种形态都收；真正的现势比对在
/// artifact_revision_matches（按 artifact 身份逐值比对，不猜形态）。
fn task_artifact_revision_arg(payload: &Value) -> Result<Value, ToolError> {
    let value = payload.get("expectedArtifactRevision")
        .ok_or_else(|| ToolError::new("invalid_argument", "expectedArtifactRevision is required."))?;
    match value {
        Value::Number(number) if number.is_u64() => Ok(value.clone()),
        Value::String(text) if valid_content_digest(text) => Ok(value.clone()),
        _ => Err(ToolError::new("invalid_argument", "expectedArtifactRevision must be a revision integer or a 64-hex content digest.")),
    }
}

/// artifact.expectedRevision 与请求期望值的 CAS 比对（修订号或内容摘要原值相等）。
fn artifact_revision_matches(artifact: &Value, expected: &Value) -> bool {
    artifact.get("expectedRevision") == Some(expected)
}

fn task_artifact(payload: &Value) -> Result<Value, ToolError> {
    let artifact = payload.get("artifact").and_then(Value::as_object).ok_or_else(|| ToolError::new("invalid_argument", "artifact is required."))?;
    let kind = artifact.get("kind").and_then(Value::as_str).ok_or_else(|| ToolError::new("invalid_argument", "artifact.kind is required."))?;
    let id_key = match kind {
        "creator-project" => "projectId",
        "creator-city" => "cityId",
        "creator-story" => "storyId",
        // PR10：code-game 工作区作为第四种 Studio Task 工件。身份住在文件系统
        // （data_home/code-games/workspaces/<workspaceId>/workspace.json 注册表），
        // expectedRevision 是 64-hex 内容摘要（digest_workspace 同配方），不是
        // projects.sqlite 里的 u64 修订号。
        "code-game" => "workspaceId",
        _ => return Err(ToolError::new("invalid_argument", "artifact.kind must be creator-project, creator-city, creator-story or code-game.")),
    };
    // 键数规则（严格）：project/city/story 恰好 3 键；code-game 恰好 3 或 4 键，
    // 第 4 键只能是可选 baseBuildId（任务锚定的基线密封构建）。
    let keys_ok = artifact.len() == 3 || (kind == "code-game" && artifact.len() == 4 && artifact.contains_key("baseBuildId"));
    if !keys_ok { return Err(ToolError::new("invalid_argument", "artifact must contain exactly kind, the scope id and expectedRevision, plus optional baseBuildId for code-game.")); }
    let scope_id = artifact.get(id_key).and_then(Value::as_str).filter(|value| valid_playtest_run_id(value))
        .ok_or_else(|| ToolError::new("invalid_argument", format!("artifact.{id_key} is invalid.")))?;
    let expected_revision = if kind == "code-game" {
        let digest = artifact.get("expectedRevision").and_then(Value::as_str).filter(|value| valid_content_digest(value))
            .ok_or_else(|| ToolError::new("invalid_argument", "artifact.expectedRevision must be a 64-hex workspace content digest."))?;
        json!(digest)
    } else {
        json!(artifact.get("expectedRevision").and_then(Value::as_u64)
            .ok_or_else(|| ToolError::new("invalid_argument", "artifact.expectedRevision is required."))?)
    };
    let mut normalized = serde_json::Map::new();
    normalized.insert("kind".into(), json!(kind));
    normalized.insert(id_key.to_string(), json!(scope_id));
    normalized.insert("expectedRevision".into(), expected_revision);
    if let Some(base) = artifact.get("baseBuildId").and_then(Value::as_str).filter(|value| valid_content_digest(value)) {
        if kind != "code-game" { return Err(ToolError::new("invalid_argument", "artifact.baseBuildId only applies to code-game artifacts.")); }
        normalized.insert("baseBuildId".into(), json!(base));
    } else if artifact.contains_key("baseBuildId") {
        return Err(ToolError::new("invalid_argument", "artifact.baseBuildId must be a 64-hex sealed build id."));
    }
    Ok(Value::Object(normalized))
}
fn task_check_artifact(data_home: &Path, artifact: &Value) -> Result<(), ToolError> {
    // PR10：code-game 的权威源是文件系统而非 projects.sqlite——code-game 身份不在
    // 宿主 scope 表里。workspace.json 是 PR02 原子落盘的注册表（含 workspaceId/
    // gameId），read_meta 每次用 digest_workspace 现场重算整树摘要——这正是
    // PR02–09 全链（文件 CAS、候选 fork、sealed build）共同采信的 CAS token，
    // 对照它就是对照权威现势，与 scope 表 CAS 同语义：不等即 revision_conflict。
    if artifact["kind"].as_str() == Some("code-game") {
        let workspace_id = artifact["workspaceId"].as_str().unwrap_or_default();
        let meta = super::creator_code_workspace::workspace_dir(data_home, workspace_id)
            .and_then(|directory| super::creator_code_workspace::read_meta(&directory))?;
        if meta.revision != artifact["expectedRevision"].as_str().unwrap_or_default() {
            return Err(ToolError::new("revision_conflict", "Task artifact revision does not match the authoritative workspace digest."));
        }
        // 可选 baseBuildId：必须是密封了该工作区该摘要的构建（builder 落盘的
        // build.json 是唯一证据面）；锚定失效同样按 revision_conflict 拒绝。
        if let Some(base_build_id) = artifact["baseBuildId"].as_str() {
            let sealed = super::creator_code_workspace::build_workspace_revision(data_home, base_build_id, &meta)?;
            if sealed != meta.revision {
                return Err(ToolError::new("revision_conflict", "Task artifact baseBuildId does not seal the bound workspace revision."));
            }
        }
        return Ok(());
    }
    let host = data_home.join("state/creator/projects.sqlite");
    let db = open_db(&host, false)?;
    let scope_id = artifact["projectId"].as_str()
        .or_else(|| artifact["cityId"].as_str())
        .or_else(|| artifact["storyId"].as_str()).unwrap_or_default();
    let expected = artifact["expectedRevision"].as_u64().unwrap_or(u64::MAX);
    let (table, column) = match artifact["kind"].as_str().unwrap_or("creator-project") {
        "creator-city" => ("creator_cities", "city_id"),
        "creator-story" => ("story_projects", "story_id"),
        _ => ("creator_projects", "project_id"),
    };
    let current: Option<u64> = db.query_row(&format!("SELECT revision FROM {table} WHERE {column}=?1"), [scope_id], |row| row.get(0))
        .optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if current != Some(expected) { return Err(ToolError::new("revision_conflict", "Task artifact revision does not match the authoritative scope.")); }
    Ok(())
}

/// targetRefs 单条错误的稳定封装：码 + 条目下标定位，消息可执行。
fn target_ref_error(code: &'static str, index: usize, message: &str) -> ToolError {
    ToolError::new(code, format!("targetRefs[{index}] {message}"))
}

/// 读取 scope 表的 JSON 文档列（损坏文档按空对象处理：成员资格查不到即 not_found，
/// 绝不因文档损坏而放行引用）。与 task_check_artifact 一致以读写方式打开 WAL 库。
fn scope_document(db: &rusqlite::Connection, table: &str, column: &str, scope_id: &str, json_column: &str) -> Result<Option<Value>, ToolError> {
    let raw: Option<String> = db.query_row(&format!("SELECT {json_column} FROM {table} WHERE {column}=?1"), [scope_id],
        |row| row.get(0)).optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    Ok(raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok()))
}

/// PR03 targetRefs 权威校验（task_target_refs 只保证形状）：逐条对照宿主权威源。
/// 权威源与各自能核对的面：
/// - `projectRevision` 必须等于任务 artifact 的 expectedRevision（artifact 已被
///   task_check_artifact 对照 scope 表 CAS 校验，链条权威）→ 不等即 stale；
/// - entityId 成员资格（可达权威源处强制）：creator-project 的 scene.objects、
///   Story 的 graph.nodes / canon.characters；City 建筑实体属于 City 运行时库，
///   不在本层可读范围——如实跳过（残留限制，不是放行依据）；
/// - cityRevision/worldRevision 出现时必须匹配 artifact 绑定的 City 权威快照
///   （creator_cities.revision 与 document.worldRevision）；artifact 无 City 绑定
///   或绑定 City 不存在 = scope conflict；
/// - previewId 对照宿主 Preview 台账（creator.task.preview.verify broker，带 TTL
///   清扫）核对存在与 project 归属。台账只覆盖 creator-project 场景 Preview
///   （宿主 run_task_preview_verify 只查 project 预览注册表），City/Story Preview
///   无此权威面——如实跳过。宿主不在场时诚实失败（fail-closed），绝不把不可
///   校验的引用当有效放行。
fn task_check_target_refs(data_home: &Path, artifact: &Value, target_refs: &Value) -> Result<(), ToolError> {
    const PREVIEW_VERIFY_TIMEOUT_MS: u64 = 3_000;
    let Some(refs) = target_refs.as_array().filter(|refs| !refs.is_empty()) else { return Ok(()); };
    let kind = artifact["kind"].as_str().unwrap_or("creator-project");
    // PR10：code-game 引用的权威源是工作区文件系统（与 artifact 同源）。entityId
    // 必须是工作区里真实存在的相对路径文件；projectRevision 必须等于任务绑定的
    // 内容摘要。code-game 的 Preview 是独立 code-preview 窗口，宿主场景 Preview
    // 台账无法核对——如实跳过该子项核对（残留限制：code-preview 请求与任务的
    // 绑定不在本层验证；scope 与 revision 检查仍然强制）。
    if kind == "code-game" {
        let workspace_id = artifact["workspaceId"].as_str().unwrap_or_default();
        let expected = artifact["expectedRevision"].as_str().unwrap_or_default();
        let directory = super::creator_code_workspace::workspace_dir(data_home, workspace_id)?;
        let files = super::creator_code_workspace::list_files(&directory)?;
        for (index, item) in refs.iter().enumerate() {
            if item["projectRevision"].as_str() != Some(expected) {
                return Err(target_ref_error("creator_target_ref_stale", index, "projectRevision does not match the task artifact's authoritative workspace digest."));
            }
            if item["entityKind"].as_str().unwrap_or_default() != "code-file" {
                return Err(target_ref_error("creator_target_ref_scope_conflict", index, "entityKind does not belong to a code-game artifact."));
            }
            let entity_id = item["entityId"].as_str().unwrap_or_default();
            let in_workspace = super::creator_code_workspace::safe_relative_path(&json!({"relativePath": entity_id})).is_ok()
                && files.iter().any(|(path, _)| path == entity_id);
            if !in_workspace {
                return Err(target_ref_error("creator_target_ref_not_found", index, "entityId is not a file in the authoritative Code Game workspace."));
            }
        }
        return Ok(());
    }
    let host = data_home.join("state/creator/projects.sqlite");
    let db = open_db(&host, false)?;
    let scope_id = artifact["projectId"].as_str()
        .or_else(|| artifact["cityId"].as_str())
        .or_else(|| artifact["storyId"].as_str()).unwrap_or_default();
    let expected_revision = artifact["expectedRevision"].as_u64().unwrap_or(u64::MAX);
    let project_document = if kind == "creator-project" { scope_document(&db, "creator_projects", "project_id", scope_id, "document_json")? } else { None };
    let story_documents = if kind == "creator-story" {
        let row: Option<(String, String)> = db.query_row("SELECT graph_json,canon_json FROM story_projects WHERE story_id=?1", [scope_id],
            |row| Ok((row.get(0)?, row.get(1)?))).optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
        row.map(|(graph, canon)| (serde_json::from_str::<Value>(&graph).ok(), serde_json::from_str::<Value>(&canon).ok()))
    } else { None };
    // artifact → 权威 City 绑定：city 字段只在能落到绑定 City 的权威快照时才可核对。
    let bound_city_id = match kind {
        "creator-city" => Some(scope_id.to_owned()),
        "creator-project" => project_document.as_ref().and_then(|document| document["cityId"].as_str()).map(str::to_owned),
        _ => None,
    };
    for (index, item) in refs.iter().enumerate() {
        // 1) projectRevision：与任务 artifact 的权威 revision 一致。
        if item["projectRevision"].as_u64() != Some(expected_revision) {
            return Err(target_ref_error("creator_target_ref_stale", index, "projectRevision does not match the task artifact's authoritative revision."));
        }
        let entity_id = item["entityId"].as_str().unwrap_or_default();
        let entity_kind = item["entityKind"].as_str().unwrap_or_default();
        // 2) entityId 成员资格（权威源可达处强制）。
        match kind {
            "creator-project" => {
                if !entity_kind.starts_with("scene-") {
                    return Err(target_ref_error("creator_target_ref_scope_conflict", index, "entityKind does not belong to a creator-project scene."));
                }
                let present = project_document.as_ref()
                    .and_then(|document| document["scene"]["objects"].as_array())
                    .is_some_and(|objects| objects.iter().any(|object| object["id"].as_str() == Some(entity_id)));
                if !present {
                    return Err(target_ref_error("creator_target_ref_not_found", index, "entityId is not a scene object of the authoritative project document."));
                }
            }
            "creator-story" => match entity_kind {
                "story-node" if story_documents.as_ref().and_then(|(graph, _)| graph.as_ref())
                    .and_then(|graph| graph["nodes"].as_array())
                    .is_some_and(|nodes| nodes.iter().any(|node| node["id"].as_str() == Some(entity_id))) => {}
                "story-character" if story_documents.as_ref().and_then(|(_, canon)| canon.as_ref())
                    .and_then(|canon| canon["characters"].as_array())
                    .is_some_and(|characters| characters.iter().any(|character| character["id"].as_str() == Some(entity_id))) => {}
                "story-node" | "story-character" => {
                    return Err(target_ref_error("creator_target_ref_not_found", index, "entityId is not in the authoritative story graph/canon."));
                }
                _ => return Err(target_ref_error("creator_target_ref_scope_conflict", index, "entityKind does not belong to a creator-story artifact.")),
            },
            // creator-city：持久化建筑/装饰的成员库不在本层可读范围；W05 场景
            // 实体必须由一个 live candidate preview 证明（Host 本地候选库），
            // 不能只凭 entityKind 放行。
            _ => {
                if !matches!(entity_kind, "city-building" | "city-decor" | "scene-model" | "scene-collider" | "scene-anchor") {
                    return Err(target_ref_error("creator_target_ref_scope_conflict", index, "entityKind does not belong to a creator-city artifact."));
                }
                if entity_kind.starts_with("scene-") {
                    let preview_id = item["previewId"].as_str().unwrap_or_default();
                    if preview_id.is_empty() {
                        return Err(target_ref_error("creator_target_ref_scope_conflict", index, "scene entity targetRefs require a Host-issued previewId."));
                    }
                    let response = match agent_vitals_query::query::plugin_calls::call(data_home, "creator-studio",
                        "creator.city.scene.candidate.verify",
                        &json!({"cityId":scope_id,"previewId":preview_id,"entityId":entity_id}),
                        PREVIEW_VERIFY_TIMEOUT_MS) {
                        Ok(response) => response,
                        Err(code) => return Err(ToolError::new("plugin_unavailable",
                            format!("targetRefs[{index}] City candidate could not be verified against the host candidate ledger ({code}); retry with the desktop host running."))),
                    };
                    if response["ok"] != true {
                        let code = response["error"]["code"].as_str().unwrap_or_default();
                        return Err(match code {
                            "city_scene_candidate_expired" | "city_scene_candidate_entity_missing" =>
                                target_ref_error("creator_target_ref_not_found", index,
                                    "previewId/entityId is not a live candidate entity (expired, discarded or forged)."),
                            "city_scene_candidate_scope_mismatch" | "permission_denied" =>
                                target_ref_error("creator_target_ref_scope_conflict", index,
                                    "previewId does not belong to this City's candidate scope."),
                            "city_scene_candidate_stale" =>
                                target_ref_error("creator_target_ref_stale", index,
                                    "the candidate preview advanced; reselect the entity and retry."),
                            _ => ToolError::new("data_unavailable", format!("targetRefs[{index}] City candidate verification failed ({code}).")),
                        });
                    }
                }
            },
        }
        // 3) city 字段：匹配绑定 City 的权威快照（revision + worldRevision）。
        if item["cityRevision"].is_u64() || item["worldRevision"].is_string() {
            let Some(city_id) = bound_city_id.as_deref() else {
                return Err(target_ref_error("creator_target_ref_scope_conflict", index, "the task artifact has no authoritative City binding, so city fields cannot be honoured."));
            };
            let city_row: Option<(u64, String)> = db.query_row("SELECT revision,document_json FROM creator_cities WHERE city_id=?1", [city_id],
                |row| Ok((row.get(0)?, row.get(1)?))).optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            let Some((city_revision, city_raw)) = city_row else {
                return Err(target_ref_error("creator_target_ref_scope_conflict", index, "the artifact's bound City does not exist in the authoritative scope table."));
            };
            if item["cityRevision"].as_u64() != Some(city_revision) {
                return Err(target_ref_error("creator_target_ref_stale", index, "cityRevision does not match the bound City's authoritative revision."));
            }
            let authoritative_world = serde_json::from_str::<Value>(&city_raw).ok()
                .and_then(|document| document["worldRevision"].as_str().map(str::to_owned));
            // 旧 City 快照可能没有 worldRevision 概念：该子项不可核时如实跳过（cityRevision 已核对）。
            if let (Some(expected_world), Some(actual_world)) = (item["worldRevision"].as_str(), authoritative_world.as_deref()) {
                if expected_world != actual_world {
                    return Err(target_ref_error("creator_target_ref_stale", index, "worldRevision does not match the bound City's authoritative world revision."));
                }
            }
        }
        // 4) previewId：宿主 Preview 台账（仅 creator-project 场景 Preview 有权威面）。
        if kind == "creator-project" {
            let response = match agent_vitals_query::query::plugin_calls::call(data_home, "creator-studio",
                "creator.task.preview.verify", &json!({"projectId":scope_id,"previewId":item["previewId"].as_str().unwrap_or_default()}),
                PREVIEW_VERIFY_TIMEOUT_MS) {
                Ok(response) => response,
                // 传输层不可达 = 宿主 Preview 台账不可用：诚实失败（fail-closed），
                // 并跳过余下条目（宿主缺席时逐条再等超时没有意义）。
                Err(code) => return Err(ToolError::new("plugin_unavailable",
                    format!("targetRefs[{index}] preview could not be verified against the host preview ledger ({code}); retry with the desktop host running."))),
            };
            if response["ok"] != true {
                let code = response["error"]["code"].as_str().unwrap_or_default();
                return Err(match code {
                    "creator_preview_not_found" => target_ref_error("creator_target_ref_not_found", index,
                        "previewId is unknown to the host preview ledger (expired, consumed or forged)."),
                    "creator_preview_project_mismatch" => target_ref_error("creator_target_ref_scope_conflict", index,
                        "previewId belongs to a different project's preview."),
                    _ => ToolError::new("data_unavailable", format!("targetRefs[{index}] preview verification failed ({code}).")),
                });
            }
        }
    }
    Ok(())
}

/// 有界读取 sealed 构建记录（code-games/builds/<buildId>/build.json，≤64KiB，
/// 与 creator_code_workspace 同预算）。buildId 已由调用方按 64-hex 校验，无路径注入。
fn code_build_record(data_home: &Path, build_id: &str) -> Result<Value, ToolError> {
    let path = data_home.join("code-games").join("builds").join(build_id).join("build.json");
    let bytes = std::fs::read(&path).map_err(|_| ToolError::new("not_found", "No sealed build for that buildId in this data home."))?;
    if bytes.len() > 64 * 1024 { return Err(ToolError::new("data_unavailable", "The sealed build record exceeds the read budget.")); }
    serde_json::from_slice(&bytes).map_err(|_| ToolError::new("data_unavailable", "The sealed build record is malformed."))
}

/// 有界读取无头测试记录（state/creator/code-games/tests/<buildId>.json）。
fn code_test_record_for(data_home: &Path, build_id: &str) -> Result<Value, ToolError> {
    let path = data_home.join("state/creator/code-games").join("tests").join(format!("{build_id}.json"));
    let bytes = std::fs::read(&path).map_err(|_| ToolError::new("not_found", "No headless test record for that buildId in this data home."))?;
    if bytes.len() > 64 * 1024 { return Err(ToolError::new("data_unavailable", "The test record exceeds the read budget.")); }
    serde_json::from_slice(&bytes).map_err(|_| ToolError::new("data_unavailable", "The test record is malformed."))
}

/// PR10 code-game 真实工作闸（push 执行成功与 pull 提交共用）：buildId 必须密封
/// 「从任务绑定摘要 fork 出的候选」的整树摘要（`candidate:<C>:<digest>`，PR09
/// 构建密封身份），候选记录必须属于本工作区且 fork 自任务绑定的摘要，且该构建
/// 的无头测试记录 verdict=passed。全部证据读自宿主/MCP 自有状态（code-games/
/// builds、candidates、state/creator/code-games/tests），绝不采信 Agent 自述。
/// 返回核对后的事实块（buildId/candidateId/candidateRevision/verdict）。
pub(crate) fn verify_code_game_build(data_home: &Path, artifact: &Value, build_id: &str) -> Result<Value, ToolError> {
    if !valid_content_digest(build_id) { return Err(ToolError::new("invalid_argument", "buildId must be a 64-hex sealed build id.")); }
    let workspace_id = artifact["workspaceId"].as_str().unwrap_or_default();
    let expected = artifact["expectedRevision"].as_str().unwrap_or_default();
    let record = code_build_record(data_home, build_id)?;
    if record["buildId"].as_str() != Some(build_id) {
        return Err(ToolError::new("workspace_build_mismatch", "The sealed build record does not match the submitted buildId."));
    }
    // 基线构建（workspace: 前缀）带不进新工作：任务 CAS 钉住基线摘要，候选提交前
    // 基线不动，所以真实工作只能经候选链证明。
    let Some((candidate_id, candidate_revision)) = record["sourceRevision"].as_str()
        .and_then(|source| source.strip_prefix("candidate:"))
        .and_then(|rest| rest.split_once(':'))
        .filter(|(_, digest)| valid_content_digest(digest))
        .map(|(id, digest)| (id.to_owned(), digest.to_owned())) else {
        return Err(ToolError::new("workspace_build_mismatch", "This build is not a sealed candidate build. Run creator_code_build inside a candidate forked from the bound revision and submit that buildId."));
    };
    if record["gameId"].as_str().map(str::to_owned)
        != super::creator_code_workspace::workspace_dir(data_home, workspace_id)
            .and_then(|directory| super::creator_code_workspace::read_meta(&directory))
            .map(|meta| meta.game_id).ok() {
        return Err(ToolError::new("workspace_build_mismatch", "This build was sealed for a different game identity."));
    }
    let Some(candidate) = super::creator_code_candidate::read_candidate_record(data_home, &candidate_id)? else {
        return Err(ToolError::new("workspace_build_mismatch", "This build's candidate record is missing; rebuild the candidate and submit the new buildId."));
    };
    if candidate.workspace_id != workspace_id || candidate.base_revision != expected {
        return Err(ToolError::new("workspace_build_mismatch", "This build's candidate is not forked from the task's bound workspace revision."));
    }
    // 已被用户丢弃的候选不再接受提交（构建/测试记录仍在，但工作已被放弃）。
    if candidate.status == "rejected" {
        return Err(ToolError::new("creator_candidate_discarded", "This candidate was discarded; fork a new candidate from the bound baseline to continue."));
    }
    let test = code_test_record_for(data_home, build_id)?;
    let verdict = test["verdict"].as_str().unwrap_or("missing");
    if verdict != "passed" {
        return Err(ToolError::new("creator_task_test_not_passed", format!("The sealed build's headless test verdict is {verdict}; passed is required.")));
    }
    Ok(json!({"buildId":build_id,"workspaceId":workspace_id,"candidateId":candidate_id,"candidateRevision":candidate_revision,"verdict":"passed"}))
}

fn task_criteria(payload: &Value) -> Result<Vec<Value>, ToolError> {
    let criteria = payload.get("acceptanceCriteria").and_then(Value::as_array).filter(|items| (1..=16).contains(&items.len()))
        .ok_or_else(|| ToolError::new("invalid_argument", "acceptanceCriteria must contain 1..=16 entries."))?;
    criteria.iter().map(|criterion| {
        let object = criterion.as_object().filter(|object| object.len() == 3).ok_or_else(|| ToolError::new("invalid_argument", "Each criterion needs criterionId, description and requiredEvidenceKind."))?;
        let criterion_id = object.get("criterionId").and_then(Value::as_str).filter(|value| valid_playtest_run_id(value))
            .ok_or_else(|| ToolError::new("invalid_argument", "criterionId is invalid."))?;
        let description = object.get("description").and_then(Value::as_str).filter(|value| !value.trim().is_empty() && value.chars().count() <= 500)
            .ok_or_else(|| ToolError::new("invalid_argument", "Criterion description is invalid."))?;
        let kind = object.get("requiredEvidenceKind").and_then(Value::as_str).filter(|value| matches!(*value, "build" | "test" | "human-note" | "city-playtest" | "preview"))
            .ok_or_else(|| ToolError::new("invalid_argument", "requiredEvidenceKind is unsupported."))?;
        Ok(json!({"criterionId":criterion_id,"description":description,"requiredEvidenceKind":kind}))
    }).collect()
}

// ── PR11 冻结验收标准 + 预算化修复循环（重构计划 §6.3）────────────────
//
// 不变式：用户目标与验收标准在首轮执行前冻结（revision=1，快照 + 摘要落列）。
// 修复轮只能改候选实现，永不改判据/测试用例；标准变更只有一条显式路径——
// creator_task_criteria_propose（记录提案，不生效）→ creator_task_criteria_approve
// （人工批准后 bump 版本并重新冻结）。修复循环不持有这条路径。

/// 版本摘要 = 规范化（目标文本 + 判据集）的 sha256（与 task_hash 同配方）。
/// 目标文本与判据任一变化都会改变摘要。
fn criteria_revision_digest(goal: &str, criteria: &Value) -> Result<String, ToolError> {
    task_hash(&json!({"goal": goal, "acceptanceCriteria": criteria}))
}

/// 首轮执行冻结验收标准：revision 0→1，快照落 criteria_frozen_json，同时落
/// 修复计时起点（repair_started_at_ms）。幂等：已冻结时无操作。
fn task_freeze_criteria(tx: &rusqlite::Transaction<'_>, task_id: &str, task: &Value) -> Result<(), ToolError> {
    if task["criteriaRevision"].as_u64().unwrap_or(0) > 0 { return Ok(()); }
    let digest = criteria_revision_digest(task["humanRequest"].as_str().unwrap_or_default(), &task["acceptanceCriteria"])?;
    let snapshot = json!({"criteriaRevision":1,"digest":digest,"criteria":task["acceptanceCriteria"],"frozenAtMs":now_ms()});
    tx.execute("UPDATE creator_studio_tasks SET criteria_revision=1,criteria_frozen_json=?2,repair_started_at_ms=COALESCE(repair_started_at_ms,?3),updated_at_ms=?3 WHERE task_id=?1",
        rusqlite::params![task_id,snapshot.to_string(),now_ms()])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    append_event(tx, task_id, "progress", "studio", "host-observed",
        "验收标准已冻结（第 1 版）；修复轮只改实现、不改标准", &json!({"criteriaRevision":1,"digest":digest}))?;
    Ok(())
}

/// 冻结护栏：revision>0 时现场重算「当前判据+目标」摘要并与冻结摘要比对，
/// 不一致即标准被绕过冻结流程改动 → 结构化拒绝（creator_task_criteria_frozen）。
/// 判据今天只在 create 写入，但护栏在执行/修复轮入口与提案审批三个改动敏感点
/// 现场核对——未来任何判据写入路径都逃不过这道闸，而不是只靠文档约定。
fn task_assert_criteria_intact(task: &Value) -> Result<String, ToolError> {
    let digest = criteria_revision_digest(task["humanRequest"].as_str().unwrap_or_default(), &task["acceptanceCriteria"])?;
    let revision = task["criteriaRevision"].as_u64().unwrap_or(0);
    if revision == 0 { return Ok(digest); }
    if task["criteriaDigest"].as_str().unwrap_or_default() != digest {
        return Err(ToolError::new("creator_task_criteria_frozen",
            format!("The task's current criteria no longer match the frozen snapshot (revision {revision}); criteria changes require creator_task_criteria_propose plus explicit human approval via creator_task_criteria_approve.")));
    }
    Ok(digest)
}

/// PR11：create 时的可选修复预算（repairPolicy）。形状与 task_criteria 同纪律：
/// 只允许已知键、有界整数；缺席 = 默认 maxRounds=3（初版策略，可配置不可伪造）。
fn task_repair_policy(payload: &Value) -> Result<Value, ToolError> {
    let Some(value) = payload.get("repairPolicy") else { return Ok(json!({"maxRounds": DEFAULT_REPAIR_ROUNDS})); };
    let object = value.as_object().filter(|object| object.len() <= 3
        && object.keys().all(|key| matches!(key.as_str(), "maxRounds" | "wallClockMs" | "maxTokens")))
        .ok_or_else(|| ToolError::new("invalid_argument",
            "repairPolicy accepts only maxRounds (0..=5), wallClockMs and maxTokens (positive bounded integers)."))?;
    let mut policy = json!({"maxRounds": DEFAULT_REPAIR_ROUNDS});
    if let Some(rounds) = object.get("maxRounds") {
        let rounds = rounds.as_u64().filter(|rounds| *rounds <= MAX_REPAIR_ROUNDS)
            .ok_or_else(|| ToolError::new("invalid_argument", "repairPolicy.maxRounds must be an integer from 0 to 5."))?;
        policy["maxRounds"] = json!(rounds);
    }
    for (key, bound) in [("wallClockMs", MAX_REPAIR_WALL_CLOCK_MS), ("maxTokens", MAX_REPAIR_TOKENS)] {
        if let Some(value) = object.get(key) {
            let amount = value.as_u64().filter(|amount| (1..=bound).contains(amount))
                .ok_or_else(|| ToolError::new("invalid_argument", format!("repairPolicy.{key} must be a positive integer no larger than {bound}.")))?;
            policy[key] = json!(amount);
        }
    }
    Ok(policy)
}

/// PR11 token/成本预算钩子：执行器层今天不向任务账本暴露 token 核算，本函数是
/// 未来接入的唯一强制点（预算闸在修复轮入口消费它的返回值）。接入前恒 0——
/// 钩子不伪造数据（deferred，见重构计划 §6.3）。
fn repair_tokens_used(_task: &Value) -> u64 { 0 }

/// 修复轮预算闸（第 2 次起的执行才检查；首轮只负责冻结 + 计时起点）。轮次与
/// 墙钟超限都返回结构化错误，任务随后转入 failed（诊断与候选保留可复核）。
fn task_repair_budget_allows(task: &Value, now: u64) -> Result<(), ToolError> {
    let repair = &task["repair"];
    let rounds = repair["rounds"].as_u64().unwrap_or(0);
    let max_rounds = repair["maxRounds"].as_u64().unwrap_or(DEFAULT_REPAIR_ROUNDS);
    if rounds > max_rounds {
        return Err(ToolError::new("creator_task_repair_budget_exhausted",
            format!("Repair budget exhausted: {rounds} failed repair rounds recorded, policy allows {max_rounds}.")));
    }
    if let (Some(budget), Some(started)) = (repair["wallClockMs"].as_u64(), repair["startedAtMs"].as_u64()) {
        if now.saturating_sub(started) > budget {
            return Err(ToolError::new("creator_task_repair_budget_exhausted",
                format!("Repair wall-clock budget exhausted: {} ms elapsed, policy allows {budget} ms.", now.saturating_sub(started))));
        }
    }
    if repair["maxTokens"].as_u64().is_some_and(|max| repair_tokens_used(task) > max) {
        return Err(ToolError::new("creator_task_repair_budget_exhausted",
            format!("Repair token budget exhausted: policy allows {} tokens.", repair["maxTokens"].as_u64().unwrap_or(0))));
    }
    Ok(())
}

/// PR11：从失败事实组装修复轮诊断（进执行器请求、修复轮事件与 repair_last 列）。
/// 断言摘录有界（≤8 条，只保留 id/status），测试记录摘要为规范 JSON 的 sha256。
fn repair_failure_diagnostics(data_home: &Path, build_id: Option<&str>, error: &ToolError, attempt: u64) -> Value {
    let mut diagnostics = json!({
        "attempt": attempt,
        "code": error.code,
        "message": error.message.chars().take(400).collect::<String>(),
    });
    let Some(build_id) = build_id else { return diagnostics; };
    diagnostics["buildId"] = json!(build_id);
    let Ok(test) = code_test_record_for(data_home, build_id) else { return diagnostics; };
    diagnostics["verdict"] = test.get("verdict").cloned().unwrap_or(Value::Null);
    diagnostics["verdictReason"] = test.get("verdictReason").cloned().unwrap_or(Value::Null);
    diagnostics["candidateId"] = test.get("candidateId").cloned().unwrap_or(Value::Null);
    diagnostics["candidateRevision"] = test.get("workspaceRevision").cloned().unwrap_or(Value::Null);
    if let Ok(digest) = task_hash(&test) { diagnostics["testRecordDigest"] = json!(digest); }
    if let Some(assertions) = test.get("assertions").and_then(Value::as_array) {
        let excerpt: Vec<Value> = assertions.iter().take(8).map(|item| json!({
            "id": item.get("id").cloned().unwrap_or(Value::Null),
            "status": item.get("status").cloned().unwrap_or(Value::Null),
        })).collect();
        diagnostics["assertions"] = json!(excerpt);
    }
    diagnostics
}
fn task_steps(payload: &Value) -> Result<Vec<Value>, ToolError> {
    let steps = payload.get("steps").and_then(Value::as_array).filter(|items| (1..=32).contains(&items.len()))
        .ok_or_else(|| ToolError::new("invalid_argument", "steps must contain 1..=32 entries."))?;
    steps.iter().enumerate().map(|(ordinal, step)| {
        let object = step.as_object().filter(|object| object.len() == 3 || object.len() == 4).ok_or_else(|| ToolError::new("invalid_argument", "Each step needs stepId, title and kind, with an optional ordinal."))?;
        if object.get("ordinal").is_some_and(|value| value.as_u64() != Some(ordinal as u64)) {
            return Err(ToolError::new("invalid_argument", "Step ordinal must match its zero-based position."));
        }
        let step_id = object.get("stepId").and_then(Value::as_str).filter(|value| valid_playtest_run_id(value))
            .ok_or_else(|| ToolError::new("invalid_argument", "stepId is invalid."))?;
        let title = object.get("title").and_then(Value::as_str).filter(|value| !value.trim().is_empty() && value.chars().count() <= 500)
            .ok_or_else(|| ToolError::new("invalid_argument", "Step title is invalid."))?;
        let kind = object.get("kind").and_then(Value::as_str).filter(|value| matches!(*value, "analysis" | "change" | "validation" | "review"))
            .ok_or_else(|| ToolError::new("invalid_argument", "Step kind is unsupported."))?;
        Ok(json!({"stepId":step_id,"ordinal":ordinal,"title":title,"kind":kind}))
    }).collect()
}
fn task_row(db: &rusqlite::Connection, task_id: &str) -> Result<(Value, String, u64, String), ToolError> {
    let row = db.query_row("SELECT t.goal_id,t.goal_revision,t.human_request,t.acceptance_json,t.artifact_json,t.plan_revision,t.step_ids_json,t.phase,t.proposed_change_set_id,t.last_evidence_id,t.created_at_ms,t.updated_at_ms,t.target_refs_json,j.session_id,t.criteria_revision,t.criteria_frozen_json,t.criteria_proposed_json,t.repair_rounds,t.repair_budget_json,t.repair_started_at_ms,t.repair_last_json
        FROM creator_studio_tasks t JOIN creator_jobs j ON j.job_id=t.task_id WHERE t.task_id=?1", [task_id], |row| {
        Ok((row.get::<_,String>(0)?,row.get::<_,u64>(1)?,row.get::<_,String>(2)?,row.get::<_,String>(3)?,row.get::<_,String>(4)?,
            row.get::<_,u64>(5)?,row.get::<_,String>(6)?,row.get::<_,String>(7)?,row.get::<_,Option<String>>(8)?,row.get::<_,Option<String>>(9)?,
            row.get::<_,u64>(10)?,row.get::<_,u64>(11)?,row.get::<_,Option<String>>(12)?,row.get::<_,Option<String>>(13)?,
            row.get::<_,u64>(14)?,row.get::<_,Option<String>>(15)?,row.get::<_,Option<String>>(16)?,row.get::<_,u64>(17)?,
            row.get::<_,Option<String>>(18)?,row.get::<_,Option<u64>>(19)?,row.get::<_,Option<String>>(20)?))
    }).optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?
        .ok_or_else(|| ToolError::new("creator_task_not_found", "Unknown taskId."))?;
    let (goal_id, goal_revision, human_request, acceptance, artifact, plan_revision, step_ids, phase, proposed, last_evidence, created, updated, target_refs_json, session_id,
        criteria_revision, criteria_frozen_json, criteria_proposed_json, repair_rounds, repair_budget_json, repair_started_at_ms, repair_last_json) = row;
    let acceptance: Value = serde_json::from_str(&acceptance).map_err(|_| ToolError::new("storage_unavailable", "Task acceptance is damaged."))?;
    let artifact: Value = serde_json::from_str(&artifact).map_err(|_| ToolError::new("storage_unavailable", "Task artifact is damaged."))?;
    let step_ids: Value = serde_json::from_str(&step_ids).map_err(|_| ToolError::new("storage_unavailable", "Task steps are damaged."))?;
    let target_refs: Value = target_refs_json.and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or(Value::Null);
    // PR11 冻结验收标准 + 修复预算投影：损坏的预算/快照按缺省处理（默认预算、
    // 未冻结），读路径不因附注列损坏而失败；maxRounds 读取时钳制在策略上限内。
    let frozen: Value = criteria_frozen_json.and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or(Value::Null);
    let proposal: Value = criteria_proposed_json.and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or(Value::Null);
    let budget: Value = repair_budget_json.and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_else(|| json!({"maxRounds": DEFAULT_REPAIR_ROUNDS}));
    let last_failure: Value = repair_last_json.and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or(Value::Null);
    let repair = json!({
        "rounds": repair_rounds,
        "maxRounds": budget.get("maxRounds").and_then(Value::as_u64).unwrap_or(DEFAULT_REPAIR_ROUNDS).min(MAX_REPAIR_ROUNDS),
        "maxTokens": budget.get("maxTokens").and_then(Value::as_u64),
        "wallClockMs": budget.get("wallClockMs").and_then(Value::as_u64),
        "startedAtMs": repair_started_at_ms,
        "lastFailure": last_failure,
    });
    Ok((json!({"goalId":goal_id,"goalRevision":goal_revision,"humanRequest":human_request,"acceptanceCriteria":acceptance,
        "artifact":artifact,"planRevision":plan_revision,"stepIds":step_ids,"phase":phase,"proposedChangeSetId":proposed,"lastEvidenceId":last_evidence,
        "targetRefs":target_refs,"createdAtMs":created,"updatedAtMs":updated,
        "criteriaRevision":if criteria_revision == 0 { Value::Null } else { json!(criteria_revision) },
        "criteriaDigest":frozen.get("digest").cloned().unwrap_or(Value::Null),
        "criteriaProposal":if proposal.is_object() { json!(proposal) } else { Value::Null },
        "repair":repair}), session_id.unwrap_or_default(), plan_revision, phase))
}
fn task_payload(data_home: &Path, task_id: &str) -> Result<Value, ToolError> {
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let _ = finalize_executor_lost(&db, task_id);
    let (task, session_id, _, _) = task_row(&db, task_id)?;
    let plan_revision = task["planRevision"].as_u64().unwrap_or(0);
    let mut statement = db.prepare("SELECT step_id,ordinal,title,kind FROM creator_studio_task_steps WHERE task_id=?1 AND plan_revision=?2 ORDER BY ordinal").map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let steps = statement.query_map(rusqlite::params![task_id,plan_revision], |row| {
        Ok(json!({"stepId":row.get::<_,String>(0)?,"ordinal":row.get::<_,u64>(1)?,"title":row.get::<_,String>(2)?,"kind":row.get::<_,String>(3)?}))
    }).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?.collect::<Result<Vec<_>,_>>().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let mut statement = db.prepare("SELECT evidence_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data_json,created_at_ms FROM creator_studio_task_evidence WHERE task_id=?1 ORDER BY created_at_ms DESC,evidence_id DESC LIMIT 50").map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let evidence = statement.query_map([task_id], |row| {
        let data: String = row.get(7)?;
        Ok(json!({"evidenceId":row.get::<_,String>(0)?,"planRevision":row.get::<_,u64>(1)?,"stepId":row.get::<_,Option<String>>(2)?,
            "criterionId":row.get::<_,String>(3)?,"kind":row.get::<_,String>(4)?,"trustLevel":row.get::<_,String>(5)?,
            "summary":row.get::<_,String>(6)?,"data":serde_json::from_str::<Value>(&data).unwrap_or(Value::Null),"createdAtMs":row.get::<_,u64>(8)?}))
    }).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?.collect::<Result<Vec<_>,_>>().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let progress_json: Option<String> = db.query_row("SELECT progress_json FROM creator_jobs WHERE job_id=?1", [task_id], |row| row.get(0))
        .optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let execution = progress_json.and_then(|raw| serde_json::from_str::<Value>(&raw).ok()).and_then(|value| value.get("execution").cloned()).unwrap_or(Value::Null);
    let failure_json: Option<String> = db.query_row("SELECT failure_json FROM creator_jobs WHERE job_id=?1", [task_id], |row| row.get(0))
        .optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let failure = failure_json.and_then(|raw| serde_json::from_str::<Value>(&raw).ok()).and_then(|value| value.as_object().filter(|object| !object.is_empty()).map(|object| Value::Object(object.clone()))).unwrap_or(Value::Null);
    Ok(json!({"jobId":task_id,"taskId":task_id,"sessionId":session_id,"kind":"studio-task","status":task["phase"],
        "subject":{"goalId":task["goalId"],"artifact":task["artifact"]},"progress":{"planRevision":task["planRevision"],"stepIds":task["stepIds"]},
        "failure":failure,"cancelRequested":task["phase"] == json!("cancelled"),"createdAtMs":task["createdAtMs"],"updatedAtMs":task["updatedAtMs"],
        "goalId":task["goalId"],"goalRevision":task["goalRevision"],"humanRequest":task["humanRequest"],"acceptanceCriteria":task["acceptanceCriteria"],
        "artifact":task["artifact"],"targetRefs":task["targetRefs"],"planRevision":task["planRevision"],"stepIds":task["stepIds"],"phase":task["phase"],
        "proposedChangeSetId":task["proposedChangeSetId"],"lastEvidenceId":task["lastEvidenceId"],"steps":steps,"evidence":evidence,"execution":execution,
        "criteriaRevision":task["criteriaRevision"],"criteriaDigest":task["criteriaDigest"],"criteriaProposal":task["criteriaProposal"],"repair":task["repair"]}))
}
fn task_terminal(phase: &str) -> bool { matches!(phase, "accepted" | "rejected" | "failed" | "cancelled") }

/// 结构化目标对象引用（P1-5）：对象身份由宿主绑定与校验，不拼进自然语言需求。
/// 上限 8 条；entityId/entityKind 必填且有界，projectRevision 必填，previewId 在
/// project/city/story 上必填（宿主 Preview 台账核对），code-game 上如实不要求
/// （其 Preview 是独立 code-preview 窗口，不在场景台账内）。本函数只把关「形状」；
/// 存在性/归属/revision 的权威校验在 task_check_target_refs（PR03/PR10），
/// 由 create/execute/submit 三个入口共用。
fn task_target_refs(payload: &Value, artifact_kind: &str) -> Result<Option<Value>, ToolError> {
    let value = match payload.get("targetRefs") { None => return Ok(None), Some(value) => value };
    let items = value.as_array().ok_or_else(|| ToolError::new("invalid_argument", "targetRefs must be an array."))?;
    if items.len() > 8 { return Err(ToolError::new("invalid_argument", "targetRefs accepts at most 8 entries.")); }
    let code_game = artifact_kind == "code-game";
    let mut refs = Vec::with_capacity(items.len());
    for item in items {
        let object = item.as_object().ok_or_else(|| ToolError::new("invalid_argument", "targetRefs entries must be objects."))?;
        let text = |key: &str| -> Result<String, ToolError> {
            object.get(key).and_then(Value::as_str).map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty() && value.chars().count() <= 128)
                .ok_or_else(|| ToolError::new("invalid_argument", format!("targetRefs entry needs a bounded {key}.")))
        };
        // projectRevision：project/city/story 是 u64 修订号；code-game 携带工作区
        // 内容摘要（同一 CAS token 的字符串形态）。
        let project_revision = if code_game {
            let digest = object.get("projectRevision").and_then(Value::as_str).filter(|value| valid_content_digest(value))
                .ok_or_else(|| ToolError::new("invalid_argument", "targetRefs entry needs a 64-hex content digest projectRevision."))?;
            json!(digest)
        } else {
            json!(object.get("projectRevision").and_then(Value::as_u64)
                .ok_or_else(|| ToolError::new("invalid_argument", "targetRefs entry needs projectRevision."))?)
        };
        let preview_id = text("previewId").ok();
        if !code_game && preview_id.is_none() {
            return Err(ToolError::new("invalid_argument", "targetRefs entry needs a bounded previewId."));
        }
        // code-game 归一化丢弃 previewId（无处核对，避免看似已验证的悬空指针）。
        let mut entry = json!({"entityId":text("entityId")?,"entityKind":text("entityKind")?,"projectRevision":project_revision});
        if !code_game {
            entry["previewId"] = json!(preview_id.unwrap_or_default());
            entry["cityRevision"] = object.get("cityRevision").and_then(Value::as_u64).into();
            entry["worldRevision"] = object.get("worldRevision").and_then(Value::as_str).map(|value| value.trim().to_owned()).into();
        }
        refs.push(entry);
    }
    Ok(if refs.is_empty() { None } else { Some(Value::Array(refs)) })
}

fn task_create(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let session_id = task_id_arg(payload, "sessionId")?;
    let goal = task_text_arg(payload, "goal", 4_000)?;
    let human_request = task_text_arg(payload, "humanRequest", 4_000)?;
    let artifact = task_artifact(payload)?;
    task_check_artifact(data_home, &artifact)?;
    let target_refs = task_target_refs(payload, artifact["kind"].as_str().unwrap_or("creator-project"))?;
    // PR03：形状通过后立即做权威校验（存在、归属、revision），伪造引用进不了台账。
    if let Some(refs) = &target_refs { task_check_target_refs(data_home, &artifact, refs)?; }
    let criteria = task_criteria(payload)?;
    // PR11：修复预算随 create 落库（缺席 = 默认 maxRounds=3）；形状在入口校验。
    let repair_policy = task_repair_policy(payload)?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let (_, _, _, state) = session_scope(&db, &session_id)?;
    if state != "open" { return Err(ToolError::new("creator_session_closed", "Reopen the session before creating a task.")); }
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    let task_id = new_id("studio-task-");
    let goal_id = new_id("goal-");
    let now = now_ms();
    tx.execute("INSERT INTO creator_jobs(job_id,kind,status,subject_json,progress_json,failure_json,cancel_requested,session_id,created_at_ms,updated_at_ms)
        VALUES(?1,'studio-task','planning',?2,'{}','{}',0,?3,?4,?4)", rusqlite::params![task_id,json!({"goalId":goal_id,"artifact":artifact}).to_string(),session_id,now])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("INSERT INTO creator_studio_tasks(task_id,goal_id,goal_revision,human_request,acceptance_json,artifact_json,target_refs_json,plan_revision,step_ids_json,phase,repair_budget_json,created_at_ms,updated_at_ms)
        VALUES(?1,?2,1,?3,?4,?5,?6,0,'[]','planning',?7,?8,?8)", rusqlite::params![task_id,goal_id,human_request,serde_json::to_string(&criteria).unwrap(),artifact.to_string(),target_refs.as_ref().map(|refs| refs.to_string()),repair_policy.to_string(),now])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let result = json!({"taskId":task_id,"goalId":goal_id,"goal":goal,"phase":"planning"});
    append_event(&tx,&task_id,"accepted","studio","creator-declared","持久任务已受理",&json!({"goalId":goal_id,"phase":"planning"}))?;
    task_save_receipt(&tx, &operation_id, &hash, &result)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    task_payload(data_home, &task_id)
}

fn task_plan_submit(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let expected_revision = task_revision_arg(payload, "expectedPlanRevision")?;
    let expected_artifact_revision = task_artifact_revision_arg(payload)?;
    let steps = task_steps(payload)?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    task_require_no_pending_confirm(&tx, &task_id)?;
    let (task, _, plan_revision, phase) = task_row(&tx, &task_id)?;
    if !artifact_revision_matches(&task["artifact"], &expected_artifact_revision) { return Err(ToolError::new("revision_conflict", "Task artifact revision changed.")); }
    task_check_artifact(data_home, &task["artifact"])?;
    if plan_revision + 1 != expected_revision { return Err(ToolError::new("plan_revision_conflict", "expectedPlanRevision must be current + 1.")); }
    // PR11：repairing 也允许退回计划（用户决策路径）；修复轮计数与预算跨计划
    // 修订累计，不会被计划重置。
    if !matches!(phase.as_str(), "planning" | "ready" | "awaiting-review" | "rejected" | "failed" | "cancelled" | "repairing") {
        return Err(ToolError::new("creator_task_invalid_transition", format!("Cannot submit a plan from {phase}.")));
    }
    let step_ids: Vec<String> = steps.iter().map(|step| step["stepId"].as_str().unwrap_or_default().to_owned()).collect();
    for step in &steps {
        tx.execute("INSERT INTO creator_studio_task_steps(task_id,plan_revision,step_id,ordinal,title,kind) VALUES(?1,?2,?3,?4,?5,?6)",
            rusqlite::params![task_id,expected_revision,step["stepId"].as_str().unwrap_or_default(),step["ordinal"].as_u64().unwrap_or(0),step["title"].as_str().unwrap_or_default(),step["kind"].as_str().unwrap_or_default()])
            .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    }
    tx.execute("UPDATE creator_studio_tasks SET goal_revision=goal_revision+1,plan_revision=?2,step_ids_json=?3,phase='awaiting-plan-approval',updated_at_ms=?4 WHERE task_id=?1",
        rusqlite::params![task_id,expected_revision,serde_json::to_string(&step_ids).unwrap(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_jobs SET status='awaiting-plan-approval',progress_json=?2,failure_json='{}',cancel_requested=0,updated_at_ms=?3 WHERE job_id=?1",
        rusqlite::params![task_id,json!({"planRevision":expected_revision,"stepIds":step_ids}).to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let result = json!({"taskId":task_id,"phase":"awaiting-plan-approval","planRevision":expected_revision});
    append_event(&tx,&task_id,"plan","studio","creator-declared","任务计划已提交",&json!({"planRevision":expected_revision,"stepCount":steps.len(),"phase":"awaiting-plan-approval"}))?;
    task_save_receipt(&tx, &operation_id, &hash, &result)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    task_payload(data_home, &task_id)
}

fn task_plan_approve(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let plan_revision = task_revision_arg(payload, "planRevision")?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    let (task, _, current_revision, phase) = task_row(&tx, &task_id)?;
    if phase != "awaiting-plan-approval" || current_revision != plan_revision { return Err(ToolError::new("plan_revision_conflict", "Plan approval is stale or not pending.")); }
    if !artifact_revision_matches(&task["artifact"], &task_artifact_revision_arg(payload)?) { return Err(ToolError::new("revision_conflict", "Task artifact revision changed.")); }
    task_check_artifact(data_home, &task["artifact"])?;
    tx.execute("UPDATE creator_studio_tasks SET phase='ready',updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_jobs SET status='ready',updated_at_ms=?2 WHERE job_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let result = json!({"taskId":task_id,"phase":"ready","planRevision":plan_revision});
    append_event(&tx,&task_id,"plan","studio","creator-declared","任务计划已获人工批准",&json!({"planRevision":plan_revision,"phase":"ready"}))?;
    task_save_receipt(&tx, &operation_id, &hash, &result)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    task_payload(data_home, &task_id)
}

fn task_evidence_append(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let plan_revision = task_revision_arg(payload, "planRevision")?;
    let criterion_id = task_id_arg(payload, "criterionId")?;
    let kind = task_id_arg(payload, "kind")?;
    if !matches!(kind.as_str(), "build" | "test" | "human-note" | "city-playtest") { return Err(ToolError::new("invalid_argument", "Unsupported evidence kind.")); }
    let trust_level = task_id_arg(payload, "trustLevel")?;
    if !matches!(trust_level.as_str(), "city-client-reported" | "creator-declared") {
        return Err(ToolError::new("invalid_argument", "Evidence trust must be city-client-reported or creator-declared; host verification cannot be self-declared."));
    }
    let summary = task_text_arg(payload, "summary", 2_000)?;
    let step_id = payload.get("stepId").and_then(Value::as_str).map(str::to_owned);
    let data = payload.get("data").cloned().unwrap_or(Value::Null);
    if task_canonical_json(&data)?.len() > 8 * 1024 { return Err(ToolError::new("invalid_argument", "Evidence data exceeds 8 KiB.")); }
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    let (task, _, current_revision, phase) = task_row(&tx, &task_id)?;
    if current_revision != plan_revision || !matches!(phase.as_str(), "ready" | "executing" | "validating" | "awaiting-review") {
        return Err(ToolError::new("creator_task_invalid_transition", format!("Cannot append evidence from {phase}.")));
    }
    if !artifact_revision_matches(&task["artifact"], &task_artifact_revision_arg(payload)?) { return Err(ToolError::new("revision_conflict", "Task artifact revision changed.")); }
    task_check_artifact(data_home, &task["artifact"])?;
    let criterion = task["acceptanceCriteria"].as_array().and_then(|criteria| criteria.iter().find(|criterion| criterion["criterionId"].as_str() == Some(&criterion_id)))
        .ok_or_else(|| ToolError::new("invalid_argument", "criterionId is not part of this task."))?;
    if criterion["requiredEvidenceKind"].as_str() != Some(&kind) { return Err(ToolError::new("invalid_argument", "Evidence kind does not satisfy this criterion.")); }
    if let Some(step) = &step_id {
        if !task["stepIds"].as_array().is_some_and(|steps| steps.iter().any(|id| id.as_str() == Some(step))) { return Err(ToolError::new("invalid_argument", "stepId is not in the approved plan.")); }
    }
    let evidence_id = new_id("evidence-");
    tx.execute("INSERT INTO creator_studio_task_evidence(evidence_id,task_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data_json,created_at_ms)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)", rusqlite::params![evidence_id,task_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data.to_string(),now_ms()])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let next_phase = if kind == "human-note" { "awaiting-review" } else { "validating" };
    tx.execute("UPDATE creator_studio_tasks SET phase=?2,last_evidence_id=?3,proposed_change_set_id=COALESCE(?4,proposed_change_set_id),updated_at_ms=?5 WHERE task_id=?1",
        rusqlite::params![task_id,next_phase,evidence_id,payload.get("proposedChangeSetId").and_then(Value::as_str),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_jobs SET status=?2,updated_at_ms=?3 WHERE job_id=?1", rusqlite::params![task_id,next_phase,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let result = json!({"taskId":task_id,"phase":next_phase,"lastEvidenceId":evidence_id,"trustLevel":trust_level});
    append_event(&tx,&task_id,"evidence","studio",&trust_level,"人工证据已追加",&json!({"evidenceId":evidence_id,"kind":kind,"criterionId":criterion_id,"phase":next_phase}))?;
    task_save_receipt(&tx, &operation_id, &hash, &result)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    task_payload(data_home, &task_id)
}

/// P0（重设计文档 §六）：宿主重启后 `executing` 任务惰性收尾。执行线程每
/// ~5s 心跳其 `{executor}:{task_id}` 推送连接；心跳缺失超过 30s 且本进程没
/// 有登记活跃执行，说明执行器进程已死（合法执行有 600s 硬上限并自带终态
/// 迁移，不会误伤）。收尾为 failed + `executor_lost` 失败事件，供 UI 的
/// 「恢复原指令」路径复用；重复读取以 phase 守卫保证幂等。尽力而为：读路径
/// 不得因收尾失败而失败。返回是否发生了收尾。
fn finalize_executor_lost(db: &rusqlite::Connection, task_id: &str) -> bool {
    if execution_cancellations().lock().unwrap_or_else(|error| error.into_inner()).contains_key(task_id) { return false; }
    let Ok((kind, status, progress_json)) = db.query_row(
        "SELECT kind, status, progress_json FROM creator_jobs WHERE job_id=?1", [task_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, Option<String>>(2)?))) else { return false; };
    if kind != "studio-task" || status != "executing" { return false; }
    // 只收尾 push 执行（task_execute 写入 progress_json.execution）。pull 认领
    // 任务的存活由 claim 租约与认领 agent 心跳负责，不在本收尾管辖内。
    let Some(executor) = progress_json.as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|value| value.get("execution").and_then(|execution| execution.get("executor")).and_then(Value::as_str).map(str::to_owned))
    else { return false; };
    let push_agent = format!("{executor}:{task_id}");
    let last_seen: Option<u64> = db.query_row(
        "SELECT last_seen_ms FROM creator_agent_connections WHERE agent_id=?1", [&push_agent], |row| row.get(0)).ok();
    if last_seen.is_some_and(|last_seen| now_ms().saturating_sub(last_seen) < EXECUTOR_LOST_AFTER_MS) { return false; }
    let now = now_ms();
    let Ok(tx) = db.unchecked_transaction() else { return false };
    let updated = tx.execute("UPDATE creator_jobs SET status='failed',failure_json=?2,updated_at_ms=?3 WHERE job_id=?1 AND status='executing'",
        rusqlite::params![task_id, json!({"code":"executor_lost","executor":executor}).to_string(), now]).unwrap_or(0);
    let tasks_updated = tx.execute("UPDATE creator_studio_tasks SET phase='failed',updated_at_ms=?2 WHERE task_id=?1 AND phase='executing'",
        rusqlite::params![task_id, now]).unwrap_or(0);
    if updated == 0 || tasks_updated == 0 { return false; }
    let _ = append_event(&tx, task_id, "failure", executor.as_str(), "host-observed",
        "执行器进程已中断（宿主可能重启过），任务如实收尾为失败", &json!({"code":"executor_lost","executor":executor}));
    let _ = tx.execute("UPDATE creator_agent_connections SET state='offline',last_stable_error='executor_lost',updated_at_ms=?2 WHERE agent_id=?1",
        rusqlite::params![push_agent, now]);
    tx.commit().is_ok()
}

fn execution_cancellations() -> &'static Mutex<HashMap<String, Arc<std::sync::atomic::AtomicBool>>> {
    static CANCELLATIONS: OnceLock<Mutex<HashMap<String, Arc<std::sync::atomic::AtomicBool>>>> = OnceLock::new();
    CANCELLATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn task_execute_with_executor(data_home: &Path, payload: &Value, executor: &dyn super::creator_agent_executor::CreatorAgentExecutor) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let expected_plan_revision = task_revision_arg(payload, "expectedPlanRevision")?;
    let expected_artifact_revision = task_artifact_revision_arg(payload)?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let include_viewport = match payload.get("includeViewport") {
        None => false,
        Some(Value::Bool(value)) => *value,
        _ => return Err(ToolError::new("invalid_argument", "includeViewport must be a boolean.")),
    };
    // 会话化执行器（ACP）的回合含多轮工具调用，上限放宽到 10 分钟；任务仍可随时取消。
    let timeout_ms = payload.get("timeoutMs").and_then(Value::as_u64).unwrap_or(90_000).clamp(100, 600_000);
    // COMM-02.1：执行模式。proposal 是既有路径（默认）；tool-driven 走 MCP 工具
    // 自主创作，结果由宿主从本轮 grant 的工具证据核验，不解析 Agent 的最终文本。
    let execution_mode = match payload.get("executionMode") {
        None => super::creator_agent_executor::ExecutionMode::Proposal,
        Some(Value::String(value)) if value == "proposal" => super::creator_agent_executor::ExecutionMode::Proposal,
        Some(Value::String(value)) if value == "tool-driven" => super::creator_agent_executor::ExecutionMode::ToolDriven,
        _ => return Err(ToolError::new("invalid_argument", "`executionMode` must be \"proposal\" or \"tool-driven\".")),
    };
    // executor 参数形态："codex" | "acp"（默认通道）| "acp:<agentId>"（注册表条目）。
    let requested_executor = payload.get("executor").and_then(Value::as_str).unwrap_or("codex");
    let executor_name: String = match requested_executor {
        "codex" => "codex-cli".to_owned(),
        other => other.to_owned(),
    };
    let executor_name = executor_name.as_str();
    let connection_executor = if executor_name == "codex-cli" { "codex-cli" } else { "acp" };
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if task_receipt(&tx, &operation_id, &hash)?.is_some() { return task_payload(data_home, &task_id); }
    let (task, session_id, plan_revision, phase) = task_row(&tx, &task_id)?;
    if phase == "executing" { return task_payload(data_home, &task_id); }
    // PR10：code-game 任务的真实工作面是 build/test 判据（代码工具族产出），不是
    // 宿主 Preview；project/city/story 仍要求 agent-preview。
    let code_game_task = task["artifact"]["kind"].as_str() == Some("code-game");
    // 合同 §9.1：tool-driven 首切片只支持受限 ACP 会话与 project/city/story 工件；
    // 不支持时如实拒绝，绝不静默降级成 proposal。
    if execution_mode == super::creator_agent_executor::ExecutionMode::ToolDriven
        && (code_game_task || !(executor_name == "acp" || executor_name.starts_with("acp:"))) {
        return Err(ToolError::new("creator_task_execution_mode_unsupported",
            "Tool-driven execution currently requires an ACP agent and a creator-project/city/story artifact."));
    }
    // PR11：ready 是首轮执行；repairing 是预算内修复轮入口（只有 code-game 会进入
    // 该相位）。其余相位不可执行。
    let repair_entry = phase == "repairing";
    if phase != "ready" && !(repair_entry && code_game_task) {
        return Err(ToolError::new("creator_task_invalid_transition", format!("Cannot execute from {phase}.")));
    }
    if plan_revision != expected_plan_revision { return Err(ToolError::new("plan_revision_conflict", "Execution plan revision is stale.")); }
    if !artifact_revision_matches(&task["artifact"], &expected_artifact_revision) { return Err(ToolError::new("revision_conflict", "Task artifact revision changed.")); }
    task_check_artifact(data_home, &task["artifact"])?;
    // PR11 冻结护栏：每轮执行前现场核对冻结验收标准未被改动（任何绕过提案/审批
    // 的判据写入都会在这里结构化失败，而不是悄悄用新标准继续修复）。
    let frozen_digest = task_assert_criteria_intact(&task)?;
    let has_work_criterion = task["acceptanceCriteria"].as_array().is_some_and(|criteria| criteria.iter().any(|criterion| {
        if code_game_task {
            matches!(criterion["requiredEvidenceKind"].as_str(), Some("build") | Some("test"))
        } else {
            criterion["criterionId"].as_str() == Some("agent-preview") && criterion["requiredEvidenceKind"].as_str() == Some("preview")
        }
    }));
    if !has_work_criterion {
        return Err(ToolError::new("creator_task_acceptance_missing", if code_game_task {
            "Task requires a build or test acceptance criterion before execution." } else {
            "Task requires an agent-preview acceptance criterion before execution." }));
    }
    // PR03：启动执行器前的廉价复核（Preview 仍活 + revision 仍现势）。失败在进入
    // executing 前返回——与其他 pre-execute 失败一致，任务保持 ready 可重发。
    task_check_target_refs(data_home, &task["artifact"], &task["targetRefs"])?;
    // PR11 预算闸：第 2 次起的执行（修复轮，含计划修订后的重执行）必须仍有轮次/
    // 墙钟/token 预算；超限时任务如实收尾为 failed（候选与诊断保留可复核），
    // 并返回结构化错误——绝不静默放宽预算。
    let repair_rounds = task["repair"]["rounds"].as_u64().unwrap_or(0);
    if repair_entry || repair_rounds > 0 {
        if let Err(error) = task_repair_budget_allows(&task, now_ms()) {
            tx.execute("UPDATE creator_studio_tasks SET phase='failed',updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            tx.execute("UPDATE creator_jobs SET status='failed',failure_json=?2,updated_at_ms=?3 WHERE job_id=?1",
                rusqlite::params![task_id,json!({"code":"creator_task_repair_budget_exhausted"}).to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            append_event(&tx,&task_id,"failure","host","host-observed","修复预算已耗尽，任务如实收尾为失败（候选与诊断保留可复核）",
                &json!({"code":"creator_task_repair_budget_exhausted","phase":"failed","criteriaRevision":frozen_digest}))?;
            tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            notify_event_subscribers();
            return Err(error);
        }
    }
    // PR11：总轮次（首轮 = 1；修复轮从 2 起）。首轮执行同时冻结验收标准（幂等）；
    // 计时起点在首次转入 executing 时落定（批准路径先行冻结的场景也覆盖）。
    let attempt = repair_rounds + 1;
    task_freeze_criteria(&tx, &task_id, &task)?;
    let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
    tx.execute("UPDATE creator_studio_tasks SET phase='executing',repair_started_at_ms=COALESCE(repair_started_at_ms,?2),updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_jobs SET status='executing',progress_json=?2,updated_at_ms=?3 WHERE job_id=?1",
        rusqlite::params![task_id,json!({"execution":{"operationId":operation_id,"executor":executor_name,"status":"executing","attempt":attempt} }).to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let push_agent_id = format!("{executor_name}:{task_id}");
    connection_upsert(&tx,&push_agent_id,&session_id,ConnectionUpdate { executor:Some(connection_executor),transport:Some(if executor_name.starts_with("acp") { "acp-stdio" } else { "mcp-stdio" }),state:"busy",capabilities:Some(vec!["task.execute".into(),"events.publish".into()]),stable_error:None,at_ms:now_ms() })?;
    // COMM-02.1：tool-driven 模式在本事务内签发任务工具授权（token 只随执行器
    // 请求下发给 MCP server 进程；grant_id 写进本轮工具证据，回合判定按它取界）。
    let (tool_grant_token, tool_grant_id) = if execution_mode == super::creator_agent_executor::ExecutionMode::ToolDriven {
        crate::mcp::creator_task_grants::issue_in_tx(&tx, &task_id, expected_plan_revision,
            &[task["artifact"].clone()], &[], attempt, timeout_ms + 60_000,
            crate::mcp::creator_task_grants::DEFAULT_MAX_TOOL_CALLS)?
    } else { (String::new(), String::new()) };
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    execution_cancellations().lock().unwrap_or_else(|error| error.into_inner()).insert(task_id.clone(), cancelled.clone());
    let _ = append_event_db(data_home,&task_id,"progress",executor_name,"host-observed","执行器进程已启动",&json!({"executor":executor_name,"phase":"executing","attempt":attempt}));
    let progress_home = data_home.to_path_buf();
    let progress_task = task_id.clone();
    let progress_session = session_id.clone();
    let progress_agent = push_agent_id.clone();
    let progress_executor = executor_name.to_owned();
    let progress_callback: super::creator_agent_executor::AgentProgressCallback = Arc::new(move |update| {
        let result = append_event_db(&progress_home,&progress_task,&update.kind,&progress_executor,"agent-reported",&update.summary,&update.data);
        let state = if result.is_ok() { "busy" } else { "degraded" };
        if let Ok(db) = open_db(&sessions_db(&progress_home).unwrap_or_else(|_| PathBuf::from("/dev/null")),false) {
            let _ = connection_upsert(&db,&progress_agent,&progress_session,ConnectionUpdate { executor:Some(connection_executor),transport:None,state,capabilities:None,stable_error:None,at_ms:now_ms() });
        }
    });
    // PR11：修复轮诊断只随第 2 次起的执行进入执行器请求（上一轮验收复核失败的
    // 结构化事实：verdict/断言摘录/buildId/candidateId/轮次与预算）。诊断不含
    // 判据集，也不含任何改标准的通道——标准已冻结，执行器没有改它的面。
    let repair_diagnostics = if attempt > 1 {
        Some(json!({
            "attempt": attempt,
            "maxRepairRounds": task["repair"]["maxRounds"],
            "criteriaRevision": frozen_digest,
            "lastFailure": task["repair"]["lastFailure"],
        }))
    } else { None };
    let request = super::creator_agent_executor::AgentExecutionRequest {
        data_home: data_home.to_path_buf(), goal: task["humanRequest"].as_str().unwrap_or_default().to_owned(),
        human_request: task["humanRequest"].as_str().unwrap_or_default().to_owned(), artifact: task["artifact"].clone(),
        target_refs: if task["targetRefs"].is_null() { None } else { Some(task["targetRefs"].clone()) },
        plan_revision: expected_plan_revision, timeout: std::time::Duration::from_millis(timeout_ms), include_viewport,
        repair_diagnostics,
        execution_mode,
        tool_grant: Some(tool_grant_token.clone()),
    };
    let heartbeat_stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let heartbeat_home = data_home.to_path_buf();
    let heartbeat_agent = push_agent_id.clone();
    let heartbeat_session = session_id.clone();
    let heartbeat_task = task_id.clone();
    let heartbeat_cancelled = cancelled.clone();
    let heartbeat_flag = heartbeat_stop.clone();
    let heartbeat_thread = std::thread::spawn(move || {
        while !heartbeat_flag.load(std::sync::atomic::Ordering::Relaxed) {
            for step in 0..50 {
                if heartbeat_flag.load(std::sync::atomic::Ordering::Relaxed) { break; }
                if step % 5 == 0 {
                    if let Ok(db) = open_db(&sessions_db(&heartbeat_home).unwrap_or_else(|_| PathBuf::from("/dev/null")),false) {
                        let requested = db.query_row("SELECT cancel_requested FROM creator_jobs WHERE job_id=?1",[&heartbeat_task],|row| row.get::<_,i64>(0)).unwrap_or(0);
                        if requested != 0 { heartbeat_cancelled.store(true,std::sync::atomic::Ordering::Relaxed); }
                    }
                }
                if heartbeat_cancelled.load(std::sync::atomic::Ordering::Relaxed) { break; }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            if heartbeat_flag.load(std::sync::atomic::Ordering::Relaxed) || heartbeat_cancelled.load(std::sync::atomic::Ordering::Relaxed) { break; }
            if let Ok(db) = open_db(&sessions_db(&heartbeat_home).unwrap_or_else(|_| PathBuf::from("/dev/null")),false) {
                let _ = connection_upsert(&db,&heartbeat_agent,&heartbeat_session,ConnectionUpdate { executor:Some(connection_executor),transport:None,state:"busy",capabilities:None,stable_error:None,at_ms:now_ms() });
            }
        }
    });
    let result = executor.execute_with_progress(request, &cancelled, &progress_callback);
    heartbeat_stop.store(true,std::sync::atomic::Ordering::Relaxed);
    let _ = heartbeat_thread.join();
    execution_cancellations().lock().unwrap_or_else(|error| error.into_inner()).remove(&task_id);
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", error.to_string()))?;
    let (_, _, current_plan, current_phase) = task_row(&tx, &task_id)?;
    if current_phase == "cancelled" {
        connection_upsert(&tx,&push_agent_id,&session_id,ConnectionUpdate { executor:None,transport:None,state:"offline",capabilities:None,stable_error:Some(Some("codex_cancelled")),at_ms:now_ms() })?;
        tx.commit().map_err(|error| ToolError::new("storage_unavailable", error.to_string()))?;
        if execution_mode == super::creator_agent_executor::ExecutionMode::ToolDriven {
            let _ = crate::mcp::creator_task_grants::revoke(data_home, &task_id);
        }
        return Err(ToolError::new("codex_cancelled", "Task execution was cancelled."));
    }
    if current_phase != "executing" || current_plan != expected_plan_revision {
        return Err(ToolError::new("creator_task_invalid_transition", "The task changed while the executor was running."));
    }
    let cancel_requested: bool = tx.query_row("SELECT cancel_requested FROM creator_jobs WHERE job_id=?1", [&task_id], |row| row.get(0))
        .map_err(|error| ToolError::new("storage_unavailable", error.to_string()))?;
    let executor_cancel_code = result.as_ref().err().map(|error| error.code)
        .filter(|code| matches!(*code, "codex_cancelled" | "acp_cancelled"));
    if cancel_requested || cancelled.load(std::sync::atomic::Ordering::Relaxed) || executor_cancel_code.is_some() {
        let code = executor_cancel_code.unwrap_or("codex_cancelled");
        let at_ms = now_ms();
        tx.execute("UPDATE creator_studio_tasks SET phase='cancelled',updated_at_ms=?2 WHERE task_id=?1",
            rusqlite::params![task_id,at_ms]).map_err(|error| ToolError::new("storage_unavailable", error.to_string()))?;
        tx.execute("UPDATE creator_jobs SET status='cancelled',progress_json=?2,failure_json=?3,cancel_requested=1,updated_at_ms=?4 WHERE job_id=?1",
            rusqlite::params![task_id,json!({"execution":{"operationId":operation_id,"executor":executor_name,"status":"cancelled","code":code}}).to_string(),json!({"code":code}).to_string(),at_ms])
            .map_err(|error| ToolError::new("storage_unavailable", error.to_string()))?;
        append_event(&tx,&task_id,"cancel","host","host-observed","执行器已取消",&json!({"code":code,"phase":"cancelled"}))?;
        connection_upsert(&tx,&push_agent_id,&session_id,ConnectionUpdate { executor:None,transport:None,state:"offline",capabilities:None,stable_error:Some(Some(code)),at_ms })?;
        tx.commit().map_err(|error| ToolError::new("storage_unavailable", error.to_string()))?;
        notify_event_subscribers();
        return Err(ToolError::new(code, "Task execution was cancelled."));
    }
    // PR11：区分「执行器自身失败」（崩溃/超时）
    // 与「执行器回块后的验收复核失败」（code-game 修复轮的唯一入口）。执行器回块
    // 里真实指认的 buildId 用于修复轮诊断（verdict/断言摘录/测试记录摘要）。
    let executor_returned = result.is_ok();
    let named_build_id = result.as_ref().ok()
        .and_then(|success| success.preview["buildId"].as_str())
        .filter(|value| valid_content_digest(value))
        .map(str::to_owned);
    let result = if execution_mode == super::creator_agent_executor::ExecutionMode::ToolDriven {
        // COMM-02.1：Agent 的最终文本不参与判定——任务结论只来自本轮 grantId 下
        // 的交付工具成功证据（VerifiedOutcome：无证据按 preview_required 收尾）。
        match crate::mcp::creator_task_grants::verified_outcome(&tx, &task_id, expected_plan_revision, &tool_grant_id, &task["artifact"]) {
            Ok(Some(outcome)) => Ok((super::creator_agent_executor::AgentExecutionSuccess {
                summary: format!("tool-driven：交付证据来自 {}", outcome.tool), preview: outcome.result.clone() },
                outcome.preview_id, Value::Null)),
            Ok(None) => Err(ToolError::new("preview_required",
                "Tool-driven execution produced no qualifying deliverable evidence; the agent's final summary is never treated as completion.")),
            Err(error) => Err(error),
        }
    } else {
        match result {
        Ok(success) => {
            if code_game_task {
                // code-game：宿主不产 Preview。执行器回块必须携带它真实指认的
                // buildId，宿主按 sealed 构建记录 + 无头测试记录独立核对（与 pull
                // 提交同一真实工作闸）；核对不过走下方失败臂（预算内转修复轮）。
                let verified = match success.preview["buildId"].as_str().filter(|value| valid_content_digest(value)).map(str::to_owned) {
                    Some(build_id) => verify_code_game_build(data_home, &task["artifact"], &build_id).map(|verified| (build_id, verified)),
                    None => Err(ToolError::new("preview_required", "Executor did not name a sealed candidate buildId for the Code Game task.")),
                };
                verified.map(|(build_id, verified)| (success, build_id, verified))
            } else {
                let preview_id = success.preview["previewId"].as_str().filter(|id| valid_playtest_run_id(id)).map(str::to_owned);
                match preview_id {
                    Some(id) if success.preview["baseRevision"] == expected_artifact_revision => Ok((success, id, Value::Null)),
                    _ => Err(ToolError::new("preview_required", "Executor did not produce a preview for the task revision.")),
                }
            }
        }
        Err(error) => Err(error),
        }
    };
    match result {
        Ok((success, work_id, verified)) => {
            let mut last_evidence_id = String::new();
            if code_game_task {
                // code-game：为 build/test 判据落 host-observed 证据（宿主已核对
                // 构建链与测试结论），proposedChangeSetId 指向 buildId。判据在执行
                // 闸已验证存在，循环必然至少落一条。
                for criterion in task["acceptanceCriteria"].as_array().unwrap_or(&Vec::new()).iter()
                    .filter(|criterion| matches!(criterion["requiredEvidenceKind"].as_str(), Some("build") | Some("test"))) {
                    let criterion_id = criterion["criterionId"].as_str().unwrap_or_default().to_owned();
                    let evidence_kind = criterion["requiredEvidenceKind"].as_str().unwrap_or_default().to_owned();
                    let evidence_id = new_id("evidence-");
                    tx.execute("INSERT INTO creator_studio_task_evidence(evidence_id,task_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data_json,created_at_ms)
                        VALUES(?1,?2,?3,'human-review',?4,?5,'host-observed',?6,?7,?8)",
                        rusqlite::params![evidence_id,task_id,expected_plan_revision,criterion_id,evidence_kind,success.summary,verified.to_string(),now_ms()])
                        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
                    append_event(&tx,&task_id,"evidence","host","host-observed","Host 已核对执行器命中的候选构建链",&json!({"evidenceId":evidence_id,"criterionId":criterion_id,"kind":evidence_kind,"trustLevel":"host-observed"}))?;
                    last_evidence_id = evidence_id;
                }
                append_event(&tx,&task_id,"preview",executor_name,"host-observed","Host 已核对 Code Game 执行器回块的构建链",&json!({"buildId":work_id,"executor":executor_name}))?;
            } else {
                let evidence_id = new_id("evidence-");
                tx.execute("INSERT INTO creator_studio_task_evidence(evidence_id,task_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data_json,created_at_ms)
                    VALUES(?1,?2,?3,'human-review','agent-preview','preview','host-observed',?4,?5,?6)",
                    rusqlite::params![evidence_id,task_id,expected_plan_revision,success.summary,success.preview.to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
                append_event(&tx,&task_id,"preview",executor_name,"host-observed","Host 已生成并校验执行器 Preview",&json!({"previewId":work_id,"baseRevision":expected_artifact_revision,"executor":executor_name}))?;
                append_event(&tx,&task_id,"evidence","host","host-observed","Host Preview 证据已记录",&json!({"evidenceId":evidence_id,"criterionId":"agent-preview","kind":"preview","trustLevel":"host-observed"}))?;
                last_evidence_id = evidence_id;
            }
            let mut execution = json!({"operationId":operation_id,"executor":executor_name,"status":"awaiting-review"});
            if code_game_task { execution["buildId"] = json!(work_id); } else { execution["previewId"] = json!(work_id); }
            tx.execute("UPDATE creator_studio_tasks SET phase='awaiting-review',last_evidence_id=?2,proposed_change_set_id=?3,updated_at_ms=?4 WHERE task_id=?1",
                rusqlite::params![task_id,last_evidence_id,work_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            tx.execute("UPDATE creator_jobs SET status='awaiting-review',progress_json=?2,updated_at_ms=?3 WHERE job_id=?1",
                rusqlite::params![task_id,json!({"execution":execution}).to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            let result = json!({"taskId":task_id,"phase":"awaiting-review","proposedChangeSetId":work_id,"lastEvidenceId":last_evidence_id});
            task_save_receipt(&tx, &operation_id, &hash, &result)?;
            tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            if execution_mode == super::creator_agent_executor::ExecutionMode::ToolDriven {
                let _ = crate::mcp::creator_task_grants::revoke(data_home, &task_id);
            }
            connection_upsert(&db,&push_agent_id,&session_id,ConnectionUpdate { executor:None,transport:None,state:"offline",capabilities:None,stable_error:Some(None),at_ms:now_ms() })?;
            notify_event_subscribers();
            task_payload(data_home, &task_id)
        }
        Err(error) => {
            // PR11：code-game 执行器回块后的验收复核失败 → 预算内转修复轮
            // （phase=repairing，下一轮执行从该相位进入）；预算耗尽或执行器自身
            // 失败 → 终态失败（候选、测试记录与诊断保留可复核）。轮次语义：
            // attempt 是总轮次（首轮=1）；repair_rounds 记已授权修复轮数（上限
            // maxRounds，默认 3——初版策略，可配置不是协议）。
            if code_game_task && executor_returned {
                let diagnostics = repair_failure_diagnostics(data_home, named_build_id.as_deref(), &error, attempt);
                let max_rounds = task["repair"]["maxRounds"].as_u64().unwrap_or(DEFAULT_REPAIR_ROUNDS);
                if attempt <= max_rounds {
                    // 预算内：repairing 相位 + 轮次 +1 + 失败事实落 repair_last
                    // （下一轮执行器请求与 UI 的诊断源）；build/test 判据各落一条
                    // host-observed 失败证据（带轮次）。候选仍活跃（PR09：失败构建
                    // 不提交），下一轮 fork-or-reuse 由执行器按诊断自行决策。
                    let used_rounds = attempt;
                    tx.execute("UPDATE creator_studio_tasks SET phase='repairing',repair_rounds=?2,repair_last_json=?3,updated_at_ms=?4 WHERE task_id=?1",
                        rusqlite::params![task_id,used_rounds,diagnostics.to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
                    tx.execute("UPDATE creator_jobs SET status='repairing',progress_json=?2,updated_at_ms=?3 WHERE job_id=?1",
                        rusqlite::params![task_id,json!({"execution":{"operationId":operation_id,"executor":executor_name,"status":"repairing","attempt":attempt} }).to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
                    for criterion in task["acceptanceCriteria"].as_array().unwrap_or(&Vec::new()).iter()
                        .filter(|criterion| matches!(criterion["requiredEvidenceKind"].as_str(), Some("build") | Some("test"))) {
                        let criterion_id = criterion["criterionId"].as_str().unwrap_or_default().to_owned();
                        let evidence_kind = criterion["requiredEvidenceKind"].as_str().unwrap_or_default().to_owned();
                        let evidence_id = new_id("evidence-");
                        tx.execute("INSERT INTO creator_studio_task_evidence(evidence_id,task_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data_json,created_at_ms)
                            VALUES(?1,?2,?3,'human-review',?4,?5,'host-observed',?6,?7,?8)",
                            rusqlite::params![evidence_id,task_id,expected_plan_revision,criterion_id,evidence_kind,
                                format!("第 {attempt} 轮验收复核未通过（修复轮已记录）"),
                                json!({"round":attempt,"code":error.code,"verdict":diagnostics["verdict"],"buildId":diagnostics["buildId"],"testRecordDigest":diagnostics["testRecordDigest"]}).to_string(),now_ms()])
                            .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
                        append_event(&tx,&task_id,"evidence","host","host-observed","修复轮验收复核失败证据已记录",&json!({"evidenceId":evidence_id,"round":attempt,"criterionId":criterion_id,"kind":evidence_kind,"trustLevel":"host-observed"}))?;
                    }
                    append_event(&tx,&task_id,"failure","host","host-observed","验收复核未通过；任务进入预算内修复轮（验收标准已冻结，只改实现不改标准）",
                        &json!({"code":"creator_task_repair_round","round":attempt,"repairRound":attempt - 1,"repairRoundsUsed":used_rounds,
                            "maxRepairRounds":max_rounds,"criteriaRevision":frozen_digest,"phase":"repairing","executor":executor_name,
                            "verdict":diagnostics["verdict"],"buildId":diagnostics["buildId"],"candidateId":diagnostics["candidateId"],
                            "candidateRevision":diagnostics["candidateRevision"],"testRecordDigest":diagnostics["testRecordDigest"],
                            "message":diagnostics["message"]}))?;
                    let result = json!({"taskId":task_id,"phase":"repairing","round":attempt,"repairRoundsUsed":used_rounds,"maxRepairRounds":max_rounds});
                    task_save_receipt(&tx, &operation_id, &hash, &result)?;
                    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
                    connection_upsert(&db,&push_agent_id,&session_id,ConnectionUpdate { executor:None,transport:None,state:"offline",capabilities:None,stable_error:Some(Some(if valid_connection_error(error.code) { error.code } else { "executor_failed" })),at_ms:now_ms() })?;
                    notify_event_subscribers();
                    return task_payload(data_home, &task_id);
                }
                // 预算耗尽：终态失败（结构化原因 + 上一轮诊断），控制权交还用户。
                let exhausted = json!({"code":"creator_task_repair_budget_exhausted","round":attempt,"maxRepairRounds":max_rounds,"lastFailure":diagnostics});
                tx.execute("UPDATE creator_studio_tasks SET phase='failed',repair_last_json=?2,updated_at_ms=?3 WHERE task_id=?1",
                    rusqlite::params![task_id,diagnostics.to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
                tx.execute("UPDATE creator_jobs SET status='failed',progress_json=?2,failure_json=?3,updated_at_ms=?4 WHERE job_id=?1",
                    rusqlite::params![task_id,json!({"execution":{"operationId":operation_id,"executor":executor_name,"status":"failed","code":"creator_task_repair_budget_exhausted"} }).to_string(),exhausted.to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
                append_event(&tx,&task_id,"failure","host","host-observed","修复预算已耗尽，任务如实收尾为失败（候选、测试记录与诊断保留可复核）",&exhausted)?;
                tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
                connection_upsert(&db,&push_agent_id,&session_id,ConnectionUpdate { executor:None,transport:None,state:"offline",capabilities:None,stable_error:Some(Some("creator_task_repair_budget_exhausted")),at_ms:now_ms() })?;
                notify_event_subscribers();
                return Err(ToolError::new("creator_task_repair_budget_exhausted",
                    format!("Code Game task failed acceptance after {attempt} round(s); the repair budget ({max_rounds} repair rounds) is exhausted. Candidate, test records and diagnostics remain reviewable.")));
            }
            tx.execute("UPDATE creator_studio_tasks SET phase='failed',updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            tx.execute("UPDATE creator_jobs SET status='failed',progress_json=?2,failure_json=?3,updated_at_ms=?4 WHERE job_id=?1",
                rusqlite::params![task_id,json!({"execution":{"operationId":operation_id,"executor":executor_name,"status":"failed","code":error.code} }).to_string(),json!({"code":error.code}).to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            append_event(&tx,&task_id,"failure","host","host-observed","执行器运行失败",&json!({"code":error.code,"message":error.message.chars().take(400).collect::<String>(),"executor":executor_name,"phase":"failed"}))?;
            tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            if execution_mode == super::creator_agent_executor::ExecutionMode::ToolDriven {
                let _ = crate::mcp::creator_task_grants::revoke(data_home, &task_id);
            }
            connection_upsert(&db,&push_agent_id,&session_id,ConnectionUpdate { executor:None,transport:None,state:"offline",capabilities:None,stable_error:Some(Some(if valid_connection_error(error.code) { error.code } else { "executor_failed" })),at_ms:now_ms() })?;
            notify_event_subscribers();
            Err(error)
        }
    }
}

/// Studio 桥的渲染回执回传：定位任务当前轮次的 grant，把回执与候选逐字段核对后
/// 落 `render` 证据。回执只能来自可信通道（本方法不在 MCP 工具表里）。
fn task_render_evidence(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let plan_revision = task_revision_arg(payload, "planRevision")?;
    let receipt = super::creator_task_grants::parse_render_receipt(
        payload.get("receipt").ok_or_else(|| ToolError::new("invalid_argument", "`receipt` is required."))?)?;
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    // 本轮 grant = 该任务最新签发的一张（回合结束后已吊销，但证据按 grantId 归属；
    // 回执晚于回合到达是正常的——渲染可能还在进行）。
    let grant_id: String = db.query_row(
        "SELECT grant_id FROM creator_task_tool_grants WHERE task_id=?1 ORDER BY created_at_ms DESC, rowid DESC LIMIT 1",
        [&task_id], |row| row.get(0)).optional().map_err(|error| ToolError::new("storage_unavailable", error.to_string()))?
        .ok_or_else(|| ToolError::new("creator_task_grant_invalid", "This task never ran in tool-driven mode."))?;
    let evidence_id = super::creator_task_grants::record_render_evidence(data_home, &task_id, plan_revision, &grant_id, &receipt)?;
    Ok(json!({"taskId":task_id,"evidenceId":evidence_id,"kind":"render","trustLevel":"host-observed"}))
}

fn task_execute(data_home: &Path, payload: &Value, creator_binary: Option<&std::path::Path>) -> Result<Value, ToolError> {
    // Keep the execution mode in the request identity and default to restricted.
    let mode = match payload.get("mode") {
        None => "restricted",
        Some(value) if value == "restricted" => "restricted",
        Some(value) if value == "full-access" => "full-access",
        _ => return Err(ToolError::new("invalid_argument", "Unsupported execution mode.")),
    };
    let executor = super::creator_agent_executor::select_executor(payload, data_home, creator_binary, mode)?;
    task_execute_with_executor(data_home, payload, executor.as_ref())
}

/// Coordinates the task ledger with a trusted Host's idempotent artifact commit.
pub fn confirm_task_save(
    data_home: &Path,
    payload: &Value,
    commit: impl FnOnce(&Value) -> Result<u64, &'static str>,
) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let plan_revision = task_revision_arg(payload, "planRevision")?;
    let preview_id = task_id_arg(payload, "previewId")?;
    let expected_revision = task_revision_arg(payload, "expectedArtifactRevision")?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let reviewer_note = task_text_arg(payload, "reviewerNote", 2_000).unwrap_or_default();
    let hash = task_hash(payload)?;
    let storage_error = |error: rusqlite::Error| ToolError::new("storage_unavailable", error.to_string());
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(storage_error)?;
    if let Some(mut receipt) = task_receipt(&tx, &operation_id, &hash)? {
        tx.commit().map_err(storage_error)?;
        receipt["recoveredFromReceipt"] = json!(true);
        let mut result = task_payload(data_home, &task_id)?;
        result["confirm"] = receipt;
        return Ok(result);
    }
    let (task, _, current_revision, phase) = task_row(&tx, &task_id)?;
    if phase != "awaiting-review" || current_revision != plan_revision {
        return Err(ToolError::new("creator_task_invalid_transition", "Task is not awaiting confirmation for this plan."));
    }
    let artifact = &task["artifact"];
    if artifact["expectedRevision"].as_u64() != Some(expected_revision) {
        return Err(ToolError::new("revision_conflict", "Task artifact revision changed."));
    }
    let kind = artifact["kind"].as_str().unwrap_or("creator-project");
    // PR10：code-game 的保存面是候选提交（creator_code_candidate_commit，CAS 基线
    // 摘要），统一确认桥没有 code-game commit 路径——如实拒绝而不是误走 project
    // 提交桥。
    if kind == "code-game" {
        return Err(ToolError::new("creator_task_scope_unsupported", "Code Game tasks save through the Code Game candidate commit (creator_code_candidate_commit), not the unified confirm bridge."));
    }
    let intent = tx.query_row(
        "SELECT task_id,plan_revision,preview_id,expected_revision,artifact_kind,state FROM creator_studio_task_confirm_intents WHERE operation_id=?1",
        [&operation_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?, row.get::<_, String>(2)?,
            row.get::<_, u64>(3)?, row.get::<_, String>(4)?, row.get::<_, String>(5)?)),
    ).optional().map_err(storage_error)?;
    if let Some((bound_task, bound_plan, bound_preview, bound_revision, bound_kind, state)) = &intent {
        if bound_task != &task_id || *bound_plan != plan_revision || bound_preview != &preview_id
            || *bound_revision != expected_revision || bound_kind != kind || state != "pending" {
            return Err(ToolError::new("operation_id_conflict", "Confirmation operation belongs to a different request."));
        }
    } else {
        task_require_no_pending_confirm(&tx, &task_id)?;
        tx.execute("INSERT INTO creator_studio_task_confirm_intents(operation_id,task_id,plan_revision,preview_id,expected_revision,artifact_kind,state,created_at_ms)
            VALUES(?1,?2,?3,?4,?5,?6,'pending',?7)",
            rusqlite::params![operation_id,task_id,plan_revision,preview_id,expected_revision,kind,now_ms()]).map_err(storage_error)?;
    }
    let raw: String = tx.query_row(
        "SELECT data_json FROM creator_studio_task_evidence WHERE task_id=?1 AND plan_revision=?2 AND kind='preview' AND trust_level='host-observed' ORDER BY created_at_ms DESC LIMIT 1",
        rusqlite::params![task_id,plan_revision], |row| row.get(0),
    ).optional().map_err(storage_error)?
        .ok_or_else(|| ToolError::new("preview_required", "No Host preview exists for this plan."))?;
    let preview: Value = serde_json::from_str(&raw).map_err(|error| ToolError::new("storage_unavailable", error.to_string()))?;
    if preview["previewId"].as_str() != Some(preview_id.as_str()) {
        return Err(ToolError::new("creator_task_preview_mismatch", "The requested preview does not match the reviewed evidence."));
    }
    if preview["baseRevision"].as_u64() != Some(expected_revision) {
        return Err(ToolError::new("revision_conflict", "The reviewed preview is bound to a different baseline."));
    }
    // COMM-02.1 步骤 5（W06）：场景候选的 Rendered 证据是确认前置（合同 §4 第 7-8 项、
    // 评审决定「City Scene 必须有 Rendered」）。宿主从**自己账本**重读步骤 4 落账的
    // 回执证据——不要求确认请求携带回执，也不采信任何调用方自述。
    let render_receipt: Option<Value> = if let Some(candidate) = preview.get("candidateRef").filter(|value| value.is_object()) {
        let mut statement = tx.prepare("SELECT data_json FROM creator_studio_task_evidence WHERE task_id=?1 AND plan_revision=?2 AND kind='render' AND trust_level='host-observed' ORDER BY created_at_ms DESC,rowid DESC").map_err(storage_error)?;
        let rows = statement.query_map(rusqlite::params![task_id,plan_revision], |row| row.get::<_, String>(0)).map_err(storage_error)?;
        let mut matching = None;
        for row in rows {
            let raw = row.map_err(storage_error)?;
            let Ok(receipt) = serde_json::from_str::<Value>(&raw) else { continue };
            if ["cityId", "candidateId", "candidateRevision", "baseRevision", "sceneDigest"].iter()
                .all(|key| candidate.get(*key).is_some_and(|expected| !expected.is_null() && receipt.get(*key) == Some(expected)))
                && receipt.get("previewId") == preview.get("previewId") {
                matching = Some(receipt);
                break;
            }
        }
        matching
    } else { None };
    if preview.get("candidateRef").is_some() && render_receipt.is_none() {
        return Err(ToolError::new("creator_render_receipt_required",
            "This City scene candidate was never rendered; open the candidate in Studio and let the renderer produce a frame first."));
    }
    tx.commit().map_err(storage_error)?;

    let commit_revision = match commit(&json!({"artifact":artifact,"preview":preview,
        "renderReceipt":render_receipt})) {
        Ok(revision) => revision,
        Err(code) => {
            // Domain CAS and preview errors establish that this commit did not land.
            if matches!(code, "preview_expired" | "revision_conflict" | "story_project_revision_conflict"
                | "creator_task_preview_mismatch" | "operation_id_conflict" | "creator_preview_not_found"
                | "creator_project_not_found" | "creator_city_not_found" | "story_project_not_found"
                | "creator_preview_invalid" | "creator_validation_required" | "creator_capability_version_mismatch"
                | "city_scene_candidate_expired" | "city_scene_candidate_stale" | "city_scene_candidate_scope_mismatch"
                | "city_scene_receipt_invalid" | "city_scene_receipt_mismatch" | "city_scene_receipt_errors"
                | "city_scene_identity_invalid" | "city_scene_confirmation_required"
                | "story_argument_invalid" | "creator_request_invalid" | "permission_denied" | "revision_exhausted") {
                db.execute("DELETE FROM creator_studio_task_confirm_intents WHERE operation_id=?1 AND state='pending'",
                    [&operation_id]).map_err(storage_error)?;
            }
            return Err(ToolError::new(code, "The Host could not complete the artifact commit."));
        }
    };

    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(storage_error)?;
    if let Some(mut receipt) = task_receipt(&tx, &operation_id, &hash)? {
        tx.commit().map_err(storage_error)?;
        receipt["recoveredFromReceipt"] = json!(true);
        let mut result = task_payload(data_home, &task_id)?;
        result["confirm"] = receipt;
        return Ok(result);
    }
    let (_, _, current_revision, phase) = task_row(&tx, &task_id)?;
    if phase != "awaiting-review" || current_revision != plan_revision {
        return Err(ToolError::new("creator_task_invalid_transition", "The task changed during confirmation."));
    }
    let evidence_id = new_id("evidence-");
    tx.execute("INSERT INTO creator_studio_task_evidence(evidence_id,task_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data_json,created_at_ms)
        VALUES(?1,?2,?3,'human-review','manual-review','human-note','creator-declared',?4,?5,?6)",
        rusqlite::params![evidence_id,task_id,plan_revision,
            format!("人工确认保存预览，作品版本 {commit_revision}。{reviewer_note}"),
            json!({"confirmedPreviewId":preview_id,"committedRevision":commit_revision}).to_string(),now_ms()]).map_err(storage_error)?;
    tx.execute("UPDATE creator_studio_tasks SET phase='accepted',last_evidence_id=?2,proposed_change_set_id=?3,updated_at_ms=?4 WHERE task_id=?1",
        rusqlite::params![task_id,evidence_id,preview_id,now_ms()]).map_err(storage_error)?;
    tx.execute("UPDATE creator_jobs SET status='accepted',updated_at_ms=?2 WHERE job_id=?1",
        rusqlite::params![task_id,now_ms()]).map_err(storage_error)?;
    tx.execute("UPDATE creator_studio_task_confirm_intents SET state='committed' WHERE operation_id=?1", [&operation_id]).map_err(storage_error)?;
    append_event(&tx,&task_id,"review","studio","creator-declared","人工确认保存并完成任务",
        &json!({"decision":"accepted","planRevision":plan_revision,"previewId":preview_id,"committedRevision":commit_revision}))?;
    let receipt = json!({"taskId":task_id,"previewId":preview_id,"committedRevision":commit_revision,
        "operationId":operation_id,"taskStatus":"accepted","recoveredFromReceipt":intent.is_some()});
    task_save_receipt(&tx, &operation_id, &hash, &receipt)?;
    tx.commit().map_err(storage_error)?;
    notify_event_subscribers();
    let mut result = task_payload(data_home, &task_id)?;
    result["confirm"] = receipt;
    Ok(result)
}

fn task_require_no_pending_confirm(tx: &rusqlite::Transaction<'_>, task_id: &str) -> Result<(), ToolError> {
    let pending = tx.query_row("SELECT EXISTS(SELECT 1 FROM creator_studio_task_confirm_intents WHERE task_id=?1 AND state='pending')",
        [task_id], |row| row.get::<_, bool>(0)).map_err(|error| ToolError::new("storage_unavailable", error.to_string()))?;
    if pending {
        return Err(ToolError::new("creator_task_confirmation_pending", "Retry the pending confirmation before changing the task."));
    }
    Ok(())
}

fn task_review_accept(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {    let task_id = task_id_arg(payload, "taskId")?;
    let plan_revision = task_revision_arg(payload, "planRevision")?;
    let reviewer_note = task_text_arg(payload, "reviewerNote", 2_000)?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    task_require_no_pending_confirm(&tx, &task_id)?;
    let (task, _, current_revision, phase) = task_row(&tx, &task_id)?;
    if phase != "awaiting-review" || current_revision != plan_revision { return Err(ToolError::new("creator_task_invalid_transition", "Task is not awaiting review with current evidence.")); }
    if !artifact_revision_matches(&task["artifact"], &task_artifact_revision_arg(payload)?) { return Err(ToolError::new("revision_conflict", "Task artifact revision changed.")); }
    task_check_artifact(data_home, &task["artifact"])?;
    let criteria = task["acceptanceCriteria"].as_array().ok_or_else(|| ToolError::new("storage_unavailable", "Task acceptance is damaged."))?;
    for criterion in criteria {
        let criterion_id = criterion["criterionId"].as_str().unwrap_or_default();
        let kind = criterion["requiredEvidenceKind"].as_str().unwrap_or_default();
        let count: i64 = tx.query_row("SELECT COUNT(*) FROM creator_studio_task_evidence WHERE task_id=?1 AND plan_revision=?2 AND criterion_id=?3 AND kind=?4",
            rusqlite::params![task_id,plan_revision,criterion_id,kind], |row| row.get(0)).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
        if count == 0 { return Err(ToolError::new("creator_task_evidence_required", format!("Criterion {criterion_id} still lacks real {kind} evidence."))); }
    }
    tx.execute("UPDATE creator_studio_tasks SET phase='accepted',updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_jobs SET status='accepted',updated_at_ms=?2 WHERE job_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let result = json!({"taskId":task_id,"phase":"accepted","reviewerNote":reviewer_note});
    append_event(&tx,&task_id,"review","studio","creator-declared","人工验收已接受任务",&json!({"decision":"accepted","planRevision":plan_revision}))?;
    task_save_receipt(&tx, &operation_id, &hash, &result)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    task_payload(data_home, &task_id)
}

fn task_review_reject(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let plan_revision = task_revision_arg(payload, "planRevision")?;
    let reason = task_text_arg(payload, "reason", 2_000)?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    task_require_no_pending_confirm(&tx, &task_id)?;
    let (task, _, current_revision, phase) = task_row(&tx, &task_id)?;
    if phase != "awaiting-review" || current_revision != plan_revision { return Err(ToolError::new("creator_task_invalid_transition", "Task is not awaiting review.")); }
    if !artifact_revision_matches(&task["artifact"], &task_artifact_revision_arg(payload)?) { return Err(ToolError::new("revision_conflict", "Task artifact revision changed.")); }
    task_check_artifact(data_home, &task["artifact"])?;
    tx.execute("UPDATE creator_studio_tasks SET phase='rejected',updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_jobs SET status='rejected',failure_json=?2,updated_at_ms=?3 WHERE job_id=?1", rusqlite::params![task_id,json!({"code":"human_rejected","reason":reason}).to_string(),now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let result = json!({"taskId":task_id,"phase":"rejected","reason":reason});
    append_event(&tx,&task_id,"review","studio","creator-declared","人工验收已退回任务",&json!({"decision":"rejected","planRevision":plan_revision}))?;
    task_save_receipt(&tx, &operation_id, &hash, &result)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    task_payload(data_home, &task_id)
}

/// Pull 模式任务面（通用接入）：任何 MCP 客户端（桌面 Agent / CLI / 交互式会话）
/// 用同一个 agentId 即可认领与交结果，不需要宿主逐家 spawn 适配。诚实闸不松动：
/// submit 的预览由宿主服务端复核（存在、绑定 artifact、baseRevision 匹配、未过期）；
/// PR10 起 code-game 任务提交 buildId，宿主复核 sealed 候选构建链与无头测试记录
/// （verify_code_game_build），证据永远是 host-observed，人工复核仍走 review.accept/reject。
fn task_brief(task: &Value) -> Value {
    json!({"taskId":task["taskId"],"goal":task["humanRequest"],"artifact":task["artifact"],
        "planRevision":task["planRevision"],"stepIds":task["stepIds"],
        "acceptanceCriteria":task["acceptanceCriteria"],"updatedAtMs":task["updatedAtMs"]})
}

fn task_claim_row(tx: &rusqlite::Transaction, task_id: &str) -> Result<Option<(String, i64)>, ToolError> {
    tx.query_row("SELECT agent_id,claimed_at_ms FROM creator_studio_task_claims WHERE task_id=?1", [task_id],
        |row| Ok((row.get::<_,String>(0)?,row.get::<_,i64>(1)?)))
        .optional().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))
}

pub fn task_list_open(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(20).clamp(1, 50);
    let db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let ids: Vec<String> = db.prepare("SELECT task_id FROM creator_studio_tasks WHERE phase='ready' ORDER BY updated_at_ms DESC LIMIT ?1")
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?
        .query_map(rusqlite::params![limit], |row| row.get::<_,String>(0))
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?
        .collect::<Result<Vec<_>,_>>().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let tasks = ids.iter().map(|id| task_payload(data_home, id)).collect::<Result<Vec<_>,_>>()?;
    Ok(json!({"tasks":tasks.iter().map(task_brief).collect::<Vec<_>>(),"count":tasks.len(),"truncated":ids.len() as u64 == limit}))
}

pub fn task_claim(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let agent_id = task_text_arg(payload, "agentId", 128)?;
    let plan_revision = task_revision_arg(payload, "expectedPlanRevision")?;
    let expected_artifact_revision = task_artifact_revision_arg(payload)?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    let (task, session_id, current_revision, phase) = task_row(&tx, &task_id)?;
    if current_revision != plan_revision { return Err(ToolError::new("plan_revision_conflict", "Task plan moved on; re-read the task and claim the current revision.")); }
    if !artifact_revision_matches(&task["artifact"], &expected_artifact_revision) { return Err(ToolError::new("revision_conflict", "Task artifact revision changed.")); }
    let existing_claim = task_claim_row(&tx, &task_id)?;
    match phase.as_str() {
        "ready" => {}
        "executing" if existing_claim.as_ref().is_some_and(|(owner,_)| owner == &agent_id) => {
            connection_upsert(&tx,&agent_id,&session_id,ConnectionUpdate { executor:Some("pull"),transport:Some("mcp-stdio"),state:"busy",capabilities:Some(vec!["task.pull".into(),"events.subscribe".into()]),stable_error:None,at_ms:now_ms() })?;
            let result = task_payload(data_home, &task_id)?;
            task_save_receipt(&tx, &operation_id, &hash, &json!({"taskId":task_id,"phase":"executing","claimant":agent_id,"reclaimed":true}))?;
            tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
            return Ok(result);
        }
        "executing" => return Err(ToolError::new("creator_task_already_claimed", format!("Task is claimed by another agent ({}).", existing_claim.as_ref().map(|(owner,_)| owner.as_str()).unwrap_or("unknown")))),
        other => return Err(ToolError::new("creator_task_invalid_transition", format!("Cannot claim from {other}."))),
    }
    // PR10：认领闸与执行闸同语义——code-game 要求 build/test 判据，其余要求
    // agent-preview。
    let code_game_task = task["artifact"]["kind"].as_str() == Some("code-game");
    let has_work_criterion = task["acceptanceCriteria"].as_array().is_some_and(|criteria| criteria.iter().any(|criterion| {
        if code_game_task {
            matches!(criterion["requiredEvidenceKind"].as_str(), Some("build") | Some("test"))
        } else {
            criterion["criterionId"].as_str() == Some("agent-preview") && criterion["requiredEvidenceKind"].as_str() == Some("preview")
        }
    }));
    if !has_work_criterion {
        return Err(ToolError::new("creator_task_acceptance_missing", if code_game_task {
            "Task requires a build or test acceptance criterion before claiming." } else {
            "Task requires an agent-preview acceptance criterion before claiming." }));
    }
    let now = now_ms();
    tx.execute("INSERT INTO creator_studio_task_claims(task_id,agent_id,claimed_at_ms) VALUES(?1,?2,?3)
        ON CONFLICT(task_id) DO UPDATE SET agent_id=excluded.agent_id,claimed_at_ms=excluded.claimed_at_ms",
        rusqlite::params![task_id,agent_id,now]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_studio_tasks SET phase='executing',updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id,now])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_jobs SET status='executing',updated_at_ms=?2 WHERE job_id=?1", rusqlite::params![task_id,now])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    connection_upsert(&tx,&agent_id,&session_id,ConnectionUpdate { executor:Some("pull"),transport:Some("mcp-stdio"),state:"busy",capabilities:Some(vec!["task.pull".into(),"events.subscribe".into()]),stable_error:None,at_ms:now })?;
    append_event(&tx,&task_id,"progress","pull-agent","agent-reported","Pull Agent 已认领任务",&json!({"agentId":agent_id,"phase":"executing","planRevision":plan_revision}))?;
    task_save_receipt(&tx, &operation_id, &hash, &json!({"taskId":task_id,"phase":"executing","claimant":agent_id}))?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    let mut result = task_payload(data_home, &task_id)?;
    result["claimant"] = json!(agent_id);
    // PR10：code-game 的 pull 工作链是候选 fork → 编辑 → sealed 构建 → 通过无头
    // 测试，再凭 buildId 提交（宿主复核构建链与测试记录）。
    result["next"] = if code_game_task { json!({"steps":[
        "Fork an isolated candidate from the bound baseline: creator_code_candidate_create with expectedBaseRevision = the task artifact's expectedRevision.",
        "Edit files inside the candidate (creator_code_file_write with candidateId), then seal it: creator_code_build and creator_code_test until the verdict is passed.",
        "Call creator_task_submit_result with that buildId."],
        "note":"Submit re-verifies the build chain and the headless test record server-side; the host records the evidence and moves the task to human review."}) }
    else { json!({"steps":[
        "Analyze the artifact with the read-only creator tools (never claim saved changes).",
        "Create one host preview bound to the artifact: creator_vehicle_preview / creator_game_preview / creator_city_edit_preview, or creator_scene_preview with Studio open.",
        "Call creator_task_submit_result with that previewId within its 10-minute TTL."],
        "note":"Submit re-verifies the preview server-side; the host records the evidence and moves the task to human review."}) };
    Ok(result)
}

fn task_progress(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload,"taskId")?;
    let agent_id = task_id_arg(payload,"agentId")?;
    let plan_revision = task_revision_arg(payload,"planRevision")?;
    let kind = task_id_arg(payload,"kind")?;
    if !matches!(kind.as_str(),"plan" | "progress" | "executor-output") {
        return Err(ToolError::new("invalid_argument","Pull progress kind is unsupported."));
    }
    let code = task_id_arg(payload,"code")?;
    if !matches!(code.as_str(),"analysis-started" | "artifact-read" | "operations-proposed" | "preview-requested" | "preview-ready" | "validation-started" | "validation-completed" | "waiting-host" | "other") {
        return Err(ToolError::new("invalid_argument","Pull progress code is unsupported."));
    }
    let percent = payload.get("percent").and_then(Value::as_u64);
    if percent.is_some_and(|value| value > 100) || payload.get("percent").is_some() && percent.is_none() {
        return Err(ToolError::new("invalid_argument","percent must be an integer from 0 to 100."));
    }
    let step_id = payload.get("stepId").and_then(Value::as_str);
    if payload.get("stepId").is_some() && step_id.is_none() { return Err(ToolError::new("invalid_argument","stepId must be a stable id.")); }
    let operation_id = task_id_arg(payload,"operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?,false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable",format!("{error}")))?;
    if let Some(result) = task_receipt(&tx,&operation_id,&hash)? { return Ok(result); }
    let (task,session_id,current_revision,phase) = task_row(&tx,&task_id)?;
    if phase != "executing" || current_revision != plan_revision {
        return Err(ToolError::new("creator_task_invalid_transition","Only the current executing plan can report progress."));
    }
    if task_claim_row(&tx,&task_id)?.as_ref().map(|(owner,_)| owner.as_str()) != Some(agent_id.as_str()) {
        return Err(ToolError::new("creator_task_claim_mismatch","Only the claiming agent may report progress."));
    }
    if let Some(step) = step_id {
        if !task["stepIds"].as_array().is_some_and(|steps| steps.iter().any(|id| id.as_str() == Some(step))) {
            return Err(ToolError::new("invalid_argument","stepId is not in the approved plan."));
        }
    }
    let now = now_ms();
    connection_upsert(&tx,&agent_id,&session_id,ConnectionUpdate { executor:Some("pull"),transport:Some("mcp-stdio"),state:"busy",capabilities:Some(vec!["task.pull".into(),"events.subscribe".into()]),stable_error:None,at_ms:now })?;
    let data = json!({"code":code,"stepId":step_id,"percent":percent,"planRevision":plan_revision});
    let event = append_event(&tx,&task_id,&kind,"pull-agent","agent-reported","Pull Agent 已报告类型化进度",&data)?;
    let result = json!({"taskId":task_id,"event":event});
    task_save_receipt(&tx,&operation_id,&hash,&result)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable",format!("{error}")))?;
    notify_event_subscribers();
    Ok(result)
}

pub fn task_submit_result(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let agent_id = task_text_arg(payload, "agentId", 128)?;
    let plan_revision = task_revision_arg(payload, "planRevision")?;
    let expected_artifact_revision = task_artifact_revision_arg(payload)?;
    let summary = task_text_arg(payload, "summary", 2_000)?;
    // PR10：提交产物按工件二选一——creator-project 用 previewId，code-game 用
    // buildId。schema 层不再一刀切必填 previewId；严格性由第 (A) 段逐 kind 校验。
    let preview_id = payload.get("previewId").and_then(Value::as_str).filter(|value| valid_playtest_run_id(value)).map(str::to_owned);
    let build_id = payload.get("buildId").and_then(Value::as_str).filter(|value| valid_content_digest(value)).map(str::to_owned);
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    // 评审 P2：宿主复核是最长 15s 的 broker 往返，必须在任务库写事务之外完成——
    // BEGIN IMMEDIATE 期间持有写锁会阻塞同库其他写入（含 task.cancel）。三段式：
    // (A) 短事务校验并释放写锁 → (B) 事务外宿主复核 → (C) 短事务复查（捕获期间的
    // 取消/变更/换领人）+ 落盘证据与回执。
    let (project_id,session_id,artifact,target_refs,code_game) = {
        let mut db = open_db(&sessions_db(data_home)?, false)?;
        ensure_schema(&db)?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
        if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
        let (task, session_id, current_revision, phase) = task_row(&tx, &task_id)?;
        if phase != "executing" || current_revision != plan_revision { return Err(ToolError::new("creator_task_invalid_transition", format!("Cannot submit from {phase} with plan revision {plan_revision}."))); }
        let claimant = task_claim_row(&tx, &task_id)?;
        if claimant.as_ref().map(|(owner,_)| owner.as_str()) != Some(agent_id.as_str()) {
            return Err(ToolError::new("creator_task_claim_mismatch", "Only the claiming agent may submit the result."));
        }
        if !artifact_revision_matches(&task["artifact"], &expected_artifact_revision) { return Err(ToolError::new("revision_conflict", "Task artifact revision changed.")); }
        task_check_artifact(data_home, &task["artifact"])?;
        // 提交产物逐 kind 裁决：creator-project 仍走宿主 Preview 台账；code-game
        // 走 sealed 候选构建链 + 无头测试记录（Phase B 核对）；City/Story 的预览
        // 校验在 push 执行器里完成，pull 提交明确拒绝。
        let code_game = task["artifact"]["kind"].as_str() == Some("code-game");
        let project_id = if code_game {
            if build_id.is_none() { return Err(ToolError::new("invalid_argument", "code-game submissions must carry the sealed candidate buildId.")); }
            None
        } else {
            let project_id = task["artifact"]["projectId"].as_str()
                .filter(|_| task["artifact"]["kind"].as_str().unwrap_or("creator-project") == "creator-project")
                .ok_or_else(|| ToolError::new("pull_result_scope_unsupported", "Pull submissions support creator-project and code-game artifacts; City and Story tasks submit through the Studio push executor."))?.to_owned();
            if preview_id.is_none() { return Err(ToolError::new("invalid_argument", "previewId must be a stable id.")); }
            Some(project_id)
        };
        tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
        (project_id,session_id,task["artifact"].clone(),task["targetRefs"].clone(),code_game)
    };
    // PR03：三段式 (B) 的一部分——targetRefs 在提交时必须仍在 scope 内（revision
    // 现势 + Preview 台账仍可核对）。broker 往返在写事务之外，不持任务库写锁。
    task_check_target_refs(data_home, &artifact, &target_refs)?;
    // 服务端复核（诚实闸的核心）。creator-project：预览由宿主进程持有（内存、
    // TTL 600s），submit 经 broker 回宿主确认「存在、绑定本 artifact、baseRevision
    // 匹配、未过期」，复用 Studio 域错误码映射；宿主不在场时诚实报
    // plugin_unavailable，绝不降级采信。code-game：宿主直接读自有状态核对
    // sealed 候选构建链 + 无头测试记录（verify_code_game_build）。
    let verified = if code_game {
        verify_code_game_build(data_home, &artifact, build_id.as_deref().unwrap_or_default())?
    } else {
        let project_id = project_id.as_deref().unwrap_or_default();
        let preview_id = preview_id.as_deref().unwrap_or_default();
        let verified = match super::creator_studio::call(data_home, "creator.task.preview.verify",
            &json!({"projectId":project_id,"previewId":preview_id}), 15_000) {
            Ok(value) => value,
            Err(error) => {
                if let Ok(db) = open_db(&sessions_db(data_home)?,false) {
                    let _ = connection_upsert(&db,&agent_id,&session_id,ConnectionUpdate { executor:Some("pull"),transport:Some("mcp-stdio"),state:"degraded",capabilities:None,stable_error:Some(Some(if valid_connection_error(error.code) { error.code } else { "executor_failed" })),at_ms:now_ms() });
                }
                let _ = append_event_db(data_home,&task_id,"failure","host","host-observed","Pull 提交的 Preview 复核失败",&json!({"code":error.code,"phase":"executing"}));
                return Err(error);
            }
        };
        let verified = verified.get("data").cloned().unwrap_or(verified);
        if verified["projectId"].as_str() != Some(project_id) || verified["baseRevision"] != expected_artifact_revision {
            return Err(ToolError::new("preview_required", "Submitted preview does not match the task artifact (project or base revision)."));
        }
        verified
    };
    // (C) 复查：复核等待期间任务可能已被取消/换领人/推进——全部以当前行状态裁决。
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    let (task, session_id, current_revision, phase) = task_row(&tx, &task_id)?;
    if phase != "executing" || current_revision != plan_revision { return Err(ToolError::new("creator_task_invalid_transition", format!("Cannot submit from {phase} with plan revision {plan_revision}."))); }
    let claimant = task_claim_row(&tx, &task_id)?;
    if claimant.as_ref().map(|(owner,_)| owner.as_str()) != Some(agent_id.as_str()) {
        return Err(ToolError::new("creator_task_claim_mismatch", "Only the claiming agent may submit the result."));
    }
    if !artifact_revision_matches(&task["artifact"], &expected_artifact_revision) { return Err(ToolError::new("revision_conflict", "Task artifact revision changed.")); }
    let criteria = task["acceptanceCriteria"].as_array().ok_or_else(|| ToolError::new("storage_unavailable", "Task acceptance is damaged."))?;
    let now = now_ms();
    let work_id = if code_game { build_id.clone().unwrap_or_default() } else { preview_id.clone().unwrap_or_default() };
    connection_upsert(&tx,&agent_id,&session_id,ConnectionUpdate { executor:Some("pull"),transport:Some("mcp-stdio"),state:"online",capabilities:None,stable_error:Some(None),at_ms:now })?;
    if code_game {
        append_event(&tx,&task_id,"evidence","host","host-observed","Host 已复核 Pull 提交的候选构建链",&json!({"buildId":work_id,"verdict":"passed"}))?;
    } else {
        append_event(&tx,&task_id,"preview","host","host-observed","Host 已复核 Pull 提交的 Preview",&json!({"previewId":work_id,"projectId":project_id.as_deref().unwrap_or_default(),"baseRevision":expected_artifact_revision}))?;
    }
    let mut last_evidence_id = String::new();
    // code-game 为 build/test 判据落证据，creator-project 为 preview 判据落证据
    // （认领闸保证对应判据存在）。
    for criterion in criteria.iter().filter(|criterion| {
        let kind = criterion["requiredEvidenceKind"].as_str().unwrap_or_default();
        if code_game { matches!(kind, "build" | "test") } else { kind == "preview" }
    }) {
        let criterion_id = criterion["criterionId"].as_str().unwrap_or_default().to_owned();
        let evidence_kind = criterion["requiredEvidenceKind"].as_str().unwrap_or_default().to_owned();
        let evidence_id = new_id("evidence-");
        tx.execute("INSERT INTO creator_studio_task_evidence(evidence_id,task_id,plan_revision,step_id,criterion_id,kind,trust_level,summary,data_json,created_at_ms)
            VALUES(?1,?2,?3,NULL,?4,?5,'host-observed',?6,?7,?8)",
            rusqlite::params![evidence_id,task_id,plan_revision,criterion_id,evidence_kind,summary,verified.to_string(),now])
            .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
        append_event(&tx,&task_id,"evidence","host","host-observed","Host 提交复核证据已记录",&json!({"evidenceId":evidence_id.clone(),"criterionId":criterion_id,"kind":evidence_kind,"trustLevel":"host-observed"}))?;
        last_evidence_id = evidence_id;
    }
    if last_evidence_id.is_empty() {
        return Err(ToolError::new("creator_task_acceptance_missing", if code_game {
            "Task has no build/test acceptance criterion to satisfy." } else {
            "Task has no preview acceptance criterion to satisfy." }));
    }
    tx.execute("UPDATE creator_studio_tasks SET phase='awaiting-review',last_evidence_id=?2,proposed_change_set_id=?3,updated_at_ms=?4 WHERE task_id=?1",
        rusqlite::params![task_id,last_evidence_id,work_id,now]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_jobs SET status='awaiting-review',updated_at_ms=?2 WHERE job_id=?1", rusqlite::params![task_id,now])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let receipt = if code_game {
        json!({"taskId":task_id,"phase":"awaiting-review","buildId":work_id})
    } else {
        json!({"taskId":task_id,"phase":"awaiting-review","previewId":work_id})
    };
    task_save_receipt(&tx, &operation_id, &hash, &receipt)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    let mut result = task_payload(data_home, &task_id)?;
    result["next"] = json!({"tool":"creator_task_review_accept","note":"A human reviewer accepts or rejects; review evidence stays host-observed."});
    Ok(result)
}

fn task_cancel(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    task_require_no_pending_confirm(&tx, &task_id)?;
    let (_, _, _, phase) = task_row(&tx, &task_id)?;
    if task_terminal(&phase) { return Err(ToolError::new("creator_task_invalid_transition", format!("Task is already {phase}."))); }
    tx.execute("UPDATE creator_studio_tasks SET phase='cancelled',updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    tx.execute("UPDATE creator_jobs SET status='cancelled',cancel_requested=1,updated_at_ms=?2 WHERE job_id=?1", rusqlite::params![task_id,now_ms()]).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let result = json!({"taskId":task_id,"phase":"cancelled"});
    append_event(&tx,&task_id,"cancel","studio","creator-declared","任务已取消",&json!({"phase":"cancelled"}))?;
    task_save_receipt(&tx, &operation_id, &hash, &result)?;
    let flag = execution_cancellations().lock().unwrap_or_else(|error| error.into_inner()).get(&task_id).cloned();
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(flag) = flag { flag.store(true, std::sync::atomic::Ordering::Relaxed); }
    notify_event_subscribers();
    task_payload(data_home, &task_id)
}

/// PR11 冻结验收标准的唯一变更入口（第 1 步）：提议新判据集——只记录提案
/// （摘要 + 判据 + 理由）到 criteria_proposed_json，绝不改动生效判据。修复循环
/// 永不调用本工具；生效必须经 creator_task_criteria_approve 的人工批准。
fn task_criteria_propose(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let criteria = task_criteria(payload)?;
    let reason = task_text_arg(payload, "reason", 500)?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    let (task, _, _, phase) = task_row(&tx, &task_id)?;
    if task_terminal(&phase) { return Err(ToolError::new("creator_task_invalid_transition", format!("Task is already {phase}."))); }
    // 冻结护栏：提案的基线必须可信——现行标准若已被绕过改动，提案直接拒绝。
    task_assert_criteria_intact(&task)?;
    let proposal_digest = criteria_revision_digest(task["humanRequest"].as_str().unwrap_or_default(), &json!(criteria))?;
    let proposal = json!({"digest":proposal_digest,"criteria":criteria,"reason":reason,
        "baseCriteriaRevision":task["criteriaRevision"],"proposedAtMs":now_ms()});
    tx.execute("UPDATE creator_studio_tasks SET criteria_proposed_json=?2,updated_at_ms=?3 WHERE task_id=?1",
        rusqlite::params![task_id,proposal.to_string(),now_ms()])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let result = json!({"taskId":task_id,"phase":phase,"proposalDigest":proposal_digest,"applied":false});
    append_event(&tx,&task_id,"plan","studio","creator-declared","验收标准修订已提议（未生效；等待人工批准）",
        &json!({"proposalDigest":proposal_digest,"criteriaCount":criteria.len(),
            "reason":reason.chars().take(200).collect::<String>(),"baseCriteriaRevision":task["criteriaRevision"]}))?;
    task_save_receipt(&tx, &operation_id, &hash, &result)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    task_payload(data_home, &task_id)
}

/// PR11 冻结验收标准的唯一变更入口（第 2 步）：人工批准后生效——逐摘要核对
/// 待批提案（expectedProposalDigest 必须与存储提案一致），bump criteriaRevision
/// 并重新冻结（新快照 + 新摘要），清除提案。生效后每轮执行的冻结护栏按新版本
/// 核对。修复循环永不调用本工具；这是任务变更，与计划批准同闸。
fn task_criteria_approve(data_home: &Path, payload: &Value) -> Result<Value, ToolError> {
    let task_id = task_id_arg(payload, "taskId")?;
    let expected_proposal_digest = task_id_arg(payload, "expectedProposalDigest")?;
    let operation_id = task_id_arg(payload, "operationId")?;
    let hash = task_hash(payload)?;
    let mut db = open_db(&sessions_db(data_home)?, false)?;
    ensure_schema(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    if let Some(result) = task_receipt(&tx, &operation_id, &hash)? { return Ok(result); }
    task_require_no_pending_confirm(&tx, &task_id)?;
    let (task, _, _, phase) = task_row(&tx, &task_id)?;
    if task_terminal(&phase) { return Err(ToolError::new("creator_task_invalid_transition", format!("Task is already {phase}."))); }
    // 现行标准必须仍与冻结快照一致（在可信基线上 bump 版本），随后以提案内容
    // 重写生效判据并重新冻结。
    task_assert_criteria_intact(&task)?;
    let proposal = task["criteriaProposal"].as_object()
        .ok_or_else(|| ToolError::new("creator_task_criteria_proposal_missing", "No pending criteria proposal for this task; propose one with creator_task_criteria_propose first."))?;
    let stored_digest = proposal.get("digest").and_then(Value::as_str).unwrap_or_default();
    if stored_digest != expected_proposal_digest {
        return Err(ToolError::new("creator_task_criteria_proposal_mismatch", "expectedProposalDigest does not match the pending proposal; re-read the task and approve the current digest."));
    }
    let new_criteria = proposal.get("criteria").cloned().unwrap_or(Value::Null);
    let new_revision = task["criteriaRevision"].as_u64().unwrap_or(0) + 1;
    let new_digest = criteria_revision_digest(task["humanRequest"].as_str().unwrap_or_default(), &new_criteria)?;
    let snapshot = json!({"criteriaRevision":new_revision,"digest":new_digest,"criteria":new_criteria,"frozenAtMs":now_ms()});
    tx.execute("UPDATE creator_studio_tasks SET acceptance_json=?2,criteria_revision=?3,criteria_frozen_json=?4,criteria_proposed_json=NULL,updated_at_ms=?5 WHERE task_id=?1",
        rusqlite::params![task_id,new_criteria.to_string(),new_revision,snapshot.to_string(),now_ms()])
        .map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    let result = json!({"taskId":task_id,"phase":phase,"criteriaRevision":new_revision,"criteriaDigest":new_digest,"applied":true});
    append_event(&tx,&task_id,"review","studio","creator-declared","验收标准修订已获人工批准并生效",
        &json!({"criteriaRevision":new_revision,"criteriaDigest":new_digest,"previousCriteriaRevision":task["criteriaRevision"]}))?;
    task_save_receipt(&tx, &operation_id, &hash, &result)?;
    tx.commit().map_err(|error| ToolError::new("storage_unavailable", format!("{error}")))?;
    notify_event_subscribers();
    task_payload(data_home, &task_id)
}

/// Shared by Desktop creator.task.* and MCP creator_task_*: one state machine and
/// one sessions.sqlite authority. No TypeScript lifecycle mirror is involved.
pub fn task_dispatch(data_home: &Path, method: &str, payload: &Value, creator_binary: Option<&std::path::Path>) -> Result<Value, ToolError> {
    match method {
        "creator.task.create" => task_create(data_home, payload),
        "creator.task.plan.submit" => task_plan_submit(data_home, payload),
        "creator.task.plan.approve" => task_plan_approve(data_home, payload),
        "creator.task.status" => task_payload(data_home, task_id_arg(payload, "taskId")?.as_str()),
        "creator.task.execute" => task_execute(data_home, payload, creator_binary),
        // COMM-02.1 步骤 4：Studio 桥交回渲染回执 → Host 核对后落 render 证据。
        // 只经 task_dispatch（可信通道）可达；MCP 工具面不注册此方法，Agent 到不了。
        "creator.task.render_evidence" => task_render_evidence(data_home, payload),
        "creator.task.evidence.append" => task_evidence_append(data_home, payload),
        "creator.task.evidence.list" => {
            let task = task_payload(data_home, task_id_arg(payload, "taskId")?.as_str())?;
            Ok(json!({"evidence":task["evidence"]}))
        }
        "creator.task.review.accept" => task_review_accept(data_home, payload),
        "creator.task.review.reject" => task_review_reject(data_home, payload),
        "creator.task.cancel" => task_cancel(data_home, payload),
        // PR11：冻结验收标准的显式变更路径（提议 → 人工批准）。修复循环不持有
        // 这两个方法——判据只能在人类批准后以新版本生效。
        "creator.task.criteria.propose" => task_criteria_propose(data_home, payload),
        "creator.task.criteria.approve" => task_criteria_approve(data_home, payload),
        "creator.task.list_open" => task_list_open(data_home, payload),
        "creator.task.claim" => task_claim(data_home, payload),
        "creator.task.submit_result" => task_submit_result(data_home, payload),
        "creator.task.progress" => task_progress(data_home, payload),
        _ => Err(ToolError::new("creator_method_unavailable", format!("Unknown task method {method}."))),
    }
}

pub fn session_dispatch(data_home: &Path, method: &str, payload: &Value) -> Result<Value, ToolError> {
    let result = match method {
        "creator.session.open" => session_open(data_home, payload)?,
        "creator.session.list" => session_list(data_home, payload)?,
        "creator.session.update" => session_update(data_home, payload)?,
        "creator.session.status" => session_status(data_home, payload)?,
        "creator.session.close" => session_close(data_home, payload)?,
        "creator.connection.heartbeat" => return connection_heartbeat(data_home,payload,false),
        "creator.connection.disconnect" => return connection_heartbeat(data_home,payload,true),
        "creator.connection.status" => return connection_status(data_home,payload),
        "creator.capabilities.status" => return capabilities_status(data_home),
        "creator.events.subscribe" => return events_subscribe(data_home,payload),
        _ => return Err(ToolError::new("creator_method_unavailable", format!("Unknown session method {method}."))),
    };
    Ok(result["data"].clone())
}

fn task_mcp(data_home: &Path, method: &str, args: &Value) -> Result<Value, ToolError> {
    if method == "creator.task.execute" && args.get("includeViewport").is_some() {
        return Err(ToolError::new("permission_denied", "Select the viewport attachment in Creator Studio."));
    }
    let data = task_dispatch(data_home, method, args, None)?;
    Ok(json!({"ok":true,"data":data}))
}

pub fn run(name: &str, args: &Value, data_home: &Path, _allow_local_writes: bool) -> Result<Value, ToolError> {
    match name {
        "creator_session_open" => session_open(data_home, args),
        "creator_session_list" => session_list(data_home, args),
        "creator_session_update" => session_update(data_home, args),
        "creator_session_status" => session_status(data_home, args),
        "creator_session_close" => session_close(data_home, args),
        "creator_connection_heartbeat" => connection_heartbeat(data_home,args,false).map(|data| json!({"ok":true,"data":data})),
        "creator_connection_disconnect" => connection_heartbeat(data_home,args,true).map(|data| json!({"ok":true,"data":data})),
        "creator_connection_status" => connection_status(data_home,args).map(|data| json!({"ok":true,"data":data})),
        "creator_capabilities_status" => capabilities_status(data_home).map(|data| json!({"ok":true,"data":data})),
        "creator_events_subscribe" => events_subscribe(data_home,args).map(|data| json!({"ok":true,"data":data})),
        "creator_job_list" => job_list(data_home, args),
        "creator_job_status" => job_status(data_home, args),
        "creator_job_wait" => job_wait(data_home, args),
        "creator_job_cancel" => job_cancel(data_home, args),
        "creator_task_create" => task_mcp(data_home, "creator.task.create", args),
        "creator_task_plan_submit" => task_mcp(data_home, "creator.task.plan.submit", args),
        "creator_task_plan_approve" => task_mcp(data_home, "creator.task.plan.approve", args),
        "creator_task_status" => task_mcp(data_home, "creator.task.status", args),
        "creator_task_execute" => task_mcp(data_home, "creator.task.execute", args),
        "creator_task_evidence_append" => task_mcp(data_home, "creator.task.evidence.append", args),
        "creator_task_evidence_list" => task_mcp(data_home, "creator.task.evidence.list", args),
        "creator_task_review_accept" => task_mcp(data_home, "creator.task.review.accept", args),
        "creator_task_review_reject" => task_mcp(data_home, "creator.task.review.reject", args),
        "creator_task_cancel" => task_mcp(data_home, "creator.task.cancel", args),
        "creator_task_criteria_propose" => task_mcp(data_home, "creator.task.criteria.propose", args),
        "creator_task_criteria_approve" => task_mcp(data_home, "creator.task.criteria.approve", args),
        "creator_task_list_open" => task_list_open(data_home, args),
        "creator_task_claim" => task_claim(data_home, args),
        "creator_task_submit_result" => task_submit_result(data_home, args),
        "creator_task_progress" => task_progress(data_home,args).map(|data| json!({"ok":true,"data":data})),
        "creator_game_type_list" => game_type_list(data_home, args),
        _ => Err(ToolError::new("internal_error", format!("tool `{name}` registered but not wired"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregate_host_operations_reads_commits_while_the_writer_is_open() {
        let home = temp_home();
        std::fs::create_dir_all(home.join("state/creator")).unwrap();
        let path = home.join("state/creator/projects.sqlite");
        let writer = open_db(&path, false).unwrap();
        writer.execute_batch("PRAGMA journal_mode=WAL;
            CREATE TABLE creator_operations (project_id TEXT NOT NULL, actor_id TEXT NOT NULL,
                operation_id TEXT NOT NULL, operation_hash TEXT NOT NULL, result_json TEXT NOT NULL,
                created_at_ms INTEGER NOT NULL, capability_version TEXT NOT NULL DEFAULT '',
                PRIMARY KEY(project_id, actor_id, operation_id));
            CREATE TABLE creator_playtest_runs (run_id TEXT NOT NULL, release_id TEXT NOT NULL,
                project_id TEXT NOT NULL, status TEXT NOT NULL, active_slot INTEGER,
                finished_at_ms INTEGER, failure_code TEXT, created_at_ms INTEGER NOT NULL);
            INSERT INTO creator_operations VALUES ('p1','owner','op1','h','{}',42,'2026-11-17.1');").unwrap();
        // 应用运行期间就是「writer 开着、另一个连接读」——W2 的会话收尾面对的正是这个状态。
        // 回归点：created_at_ms 是第 4 列（index 3）；早先把 result_json 当 i64 读，
        // 每行都类型错误、又被 flatten() 吞掉，于是 commit 明明在库、时间线却是空的。
        let (operations, _playtests, available) = aggregate_host_operations(&home, None, None);
        assert!(available);
        assert_eq!(operations.len(), 1, "operations={operations:?}");
        assert_eq!(operations[0]["kind"], "commit");
        drop(writer);
    }

    fn temp_home() -> PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let salt = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("creator-session-test-{}-{}-{}", now_ms(), std::process::id(), salt));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 三类构件归一化：kind 决定 id 键，形状固定三键；未知 kind 拒绝。
    #[test]
    fn task_artifacts_normalize_project_city_and_story_scopes() {
        let project = task_artifact(&json!({"artifact":{"kind":"creator-project","projectId":"project-1","expectedRevision":3}})).unwrap();
        assert_eq!(project, json!({"kind":"creator-project","projectId":"project-1","expectedRevision":3}));
        let city = task_artifact(&json!({"artifact":{"kind":"creator-city","cityId":"city-1","expectedRevision":0}})).unwrap();
        assert_eq!(city, json!({"kind":"creator-city","cityId":"city-1","expectedRevision":0}));
        let story = task_artifact(&json!({"artifact":{"kind":"creator-story","storyId":"story-1","expectedRevision":2}})).unwrap();
        assert_eq!(story, json!({"kind":"creator-story","storyId":"story-1","expectedRevision":2}));
        assert_eq!(task_artifact(&json!({"artifact":{"kind":"creator-story","projectId":"x","expectedRevision":1}})).unwrap_err().code, "invalid_argument");
        assert_eq!(task_artifact(&json!({"artifact":{"kind":"creator-world","worldId":"w","expectedRevision":1}})).unwrap_err().code, "invalid_argument");
    }

    /// 构件校验按 kind 查权威表：city/story 的 revision CAS 与 project 同语义。
    #[test]
    fn task_check_artifact_reads_the_scope_table_for_each_kind() {
        let home = temp_home();
        let host = home.join("state/creator");
        std::fs::create_dir_all(&host).unwrap();
        let db = open_db(&host.join("projects.sqlite"), false).unwrap();
        db.execute_batch("CREATE TABLE creator_projects(project_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
            CREATE TABLE creator_cities(city_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
            CREATE TABLE story_projects(story_id TEXT PRIMARY KEY, title TEXT NOT NULL, schema_version INTEGER NOT NULL, story_version TEXT NOT NULL, graph_json TEXT NOT NULL, canon_json TEXT NOT NULL, content_digest TEXT NOT NULL, revision INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
            INSERT INTO creator_projects VALUES('project-1',3,'{}',1,1);
            INSERT INTO creator_cities VALUES('city-1',7,'{}',1,1);
            INSERT INTO story_projects VALUES('story-1','侦探线',1,'1.0.0','{}','{}','digest',4,1,1);").unwrap();
        task_check_artifact(&home, &json!({"kind":"creator-project","projectId":"project-1","expectedRevision":3})).unwrap();
        task_check_artifact(&home, &json!({"kind":"creator-city","cityId":"city-1","expectedRevision":7})).unwrap();
        task_check_artifact(&home, &json!({"kind":"creator-story","storyId":"story-1","expectedRevision":4})).unwrap();
        assert_eq!(task_check_artifact(&home, &json!({"kind":"creator-city","cityId":"city-1","expectedRevision":8})).unwrap_err().code, "revision_conflict");
        assert_eq!(task_check_artifact(&home, &json!({"kind":"creator-story","storyId":"story-missing","expectedRevision":1})).unwrap_err().code, "revision_conflict");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn task_target_refs_are_validated_and_normalised() {
        let ok = task_target_refs(&serde_json::json!({"targetRefs":[{"entityId":" barrier-3 ","entityKind":"scene-model","previewId":"preview-a","projectRevision":4,"worldRevision":"world-v3"}]}), "creator-project").unwrap().unwrap();
        assert_eq!(ok[0]["entityId"], json!("barrier-3"));
        assert_eq!(ok[0]["cityRevision"], json!(null));
        assert!(task_target_refs(&json!({}), "creator-project").unwrap().is_none(), "缺席 targetRefs = 无绑定");
        assert!(task_target_refs(&json!({"targetRefs":[]}), "creator-project").unwrap().is_none(), "空数组视同无绑定");
        assert_eq!(task_target_refs(&json!({"targetRefs":[{"entityId":"x","previewId":"p","projectRevision":1}]}), "creator-project").unwrap_err().code, "invalid_argument");
        assert_eq!(task_target_refs(&json!({"targetRefs":[{"entityId":"x","entityKind":"model","previewId":"p"}]}), "creator-project").unwrap_err().code, "invalid_argument");
        assert_eq!(task_target_refs(&json!({"targetRefs":"barrier-3"}), "creator-project").unwrap_err().code, "invalid_argument");
        assert_eq!(task_target_refs(&json!({"targetRefs":[{"entityId":"x","entityKind":"model","previewId":"p","projectRevision":"3"}]}), "creator-project").unwrap_err().code, "invalid_argument");
        let many: Vec<_> = (0..9).map(|index| json!({"entityId":format!("e{index}"),"entityKind":"model","previewId":"p","projectRevision":1})).collect();
        assert_eq!(task_target_refs(&json!({"targetRefs":many}), "creator-project").unwrap_err().code, "invalid_argument");
    }

    /// 权威源夹具：project-1（rev 3，绑定 city-1，scene 对象 taxi/barrier-3）、
    /// project-2（rev 5，无 City 绑定）、city-1（rev 7，world-v7）、story-1（rev 4）。
    fn prepare_target_ref_sources(home: &Path) {
        std::fs::create_dir_all(home.join("state/creator")).unwrap();
        let db = rusqlite::Connection::open(home.join("state/creator/projects.sqlite")).unwrap();
        db.execute_batch(r#"CREATE TABLE creator_projects(project_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
            CREATE TABLE creator_cities(city_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
            CREATE TABLE story_projects(story_id TEXT PRIMARY KEY, title TEXT NOT NULL, schema_version INTEGER NOT NULL, story_version TEXT NOT NULL, graph_json TEXT NOT NULL, canon_json TEXT NOT NULL, content_digest TEXT NOT NULL, revision INTEGER NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);
            INSERT INTO creator_projects VALUES('project-1',3,'{"schemaVersion":1,"projectId":"project-1","cityId":"city-1","cityRevision":7,"scene":{"schemaVersion":1,"objects":[{"id":"taxi"},{"id":"barrier-3"}]}}',1,1);
            INSERT INTO creator_projects VALUES('project-2',5,'{"schemaVersion":1,"projectId":"project-2","scene":{"schemaVersion":1,"objects":[{"id":"other-object"}]}}',1,1);
            INSERT INTO creator_cities VALUES('city-1',7,'{"cityId":"city-1","cityRevision":7,"worldRevision":"world-v7"}',1,1);
            INSERT INTO story_projects VALUES('story-1','侦探线',1,'1.0.0','{"nodes":[{"id":"start","kind":"beat"},{"id":"clue","kind":"beat"}]}','{"characters":[{"id":"resident:linxia","name":"小夏"}]}','digest',4,1,1);"#).unwrap();
    }

    /// 假宿主 Preview 台账：替答 creator.task.preview.verify broker 调用（测试环境
    /// 没有桌面宿主进程）。registry 按 previewId 记录 projectId/baseRevision，语义
    /// 对齐宿主 run_task_preview_verify（存在 + project 归属，TTL 由台账语义承担）。
    /// 返回停止位；home 目录消失时线程自行退出。
    fn fake_preview_ledger(home: &Path, registry: &Value) -> Arc<std::sync::atomic::AtomicBool> {
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let thread_home = home.to_path_buf();
        let thread_registry = registry.clone();
        let thread_stop = stop.clone();
        std::thread::spawn(move || {
            let methods = [String::from("creator.task.preview.verify")];
            while !thread_stop.load(std::sync::atomic::Ordering::Relaxed) && thread_home.exists() {
                if let Ok(claimed) = agent_vitals_query::query::plugin_calls::claim_pending(&thread_home, "creator-studio", "test-host", &methods, 4) {
                    for call in claimed {
                        let preview_id = call["payload"]["previewId"].as_str().unwrap_or_default();
                        let entry = thread_registry.get(preview_id).cloned().unwrap_or(Value::Null);
                        let response = if entry.is_null() {
                            json!({"ok":false,"error":{"code":"creator_preview_not_found"}})
                        } else if entry["projectId"].as_str() != call["payload"]["projectId"].as_str() {
                            json!({"ok":false,"error":{"code":"creator_preview_project_mismatch"}})
                        } else {
                            json!({"ok":true,"result":{"previewId":preview_id,"projectId":entry["projectId"],"baseRevision":entry["baseRevision"]}})
                        };
                        let _ = agent_vitals_query::query::plugin_calls::respond(&thread_home, "creator-studio", "test-host",
                            call["callId"].as_str().unwrap_or_default(), &response);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        });
        stop
    }

    /// 假宿主候选台账：替答 creator.city.scene.candidate.verify（测试环境没有桌面
    /// 宿主）。registry 以 previewId 记录 cityId + 允许的 entityId 集合。
    fn fake_candidate_ledger(home: &Path, registry: &Value) -> Arc<std::sync::atomic::AtomicBool> {
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let thread_home = home.to_path_buf();
        let thread_registry = registry.clone();
        let thread_stop = stop.clone();
        std::thread::spawn(move || {
            let methods = [String::from("creator.city.scene.candidate.verify")];
            while !thread_stop.load(std::sync::atomic::Ordering::Relaxed) && thread_home.exists() {
                if let Ok(claimed) = agent_vitals_query::query::plugin_calls::claim_pending(&thread_home, "creator-studio", "test-host", &methods, 4) {
                    for call in claimed {
                        let preview_id = call["payload"]["previewId"].as_str().unwrap_or_default();
                        let city_id = call["payload"]["cityId"].as_str().unwrap_or_default();
                        let entity_id = call["payload"]["entityId"].as_str().unwrap_or_default();
                        let entry = thread_registry.get(preview_id).cloned().unwrap_or(Value::Null);
                        let allowed = entry["entities"].as_array()
                            .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(entity_id)));
                        let response = if entry.is_null() {
                            json!({"ok":false,"error":{"code":"city_scene_candidate_expired"}})
                        } else if entry["cityId"].as_str() != Some(city_id) {
                            json!({"ok":false,"error":{"code":"city_scene_candidate_scope_mismatch"}})
                        } else if !allowed {
                            json!({"ok":false,"error":{"code":"city_scene_candidate_entity_missing"}})
                        } else {
                            json!({"ok":true,"result":{"ok":true,"previewId":preview_id,"cityId":city_id,"entityId":entity_id}})
                        };
                        let _ = agent_vitals_query::query::plugin_calls::respond(&thread_home, "creator-studio", "test-host",
                            call["callId"].as_str().unwrap_or_default(), &response);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        });
        stop
    }

    #[test]
    fn candidate_city_target_refs_require_the_host_candidate_ledger() {
        let home = temp_home();
        prepare_target_ref_sources(&home);
        let ledger = fake_candidate_ledger(&home, &json!({
            "candidate-preview-1":{"cityId":"city-1","entities":["plane-1","plane-2"]},
        }));
        let artifact = json!({"kind":"creator-city","cityId":"city-1","expectedRevision":7});
        let refs = |item: Value| json!([item]);
        task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"plane-1","entityKind":"scene-model",
            "previewId":"candidate-preview-1","projectRevision":7,"cityRevision":7,"worldRevision":"world-v7"}))).unwrap();
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"plane-missing","entityKind":"scene-model",
            "previewId":"candidate-preview-1","projectRevision":7,"cityRevision":7,"worldRevision":"world-v7"}))).unwrap_err().code,
            "creator_target_ref_not_found");
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"plane-1","entityKind":"scene-model",
            "previewId":"candidate-forged","projectRevision":7,"cityRevision":7,"worldRevision":"world-v7"}))).unwrap_err().code,
            "creator_target_ref_not_found");
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"plane-1","entityKind":"scene-model",
            "previewId":"candidate-preview-1","projectRevision":6,"cityRevision":7,"worldRevision":"world-v7"}))).unwrap_err().code,
            "creator_target_ref_stale");
        ledger.store(true, std::sync::atomic::Ordering::Relaxed);
        std::fs::remove_dir_all(home).unwrap();
    }

    /// PR03 权威校验：成员资格（scene/story 文档）、city 字段（绑定 City 快照）、
    /// previewId（宿主台账）与 projectRevision（artifact 权威 revision）逐条对照。
    #[test]
    fn task_target_refs_authority_rejects_forged_stale_and_foreign_refs() {
        let home = temp_home();
        prepare_target_ref_sources(&home);
        let ledger = fake_preview_ledger(&home, &json!({
            "preview-live":{"projectId":"project-1","baseRevision":3},
            "preview-other":{"projectId":"project-2","baseRevision":5}}));
        let candidate_ledger = fake_candidate_ledger(&home, &json!({
            "preview-live":{"cityId":"city-1","entities":["plane-1"]}}));
        let artifact = json!({"kind":"creator-project","projectId":"project-1","expectedRevision":3});
        let refs = |item: Value| json!([item]);
        // 合法引用逐字段通过（成员资格 + City 绑定 + 台账归属 + 现势 revision）。
        task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"taxi","entityKind":"scene-model","previewId":"preview-live","projectRevision":3,"cityRevision":7,"worldRevision":"world-v7"}))).unwrap();
        task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"barrier-3","entityKind":"scene-collider","previewId":"preview-live","projectRevision":3}))).unwrap();
        // 伪造 previewId（宿主台账查无）。
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"taxi","entityKind":"scene-model","previewId":"preview-forged","projectRevision":3}))).unwrap_err().code, "creator_target_ref_not_found");
        // previewId 属于另一个 project 的台账条目。
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"taxi","entityKind":"scene-model","previewId":"preview-other","projectRevision":3}))).unwrap_err().code, "creator_target_ref_scope_conflict");
        // projectRevision 落后于权威 revision。
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"taxi","entityKind":"scene-model","previewId":"preview-live","projectRevision":2}))).unwrap_err().code, "creator_target_ref_stale");
        // entityId 不在权威 scene 文档里。
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"ghost","entityKind":"scene-model","previewId":"preview-live","projectRevision":3}))).unwrap_err().code, "creator_target_ref_not_found");
        // entityKind 与工件域不符。
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"taxi","entityKind":"city-building","previewId":"preview-live","projectRevision":3}))).unwrap_err().code, "creator_target_ref_scope_conflict");
        // city 字段陈旧 / world 版本不匹配。
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"taxi","entityKind":"scene-model","previewId":"preview-live","projectRevision":3,"cityRevision":6,"worldRevision":"world-v7"}))).unwrap_err().code, "creator_target_ref_stale");
        assert_eq!(task_check_target_refs(&home, &artifact, &refs(json!({"entityId":"taxi","entityKind":"scene-model","previewId":"preview-live","projectRevision":3,"cityRevision":7,"worldRevision":"world-v6"}))).unwrap_err().code, "creator_target_ref_stale");
        // 无 City 绑定的 project 携带 city 字段：无处权威落点 → scope conflict。
        let unbound = json!({"kind":"creator-project","projectId":"project-2","expectedRevision":5});
        assert_eq!(task_check_target_refs(&home, &unbound, &refs(json!({"entityId":"other-object","entityKind":"scene-model","previewId":"preview-other","projectRevision":5,"cityRevision":1,"worldRevision":"world-v1"}))).unwrap_err().code, "creator_target_ref_scope_conflict");
        // Story 工件：graph/canon 成员资格；city 字段在 story 上没有权威落点。
        let story = json!({"kind":"creator-story","storyId":"story-1","expectedRevision":4});
        task_check_target_refs(&home, &story, &refs(json!({"entityId":"clue","entityKind":"story-node","previewId":"preview-live","projectRevision":4}))).unwrap();
        task_check_target_refs(&home, &story, &refs(json!({"entityId":"resident:linxia","entityKind":"story-character","previewId":"preview-live","projectRevision":4}))).unwrap();
        assert_eq!(task_check_target_refs(&home, &story, &refs(json!({"entityId":"missing-node","entityKind":"story-node","previewId":"preview-live","projectRevision":4}))).unwrap_err().code, "creator_target_ref_not_found");
        assert_eq!(task_check_target_refs(&home, &story, &refs(json!({"entityId":"clue","entityKind":"story-beat","previewId":"preview-live","projectRevision":4}))).unwrap_err().code, "creator_target_ref_scope_conflict");
        assert_eq!(task_check_target_refs(&home, &story, &refs(json!({"entityId":"clue","entityKind":"story-node","previewId":"preview-live","projectRevision":4,"cityRevision":7}))).unwrap_err().code, "creator_target_ref_scope_conflict");
        // City 工件：city-building 成员库不在本层可读范围（如实跳过，仅 kind 域检查）；
        // city 字段核对 City 自身权威快照。
        let city = json!({"kind":"creator-city","cityId":"city-1","expectedRevision":7});
        task_check_target_refs(&home, &city, &refs(json!({"entityId":"building:9","entityKind":"city-building","previewId":"preview-live","projectRevision":7,"cityRevision":7,"worldRevision":"world-v7"}))).unwrap();
        assert_eq!(task_check_target_refs(&home, &city, &refs(json!({"entityId":"building:9","entityKind":"city-building","previewId":"preview-live","projectRevision":7,"cityRevision":6,"worldRevision":"world-v7"}))).unwrap_err().code, "creator_target_ref_stale");
        task_check_target_refs(&home, &city, &refs(json!({"entityId":"plane-1","entityKind":"scene-model","previewId":"preview-live","projectRevision":7,"cityRevision":7,"worldRevision":"world-v7"}))).unwrap();
        assert_eq!(task_check_target_refs(&home, &city, &refs(json!({"entityId":"plane-missing","entityKind":"scene-model","previewId":"preview-live","projectRevision":7,"cityRevision":7,"worldRevision":"world-v7"}))).unwrap_err().code, "creator_target_ref_not_found");
        ledger.store(true, std::sync::atomic::Ordering::Relaxed);
        candidate_ledger.store(true, std::sync::atomic::Ordering::Relaxed);
        std::fs::remove_dir_all(home).unwrap();
    }

    /// 宿主不在场时 fail-closed：Preview 无法核对 = 引用不可采信，诚实报
    /// plugin_unavailable，绝不静默放行。
    #[test]
    fn target_ref_preview_verification_fails_closed_when_host_is_absent() {
        let home = temp_home();
        prepare_target_ref_sources(&home);
        let artifact = json!({"kind":"creator-project","projectId":"project-1","expectedRevision":3});
        let error = task_check_target_refs(&home, &artifact, &json!([{"entityId":"taxi","entityKind":"scene-model","previewId":"preview-live","projectRevision":3}])).unwrap_err();
        assert_eq!(error.code, "plugin_unavailable");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// PR03 全链路：create 拒伪造/回显合法引用；execute 前复核失败时任务保持
    /// ready（可重发，执行器未被启动）；submit 复核通过落 awaiting-review，引用
    /// 漂移时提交被拒。
    #[test]
    fn studio_task_flows_keep_target_refs_in_scope_at_create_execute_and_submit() {
        let home = temp_home();
        prepare_target_ref_sources(&home);
        let ledger = fake_preview_ledger(&home, &json!({"preview-live":{"projectId":"project-1","baseRevision":3}}));
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        // create：合法引用原样入库回显；伪造 previewId 在 create 即被拒。
        let mut goal = studio_goal_with_preview(session_id, "refs-create");
        goal["targetRefs"] = json!([{"entityId":"taxi","entityKind":"scene-model","previewId":"preview-live","projectRevision":3,"cityRevision":7,"worldRevision":"world-v7"}]);
        let created = task_create(&home, &goal).unwrap();
        let task_id = created["taskId"].as_str().unwrap().to_owned();
        let status = task_payload(&home, &task_id).unwrap();
        assert_eq!(status["targetRefs"][0]["entityId"], json!("taxi"));
        assert_eq!(status["targetRefs"][0]["previewId"], json!("preview-live"));
        assert_eq!(status["targetRefs"][0]["projectRevision"], json!(3));
        assert_eq!(status["targetRefs"][0]["cityRevision"], json!(7));
        assert_eq!(status["targetRefs"][0]["worldRevision"], json!("world-v7"));
        let mut forged = studio_goal_with_preview(session_id, "refs-forged");
        forged["targetRefs"] = json!([{"entityId":"taxi","entityKind":"scene-model","previewId":"preview-forged","projectRevision":3}]);
        assert_eq!(task_create(&home, &forged).unwrap_err().code, "creator_target_ref_not_found");
        // execute：启动前复核。City 权威 revision 漂移 → creator_target_ref_stale，
        // 任务保持 ready（pre-execute 失败不进 executing，执行器未被启动）。
        task_plan_submit(&home, &studio_plan(&task_id, 1, "refs-plan")).unwrap();
        task_plan_approve(&home, &json!({"taskId":&task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"refs-approve"})).unwrap();
        {
            let db = rusqlite::Connection::open(home.join("state/creator/projects.sqlite")).unwrap();
            db.execute("UPDATE creator_cities SET revision=8 WHERE city_id='city-1'", []).unwrap();
        }
        let executor = super::super::creator_agent_executor::tests::FakeExecutor::success();
        let error = task_execute_with_executor(&home, &json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"refs-execute"}), &executor).unwrap_err();
        assert_eq!(error.code, "creator_target_ref_stale");
        assert_eq!(task_payload(&home, &task_id).unwrap()["phase"], "ready");
        // submit：引用仍在 scope 内时宿主复核通过并落证据；漂移后的提交被拒。
        {
            let db = rusqlite::Connection::open(home.join("state/creator/projects.sqlite")).unwrap();
            db.execute("UPDATE creator_cities SET revision=7 WHERE city_id='city-1'", []).unwrap();
        }
        let mut goal2 = studio_goal_with_preview(session_id, "refs-submit-create");
        goal2["targetRefs"] = json!([{"entityId":"barrier-3","entityKind":"scene-collider","previewId":"preview-live","projectRevision":3,"cityRevision":7,"worldRevision":"world-v7"}]);
        let created2 = task_create(&home, &goal2).unwrap();
        let task2 = created2["taskId"].as_str().unwrap().to_owned();
        task_plan_submit(&home, &studio_plan(&task2, 1, "refs-submit-plan")).unwrap();
        task_plan_approve(&home, &json!({"taskId":&task2,"planRevision":1,"expectedArtifactRevision":3,"operationId":"refs-submit-approve"})).unwrap();
        task_claim(&home, &json!({"taskId":&task2,"agentId":"agent-a","expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"refs-claim"})).unwrap();
        let submitted = task_submit_result(&home, &json!({"taskId":&task2,"agentId":"agent-a","planRevision":1,"expectedArtifactRevision":3,"summary":"移完路障","previewId":"preview-live","operationId":"refs-submit"})).unwrap();
        assert_eq!(submitted["phase"], "awaiting-review");
        // 引用在提交时已漂移（city 前进）→ 三段式复核拒绝。
        let mut goal3 = studio_goal_with_preview(session_id, "refs-submit-drift");
        goal3["targetRefs"] = json!([{"entityId":"taxi","entityKind":"scene-model","previewId":"preview-live","projectRevision":3,"cityRevision":7,"worldRevision":"world-v7"}]);
        let created3 = task_create(&home, &goal3).unwrap();
        let task3 = created3["taskId"].as_str().unwrap().to_owned();
        task_plan_submit(&home, &studio_plan(&task3, 1, "refs-drift-plan")).unwrap();
        task_plan_approve(&home, &json!({"taskId":&task3,"planRevision":1,"expectedArtifactRevision":3,"operationId":"refs-drift-approve"})).unwrap();
        task_claim(&home, &json!({"taskId":&task3,"agentId":"agent-a","expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"refs-drift-claim"})).unwrap();
        {
            let db = rusqlite::Connection::open(home.join("state/creator/projects.sqlite")).unwrap();
            db.execute("UPDATE creator_cities SET revision=9 WHERE city_id='city-1'", []).unwrap();
        }
        assert_eq!(task_submit_result(&home, &json!({"taskId":&task3,"agentId":"agent-a","planRevision":1,"expectedArtifactRevision":3,"summary":"x","previewId":"preview-live","operationId":"refs-drift-submit"})).unwrap_err().code, "creator_target_ref_stale");
        ledger.store(true, std::sync::atomic::Ordering::Relaxed);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn sessions_replay_and_close() {
        let home = temp_home();
        let first = session_open(&home, &json!({"agentId":"agent-a"})).unwrap();
        let session_id = first["data"]["sessionId"].as_str().unwrap().to_owned();
        // 同 agentId 重连：返回同一 sessionId（重连恢复语义）。
        let resumed = session_open(&home, &json!({"agentId":"agent-a"})).unwrap();
        assert_eq!(resumed["data"]["sessionId"], json!(session_id));
        // 不同 agentId：新会话。
        let other = session_open(&home, &json!({"agentId":"agent-b"})).unwrap();
        assert_ne!(other["data"]["sessionId"], json!(session_id));
        // 上限按 (agentId, Project, City) 作用域计：相同 scope 的 open 是幂等重放，
        // 不占新名额。agent-c 在 project-0 内开满 4 个后第 5 个拒绝，其他项目不受影响。
        for index in 0..4 {
            let _ = session_open(&home, &json!({"agentId":"agent-c","projectId":"project-0","createNew":true,"label":format!("会话{index}")})).unwrap();
        }
        assert_eq!(session_open(&home, &json!({"agentId":"agent-c","projectId":"project-0","createNew":true,"label":"第5个"})).unwrap_err().code,
            "creator_session_limit_exceeded");
        let _ = session_open(&home, &json!({"agentId":"agent-c","projectId":"project-5"})).unwrap();
        let closed = session_close(&home, &json!({"sessionId":session_id})).unwrap();
        assert_eq!(closed["data"]["state"], json!("closed"));
        // 关闭后再 status：会话仍在（审计窗口），state=closed。
        let status = session_status(&home, &json!({"sessionId":session_id})).unwrap();
        assert_eq!(status["data"]["state"], json!("closed"));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn studio_sessions_create_list_and_restore_exact_project_context() {
        let home = temp_home();
        let first = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-a","createNew":true,"label":"城市布局"})).unwrap();
        let first_id = first["data"]["sessionId"].as_str().unwrap();
        let second = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-a","createNew":true,"label":"侦探剧情"})).unwrap();
        let second_id = second["data"]["sessionId"].as_str().unwrap();
        assert_ne!(first_id, second_id);
        let _ = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-b","createNew":true,"label":"其他项目"})).unwrap();
        let listed = session_list(&home, &json!({"agentId":"studio-local","projectId":"project-a"})).unwrap();
        let sessions = listed["data"]["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0]["label"], json!("侦探剧情"));
        assert_eq!(sessions[1]["label"], json!("城市布局"));
        let restored = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-a","sessionId":first_id})).unwrap();
        assert_eq!(restored["data"]["sessionId"], json!(first_id));
        assert_eq!(session_open(&home, &json!({"agentId":"studio-local","projectId":"project-b","sessionId":first_id})).unwrap_err().code,
            "creator_session_scope_mismatch");
        let _ = session_close(&home, &json!({"sessionId":first_id})).unwrap();
        let reopened = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-a","sessionId":first_id})).unwrap();
        assert_eq!(reopened["data"]["state"], json!("open"));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn studio_session_profile_keeps_draft_and_executor_per_session() {
        let home = temp_home();
        let first = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-a","createNew":true,"label":"城市布局"})).unwrap();
        let first_id = first["data"]["sessionId"].as_str().unwrap().to_owned();
        let second = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-a","createNew":true,"label":"侦探剧情"})).unwrap();
        let second_id = second["data"]["sessionId"].as_str().unwrap().to_owned();
        session_update(&home, &json!({"agentId":"studio-local","sessionId":first_id,"draft":"把黄色出租车移到桥上","preferredExecutor":"acp:claude"})).unwrap();
        session_update(&home, &json!({"agentId":"studio-local","sessionId":second_id,"draft":"第二幕加一个侦探"})).unwrap();
        let listed = session_list(&home, &json!({"agentId":"studio-local","projectId":"project-a"})).unwrap();
        let row_of = |id: &str| listed["data"]["sessions"].as_array().unwrap().iter()
            .find(|row| row["sessionId"] == json!(id)).cloned().unwrap();
        assert_eq!(row_of(&first_id)["draft"], json!("把黄色出租车移到桥上"));
        assert_eq!(row_of(&first_id)["preferredExecutor"], json!("acp:claude"));
        assert_eq!(row_of(&first_id)["label"], json!("城市布局"));
        assert_eq!(row_of(&second_id)["draft"], json!("第二幕加一个侦探"));
        assert_eq!(row_of(&second_id)["preferredExecutor"], json!(""));
        // 只改标签不动草稿；显式空草稿是「清空」，不能当成「没提供」。
        session_update(&home, &json!({"agentId":"studio-local","sessionId":first_id,"label":"出租车过桥"})).unwrap();
        session_update(&home, &json!({"agentId":"studio-local","sessionId":first_id,"draft":""})).unwrap();
        let listed = session_list(&home, &json!({"agentId":"studio-local","projectId":"project-a"})).unwrap();
        let row = listed["data"]["sessions"].as_array().unwrap().iter()
            .find(|row| row["sessionId"] == json!(first_id)).cloned().unwrap();
        assert_eq!(row["label"], json!("出租车过桥"));
        assert_eq!(row["draft"], json!(""));
        assert_eq!(row["preferredExecutor"], json!("acp:claude"));
        // 归属与参数校验：剧本只能改自己的会话，空更新是调用错误而不是静默成功。
        assert_eq!(session_update(&home, &json!({"agentId":"other-agent","sessionId":first_id,"label":"劫持"})).unwrap_err().code,
            "creator_session_scope_mismatch");
        assert_eq!(session_update(&home, &json!({"agentId":"studio-local","sessionId":first_id})).unwrap_err().code, "invalid_argument");
        assert_eq!(session_update(&home, &json!({"agentId":"studio-local","sessionId":"csession-missing","label":"x"})).unwrap_err().code,
            "creator_session_not_found");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// 恢复历史会话等于重新占用一个 open 名额：闭会话不计入 open_count，
    /// 若恢复路径不补同一道闸，归档/恢复就把会话上限变成了摆设。
    /// 上限按 (agentId, Project, City) 作用域计：其他项目的会话不占本作用域名额。
    #[test]
    fn restoring_a_closed_session_still_respects_the_open_session_cap() {
        let home = temp_home();
        let ids: Vec<String> = (0..MAX_SESSIONS_PER_SCOPE).map(|index|
            session_open(&home, &json!({"agentId":"cap","projectId":"p0","createNew":true,"label":format!("会话{index}")})).unwrap()["data"]["sessionId"]
                .as_str().unwrap().to_owned()).collect();
        session_close(&home, &json!({"sessionId":ids[0]})).unwrap();
        session_close(&home, &json!({"sessionId":ids[1]})).unwrap();
        // 本作用域只剩 2 个 open；补满 4 个后，恢复第 5 个名额被拒。
        session_open(&home, &json!({"agentId":"cap","projectId":"p0","createNew":true,"label":"会话4"})).unwrap();
        session_open(&home, &json!({"agentId":"cap","projectId":"p0","createNew":true,"label":"会话5"})).unwrap();
        // 其他项目的会话不挤占 p0 的名额。
        let _ = session_open(&home, &json!({"agentId":"cap","projectId":"p9"})).unwrap();
        assert_eq!(session_open(&home, &json!({"agentId":"cap","projectId":"p0","sessionId":ids[0]})).unwrap_err().code,
            "creator_session_limit_exceeded");
        session_close(&home, &json!({"sessionId":ids[2]})).unwrap();
        let restored = session_open(&home, &json!({"agentId":"cap","projectId":"p0","sessionId":ids[0]})).unwrap();
        assert_eq!(restored["data"]["state"], json!("open"));
        // 已 open 的会话按 sessionId 重进是幂等重放，不占新名额。
        let resumed = session_open(&home, &json!({"agentId":"cap","projectId":"p0","sessionId":ids[3]})).unwrap();
        assert_eq!(resumed["data"]["sessionId"], json!(ids[3]));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn playtest_jobs_resolve_from_the_host_ledger() {
        let home = temp_home();
        // 宿主编排库（只读聚合源）：预置一条 completed 试玩。
        let host = home.join("state/creator");
        std::fs::create_dir_all(&host).unwrap();
        let db = rusqlite::Connection::open(host.join("projects.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE creator_operations(operation_id TEXT, project_id TEXT, actor_id TEXT, operation_hash TEXT, result_json TEXT, created_at_ms INTEGER);
            CREATE TABLE creator_playtest_runs(run_id TEXT PRIMARY KEY, release_id TEXT NOT NULL, project_id TEXT NOT NULL, revision INTEGER NOT NULL, studio_instance_id TEXT NOT NULL, city_instance_id TEXT, status TEXT NOT NULL, active_slot INTEGER, created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, finished_at_ms INTEGER, return_consumed INTEGER NOT NULL DEFAULT 0, evidence_json TEXT, failure_code TEXT);
            INSERT INTO creator_playtest_runs(run_id,release_id,project_id,revision,studio_instance_id,status,active_slot,created_at_ms,expires_at_ms,return_consumed)
            VALUES('run-1','release-1','project-1',0,'studio','completed',NULL,1,9,0);").unwrap();
        register_playtest_job(&home, &json!({"runId":"run-1","releaseId":"release-1"}));
        // 经 list 面断言：playtest 作业的活状态来自宿主编排库（completed → ready）。
        let list = job_list(&home, &json!({"sessionId":"csession-any"})).unwrap();
        let job = &list["data"]["jobs"][0];
        assert_eq!(job["kind"], json!("playtest"));
        assert_eq!(job["status"], json!("ready"));
        assert_eq!(job["subject"]["runId"], json!("run-1"));
        std::fs::remove_dir_all(home).unwrap();
    }

    /// City 被换掉后宿主把 claimed 收成 failed + creator_playtest_city_closed。
    /// 会话和作业都读这一行：终态必须带着原因，活着的 claimed 仍是 running。
    #[test]
    fn city_closed_playtest_is_a_terminal_session_and_job() {
        let home = temp_home();
        let host = home.join("state/creator");
        std::fs::create_dir_all(&host).unwrap();
        let db = rusqlite::Connection::open(host.join("projects.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE creator_operations(operation_id TEXT, project_id TEXT, result_json TEXT, created_at_ms INTEGER);
            CREATE TABLE creator_playtest_runs(run_id TEXT PRIMARY KEY, release_id TEXT NOT NULL, project_id TEXT NOT NULL, revision INTEGER NOT NULL, studio_instance_id TEXT NOT NULL, city_instance_id TEXT, status TEXT NOT NULL, active_slot INTEGER, created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, finished_at_ms INTEGER, return_consumed INTEGER NOT NULL DEFAULT 0, evidence_json TEXT, failure_code TEXT);
            INSERT INTO creator_playtest_runs(run_id,release_id,project_id,revision,studio_instance_id,city_instance_id,status,active_slot,created_at_ms,expires_at_ms,finished_at_ms,return_consumed,failure_code)
            VALUES('run-live','release-1','project-1',2,'studio-1','city-1','claimed',1,2,9000000000000,NULL,0,NULL),
                   ('run-closed','release-1','project-1',2,'studio-1','city-1','failed',NULL,1,9000000000000,50,0,'creator_playtest_city_closed');").unwrap();
        drop(db);
        let opened = session_open(&home, &json!({"agentId":"agent-life","projectId":"project-1"})).unwrap();
        let session_id = opened["data"]["sessionId"].as_str().unwrap().to_owned();
        register_playtest_job(&home, &json!({"runId":"run-closed","releaseId":"release-1"}));
        register_playtest_job(&home, &json!({"runId":"run-live","releaseId":"release-1"}));
        let status = session_status(&home, &json!({"sessionId":session_id})).unwrap();
        let operations = status["data"]["operations"].as_array().unwrap();
        let closed = operations.iter().find(|item| item["ref"] == "run-closed").unwrap();
        assert_eq!(closed["status"], json!("failed"));
        assert_eq!(closed["failureCode"], json!("creator_playtest_city_closed"));
        assert!(closed["activeSlot"].is_null());
        assert_eq!(closed["finishedAtMs"], json!(50));
        let live = operations.iter().find(|item| item["ref"] == "run-live").unwrap();
        assert_eq!(live["status"], json!("running"));
        assert_eq!(live["activeSlot"], json!(1));
        let jobs = status["data"]["jobs"].as_array().unwrap();
        let closed_job = jobs.iter().find(|item| item["subject"]["runId"] == "run-closed").unwrap();
        assert_eq!(closed_job["status"], json!("failed"));
        assert_eq!(closed_job["failure"]["code"], json!("creator_playtest_city_closed"));
        let live_job = jobs.iter().find(|item| item["subject"]["runId"] == "run-live").unwrap();
        assert_eq!(live_job["status"], json!("running"));
        std::fs::remove_dir_all(home).unwrap();
    }

    /// MCP 成功信封是 {ok:true, data:{runId}}。只读顶层 runId 时，start 已经
    /// 成功也不会出现在 job_list。同一条 run 再记一次仍然只有一行。
    #[test]
    fn playtest_job_reads_the_mcp_success_envelope_once() {
        let home = temp_home();
        let envelope = json!({"ok":true,"data":{"runId":"playtest-envelope","releaseId":"release-9","status":"pending"}});
        register_playtest_job(&home, &envelope);
        register_playtest_job(&home, &envelope);
        register_playtest_job(&home, &json!({"ok":false,"data":{"runId":"playtest-ignored","releaseId":"release-9"}}));
        register_playtest_job(&home, &json!({"ok":true,"data":{"releaseId":"release-9"}}));
        let list = job_list(&home, &json!({"sessionId":"csession-any"})).unwrap();
        let jobs = list["data"]["jobs"].as_array().unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0]["kind"], json!("playtest"));
        assert_eq!(jobs[0]["subject"]["runId"], json!("playtest-envelope"));
        assert_eq!(jobs[0]["subject"]["releaseId"], json!("release-9"));
        assert_eq!(jobs[0]["status"], json!("running"));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn world_apply_jobs_resolve_through_the_host_view_status() {
        let home = temp_home();
        // 宿主无 view_status 面（测试环境）时，world-apply 作业如实停在 running，
        // 不假装完成；stub 一个可解析状态面来验证 ready 迁移。
        register_world_apply_job(&home, Some("city-e2e"), Some(3));
        let jobs_before = session_jobs(&home, "csession-any").unwrap();
        assert_eq!(jobs_before.len(), 1);
        assert_eq!(jobs_before[0]["status"], json!("running"));
        let _ = std::fs::remove_dir_all(home);
    }

    fn prepare_artifact(home: &Path, project_id: &str, revision: u64) {
        let db = rusqlite::Connection::open(home.join("state/creator/projects.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE creator_projects(project_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, document_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL);").unwrap();
        db.execute("INSERT INTO creator_projects(project_id,revision,document_json,created_at_ms,updated_at_ms) VALUES(?1,?2,'{}',1,1)", rusqlite::params![project_id,revision]).unwrap();
    }

    fn studio_goal(session_id: &str, operation_id: &str) -> Value {
        json!({"sessionId":session_id,"goal":"Validate the current City game","humanRequest":"Review the saved game without executing an agent",
            "artifact":{"kind":"creator-project","projectId":"project-1","expectedRevision":3},
            "acceptanceCriteria":[{"criterionId":"manual-review","description":"A human reviews the result","requiredEvidenceKind":"human-note"}],"operationId":operation_id})
    }
    fn studio_plan(task_id: &str, revision: u64, operation_id: &str) -> Value {
        json!({"taskId":task_id,"expectedPlanRevision":revision,"expectedArtifactRevision":3,"operationId":operation_id,
            "steps":[{"stepId":"review-city","title":"Review in City","kind":"validation"}]})
    }
    fn studio_evidence(task_id: &str, operation_id: &str, trust: &str) -> Value {
        json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"criterionId":"manual-review","kind":"human-note",
            "trustLevel":trust,"summary":"Human reviewed the current saved revision","stepId":"review-city","operationId":operation_id})
    }

    #[test]
    fn studio_plan_accepts_ui_ordinals_and_rejects_mismatches() {
        let mut payload = json!({"steps":[
            {"stepId":"review-goal","ordinal":0,"title":"Review the goal","kind":"analysis"},
            {"stepId":"validate-city","ordinal":1,"title":"Validate the City","kind":"validation"}
        ]});
        let steps = task_steps(&payload).unwrap();
        assert_eq!(steps[0]["ordinal"], 0);
        assert_eq!(steps[1]["ordinal"], 1);
        payload["steps"][1]["ordinal"] = json!(0);
        assert_eq!(task_steps(&payload).unwrap_err().code, "invalid_argument");
    }

    #[test]
    fn session_payload_lists_bounded_studio_task_history() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        prepare_artifact(&home, "project-1", 3);
        let session_id = session["data"]["sessionId"].as_str().unwrap().to_owned();
        let other = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1","createNew":true})).unwrap();
        let other_id = other["data"]["sessionId"].as_str().unwrap().to_owned();
        let mut task_ids = Vec::new();
        for index in 0..3 {
            let created = task_dispatch(&home, "creator.task.create", &studio_goal(&session_id, &format!("history-goal-{index}")), None).unwrap();
            task_ids.push(created["taskId"].as_str().unwrap().to_owned());
        }
        task_dispatch(&home, "creator.task.create", &studio_goal(&other_id, "history-goal-other"), None).unwrap();
        // 同毫秒创建的任务以 job_id 决胜（随机 id，不可依赖）：直接改 updated_at_ms 固定排序。
        {
            let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
            for (offset, task_id) in task_ids.iter().enumerate() {
                db.execute("UPDATE creator_jobs SET updated_at_ms=?1 WHERE job_id=?2",
                    rusqlite::params![1_000 + offset as i64, task_id]).unwrap();
            }
        }
        let status = session_status(&home, &json!({"sessionId":&session_id})).unwrap();
        let tasks = status["data"]["tasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 3);
        // newest-first：最后创建的任务排最前。
        assert_eq!(tasks[0]["taskId"], json!(task_ids[2]));
        assert_eq!(tasks[0]["phase"], json!("planning"));
        assert_eq!(tasks[0]["humanRequest"], json!("Review the saved game without executing an agent"));
        assert_eq!(tasks[0]["artifactKind"], json!("creator-project"));
        assert_eq!(tasks[0]["expectedRevision"], json!(3));
        assert_eq!(tasks[0]["updatedAtMs"], json!(1_002));
        assert_eq!(status["data"]["tasksTruncated"], json!(false));
        // 另一会话的任务不串线。
        let other_status = session_status(&home, &json!({"sessionId":&other_id})).unwrap();
        assert_eq!(other_status["data"]["tasks"].as_array().unwrap().len(), 1);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn session_payload_truncates_task_history_at_thirty() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        prepare_artifact(&home, "project-1", 3);
        let session_id = session["data"]["sessionId"].as_str().unwrap().to_owned();
        for index in 0..32 {
            task_dispatch(&home, "creator.task.create", &studio_goal(&session_id, &format!("bulk-goal-{index}")), None).unwrap();
        }
        let status = session_status(&home, &json!({"sessionId":&session_id})).unwrap();
        let tasks = status["data"]["tasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 30);
        assert_eq!(status["data"]["tasksTruncated"], json!(true));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn stale_executing_task_lazily_finalizes_executor_lost() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        prepare_artifact(&home, "project-1", 3);
        let session_id = session["data"]["sessionId"].as_str().unwrap().to_owned();
        let created = task_dispatch(&home, "creator.task.create", &studio_goal(&session_id, "lost-goal"), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap().to_owned();
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(&task_id, 1, "lost-plan"), None).unwrap();
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"lost-approve"}), None).unwrap();
        // 手工构造「宿主重启」现场：executing + 执行器 progress + 过期心跳。
        {
            let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
            let now = now_ms();
            db.execute("UPDATE creator_jobs SET status='executing',progress_json=?2,updated_at_ms=?3 WHERE job_id=?1",
                rusqlite::params![task_id, json!({"execution":{"operationId":"lost-execute","executor":"codex-cli","status":"executing"}}).to_string(), now]).unwrap();
            db.execute("UPDATE creator_studio_tasks SET phase='executing',updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id, now]).unwrap();
            db.execute("INSERT INTO creator_agent_connections(agent_id,session_id,executor,transport,last_seen_ms,state,capabilities_json,last_stable_error,created_at_ms,updated_at_ms)
                VALUES(?1,?2,'codex-cli','mcp-stdio',?3,'busy','[]',NULL,?4,?4)",
                rusqlite::params![format!("codex-cli:{task_id}"), session_id, now - 60_000, now]).unwrap();
        }
        let recovered = task_dispatch(&home, "creator.task.status", &json!({"taskId":&task_id}), None).unwrap();
        assert_eq!(recovered["phase"], "failed");
        {
            let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
            let failure_json: String = db.query_row("SELECT failure_json FROM creator_jobs WHERE job_id=?1", [&task_id], |row| row.get(0)).unwrap();
            assert!(failure_json.contains("executor_lost"), "failure_json={failure_json}");
            let failures: i64 = db.query_row("SELECT COUNT(*) FROM creator_task_events WHERE task_id=?1 AND kind='failure'", [&task_id], |row| row.get(0)).unwrap();
            assert_eq!(failures, 1);
            let state: String = db.query_row("SELECT state FROM creator_agent_connections WHERE agent_id=?1", [format!("codex-cli:{task_id}")], |row| row.get(0)).unwrap();
            assert_eq!(state, "offline");
        }
        // 会话历史带上失败码：时间线据此给出原因，而不是只有一个「失败」徽标。
        let status = session_status(&home, &json!({"sessionId":&session_id})).unwrap();
        let entry = status["data"]["tasks"].as_array().unwrap().iter().find(|task| task["taskId"] == json!(task_id)).unwrap().clone();
        assert_eq!(entry["phase"], json!("failed"));
        assert_eq!(entry["failureCode"], json!("executor_lost"));
        // 幂等：重复读取不追加 failure 事件。
        let _ = task_dispatch(&home, "creator.task.status", &json!({"taskId":&task_id}), None).unwrap();
        {
            let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
            let failures: i64 = db.query_row("SELECT COUNT(*) FROM creator_task_events WHERE task_id=?1 AND kind='failure'", [&task_id], |row| row.get(0)).unwrap();
            assert_eq!(failures, 1);
        }
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn fresh_heartbeat_and_in_process_execution_keep_executing() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        prepare_artifact(&home, "project-1", 3);
        let session_id = session["data"]["sessionId"].as_str().unwrap().to_owned();
        let created = task_dispatch(&home, "creator.task.create", &studio_goal(&session_id, "alive-goal"), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap().to_owned();
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(&task_id, 1, "alive-plan"), None).unwrap();
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"alive-approve"}), None).unwrap();
        {
            let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
            let now = now_ms();
            db.execute("UPDATE creator_jobs SET status='executing',progress_json=?2,updated_at_ms=?3 WHERE job_id=?1",
                rusqlite::params![task_id, json!({"execution":{"operationId":"alive-execute","executor":"codex-cli","status":"executing"}}).to_string(), now]).unwrap();
            db.execute("UPDATE creator_studio_tasks SET phase='executing',updated_at_ms=?2 WHERE task_id=?1", rusqlite::params![task_id, now]).unwrap();
            // 新鲜心跳（5s 前一跳）＝本进程执行线程还活着。
            db.execute("INSERT INTO creator_agent_connections(agent_id,session_id,executor,transport,last_seen_ms,state,capabilities_json,last_stable_error,created_at_ms,updated_at_ms)
                VALUES(?1,?2,'codex-cli','mcp-stdio',?3,'busy','[]',NULL,?4,?4)",
                rusqlite::params![format!("codex-cli:{task_id}"), session_id, now - 5_000, now]).unwrap();
        }
        let status = task_dispatch(&home, "creator.task.status", &json!({"taskId":&task_id}), None).unwrap();
        assert_eq!(status["phase"], "executing");
        // 进程内活跃执行登记优先于过期心跳：即便心跳缺失也不收尾（防多进程误判）。
        {
            let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
            let now = now_ms();
            db.execute("UPDATE creator_agent_connections SET last_seen_ms=?2 WHERE agent_id=?1",
                rusqlite::params![format!("codex-cli:{task_id}"), now - 60_000]).unwrap();
        }
        execution_cancellations().lock().unwrap_or_else(|error| error.into_inner())
            .insert(task_id.clone(), Arc::new(std::sync::atomic::AtomicBool::new(false)));
        let status = task_dispatch(&home, "creator.task.status", &json!({"taskId":&task_id}), None).unwrap();
        assert_eq!(status["phase"], "executing");
        execution_cancellations().lock().unwrap_or_else(|error| error.into_inner()).remove(&task_id);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn studio_task_recovers_goal_plan_evidence_and_enforces_cas() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home, "project-1", 3);
        let created = task_dispatch(&home, "creator.task.create", &studio_goal(session_id, "goal-create"), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        let replay = task_dispatch(&home, "creator.task.create", &studio_goal(session_id, "goal-create"), None).unwrap();
        assert_eq!(replay["taskId"], task_id);
        assert_eq!(created["phase"], "planning");
        assert_eq!(created["artifact"]["expectedRevision"], 3);
        let submitted = task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 1, "plan-submit"), None).unwrap();
        assert_eq!(submitted["phase"], "awaiting-plan-approval");
        assert_eq!(submitted["steps"].as_array().unwrap().len(), 1);
        assert_eq!(task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":2,"expectedArtifactRevision":3,"operationId":"plan-approve-stale"}), None).unwrap_err().code, "plan_revision_conflict");
        let approved = task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"plan-approve"}), None).unwrap();
        assert_eq!(approved["phase"], "ready");
        assert_eq!(task_dispatch(&home, "creator.task.review.accept", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"reviewerNote":"Looks complete","operationId":"review-early"}), None).unwrap_err().code, "creator_task_invalid_transition");
        assert_eq!(task_dispatch(&home, "creator.task.evidence.append", &studio_evidence(task_id, "evidence-host", "host-verified"), None).unwrap_err().code, "invalid_argument");
        let evidence = task_dispatch(&home, "creator.task.evidence.append", &studio_evidence(task_id, "evidence-manual", "creator-declared"), None).unwrap();
        assert_eq!(evidence["phase"], "awaiting-review");
        assert_eq!(evidence["lastEvidenceId"], evidence["evidence"][0]["evidenceId"]);
        assert_eq!(task_dispatch(&home, "creator.task.review.accept", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":4,"reviewerNote":"Wrong artifact","operationId":"review-stale"}), None).unwrap_err().code, "revision_conflict");
        let accepted = task_dispatch(&home, "creator.task.review.accept", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"reviewerNote":"Accepted manually","operationId":"review-accept"}), None).unwrap();
        assert_eq!(accepted["phase"], "accepted");
        drop(open_db(&sessions_db(&home).unwrap(), false).unwrap());
        let recovered = task_dispatch(&home, "creator.task.status", &json!({"taskId":task_id}), None).unwrap();
        assert_eq!(recovered["phase"], "accepted");
        assert_eq!(recovered["goalRevision"], 2);
        assert_eq!(recovered["evidence"].as_array().unwrap().len(), 1);
        assert_eq!(recovered["evidence"][0]["trustLevel"], "creator-declared");
        assert_eq!(task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 2, "plan-after-accepted"), None).unwrap_err().code, "creator_task_invalid_transition");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn task_confirm_requires_preview_and_recovers_a_pending_commit() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home, "project-1", 3);
        let created = task_dispatch(&home, "creator.task.create", &studio_goal_with_preview(session_id, "goal-confirm"), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 1, "confirm-plan-submit"), None).unwrap();
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"confirm-plan-approve"}), None).unwrap();
        let execute = json!({"taskId":task_id,"expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"confirm-execute","executor":"acp:fixture"});
        let executor = super::super::creator_agent_executor::tests::FakeExecutor::success();
        task_execute_with_executor(&home, &execute, &executor).unwrap();
        let mut confirm = json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"previewId":"other-preview","operationId":"confirm-op"});
        assert_eq!(confirm_task_save(&home, &confirm, |_| panic!("mismatched preview")).unwrap_err().code, "creator_task_preview_mismatch");
        confirm["previewId"] = json!("preview-fake");
        for code in ["city_scene_candidate_expired", "city_scene_candidate_stale", "city_scene_receipt_invalid"] {
            assert_eq!(confirm_task_save(&home, &confirm, |_| Err(code)).unwrap_err().code, code);
            let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
            let pending: i64 = db.query_row("SELECT COUNT(*) FROM creator_studio_task_confirm_intents WHERE task_id=?1 AND state='pending'",
                [task_id], |row| row.get(0)).unwrap();
            assert_eq!(pending, 0, "{code} must not lock the task");
        }
        let interrupted = confirm_task_save(&home, &confirm, |_| {
            let cancel = json!({"taskId":task_id,"operationId":"cancel-during-confirm"});
            assert_eq!(task_cancel(&home, &cancel).unwrap_err().code, "creator_task_confirmation_pending");
            Err("creator_store_unavailable")
        }).unwrap_err();
        assert_eq!(interrupted.code, "creator_store_unavailable");
        assert_eq!(task_payload(&home, task_id).unwrap()["phase"], "awaiting-review");
        let finished = confirm_task_save(&home, &confirm, |context| {
            assert_eq!(context["artifact"]["projectId"], "project-1");
            assert_eq!(context["preview"]["previewId"], "preview-fake");
            Ok(4)
        }).unwrap();
        assert_eq!(finished["phase"], "accepted");
        assert_eq!(finished["confirm"]["committedRevision"], 4);
        assert_eq!(finished["confirm"]["recoveredFromReceipt"], true);
        let replay = confirm_task_save(&home, &confirm, |_| panic!("receipt should skip the commit")).unwrap();
        assert_eq!(replay["confirm"], finished["confirm"]);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn task_confirmation_uses_the_selected_candidate_render_receipt() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home, "project-1", 3);
        let created = task_dispatch(&home, "creator.task.create", &studio_goal_with_preview(session_id, "goal-render-match"), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 1, "render-plan-submit"), None).unwrap();
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"render-plan-approve"}), None).unwrap();
        task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"render-execute","executor":"acp:fixture"}),
            &super::super::creator_agent_executor::tests::FakeExecutor::success()).unwrap();
        let candidate = json!({"cityId":"city-1","candidateId":"candidate-b","candidateRevision":2,"baseRevision":3,"sceneDigest":"sha256:b"});
        let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
        let preview = json!({"previewId":"preview-fake","baseRevision":3,"candidateRef":candidate});
        db.execute("UPDATE creator_studio_task_evidence SET data_json=?2 WHERE task_id=?1 AND kind='preview'", rusqlite::params![task_id,preview.to_string()]).unwrap();
        for (id, candidate_id, time) in [("render-b", "candidate-b", 1), ("render-c", "candidate-c", 2)] {
            let receipt = json!({"cityId":"city-1","candidateId":candidate_id,"candidateRevision":2,"baseRevision":3,"sceneDigest":"sha256:b","previewId":"preview-fake"});
            db.execute("INSERT INTO creator_studio_task_evidence(evidence_id,task_id,plan_revision,criterion_id,kind,trust_level,summary,data_json,created_at_ms) VALUES(?1,?2,1,'render','render','host-observed','render',?3,?4)",
                rusqlite::params![id,task_id,receipt.to_string(),time]).unwrap();
        }
        drop(db);
        let confirm = json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"previewId":"preview-fake","operationId":"render-confirm"});
        let result = confirm_task_save(&home, &confirm, |context| {
            assert_eq!(context["renderReceipt"]["candidateId"], "candidate-b");
            Ok(4)
        }).unwrap();
        assert_eq!(result["phase"], "accepted");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn studio_task_cancel_revise_reject_and_old_job_wait_remain_compatible() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home, "project-1", 3);
        let created = task_dispatch(&home, "creator.task.create", &studio_goal(session_id, "goal-cancel-create"), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 1, "plan-cancel-submit"), None).unwrap();
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"plan-cancel-approve"}), None).unwrap();
        let waiting = job_wait(&home, &json!({"jobId":task_id,"timeoutMs":100})).unwrap();
        assert_eq!(waiting["data"]["waitTimedOut"], true);
        assert_eq!(waiting["data"]["job"]["phase"], "ready");
        let cancelled = job_cancel(&home, &json!({"jobId":task_id})).unwrap();
        assert_eq!(cancelled["phase"], "cancelled");
        assert_eq!(cancelled["phase"], "cancelled");
        let revised = task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 2, "plan-revise"), None).unwrap();
        assert_eq!(revised["phase"], "awaiting-plan-approval");
        assert_eq!(revised["planRevision"], 2);
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":2,"expectedArtifactRevision":3,"operationId":"plan-revise-approve"}), None).unwrap();
        task_dispatch(&home, "creator.task.evidence.append", &studio_evidence(task_id, "evidence-reject", "creator-declared"), None).unwrap_err();
        let mut evidence = studio_evidence(task_id, "evidence-reject", "creator-declared");
        evidence["planRevision"] = json!(2);
        task_dispatch(&home, "creator.task.evidence.append", &evidence, None).unwrap();
        let rejected = task_dispatch(&home, "creator.task.review.reject", &json!({"taskId":task_id,"planRevision":2,"expectedArtifactRevision":3,"reason":"Needs another pass","operationId":"review-reject"}), None).unwrap();
        assert_eq!(rejected["phase"], "rejected");
        assert_eq!(rejected["failure"]["code"], "human_rejected");
        let jobs = session_jobs(&home, session_id).unwrap();
        assert!(jobs.iter().any(|job| job["kind"] == "studio-task" && job["status"] == "rejected"));
        std::fs::remove_dir_all(home).unwrap();
    }

    fn studio_goal_with_preview(session_id: &str, operation_id: &str) -> Value {
        let mut goal = studio_goal(session_id, operation_id);
        goal["acceptanceCriteria"] = json!([
            {"criterionId":"agent-preview","description":"Host generated Preview required","requiredEvidenceKind":"preview"},
            {"criterionId":"manual-review","description":"A human reviews the result","requiredEvidenceKind":"human-note"}
        ]);
        goal
    }

    #[test]
    fn pull_mode_claim_is_exclusive_and_idempotent() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home, "project-1", 3);
        let created = task_dispatch(&home, "creator.task.create", &studio_goal_with_preview(session_id, "pull-goal"), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 1, "pull-plan"), None).unwrap();
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"pull-approve"}), None).unwrap();
        // 认领前 list_open 必须能看到该任务
        let open = task_dispatch(&home, "creator.task.list_open", &json!({}), None).unwrap();
        assert!(open["tasks"].as_array().unwrap().iter().any(|task| task["taskId"] == task_id));
        // 无 agent-preview 判据的任务不可认领
        let plain = task_dispatch(&home, "creator.task.create", &studio_goal(session_id, "pull-goal-plain"), None).unwrap();
        let plain_id = plain["taskId"].as_str().unwrap();
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(plain_id, 1, "pull-plan-plain"), None).unwrap();
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":plain_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"pull-approve-plain"}), None).unwrap();
        assert_eq!(task_dispatch(&home, "creator.task.claim", &json!({"taskId":plain_id,"agentId":"agent-a","expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"pull-claim-plain"}), None).unwrap_err().code, "creator_task_acceptance_missing");
        let claimed = task_dispatch(&home, "creator.task.claim", &json!({"taskId":task_id,"agentId":"agent-a","expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"pull-claim-a"}), None).unwrap();
        assert_eq!(claimed["phase"], "executing");
        assert_eq!(claimed["claimant"], "agent-a");
        // 第二个 Agent 认领被拒；同一 Agent 幂等
        assert_eq!(task_dispatch(&home, "creator.task.claim", &json!({"taskId":task_id,"agentId":"agent-b","expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"pull-claim-b"}), None).unwrap_err().code, "creator_task_already_claimed");
        let reclaimed = task_dispatch(&home, "creator.task.claim", &json!({"taskId":task_id,"agentId":"agent-a","expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"pull-claim-a2"}), None).unwrap();
        assert_eq!(reclaimed["phase"], "executing");
        // 非认领者提交被拒；认领者提交时宿主不在场 → 诚实 plugin_unavailable
        assert_eq!(task_dispatch(&home, "creator.task.submit_result", &json!({"taskId":task_id,"agentId":"agent-b","planRevision":1,"expectedArtifactRevision":3,"summary":"x","previewId":"preview-1","operationId":"pull-submit-b"}), None).unwrap_err().code, "creator_task_claim_mismatch");
        assert_eq!(task_dispatch(&home, "creator.task.submit_result", &json!({"taskId":task_id,"agentId":"agent-a","planRevision":1,"expectedArtifactRevision":3,"summary":"x","previewId":"preview-1","operationId":"pull-submit-a"}), None).unwrap_err().code, "plugin_unavailable");
        // list_open 不再包含 executing 任务
        let open_after = task_dispatch(&home, "creator.task.list_open", &json!({}), None).unwrap();
        assert!(!open_after["tasks"].as_array().unwrap().iter().any(|task| task["taskId"] == task_id));
    }

    #[test]
    fn studio_task_execute_returns_real_preview_and_awaits_human_acceptance() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home, "project-1", 3);
        let created = task_dispatch(&home, "creator.task.create", &studio_goal_with_preview(session_id, "execute-goal"), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 1, "execute-plan"), None).unwrap();
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"execute-approve"}), None).unwrap();
        let executor = crate::mcp::creator_agent_executor::tests::FakeExecutor::success();
        let executed = task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"execute-run"}), &executor).unwrap();
        assert_eq!(executed["phase"], "awaiting-review");
        assert_eq!(executed["proposedChangeSetId"], "preview-fake");
        assert_eq!(executed["execution"]["status"], "awaiting-review");
        assert_eq!(executed["evidence"].as_array().unwrap().len(), 1);
        assert_eq!(executed["evidence"][0]["trustLevel"], "host-observed");
        let events = events_subscribe(&home,&json!({"taskId":task_id,"limit":100})).unwrap();
        let kinds: Vec<&str> = events["events"].as_array().unwrap().iter().filter_map(|event| event["kind"].as_str()).collect();
        assert!(kinds.contains(&"progress") && kinds.contains(&"preview") && kinds.contains(&"evidence"),"kinds={kinds:?}");
        let serialized = serde_json::to_string(&events).unwrap();
        assert!(!serialized.contains("Review the saved game without executing an agent"));
        assert!(!serialized.contains(home.to_string_lossy().as_ref()));
        let replay = task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"execute-run"}), &executor).unwrap();
        assert_eq!(replay["evidence"].as_array().unwrap().len(), 1);
        assert_eq!(task_dispatch(&home, "creator.task.review.accept", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"reviewerNote":"Accept","operationId":"execute-accept-early"}), None).unwrap_err().code, "creator_task_evidence_required");
        task_dispatch(&home, "creator.task.evidence.append", &studio_evidence(task_id, "execute-manual", "creator-declared"), None).unwrap();
        let accepted = task_dispatch(&home, "creator.task.review.accept", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"reviewerNote":"Accept after preview","operationId":"execute-accept"}), None).unwrap();
        assert_eq!(accepted["phase"], "accepted");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// COMM-02.1 测试执行器：模拟「creator MCP server 侧」在执行期间把交付工具
    /// 结果写成宿主证据——这正是真实链路里 dispatch_with_grant 做的事。没有
    /// grant 就如实报错（tool-driven 模式下请求必带 token）。
    struct ToolEvidenceSeedingExecutor { ok: bool }
    impl super::super::creator_agent_executor::CreatorAgentExecutor for ToolEvidenceSeedingExecutor {
        fn execute(&self, request: super::super::creator_agent_executor::AgentExecutionRequest,
            _cancelled: &std::sync::atomic::AtomicBool) -> Result<super::super::creator_agent_executor::AgentExecutionSuccess, ToolError> {
            let token = request.tool_grant.as_deref()
                .ok_or_else(|| ToolError::new("preview_required", "test executor requires a grant token"))?;
            let grant = crate::mcp::creator_task_grants::load(&request.data_home, token, super::now_ms())
                .unwrap().expect("grant must load inside the execution window");
            let result = if self.ok {
                Ok(json!({"ok":true,"data":{"previewId":"preview-tool","baseRevision":request.artifact["expectedRevision"]}}))
            } else {
                Err(ToolError::new("creator_preview_invalid", "seeded failure"))
            };
            crate::mcp::creator_task_grants::record_outcome(&request.data_home, &grant, "creator_scene_preview", &result).unwrap();
            Ok(super::super::creator_agent_executor::AgentExecutionSuccess {
                summary: "tool-driven turn finished".into(), preview: Value::Null })
        }
    }

    fn tool_driven_task_ready(home: &Path, session_id: &str, operation_prefix: &str) -> String {
        prepare_artifact(home, "project-1", 3);
        let created = task_dispatch(home, "creator.task.create", &studio_goal_with_preview(session_id, &format!("{operation_prefix}-goal")), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap().to_owned();
        task_dispatch(home, "creator.task.plan.submit", &studio_plan(&task_id, 1, &format!("{operation_prefix}-plan")), None).unwrap();
        task_dispatch(home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":format!("{operation_prefix}-approve")}), None).unwrap();
        task_id
    }

    #[test]
    fn tool_driven_execution_verifies_outcome_from_this_rounds_tool_evidence() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        let task_id = tool_driven_task_ready(&home, session_id, "td-ok");
        let executor = ToolEvidenceSeedingExecutor { ok: true };
        let executed = task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":1,
            "expectedArtifactRevision":3,"operationId":"td-ok-run","executionMode":"tool-driven","executor":"acp"}), &executor).unwrap();
        // 结论来自本轮 grant 的工具证据：awaiting-review + Host Preview 证据。
        assert_eq!(executed["phase"], "awaiting-review");
        assert_eq!(executed["proposedChangeSetId"], "preview-tool");
        // 两条证据：本轮 tool-call 记录 + Host Preview 证据（全部 host-observed）。
        assert_eq!(executed["evidence"].as_array().unwrap().len(), 2);
        let kinds: Vec<&str> = executed["evidence"].as_array().unwrap().iter().map(|item| item["kind"].as_str().unwrap()).collect();
        assert!(kinds.contains(&"tool-call") && kinds.contains(&"preview"), "kinds={kinds:?}");
        assert!(executed["evidence"].as_array().unwrap().iter().all(|item| item["trustLevel"] == "host-observed"));
        // 回合结束：grant 已吊销，迟到的工具调用一律拒绝。
        // 吊销断言：本任务的 grant 全部 revoked（用真实 token 查不到，负样本查得到 None）。
        let grant_row: i64 = {
            let db = super::open_db(&super::sessions_db(&home).unwrap(), false).unwrap();
            db.query_row("SELECT revoked FROM creator_task_tool_grants WHERE task_id=?1", [task_id.as_str()], |row| row.get(0)).unwrap()
        };
        assert_eq!(grant_row, 1, "grant must be revoked after the round");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn tool_driven_execution_fails_closed_without_qualifying_evidence() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        let task_id = tool_driven_task_ready(&home, session_id, "td-noev");
        // 执行器成功返回但零工具证据：Agent 的「成功」不是完成依据。
        let error = task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":1,
            "expectedArtifactRevision":3,"operationId":"td-noev-run","executionMode":"tool-driven","executor":"acp"}), &crate::mcp::creator_agent_executor::tests::FakeExecutor::success()).unwrap_err();
        assert_eq!(error.code, "preview_required");
        let status = task_dispatch(&home, "creator.task.status", &json!({"taskId":task_id}), None).unwrap();
        assert_eq!(status["phase"], "failed");
        let events = events_subscribe(&home,&json!({"taskId":task_id,"limit":50})).unwrap();
        let serialized = serde_json::to_string(&events).unwrap();
        assert!(serialized.contains("preview_required"), "失败事件必须可复核：{serialized}");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn tool_driven_execution_rejects_unsupported_combinations() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        let task_id = tool_driven_task_ready(&home, session_id, "td-gate");
        // 默认执行器是 codex：tool-driven 只支持 ACP——如实拒绝，不静默降级成 proposal。
        let error = task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":1,
            "expectedArtifactRevision":3,"operationId":"td-gate-run","executionMode":"tool-driven"}), &crate::mcp::creator_agent_executor::tests::FakeExecutor::success()).unwrap_err();
        assert_eq!(error.code, "creator_task_execution_mode_unsupported");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn studio_task_execute_honors_revision_and_failure_modes() {
        let home = temp_home();
        let session = session_open(&home, &json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home, "project-1", 3);
        let created = task_dispatch(&home, "creator.task.create", &studio_goal_with_preview(session_id, "execute-goal-failure"), None).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 1, "execute-plan-failure"), None).unwrap();
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"execute-approve-failure"}), None).unwrap();
        let executor = crate::mcp::creator_agent_executor::tests::FakeExecutor::success();
        assert_eq!(task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":1,"expectedArtifactRevision":4,"operationId":"execute-stale"}), &executor).unwrap_err().code, "revision_conflict");
        let timeout = crate::mcp::creator_agent_executor::tests::FakeExecutor::failure("codex_timeout");
        let error = task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"execute-timeout"}), &timeout).unwrap_err();
        assert_eq!(error.code, "codex_timeout");
        let failed = task_dispatch(&home, "creator.task.status", &json!({"taskId":task_id}), None).unwrap();
        assert_eq!(failed["phase"], "failed");
        assert_eq!(failed["failure"]["code"], "codex_timeout");
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 2, "execute-revise-failure"), None).unwrap();
        assert!(job_payload(&home, task_id).unwrap()["failure"].is_null());
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":2,"expectedArtifactRevision":3,"operationId":"execute-approve-retry"}), None).unwrap();
        let cancelled = crate::mcp::creator_agent_executor::tests::FakeExecutor::failure("codex_cancelled");
        assert_eq!(task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":2,"expectedArtifactRevision":3,"operationId":"execute-cancelled"}), &cancelled).unwrap_err().code, "codex_cancelled");
        assert_eq!(task_payload(&home, task_id).unwrap()["phase"], "cancelled");
        assert_eq!(job_payload(&home, task_id).unwrap()["status"], "cancelled");
        task_dispatch(&home, "creator.task.plan.submit", &studio_plan(task_id, 3, "execute-revise-preview"), None).unwrap();
        let revised_job = job_payload(&home, task_id).unwrap();
        assert_eq!(revised_job["cancelRequested"], false);
        assert!(revised_job["failure"].is_null());
        task_dispatch(&home, "creator.task.plan.approve", &json!({"taskId":task_id,"planRevision":3,"expectedArtifactRevision":3,"operationId":"execute-approve-preview"}), None).unwrap();
        let missing = crate::mcp::creator_agent_executor::tests::FakeExecutor::failure("preview_required");
        assert_eq!(task_execute_with_executor(&home, &json!({"taskId":task_id,"expectedPlanRevision":3,"expectedArtifactRevision":3,"operationId":"execute-missing-preview"}), &missing).unwrap_err().code, "preview_required");
        assert_eq!(task_dispatch(&home, "creator.task.status", &json!({"taskId":task_id}), None).unwrap()["phase"], "failed");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn connections_expire_independently_and_disconnect_without_touching_tasks() {
        let home = temp_home();
        let first = session_open(&home,&json!({"agentId":"agent-a","executor":"acp","transport":"acp-stdio","capabilities":["task.pull"]})).unwrap();
        let second = session_open(&home,&json!({"agentId":"agent-b","projectId":"project-1"})).unwrap();
        let first_id = first["data"]["sessionId"].as_str().unwrap();
        let second_id = second["data"]["sessionId"].as_str().unwrap();
        connection_heartbeat(&home,&json!({"agentId":"agent-a","sessionId":first_id,"state":"busy","lastStableError":"acp_timeout"}),false).unwrap();
        let status = connection_status(&home,&json!({})).unwrap();
        assert_eq!(status["connections"].as_array().unwrap().len(),2);
        assert!(status["connections"].as_array().unwrap().iter().all(|connection| connection["state"] != "offline"));
        let db = open_db(&sessions_db(&home).unwrap(),false).unwrap();
        db.execute("UPDATE creator_agent_connections SET last_seen_ms=1 WHERE agent_id='agent-a'",[]).unwrap();
        drop(db);
        let status = connection_status(&home,&json!({})).unwrap();
        let a = status["connections"].as_array().unwrap().iter().find(|connection| connection["agentId"] == "agent-a").unwrap();
        let b = status["connections"].as_array().unwrap().iter().find(|connection| connection["agentId"] == "agent-b").unwrap();
        assert_eq!(a["state"],"offline");
        assert_eq!(a["lastStableError"],"acp_timeout");
        assert_eq!(b["state"],"online");
        connection_heartbeat(&home,&json!({"agentId":"agent-b","sessionId":second_id}),true).unwrap();
        assert_eq!(connection_status(&home,&json!({"agentId":"agent-b"})).unwrap()["connections"][0]["state"],"offline");
        assert_eq!(connection_heartbeat(&home,&json!({"agentId":"agent-b","sessionId":first_id}),false).unwrap_err().code,"permission_denied");
        assert_eq!(connection_heartbeat(&home,&json!({"agentId":"agent-a","sessionId":first_id,"capabilities":["bad capability"]}),false).unwrap_err().code,"invalid_argument");
        assert_eq!(connection_heartbeat(&home,&json!({"agentId":"agent-a","sessionId":first_id,"lastStableError":"sk-live-secret-token"}),false).unwrap_err().code,"invalid_argument");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn event_cursor_resumes_in_order_without_duplicates_or_cross_task_cursors() {
        let home = temp_home();
        let session = session_open(&home,&json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home,"project-1",3);
        let created = task_create(&home,&studio_goal(session_id,"events-create")).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_plan_submit(&home,&studio_plan(task_id,1,"events-plan")).unwrap();
        task_plan_approve(&home,&json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"events-approve"})).unwrap();
        let first = events_subscribe(&home,&json!({"taskId":task_id,"limit":2})).unwrap();
        assert_eq!(first["events"].as_array().unwrap().len(),2);
        assert_eq!(first["hasMore"],true);
        assert_eq!(first["events"][0]["seq"],1);
        assert_eq!(first["events"][1]["seq"],2);
        let cursor = first["nextAfterEventId"].as_u64().unwrap();
        let second = events_subscribe(&home,&json!({"taskId":task_id,"afterEventId":cursor,"limit":2})).unwrap();
        assert_eq!(second["events"].as_array().unwrap().len(),1);
        assert_eq!(second["events"][0]["seq"],3);
        assert_eq!(second["events"][0]["kind"],"plan");
        assert_ne!(second["events"][0]["eventId"],json!(cursor));
        drop(open_db(&sessions_db(&home).unwrap(),false).unwrap());
        let recovered = events_subscribe(&home,&json!({"taskId":task_id,"afterEventId":second["nextAfterEventId"],"timeoutMs":0})).unwrap();
        assert_eq!(recovered["events"].as_array().unwrap().len(),0);
        assert_eq!(recovered["waitTimedOut"],false);
        let other = task_create(&home,&studio_goal(session_id,"events-other")).unwrap();
        let other_id = other["taskId"].as_str().unwrap();
        let foreign = events_subscribe(&home,&json!({"taskId":other_id,"limit":1})).unwrap()["events"][0]["eventId"].as_u64().unwrap();
        assert_eq!(events_subscribe(&home,&json!({"taskId":task_id,"afterEventId":foreign})).unwrap_err().code,"invalid_argument");
        assert_eq!(events_subscribe(&home,&json!({"taskId":task_id,"limit":0})).unwrap_err().code,"invalid_argument");
        assert_eq!(events_subscribe(&home,&json!({"taskId":task_id,"timeoutMs":30001})).unwrap_err().code,"invalid_argument");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn event_long_poll_wakes_on_commit_and_survives_restart_cursor() {
        let home = temp_home();
        let session = session_open(&home,&json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home,"project-1",3);
        let created = task_create(&home,&studio_goal(session_id,"wake-create")).unwrap();
        let task_id = created["taskId"].as_str().unwrap().to_owned();
        let accepted = events_subscribe(&home,&json!({"taskId":task_id,"limit":1})).unwrap()["events"][0]["eventId"].as_u64().unwrap();
        let wait_home = home.clone();
        let wait_task = task_id.clone();
        let started = std::time::Instant::now();
        let waiting = std::thread::spawn(move || events_subscribe(&wait_home,&json!({"taskId":wait_task,"afterEventId":accepted,"timeoutMs":5000,"limit":10})).unwrap());
        std::thread::sleep(std::time::Duration::from_millis(100));
        task_plan_submit(&home,&studio_plan(&task_id,1,"wake-plan")).unwrap();
        let update = waiting.join().unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
        assert_eq!(update["events"].as_array().unwrap().len(),1);
        assert_eq!(update["events"][0]["kind"],"plan");
        let timed_out = events_subscribe(&home,&json!({"taskId":task_id,"afterEventId":update["nextAfterEventId"],"timeoutMs":100})).unwrap();
        assert_eq!(timed_out["waitTimedOut"],true);
        assert_eq!(timed_out["events"].as_array().unwrap().len(),0);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn pull_progress_is_bounded_idempotent_and_claim_scoped() {
        let home = temp_home();
        let session = session_open(&home,&json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home,"project-1",3);
        let created = task_create(&home,&studio_goal_with_preview(session_id,"progress-create")).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_plan_submit(&home,&studio_plan(task_id,1,"progress-plan")).unwrap();
        task_plan_approve(&home,&json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"progress-approve"})).unwrap();
        task_claim(&home,&json!({"taskId":task_id,"agentId":"agent-a","expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"progress-claim"})).unwrap();
        connection_heartbeat(&home,&json!({"agentId":"agent-a","sessionId":session_id,"state":"busy"}),false).unwrap();
        assert_eq!(connection_heartbeat(&home,&json!({"agentId":"agent-b","sessionId":session_id}),false).unwrap_err().code,"permission_denied");
        let progress = json!({"taskId":task_id,"agentId":"agent-a","planRevision":1,"kind":"progress","code":"artifact-read","stepId":"review-city","percent":40,"operationId":"progress-report"});
        let first = task_progress(&home,&progress).unwrap();
        assert_eq!(task_progress(&home,&progress).unwrap(),first);
        let events = events_subscribe(&home,&json!({"taskId":task_id,"limit":100})).unwrap();
        assert_eq!(events["events"].as_array().unwrap().iter().filter(|event| event["data"]["code"] == "artifact-read").count(),1);
        assert_eq!(task_progress(&home,&json!({"taskId":task_id,"agentId":"agent-b","planRevision":1,"kind":"progress","code":"other","operationId":"progress-other"})).unwrap_err().code,"creator_task_claim_mismatch");
        assert_eq!(task_progress(&home,&json!({"taskId":task_id,"agentId":"agent-a","planRevision":1,"kind":"progress","code":"raw-log","operationId":"progress-invalid"})).unwrap_err().code,"invalid_argument");
        assert_eq!(task_progress(&home,&json!({"taskId":task_id,"agentId":"agent-a","planRevision":1,"kind":"progress","code":"other","percent":101,"operationId":"progress-percent"})).unwrap_err().code,"invalid_argument");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn capability_matrix_uses_real_studio_connections_and_preserves_headless_boundaries() {
        let home = temp_home();
        assert_eq!(capabilities_status(&home).unwrap()["studioOnline"],false);
        let studio = session_open(&home,&json!({"agentId":"studio-ui","executor":"studio","transport":"studio-webview","capabilities":["preview.scene"]})).unwrap();
        let studio_session = studio["data"]["sessionId"].as_str().unwrap();
        let status = capabilities_status(&home).unwrap();
        assert_eq!(status["studioOnline"],true);
        let capabilities = status["capabilities"].as_array().unwrap();
        assert_eq!(capabilities.iter().find(|item| item["id"] == "task.pull").unwrap()["headless"],true);
        for id in ["preview.scene","preview.game","execution.codex","execution.acp","operation.capture"] {
            let entry = capabilities.iter().find(|item| item["id"] == id).unwrap();
            assert_eq!(entry["headless"],false,"{id}");
            assert_eq!(entry["requiresStudioWebView"],true,"{id}");
        }
        for id in ["preview.vehicle","preview.city-world","operation.review","operation.project-commit","operation.publish"] {
            assert_eq!(capabilities.iter().find(|item| item["id"] == id).unwrap()["headless"],true,"{id}");
        }
        for state in ["busy","degraded"] {
            connection_heartbeat(&home,&json!({"agentId":"studio-ui","sessionId":studio_session,"state":state}),false).unwrap();
            assert_eq!(capabilities_status(&home).unwrap()["studioOnline"],true,"{state}");
        }
        connection_heartbeat(&home,&json!({"agentId":"studio-ui","sessionId":studio_session}),true).unwrap();
        assert_eq!(capabilities_status(&home).unwrap()["studioOnline"],false);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn legacy_jobs_have_incremental_events_and_pre_event_rows_remain_readable() {
        let home = temp_home();
        register_playtest_job(&home,&json!({"ok":true,"data":{"runId":"legacy-run","releaseId":"release-1"}}));
        let jobs = session_jobs(&home,"session-any").unwrap();
        let job_id = jobs[0]["jobId"].as_str().unwrap();
        let events = events_subscribe(&home,&json!({"taskId":job_id,"limit":1})).unwrap();
        assert_eq!(events["events"][0]["kind"],"accepted");
        assert_eq!(events["hasMore"],true);
        let db = open_db(&sessions_db(&home).unwrap(),false).unwrap();
        db.execute("INSERT INTO creator_jobs(job_id,kind,status,subject_json,progress_json,failure_json,cancel_requested,session_id,created_at_ms,updated_at_ms)
            VALUES('old-job','capture','running','{}','{}','{}',0,NULL,1,1)",[]).unwrap();
        drop(db);
        let old = events_subscribe(&home,&json!({"taskId":"old-job","timeoutMs":0})).unwrap();
        assert_eq!(old["events"].as_array().unwrap().len(),0);
        assert_eq!(old["nextAfterEventId"],0);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn external_cancel_stops_push_executor_without_creating_success_evidence() {
        struct WaitingExecutor;
        impl super::super::creator_agent_executor::CreatorAgentExecutor for WaitingExecutor {
            fn execute(&self, _request: super::super::creator_agent_executor::AgentExecutionRequest, cancelled: &std::sync::atomic::AtomicBool)
                -> Result<super::super::creator_agent_executor::AgentExecutionSuccess,ToolError> {
                while !cancelled.load(std::sync::atomic::Ordering::Relaxed) { std::thread::sleep(std::time::Duration::from_millis(20)); }
                Err(ToolError::new("codex_cancelled","Cancelled by the host ledger."))
            }
        }
        let home = temp_home();
        let session = session_open(&home,&json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home,"project-1",3);
        let created = task_create(&home,&studio_goal_with_preview(session_id,"external-cancel-create")).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_plan_submit(&home,&studio_plan(task_id,1,"external-cancel-plan")).unwrap();
        task_plan_approve(&home,&json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"external-cancel-approve"})).unwrap();
        let execute_home = home.clone();
        let execute_task = task_id.to_owned();
        let started = std::time::Instant::now();
        let running = std::thread::spawn(move || task_execute_with_executor(&execute_home,&json!({"taskId":execute_task,"expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"external-cancel-execute"}),&WaitingExecutor));
        std::thread::sleep(std::time::Duration::from_millis(200));
        let db = open_db(&sessions_db(&home).unwrap(),false).unwrap();
        db.execute("UPDATE creator_jobs SET cancel_requested=1 WHERE job_id=?1",[task_id]).unwrap();
        drop(db);
        let error = running.join().unwrap().unwrap_err();
        assert_eq!(error.code,"codex_cancelled");
        assert!(started.elapsed() < std::time::Duration::from_secs(3));
        let status = task_payload(&home,task_id).unwrap();
        assert_eq!(status["phase"],"cancelled");
        assert_eq!(job_payload(&home,task_id).unwrap()["status"],"cancelled");
        assert!(status["evidence"].as_array().unwrap().is_empty());
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn silent_push_executor_heartbeat_prevents_false_ttl_offline() {
        struct SilentExecutor { finish: Arc<std::sync::atomic::AtomicBool> }
        impl super::super::creator_agent_executor::CreatorAgentExecutor for SilentExecutor {
            fn execute(&self, request: super::super::creator_agent_executor::AgentExecutionRequest, _cancelled: &std::sync::atomic::AtomicBool)
                -> Result<super::super::creator_agent_executor::AgentExecutionSuccess,ToolError> {
                let started = std::time::Instant::now();
                while !self.finish.load(std::sync::atomic::Ordering::Relaxed) && started.elapsed() < std::time::Duration::from_secs(10) {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                Ok(super::super::creator_agent_executor::AgentExecutionSuccess { summary:"Silent preview".into(),
                    preview:json!({"previewId":"silent-preview","baseRevision":request.artifact["expectedRevision"]}) })
            }
        }
        let home = temp_home();
        let session = session_open(&home,&json!({"agentId":"studio-local","projectId":"project-1"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        prepare_artifact(&home,"project-1",3);
        let created = task_create(&home,&studio_goal_with_preview(session_id,"silent-create")).unwrap();
        let task_id = created["taskId"].as_str().unwrap();
        task_plan_submit(&home,&studio_plan(task_id,1,"silent-plan")).unwrap();
        task_plan_approve(&home,&json!({"taskId":task_id,"planRevision":1,"expectedArtifactRevision":3,"operationId":"silent-approve"})).unwrap();
        let finish = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let executor = SilentExecutor { finish:finish.clone() };
        let execute_home = home.clone();
        let execute_task = task_id.to_owned();
        let running = std::thread::spawn(move || task_execute_with_executor(&execute_home,&json!({"taskId":execute_task,"expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"silent-execute"}),&executor).unwrap());
        std::thread::sleep(std::time::Duration::from_millis(2_000));
        let agent_id = format!("codex-cli:{task_id}");
        let db = open_db(&sessions_db(&home).unwrap(),false).unwrap();
        db.execute("UPDATE creator_agent_connections SET last_seen_ms=1 WHERE agent_id=?1",[&agent_id]).unwrap();
        drop(db);
        std::thread::sleep(std::time::Duration::from_millis(4_000));
        let state = connection_status(&home,&json!({"agentId":agent_id})).unwrap()["connections"][0]["state"].clone();
        finish.store(true,std::sync::atomic::Ordering::Relaxed);
        running.join().unwrap();
        assert_eq!(state,"busy","heartbeat must refresh even without executor output");
        assert_eq!(connection_status(&home,&json!({"agentId":agent_id})).unwrap()["connections"][0]["state"],"offline");
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn unknown_session_fails_closed() {
        let home = temp_home();
        assert_eq!(session_status(&home, &json!({"sessionId":"csession-missing"})).unwrap_err().code, "creator_session_not_found");
        std::fs::remove_dir_all(home).unwrap();
    }

    // ── PR10：code-game 工件接入 Studio Task ────────────────────────────

    /// 基线工作区夹具（与 PR02/PR09 测试同款形状：src/index.ts +
    /// game.manifest.json + workspace.json 注册表），返回基线摘要。
    fn code_game_workspace_fixture(home: &Path, workspace_id: &str) -> String {
        let workspace = home.join("code-games/workspaces").join(workspace_id);
        std::fs::create_dir_all(workspace.join("src")).unwrap();
        std::fs::write(workspace.join("src/index.ts"), "export default 0;\n").unwrap();
        std::fs::write(workspace.join("game.manifest.json"), r#"{"gameId":"community.test"}"#).unwrap();
        let revision = super::super::creator_code_workspace::digest_workspace(&workspace).unwrap();
        super::super::creator_code_workspace::write_meta(&workspace, &super::super::creator_code_workspace::WorkspaceMeta {
            workspace_id: workspace_id.into(), project_id: "project-code".into(), game_id: "community.test".into(),
            title: "Test".into(), template: "hello-city".into(), created_at_ms: 1, revision: revision.clone(),
            operation_id: None,
        }).unwrap();
        revision
    }

    /// sealed 候选构建夹具：builder 未在 Rust 测试中执行，手工构造 builder 落盘的
    /// build.json 形状（与 workspace/candidate 层测试同惯例）。
    fn seal_candidate_build(home: &Path, candidate_id: &str, candidate_revision: &str) -> String {
        let build_id = format!("{}{}", super::super::creator_code_workspace::random_hex(32), super::super::creator_code_workspace::random_hex(32));
        let build = home.join("code-games/builds").join(&build_id);
        std::fs::create_dir_all(&build).unwrap();
        for file in ["game.js", "manifest.json"] { std::fs::write(build.join(file), b"{}").unwrap(); }
        std::fs::write(build.join("build.json"), json!({
            "buildId":build_id,"gameId":"community.test",
            "sourceRevision":format!("candidate:{candidate_id}:{candidate_revision}")}).to_string()).unwrap();
        build_id
    }

    /// sealed 基线构建夹具（workspace: 前缀；供 baseBuildId 锚定与「非候选构建」反例）。
    fn seal_workspace_build(home: &Path, workspace_id: &str, revision: &str) -> String {
        let build_id = format!("{}{}", super::super::creator_code_workspace::random_hex(32), super::super::creator_code_workspace::random_hex(32));
        let build = home.join("code-games/builds").join(&build_id);
        std::fs::create_dir_all(&build).unwrap();
        for file in ["game.js", "manifest.json"] { std::fs::write(build.join(file), b"{}").unwrap(); }
        std::fs::write(build.join("build.json"), json!({
            "buildId":build_id,"gameId":"community.test",
            "sourceRevision":format!("workspace:{workspace_id}:{revision}")}).to_string()).unwrap();
        build_id
    }

    /// 通过 PR09 候选工作流 fork 候选并写入改动，返回（candidateId, 候选摘要）。
    fn fork_and_edit_candidate(home: &Path, workspace_id: &str, base: &str, operation_id: &str) -> (String, String) {
        let created = super::super::creator_code_candidate::run("creator_code_candidate_create",
            &json!({"workspaceId":workspace_id,"expectedBaseRevision":base,"operationId":operation_id}), home, true).unwrap();
        let candidate_id = created["data"]["candidateId"].as_str().unwrap().to_owned();
        let written = super::super::creator_code_workspace::run("creator_code_file_write",
            &json!({"workspaceId":workspace_id,"candidateId":candidate_id,"relativePath":"src/index.ts",
                "content":"export default 1;\n","expectedRevision":base}), home, true).unwrap();
        let candidate_revision = written["data"]["candidateRevision"].as_str().unwrap().to_owned();
        (candidate_id, candidate_revision)
    }

    /// 落一条 verdict=passed 的无头测试记录（PR06 记录形状）。
    fn record_passing_test(home: &Path, build_id: &str, candidate_revision: &str, candidate_id: &str) {
        super::super::creator_code_workspace::write_test_record(home, build_id, candidate_revision, 7, 600,
            &super::super::creator_code_workspace::CodeTestOutcome { ok: true, source: &json!({"source":"synthetic"}), verdict: &json!({"executionOk":true,"verdict":"passed"}) },
            Some(candidate_id)).unwrap();
    }

    fn code_game_goal(session_id: &str, operation_id: &str, workspace_id: &str, digest: &str) -> Value {
        json!({"sessionId":session_id,"goal":"给塔防加暂停","humanRequest":"在候选里给塔防加暂停按钮",
            "artifact":{"kind":"code-game","workspaceId":workspace_id,"expectedRevision":digest},
            "acceptanceCriteria":[
                {"criterionId":"code-build","description":"候选构建成功","requiredEvidenceKind":"build"},
                {"criterionId":"code-test","description":"无头测试通过","requiredEvidenceKind":"test"},
                {"criterionId":"manual-review","description":"人工审阅","requiredEvidenceKind":"human-note"}],
            "operationId":operation_id})
    }

    fn code_game_plan(task_id: &str, revision: u64, operation_id: &str, digest: &str) -> Value {
        json!({"taskId":task_id,"expectedPlanRevision":revision,"expectedArtifactRevision":digest,"operationId":operation_id,
            "steps":[{"stepId":"code-candidate","title":"候选内实现改动","kind":"change"}]})
    }

    /// PR10 全链路（pull 模式）：create（文件系统摘要 CAS）→ plan（摘要形态 CAS）
    /// → claim（build/test 判据闸 + 候选工作流指引）→ 候选链构建与测试 → submit
    /// 凭 buildId 过真实工作闸 → awaiting-review + host-observed 证据 → 人工验收。
    /// 陈旧摘要在 create/plan 双双被拒；基线漂移后的提交被 CAS 拒绝。
    #[test]
    fn code_game_task_flow_verifies_the_candidate_build_chain() {
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        let session = session_open(&home, &json!({"agentId":"studio-local"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        // create：陈旧摘要在创建即被拒（文件系统 CAS）。
        let stale_goal = code_game_goal(session_id, "cg-create-stale", workspace_id, &"0".repeat(64));
        assert_eq!(task_create(&home, &stale_goal).unwrap_err().code, "revision_conflict");
        // create：合法摘要 + targetRefs（工作区文件引用）原样入库回显；伪造文件在
        // create 即被拒（previewId 对 code-game 如实不要求）。
        let mut goal = code_game_goal(session_id, "cg-create", workspace_id, &base);
        goal["targetRefs"] = json!([{"entityId":"src/index.ts","entityKind":"code-file","projectRevision":base}]);
        let created = task_create(&home, &goal).unwrap();
        let task_id = created["taskId"].as_str().unwrap().to_owned();
        assert_eq!(created["artifact"]["kind"], "code-game");
        assert_eq!(created["artifact"]["expectedRevision"], json!(base));
        assert_eq!(created["targetRefs"][0]["entityId"], json!("src/index.ts"));
        assert_eq!(created["targetRefs"][0]["projectRevision"], json!(base));
        assert!(created["targetRefs"][0].get("previewId").is_none(), "code-game 引用不带无处核对的 previewId");
        let mut forged = code_game_goal(session_id, "cg-create-forged", workspace_id, &base);
        forged["targetRefs"] = json!([{"entityId":"src/missing.ts","entityKind":"code-file","projectRevision":base}]);
        assert_eq!(task_create(&home, &forged).unwrap_err().code, "creator_target_ref_not_found");
        // plan：数字形态的 expectedArtifactRevision 与摘要身份不符 → revision_conflict。
        let numeric_plan = json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":3,"operationId":"cg-plan-num",
            "steps":[{"stepId":"code-candidate","title":"候选内实现改动","kind":"change"}]});
        assert_eq!(task_plan_submit(&home, &numeric_plan).unwrap_err().code, "revision_conflict");
        task_plan_submit(&home, &code_game_plan(&task_id, 1, "cg-plan", &base)).unwrap();
        task_plan_approve(&home, &json!({"taskId":&task_id,"planRevision":1,"expectedArtifactRevision":base,"operationId":"cg-approve"})).unwrap();
        // claim：无 build/test 判据的 code-game 任务不可认领。
        let mut preview_only = code_game_goal(session_id, "cg-create-preview", workspace_id, &base);
        preview_only["acceptanceCriteria"] = json!([{"criterionId":"agent-preview","description":"Host preview","requiredEvidenceKind":"preview"}]);
        let preview_task = task_create(&home, &preview_only).unwrap()["taskId"].as_str().unwrap().to_owned();
        task_plan_submit(&home, &code_game_plan(&preview_task, 1, "cg-plan-preview", &base)).unwrap();
        task_plan_approve(&home, &json!({"taskId":&preview_task,"planRevision":1,"expectedArtifactRevision":base,"operationId":"cg-approve-preview"})).unwrap();
        assert_eq!(task_claim(&home, &json!({"taskId":&preview_task,"agentId":"agent-a","expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-claim-preview"})).unwrap_err().code, "creator_task_acceptance_missing");
        // claim：合法任务进入 executing，指引换成候选工作流。
        let claimed = task_claim(&home, &json!({"taskId":&task_id,"agentId":"agent-a","expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-claim"})).unwrap();
        assert_eq!(claimed["phase"], "executing");
        assert!(claimed["next"]["steps"][0].as_str().unwrap().contains("creator_code_candidate_create"));
        // 候选工作流（真实 PR09 面）：fork → 候选内编辑 → sealed 构建 → 通过无头测试。
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-cand");
        let build_id = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_passing_test(&home, &build_id, &candidate_revision, &candidate_id);
        // submit：宿主核对构建链 + 测试记录（都是宿主自有状态，不是 Agent 自述）。
        let submitted = task_submit_result(&home, &json!({"taskId":&task_id,"agentId":"agent-a","planRevision":1,
            "expectedArtifactRevision":base,"summary":"候选构建与测试通过","buildId":build_id,"operationId":"cg-submit"})).unwrap();
        assert_eq!(submitted["phase"], "awaiting-review");
        assert_eq!(submitted["proposedChangeSetId"], json!(build_id));
        let evidence = submitted["evidence"].as_array().unwrap();
        let build_row = evidence.iter().find(|row| row["criterionId"] == "code-build").unwrap();
        assert_eq!(build_row["kind"], "build");
        assert_eq!(build_row["trustLevel"], "host-observed");
        assert_eq!(build_row["data"]["candidateId"], json!(candidate_id));
        assert_eq!(build_row["data"]["verdict"], "passed");
        assert!(evidence.iter().any(|row| row["criterionId"] == "code-test" && row["kind"] == "test" && row["trustLevel"] == "host-observed"));
        // 人工验收：manual-review 判据仍需真人证据。
        assert_eq!(task_review_accept(&home, &json!({"taskId":&task_id,"planRevision":1,"expectedArtifactRevision":base,"reviewerNote":"ok","operationId":"cg-accept-early"})).unwrap_err().code, "creator_task_evidence_required");
        task_evidence_append(&home, &json!({"taskId":&task_id,"planRevision":1,"expectedArtifactRevision":base,
            "criterionId":"manual-review","kind":"human-note","trustLevel":"creator-declared","summary":"reviewed","operationId":"cg-note"})).unwrap();
        let accepted = task_review_accept(&home, &json!({"taskId":&task_id,"planRevision":1,"expectedArtifactRevision":base,"reviewerNote":"accept","operationId":"cg-accept"})).unwrap();
        assert_eq!(accepted["phase"], "accepted");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// PR10 真实工作闸的反例：非候选构建（workspace: 前缀）、测试未通过、候选被
    /// 丢弃、提交时基线已漂移——全部结构化拒绝，绝不采信 Agent 自述。
    #[test]
    fn code_game_submit_rejects_unverified_work() {
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        let session = session_open(&home, &json!({"agentId":"studio-local"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        let claimed_task = |operation_id: &str| -> String {
            let created = task_create(&home, &code_game_goal(session_id, &format!("{operation_id}-create"), workspace_id, &base)).unwrap();
            let task_id = created["taskId"].as_str().unwrap().to_owned();
            task_plan_submit(&home, &code_game_plan(&task_id, 1, &format!("{operation_id}-plan"), &base)).unwrap();
            task_plan_approve(&home, &json!({"taskId":&task_id,"planRevision":1,"expectedArtifactRevision":base,"operationId":format!("{operation_id}-approve")})).unwrap();
            task_claim(&home, &json!({"taskId":&task_id,"agentId":"agent-a","expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":format!("{operation_id}-claim")})).unwrap();
            task_id
        };
        let submit = |task_id: &str, build_id: &str, operation_id: &str| task_submit_result(&home, &json!({"taskId":task_id,"agentId":"agent-a","planRevision":1,
            "expectedArtifactRevision":base,"summary":"x","buildId":build_id,"operationId":operation_id}));
        // 1) 非候选构建（workspace: 前缀）：带不进新工作 → workspace_build_mismatch。
        let baseline_build = seal_workspace_build(&home, workspace_id, &base);
        let task = claimed_task("cg-rej-baseline");
        assert_eq!(submit(&task, &baseline_build, "cg-rej-baseline-submit").unwrap_err().code, "workspace_build_mismatch");
        task_cancel(&home, &json!({"taskId":&task,"operationId":"cg-rej-baseline-cancel"})).unwrap();
        // 2) 测试未通过：verdict=failed → creator_task_test_not_passed。
        let task = claimed_task("cg-rej-failed");
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-rej-failed-cand");
        let build_id = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        super::super::creator_code_workspace::write_test_record(&home, &build_id, &candidate_revision, 7, 600,
            &super::super::creator_code_workspace::CodeTestOutcome { ok: true, source: &json!({"source":"synthetic"}), verdict: &json!({"executionOk":true,"verdict":"failed","verdictReason":"assertion"}) },
            Some(&candidate_id)).unwrap();
        assert_eq!(submit(&task, &build_id, "cg-rej-failed-submit").unwrap_err().code, "creator_task_test_not_passed");
        task_cancel(&home, &json!({"taskId":&task,"operationId":"cg-rej-failed-cancel"})).unwrap();
        // 3) 无测试记录 → not_found。
        let task = claimed_task("cg-rej-untested");
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-rej-untested-cand");
        let build_id = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        assert_eq!(submit(&task, &build_id, "cg-rej-untested-submit").unwrap_err().code, "not_found");
        task_cancel(&home, &json!({"taskId":&task,"operationId":"cg-rej-untested-cancel"})).unwrap();
        // 4) 候选被丢弃后再提交 → creator_candidate_discarded。
        let task = claimed_task("cg-rej-discard");
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-rej-discard-cand");
        let build_id = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_passing_test(&home, &build_id, &candidate_revision, &candidate_id);
        super::super::creator_code_candidate::run("creator_code_candidate_discard", &json!({"candidateId":candidate_id}), &home, true).unwrap();
        assert_eq!(submit(&task, &build_id, "cg-rej-discard-submit").unwrap_err().code, "creator_candidate_discarded");
        task_cancel(&home, &json!({"taskId":&task,"operationId":"cg-rej-discard-cancel"})).unwrap();
        // 5) 提交时基线已漂移：artifact CAS 先拒（候选尚未提交，基线不该动）。
        let task = claimed_task("cg-rej-drift");
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-rej-drift-cand");
        let build_id = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_passing_test(&home, &build_id, &candidate_revision, &candidate_id);
        super::super::creator_code_workspace::run("creator_code_file_write",
            &json!({"workspaceId":workspace_id,"relativePath":"src/index.ts","content":"export default 2;\n","expectedRevision":base}), &home, true).unwrap();
        assert_eq!(submit(&task, &build_id, "cg-rej-drift-submit").unwrap_err().code, "revision_conflict");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// PR10 push 执行：执行器回块指认的 buildId 由宿主按同一真实工作闸核对；
    /// 不指认 buildId 的回块 → preview_required，任务如实失败。
    #[test]
    fn code_game_push_execute_verifies_the_named_build() {
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        let session = session_open(&home, &json!({"agentId":"studio-local"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        let created = task_create(&home, &code_game_goal(session_id, "cg-exec-create", workspace_id, &base)).unwrap();
        let task_id = created["taskId"].as_str().unwrap().to_owned();
        task_plan_submit(&home, &code_game_plan(&task_id, 1, "cg-exec-plan", &base)).unwrap();
        task_plan_approve(&home, &json!({"taskId":&task_id,"planRevision":1,"expectedArtifactRevision":base,"operationId":"cg-exec-approve"})).unwrap();
        // 候选链先就绪（真实工作已经发生），执行器只负责如实指认。
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-exec-cand");
        let build_id = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_passing_test(&home, &build_id, &candidate_revision, &candidate_id);
        let executor = super::super::creator_agent_executor::tests::FakeExecutor::code_game(&build_id);
        let executed = task_execute_with_executor(&home, &json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-exec-run"}), &executor).unwrap();
        assert_eq!(executed["phase"], "awaiting-review");
        assert_eq!(executed["proposedChangeSetId"], json!(build_id));
        assert_eq!(executed["execution"]["buildId"], json!(build_id));
        assert!(executed["evidence"].as_array().unwrap().iter().all(|row| row["trustLevel"] == "host-observed"));
        // PR11：不指认 buildId 的执行器回块 → 验收复核失败（preview_required），
        // 预算内转修复轮（诊断带 preview_required 事实）；预算（默认 3 轮）耗尽后
        // 任务如实收尾为 failed。非 code-game 工件仍是一轮终态失败（见
        // studio_task_execute_honors_revision_and_failure_modes）。
        let mut preview_only = code_game_goal(session_id, "cg-exec-plain-create", workspace_id, &base);
        preview_only["acceptanceCriteria"] = json!([{"criterionId":"code-build","description":"build","requiredEvidenceKind":"build"}]);
        let plain_task = task_create(&home, &preview_only).unwrap()["taskId"].as_str().unwrap().to_owned();
        task_plan_submit(&home, &code_game_plan(&plain_task, 1, "cg-exec-plain-plan", &base)).unwrap();
        task_plan_approve(&home, &json!({"taskId":&plain_task,"planRevision":1,"expectedArtifactRevision":base,"operationId":"cg-exec-plain-approve"})).unwrap();
        let plain_executor = ScriptedCodeGameExecutor::from_previews(vec![json!({}), json!({}), json!({}), json!({})]);
        for round in 1..=3 {
            let executed = task_execute_with_executor(&home, &json!({"taskId":&plain_task,"expectedPlanRevision":1,"expectedArtifactRevision":base,
                "operationId":format!("cg-exec-plain-run{round}")}), &plain_executor).unwrap();
            assert_eq!(executed["phase"], "repairing", "第 {round} 轮失败后仍在修复预算内");
            assert_eq!(executed["repair"]["rounds"], round);
            assert_eq!(executed["repair"]["lastFailure"]["code"], "preview_required");
        }
        assert_eq!(task_execute_with_executor(&home, &json!({"taskId":&plain_task,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-exec-plain-run4"}), &plain_executor).unwrap_err().code, "creator_task_repair_budget_exhausted");
        assert_eq!(task_payload(&home, &plain_task).unwrap()["phase"], "failed");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// PR10 targetRefs 权威校验（code-game）：entityId 必须是工作区里真实存在的
    /// 相对路径文件，projectRevision 必须等于任务绑定摘要；previewId 如实跳过
    /// （code-preview 窗口不在宿主场景台账内），宿主缺席不再构成 fail-closed。
    #[test]
    fn code_game_target_refs_are_checked_against_the_workspace_filesystem() {
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        let artifact = json!({"kind":"code-game","workspaceId":workspace_id,"expectedRevision":base});
        // 合法引用：真实文件 + 摘要一致；无 previewId 也放行（与 project 路径的
        // 宿主缺席 fail-closed 不同，code-game 没有那道台账）。
        task_check_target_refs(&home, &artifact, &json!([{"entityId":"src/index.ts","entityKind":"code-file","projectRevision":base}])).unwrap();
        // 摘要漂移。
        assert_eq!(task_check_target_refs(&home, &artifact, &json!([{"entityId":"src/index.ts","entityKind":"code-file","projectRevision":"0".repeat(64)}])).unwrap_err().code, "creator_target_ref_stale");
        // entityKind 与 code-game 工件域不符。
        assert_eq!(task_check_target_refs(&home, &artifact, &json!([{"entityId":"src/index.ts","entityKind":"scene-model","projectRevision":base}])).unwrap_err().code, "creator_target_ref_scope_conflict");
        // 文件不在权威工作区。
        assert_eq!(task_check_target_refs(&home, &artifact, &json!([{"entityId":"src/missing.ts","entityKind":"code-file","projectRevision":base}])).unwrap_err().code, "creator_target_ref_not_found");
        // 路径注入形状（../ 等）不是工作区文件。
        assert_eq!(task_check_target_refs(&home, &artifact, &json!([{"entityId":"../escape.ts","entityKind":"code-file","projectRevision":base}])).unwrap_err().code, "creator_target_ref_not_found");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// baseBuildId 锚定：必须是密封了该工作区该摘要的构建；锚错按 revision_conflict。
    #[test]
    fn code_game_base_build_id_must_seal_the_bound_revision() {
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        let sealed = seal_workspace_build(&home, workspace_id, &base);
        let ok = json!({"kind":"code-game","workspaceId":workspace_id,"expectedRevision":base,"baseBuildId":sealed});
        task_check_artifact(&home, &ok).unwrap();
        // 锚定的构建封的是别的摘要 → revision_conflict。
        let drifted = seal_workspace_build(&home, workspace_id, &"9".repeat(64));
        assert_eq!(task_check_artifact(&home, &json!({"kind":"code-game","workspaceId":workspace_id,"expectedRevision":base,"baseBuildId":drifted})).unwrap_err().code, "revision_conflict");
        // 锚定的构建属于别的密封身份（candidate 前缀）→ build_workspace_revision 拒绝。
        let foreign = seal_candidate_build(&home, "candidate-0123456789abcdef", &base);
        assert_eq!(task_check_artifact(&home, &json!({"kind":"code-game","workspaceId":workspace_id,"expectedRevision":base,"baseBuildId":foreign})).unwrap_err().code, "workspace_build_mismatch");
        std::fs::remove_dir_all(home).unwrap();
    }

    // ── PR11：冻结验收标准 + 预算化修复循环 ─────────────────────────────

    /// 修复轮测试执行器：按脚本逐个回块预览载荷（buildId 或空载荷——宿主会独立
    /// 核对构建链与测试记录），并记录收到的执行请求供断言诊断传播。
    struct ScriptedCodeGameExecutor {
        previews: std::sync::Mutex<Vec<Value>>,
        requests: std::sync::Mutex<Vec<super::super::creator_agent_executor::AgentExecutionRequest>>,
    }
    impl ScriptedCodeGameExecutor {
        fn new(builds: Vec<String>) -> Self {
            Self::from_previews(builds.into_iter().map(|build_id| json!({"buildId": build_id})).collect())
        }
        fn from_previews(previews: Vec<Value>) -> Self {
            Self { previews: std::sync::Mutex::new(previews), requests: std::sync::Mutex::new(Vec::new()) }
        }
        fn requests(&self) -> Vec<super::super::creator_agent_executor::AgentExecutionRequest> {
            self.requests.lock().unwrap().clone()
        }
    }
    impl super::super::creator_agent_executor::CreatorAgentExecutor for ScriptedCodeGameExecutor {
        fn execute(&self, request: super::super::creator_agent_executor::AgentExecutionRequest, _cancelled: &std::sync::atomic::AtomicBool)
            -> Result<super::super::creator_agent_executor::AgentExecutionSuccess, ToolError> {
            self.requests.lock().unwrap().push(request);
            let preview = self.previews.lock().unwrap().remove(0);
            Ok(super::super::creator_agent_executor::AgentExecutionSuccess {
                summary: "scripted build".into(), preview })
        }
    }

    /// verdict=failed 且带断言结果的无头测试记录（PR06 形状：assertions[id,status]）。
    fn record_failed_test(home: &Path, build_id: &str, candidate_revision: &str, candidate_id: &str) {
        super::super::creator_code_workspace::write_test_record(home, build_id, candidate_revision, 7, 600,
            &super::super::creator_code_workspace::CodeTestOutcome { ok: true, source: &json!({"source":"synthetic"}),
                verdict: &json!({"executionOk":true,"verdict":"failed","verdictReason":"assertion",
                    "assertions":[{"id":"pause-button","status":"failed"}]}) },
            Some(candidate_id)).unwrap();
    }

    fn prepare_code_game_task(home: &Path, workspace_id: &str, base: &str, operation_id: &str, repair_policy: Value) -> String {
        let session = session_open(home, &json!({"agentId":"studio-local"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        let mut goal = code_game_goal(session_id, &format!("{operation_id}-create"), workspace_id, base);
        goal["repairPolicy"] = repair_policy;
        let created = task_create(home, &goal).unwrap();
        let task_id = created["taskId"].as_str().unwrap().to_owned();
        task_plan_submit(home, &code_game_plan(&task_id, 1, &format!("{operation_id}-plan"), base)).unwrap();
        task_plan_approve(home, &json!({"taskId":&task_id,"planRevision":1,"expectedArtifactRevision":base,"operationId":format!("{operation_id}-approve")})).unwrap();
        task_id
    }

    /// 冻结在首轮执行落盘（revision=1 + 快照摘要），修复轮只改实现；绕过冻结流程
    /// 改判据在下一轮执行的护栏处结构化失败（creator_task_criteria_frozen）。
    #[test]
    fn criteria_freeze_is_recorded_at_first_execute_and_guarded() {
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        let task_id = prepare_code_game_task(&home, workspace_id, &base, "cg-freeze", json!({"maxRounds":1}));
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-freeze-cand");
        let build_id = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_failed_test(&home, &build_id, &candidate_revision, &candidate_id);
        let executor = ScriptedCodeGameExecutor::new(vec![build_id.clone()]);
        let executed = task_execute_with_executor(&home, &json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-freeze-run"}), &executor).unwrap();
        // 首轮失败 → repairing（不是终态 failed），冻结标准与预算落列。
        assert_eq!(executed["phase"], "repairing");
        assert_eq!(executed["criteriaRevision"], 1);
        assert!(executed["criteriaDigest"].as_str().unwrap().starts_with("sha256:"));
        assert_eq!(executed["repair"]["rounds"], 1);
        assert_eq!(executed["repair"]["maxRounds"], 1);
        assert_eq!(executed["repair"]["lastFailure"]["verdict"], "failed");
        assert_eq!(executed["repair"]["lastFailure"]["buildId"], json!(build_id));
        assert_eq!(executed["repair"]["lastFailure"]["assertions"][0]["id"], "pause-button");
        let events = events_subscribe(&home,&json!({"taskId":task_id,"limit":100})).unwrap();
        let serialized = serde_json::to_string(&events).unwrap();
        assert!(serialized.contains("验收标准已冻结"), "冻结事件应记录：{serialized}");
        assert!(serialized.contains("creator_task_repair_round"), "修复轮事件应记录");
        assert!(serialized.contains(executed["repair"]["lastFailure"]["testRecordDigest"].as_str().unwrap()), "测试记录摘要应进修复轮事件");
        // 绕过冻结流程直改判据（模拟任何未来的判据写入路径）：下一轮执行被护栏拒绝。
        {
            let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
            let tampered = json!([{"criterionId":"weakened","description":"改弱后的标准","requiredEvidenceKind":"human-note"}]);
            db.execute("UPDATE creator_studio_tasks SET acceptance_json=?2 WHERE task_id=?1",
                rusqlite::params![task_id, tampered.to_string()]).unwrap();
        }
        let tampered_payload = json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-freeze-run2"});
        let error = task_execute_with_executor(&home, &tampered_payload, &executor).unwrap_err();
        assert_eq!(error.code, "creator_task_criteria_frozen");
        assert_eq!(task_payload(&home, &task_id).unwrap()["phase"], "repairing", "护栏拒绝后任务保持 repairing，不动终态");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// 修复轮循环：fail → 修复轮记录（轮次/诊断/证据）→ 第二轮通过 → awaiting-review；
    /// 第二轮执行器请求携带上一轮结构化诊断（verdict/断言/buildId/candidateId/
    /// 测试记录摘要/冻结摘要），首轮请求不带诊断。
    #[test]
    fn repair_loop_records_rounds_passes_on_second_attempt_with_diagnostics() {
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        let task_id = prepare_code_game_task(&home, workspace_id, &base, "cg-loop", json!({}));
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-loop-cand");
        let failed_build = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_failed_test(&home, &failed_build, &candidate_revision, &candidate_id);
        let passing_build = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_passing_test(&home, &passing_build, &candidate_revision, &candidate_id);
        let executor = ScriptedCodeGameExecutor::new(vec![failed_build.clone(), passing_build.clone()]);
        let first = task_execute_with_executor(&home, &json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-loop-run1"}), &executor).unwrap();
        assert_eq!(first["phase"], "repairing");
        assert_eq!(first["repair"]["rounds"], 1);
        let requests = executor.requests();
        assert_eq!(requests.len(), 1, "首轮已执行");
        assert!(requests[0].repair_diagnostics.is_none(), "首轮执行不带修复诊断");
        let second = task_execute_with_executor(&home, &json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-loop-run2"}), &executor).unwrap();
        assert_eq!(second["phase"], "awaiting-review");
        assert_eq!(second["proposedChangeSetId"], json!(passing_build));
        assert_eq!(second["repair"]["rounds"], 1, "通过后不再累计修复轮");
        // 修复轮执行器请求携带上一轮结构化诊断（verdict/断言/buildId/candidateId/
        // 测试记录摘要/冻结摘要）。
        let requests = executor.requests();
        assert_eq!(requests.len(), 2, "两次执行都已发生");
        let diagnostics = requests[1].repair_diagnostics.as_ref().expect("修复轮必须携带诊断");
        assert_eq!(diagnostics["attempt"], 2);
        assert_eq!(diagnostics["maxRepairRounds"], 3);
        assert_eq!(diagnostics["lastFailure"]["verdict"], "failed");
        assert_eq!(diagnostics["lastFailure"]["buildId"], json!(failed_build));
        assert_eq!(diagnostics["lastFailure"]["candidateId"], json!(candidate_id));
        assert_eq!(diagnostics["lastFailure"]["candidateRevision"], json!(candidate_revision));
        assert!(diagnostics["lastFailure"]["testRecordDigest"].as_str().unwrap().starts_with("sha256:"));
        assert_eq!(diagnostics["lastFailure"]["assertions"][0]["id"], "pause-button");
        // 冻结标准红线：执行器请求里没有判据集，也没有任何改标准的通道。
        assert!(serde_json::to_string(diagnostics).unwrap().contains("criteriaRevision"), "诊断携带冻结摘要");
        assert!(!serde_json::to_string(diagnostics).unwrap().contains("acceptanceCriteria"), "诊断不含判据集");
        assert_eq!(requests[1].human_request, "在候选里给塔防加暂停按钮", "目标文本不变（修复轮不重写需求）");
        // 修复轮证据：失败轮的 host-observed 证据带轮次，通过轮的证据在 awaiting-review 面可读。
        let evidence = second["evidence"].as_array().unwrap();
        assert!(evidence.iter().any(|row| row["trustLevel"] == "host-observed" && row["data"]["round"] == 1 && row["data"]["verdict"] == "failed"), "失败轮证据带轮次");
        assert!(evidence.iter().any(|row| row["data"]["verdict"] == "passed"), "通过轮证据在场");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// 预算耗尽（maxRounds=0 与墙钟超限两条路）：结构化拒绝 + 终态 failed，但
    /// 候选、最后测试记录与诊断都保留可复核（不静默放宽预算）。
    #[test]
    fn repair_budget_exhaustion_is_structured_and_still_reviewable() {
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        // maxRounds=0：首轮验收失败即预算耗尽 → failed（结构化原因）。
        let task_id = prepare_code_game_task(&home, workspace_id, &base, "cg-budget0", json!({"maxRounds":0}));
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-budget0-cand");
        let build_id = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_failed_test(&home, &build_id, &candidate_revision, &candidate_id);
        let executor = ScriptedCodeGameExecutor::new(vec![build_id.clone()]);
        let error = task_execute_with_executor(&home, &json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-budget0-run"}), &executor).unwrap_err();
        assert_eq!(error.code, "creator_task_repair_budget_exhausted");
        let failed = task_payload(&home, &task_id).unwrap();
        assert_eq!(failed["phase"], "failed");
        assert_eq!(failed["failure"]["code"], "creator_task_repair_budget_exhausted");
        assert_eq!(failed["repair"]["lastFailure"]["verdict"], "failed", "诊断保留可复核");
        // 候选与测试记录仍在原位可读（PR09/PR06 面不被修复循环触碰）。
        let candidate = super::super::creator_code_candidate::read_candidate_record(&home, &candidate_id).unwrap().unwrap();
        assert_eq!(candidate.workspace_id, workspace_id);
        assert_eq!(code_test_record_for(&home, &build_id).unwrap()["verdict"], "failed");
        assert_eq!(task_execute_with_executor(&home, &json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-budget0-run2"}), &executor).unwrap_err().code, "creator_task_invalid_transition");
        // 墙钟预算：修复轮入口检查 elapsed > wallClockMs → 同一结构化码。
        let wall_task = prepare_code_game_task(&home, workspace_id, &base, "cg-wall", json!({"maxRounds":3,"wallClockMs":60_000}));
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-wall-cand");
        let build_id = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_failed_test(&home, &build_id, &candidate_revision, &candidate_id);
        let executor = ScriptedCodeGameExecutor::new(vec![build_id]);
        let first = task_execute_with_executor(&home, &json!({"taskId":&wall_task,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-wall-run1"}), &executor).unwrap();
        assert_eq!(first["phase"], "repairing");
        {
            let db = open_db(&sessions_db(&home).unwrap(), false).unwrap();
            db.execute("UPDATE creator_studio_tasks SET repair_started_at_ms=?2 WHERE task_id=?1",
                rusqlite::params![wall_task, now_ms().saturating_sub(61_000)]).unwrap();
        }
        let error = task_execute_with_executor(&home, &json!({"taskId":&wall_task,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-wall-run2"}), &executor).unwrap_err();
        assert_eq!(error.code, "creator_task_repair_budget_exhausted");
        assert_eq!(task_payload(&home, &wall_task).unwrap()["phase"], "failed");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// 判据修订必须走 propose → 人工批准：propose 只记录不生效；修复轮的执行器
    /// 请求没有任何改标准通道；批准逐摘要核对，bump 版本并重新冻结。
    #[test]
    fn criteria_proposal_requires_explicit_human_approval() {
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        let task_id = prepare_code_game_task(&home, workspace_id, &base, "cg-propose", json!({"maxRounds":3}));
        let (candidate_id, candidate_revision) = fork_and_edit_candidate(&home, workspace_id, &base, "cg-propose-cand");
        let failed_build = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_failed_test(&home, &failed_build, &candidate_revision, &candidate_id);
        let executor = ScriptedCodeGameExecutor::new(vec![failed_build.clone()]);
        let first = task_execute_with_executor(&home, &json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-propose-run1"}), &executor).unwrap();
        assert_eq!(first["phase"], "repairing");
        let original = task_payload(&home, &task_id).unwrap();
        let original_criteria = original["acceptanceCriteria"].clone();
        // 提议：只记录（digest + 判据 + 理由），生效判据不变。
        let proposed_criteria = json!([
            {"criterionId":"code-build","description":"候选构建成功（提议版）","requiredEvidenceKind":"build"},
            {"criterionId":"code-test","description":"无头测试通过（提议版）","requiredEvidenceKind":"test"},
            {"criterionId":"manual-review","description":"人工审阅（提议版）","requiredEvidenceKind":"human-note"}]);
        let proposed = task_criteria_propose(&home, &json!({"taskId":&task_id,"acceptanceCriteria":proposed_criteria,
            "reason":"首版判据覆盖不足","operationId":"cg-propose-propose"})).unwrap();
        let digest = proposed["criteriaProposal"]["digest"].as_str().unwrap().to_owned();
        assert!(digest.starts_with("sha256:"));
        assert_eq!(proposed["acceptanceCriteria"], original_criteria, "提案不改动生效判据");
        assert_eq!(proposed["criteriaRevision"], 1, "版本号在批准前不变");
        // 修复轮继续：执行器请求仍没有判据面，提案保持未生效。
        let passing_build = seal_candidate_build(&home, &candidate_id, &candidate_revision);
        record_passing_test(&home, &passing_build, &candidate_revision, &candidate_id);
        let executor = ScriptedCodeGameExecutor::new(vec![passing_build.clone()]);
        let second = task_execute_with_executor(&home, &json!({"taskId":&task_id,"expectedPlanRevision":1,"expectedArtifactRevision":base,"operationId":"cg-propose-run2"}), &executor).unwrap();
        assert_eq!(second["phase"], "awaiting-review");
        assert_eq!(second["acceptanceCriteria"], original_criteria, "修复轮永不应用提案");
        assert!(second["criteriaProposal"].is_object(), "提案在批准前保持待批");
        // 错误摘要的批准被拒；正确摘要批准后 bump 版本并重新冻结。
        assert_eq!(task_criteria_approve(&home, &json!({"taskId":&task_id,"expectedProposalDigest":"sha256:wrong","operationId":"cg-propose-criteria-approve-wrong"})).unwrap_err().code, "creator_task_criteria_proposal_mismatch");
        let approved = task_criteria_approve(&home, &json!({"taskId":&task_id,"expectedProposalDigest":digest,"operationId":"cg-propose-criteria-approve"})).unwrap();
        assert_eq!(approved["criteriaRevision"], 2);
        assert_eq!(approved["acceptanceCriteria"], proposed_criteria, "批准后新判据生效");
        assert!(approved["criteriaProposal"].is_null(), "提案已清除");
        assert_eq!(approved["criteriaDigest"].as_str().unwrap(),
            criteria_revision_digest(approved["humanRequest"].as_str().unwrap(), &approved["acceptanceCriteria"]).unwrap(), "重新冻结的摘要与新判据一致");
        let events = events_subscribe(&home,&json!({"taskId":task_id,"limit":100})).unwrap();
        let serialized = serde_json::to_string(&events).unwrap();
        assert!(serialized.contains("验收标准修订已提议"), "提议事件应记录");
        assert!(serialized.contains("验收标准修订已获人工批准"), "批准事件应记录");
        std::fs::remove_dir_all(home).unwrap();
    }

    /// 修复策略形状纪律：默认 maxRounds=3；越界/未知键/非正整数结构化拒绝；
    /// create 入口同样拒绝（与 task_criteria 同级把关）。
    #[test]
    fn repair_policy_is_validated_and_defaults_to_three_rounds() {
        // 缺席 = 默认 maxRounds=3；空对象 = 全部默认；越界/未知键/非正整数拒绝。
        assert_eq!(task_repair_policy(&json!({})).unwrap()["maxRounds"], 3);
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{}})).unwrap()["maxRounds"], 3);
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"maxRounds":5}})).unwrap()["maxRounds"], 5);
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"maxRounds":0}})).unwrap()["maxRounds"], 0);
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"wallClockMs":1}})).unwrap()["wallClockMs"], 1);
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"maxTokens":1}})).unwrap()["maxTokens"], 1);
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"maxRounds":6}})).unwrap_err().code, "invalid_argument");
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"maxRounds":-1}})).unwrap_err().code, "invalid_argument");
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"wallClockMs":0}})).unwrap_err().code, "invalid_argument");
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"wallClockMs":3_600_001}})).unwrap_err().code, "invalid_argument");
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"maxTokens":0}})).unwrap_err().code, "invalid_argument");
        assert_eq!(task_repair_policy(&json!({"repairPolicy":{"unknown":1}})).unwrap_err().code, "invalid_argument");
        assert_eq!(task_repair_policy(&json!({"repairPolicy":"bogus"})).unwrap_err().code, "invalid_argument");
        // create 入口：坏策略进不了台账。
        let home = temp_home();
        let workspace_id = "gws-0123456789abcdef";
        let base = code_game_workspace_fixture(&home, workspace_id);
        let session = session_open(&home, &json!({"agentId":"studio-local"})).unwrap();
        let session_id = session["data"]["sessionId"].as_str().unwrap();
        let mut goal = code_game_goal(session_id, "cg-policy-create", workspace_id, &base);
        goal["repairPolicy"] = json!({"maxRounds":6});
        assert_eq!(task_create(&home, &goal).unwrap_err().code, "invalid_argument");
        std::fs::remove_dir_all(home).unwrap();
    }
}
