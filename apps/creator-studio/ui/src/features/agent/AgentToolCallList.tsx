import { useState } from "react";
import type { StudioTaskPhase, StudioToolCall, StudioToolCallTruncation } from "../../contracts/studioTask";
import { toolCallDisplayStatus, toolCallLabel, toolCallStatusLabel, toolCallTruncationNote, type ToolCallDisplayStatus } from "./sessionTimeline";

/** 折叠时只露出最近开始的几次；完整列表按需展开。 */
const COLLAPSED_COUNT = 3;

function durationLabel(durationMs: number | null): string {
  if (durationMs === null) return "";
  return durationMs < 1000 ? `${durationMs}ms` : `${(durationMs / 1000).toFixed(1)}s`;
}

/**
 * Agent 工具调用列表（COMM-01）：按 callId 聚合的生命周期、时长与在途/失败计数。
 * 数据来自执行器上报的 agent-reported 事件，与 Host 验证结果分开展示——工具调用
 * 成功不等于已保存。默认折叠到最近几次，避免长任务刷屏；宿主跟踪有上限时，标题
 * 明示「已跟踪 / 未逐项记录」，不把上限读成总数。
 */
export function AgentToolCallList({ calls, taskPhase, truncation = null }: Readonly<{
  calls: readonly StudioToolCall[]; taskPhase: StudioTaskPhase; truncation?: StudioToolCallTruncation | null;
}>) {
  const [expanded, setExpanded] = useState(false);
  const statuses = calls.map(call => toolCallDisplayStatus(call, taskPhase));
  const count = (status: ToolCallDisplayStatus) => statuses.filter(item => item === status).length;
  const inFlight = count("running") + count("started");
  const failed = count("failed");
  const visible = expanded ? calls : calls.slice(-COLLAPSED_COUNT);
  return <div className="agent-tool-calls" role="group" aria-label="Agent 工具调用">
    <div className="agent-tool-calls-head">
      <span>Agent 工具调用 {truncation ? `已跟踪 ${truncation.tracked} 次` : `${calls.length} 次`}{inFlight > 0 ? ` · ${inFlight} 个进行中` : ""}{failed > 0 ? ` · ${failed} 个失败` : ""}</span>
      {truncation && <span className="agent-tool-calls-truncated" role="status">{toolCallTruncationNote(truncation, calls.length)}</span>}
      <span className="agent-trust is-agent" title="执行器转述的 Agent 工具调用；调用成功不代表 Host 已保存">Agent 上报</span>
    </div>
    <ul>
      {visible.map((call, index) => {
        const status = statuses[calls.length - visible.length + index];
        return <li key={call.callId} className={`is-${status}`}>
          <span className="agent-tool-status" aria-hidden="true" />
          <code>{toolCallLabel(call)}</code>
          <span className="muted">{toolCallStatusLabel[status]}{call.durationMs !== null ? ` · ${durationLabel(call.durationMs)}` : ""}</span>
        </li>;
      })}
    </ul>
    {calls.length > COLLAPSED_COUNT && <button type="button" className="secondary" aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}>{expanded ? "收起" : `展开全部 ${calls.length} 次`}</button>}
  </div>;
}
