use serde_json::{json, Value};
use std::ffi::OsString;
use std::io::{BufRead, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::{ToolError};

const MAX_OUTPUT_BYTES: usize = 16 * 1024;
const MAX_SUMMARY_CHARS: usize = 4_000;

#[derive(Clone, Debug)]
pub struct AgentExecutionRequest {
    pub data_home: PathBuf,
    pub goal: String,
    pub human_request: String,
    pub artifact: Value,
    /// 宿主绑定的结构化目标对象（P1-5）：身份由宿主校验，不依赖模型从文本猜。
    pub target_refs: Option<Value>,
    pub plan_revision: u64,
    pub timeout: Duration,
    pub include_viewport: bool,
    /// PR11 修复轮诊断：上一轮验收复核失败的结构化事实（verdict、断言摘录、
    /// buildId/candidateId、轮次与预算、冻结标准的版本摘要），仅第 2 次起的执行
    /// （预算内修复轮）携带；首轮为 None。诊断不含判据集，也没有任何改标准的
    /// 通道——验收标准由宿主冻结，变更只能走人工审批的 criteria 提案流程。
    pub repair_diagnostics: Option<Value>,
    /// COMM-02.1 执行模式：proposal（默认，既有路径逐字节不变）或 tool-driven
    /// （Agent 经 MCP 工具自主创作，结果由宿主从工具证据核验，不解析 JSON 提案）。
    pub execution_mode: ExecutionMode,
    /// tool-driven 模式的任务工具授权 token；经 MCP server 进程环境变量下发给
    /// creator server，宿主侧逐次核对（creator_task_grants）。proposal 恒为 None。
    pub tool_grant: Option<String>,
}

/// 执行模式。Proposal 是既有路径；ToolDriven 只支持受限 ACP 会话与
/// project/city/story 工件（合同 §9.1）。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ExecutionMode { Proposal, ToolDriven }

#[derive(Clone, Debug)]
pub struct AgentExecutionSuccess {
    pub summary: String,
    pub preview: Value,
}

#[derive(Clone, Debug)]
pub struct AgentExecutionProgress {
    pub kind: String,
    pub summary: String,
    pub data: Value,
}

pub type AgentProgressCallback = Arc<dyn Fn(AgentExecutionProgress) + Send + Sync>;

fn progress(callback: &AgentProgressCallback, kind: &str, summary: &str, data: Value) {
    callback(AgentExecutionProgress { kind: kind.into(), summary: summary.into(), data });
}

fn noop_progress_callback() -> AgentProgressCallback { Arc::new(|_| {}) }

pub trait CreatorAgentExecutor: Send + Sync {
    fn execute(&self, request: AgentExecutionRequest, cancelled: &AtomicBool) -> Result<AgentExecutionSuccess, ToolError>;
    fn execute_with_progress(&self, request: AgentExecutionRequest, cancelled: &AtomicBool, _callback: &AgentProgressCallback) -> Result<AgentExecutionSuccess, ToolError> {
        self.execute(request,cancelled)
    }
}

pub fn execution_prompt(request: &AgentExecutionRequest) -> String {
    let target_refs_block = request.target_refs.as_ref()
        .map(|refs| format!("Target objects (Host-bound identity; verify each with creator_scene_describe at the expected revision before proposing; never guess coordinates from names alone): {refs}"))
        .unwrap_or_else(|| "No structured target objects are bound to this task.".into());
    // PR11 修复轮简报：上一轮验收复核失败的事实 + 冻结标准红线。修复只改实现；
    // 删弱改判据/测试用例都不可用（宿主每轮现场核对冻结摘要，变更走人工审批）。
    let repair_block = request.repair_diagnostics.as_ref().map(|diagnostics| format!(
        "REPAIR ROUND: this is attempt {attempt}; the previous attempt FAILED acceptance verification.\n\
         The acceptance criteria are FROZEN by the host (revision digest {digest}): you must not weaken, delete, replace or reinterpret criteria or test cases, and you cannot change them at all from this channel — only the implementation may change.\n\
         Previous failure facts: {diagnostics}\n\
         Continue the same workflow. For a code-game workspace, reuse the existing candidate (creator_code_candidate_list / creator_code_candidate_status) or fork a new candidate from the bound baseline, rebuild, and re-run the headless test; only name a buildId whose test verdict is passed.",
        attempt = diagnostics.get("attempt").and_then(Value::as_u64).unwrap_or(0),
        digest = diagnostics.get("criteriaRevision").and_then(Value::as_str).unwrap_or("unknown"),
    )).unwrap_or_default();
    let artifact_kind = request.artifact["kind"].as_str().unwrap_or("creator-project");
    let artifact_id = match artifact_kind {
        "creator-city" => request.artifact["cityId"].as_str().unwrap_or("unknown"),
        "creator-story" => request.artifact["storyId"].as_str().unwrap_or("unknown"),
        // PR10：code-game 工件的身份键是 workspaceId。
        "code-game" => request.artifact["workspaceId"].as_str().unwrap_or("unknown"),
        _ => request.artifact["projectId"].as_str().unwrap_or("unknown"),
    };
    // expectedRevision：project/city/story 是 u64 修订号；code-game 是 64-hex 内容摘要。
    let expected_revision = match request.artifact["expectedRevision"].as_str() {
        Some(digest) => digest.to_owned(),
        None => request.artifact["expectedRevision"].as_u64().map(|value| value.to_string()).unwrap_or_else(|| "unknown".into()),
    };
    let tool_driven = request.execution_mode == ExecutionMode::ToolDriven;
    let (tool_contract, proposal_contract, work_contract) = if tool_driven {
        let (tools, work) = tool_driven_contract(artifact_kind);
        (tools.to_string(), String::new(), work.to_string())
    } else {
        let (tools, proposal, work) = match artifact_kind {
        "creator-city" => (
            "creator_project_read, creator_scene_preview, creator_game_preview, creator_scene_describe, creator_scene_validate, creator_city_view, creator_city_view_status, creator_city_read, creator_city_capture, creator_layout_list, creator_capabilities_list, creator_project_list, creator_story_project_read, creator_story_graph_inspect, creator_operation_status",
            "Return exactly one JSON object with this shape: {\"summary\":\"bounded outcome\",\"operations\":[{\"op\":\"world.set\",\"preset\":\"...\",\"params\":{...}}]}.\noperations must contain 1..=16 world.set steps; capability keys, ranges and presets come from creator_capabilities_list category `worlds`.",
            "The host will independently create and validate any Preview.\nUse no operations and no document only when no change is justified; a Preview is required for a successful task."),
        "creator-story" => (
            "creator_project_read, creator_scene_preview, creator_game_preview, creator_scene_describe, creator_scene_validate, creator_city_view, creator_city_view_status, creator_city_read, creator_city_capture, creator_layout_list, creator_capabilities_list, creator_project_list, creator_story_project_read, creator_story_graph_inspect, creator_operation_status",
            "Return exactly one JSON object with this shape: {\"summary\":\"bounded outcome\",\"document\":{\"title\":\"...\",\"schemaVersion\":1,\"storyVersion\":\"...\",\"graph\":{...},\"canon\":{...}}}.\ndocument must be one complete story document: graph carries nodes and canon carries established facts.",
            "The host will independently create and validate any Preview.\nUse no operations and no document only when no change is justified; a Preview is required for a successful task."),
        // PR10：code-game 任务绑定 CODE GAME 工作区 + 候选工作流。本执行会话的
        // creator MCP 不带 --allow-local-writes，写/构建/测试工具会被结构化拒绝——
        // 真实工作由带写权限的 pull Agent 或 Studio 侧完成；执行器做只读分析，
        // 仅当候选构建与通过的无头测试已存在时如实指认 buildId，宿主会独立核对
        // （sealed 构建记录 + 测试记录），绝不采信自述。
        "code-game" => (
            "creator_code_workspace_info, creator_code_file_read, creator_code_candidate_list, creator_code_candidate_status, creator_code_test_record, creator_project_list",
            "You are operating on a CODE GAME workspace, not a scene/city/story project.\n\
           The real work chain is: creator_code_candidate_create (fork the bound baseline revision) → candidate file edits (creator_code_file_write with candidateId) → creator_code_build (sealed buildId) → creator_code_test (verdict passed).\n\
           If a candidate build with a passing headless test already satisfies this goal, return exactly one JSON object with this shape: {\"summary\":\"bounded outcome\",\"buildId\":\"<64-hex buildId>\"} — the host re-verifies the build chain and the test record. Otherwise return {\"summary\":\"bounded outcome\"} with your findings and the concrete candidate plan; never name a buildId you have not verified via creator_code_test_record.",
            "The host will independently verify any buildId you name against the sealed build record and the headless test record.\nA verified candidate build with a passing headless test is required for a successful task; return only the summary when that verified work does not exist yet."),
        _ => (
            "creator_project_read, creator_scene_preview, creator_game_preview, creator_scene_describe, creator_scene_validate, creator_city_view, creator_city_view_status, creator_city_read, creator_city_capture, creator_layout_list, creator_capabilities_list, creator_project_list, creator_story_project_read, creator_story_graph_inspect, creator_operation_status",
            "Return exactly one JSON object with this shape: {\"summary\":\"bounded outcome\",\"operations\":[...]}.\n\
           For a gameplay or rules change, return {\"summary\":\"bounded outcome\",\"game\":{...}} instead, with one complete game definition based on creator_project_read. For a scene change use 1..=128 operations:\n\
           - add/update one object: {\"op\":\"scene.object.upsert\",\"object\":{\"id\":\"<stable-id>\",\"kind\":\"model\",\"asset\":{\"package\":{\"kind\":\"city-minigame\",\"id\":\"<package-id>\",\"version\":\"<version>\",\"digest\":\"sha256:<64hex>\"},\"assetId\":\"<assetId>\",\"digest\":\"sha256:<64hex>\"},\"transform\":{\"positionMeters\":{\"x\":0,\"y\":0,\"z\":0},\"rotationRadians\":{\"x\":0,\"y\":0,\"z\":0},\"scale\":{\"x\":1,\"y\":1,\"z\":1}}}}.\n\
           - add a box collision obstacle as a scene object, not a game rules change: {\"op\":\"scene.object.upsert\",\"object\":{\"id\":\"<stable-id>\",\"kind\":\"collider\",\"shape\":\"box\",\"sizeMeters\":{\"x\":4,\"y\":2,\"z\":3},\"transform\":{\"positionMeters\":{\"x\":0,\"y\":1,\"z\":0},\"rotationRadians\":{\"x\":0,\"y\":0,\"z\":0},\"scale\":{\"x\":1,\"y\":1,\"z\":1}}}}. This kind needs no model asset. Use the requested size and a grounded position based on available scene context; the example transform is illustrative.\n\
           - remove one object: {\"op\":\"scene.object.remove\",\"objectId\":\"<id>\"}.\n\
           Before proposing, call creator_project_read with the projectId only — that tool accepts no revision argument and rejects unknown ones. Compare the returned document's \"revision\" with the expected revision stated below; if it differs, return no operations and explain that the artifact moved on. Call creator_scene_describe (it accepts an optional revision) to inspect the current scene first. For model objects, reuse EXACT asset entries already registered on the project (assets/assetRefs carry package id/version/digest and assetId) — never invent digests. Adding a new visible object is a justified change: return at least one operation whenever the goal asks for one.",
            "The host will independently create and validate any Preview.\nUse no operations and no document only when no change is justified; a Preview is required for a successful task."),
        };
        (tools.to_string(), proposal.to_string(), work.to_string())
    };
    let opening = if tool_driven {
        "You are completing one Creator Studio task by using the Creator tools yourself (tool-driven execution)."
    } else {
        "You are assisting with one Creator Studio task. Analyze only and propose content operations."
    };
    format!(
        "{opening}\n\
         Do not commit, publish, install, write files, or claim that changes were saved.\n\
         Use only these Creator tools: {tool_contract}. Do not call any other tool.\n\
         {work_contract}\n\
         {proposal_contract}\n\
         Goal: {}\nHuman request: {}\nArtifact: {} {} at expected revision {}.\nPlan revision: {}.\n{}.{}",
        request.goal, request.human_request, artifact_kind, artifact_id,
        expected_revision, request.plan_revision, target_refs_block,
        if repair_block.is_empty() { String::new() } else { format!("\n{repair_block}") },
    )
}

/// COMM-02.1：ACP 会话注入的 creator MCP server 配置。tool-driven 模式带任务
/// 授权 token（经环境变量下发，宿主侧逐次核对）；City 工件追加 --enable-city-tools
/// （creator_city_* 工具在 serve 侧默认关闭，grant 再把范围收窄到本任务）。
fn mcp_server_config(executable: &str, data_home: &str, tool_grant: Option<&str>, enable_city_tools: bool) -> Value {
    let mut args = vec![json!("data-mcp"), json!("serve")];
    if enable_city_tools { args.push(json!("--enable-city-tools")); }
    let mut env = vec![json!({"name": "AGENT_VITALS_HOME", "value": data_home})];
    if let Some(token) = tool_grant { env.push(json!({"name": super::creator_task_grants::GRANT_ENV, "value": token})); }
    json!([{"name": "creator", "command": executable, "args": args, "env": env}])
}

/// tool-driven 模式的提示词合同：按工件种类给工具清单；不要求 JSON 提案。
fn tool_driven_contract(artifact_kind: &str) -> (&'static str, &'static str) {
    let tool_contract = match artifact_kind {
        "creator-city" => "creator_capabilities_list, creator_city_read, creator_city_scene_read, creator_city_scene_preview, creator_city_edit_preview, creator_city_scene_discard, creator_city_diagnostics, creator_city_anchor_list, creator_city_view_status, creator_layout_list, creator_template_list, creator_project_list, creator_operation_status",
        "creator-story" => "creator_capabilities_list, creator_story_project_read, creator_story_preview, creator_template_list, creator_project_list, creator_operation_status",
        _ => "creator_capabilities_list, creator_project_read, creator_scene_preview, creator_scene_describe, creator_scene_validate, creator_game_preview, creator_template_list, creator_project_list, creator_operation_status",
    };
    let work_contract = "Work through tool calls and iterate until the goal is met: preview, inspect the result, refine. The Host records every tool result and decides the task outcome from that evidence; your final text summary is never treated as proof of completion.\nDo not commit, publish, install, write files, or claim that changes were saved — the user confirms saving in Studio.\nWhen the work is in place, end your turn with one short summary sentence.";
    (tool_contract, work_contract)
}

fn mcp_config_args(creator_binary: &std::path::Path, data_home: &Path) -> Vec<OsString> {
    let executable = creator_binary.to_string_lossy().into_owned();
    vec![
        "--config".into(), format!("mcp_servers.creator.command={}", json!(executable)).into(),
        "--config".into(), "mcp_servers.creator.args=[\"data-mcp\",\"serve\"]".into(),
        "--config".into(), "mcp_servers.creator.startup_timeout_sec=15".into(),
        "--config".into(), "mcp_servers.creator.tool_timeout_sec=30".into(),
        "--config".into(), format!("mcp_servers.creator.env.AGENT_VITALS_HOME={}", json!(data_home.to_string_lossy())).into(),
    ]
}

pub struct CodexCliAgentExecutor {
    program: OsString,
    /// creator MCP 二进制：宿主显式传入（resolve_binary），缺省回退自身。
    creator_binary: std::path::PathBuf,
}

impl Default for CodexCliAgentExecutor {
    fn default() -> Self { Self::new() }
}

impl CodexCliAgentExecutor {
    pub fn new() -> Self {
        Self { program: OsString::from("codex"),
            creator_binary: std::env::current_exe().unwrap_or_else(|_| std::path::PathBuf::from("agent-vitals")) }
    }

    pub fn with_creator_binary(creator_binary: Option<&std::path::Path>) -> Self {
        let mut executor = Self::new();
        if let Some(path) = creator_binary { executor.creator_binary = path.to_path_buf(); }
        executor
    }

    fn run_codex_with_progress(&self, request: &AgentExecutionRequest, cancelled: &AtomicBool, callback: &AgentProgressCallback) -> Result<Value, ToolError> {
        // 模型方差（叙述文结尾而非 JSON 提案）在单发 exec 上并不罕见：解析失败自动
        // 重试一次，重试前上报进度；第二次仍失败才返回 codex_output_invalid。
        let mut attempt = 0u32;
        loop {
        let mut command = Command::new(&self.program);
        // bypass 审批与沙箱：exec 模式下 MCP 工具调用一律要求审批且无从批准（never=拒答），
        // 只读沙箱会把 creator MCP 全部拒掉，Agent 只能交空提案。写路径的诚实闸不在
        // Codex 沙箱上，而在宿主 creator MCP（不带 --allow-local-writes，写一律拒绝）
        // 与宿主 Preview→人工确认→commit 链；与用户桌面 Codex 的默认权限形态一致。
        command.arg("exec").arg("--dangerously-bypass-approvals-and-sandbox").arg("--ephemeral").arg("--json").arg("--skip-git-repo-check")
            .args(mcp_config_args(&self.creator_binary, &request.data_home))
            .arg(execution_prompt(request))
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        command.env_clear();
        for key in ["PATH", "HOME", "USER", "TMPDIR", "CODEX_HOME"] {
            if let Some(value) = std::env::var_os(key) { command.env(key, value); }
        }
        command.env("AGENT_VITALS_HOME", &request.data_home);
        let mut child = command.spawn().map_err(|_| ToolError::new("codex_unavailable", "Codex CLI is unavailable."))?;
        progress(callback,"plan","Codex 已接收执行请求",json!({"transport":"codex-jsonl"}));
        let stdout = child.stdout.take().ok_or_else(|| ToolError::new("codex_output_invalid", "Codex stdout is unavailable."))?;
        let stderr = child.stderr.take().ok_or_else(|| ToolError::new("codex_output_invalid", "Codex stderr is unavailable."))?;
        let output_callback = callback.clone();
        let stdout_thread = std::thread::spawn(move || read_codex_output(std::io::BufReader::new(stdout),&output_callback));
        let stderr_thread = std::thread::spawn(move || read_bounded(stderr));
        let started = Instant::now();
        let status = loop {
            if cancelled.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_thread.join();
                let _ = stderr_thread.join();
                return Err(ToolError::new("codex_cancelled", "Codex execution was cancelled."));
            }
            if started.elapsed() >= request.timeout {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_thread.join();
                let _ = stderr_thread.join();
                return Err(ToolError::new("codex_timeout", "Codex execution timed out."));
            }
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(ToolError::new("codex_failed", "Codex process failed."));
                }
            }
        };
        let stdout = stdout_thread.join().unwrap_or_default();
        let stderr_tail = stderr_thread.join().unwrap_or_default();
        // stderr/stdout 观察进进度事件（有界）：MCP server 启动失败只见于 stderr
        //（figma 噪音可忽略），stdout 的 error 项携带 creator server 的真实失败。
        let stdout_text = String::from_utf8_lossy(&stdout);
        let tool_call_events = stdout_text.matches("mcp_tool_call").count();
        let first_error = stdout_text.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .find(|value| value["type"].as_str() == Some("item.completed") && value["item"]["type"].as_str() == Some("error"))
            .and_then(|value| value["item"]["message"].as_str().map(str::to_owned));
        progress(callback,"executor-output","Codex 会话观察",json!({
            "toolCallEvents": tool_call_events,
            "stderrTail": bounded_error_tail(&stderr_tail),
            "firstErrorItem": first_error.map(|text| text.chars().take(300).collect::<String>()),
        }));
        if !status.success() {
            let (code, message) = classify_codex_failure(&stdout, &stderr_tail);
            return Err(ToolError::new(code, message));
        }
        let candidates = extract_candidate_texts(&stdout);
        if candidates.is_empty() {
            if attempt == 0 {
                attempt += 1;
                progress(callback,"progress","Codex 提案解析失败，自动重试一次",json!({"attempt":2}));
                continue;
            }
            return Err(ToolError::new("codex_output_invalid", "Codex returned no usable agent text."));
        }
        // 从最后一条往前逐个尝试：模型可能「提案 → 叙述」或「叙述 → 提案」。
        let mut last_error: Option<ToolError> = None;
        for candidate in candidates.iter().rev() {
            match parse_proposal(candidate) {
                Ok(value) => return Ok(value),
                Err(error) => last_error = Some(error),
            }
        }
        let error = last_error.unwrap_or_else(|| ToolError::new("codex_output_invalid", "Agent response is not valid JSON."));
        if attempt == 0 && error.code == "codex_output_invalid" {
            attempt += 1;
            progress(callback,"progress","Codex 提案解析失败，自动重试一次",json!({"attempt":2}));
            continue;
        }
        return Err(error);
    }
}
}

