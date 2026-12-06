import type { StudioTaskEvent } from "../../contracts/studioTask";

/**
 * 失败码 → 用户能照着做的一句话。活动任务的失败卡与历史回合共用同一张表：
 * 2026-12-06 真机截图里历史只有「失败」徽标、没有任何原因，用户无从判断该重试还是换 Agent。
 */
export function taskErrorLabel(code: string): string {
  switch (code) {
    case "acp_quota_exhausted":
    case "codex_quota_exhausted":
      return "当前 Agent 的额度已用完。额度恢复后重试，或选择另一位可用的 Agent。";
    case "acp_mode_unsupported":
    case "executor_mode_unsupported":
      return "当前 Agent 无法启用受限提案。请选择另一条可用连接。";
    case "acp_image_unsupported":
      return "当前 Agent 不接收图片。可以关闭截图附件或选择其他 Agent 后重试。";
    case "creator_capture_unavailable":
    case "creator_capture_budget_exceeded":
      return "未能获取当前版本的截图。请等待视口就绪后重试，或关闭截图附件。";
    case "acp_auth_required":
      return "当前 Agent 需要登录。请完成登录后重试。";
    case "acp_output_invalid":
    case "codex_output_invalid":
      return "Agent 未能返回可识别的修改提案。可以恢复原指令再次发送，或切换 Agent。";
    case "preview_required":
      return "Agent 没有生成通过校验的改动。可以恢复原指令，补充改动对象和要求后重新发送。";
    case "preview_expired":
      return "预览已过期，请重新生成预览后再保存。";
    case "revision_conflict":
    case "story_project_revision_conflict":
      return "作品版本已变化。请重新打开作品并生成预览。";
    case "creator_task_confirmation_pending":
      return "上一次保存仍待确认结果。请先重试确认保存。";
    case "executor_lost":
      return "Agent 进程已中断（宿主可能重启过）。可以恢复原指令重新发送。";
    case "creator_task_repair_budget_exhausted":
      return "修复预算已用完，任务仍未通过验收。可以在详情里查看每轮诊断与证据，修改目标后重新发送（验收标准不会被自动放宽）。";
    case "creator_task_criteria_frozen":
      return "验收标准已冻结：Agent 或工具试图绕过审批修改标准，已被拒绝。如需调整标准，请通过验收标准提案并由人工批准。";
    default:
      return code;
  }
}

/** 最近一条 failure 事件里的失败码与执行器；没有就如实返回空，不猜。 */
export function failureFromEvents(events: readonly StudioTaskEvent[]): Readonly<{ code: string; executor: string }> {
  const failure = events.slice().reverse().find(event => event.kind === "failure");
  const data = failure?.data as { code?: unknown; executor?: unknown } | null | undefined;
  return { code: typeof data?.code === "string" ? data.code : "", executor: typeof data?.executor === "string" ? data.executor : "" };
}
