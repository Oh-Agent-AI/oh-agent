import { parseStudioToolCall, parseStudioToolCallTruncation, type StudioSessionTask, type StudioTask, type StudioTaskEvidence, type StudioTaskEvent, type StudioTaskPhase, type StudioToolCall, type StudioToolCallKind, type StudioToolCallStatus, type StudioToolCallTruncation } from "../../contracts/studioTask";

/**
 * 会话时间线行模型（T3 MessagesTimeline.logic 的领域化简化：discriminated union
 * 由纯函数派生，渲染只消费行）。行序 oldest-first，消息区自上而下阅读。
 */
export type TurnOutcomeState = "saved" | "failed" | "cancelled" | "rejected" | "open";
export type TurnOutcome = Readonly<{ state: TurnOutcomeState }>;
export type SettleTone = "working" | "info";

export type SessionTimelineRow =
  // failureCode 只在「历史里的失败回合且宿主给了失败码」时出现；活动任务的原因由失败卡表达。
  | Readonly<{ kind: "turn"; taskId: string; humanRequest: string; outcome: TurnOutcome; failureCode?: string; settled?: true }>
  | Readonly<{ kind: "active"; taskId: string }>
  | Readonly<{ kind: "settle"; id: string; label: string; detail: string | null; tone: SettleTone }>
  | Readonly<{ kind: "truncated" }>;

export const turnOutcomeLabel: Record<TurnOutcomeState, string> = {
  saved: "已保存", failed: "失败", cancelled: "已取消", rejected: "已退回", open: "未完成",
};

export function turnOutcome(phase: StudioTaskPhase): TurnOutcome {
  if (phase === "accepted") return Object.freeze({ state: "saved" });
  if (phase === "failed") return Object.freeze({ state: "failed" });
  if (phase === "cancelled") return Object.freeze({ state: "cancelled" });
  if (phase === "rejected") return Object.freeze({ state: "rejected" });
  return Object.freeze({ state: "open" });
}

/**
 * T3 ThreadNow 语义：settle 行区分「回合仍在收尾」与终态。终态由 turn 行的
 * 徽标表达；settle 行只覆盖仍在进行的相位（executing 的摘要来自最近事件流）。
 */
export function settleLine(task: Pick<StudioTask, "taskId" | "phase"> | null, events: readonly StudioTaskEvent[],
  subscriptionStatus: string): SessionTimelineRow | null {
  if (!task) return null;
  if (task.phase === "executing" || task.phase === "validating") {
    const progress = events.filter(event => event.kind === "progress" || event.kind === "executor-output");
    const detail = subscriptionStatus === "live" ? progress.at(-1)?.summary ?? null
      : subscriptionStatus === "reconnecting" ? "正在重连事件流…" : null;
    return Object.freeze({ kind: "settle", id: `settle-${task.taskId}`, label: task.phase === "validating" ? "验证中" : "执行中", detail, tone: "working" });
  }
  if (task.phase === "awaiting-review") {
    return Object.freeze({ kind: "settle", id: `settle-${task.taskId}`, label: "已生成修改", detail: "等待确认保存", tone: "info" });
  }
  if (task.phase === "ready" || task.phase === "awaiting-plan-approval") {
    return Object.freeze({ kind: "settle", id: `settle-${task.taskId}`,
      label: task.phase === "ready" ? "计划已批准" : "计划已提交", detail: task.phase === "ready" ? "可开始执行" : "等待批准", tone: "info" });
  }
  return null;
}

/** T3 activity-log 折叠纪律：失败恒显；过程事件折叠，只留最近一条摘要。 */
export type ActiveEventFold = Readonly<{ foldCount: number; latest: string | null; failures: readonly string[] }>;
export function foldActiveEvents(events: readonly StudioTaskEvent[]): ActiveEventFold {
  const progress = events.filter(event => event.kind !== "failure");
  const failures = events.filter(event => event.kind === "failure").map(event => event.summary);
  return Object.freeze({ foldCount: Math.max(0, progress.length - 1), latest: progress.at(-1)?.summary ?? null, failures: Object.freeze(failures) });
}