/// 失败分类（纯函数，可单测）：配额耗尽是可恢复且有替代路径的失败（换 Agent 重试），
/// 单独成码，让 UI 能给出行动建议；其余失败统一 codex_failed + stderr 尾部。
fn classify_codex_failure(stdout: &[u8], stderr: &[u8]) -> (&'static str, String) {
    let combined = format!("{}{}", String::from_utf8_lossy(stdout), String::from_utf8_lossy(stderr));
    let lowered = combined.to_lowercase();
    if lowered.contains("usage limit") || lowered.contains("usage has been exhausted") {
        let recovery = combined.lines().rev().find(|line| line.to_lowercase().contains("try again"))
            .map(|line| line.trim().chars().take(160).collect::<String>())
            .unwrap_or_default();
        return ("codex_quota_exhausted", format!("Codex usage limit reached; wait for the quota window or retry with another executor.{recovery}"));
    }
    if lowered.contains("unauthorized") || lowered.contains("not logged in") || lowered.contains("please log in") {
        return ("codex_auth_expired", format!("Codex authentication is missing or expired; sign in again or retry with another executor.{}", bounded_error_tail(stderr)));
    }
    ("codex_failed", format!("Codex returned a failure status. {}", bounded_error_tail(stderr)))
}

impl CreatorAgentExecutor for CodexCliAgentExecutor {
    fn execute(&self, request: AgentExecutionRequest, cancelled: &AtomicBool) -> Result<AgentExecutionSuccess, ToolError> {
        self.execute_with_progress(request,cancelled,&noop_progress_callback())
    }
    fn execute_with_progress(&self, request: AgentExecutionRequest, cancelled: &AtomicBool, callback: &AgentProgressCallback) -> Result<AgentExecutionSuccess, ToolError> {
        if request.include_viewport {
            return Err(ToolError::new("acp_image_unsupported", "Use an ACP connection that supports image prompts."));
        }
        let proposal = self.run_codex_with_progress(&request, cancelled, callback)?;
        progress(callback,"progress","Codex 提案已完成，等待 Host Preview",json!({"stage":"host-preview"}));
        finish_with_host_preview(request, proposal)
    }
}

fn acp_prompt(request: &AgentExecutionRequest, initialized: &Value) -> Result<Vec<Value>, ToolError> {
    let mut blocks = vec![json!({"type":"text","text":execution_prompt(request)})];
    if !request.include_viewport { return Ok(blocks); }
    if initialized.pointer("/agentCapabilities/promptCapabilities/image").and_then(Value::as_bool) != Some(true) {
        return Err(ToolError::new("acp_image_unsupported", "This ACP agent does not accept image prompts."));
    }
    let (tool, id_key) = match request.artifact["kind"].as_str() {
        Some("creator-project") => ("creator_scene_capture", "projectId"),
        Some("creator-city") => ("creator_city_capture", "cityId"),
        _ => return Err(ToolError::new("creator_capture_unavailable", "This task has no game viewport.")),
    };
    let id = &request.artifact[id_key];
    let revision = &request.artifact["expectedRevision"];
    let capture = super::creator_studio::run(tool, &json!({(id_key):id,"revision":revision}), &request.data_home, false)?;
    if id_key == "projectId" && capture["data"]["isolatedViewport"] != true {
        return Err(ToolError::new("creator_capture_unavailable", "Open a ready, isolated project viewport to attach an image."));
    }
    if capture["data"][id_key] != *id || capture["data"]["revision"] != *revision
        || (id_key == "projectId" && capture["data"]["viewportRevision"] != *revision) {
        return Err(ToolError::new("creator_capture_unavailable", "The viewport no longer matches the task revision."));
    }
    let image = &capture["content"][0];
    if image["type"] != "image" || image["mimeType"] != "image/jpeg" || image["data"].as_str().map_or(true, str::is_empty) {
        return Err(ToolError::new("creator_capture_unavailable", "The viewport did not return an image."));
    }
    blocks.push(json!({"type":"text","text":"The attached JPEG is the current editor viewport for the task revision. Use it as a visual reference and verify scene object IDs and coordinates with the Creator tools."}));
    blocks.push(image.clone());
    Ok(blocks)
}

/// 提案 → 宿主独立校验的 Preview（push 执行器共用收尾）。Agent 永远不落库；
/// preview 由宿主面（scene/city/story preview）生成并绑定 baseRevision，
/// 提交仍在人工确认后由 Studio 发起。
/// PR10：code-game 没有宿主 Preview 面——执行器回块的 buildId 只做形状校验后
/// 原样透传，真正的链核对（sealed 构建记录 + 无头测试记录）在任务执行层
/// （creator_session::verify_code_game_build）完成。
fn finish_with_host_preview(request: AgentExecutionRequest, proposal: Value) -> Result<AgentExecutionSuccess, ToolError> {
    if request.artifact["kind"].as_str() == Some("code-game") {
        let build_id = proposal["buildId"].as_str()
            .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()))
            .map(str::to_owned)
            .ok_or_else(|| ToolError::new("preview_required", format!("Code Game proposals must name a verified sealed candidate buildId ({}).", proposal_outline(&proposal))))?;
        return Ok(AgentExecutionSuccess {
            summary: proposal["summary"].as_str().unwrap_or("Agent proposal received.").chars().take(MAX_SUMMARY_CHARS).collect(),
            preview: json!({"buildId":build_id}),
        });
    }
    let response = match request.artifact["kind"].as_str().unwrap_or("creator-project") {
        "creator-city" => finish_city_preview(&request, &proposal)?,
        "creator-story" => finish_story_preview(&request, &proposal)?,
        _ => finish_project_preview(&request, &proposal)?,
    };
    let preview = validated_host_preview(response, request.artifact["expectedRevision"].as_u64())?;
    Ok(AgentExecutionSuccess { summary: proposal["summary"].as_str().unwrap_or("Agent proposal received.").chars().take(MAX_SUMMARY_CHARS).collect(), preview })
}

/// 失败诊断用：提案概要（操作数与前几个 op 类型），不携带完整内容。
fn proposal_outline(proposal: &Value) -> String {
    match proposal["operations"].as_array() {
        Some(items) if !items.is_empty() => format!(
            "proposal has {} operations ({})",
            items.len(),
            items.iter().take(4).map(|op| op.get("op").and_then(Value::as_str)
                .map(str::to_owned).unwrap_or_else(|| "unknown".into())).collect::<Vec<_>>().join(", "))
        ,
        Some(_) => "proposal has an empty operations array".into(),
        None => {
            "proposal has no operations field".into()
        }
    }
}

fn finish_project_preview(request: &AgentExecutionRequest, proposal: &Value) -> Result<Value, ToolError> {
    if let Some(game) = proposal.get("game").filter(|value| value.is_object()) {
        if proposal.get("operations").is_some() {
            return Err(ToolError::new("preview_required", "Choose one proposal: game rules or scene operations."));
        }
        return super::creator_studio::run("creator_game_preview", &json!({
            "projectId": request.artifact["projectId"], "baseRevision": request.artifact["expectedRevision"], "game": game,
        }), &request.data_home, false);
    }
    if proposal["operations"].as_array().map_or(true, |operations| operations.is_empty()) {
        let summary = proposal["summary"].as_str()
            .map(|text| format!(" Agent summary: {}", text.chars().take(300).collect::<String>()))
            .unwrap_or_default();
        return Err(ToolError::new("preview_required", format!("Agent did not produce previewable operations ({}).{summary}", proposal_outline(proposal))));
    }
    super::creator_studio::run("creator_scene_preview", &json!({
        "projectId": request.artifact["projectId"], "baseRevision": request.artifact["expectedRevision"],
        "operations": proposal["operations"],
    }), &request.data_home, false).map_err(|error| ToolError::new(error.code, format!("{} ({})", error.message, proposal_outline(proposal))))
}

fn finish_city_preview(request: &AgentExecutionRequest, proposal: &Value) -> Result<Value, ToolError> {
    let operations = proposal["operations"].as_array().filter(|items| !items.is_empty() && items.len() <= 16)
        .ok_or_else(|| ToolError::new("preview_required", "City proposals need 1..=16 world.set operations; see creator_capabilities_list category `worlds`."))?;
    super::creator_studio::run("creator_city_edit_preview", &json!({
        "cityId": request.artifact["cityId"], "baseRevision": request.artifact["expectedRevision"],
        "operations": operations,
    }), &request.data_home, false)
}

fn finish_story_preview(request: &AgentExecutionRequest, proposal: &Value) -> Result<Value, ToolError> {
    let document = proposal.get("document").filter(|value| value.is_object())
        .ok_or_else(|| ToolError::new("preview_required", "Story proposals need a complete document object (title, schemaVersion, storyVersion, graph, canon)."))?;
    super::creator_studio::run("creator_story_preview", &json!({
        "storyId": request.artifact["storyId"],
        "title": document["title"], "schemaVersion": document["schemaVersion"], "storyVersion": document["storyVersion"],
        "graph": document["graph"], "canon": document["canon"],
    }), &request.data_home, false)
}

fn validated_host_preview(response: Value, expected_revision: Option<u64>) -> Result<Value, ToolError> {
    let envelope_keys = format!("{:?}", response.as_object().map(|object| object.keys().cloned().collect::<Vec<_>>()).unwrap_or_default());
    let preview = response.get("data").cloned().ok_or_else(|| ToolError::new("preview_required", format!("Host returned no Preview data ({envelope_keys}).")))?;
    if preview["previewId"].as_str().map_or(true, |id| id.is_empty())
        || expected_revision.is_none() || preview["baseRevision"].as_u64() != expected_revision {
        let actual_revision = preview["baseRevision"].as_u64().map(|value| value.to_string()).unwrap_or_else(|| "missing".into());
        return Err(ToolError::new("preview_required", format!("Host did not return a valid revision-bound Preview (baseRevision {actual_revision}, expected {}).", expected_revision.map(|value| value.to_string()).unwrap_or_else(|| "unknown".into()))));
    }
    Ok(preview)
}

/// 执行器选择：push 模式的 transport 通用化入口。默认 Codex CLI（既有路径不变）；
/// "acp" 走 Agent Client Protocol（JSON-RPC over stdio），任何 ACP agent 零适配接入。
/// mode 门控（R3）：restricted 是默认档；codex exec 单发通道没有审批处理者，
/// 只能跑 full-access，受限请求在这里如实拒绝而不是静默放行。
pub fn select_executor(payload: &Value, data_home: &Path, creator_binary: Option<&std::path::Path>, mode: &str) -> Result<Box<dyn CreatorAgentExecutor>, ToolError> {
    match payload.get("executor").and_then(Value::as_str) {
        None | Some("codex") => {
            if mode != "full-access" {
                return Err(ToolError::new("executor_mode_unsupported",
                    "codex exec 不支持受限模式（exec 无审批处理者）；请选择受限 ACP，或显式请求 full-access。"));
            }
            Ok(Box::new(CodexCliAgentExecutor::with_creator_binary(creator_binary)))
        }
        Some(name) if name == "acp" || name.starts_with("acp:") => {
            let id = name.strip_prefix("acp:").unwrap_or("default");
            Ok(Box::new(AcpAgentExecutor::select(id, data_home, mode, creator_binary)?))
        }
        Some(other) => Err(ToolError::new("invalid_argument", format!("Unknown executor `{other}`; supported: codex, acp[:<agentId>]."))),
    }
}

