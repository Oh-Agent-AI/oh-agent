/**
 * F37：正式 Runner 结束面板的判定。游戏经 context.finish(outcome, reason) 交出
 * 胜负；这里把它归成 胜利 / 失败（坠毁）/ 超时 / 中止 四类并给出中文文案，
 * 原始 reason 只作次要细节展示。Host 侧（city_run_window.rs）用同一规则写
 * app.log 判定行。
 */
export type RunResultKind = "win" | "loss" | "timeout" | "stopped";

export type RunOutcomeView = Readonly<{
  kind: RunResultKind;
  title: string;
  detail: string;
  /** 原始 reason（次要细节）；game_finished 等通用值不展示。 */
  reason: string | null;
}>;

const TIMEOUT = /(^|[_.-])(timeout|timed_out|time_up|out_of_time)([_.-]|$)/;
const CRASH = /(^|[_.-])(crash|crashed|collision|destroyed)([_.-]|$)/;

export function classifyRunResult(outcome: string | null | undefined, reason: string | null | undefined): RunResultKind {
  const code = (reason ?? "").toLowerCase();
  if (outcome === "success") return "win";
  if (outcome === "failure") return TIMEOUT.test(code) ? "timeout" : "loss";
  return "stopped";
}

export function describeRunOutcome(input: Readonly<{ outcome?: string | null; reason?: string | null }>): RunOutcomeView {
  const kind = classifyRunResult(input.outcome, input.reason);
  const raw = input.reason && input.reason !== "game_finished" ? input.reason.slice(0, 120) : null;
  switch (kind) {
    case "win":
      return { kind, title: "挑战成功", detail: "你完成了本局目标。", reason: raw };
    case "timeout":
      return { kind, title: "时间到 · 挑战失败", detail: "倒计时结束前没有完成目标。", reason: raw };
    case "loss":
      return CRASH.test((input.reason ?? "").toLowerCase())
        ? { kind, title: "坠毁 · 挑战失败", detail: "发生坠毁（撞地或被摧毁），本局结束。", reason: raw }
        : { kind, title: "挑战失败", detail: "本局未达成目标。", reason: raw };
    default:
      return { kind, title: "游戏已结束", detail: "本局已停止，未产生胜负结果。", reason: raw };
  }
}