/**
 * COMM-01 工具调用投影：每条快照自包含，按 seq 取每个 callId 的最新一条即可还原
 * 生命周期。重复投递、逆序到达与重连重放不改变结果；事件窗口裁剪掉的只会是更早的
 * started/running 快照，终态快照仍能独立成立。
 */
export function projectToolCalls(events: readonly StudioTaskEvent[]): readonly StudioToolCall[] {
  const latest = new Map<string, StudioToolCall>();
  for (const event of [...events].sort((a, b) => a.seq - b.seq || a.eventId - b.eventId)) {
    const call = parseStudioToolCall(event);
    if (!call) continue;
    // 终态是吸收态：迟到的非终态快照不覆盖已结束的调用（与宿主状态机同一条规则，也兜住旧宿主已落库的事件）。
    const previous = latest.get(call.callId);
    if (previous && TOOL_CALL_TERMINAL.has(previous.status) && !TOOL_CALL_TERMINAL.has(call.status)) continue;
    latest.set(call.callId, call);
  }
  return Object.freeze([...latest.values()].sort((a, b) => a.startedAtMs - b.startedAtMs || a.seq - b.seq));
}

/** 截断标记取 seq 最新的一条：节流期间的中间计数之后，宿主在执行结束时会补一条精确计数。 */
export function projectToolCallTruncation(events: readonly StudioTaskEvent[]): StudioToolCallTruncation | null {
  let latest: StudioToolCallTruncation | null = null;
  for (const event of events) {
    const marker = parseStudioToolCallTruncation(event);
    if (marker && (!latest || marker.seq > latest.seq || (marker.seq === latest.seq && marker.eventId > latest.eventId))) latest = marker;
  }
  return latest;
}

/**
 * 列表标题里的截断说明。有两个不同的数字要如实区分：宿主的跟踪上限（tracked /
 * omitted），以及 Studio 自己的事件窗口（200 条）裁掉了多少更早的快照——不能把
 * 「当前显示的条数」读成总数。
 */
export function toolCallTruncationNote(truncation: StudioToolCallTruncation, visibleCount: number): string {
  const window = visibleCount === 0 ? "更早的调用已移出当前事件窗口"
    : visibleCount < truncation.tracked ? `列表只显示最近 ${visibleCount} 次` : "";
  return `另有 ${truncation.omitted} 次未逐项记录${window ? `，${window}` : ""}`;
}

const TOOL_CALL_TERMINAL: ReadonlySet<StudioToolCallStatus> = new Set<StudioToolCallStatus>(["succeeded", "failed", "cancelled"]);
/** `unreported`：执行器流已结束（任务离开 executing）而 agent 没有给这次调用上报终态。 */
export type ToolCallDisplayStatus = StudioToolCallStatus | "unreported";
export function toolCallDisplayStatus(call: Pick<StudioToolCall, "status">, taskPhase: StudioTaskPhase): ToolCallDisplayStatus {
  return TOOL_CALL_TERMINAL.has(call.status) || taskPhase === "executing" ? call.status : "unreported";
}
export const toolCallStatusLabel: Record<ToolCallDisplayStatus, string> = Object.freeze({
  started: "已开始", running: "运行中", succeeded: "调用成功", failed: "调用失败", cancelled: "已取消", unreported: "未上报结果",
});
const TOOL_CALL_KIND_LABELS: Record<StudioToolCallKind | "unknown", string> = Object.freeze({
  read: "读取", edit: "编辑", search: "搜索", think: "思考", execute: "执行", other: "工具", unknown: "工具",
});
/** 展示名：宿主只放行标识符形态的工具名；自由文本标题回退为类别，此时按类别称呼。 */
export function toolCallLabel(call: Pick<StudioToolCall, "tool" | "kind">): string {
  return call.tool || TOOL_CALL_KIND_LABELS[call.kind];
}

/**
 * 渲染回执证据投影（COMM-02.1 步骤 4）：Studio 桥把 W05 回执交回 Host，Host 与
 * 本轮 City 候选逐字段核对后落 `render` 证据（host-observed）。取最新一条即可；
 * 证据绑定候选修订——面板只显示事实，不据此宣称已保存。
 */
