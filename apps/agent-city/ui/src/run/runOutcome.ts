/**
 * F37：正式 Runner 结束面板的判定。游戏经 context.finish(outcome, reason) 交出
 * 胜负；这里把它归成 胜利 / 未验证 / 失败（坠毁）/ 超时 / 中止 五类并给出中文文案，
 * 原始 reason 只作次要细节展示。Host 侧（city_run_window.rs 的
 * classify_run_result）用同一规则写 app.log 判定行与 city_game_run_outcomes。
 */
export type RunResultKind = "win" | "unverified" | "loss" | "timeout" | "stopped";

export type RunOutcomeView = Readonly<{
  kind: RunResultKind;
  title: string;
  detail: string;
  /** 原始 reason（次要细节）；game_finished 等通用值不展示。 */
  reason: string | null;
}>;

const CRASH = /(^|[_.-])(crash|crashed|collision|destroyed)([_.-]|$)/;

/**
 * 按非字母数字边界切词——与 city_runtime.rs::classify_run_result 同一规则。reason 里的
 * 关键词可能用下划线、点、连字符、冒号或空格分隔（`flight_trial_timeout`、
 * `degraded: no camera`、`timeout: exceeded`）；只认 `_` / `.` / `-` 包裹会漏判，
 * 降级成功会显示成胜利、超时会显示成失败。
 */
function wordsOf(reason: string | null | undefined): string[] {
  return (reason ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 0);
}

function hasPhrase(words: readonly string[], phrase: readonly string[]): boolean {
  for (let start = 0; start + phrase.length <= words.length; start += 1) {
    if (phrase.every((word, offset) => words[start + offset] === word)) return true;
  }
  return false;
}

const TIMEOUT_PHRASES: readonly (readonly string[])[] = [["timeout"], ["timed", "out"], ["time", "up"], ["out", "of", "time"]];
/** 降级 / 未验证 / 预览的成功不是可信通关（RUN-02 Closeout P1-9）。 */
const DEGRADED_WORDS: readonly string[] = ["unverified", "degraded", "preview"];

export function classifyRunResult(outcome: string | null | undefined, reason: string | null | undefined): RunResultKind {
  const words = wordsOf(reason);
  if (outcome === "success") return DEGRADED_WORDS.some((word) => words.includes(word)) ? "unverified" : "win";
  if (outcome === "failure") return TIMEOUT_PHRASES.some((phrase) => hasPhrase(words, phrase)) ? "timeout" : "loss";
  return "stopped";
}

export function describeRunOutcome(input: Readonly<{ outcome?: string | null; reason?: string | null }>): RunOutcomeView {
  const kind = classifyRunResult(input.outcome, input.reason);
  const raw = input.reason && input.reason !== "game_finished" ? input.reason.slice(0, 120) : null;
  switch (kind) {
    case "win":
      return { kind, title: "挑战成功", detail: "你完成了本局目标。", reason: raw };
    case "unverified":
      return { kind, title: "完成未验证", detail: "本局跑完了，但运行环境降级或缺少验证，不计入通关。", reason: raw };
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