/// ACP 执行器注册表条目（acp-agents.json）：{id,name,command,args}。无文件时
/// 退回 AGENT_VITALS_ACP_BIN（id=default），保持既有单通道配置可用。
pub struct AcpRegistryEntry { pub id: String, pub name: String, pub program: OsString, pub args: Vec<OsString> }

fn agent_search_paths() -> Vec<PathBuf> {
    // Linux 上 macos 追加分支被编译掉，`mut` 未被使用——CI 的 clippy -D warnings 会报
    // unused_mut（macOS 开发机看不到）。保持两个平台共用一份实现。
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut paths: Vec<_> = std::env::var_os("PATH").iter()
        .flat_map(|value| std::env::split_paths(value))
        .filter(|path| path.is_absolute()).collect();
    #[cfg(target_os = "macos")]
    {
        // Finder and login items can start the Host without the shell's PATH.
        if let Some(user_dir) = std::env::var_os("HOME").map(PathBuf::from).filter(|dir| dir.is_absolute()) {
            paths.push(user_dir.join(".local/bin"));
        }
        paths.extend([PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")]);
    }
    paths
}

pub fn acp_registry(data_home: &Path) -> Vec<AcpRegistryEntry> {
    let mut entries = Vec::new();
    let path = data_home.join("acp-agents.json");
    if let Ok(text) = std::fs::read_to_string(&path) {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            for item in value.get("agents").and_then(Value::as_array).unwrap_or(&Vec::new()) {
                let id = item.get("id").and_then(Value::as_str).unwrap_or_default().to_owned();
                let command = item.get("command").and_then(Value::as_str).unwrap_or_default().to_owned();
                if id.is_empty() || command.is_empty() { continue; }
                entries.push(AcpRegistryEntry {
                    id, name: item.get("name").and_then(Value::as_str).unwrap_or("").to_owned(),
                    program: OsString::from(command),
                    args: item.get("args").and_then(Value::as_array).map(|args|
                        args.iter().filter_map(Value::as_str).map(OsString::from).collect()).unwrap_or_default(),
                });
            }
        }
    }
    if entries.is_empty() {
        if let Some(program) = std::env::var_os("AGENT_VITALS_ACP_BIN") {
            entries.push(AcpRegistryEntry { id: "default".into(), name: "已配置的 ACP Agent".into(), program,
                args: std::env::var("AGENT_VITALS_ACP_ARGS").unwrap_or_default().split_whitespace().map(OsString::from).collect() });
        }
    }
    // Explicit configurations take precedence over local executable discovery.
    let search_paths = agent_search_paths();
    for (id, name, candidates, args) in [
        ("codex", "Codex", &["codex-acp"][..], &[][..]),
        ("claude-code", "Claude Code", &["claude-code-acp", "acp-claude"][..], &[][..]),
        ("zcode", "ZCode", &["zcode-acp"][..], &[][..]),
        ("kimi-code", "Kimi Code", &["kimi"][..], &["acp"][..]),
        ("deepseek-harness", "DeepSeek Harness", &["dsh"][..], &["acp"][..]),
    ] {
        if entries.iter().any(|entry| entry.id == id) { continue; }
        let program = candidates.iter().find_map(|candidate| {
            search_paths.iter().map(|path| path.join(candidate)).find(|path| path.is_file())
        });
        entries.push(AcpRegistryEntry { id: id.into(), name: name.into(),
            program: program.map(|path| path.into_os_string()).unwrap_or_default(),
            args: args.iter().map(OsString::from).collect() });
    }
    entries
}

/// 注册表已配置的 ACP agent 摘要（供 capabilities 面渲染执行器下拉）。
pub fn acp_registry_summary(data_home: &Path) -> Value {
    Value::Array(acp_registry(data_home).into_iter().map(|entry| json!({
        "id": entry.id, "name": if entry.name.is_empty() { entry.id.clone() } else { entry.name },
    })).collect())
}

/// 执行器能力探测（R3 真实能力探测）：每个执行器报告可用性与支持的权限模式。
/// codex exec 单发通道没有审批处理者（MCP 工具一律拒答，实测 trusted/tool_approval
/// 配置均不被识别），只有完全访问一种形态；ACP 经 session/new 的 modes 报告受限档。
/// 探测会 spawn 子进程，结果缓存 60s（capabilities.status 被 UI 心跳轮询）。
pub fn probe_executors(data_home: &Path) -> Value {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(std::path::PathBuf, std::time::Instant, Value)>>> = std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((home, at, value)) = guard.as_ref() {
            if home == data_home && at.elapsed() < Duration::from_secs(60) { return value.clone(); }
        }
    }
    let fresh = probe_executors_uncached(data_home);
    if let Ok(mut guard) = cache.lock() { *guard = Some((data_home.to_path_buf(), std::time::Instant::now(), fresh.clone())); }
    fresh
}

fn probe_executors_uncached(data_home: &Path) -> Value {
    let mut executors = Vec::new();
    // Codex CLI：二进制可达性 + 固定形态说明。
    let codex_available = Command::new("codex").arg("--version")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .output().map(|output| output.status.success()).unwrap_or(false);
    executors.push(json!({
        "id": "codex", "name": "Codex CLI", "available": codex_available, "toolDriven": false,
        "modes": [{"id": "full-access", "restricted": false, "label": "完全访问"}],
        "detail": if codex_available { String::from("exec 单发无审批处理者；写闸在宿主 MCP 只读 + 确认保存。受限执行待 app-server 适配（上线阻塞项）。") } else { String::from("codex CLI 不在 PATH") },
    }));
    // ACP 注册表条目：探测 = initialize + session/new，读取 modes；8s 有界。
    // authMethods 非空不再判死（与正式执行一致：authenticate 未实现/既有登录都继续）。
    for entry in acp_registry(data_home) {
        if entry.program.is_empty() {
            let detail = if entry.id == "deepseek-harness" {
                "请配置 DeepSeek Harness 的 ACP 连接命令。"
            } else { "未找到 ACP 程序，请安装或配置连接。" };
            executors.push(acp_probe_entry(&entry, false, false, Vec::new(), detail.into()));
            continue;
        }
        let needs_login;
        let probe = probe_acp_modes(&entry.program, &entry.args);
        let (available, modes, detail) = match probe {
            Ok(modes) => { needs_login = false; (true, modes, "会话能力来自 agent 实测".into()) }
            Err(error) if error.contains("需要先完成自身登录") => { needs_login = true; (false, Vec::new(), error) }
            Err(error) => { needs_login = false; (false, Vec::new(), error) }
        };
        let probe_entry = acp_probe_entry(&entry, available, needs_login, modes, detail);
        executors.push(probe_entry);
    }
    Value::Array(executors)
}

/// ACP 探测条目组装（字段按 R3 审查要求分列：协议连通、登录状态、权限档位；
/// Creator 工具连通在探测路径不验证，如实标记 false）。
fn acp_probe_entry(entry: &AcpRegistryEntry, available: bool, needs_login: bool,
    modes: Vec<Value>, detail: String) -> Value {
    let display_name = if entry.name.is_empty() { entry.id.clone() } else { entry.name.clone() };
    json!({
        "id": format!("acp:{}", entry.id), "name": display_name,
        "available": available, "toolDriven": true,
        "protocolReachable": available,
        "needsLogin": needs_login,
        "modes": modes,
        "creatorToolsVerified": false,
        "detail": detail,
    })
}

/// 从 ACP session/new 结果提取模式档位（纯函数，可单测）。
fn acp_modes_from_session(result: &Value) -> Vec<Value> {
    let modes = result.get("modes")
        .and_then(|modes| modes.get("availableModes"))
        .and_then(Value::as_array).cloned().unwrap_or_default();
    let current = result.get("modes").and_then(|modes| modes.get("currentModeId"))
        .and_then(Value::as_str).unwrap_or_default().to_owned();
    // 受限档启发：plan 模式（只分析不执行）标记为受限提案；bypass/全权类标记为完全访问。
    modes.iter().filter_map(|mode| {
        let id = mode.get("id").and_then(Value::as_str)?;
        let restricted = matches!(id, "plan" | "read-only" | "restricted");
        let label = mode.get("name").and_then(Value::as_str).unwrap_or(id).to_owned();
        Some(json!({"id": id, "restricted": restricted, "label": label,
            "current": current == id}))
    }).collect()
}

fn probe_acp_modes(program: &OsString, args: &[OsString]) -> Result<Vec<Value>, String> {
    use std::io::Write as _;
    let mut child = Command::new(program).args(args)
        .env("PATH", std::env::join_paths(agent_search_paths()).map_err(|error| error.to_string())?)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().map_err(|error| format!("spawn 失败：{error}"))?;
    let mut stdin = child.stdin.take().ok_or("stdin 不可用")?;
    let stdout = child.stdout.take().ok_or("stdout 不可用")?;
    let _ = stdin.write_all(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false}}}}).to_string().as_bytes());
    let _ = stdin.write_all(b"\n");
    let _ = stdin.flush();
    let (sender, receiver) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        let mut reader = std::io::BufReader::new(stdout);
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) => { let _ = sender.send(String::new()); break; }
                Ok(_) => { if sender.send(String::from_utf8_lossy(&line).to_string()).is_err() { break; } }
                Err(_) => break,
            }
        }
    });
    let deadline = std::time::Instant::now() + Duration::from_secs(8);
    let mut session_result: Option<Value> = None;
    let mut sent_session = false;
    let mut needs_login = false;
    // 探测会话按需创建：需登录的 agent 不建会话。
    loop {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() { break; }
        let line = match receiver.recv_timeout(remaining.min(Duration::from_millis(300))) {
            Ok(line) => line,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => { if session_result.is_some() { break; } continue; }
            Err(_) => break,
        };
        if line.trim().is_empty() { if session_result.is_some() { break; } continue; }
        let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
        if message["id"].as_u64() == Some(1) && message.get("result").is_some() {
            let has_auth = message["result"]["authMethods"].as_array().is_some_and(|methods| !methods.is_empty());
            if has_auth {
                // 与正式执行一致：authenticate 未实现/失败都继续建会话（agent 可用既有登录）。
                let _ = writeln!(stdin, "{}", json!({"jsonrpc":"2.0","id":2,"method":"authenticate","params":{"methodId":message["result"]["authMethods"][0]["id"]}}));
                let _ = stdin.flush();
                sent_session = false;
            } else {
                let _ = writeln!(stdin, "{}", json!({"jsonrpc":"2.0","id":3,"method":"session/new","params":{"cwd":std::env::temp_dir().to_string_lossy(),"mcpServers":[]}}));
                let _ = stdin.flush();
                sent_session = true;
            }
        } else if message["id"].as_u64() == Some(2) && !sent_session {
            // authenticate 应答：错误也继续（如 Method not implemented）；结果同样继续。
            let _ = writeln!(stdin, "{}", json!({"jsonrpc":"2.0","id":3,"method":"session/new","params":{"cwd":std::env::temp_dir().to_string_lossy(),"mcpServers":[]}}));
            let _ = stdin.flush();
            sent_session = true;
        } else if sent_session && message["id"].as_u64() == Some(3) {
            if message.get("result").is_some() {
                session_result = Some(message["result"].clone());
            } else {
                // session/new 失败：真正的登录/权限问题在这里暴露。
                needs_login = true;
            }
            break;
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    if needs_login { return Err("agent 需要先完成自身登录".into()); }
    session_result.map(|result| acp_modes_from_session(&result))
        .ok_or_else(|| "探测超时或 agent 需要登录".into())
}

impl AcpAgentExecutor {
    /// 按 id 选择注册表条目；id=default 时退回 AGENT_VITALS_ACP_BIN 环境配置。
    /// restricted（R3 门控）：mode != "full-access" 一律按受限会话驱动，缺省受限。
    pub fn select(id: &str, data_home: &Path, mode: &str, creator_binary: Option<&Path>) -> Result<Self, ToolError> {
        let restricted = mode != "full-access";
        let creator_binary = creator_binary.map(Path::to_path_buf)
            .or_else(|| std::env::var_os("AGENT_VITALS_BIN").map(PathBuf::from))
            .unwrap_or_else(Self::default_creator_binary);
        if id == "default" {
            let mut executor = Self::from_env();
            executor.restricted = restricted;
            executor.creator_binary = creator_binary;
            return Ok(executor);
        }
        let entry = acp_registry(data_home).into_iter().find(|entry| entry.id == id)
            .ok_or_else(|| ToolError::new("invalid_argument", format!("Unknown ACP agent `{id}`; configure it in acp-agents.json.")))?;
        if entry.program.is_empty() { return Err(ToolError::new("acp_unavailable", "ACP connection is not installed or configured.")); }
        Ok(Self { program: entry.program, args: entry.args, restricted, creator_binary })
    }
}

const ACP_PROTOCOL_VERSION: u64 = 1;
const ACP_LINE_BYTES: usize = 4 * 1024 * 1024;

/// COMM-01 工具调用投影：把 ACP `tool_call/tool_call_update` 与 Codex JSONL 的
/// `mcp_tool_call/command_execution` 条目按 callId 聚合成脱敏快照，每次状态转换
/// 上报一条自包含事件（UI 取最新即可还原生命周期，重复/重连不重复计数）。只保留
/// 标识符形态的 callId/工具名与状态/时长；rawInput/rawOutput/content/arguments/
/// command 等 agent 可控自由文本一律不进事件账本——那是未脱敏的 MCP 参数与本地路径。
/// 快照是 agent-reported 的执行器观察：tool_call 成功不代表 Host 已保存任何东西。
const MAX_TRACKED_TOOL_CALLS: usize = 256;
const MAX_TOOL_LABEL_CHARS: usize = 128;
/// 标签里单个字母数字段的上限：更长的不分段串更像哈希或密钥片段，而不是工具名。
const MAX_TOOL_LABEL_SEGMENT_CHARS: usize = 24;
/// 超出跟踪上限后，每这么多个未逐项记录的调用发一条截断标记；执行结束再补一条精确计数。
const TOOL_CALL_TRUNCATION_INTERVAL: u64 = 32;
/// callId 替身的进程内序号：跨执行单调递增——修复轮会为同一任务再开一个账本，
/// 按账本内序号编号会让不同轮次的替身在 UI 投影里撞成一条。
static SURROGATE_CALL_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Clone, Debug)]
struct ToolCallSnapshot {
    call_id: String,
    tool: String,
    kind: &'static str,
    status: &'static str,
    started_at_ms: u64,
    duration_ms: Option<u64>,
    update_count: u64,
}

impl ToolCallSnapshot {
    fn to_json(&self) -> Value {
        json!({"callId":self.call_id,"tool":self.tool,"kind":self.kind,"status":self.status,
            "startedAtMs":self.started_at_ms,"durationMs":self.duration_ms,"updateCount":self.update_count})
    }
    fn summary(&self) -> String {
        let label = if self.tool.is_empty() { self.kind } else { self.tool.as_str() };
        format!("Agent 工具调用 {label}：{}", tool_status_label(self.status))
    }
}

fn tool_status_label(status: &str) -> &'static str {
    match status {
        "started" => "已开始", "running" => "运行中", "succeeded" => "调用成功",
        "failed" => "调用失败", _ => "已取消",
    }
}

fn tool_terminal(status: &str) -> bool { matches!(status, "succeeded" | "failed" | "cancelled") }

/// Codex 的 `item.completed` 不等于调用成功：MCP 工具看自身 `status`，命令看退出码，
/// 任何条目带上非空 `error` 字段也按失败计。
fn codex_item_failed(item: &Value, mcp: bool) -> bool {
    !item["error"].is_null()
        || if mcp { item["status"] == json!("failed") } else { item["exit_code"].as_i64().is_some_and(|code| code != 0) }
}