export type StudioRenderEvidence = Readonly<{
  evidenceId: string; candidateId: string; candidateRevision: number; generation: number; frameId: number;
}>;
export function latestRenderEvidence(evidence: readonly StudioTaskEvidence[]): StudioRenderEvidence | null {
  const rows = evidence.filter(item => item.kind === "render" && item.trustLevel === "host-observed");
  const latest = rows.at(-1);
  if (!latest) return null;
  const data = latest.data as Record<string, unknown> | null;
  const candidateId = typeof data?.candidateId === "string" ? data.candidateId : null;
  const candidateRevision = typeof data?.candidateRevision === "number" && Number.isSafeInteger(data.candidateRevision) ? data.candidateRevision : null;
  const generation = typeof data?.generation === "number" && Number.isSafeInteger(data.generation) && data.generation > 0 ? data.generation : null;
  const frameId = typeof data?.frameId === "number" && Number.isSafeInteger(data.frameId) && data.frameId > 0 ? data.frameId : null;
  if (!candidateId || candidateRevision === null || generation === null || frameId === null) return null;
  return Object.freeze({ evidenceId: latest.evidenceId, candidateId, candidateRevision, generation, frameId });
}

/** 事件来源的可读标记：Agent 上报（执行器转述）与 Host 观测分开，避免把 Agent 文本读成保存事实。 */
export type EventTrust = Readonly<{ kind: "agent" | "host" | "studio" | "client" | "other"; label: string }>;
const EVENT_TRUST: Record<string, EventTrust> = Object.freeze({
  "agent-reported": Object.freeze({ kind: "agent", label: "Agent" }), "host-observed": Object.freeze({ kind: "host", label: "Host" }),
  "creator-declared": Object.freeze({ kind: "studio", label: "Studio" }), "city-client-reported": Object.freeze({ kind: "client", label: "客户端" }),
});
export function eventTrust(trustLevel: string): EventTrust {
  // 未知的信任级如实显示原值（截断），不冒充任何已知来源。
  return EVENT_TRUST[trustLevel] ?? Object.freeze({ kind: "other", label: trustLevel.slice(0, 24) || "未标注" });
}

export function buildSessionTimelineRows(input: Readonly<{
  history: readonly StudioSessionTask[];
  truncated: boolean;
  activeTask: Pick<StudioTask, "taskId" | "phase" | "humanRequest"> | null;
  events: readonly StudioTaskEvent[];
  subscriptionStatus: string;
}>): readonly SessionTimelineRow[] {
  const rows: SessionTimelineRow[] = [];
  if (input.truncated) rows.push(Object.freeze({ kind: "truncated" }));
  const activeId = input.activeTask?.taskId ?? null;
  // 宿主历史是 newest-first → 时间线翻转成 oldest-first；活动任务由 active 块完整表达。
  for (const entry of [...input.history].reverse()) {
    if (entry.taskId === activeId) continue;
    const outcome = turnOutcome(entry.phase);
    // settled：已结束且没成功的历史回合，时间线给「恢复指令」入口（失败/取消/退回都可以原样再发）。
    const retryable = outcome.state === "failed" || outcome.state === "cancelled" || outcome.state === "rejected";
    rows.push(Object.freeze({ kind: "turn", taskId: entry.taskId, humanRequest: entry.humanRequest, outcome,
      ...(outcome.state === "failed" && entry.failureCode ? { failureCode: entry.failureCode } : {}),
      ...(retryable ? { settled: true as const } : {}) }));
  }
  if (input.activeTask) {
    rows.push(Object.freeze({ kind: "turn", taskId: input.activeTask.taskId, humanRequest: input.activeTask.humanRequest, outcome: turnOutcome(input.activeTask.phase) }));
    rows.push(Object.freeze({ kind: "active", taskId: input.activeTask.taskId }));
    const settle = settleLine(input.activeTask, input.events, input.subscriptionStatus);
    if (settle) rows.push(settle);
  }
  return Object.freeze(rows);
}
