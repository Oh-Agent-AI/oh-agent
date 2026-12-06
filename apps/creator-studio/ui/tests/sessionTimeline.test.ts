import test from "node:test";
import assert from "node:assert/strict";
import { parseStudioSessionHistory, parseStudioToolCall, parseStudioToolCallTruncation, resolveSessionStatus, sessionStatusLabel, studioSessionTaskFromTask } from "../src/contracts/studioTask.ts";
import type { StudioTaskEvidence } from "../src/contracts/studioTask.ts";
import { buildSessionTimelineRows, eventTrust, foldActiveEvents, latestRenderEvidence, projectToolCallTruncation, projectToolCalls, settleLine, toolCallDisplayStatus, toolCallLabel, toolCallStatusLabel, toolCallTruncationNote, turnOutcome, turnOutcomeLabel } from "../src/features/agent/sessionTimeline.ts";

const historyTask = (taskId: string, phase: string) => ({ taskId, phase, humanRequest: `需求 ${taskId}`, artifactKind: "creator-project", expectedRevision: 3, updatedAtMs: 100 });
const event = (eventId: number, kind: string, summary: string) => ({ eventId, taskId: "t-active", seq: eventId, kind, source: "studio", trustLevel: "host-observed", summary, data: null, createdAtMs: eventId });
/** 执行器上报的工具调用快照事件（宿主已脱敏的 data.toolCall 形状）。 */
const toolEvent = (eventId: number, callId: string, status: string, extra: Record<string, unknown> = {}) => ({ eventId, taskId: "t-active", seq: eventId, kind: "executor-output", source: "acp:stub", trustLevel: "agent-reported",
  summary: "Agent 工具调用 creator_scene_preview", createdAtMs: 1000 + eventId,
  data: { toolCall: { callId, tool: "creator_scene_preview", kind: "execute", status, startedAtMs: eventId * 10, durationMs: status === "succeeded" ? 5 : null, updateCount: 1, ...extra } } });
const trace = (calls: readonly { callId: string; status: string; durationMs: number | null }[]) => calls.map(call => [call.callId, call.status, call.durationMs]);

test("session history parsing is bounded, typed, and tolerant of old hosts", () => {
  const parsed = parseStudioSessionHistory({ tasks: [historyTask("t-2", "accepted"), historyTask("t-1", "failed")], tasksTruncated: true });
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.tasks[0].phase, "accepted");
  assert.equal(parsed.tasks[1].taskId, "t-1");
  assert.equal(parsed.tasks[0].expectedRevision, 3);
  // 旧宿主没有 tasks 字段：按空历史处理，不抛错。
  assert.deepEqual(parseStudioSessionHistory({}), { tasks: [], truncated: false });
  assert.equal(parseStudioSessionHistory({ tasks: [{ taskId: "t-3", phase: "nonsense", humanRequest: "x" }] }).tasks[0].phase, "unknown");
  assert.throws(() => parseStudioSessionHistory({ tasks: [{ phase: "failed" }] }), /creator_session_invalid/);
});

test("turn outcomes map terminal phases and keep open phases honest", () => {
  assert.equal(turnOutcome("accepted").state, "saved");
  assert.equal(turnOutcome("failed").state, "failed");
  assert.equal(turnOutcome("cancelled").state, "cancelled");
  assert.equal(turnOutcome("rejected").state, "rejected");
  assert.equal(turnOutcome("executing").state, "open");
  assert.equal(turnOutcomeLabel.open, "未完成");
});

test("timeline rows render oldest-first, exclude the active task from history, and mark truncation", () => {
  const rows = buildSessionTimelineRows({
    history: [historyTask("t-new", "awaiting-review"), historyTask("t-old", "accepted")],
    truncated: true,
    activeTask: { taskId: "t-new", phase: "awaiting-review", humanRequest: "需求 t-new" },
    events: [],
    subscriptionStatus: "live",
  });
  assert.equal(rows[0].kind, "truncated");
  assert.deepEqual(rows[1], { kind: "turn", taskId: "t-old", humanRequest: "需求 t-old", outcome: { state: "saved" } });
  // 活动任务不重复出现在历史里，而是 turn + active 槽位成对出现。
  assert.deepEqual(rows[2], { kind: "turn", taskId: "t-new", humanRequest: "需求 t-new", outcome: { state: "open" } });
  assert.equal(rows[3].kind, "active");
  const settles = rows.filter(row => row.kind === "settle");
  assert.equal(settles.length, 1);
  assert.equal(settles[0].label, "已生成修改");
});