/// 只放行可安全展示的标识符标签，两道检查。其一是字符集：ASCII 字母数字与
/// `_ . : -`、不以 `.` 开头，挡住路径、命令与自由文本。其二是形态：按分隔符切段，
/// 任一段过长、字母与数字混杂、大写加数字或纯数字过长，都按 token 形态处理——
/// ACP 的 title/callId 是 agent 可控文本，不能只靠字符集。
///
/// 这是展示标签的保守白名单，不是通用的敏感数据识别：它降低裸 token 借标识符外形
/// 进账本的可能，不保证识别所有敏感串（例如短的字母数字混合口令）。不放行的标签整体
/// 回退为类别，一个字符都不进账本；事件账本只留在本机。
fn tool_identifier(value: &Value) -> Option<String> { value.as_str().and_then(safe_label) }

fn safe_label(text: &str) -> Option<String> {
    if text.is_empty() || text.starts_with('.') || text.chars().count() > MAX_TOOL_LABEL_CHARS { return None; }
    if !text.chars().all(|character| character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | ':' | '-')) { return None; }
    let token_shaped = text.split(['_', '.', ':', '-']).any(|segment| {
        let mut upper = 0;
        let mut lower = 0;
        let mut digits = 0;
        for character in segment.chars() {
            if character.is_ascii_uppercase() { upper += 1 } else if character.is_ascii_lowercase() { lower += 1 } else { digits += 1 }
        }
        // 字母与数字在同一段里深度混杂（≥4 个数字）按 token 形态处理；阈值停在 4 是为了
        // 放过 H264 / SHA256 / UTF8 这类编解码器与哈希风格的名字。
        let length = upper + lower + digits;
        length > MAX_TOOL_LABEL_SEGMENT_CHARS || digits == length && length >= 8
            || upper + lower >= 3 && digits >= 4 || length >= 12 && digits >= 1 && upper >= 1
    });
    (!token_shaped).then(|| text.to_owned())
}

fn elapsed_ms(started: Instant) -> u64 { started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64 }

fn emit_tool_call(callback: &AgentProgressCallback, call: &ToolCallSnapshot) {
    let summary = call.summary();
    progress(callback, "executor-output", &summary, json!({"toolCall":call.to_json()}));
}

/// 一次执行内的工具调用账本：callId → 最新快照；只在首次出现、状态转换或标题细化时出事件。
struct ToolCallLedger { started: Instant, calls: std::collections::HashMap<String, ToolCallSnapshot>, omitted: u64 }

impl ToolCallLedger {
    fn new() -> Self { Self { started: Instant::now(), calls: std::collections::HashMap::new(), omitted: 0 } }

    /// ACP `tool_call`（首报）与 `tool_call_update`（后续）共用：缺省字段沿用已记录值。
    fn observe_acp(&mut self, update: &Value, callback: &AgentProgressCallback) {
        // 没有 callId 的更新无法聚合（空串同理，否则会把所有无 ID 更新并成一条）。
        let Some(key) = update["toolCallId"].as_str().filter(|key| !key.is_empty()) else { return };
        // 归一到 'static 字面量（不能把借自 update 的 &str 直接传出方法体）。
        let kind = match update["kind"].as_str() {
            Some("read") => Some("read"), Some("edit") => Some("edit"), Some("search") => Some("search"),
            Some("think") => Some("think"), Some("execute") => Some("execute"), Some(_) => Some("other"), None => None,
        };
        let status = match update["status"].as_str() {
            Some("pending") => Some("started"), Some("in_progress") => Some("running"),
            Some("completed") => Some("succeeded"), Some("failed") => Some("failed"), _ => None,
        };
        self.transition(key, tool_identifier(&update["title"]), kind, status, callback);
    }

    /// Codex JSONL：`item.started/completed/failed` 的 `mcp_tool_call`（取工具名）与
    /// `command_execution`（不带命令文本，只按类别记录）。
    fn observe_codex(&mut self, item: &Value, event_type: &str, callback: &AgentProgressCallback) {
        let Some(key) = item["id"].as_str().filter(|key| !key.is_empty()) else { return };
        let mcp = item["type"] == json!("mcp_tool_call");
        // `item.completed` 只说明条目结束：工具自身状态 failed、命令非零退出或带错误字段的仍是失败。
        let status = match event_type {
            "item.started" => "running",
            "item.completed" if codex_item_failed(item, mcp) => "failed",
            "item.completed" => "succeeded",
            _ => "failed",
        };
        self.transition(key, if mcp { tool_identifier(&item["tool"]) } else { None },
            Some(if mcp { "other" } else { "execute" }), Some(status), callback);
    }

    fn transition(&mut self, key: &str, tool: Option<String>, kind: Option<&'static str>, status: Option<&'static str>,
        callback: &AgentProgressCallback) {
        let now = elapsed_ms(self.started);
        let Some(call) = self.calls.get_mut(key) else { return self.insert(key, tool, kind, status, callback, now) };
        call.update_count += 1;
        // 标题/类别事后细化（状态不变）也要进账本，否则 UI 一直显示占位标题。
        let previous_tool = call.tool.clone();
        let previous_kind = call.kind;
        let relabelled = tool.as_deref().is_some_and(|tool| tool != previous_tool) || kind.is_some_and(|kind| kind != previous_kind);
        if let Some(tool) = tool { call.tool = tool; }
        if let Some(kind) = kind { call.kind = kind; }
        // 终态是吸收态：迟到的非终态更新（agent 乱序或重复）不能把已结束的调用改回在途。
        // 终态之间改判（failed → succeeded）是 agent 明确改报最终结果，如实记录。
        let next = match status {
            Some(next) if next == call.status => None,
            Some(next) if tool_terminal(call.status) && !tool_terminal(next) => None,
            other => other,
        };
        let Some(next) = next else {
            if relabelled { emit_tool_call(callback, call); }
            return;
        };
        call.status = next;
        if tool_terminal(next) { call.duration_ms = Some(now.saturating_sub(call.started_at_ms)); }
        emit_tool_call(callback, call);
    }

    fn insert(&mut self, key: &str, tool: Option<String>, kind: Option<&'static str>, status: Option<&'static str>,
        callback: &AgentProgressCallback, now: u64) {
        if self.calls.len() >= MAX_TRACKED_TOOL_CALLS {
            self.omitted += 1;
            if self.omitted == 1 || self.omitted % TOOL_CALL_TRUNCATION_INTERVAL == 0 { self.emit_truncation(callback); }
            return;
        }
        // 非标识符形态的 callId 用替身对外呈现；原始键只留在内存里用于聚合。替身以 `#` 开头，
        // 而 `#` 不在放行字符集里，所以不可能与任何放行的原始 callId 撞车。
        let call_id = tool_identifier(&Value::String(key.to_owned()))
            .unwrap_or_else(|| format!("#{}", SURROGATE_CALL_SEQ.fetch_add(1, Ordering::Relaxed) + 1));
        let call = ToolCallSnapshot { call_id, tool: tool.unwrap_or_default(), kind: kind.unwrap_or("other"),
            status: status.unwrap_or("started"), started_at_ms: now, duration_ms: None, update_count: 1 };
        self.calls.insert(key.to_owned(), call.clone());
        emit_tool_call(callback, &call);
    }

    /// 截断标记：节流期间的中间计数只保证"至少"；UI 据此在列表里明示已截断，而不是把上限读成总数。
    fn emit_truncation(&self, callback: &AgentProgressCallback) {
        progress(callback,"progress",&format!("工具调用超过跟踪上限：已跟踪 {MAX_TRACKED_TOOL_CALLS} 次，之后至少 {} 次未逐项记录", self.omitted),
            json!({"toolCallTruncated":{"tracked":MAX_TRACKED_TOOL_CALLS,"omitted":self.omitted}}));
    }

    /// 执行结束：补一条精确的未记录计数（没有超出上限时不发任何事件）。
    fn finish(&self, callback: &AgentProgressCallback) {
        if self.omitted == 0 { return; }
        progress(callback,"progress",&format!("工具调用超过跟踪上限：已跟踪 {MAX_TRACKED_TOOL_CALLS} 次，另有 {} 次未逐项记录", self.omitted),
            json!({"toolCallTruncated":{"tracked":MAX_TRACKED_TOOL_CALLS,"omitted":self.omitted}}));
    }

    /// 取消时在途调用不会再有终态更新：如实收尾为 cancelled；已终态的调用不动。
    fn cancel_in_flight(&mut self, callback: &AgentProgressCallback) {
        let now = elapsed_ms(self.started);
        for call in self.calls.values_mut() {
            if tool_terminal(call.status) { continue; }
            call.status = "cancelled";
            call.duration_ms = Some(now.saturating_sub(call.started_at_ms));
            call.update_count += 1;
            emit_tool_call(callback, call);
        }
    }
}

impl Default for ToolCallLedger { fn default() -> Self { Self::new() } }

/// Agent Client Protocol (v1, JSON-RPC over stdio, newline-delimited) transport。
/// 宿主是 ACP client：spawn 任意 ACP agent 子进程，注入 creator MCP（data-mcp
/// serve），发送 analyze-only 提示，收集最终文本提案。复用与 Codex 路径相同的
/// 提案解析与宿主 Preview 收尾；Agent 的工具面同样受 MCP 只读策略约束。
/// restricted（R3 门控）：true 时建会话后必须真的切到受限模式（等应答，失败即拒）。
pub struct AcpAgentExecutor { program: OsString, args: Vec<OsString>, restricted: bool, creator_binary: PathBuf }

impl AcpAgentExecutor {
    /// 命令来源：AGENT_VITALS_ACP_BIN（默认 `claude-code-acp`）+ AGENT_VITALS_ACP_ARGS
    /// （空白切分）。凭据由 Agent 自管（宿主不经手任何 token）。默认受限档。
    pub fn from_env() -> Self {
        let program = std::env::var_os("AGENT_VITALS_ACP_BIN").unwrap_or_else(|| OsString::from("claude-code-acp"));
        let args = std::env::var("AGENT_VITALS_ACP_ARGS").unwrap_or_default().split_whitespace().map(OsString::from).collect();
        Self { program, args, restricted: true, creator_binary: Self::default_creator_binary() }
    }

    fn default_creator_binary() -> PathBuf {
        std::env::current_exe().unwrap_or_else(|_| PathBuf::from("agent-vitals"))
    }