test("settle lines separate live execution from reconnection and terminal phases", () => {
  const executing = { taskId: "t-active", phase: "executing" as const };
  const live = settleLine(executing, [event(1, "progress", "读取世界"), event(2, "progress", "重建布局")], "live");
  assert.equal(live?.tone, "working");
  assert.equal(live?.detail, "重建布局");
  const reconnecting = settleLine(executing, [], "reconnecting");
  assert.equal(reconnecting?.detail, "正在重连事件流…");
  assert.equal(settleLine(executing, [], "idle")?.detail, null);
  assert.equal(settleLine({ taskId: "t", phase: "accepted" }, [], "live"), null);
  assert.equal(settleLine(null, [], "live"), null);
});

test("active event fold keeps failures visible and folds progress into one summary", () => {
  const fold = foldActiveEvents([
    event(1, "progress", "第一步"), event(2, "progress", "第二步"), event(3, "executor-output", "工具输出"),
    event(4, "failure", "预览校验失败"),
  ]);
  assert.equal(fold.failures.length, 1);
  assert.equal(fold.failures[0], "预览校验失败");
  assert.equal(fold.latest, "工具输出");
  assert.equal(fold.foldCount, 2);
  assert.deepEqual(foldActiveEvents([]), { foldCount: 0, latest: null, failures: [] });
});

test("studioSessionTaskFromTask snapshots the active task for the in-session history", () => {
  const task = { taskId: "t-9", phase: "awaiting-review" as const, humanRequest: "把出租车移到桥上",
    artifact: { kind: "creator-project" as const, projectId: "project-1", expectedRevision: 7 } };
  const entry = studioSessionTaskFromTask(task);
  assert.equal(entry.taskId, "t-9");
  assert.equal(entry.phase, "awaiting-review");
  assert.equal(entry.artifactKind, "creator-project");
  assert.equal(entry.expectedRevision, 7);
  assert.equal(typeof entry.updatedAtMs, "number");
});

test("tool call snapshots are parsed tolerantly: malformed shapes return null and never throw", () => {
  const snapshot = (toolCall: unknown, eventId = 1) => ({ eventId, seq: eventId, data: { toolCall } });
  assert.equal(parseStudioToolCall({ eventId: 1, seq: 1, data: null }), null);
  assert.equal(parseStudioToolCall(snapshot("nope")), null);
  assert.equal(parseStudioToolCall(snapshot({ callId: "", tool: "t", status: "running", startedAtMs: 0, durationMs: null, updateCount: 1 })), null);
  // 未知状态、负数、超长标识与缺失时长字段一律拒绝，不拖垮事件批次。
  assert.equal(parseStudioToolCall(snapshot({ callId: "c", tool: "t", status: "paused", startedAtMs: 0, durationMs: null, updateCount: 1 })), null);
  assert.equal(parseStudioToolCall(snapshot({ callId: "c", tool: "t", status: "running", startedAtMs: -1, durationMs: null, updateCount: 1 })), null);
  assert.equal(parseStudioToolCall(snapshot({ callId: "c", tool: "t", status: "running", startedAtMs: 0, durationMs: null })), null);
  // durationMs 字段本身缺失要拒绝；但非终态调用的 durationMs: null 是合法的（见下方 running 用例）。
  assert.equal(parseStudioToolCall(snapshot({ callId: "c", tool: "t", status: "running", startedAtMs: 0, updateCount: 1 })), null);
  assert.equal(parseStudioToolCall(snapshot({ callId: "c", tool: "t", status: "running", startedAtMs: 0, durationMs: "120", updateCount: 1 })), null);
  assert.equal(parseStudioToolCall(snapshot({ callId: "x".repeat(129), tool: "t", status: "running", startedAtMs: 0, durationMs: null, updateCount: 1 })), null);
  assert.deepEqual(parseStudioToolCall(toolEvent(3, "call-1", "succeeded")),
    { callId: "call-1", tool: "creator_scene_preview", kind: "execute", status: "succeeded", startedAtMs: 30, durationMs: 5, updateCount: 1, eventId: 3, seq: 3 });
  // 未知类别如实降级为 unknown，不冒充已知类别。
  assert.equal(parseStudioToolCall(toolEvent(1, "c", "running", { kind: "exfiltrate" }))?.kind, "unknown");
});