    fn send(stdin: &mut impl std::io::Write, message: &Value) -> Result<(), ToolError> {
        let mut line = serde_json::to_string(message).map_err(|_| ToolError::new("acp_failed", "ACP message serialization failed."))?;
        line.push('\n');
        stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush())
            .map_err(|_| ToolError::new("acp_failed", "ACP agent stdin closed."))
    }

    /// 驱动一次 ACP 会话：initialize → (authenticate) → session/new → session/prompt，
    /// 期间按任务模式应答 `session/request_permission`，
    /// 拒绝 fs/terminal/elicitation 客户端方法（Agent 应回退到 MCP 只读工具），
    /// 收集 `agent_message_chunk` 文本作为最终提案。
    fn run_acp_with_progress(&self, request: &AgentExecutionRequest, cancelled: &AtomicBool, callback: &AgentProgressCallback) -> Result<Value, ToolError> {
        let mut ledger = ToolCallLedger::new();
        self.with_acp_process(|stdin, receiver| {
            self.drive(stdin, receiver, request, cancelled, Instant::now() + request.timeout, callback, &mut ledger)
        })
    }

    fn with_acp_process<T>(&self, work: impl FnOnce(&mut std::process::ChildStdin, &std::sync::mpsc::Receiver<String>) -> Result<T, ToolError>) -> Result<T, ToolError> {
        let mut command = Command::new(&self.program);
        command.args(&self.args)
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        command.env_clear();
        for key in ["HOME", "USER", "TMPDIR"] {
            if let Some(value) = std::env::var_os(key) { command.env(key, value); }
        }
        command.env("PATH", std::env::join_paths(agent_search_paths())
            .map_err(|_| ToolError::new("acp_unavailable", "Invalid ACP executable search path."))?);
        command.current_dir(std::env::temp_dir());
        let mut child = command.spawn().map_err(|_| ToolError::new("acp_unavailable", "ACP agent is unavailable (set AGENT_VITALS_ACP_BIN)."))?;
        let mut stdin = child.stdin.take().ok_or_else(|| ToolError::new("acp_failed", "ACP agent stdin unavailable."))?;
        let stdout = child.stdout.take().ok_or_else(|| ToolError::new("acp_failed", "ACP agent stdout unavailable."))?;
        let stderr = child.stderr.take().ok_or_else(|| ToolError::new("acp_failed", "ACP agent stderr unavailable."))?;
        let stderr_thread = std::thread::spawn(move || read_bounded(stderr));
        let (sender, receiver) = std::sync::mpsc::channel::<String>();
        let reader = std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(stdout);
            let mut line = Vec::new();
            loop {
                line.clear();
                match reader.read_until(b'\n', &mut line) {
                    Ok(0) => break,
                    Ok(_) => {
                        if line.last() == Some(&b'\n') { line.pop(); }
                        if line.len() > ACP_LINE_BYTES { line.clear(); continue; }
                        if sender.send(String::from_utf8_lossy(&line).into_owned()).is_err() { break; }
                    }
                    Err(_) => break,
                }
            }
        });
        let result = work(&mut stdin, &receiver);
        let _ = child.kill();
        let _ = child.wait();
        let _ = reader.join();
        match result {
            Ok(value) => Ok(value),
            Err(error) => {
                let stderr_tail = stderr_thread.join().unwrap_or_default();
                let stderr_tail = String::from_utf8_lossy(&stderr_tail);
                if stderr_tail.trim().is_empty() { Err(error) }
                else { Err(ToolError::new(error.code, format!("{} | agent stderr: {}", error.message, stderr_tail.trim().chars().take(400).collect::<String>()))) }
            }
        }
    }

    fn request(stdin: &mut impl std::io::Write, receiver: &std::sync::mpsc::Receiver<String>, next_id: &mut u64,
        method: &str, params: Value, cancelled: &AtomicBool, deadline: Instant) -> Result<Value, ToolError> {
        *next_id += 1;
        let id = *next_id;
        Self::send(stdin, &json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        loop {
            if cancelled.load(Ordering::Relaxed) { return Err(ToolError::new("acp_cancelled", "ACP execution was cancelled.")); }
            if Instant::now() >= deadline { return Err(ToolError::new("acp_timeout", "ACP execution timed out.")); }
            let line = match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(line) => line,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err(ToolError::new("acp_failed", "ACP agent closed its output.")),
            };
            // Some launchers print startup diagnostics on stdout before their
            // JSON-RPC response. Ignore those lines and keep the same deadline.
            let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
            if message["id"].as_u64() != Some(id) { continue; }
            if let Some(error) = message.get("error") {
                return Err(ToolError::new("acp_failed", format!("{method} failed: {}", error["message"].as_str().unwrap_or("unknown"))));
            }
            return Ok(message["result"].clone());
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn drive(&self, stdin: &mut impl std::io::Write, receiver: &std::sync::mpsc::Receiver<String>,
        request: &AgentExecutionRequest, cancelled: &AtomicBool, deadline: Instant, callback: &AgentProgressCallback,
        ledger: &mut ToolCallLedger) -> Result<Value, ToolError> {
        let executable = self.creator_binary.to_string_lossy();
        let tool_driven = request.execution_mode == ExecutionMode::ToolDriven;
        let mcp = mcp_server_config(&executable, &request.data_home.to_string_lossy(),
            request.tool_grant.as_deref(), tool_driven && request.artifact["kind"].as_str() == Some("creator-city"));
        let (initialized, session_id, mut next_id) = self.connect(stdin, receiver, mcp, cancelled, deadline, callback)?;
        let prompt = acp_prompt(request, &initialized)?;
        let outcome = if tool_driven {
            // COMM-02.1：tool-driven 单轮直驱——不解析、不修复 JSON 提案；回合
            // 结论由宿主从本轮 grant 的工具证据核验（creator_session 结果分支）。
            Self::prompt(stdin, receiver, &session_id, &mut next_id, prompt, cancelled, deadline, callback, ledger,
                request.tool_grant.as_deref().is_some_and(|token| !token.is_empty()))
                .map(|_text| Value::Null)
        } else {
            Self::propose(stdin, receiver, &session_id, &mut next_id, prompt, cancelled, deadline, callback, ledger)
        };
        // 用户取消或 agent 自行 cancelled 后，在途工具调用不会再有终态更新。
        if matches!(&outcome, Err(error) if error.code == "acp_cancelled") { ledger.cancel_in_flight(callback); }
        ledger.finish(callback);
        outcome
    }

    /// 首轮提案不可用时在同一会话内补一次提示；两轮共用同一工具调用账本。
    #[allow(clippy::too_many_arguments)]
    fn propose(stdin: &mut impl std::io::Write, receiver: &std::sync::mpsc::Receiver<String>,
        session_id: &str, next_id: &mut u64, prompt: Vec<Value>, cancelled: &AtomicBool, deadline: Instant,
        callback: &AgentProgressCallback, ledger: &mut ToolCallLedger) -> Result<Value, ToolError> {
        let response = Self::prompt(stdin, receiver, session_id, next_id, prompt, cancelled, deadline, callback, ledger, false)?;
        if let Ok(proposal) = parse_proposal(&response) {
            if !proposal["operations"].as_array().is_some_and(Vec::is_empty) {
                return Ok(proposal);
            }
        }
        progress(callback, "progress", "正在请 Agent 补齐可预览的提案", json!({"stage":"proposal-repair"}));
        let correction = vec![json!({"type":"text","text":
            "Your previous reply did not provide a usable proposal. Using the original goal and artifact, return only one JSON object with summary and exactly one of operations (non-empty), game, document, or buildId (code-game), as specified for this artifact. If you called a preview tool, return the proposal content you sent to it, not the preview receipt. A box collider uses scene.object.upsert with kind collider, shape box, sizeMeters and transform. Do not save or publish."})];
        let response = Self::prompt(stdin, receiver, session_id, next_id, correction, cancelled, deadline, callback, ledger, false)?;
        parse_proposal(&response).map_err(|error| ToolError::new("acp_output_invalid", error.message))
    }

    /// Run an Actor session with a minimal prompt surface and no injected MCP servers.
    pub fn run_actor_session(entry: AcpRegistryEntry, cancelled: &AtomicBool,
        work: impl FnOnce(&mut dyn FnMut(String) -> Result<String, ToolError>) -> Result<(), ToolError>,
    ) -> Result<(), ToolError> {
        let executor = Self { program: entry.program, args: entry.args, restricted: true, creator_binary: Self::default_creator_binary() };
        let callback = noop_progress_callback();
        let mut ledger = ToolCallLedger::new();
        executor.with_acp_process(|stdin, receiver| {
            let (_, session_id, mut next_id) = executor.connect(stdin, receiver, json!([]), cancelled,
                Instant::now() + Duration::from_secs(20), &callback)?;
            work(&mut |text| Self::prompt(stdin, receiver, &session_id, &mut next_id,
                vec![json!({"type":"text","text":text})], cancelled, Instant::now() + Duration::from_secs(30), &callback, &mut ledger, false))
        })
    }

    fn connect(&self, stdin: &mut impl std::io::Write, receiver: &std::sync::mpsc::Receiver<String>,
        mcp: Value, cancelled: &AtomicBool, deadline: Instant, callback: &AgentProgressCallback,
    ) -> Result<(Value, String, u64), ToolError> {
        let mut next_id = 0u64;
        let initialized = Self::request(stdin, receiver, &mut next_id, "initialize", json!({
            "protocolVersion": ACP_PROTOCOL_VERSION,
            "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
            "clientInfo": {"name": "oh-agent-creator", "title": "Oh Agent Creator", "version": "1.0.0"},
        }), cancelled, deadline)?;
        progress(callback,"plan","ACP initialize 已完成",json!({"protocolVersion":ACP_PROTOCOL_VERSION}));
        let auth_methods = initialized["authMethods"].as_array().cloned().unwrap_or_default();
        if let Some(method) = auth_methods.first().and_then(|entry| entry["id"].as_str().map(str::to_owned)) {
            // 部分 ACP agent（如 claude-code-acp）声明 authMethods 但不实现 authenticate
            //（错误细节在 data.details，不进 message）：认证由底层 CLI 会话自管。失败一律
            // 继续建会话；真正的认证问题在 session/new 处按错误消息分类暴露。
            if let Err(error) = Self::request(stdin, receiver, &mut next_id, "authenticate", json!({"methodId": method}), cancelled, deadline) {
                progress(callback,"progress","ACP authenticate 未通过；继续用该 agent 的既有登录建会话",json!({"authMethod":method,"detail":error.message}));
            }
        }
        let session = Self::request(stdin, receiver, &mut next_id, "session/new", json!({
            "cwd": std::env::temp_dir().to_string_lossy(), "mcpServers": mcp,
        }), cancelled, deadline).map_err(|error| {
            let lowered = error.message.to_lowercase();
            if lowered.contains("auth") || lowered.contains("login") || lowered.contains("permission") {
                ToolError::new("acp_auth_required", format!("ACP agent session requires login: {}", error.message))
            } else { error }
        })?;
        let session_id = session["sessionId"].as_str().ok_or_else(|| ToolError::new("acp_failed", "ACP agent returned no sessionId."))?.to_owned();
        progress(callback,"plan","ACP 会话已建立",json!({"transport":"acp-stdio"}));
        // R3 门控：受限会话必须真的切到受限档并等到 set_mode 应答（Self::request 内部
        // 递增并按该 id 匹配）；失败（error 应答 / 超时 / 连接断）即整体失败且不发送
        // prompt——宣称受限就要真的受限。full-access 会话跳过 set_mode。
        let restricted_mode = session["modes"]["availableModes"].as_array().and_then(|modes|
            modes.iter().find(|mode| {
                let id = mode.get("id").and_then(Value::as_str).unwrap_or_default();
                matches!(id, "plan" | "read-only" | "restricted")
            }).and_then(|mode| mode.get("id").and_then(Value::as_str)).map(str::to_owned));
        if self.restricted {
            let mode_id = restricted_mode.ok_or_else(|| ToolError::new("acp_mode_unsupported",
                "The ACP agent does not advertise a supported restricted mode."))?;
            if session["modes"]["currentModeId"].as_str() != Some(mode_id.as_str()) {
                Self::request(stdin, receiver, &mut next_id, "session/set_mode",
                    json!({"sessionId":session_id,"modeId":mode_id}), cancelled, deadline)?;
            }
            progress(callback,"plan","ACP 已启用受限提案模式",json!({"modeId":mode_id}));
        }
        Ok((initialized, session_id, next_id))
    }

    fn permission_outcome(params: &Value, session_id: &str, task_granted: bool, ledger: &ToolCallLedger) -> Value {
        let options = params["options"].as_array().into_iter().flatten();
        let creator_call = params["toolCall"]["toolCallId"].as_str().and_then(|id| ledger.calls.get(id))
            .is_some_and(|call| !tool_terminal(call.status) && (call.tool.starts_with("mcp.creator.creator_")
                || call.tool.starts_with("mcp__creator__creator_")));
        let allow_once = task_granted && params["sessionId"].as_str() == Some(session_id)
            && params["_meta"]["is_mcp_tool_approval"] == true && creator_call;
        let selected = if allow_once {
            options.clone().find(|option| option["kind"] == "allow_once")
        } else { None }.or_else(|| options.into_iter().find(|option|
            matches!(option["kind"].as_str(), Some("reject_once" | "reject_always"))));
        selected.and_then(|option| option["optionId"].as_str())
            .map(|id| json!({"outcome":"selected","optionId":id}))
            .unwrap_or_else(|| json!({"outcome":"cancelled"}))
    }

    #[allow(clippy::too_many_arguments)]
    fn prompt(stdin: &mut impl std::io::Write, receiver: &std::sync::mpsc::Receiver<String>,
        session_id: &str, next_id: &mut u64, prompt: Vec<Value>, cancelled: &AtomicBool, deadline: Instant,
        callback: &AgentProgressCallback, ledger: &mut ToolCallLedger, task_granted: bool,
    ) -> Result<String, ToolError> {
        if cancelled.load(Ordering::Relaxed) {
            return Err(ToolError::new("acp_cancelled", "ACP execution was cancelled."));
        }
        if Instant::now() >= deadline {
            return Err(ToolError::new("acp_timeout", "ACP execution timed out before sending the prompt."));
        }
        *next_id += 1;
        let prompt_id = *next_id;
        Self::send(stdin, &json!({"jsonrpc":"2.0","id":prompt_id,"method":"session/prompt",
            "params":{"sessionId":session_id,"prompt":prompt}}))?;
        progress(callback,"progress","ACP prompt 已发送，等待流式更新",json!({"stage":"prompt-sent"}));
        let mut message_text = String::new();
        let mut update_counts = std::collections::HashMap::<String,u64>::new();
        loop {
            if cancelled.load(Ordering::Relaxed) {
                let _ = Self::send(stdin, &json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":session_id}}));
                return Err(ToolError::new("acp_cancelled", "ACP execution was cancelled."));
            }
            if Instant::now() >= deadline { return Err(ToolError::new("acp_timeout", "ACP execution timed out.")); }
            let line = match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(line) => line,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err(ToolError::new("acp_failed", "ACP agent closed its output.")),
            };
            let message: Value = match serde_json::from_str(&line) { Ok(value) => value, Err(_) => continue };
            if message["method"] == json!("session/update") {
                if message["params"]["sessionId"].as_str() != Some(session_id) { continue; }
                let update = &message["params"]["update"];
                let update_kind = update["sessionUpdate"].as_str().unwrap_or("unknown").to_owned();
                let count = update_counts.entry(update_kind.clone()).or_default();
                *count += 1;
                if update_kind == "tool_call" || update_kind == "tool_call_update" {
                    // COMM-01：工具调用每次更新都过投影（只有状态转换才出事件），不走下面的节流。
                    ledger.observe_acp(update, callback);
                } else if *count == 1 || *count % 10 == 0 {
                    match update_kind.as_str() {
                        "agent_message_chunk" => progress(callback,"executor-output","ACP 已返回 Agent 消息片段",json!({"channel":"agent-message","chunkCount":*count})),
                        "agent_thought_chunk" => progress(callback,"progress","ACP 已返回推理进度片段",json!({"channel":"agent-thought","chunkCount":*count})),
                        "plan" => progress(callback,"plan","ACP 已更新执行计划",json!({"update":"plan","updateCount":*count})),
                        _ => {}
                    }
                }
                if update["sessionUpdate"] == json!("agent_message_chunk") {
                    if let Some(text) = update["content"]["text"].as_str() {
                        for character in text.chars() {
                            if message_text.len() + character.len_utf8() > MAX_OUTPUT_BYTES { break; }
                            message_text.push(character);
                        }
                    }
                }
            } else if message["method"] == json!("session/request_permission") {
                let request_id = &message["id"];
                if !request_id.is_string() && !request_id.is_number() { continue; }
                let outcome = Self::permission_outcome(&message["params"], session_id, task_granted, ledger);
                Self::send(stdin, &json!({"jsonrpc":"2.0","id":request_id,"result":{"outcome":outcome}}))?;
            } else if message["method"].as_str().is_some_and(|method| method.starts_with("fs/") || method.starts_with("terminal/") || method == "elicitation/create") {
                let request_id = message["id"].as_u64().unwrap_or(0);
                Self::send(stdin, &json!({"jsonrpc":"2.0","id":request_id,"error":{"code":-32601,"message":"Client capabilities not enabled; use the creator MCP tools."}}))?;
            } else if message["id"].as_u64() == Some(prompt_id) && message.get("error").is_some() {
                // 上游错误（如路由 402 余额不足）必须立即透传，不能干等超时。
                let detail = error_tail_text(message["error"]["message"].as_str().unwrap_or("unknown ACP error"));
                return Err(classify_acp_prompt_error(&detail));
            } else if message["id"].as_u64() == Some(prompt_id) && message.get("result").is_some() {
                let stop_reason = message["result"]["stopReason"].as_str().unwrap_or_default().to_owned();
                return match stop_reason.as_str() {
                    "end_turn" => Ok(message_text),
                    "cancelled" => Err(ToolError::new("acp_cancelled", "ACP turn was cancelled by the agent.")),
                    other => Err(ToolError::new("acp_failed", format!("ACP turn stopped early ({other}); no proposal produced."))),
                };
            }
        }
    }
}

impl CreatorAgentExecutor for AcpAgentExecutor {
    fn execute(&self, request: AgentExecutionRequest, cancelled: &AtomicBool) -> Result<AgentExecutionSuccess, ToolError> {
        self.execute_with_progress(request,cancelled,&noop_progress_callback())
    }
    fn execute_with_progress(&self, request: AgentExecutionRequest, cancelled: &AtomicBool, callback: &AgentProgressCallback) -> Result<AgentExecutionSuccess, ToolError> {
        let proposal = self.run_acp_with_progress(&request, cancelled, callback)?;
        if request.execution_mode == ExecutionMode::ToolDriven {
            // COMM-02.1：没有提案要交给 Host 代跑——任务结论来自本轮 grant 的工具证据。
            return Ok(AgentExecutionSuccess {
                summary: "tool-driven execution finished; the outcome is the Host-verified tool evidence".into(),
                preview: Value::Null });
        }
        progress(callback,"progress","ACP 提案已完成，等待 Host Preview",json!({"stage":"host-preview"}));
        finish_with_host_preview(request, proposal)
    }
}

/// 失败细节透传：取 stderr 末尾一小段（先按行截断到 240 字符），让
/// codex_failed / preview_required 的错误码能说明真实原因（如用量限额）。
fn bounded_error_tail(bytes: &[u8]) -> String {
    error_tail_text(&String::from_utf8_lossy(bytes))
}

fn error_tail_text(text: &str) -> String {
    let tail = text.lines().rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("").trim();
    let mut bounded: String = tail.chars().take(240).collect();
    bounded.push('…');
    bounded
}

/// ACP prompt 的上游错误分类（纯函数，可单测）：计费/配额类单独成码，
/// 提示换通道或充值；其余按 acp_failed 带细节。中文通道（如 BigModel）
/// 的欠费文案不含英文关键词，需按"余额不足/资源包/充值"识别。
fn classify_acp_prompt_error(detail: &str) -> ToolError {
    let lowered = detail.to_lowercase();
    if lowered.contains("insufficient_balance") || lowered.contains("billing") || lowered.contains("402") || lowered.contains("quota")
        || lowered.contains("余额不足") || lowered.contains("无可用资源包") || lowered.contains("请充值")
        || lowered.contains("provider_business_error") {
        return ToolError::new("acp_quota_exhausted", format!("ACP agent upstream quota/billing failed: {detail}"));
    }
    if lowered.contains("unauthorized") || lowered.contains("api key") || lowered.contains("login") {
        return ToolError::new("acp_auth_required", format!("ACP agent upstream authentication failed: {detail}"));
    }
    ToolError::new("acp_failed", format!("ACP prompt failed: {detail}"))
}

fn read_bounded<R: Read>(mut reader: R) -> Vec<u8> {    let mut bytes = Vec::new();
    let mut buffer = [0u8; 2048];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if bytes.len() < MAX_OUTPUT_BYTES {
                    let remaining = MAX_OUTPUT_BYTES - bytes.len();
                    bytes.extend_from_slice(&buffer[..count.min(remaining)]);
                }
            }
            Err(_) => break,
        }
    }
    bytes
}

fn read_codex_output<R: BufRead>(mut reader: R, callback: &AgentProgressCallback) -> Vec<u8> {
    let mut output = Vec::new();
    let mut line = Vec::new();
    let mut tool_calls = ToolCallLedger::new();
    loop {
        line.clear();
        match reader.read_until(b'\n',&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if output.len() < MAX_OUTPUT_BYTES {
                    let remaining = MAX_OUTPUT_BYTES-output.len();
                    output.extend_from_slice(&line[..line.len().min(remaining)]);
                }
                if line.len() > 64 * 1024 { continue; }
                let Ok(value) = serde_json::from_slice::<Value>(&line) else { continue };
                let event_type = value["type"].as_str().unwrap_or_default();
                let item_type = value["item"]["type"].as_str().unwrap_or_default();
                match (event_type,item_type) {
                    ("turn.started",_) => progress(callback,"progress","Codex turn 已开始",json!({"eventType":"turn-started"})),
                    ("item.started","reasoning") => progress(callback,"progress","Codex 正在分析任务",json!({"itemType":"reasoning","state":"started"})),
                    ("item.completed","reasoning") => progress(callback,"progress","Codex 分析阶段已更新",json!({"itemType":"reasoning","state":"completed"})),
                    ("item.started" | "item.completed" | "item.failed","mcp_tool_call" | "command_execution") => {
                        tool_calls.observe_codex(&value["item"],event_type,callback);
                    }
                    ("agent_message",_) | ("item.completed","agent_message") | ("response.completed",_) => {
                        progress(callback,"executor-output","Codex 已返回最终 Agent 消息",json!({"channel":"agent-message"}));
                    }
                    ("turn.completed",_) => progress(callback,"progress","Codex turn 已结束",json!({"eventType":"turn-completed"})),
                    _ => {}
                }
            }
            Err(_) => break,
        }
    }
    tool_calls.finish(callback);
    output
}

/// 收集全部 agent 文本候选（按出现顺序）。模型可能先叙述后给提案，或反之；
/// 解析方从后往前逐个尝试，任何一条能解析成提案即成功。
fn extract_candidate_texts(bytes: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(bytes);
    let mut candidates: Vec<String> = Vec::new();
    for line in text.lines().filter(|line| line.trim_start().starts_with('{')) {
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        let kind = value["type"].as_str().unwrap_or_default();
        let extracted = if kind == "agent_message" {
            value["text"].as_str().or_else(|| value["message"]["text"].as_str()).or_else(|| value["item"]["text"].as_str()).map(str::to_owned)
        } else if kind == "item.completed" && value["item"]["type"].as_str() == Some("agent_message") {
            value["item"]["text"].as_str().map(str::to_owned)
        } else if kind == "response.completed" {
            value["output_text"].as_str().map(str::to_owned).or_else(|| {
                value["output"].as_array().and_then(|output| output.iter().find_map(|item| item["content"].as_array()
                    .and_then(|content| content.iter().find_map(|entry| entry["text"].as_str())))).map(str::to_owned)
            })
        } else { None };
        if let Some(text) = extracted.filter(|text| !text.trim().is_empty()) {
            candidates.push(text);
        }
    }
    candidates
}

#[cfg(test)]
fn extract_agent_text(bytes: &[u8]) -> Result<String, ToolError> {
    let candidates = extract_candidate_texts(bytes);
    let last = candidates.last().ok_or_else(|| ToolError::new("codex_output_invalid", "Codex returned no usable agent text."))?;
    Ok(last.clone())
}

fn parse_proposal(text: &str) -> Result<Value, ToolError> {
    // ACP concatenates prose and final answer chunks. Parse whole JSON objects
    // individually, skipping over nested objects and unrelated tool receipts.
    let mut remaining = text;
    let mut proposal = None;
    while let Some(start) = remaining.find('{') {
        let candidate = &remaining[start..];
        let mut stream = serde_json::Deserializer::from_str(candidate).into_iter::<Value>();
        let Some(Ok(value)) = stream.next() else {
            remaining = &candidate[1..];
            continue;
        };
        remaining = &candidate[stream.byte_offset()..];
        if !is_proposal(&value) { continue; }
        if proposal.is_some() {
            return Err(ToolError::new("codex_output_invalid", "Agent returned multiple proposals; one is required."));
        }
        proposal = Some(value);
    }
    proposal.ok_or_else(|| ToolError::new("codex_output_invalid", "Agent response needs a bounded summary and one proposal."))
}

fn is_proposal(value: &Value) -> bool {
    let Some(object) = value.as_object().filter(|object| object.len() == 2) else { return false; };
    let summary_ok = object.get("summary").and_then(Value::as_str)
        .is_some_and(|summary| !summary.trim().is_empty() && summary.chars().count() <= MAX_SUMMARY_CHARS);
    let has_payload = object.get("operations").is_some_and(Value::is_array)
        || object.get("game").is_some_and(Value::is_object)
        || object.get("document").is_some_and(Value::is_object)
        // PR10：code-game 提案的有效载荷是密封候选构建 id（宿主在任务执行层独立核对）。
        || object.get("buildId").is_some_and(Value::is_string);
    summary_ok && has_payload
}

#[cfg(test)]
pub mod tests {
    #[test]
    fn built_in_agents_preserve_explicit_configurations() {
        let home = std::env::temp_dir().join(format!("acp-catalog-{}-{}", std::process::id(), line!()));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("acp-agents.json"), r#"{"agents":[{"id":"codex","name":"Custom Codex","command":"custom-codex","args":["--acp"]},{"id":"custom","command":"custom-agent"}]}"#).unwrap();
        let entries = super::acp_registry(&home);
        for id in ["codex", "claude-code", "zcode", "kimi-code", "deepseek-harness", "custom"] {
            assert_eq!(entries.iter().filter(|entry| entry.id == id).count(), 1, "{id}");
        }
        let codex = entries.iter().find(|entry| entry.id == "codex").unwrap();
        assert_eq!(codex.program, std::ffi::OsString::from("custom-codex"));
        assert_eq!(codex.args, vec![std::ffi::OsString::from("--acp")]);
        std::fs::remove_dir_all(home).unwrap();
    }
    #[test]
    fn host_preview_envelope_is_bound_to_revision() {
        let response = serde_json::json!({"ok":true,"data":{"previewId":"preview-1","baseRevision":4}});
        assert_eq!(super::validated_host_preview(response.clone(), Some(4)).unwrap()["previewId"], "preview-1");
        assert!(super::validated_host_preview(response.clone(), Some(5)).is_err());
        assert!(super::validated_host_preview(response, None).is_err());
        assert!(super::validated_host_preview(serde_json::json!({"ok":true}), Some(4)).is_err());
    }
    use super::*;
    use std::sync::Mutex;

    /// 最小 ACP agent 桩（POSIX sh）：initialize/session/new 应答，prompt 后发一条
    /// agent_message_chunk 再以 end_turn 结束。用于验证 transport 驱动而不依赖真 Agent。
    fn write_stub_agent(home: &Path, proposal_text: &str) -> PathBuf {
        let script = home.join("stub-acp-agent.sh");
        std::fs::write(&script, format!(r#"#!/bin/sh
PROPOSAL='{proposal}'
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"protocolVersion":1,"agentCapabilities":{{}},"authMethods":[]}}}}\n' "$id"
      ;;
    *'"method":"session/new"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"sessionId":"sess_stub","modes":{{"currentModeId":"plan","availableModes":[{{"id":"plan"}}]}}}}}}\n' "$id"
      ;;
    *'"method":"session/prompt"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
      RESPONSE="$PROPOSAL"
      if [ "$PROPOSAL" = "repair-fixture" ]; then
        RESPONSE="I inspected the scene but did not provide a proposal."
        case "$line" in
          *'Your previous reply'*) RESPONSE='{{"summary":"Corrected","operations":[{{"op":"skin.select","skinId":"miami-vice"}}]}}' ;;
        esac
      fi
      WIRE=$(printf '%s' "$RESPONSE" | sed 's/"/\\"/g')
      printf '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"sess_stub","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"%s"}}}}}}}}\n' "$WIRE"
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"stopReason":"end_turn"}}}}\n' "$id"
      ;;
  esac