test("tool call projection keeps the latest snapshot per call across replay, reordering and window trimming", () => {
  const started = toolEvent(1, "a", "running");
  const done = toolEvent(2, "a", "succeeded", { durationMs: 120 });
  const failed = toolEvent(3, "b", "failed", { durationMs: 40, startedAtMs: 50 });
  const baseline = projectToolCalls([started, done, failed]);
  assert.deepEqual(trace(baseline), [["a", "succeeded", 120], ["b", "failed", 40]]);
  assert.deepEqual(trace(projectToolCalls([failed, done, started])), trace(baseline)); // 逆序到达
  assert.deepEqual(trace(projectToolCalls([started, done, started, failed, done])), trace(baseline)); // 重复投递
  assert.deepEqual(trace(projectToolCalls([started, done, failed, ...[started, done, failed]])), trace(baseline)); // 重连重放整批
  // 事件窗口裁掉早期 started/running 快照：终态快照自包含，生命周期结论不变。
  assert.deepEqual(trace(projectToolCalls([done, failed])), trace(baseline));
  // 非工具事件（Host 观察、失败）不参与投影。
  assert.deepEqual(trace(projectToolCalls([event(9, "failure", "预览校验失败"), started, done, failed])), trace(baseline));
  assert.deepEqual(projectToolCalls([]), []);
  assert.ok(Object.isFrozen(baseline));
});

test("tool call projection never lets a non-terminal snapshot overwrite a finished call", () => {
  // 与宿主状态机同一条规则（终态是吸收态），兜住旧宿主已落库的乱序事件。
  const late = projectToolCalls([toolEvent(1, "a", "running"), toolEvent(2, "a", "succeeded", { durationMs: 9 }), toolEvent(3, "a", "running"), toolEvent(4, "a", "started")]);
  assert.deepEqual(trace(late), [["a", "succeeded", 9]]);
  // 终态之间改判（宿主允许 agent 明确改报最终结果）与状态不变时的标题细化，都照常取最新。
  const relabelled = projectToolCalls([
    toolEvent(1, "a", "running", { tool: "Bash" }), toolEvent(2, "a", "running", { tool: "Bash_npm_test" }),
    toolEvent(3, "a", "failed", { durationMs: 4, tool: "Bash_npm_test" }), toolEvent(4, "a", "succeeded", { durationMs: 6, tool: "Bash_npm_test" }),
  ]);
  assert.deepEqual(trace(relabelled), [["a", "succeeded", 6]]);
  assert.equal(relabelled[0].tool, "Bash_npm_test");
});

test("tool call truncation markers are parsed tolerantly and projected to the latest exact count", () => {
  const marker = (eventId: number, omitted: unknown, tracked: unknown = 256) => ({ eventId, taskId: "t-active", seq: eventId, kind: "progress", source: "acp:stub", trustLevel: "agent-reported",
    summary: "工具调用超过跟踪上限", createdAtMs: eventId, data: { toolCallTruncated: { tracked, omitted } } });
  assert.equal(parseStudioToolCallTruncation({ eventId: 1, seq: 1, data: null }), null);
  assert.equal(parseStudioToolCallTruncation({ eventId: 1, seq: 1, data: { toolCallTruncated: { tracked: 256 } } }), null);
  assert.equal(parseStudioToolCallTruncation({ eventId: 1, seq: 1, data: { toolCallTruncated: { tracked: 0, omitted: 3 } } }), null);
  assert.equal(parseStudioToolCallTruncation({ eventId: 1, seq: 1, data: { toolCallTruncated: { tracked: 256, omitted: -1 } } }), null);
  // 节流期间的中间计数（1、32）之后，执行结束时的精确计数（40）胜出。
  assert.deepEqual(projectToolCallTruncation([marker(2, 32), marker(1, 1), marker(3, 40)]), { tracked: 256, omitted: 40, eventId: 3, seq: 3 });
  assert.equal(projectToolCallTruncation([]), null);
  // 截断说明区分两个数字：宿主的跟踪上限，以及 Studio 事件窗口裁掉了多少更早的快照。
  const truncation = { tracked: 256, omitted: 40, eventId: 3, seq: 3 };
  assert.equal(toolCallTruncationNote(truncation, 256), "另有 40 次未逐项记录");
  assert.equal(toolCallTruncationNote(truncation, 100), "另有 40 次未逐项记录，列表只显示最近 100 次");
  assert.equal(toolCallTruncationNote(truncation, 0), "另有 40 次未逐项记录，更早的调用已移出当前事件窗口");
});

test("tool call display status reports dangling calls honestly once the executor has stopped", () => {
  assert.equal(toolCallDisplayStatus({ status: "running" }, "executing"), "running");
  // 执行器流已结束而 agent 没有上报终态：显示「未上报结果」，不冒充成功或失败。
  for (const phase of ["awaiting-review", "accepted", "failed", "cancelled", "validating"] as const) {
    assert.equal(toolCallDisplayStatus({ status: "running" }, phase), "unreported");
  }
  // 已终态的调用不受相位影响。
  assert.equal(toolCallDisplayStatus({ status: "succeeded" }, "accepted"), "succeeded");
  assert.equal(toolCallDisplayStatus({ status: "cancelled" }, "cancelled"), "cancelled");
  assert.equal(toolCallStatusLabel.unreported, "未上报结果");
  assert.equal(toolCallStatusLabel.failed, "调用失败");
  // 自由文本标题被宿主回退后，按类别称呼。
  assert.equal(toolCallLabel({ tool: "creator_scene_preview", kind: "execute" }), "creator_scene_preview");
  assert.equal(toolCallLabel({ tool: "", kind: "read" }), "读取");
});

test("event trust labels keep agent-reported output apart from host-observed facts", () => {
  assert.deepEqual(eventTrust("agent-reported"), { kind: "agent", label: "Agent" });
  assert.deepEqual(eventTrust("host-observed"), { kind: "host", label: "Host" });
  assert.equal(eventTrust("creator-declared").kind, "studio");
  assert.equal(eventTrust("city-client-reported").kind, "client");
  // 未知信任级如实显示原值，不归入任何已知来源。
  assert.deepEqual(eventTrust("mystery-level"), { kind: "other", label: "mystery-level" });
  assert.equal(eventTrust("").label, "未标注");
});

test("session row status follows the T3 priority: awaiting-confirmation > failed > working > settled > idle", () => {
  assert.equal(resolveSessionStatus({ phase: "awaiting-review" }), "awaiting-confirmation");
  assert.equal(resolveSessionStatus({ phase: "failed" }), "failed");
  for (const phase of ["planning", "awaiting-plan-approval", "ready", "executing", "validating"]) {
    assert.equal(resolveSessionStatus({ phase }), "working");
  }
  for (const phase of ["accepted", "rejected", "cancelled"]) {
    assert.equal(resolveSessionStatus({ phase }), "settled");
  }
  assert.equal(resolveSessionStatus(null), "idle");
  assert.equal(resolveSessionStatus({ phase: "mystery" }), "idle");
  assert.equal(sessionStatusLabel["awaiting-confirmation"], "等待确认");
  assert.equal(sessionStatusLabel.failed, "失败");
  assert.equal(sessionStatusLabel.settled, "已结束");
});