done
"#, proposal = proposal_text)).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        script
    }

    fn acp_request(home: &Path) -> AgentExecutionRequest {
        AgentExecutionRequest { target_refs: None, data_home: home.to_path_buf(), goal: "Small goal".into(), human_request: "Review only".into(),
            artifact: json!({"projectId":"project-1","expectedRevision":3}), plan_revision: 1, timeout: Duration::from_secs(15), include_viewport: false, repair_diagnostics: None,
            execution_mode: ExecutionMode::Proposal, tool_grant: None }
    }

    #[test]
    fn acp_viewport_requires_image_capability() {
        let mut request = acp_request(Path::new("unused"));
        assert_eq!(super::acp_prompt(&request, &json!({})).unwrap().len(), 1);
        request.include_viewport = true;
        assert_eq!(super::acp_prompt(&request, &json!({})).unwrap_err().code, "acp_image_unsupported");
        request.artifact["kind"] = json!("creator-story");
        let capabilities = json!({"agentCapabilities":{"promptCapabilities":{"image":true}}});
        assert_eq!(super::acp_prompt(&request, &capabilities).unwrap_err().code, "creator_capture_unavailable");
    }

    #[test]
    #[cfg(unix)]
    fn capability_probe_completes_line_delimited_session_handshake() {
        let home = std::env::temp_dir().join(format!("acp-probe-{}-{}", std::process::id(), line!()));
        std::fs::create_dir_all(&home).unwrap();
        let stub = write_stub_agent(&home, "{}");
        let modes = probe_acp_modes(&stub.into_os_string(), &[]).unwrap();
        assert!(modes.iter().any(|mode| mode["restricted"] == true));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn acp_transport_drives_canned_agent_to_a_proposal() {
        let home = std::env::temp_dir().join(format!("acp-stub-{}-{}", std::process::id(), line!()));
        std::fs::create_dir_all(&home).unwrap();
        let stub = write_stub_agent(&home, r#"{"summary":"Stub proposal","operations":[{"op":"skin.select","skinId":"miami-vice"}]}"#);
        let executor = AcpAgentExecutor { program: stub.into_os_string(), args: Vec::new(), restricted: true, creator_binary: AcpAgentExecutor::default_creator_binary() };
        let proposal = executor.run_acp_with_progress(&acp_request(&home), &AtomicBool::new(false), &noop_progress_callback()).unwrap();
        assert_eq!(proposal["summary"], "Stub proposal");
        assert_eq!(proposal["operations"].as_array().unwrap().len(), 1);
    }

    #[test]
    #[cfg(unix)]
    fn acp_transport_repairs_output_in_the_same_session() {
        let home = std::env::temp_dir().join(format!("acp-repair-{}-{}", std::process::id(), line!()));
        std::fs::create_dir_all(&home).unwrap();
        let stub = write_stub_agent(&home, "repair-fixture");
        let executor = AcpAgentExecutor { program: stub.into_os_string(), args: Vec::new(), restricted: true, creator_binary: AcpAgentExecutor::default_creator_binary() };
        let result = executor.run_acp_with_progress(&acp_request(&home), &AtomicBool::new(false), &noop_progress_callback());
        std::fs::remove_dir_all(home).unwrap();
        assert_eq!(result.unwrap()["summary"], "Corrected");
    }

    #[test]
    #[cfg(unix)]
    fn acp_transport_reports_non_json_output_honestly() {
        let home = std::env::temp_dir().join(format!("acp-stub-{}-{}", std::process::id(), line!()));
        std::fs::create_dir_all(&home).unwrap();
        let stub = write_stub_agent(&home, "plain prose without a proposal");
        let executor = AcpAgentExecutor { program: stub.into_os_string(), args: Vec::new(), restricted: true, creator_binary: AcpAgentExecutor::default_creator_binary() };
        let error = executor.run_acp_with_progress(&acp_request(&home), &AtomicBool::new(false), &noop_progress_callback()).unwrap_err();
        assert_eq!(error.code, "acp_output_invalid");
    }

    #[test]
    #[cfg(unix)]
    fn acp_stdio_streams_bounded_typed_progress_without_agent_text() {
        let home = std::env::temp_dir().join(format!("acp-progress-{}-{}",std::process::id(),line!()));
        std::fs::create_dir_all(&home).unwrap();
        let stub = write_stub_agent(&home,r#"{"summary":"private proposal /tmp/secret","operations":[{"op":"skin.select","skinId":"miami-vice"}]}"#);
        let executor = AcpAgentExecutor { program:stub.into_os_string(),args:Vec::new(),restricted:true,creator_binary:AcpAgentExecutor::default_creator_binary() };
        let updates = Arc::new(Mutex::new(Vec::new()));
        let captured = updates.clone();
        let callback: AgentProgressCallback = Arc::new(move |update| captured.lock().unwrap().push(update));
        let proposal = executor.run_acp_with_progress(&acp_request(&home),&AtomicBool::new(false),&callback).unwrap();
        assert_eq!(proposal["summary"],"private proposal /tmp/secret");
        let updates = updates.lock().unwrap();
        assert!(updates.iter().any(|update| update.kind == "plan"));
        assert!(updates.iter().any(|update| update.kind == "progress"));
        assert!(updates.iter().any(|update| update.kind == "executor-output"));
        let serialized = serde_json::to_string(&updates.iter().map(|update| json!({"kind":update.kind,"summary":update.summary,"data":update.data})).collect::<Vec<_>>()).unwrap();
        assert!(!serialized.contains("private proposal"));
        assert!(!serialized.contains("/tmp/secret"));
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn codex_jsonl_progress_is_typed_and_excludes_message_content() {
        let updates = Arc::new(Mutex::new(Vec::new()));
        let captured = updates.clone();
        let callback: AgentProgressCallback = Arc::new(move |update| captured.lock().unwrap().push(update));
        let input = concat!(
            "{\"type\":\"turn.started\"}\n",
            "{\"type\":\"item.started\",\"item\":{\"type\":\"mcp_tool_call\",\"id\":\"item-1\",\"server\":\"creator\",\"tool\":\"creator_scene_describe\",\"arguments\":{\"path\":\"/private/path\"}}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"mcp_tool_call\",\"id\":\"item-1\",\"tool\":\"creator_scene_describe\",\"result\":{\"secret\":\"raw\"}}}\n",
            "{\"type\":\"item.failed\",\"item\":{\"type\":\"command_execution\",\"id\":\"item-2\",\"command\":\"cat /private/path\",\"aggregated_output\":\"raw\"}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"{\\\"summary\\\":\\\"private\\\",\\\"operations\\\":[]}\"}}\n"
        );
        let output = read_codex_output(std::io::BufReader::new(input.as_bytes()),&callback);
        assert!(extract_agent_text(&output).unwrap().contains("private"));
        let serialized = serde_json::to_string(&updates.lock().unwrap().iter().map(|update| json!({"kind":update.kind,"summary":update.summary,"data":update.data})).collect::<Vec<_>>()).unwrap();
        assert!(!serialized.contains("private"));
        assert!(!serialized.contains("/private/path"));
        assert!(!serialized.contains("raw"));
        let updates = updates.lock().unwrap();
        let calls: Vec<&Value> = updates.iter().map(|update| &update.data["toolCall"]).filter(|call| call.is_object()).collect();
        // started → succeeded 的 MCP 调用按 item id 聚合；失败的命令只按类别记录，不带命令文本。
        assert_eq!(calls.iter().map(|call| format!("{}:{}",call["callId"].as_str().unwrap(),call["status"].as_str().unwrap())).collect::<Vec<_>>(),
            ["item-1:running","item-1:succeeded","item-2:failed"]);
        assert_eq!(calls[1]["tool"],"creator_scene_describe");
        assert_eq!(calls[1]["kind"],"other");
        assert_eq!(calls[2]["tool"],"");
        assert_eq!(calls[2]["kind"],"execute");
    }

    fn tool_call_traces(updates: &[AgentExecutionProgress]) -> Vec<String> {
        updates.iter().filter(|update| update.data["toolCall"].is_object())
            .map(|update| format!("{}:{}",update.data["toolCall"]["callId"].as_str().unwrap_or("-"),update.data["toolCall"]["status"].as_str().unwrap_or("-"))).collect()
    }

    fn capturing_callback() -> (Arc<Mutex<Vec<AgentExecutionProgress>>>, AgentProgressCallback) {
        let updates = Arc::new(Mutex::new(Vec::new()));
        let captured = updates.clone();
        let callback: AgentProgressCallback = Arc::new(move |update| captured.lock().unwrap().push(update));
        (updates, callback)
    }

    fn serialized_updates(updates: &[AgentExecutionProgress]) -> String {
        serde_json::to_string(&updates.iter().map(|update| json!({"kind":update.kind,"summary":update.summary,"data":update.data})).collect::<Vec<_>>()).unwrap()
    }

    #[test]
    fn tool_call_ledger_redacts_labels_emits_only_transitions_and_closes_on_cancel() {
        let (updates, callback) = capturing_callback();
        let mut ledger = ToolCallLedger::new();
        // 标题是带路径的自由文本：不进账本，回退为类别标签。
        ledger.observe_acp(&json!({"sessionUpdate":"tool_call","toolCallId":"call-1","title":"Read /Users/me/secret.env","kind":"read","status":"in_progress","rawInput":{"path":"/Users/me/secret.env"}}),&callback);
        // 同状态重复更新（含流式 content）不重复出事件。
        ledger.observe_acp(&json!({"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"in_progress","content":{"type":"content","text":"raw"}}),&callback);
        ledger.observe_acp(&json!({"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"completed","rawOutput":{"ok":true}}),&callback);
        // 未知 id 的更新先到：按更新内容建档，不丢。
        ledger.observe_acp(&json!({"sessionUpdate":"tool_call_update","toolCallId":"call-2","status":"failed"}),&callback);
        // 非标识符形态的 callId 用 `#` 替身对外呈现，仍按原始键聚合；空 id 忽略。
        ledger.observe_acp(&json!({"sessionUpdate":"tool_call","toolCallId":"../evil id","title":"creator_scene_preview","kind":"other","status":"pending"}),&callback);
        ledger.observe_acp(&json!({"sessionUpdate":"tool_call_update","toolCallId":"../evil id","status":"in_progress"}),&callback);
        ledger.observe_acp(&json!({"sessionUpdate":"tool_call","toolCallId":"","title":"creator_scene_preview"}),&callback);
        ledger.cancel_in_flight(&callback);
        let updates = updates.lock().unwrap();
        let parts: Vec<(String, String)> = tool_call_traces(&updates).iter()
            .map(|trace| { let (id, status) = trace.rsplit_once(':').unwrap(); (id.to_owned(), status.to_owned()) }).collect();
        assert_eq!(parts.len(), 6);
        assert_eq!(parts[..3].iter().map(|(id, status)| format!("{id}:{status}")).collect::<Vec<_>>(),["call-1:running","call-1:succeeded","call-2:failed"]);
        // 替身以放行字符集之外的 `#` 开头，不可能与放行的原始 callId 撞车；同一原始键的更新聚合到同一替身。
        assert!(parts[3].0.starts_with('#')); assert_eq!(parts[3].0, parts[4].0); assert_eq!(parts[4].0, parts[5].0);
        assert_eq!([parts[3].1.as_str(), parts[4].1.as_str(), parts[5].1.as_str()], ["started", "running", "cancelled"]);
        assert!(updates.iter().all(|update| update.kind == "executor-output"));
        let first = &updates[0].data["toolCall"];
        assert_eq!(first["tool"],""); assert_eq!(first["kind"],"read"); assert!(first["durationMs"].is_null());
        let done = &updates[1].data["toolCall"];
        assert_eq!(done["updateCount"],3); assert!(done["durationMs"].as_u64().is_some());
        assert_eq!(updates[1].summary,"Agent 工具调用 read：调用成功");
        assert_eq!(updates[3].summary,"Agent 工具调用 creator_scene_preview：已开始");
        let serialized = serialized_updates(&updates);
        for secret in ["secret.env","/Users/me","raw","evil"] { assert!(!serialized.contains(secret),"{secret}"); }
    }

    #[test]
    fn tool_labels_reject_paths_prose_and_token_shapes_but_keep_real_tool_names() {
        let accepted = ["creator_capabilities_list","mcp__creator__creator_scene_preview","Read","Bash","WebSearch","TodoWrite","base64","H264Encoder","SHA256","call-ok","item-1"];
        for label in accepted { assert_eq!(safe_label(label).as_deref(), Some(label), "{label}"); }
        let rejected = ["", ".env", "/Users/me/secret.env", "Read src/foo.ts", "cat ~/.ssh/id_rsa",
            // token 形态：密钥、哈希、卡号——字符集合法也不能进账本。
            "sk-proj-abc123DEF456ghi789", "AKIAIOSFODNN7EXAMPLE", "d41d8cd98f00b204e9800998ecf8427e", "4111111111111111",
            "ghp_16C7e42F292c6912E7710c838347Ae178B4a"];
        for label in rejected { assert_eq!(safe_label(label), None, "{label}"); }
        assert_eq!(tool_identifier(&json!(123)), None);
        assert_eq!(tool_identifier(&json!("creator_scene_preview")).as_deref(), Some("creator_scene_preview"));
    }

    #[test]
    fn tool_call_state_machine_is_terminal_absorbing_and_records_relabels() {
        let (updates, callback) = capturing_callback();
        let mut ledger = ToolCallLedger::new();
        let acp = |ledger: &mut ToolCallLedger, update: Value| ledger.observe_acp(&update, &callback);
        acp(&mut ledger, json!({"sessionUpdate":"tool_call","toolCallId":"call-1","title":"Bash","kind":"execute","status":"pending"}));
        acp(&mut ledger, json!({"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"in_progress"}));
        acp(&mut ledger, json!({"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"completed"}));
        // 迟到的非终态更新：终态是吸收态，不改回在途，也不出事件。
        acp(&mut ledger, json!({"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"in_progress"}));
        acp(&mut ledger, json!({"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"pending"}));
        // 终态之后的标题细化：元数据更新进账本，状态与时长不变。
        acp(&mut ledger, json!({"sessionUpdate":"tool_call_update","toolCallId":"call-1","title":"Bash_npm_test"}));
        // 终态之间改判是 agent 明确改报最终结果：如实记录。
        acp(&mut ledger, json!({"sessionUpdate":"tool_call","toolCallId":"call-2","title":"creator_scene_preview","status":"failed"}));
        acp(&mut ledger, json!({"sessionUpdate":"tool_call_update","toolCallId":"call-2","status":"completed"}));
        let updates = updates.lock().unwrap();
        assert_eq!(tool_call_traces(&updates),["call-1:started","call-1:running","call-1:succeeded","call-1:succeeded","call-2:failed","call-2:succeeded"]);
        let done = &updates[2].data["toolCall"];
        let relabelled = &updates[3].data["toolCall"];
        assert_eq!(done["tool"],"Bash"); assert_eq!(relabelled["tool"],"Bash_npm_test");
        assert_eq!(relabelled["durationMs"], done["durationMs"]); assert_eq!(relabelled["updateCount"], 6);
        assert_eq!(updates[3].summary,"Agent 工具调用 Bash_npm_test：调用成功");
    }

    #[test]
    fn codex_completed_items_report_failure_from_tool_status_exit_code_and_error() {
        let (updates, callback) = capturing_callback();
        let input = concat!(
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"mcp_tool_call\",\"id\":\"m1\",\"tool\":\"creator_scene_describe\",\"status\":\"failed\"}}\n",
            "{\"type\":\"item.started\",\"item\":{\"type\":\"command_execution\",\"id\":\"c1\",\"command\":\"npm test\"}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"command_execution\",\"id\":\"c1\",\"exit_code\":2,\"aggregated_output\":\"raw\"}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"command_execution\",\"id\":\"c2\",\"exit_code\":0}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"command_execution\",\"id\":\"c3\",\"exit_code\":null}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"mcp_tool_call\",\"id\":\"m2\",\"tool\":\"creator_project_read\",\"status\":\"completed\",\"error\":{\"message\":\"hush\"}}}\n"
        );
        read_codex_output(std::io::BufReader::new(input.as_bytes()),&callback);
        let updates = updates.lock().unwrap();
        // item.completed 只说明条目结束：工具 failed、非零退出码、带 error 字段的都按失败计。
        assert_eq!(tool_call_traces(&updates),["m1:failed","c1:running","c1:failed","c2:succeeded","c3:succeeded","m2:failed"]);
        let serialized = serialized_updates(&updates);
        for secret in ["npm test","raw","hush"] { assert!(!serialized.contains(secret),"{secret}"); }
    }

    #[test]
    fn tool_calls_beyond_the_tracking_cap_are_counted_and_reported_as_truncated() {
        let (updates, callback) = capturing_callback();
        let mut ledger = ToolCallLedger::new();
        for index in 0..(MAX_TRACKED_TOOL_CALLS as u64 + 40) {
            ledger.observe_acp(&json!({"sessionUpdate":"tool_call","toolCallId":format!("call-{index}"),"title":"creator_scene_preview","status":"pending"}),&callback);
        }
        ledger.finish(&callback);
        let updates = updates.lock().unwrap();
        assert_eq!(updates.iter().filter(|update| update.data["toolCall"].is_object()).count(), MAX_TRACKED_TOOL_CALLS);
        // 首次超出、之后每 32 个、结束时的精确计数各发一条标记。
        let markers: Vec<u64> = updates.iter().filter(|update| update.data["toolCallTruncated"].is_object())
            .map(|update| update.data["toolCallTruncated"]["omitted"].as_u64().unwrap()).collect();
        assert_eq!(markers,[1,32,40]);
        let last = updates.last().unwrap();
        assert_eq!(last.data["toolCallTruncated"]["tracked"], MAX_TRACKED_TOOL_CALLS);
        assert!(last.summary.contains("另有 40 次未逐项记录"));
        // 没有超出上限的账本结束时不发截断标记。
        let (quiet, callback) = capturing_callback();
        let mut small = ToolCallLedger::new();
        small.observe_acp(&json!({"sessionUpdate":"tool_call","toolCallId":"call-1","title":"creator_scene_preview","status":"completed"}),&callback);
        small.finish(&callback);
        assert_eq!(quiet.lock().unwrap().len(), 1);
    }

    /// 工具调用桩（POSIX sh）：prompt 后依次报一次成功、一次失败的工具调用；stall 时再报
    /// 一个在途调用后挂起（用于取消路径），否则给出提案。rawInput/title 夹带本地路径，
    /// 用于验证脱敏。
    fn write_tool_call_stub_agent(home: &Path, stall: bool) -> PathBuf {
        let script = home.join("stub-tool-call-agent.sh");
        let proposal = serde_json::to_string(r#"{"summary":"Stub proposal","operations":[{"op":"skin.select","skinId":"miami-vice"}]}"#).unwrap();
        let body = r#"#!/bin/sh
STALL=__STALL__
emit() { printf '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"sess_stub","update":%s}}\n' "$1"; }
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1,"agentCapabilities":{},"authMethods":[]}}\n' "$id"
      ;;
    *'"method":"session/new"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
      printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"sess_stub","modes":{"currentModeId":"plan","availableModes":[{"id":"plan"}]}}}\n' "$id"
      ;;
    *'"method":"session/prompt"'*)
      id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
      emit '{"sessionUpdate":"tool_call","toolCallId":"call-ok","title":"creator_capabilities_list","kind":"read","status":"pending","rawInput":{"path":"/private/creator-home/secret.env"}}'
      emit '{"sessionUpdate":"tool_call_update","toolCallId":"call-ok","status":"in_progress"}'
      emit '{"sessionUpdate":"tool_call_update","toolCallId":"call-ok","status":"completed","rawOutput":{"secret":"hush"}}'
      emit '{"sessionUpdate":"tool_call","toolCallId":"call-fail","title":"Read /private/creator-home/secret.env","kind":"read","status":"in_progress","rawInput":{"path":"/private/creator-home/secret.env"}}'
      emit '{"sessionUpdate":"tool_call_update","toolCallId":"call-fail","status":"failed"}'
      if [ "$STALL" = "1" ]; then
        emit '{"sessionUpdate":"tool_call","toolCallId":"call-live","title":"creator_scene_preview","kind":"execute","status":"in_progress"}'
        sleep 30
      fi
      emit '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":__PROPOSAL__}}'
      printf '{"jsonrpc":"2.0","id":%s,"result":{"stopReason":"end_turn"}}\n' "$id"
      ;;
  esac
done
"#.replace("__STALL__", if stall { "1" } else { "0" }).replace("__PROPOSAL__", &proposal);
        std::fs::write(&script, body).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        script
    }

    #[test]
    #[cfg(unix)]
    fn acp_transport_projects_tool_calls_without_leaking_paths_or_raw_payloads() {
        let home = std::env::temp_dir().join(format!("acp-tools-{}-{}",std::process::id(),line!()));
        std::fs::create_dir_all(&home).unwrap();
        let stub = write_tool_call_stub_agent(&home,false);
        let executor = AcpAgentExecutor { program:stub.into_os_string(),args:Vec::new(),restricted:true,creator_binary:AcpAgentExecutor::default_creator_binary() };
        let updates = Arc::new(Mutex::new(Vec::new()));
        let captured = updates.clone();
        let callback: AgentProgressCallback = Arc::new(move |update| captured.lock().unwrap().push(update));
        let proposal = executor.run_acp_with_progress(&acp_request(&home),&AtomicBool::new(false),&callback).unwrap();
        assert_eq!(proposal["summary"],"Stub proposal");
        let updates = updates.lock().unwrap();
        // 每条快照自包含：UI 取最新即可还原 started → running → succeeded / failed 生命周期。
        assert_eq!(tool_call_traces(&updates),["call-ok:started","call-ok:running","call-ok:succeeded","call-fail:running","call-fail:failed"]);
        let calls: Vec<&AgentExecutionProgress> = updates.iter().filter(|update| update.data["toolCall"].is_object()).collect();
        let ok = &calls[2].data["toolCall"];
        assert_eq!(ok["tool"],"creator_capabilities_list"); assert_eq!(ok["kind"],"read"); assert_eq!(ok["updateCount"],3);
        assert!(ok["durationMs"].as_u64().is_some());
        assert!(calls[0].data["toolCall"]["durationMs"].is_null());
        // 自由文本标题（含本地路径）回退为类别。
        assert_eq!(calls[3].data["toolCall"]["tool"],""); assert_eq!(calls[3].data["toolCall"]["kind"],"read");
        assert_eq!(calls[4].summary,"Agent 工具调用 read：调用失败");
        let serialized = serde_json::to_string(&updates.iter().map(|update| json!({"kind":update.kind,"summary":update.summary,"data":update.data})).collect::<Vec<_>>()).unwrap();
        for secret in ["secret.env","/private/creator-home","rawInput","rawOutput","hush"] { assert!(!serialized.contains(secret),"{secret}"); }
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn tool_driven_acp_allows_once_only_for_correlated_creator_mcp_calls() {
        let mut ledger = ToolCallLedger::new();
        let callback = noop_progress_callback();
        ledger.observe_acp(&json!({"toolCallId":"creator-call","title":"mcp.creator.creator_city_scene_preview",
            "kind":"execute","status":"in_progress"}), &callback);
        let mut params = json!({"sessionId":"session-1","toolCall":{"toolCallId":"creator-call"},
            "_meta":{"is_mcp_tool_approval":true},"options":[{"kind":"allow_always","optionId":"always"},
                {"kind":"allow_once","optionId":"once"},{"kind":"reject_once","optionId":"deny"}]});
        let outcome = |params: &Value, granted| AcpAgentExecutor::permission_outcome(params, "session-1", granted, &ledger);
        assert_eq!(outcome(&params, true)["optionId"], "once");
        assert_eq!(outcome(&params, false)["optionId"], "deny");
        params["sessionId"] = json!("other-session");
        assert_eq!(outcome(&params, true)["optionId"], "deny");
        params["sessionId"] = json!("session-1");
        params["toolCall"]["toolCallId"] = json!("unknown-call");
        assert_eq!(outcome(&params, true)["optionId"], "deny");
        params["toolCall"]["toolCallId"] = json!("creator-call");
        params["_meta"] = json!({});
        assert_eq!(outcome(&params, true)["optionId"], "deny");
    }

    #[test]
    #[cfg(unix)]
    fn acp_cancellation_closes_in_flight_tool_calls_as_cancelled() {
        let home = std::env::temp_dir().join(format!("acp-tools-cancel-{}-{}",std::process::id(),line!()));
        std::fs::create_dir_all(&home).unwrap();
        let stub = write_tool_call_stub_agent(&home,true);
        let executor = AcpAgentExecutor { program:stub.into_os_string(),args:Vec::new(),restricted:true,creator_binary:AcpAgentExecutor::default_creator_binary() };
        let cancelled = Arc::new(AtomicBool::new(false));
        let updates = Arc::new(Mutex::new(Vec::new()));
        let running_seen = Arc::new(AtomicBool::new(false));
        let worker = { let (executor,cancelled,updates,running_seen,home) = (executor,cancelled.clone(),updates.clone(),running_seen.clone(),home.clone());
            std::thread::spawn(move || {
                let captured = updates; let seen = running_seen;
                let callback: AgentProgressCallback = Arc::new(move |update| {
                    if update.data["toolCall"]["callId"] == "call-live" { seen.store(true,Ordering::Relaxed); }
                    captured.lock().unwrap().push(update);
                });
                executor.run_acp_with_progress(&acp_request(&home),&cancelled,&callback)
            })
        };
        // 等桩报出在途调用再取消：此后 agent 不再有任何输出，终态只能由宿主如实补齐。
        let deadline = Instant::now() + Duration::from_secs(10);
        while !running_seen.load(Ordering::Relaxed) && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(20)); }
        assert!(running_seen.load(Ordering::Relaxed),"stub never reported the in-flight tool call");
        cancelled.store(true,Ordering::Relaxed);
        assert_eq!(worker.join().unwrap().unwrap_err().code,"acp_cancelled");
        let updates = updates.lock().unwrap();
        assert_eq!(tool_call_traces(&updates).last().map(String::as_str),Some("call-live:cancelled"));
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn prompt_and_config_never_expose_paths_or_write_capabilities() {
        let home = std::env::temp_dir().join("private-creator-home");
        let request = AgentExecutionRequest { target_refs: None, data_home: home.clone(), goal: "Small goal".into(), human_request: "Review only".into(),
            artifact: json!({"projectId":"project-1","expectedRevision":3}), plan_revision: 1, timeout: Duration::from_secs(1), include_viewport: false, repair_diagnostics: None,
            execution_mode: ExecutionMode::Proposal, tool_grant: None };
        let prompt = execution_prompt(&request);
        assert!(!prompt.contains(home.to_string_lossy().as_ref()));
        assert!(prompt.contains("Do not commit, publish, install, write files"));
        let config = mcp_config_args(&std::env::current_exe().unwrap_or_else(|_| std::path::PathBuf::from("agent-vitals")), &home).join(&OsString::from(" "));
        let config = config.to_string_lossy();
        assert!(!config.contains("allow-local-writes"));
        assert!(config.contains("data-mcp"));
    }

    #[test]
    fn acp_prompt_errors_classify_billing_and_auth_upstream() {
        let billing = super::classify_acp_prompt_error(r#"Internal error: API Error: 402 {"error":{"message":"billing checked pre-consume quota: 余额不足","type":"insufficient_balance"}}"#);
        assert_eq!(billing.code, "acp_quota_exhausted");
        let chinese_billing = super::classify_acp_prompt_error(
            "ProviderBusinessError: 余额不足或无可用资源包,请充值。\n  code: 'PROVIDER_BUSINESS_ERROR',\n  providerCode: '1113',\n  providerId: 'bigmodel-standard-api'",
        );
        assert_eq!(chinese_billing.code, "acp_quota_exhausted");
        let auth = super::classify_acp_prompt_error("Internal error: API Error: 401 invalid api key");
        assert_eq!(auth.code, "acp_auth_required");
        let plain = super::classify_acp_prompt_error("upstream blew up");
        assert_eq!(plain.code, "acp_failed");
        assert!(plain.message.contains("upstream blew up"));
    }

    #[test]
    fn codex_failure_classification_types_quota_and_auth_separately() {
        let (quota_code, quota_message) = super::classify_codex_failure(
            br#"{"type":"turn.failed","error":{"message":"You've hit your usage limit. Upgrade or try again at Nov 23rd, 2026 1:07 AM."}}"#,
            b"",
        );
        assert_eq!(quota_code, "codex_quota_exhausted");
        assert!(quota_message.contains("Nov 23rd, 2026"), "recovery time should surface: {quota_message}");
        let (auth_code, _) = super::classify_codex_failure(b"", b"error: Not logged in");
        assert_eq!(auth_code, "codex_auth_expired");
        let (plain_code, plain_message) = super::classify_codex_failure(b"", b"boom\nsegfault");
        assert_eq!(plain_code, "codex_failed");
        assert!(plain_message.contains("segfault"), "stderr tail should surface: {plain_message}");
    }

    #[test]
    fn codex_jsonl_requires_nonempty_json_proposal() {
        let proposal = json!({"summary":"Preview proposed","operations":[{"op":"skin.select","skinId":"miami-vice"}]});
        let event = json!({"type":"item.completed","item":{"type":"agent_message","text":proposal.to_string()}});
        let text = extract_agent_text(event.to_string().as_bytes()).unwrap();
        let surrounding = format!("Preview tool returned {{\"previewId\":\"receipt\"}}.\n```json\n{text}\n```");
        let proposal = parse_proposal(&surrounding).unwrap();
        assert!(parse_proposal(&format!("{text}\n{text}")).is_err());
        assert_eq!(proposal["summary"], "Preview proposed");
        assert!(parse_proposal("not json").is_err());
        assert!(extract_agent_text(b"{}").is_err());
    }

    #[test]
    fn acp_probe_entry_declares_tool_driven_support() {
        // COMM-02.1 迁移阶段 C：能力声明按通道路由——ACP 通道支持工具驱动，
        // codex 通道不支持（与 select_executor 的 acp/acp:* 限定一致）。
        let entry = super::acp_probe_entry(
            &super::AcpRegistryEntry { id: "claude-code".into(), name: "Claude Code".into(),
                program: "claude-code-acp".into(), args: Vec::new() },
            true, false,
            vec![json!({"id": "plan", "restricted": true, "label": "Plan"})],
            "probe".into());
        assert_eq!(entry["id"], "acp:claude-code");
        assert_eq!(entry["toolDriven"], true);
    }

    #[test]
    fn acp_modes_probe_reads_plan_and_full_access_tiers() {
        let modes = super::acp_modes_from_session(&json!({"modes":{"currentModeId":"plan",
            "availableModes":[{"id":"plan","name":"Plan Mode"},{"id":"bypassPermissions","name":"Bypass"}]}}));
        assert_eq!(modes.len(), 2);
        assert_eq!(modes[0]["id"], "plan");
        assert_eq!(modes[0]["restricted"], true);
        assert_eq!(modes[0]["current"], true);
        assert_eq!(modes[1]["id"], "bypassPermissions");
        assert_eq!(modes[1]["restricted"], false);
        assert_eq!(modes[1]["current"], false);
        let empty = super::acp_modes_from_session(&json!({}));
        assert!(empty.is_empty());
    }

    /// R3 执行模式门控：codex exec 没有审批处理者，restricted 请求必须被如实拒绝
    /// （executor_mode_unsupported），full-access 才放行。
    #[test]
    fn executor_mode_gate_blocks_codex_restricted() {
        let home = std::env::temp_dir().join(format!("executor-mode-gate-{}-{}", std::process::id(), line!()));
        std::fs::create_dir_all(&home).unwrap();
        let payload = json!({"executor":"codex","mode":"restricted"});
        let error = match super::select_executor(&payload, &home, None, "restricted") {
            Err(error) => error,
            Ok(_) => panic!("codex restricted request must be rejected by the mode gate"),
        };
        assert_eq!(error.code, "executor_mode_unsupported");
        assert!(error.message.contains("受限模式"), "rejection should explain the gate: {}", error.message);
        // 门控只挡受限档；显式 full-access 仍可走 codex。
        let full_access = super::select_executor(&payload, &home, None, "full-access").unwrap();
        let _ = full_access;
        let _ = std::fs::remove_dir_all(home);
    }

    pub struct FakeExecutor {
        pub response: Mutex<Option<Result<AgentExecutionSuccess, ToolError>>>,
    }
    impl FakeExecutor {
        pub fn success() -> Self {
            Self { response: Mutex::new(Some(Ok(AgentExecutionSuccess { summary: "Fake preview".into(), preview: json!({"previewId":"preview-fake","baseRevision":3,"diff":[]}) }))) }
        }
        pub fn failure(code: &'static str) -> Self {
            Self { response: Mutex::new(Some(Err(ToolError::new(code, "Fake executor failure.")))) }
        }
        /// PR10：code-game 执行器回块携带真实指认的密封构建 id（宿主独立核对）。
        pub fn code_game(build_id: &str) -> Self {
            Self { response: Mutex::new(Some(Ok(AgentExecutionSuccess { summary: "Fake code game build".into(), preview: json!({"buildId":build_id}) }))) }
        }
    }
    impl CreatorAgentExecutor for FakeExecutor {
        fn execute(&self, request: AgentExecutionRequest, cancelled: &AtomicBool) -> Result<AgentExecutionSuccess, ToolError> {
            // PR10：code-game 工件的 expectedRevision 是内容摘要（字符串），数字
            // 断言只对数字修订号工件保持。
            if request.artifact["expectedRevision"].is_u64() { assert_eq!(request.artifact["expectedRevision"], 3); }
            if cancelled.load(Ordering::Relaxed) { return Err(ToolError::new("codex_cancelled", "Cancelled by test.")); }
            self.response.lock().unwrap().take().unwrap()
        }
        fn execute_with_progress(&self, request: AgentExecutionRequest, cancelled: &AtomicBool, callback: &AgentProgressCallback) -> Result<AgentExecutionSuccess, ToolError> {
            progress(callback,"progress","Fake executor 已报告进度",json!({"code":"other","percent":50}));
            self.execute(request,cancelled)
        }
    }

    #[test]
    fn execution_prompt_binds_structured_target_refs() {
        let home = std::env::temp_dir().join(format!("prompt-targets-{}", std::process::id()));
        let request = AgentExecutionRequest { target_refs: Some(serde_json::json!([
            {"entityId":"barrier-3","entityKind":"collider","previewId":"preview-a","projectRevision":4,"cityRevision":8,"worldRevision":"world-v3"},
        ])), data_home: home, goal: "把路障移上桥".into(), human_request: "把路障移上桥".into(),
            artifact: serde_json::json!({"kind":"creator-project","projectId":"project-1","expectedRevision":4}),
            plan_revision: 1, timeout: Duration::from_secs(15), include_viewport: false, repair_diagnostics: None,
            execution_mode: ExecutionMode::Proposal, tool_grant: None };
        let prompt = execution_prompt(&request);
        assert!(prompt.contains("Target objects (Host-bound identity"), "结构化目标块应出现在简报中");
        assert!(prompt.contains("\"entityId\":\"barrier-3\""), "目标身份应逐字进入简报");
        let bare = AgentExecutionRequest { target_refs: None, ..request };
        assert!(execution_prompt(&bare).contains("No structured target objects are bound"), "无绑定时应如实说明");
    }

    /// PR10：code-game 任务的执行简报必须携带 CODE GAME 工作区绑定（workspaceId、
    /// 基线摘要逐字出现）与候选工作流指令；只读红线保持不变。
    #[test]
    fn execution_prompt_carries_the_code_game_binding() {
        let home = std::env::temp_dir().join(format!("prompt-code-game-{}", std::process::id()));
        let digest = "a".repeat(64);
        let request = AgentExecutionRequest { target_refs: None, data_home: home.clone(), goal: "给塔防加一个暂停按钮".into(), human_request: "给塔防加一个暂停按钮".into(),
            artifact: serde_json::json!({"kind":"code-game","workspaceId":"gws-0123456789abcdef","expectedRevision":digest}),
            plan_revision: 1, timeout: Duration::from_secs(15), include_viewport: false, repair_diagnostics: None,
            execution_mode: ExecutionMode::Proposal, tool_grant: None };
        let prompt = execution_prompt(&request);
        assert!(prompt.contains("CODE GAME workspace"), "简报应说明这是 CODE GAME 工作区任务");
        assert!(prompt.contains("gws-0123456789abcdef"), "workspaceId 应逐字进入简报");
        assert!(prompt.contains(digest.as_str()), "基线内容摘要应逐字进入简报");
        assert!(prompt.contains("creator_code_candidate_create"), "候选工作流指令应出现在简报");
        assert!(prompt.contains("creator_code_test_record"), "buildId 指认的核对入口应出现在简报");
        assert!(prompt.contains("Do not commit, publish, install, write files"), "只读红线保持不变");
        assert!(!prompt.contains(home.to_string_lossy().as_ref()), "简报不得携带路径");
    }

    /// PR10：code-game 提案的有效载荷是 buildId（与 operations/game/document 并列）。
    #[test]
    fn code_game_proposals_accept_a_build_id_payload() {
        let proposal = super::parse_proposal(r#"前置说明。{"summary":"候选已通过无头测试","buildId":"b64hex"}"#).unwrap();
        assert_eq!(proposal["buildId"], "b64hex");
        assert!(super::parse_proposal(r#"{"summary":"只有总结没有载荷"}"#).is_err());
    }

    /// PR11：修复轮简报——上一轮失败事实与冻结标准红线逐字进入 prompt；首轮
    /// （repair_diagnostics=None）不携带修复块。
    #[test]
    fn execution_prompt_carries_repair_diagnostics_and_the_frozen_criteria_line() {
        let home = std::env::temp_dir().join(format!("prompt-repair-{}", std::process::id()));
        let digest = "a".repeat(64);
        let request = AgentExecutionRequest { target_refs: None, data_home: home.clone(), goal: "g".into(), human_request: "g".into(),
            artifact: serde_json::json!({"kind":"code-game","workspaceId":"gws-0123456789abcdef","expectedRevision":digest}),
            plan_revision: 1, timeout: Duration::from_secs(15), include_viewport: false,
            repair_diagnostics: Some(serde_json::json!({
                "attempt":2,"maxRepairRounds":3,"criteriaRevision":"sha256:abc",
                "lastFailure":{"attempt":1,"code":"creator_task_test_not_passed","verdict":"failed",
                    "assertions":[{"id":"a","status":"failed"}]}})) ,
            execution_mode: ExecutionMode::Proposal, tool_grant: None };
        let prompt = execution_prompt(&request);
        assert!(prompt.contains("REPAIR ROUND"), "修复轮标记应出现在简报");
        assert!(prompt.contains("attempt 2"), "轮次应进入简报");
        assert!(prompt.contains("sha256:abc"), "冻结标准版本摘要应进入简报");
        assert!(prompt.contains("creator_task_test_not_passed"), "上一轮失败事实应进入简报");
        assert!(prompt.contains("FROZEN"), "标准冻结红线应出现在简报");
        assert!(prompt.contains("creator_code_candidate_status"), "修复指引应指向候选工作流");
        assert!(prompt.contains("Do not commit, publish, install, write files"), "只读红线保持不变");
        assert!(!prompt.contains(home.to_string_lossy().as_ref()), "简报不得携带路径");
        let bare = AgentExecutionRequest { repair_diagnostics: None, ..request };
        assert!(!execution_prompt(&bare).contains("REPAIR ROUND"), "首轮不携带修复块");
        let _ = std::fs::remove_dir_all(home);
    }
}