test("render receipt evidence projects the latest host-observed row for the panel", () => {
  const evidence = (kind: string, trustLevel: string, data: unknown, eventId = 1): StudioTaskEvidence =>
    ({ evidenceId: `ev-${eventId}`, planRevision: 1, stepId: null, criterionId: "c", kind, trustLevel, summary: "s", data, createdAtMs: eventId });
  const good = { cityId: "city-1", candidateId: "cand-1", candidateRevision: 2, baseRevision: 4, sceneDigest: "sha256:a",
    generation: 3, frameId: 41, status: "rendered", renderedEntityIds: ["lighthouse"], errors: [] };
  assert.deepEqual(latestRenderEvidence([]), null);
  // 非 render 证据、agent-reported 的同类行都不参与投影。
  assert.equal(latestRenderEvidence([evidence("preview", "host-observed", good), evidence("render", "agent-reported", good)]), null);
  // 取最新一条 host-observed render 证据。
  const latest = latestRenderEvidence([evidence("render", "host-observed", good, 1), evidence("render", "host-observed", { ...good, generation: 4, frameId: 55 }, 2)]);
  assert.deepEqual(latest, { evidenceId: "ev-2", candidateId: "cand-1", candidateRevision: 2, generation: 4, frameId: 55 });
  // 形状不全的行如实拒绝（面板宁可少显示也不虚报）。
  assert.equal(latestRenderEvidence([evidence("render", "host-observed", { ...good, generation: 0 })]), null);
  assert.equal(latestRenderEvidence([evidence("render", "host-observed", { ...good, frameId: "41" })]), null);
});

test("failed history turns carry the host failure code and a restore entry; other turns do not invent one", () => {
  const parsed = parseStudioSessionHistory({ tasks: [
    { ...historyTask("t-fail", "failed"), failureCode: "acp_quota_exhausted" },
    { ...historyTask("t-bad", "failed"), failureCode: "free text <b>not a code</b>" },
    { ...historyTask("t-ok", "accepted"), failureCode: "acp_quota_exhausted" },
    historyTask("t-cancel", "cancelled"),
  ] });
  assert.equal(parsed.tasks[0].failureCode, "acp_quota_exhausted");
  // 非标识符形态的失败码不进 UI（宿主也只放行标识符；这里兜住旧宿主或被改写的载荷）。
  assert.equal("failureCode" in parsed.tasks[1], false);
  const rows = buildSessionTimelineRows({ history: parsed.tasks, truncated: false, activeTask: null, events: [], subscriptionStatus: "live" });
  const byId = new Map(rows.flatMap(row => row.kind === "turn" ? [[row.taskId, row] as const] : []));
  assert.deepEqual(byId.get("t-fail"), { kind: "turn", taskId: "t-fail", humanRequest: "需求 t-fail", outcome: { state: "failed" }, failureCode: "acp_quota_exhausted", settled: true });
  // 失败但宿主没给码：只给恢复入口，不编原因。
  assert.deepEqual(byId.get("t-bad"), { kind: "turn", taskId: "t-bad", humanRequest: "需求 t-bad", outcome: { state: "failed" }, settled: true });
  // 已保存的回合即使载荷里混进失败码也不显示，更没有恢复入口。
  assert.deepEqual(byId.get("t-ok"), { kind: "turn", taskId: "t-ok", humanRequest: "需求 t-ok", outcome: { state: "saved" } });
  assert.equal(byId.get("t-cancel")?.settled, true);
  // 本会话内落史：只有失败任务带码。
  const task = { taskId: "t-live", humanRequest: "x", artifact: { kind: "creator-project", expectedRevision: 3 } };
  assert.equal(studioSessionTaskFromTask({ ...task, phase: "failed" } as never, "executor_lost").failureCode, "executor_lost");
  assert.equal("failureCode" in studioSessionTaskFromTask({ ...task, phase: "accepted" } as never, "executor_lost"), false);
});
