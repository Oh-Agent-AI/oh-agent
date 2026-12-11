/**
 * F37：正式 Runner 结束面板的判定。游戏经 context.finish(outcome, reason) 交出
 * 胜负；这里把它归成 胜利 / 未验证 / 失败（坠毁）/ 超时 / 中止 五类并给出中文文案，
 * 原始 reason 只作次要细节展示。Host 侧（city_run_window.rs 的
 * classify_run_result）用同一规则写 app.log 判定行与 city_game_run_outcomes。
 *
 * RUN-02 Closeout：正式 Run 的结束面板改按**宿主结算回执**展示（describeSettlementReceipt），
 * 不再按客户端自己的 success 展示。回执缺失 / 宿主不可达 / 方法未上线一律按未结算
 * （describeUnsettledOutcome）处理——中性文案，绝不显示「挑战成功」。
 */
import type { CityGameRunSettlementReceiptV1 } from "../game/codeGameHost/cityRuntimeCalls";

export type RunResultKind = "win" | "unverified" | "loss" | "timeout" | "stopped" | "cancelled" | "revoked" | "expired";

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

// ── 宿主结算回执（RUN-02 Closeout）──────────────────────────────────────

/**
 * 按宿主回执展示结局。回执是宿主裁定的终态与结论，客户端的声明只是待核验的输入：
 * terminal=completed 时用回执的 result（win / loss / timeout / unverified）；
 * cancelled / revoked / expired 各有自己的展示——三者都不是成功。
 */
export function describeSettlementReceipt(receipt: CityGameRunSettlementReceiptV1): RunOutcomeView {
  const raw = receipt.reason && receipt.reason !== "game_finished" ? receipt.reason.slice(0, 120) : null;
  // 宿主结算码只有「非 ok 且非 game_run_cancelled」才值得展示——那类码说明结算被
  // 拒收（身份不吻合 / 城市 revision 漂移），是玩家该看见的诊断信息。
  const code = receipt.code && receipt.code !== "ok" && receipt.code !== "game_run_cancelled"
    ? `（宿主结算码：${receipt.code}）` : "";
  const evidence = receipt.verification;
  // 回执说「有终态」但宿主没确认终态行落库 → 这份回执支撑不了任何结论。
  if (!evidence.settlementRecorded) {
    return { kind: "unverified", title: "结算未完成", detail: `宿主回执未确认终态已落库，本局结果未经宿主核验。${code}`, reason: raw };
  }
  // 「挑战成功」只在身份核验通过、终态已落库、且 result 由宿主按规则判定时才显示。
  // 宿主**没有**复算玩法——它核验身份、落库终态、按规则判定客户端交出的声明。
  if (receipt.terminal === "completed" && !(evidence.identityVerified && evidence.rulesVerified)) {
    return { kind: "unverified", title: "完成未验证", detail: `宿主记录了本局，但身份核验或规则判定未通过，不计入通关。${code}`, reason: raw };
  }
  // 宿主没冻结世界身份（无 Scene Overlay）→ 世界未核验：如实标注，不冒充已验证。
  const world = evidence.worldVerified ? "" : "（宿主未冻结世界身份，本局世界未经核验）";
  switch (receipt.terminal) {
    case "completed":
      switch (receipt.result) {
        case "win":
          return { kind: "win", title: "挑战成功", detail: `宿主已结算本局结果，你完成了本局目标。${world}`, reason: raw };
        case "loss":
          return { kind: "loss", title: "挑战失败", detail: "宿主已结算本局结果，本局未达成目标。", reason: raw };
        case "timeout":
          return { kind: "timeout", title: "时间到 · 挑战失败", detail: "宿主已结算本局结果，倒计时结束前没有完成目标。", reason: raw };
        case "unverified":
          return { kind: "unverified", title: "完成未验证", detail: "本局跑完了，但运行环境降级或缺少验证，不计入通关。", reason: raw };
        default:
          return { kind: "unverified", title: "结算结果未知", detail: `宿主已结算本局，但没有给出结果判定。${code}`, reason: raw };
      }
    case "cancelled":
      return { kind: "cancelled", title: "已取消", detail: `本局在结算前被取消，未产生胜负结果。${code}`, reason: raw };
    case "revoked":
      return { kind: "revoked", title: "授权已撤销", detail: `本局运行授权已被撤销，未产生胜负结果。${code}`, reason: raw };
    case "expired":
      return { kind: "expired", title: "已过期", detail: `本局运行已过期，未产生胜负结果。${code}`, reason: raw };
  }
}

/**
 * 未结算（回执缺失 / 宿主不可达 / 方法未上线 / 请求失败）：中性文案 + 原始 reason
 * 作细节。绝不显示「挑战成功」——没有宿主回执就没有被核验的通关结论。
 */
export function describeUnsettledOutcome(input: Readonly<{ reason?: string | null; error?: string | null }>): RunOutcomeView {
  const raw = input.reason && input.reason !== "game_finished" ? input.reason.slice(0, 120) : null;
  const code = input.error ? input.error.slice(0, 64) : "";
  return {
    kind: "unverified",
    title: "结算未完成",
    detail: code
      ? `未能从宿主取得结算回执（${code}），本局结果未经宿主核验。`
      : "未能从宿主取得结算回执，本局结果未经宿主核验。",
    reason: raw,
  };
}

/** 结束面板入口：有回执按回执展示，无回执按未结算展示。 */
export function describeSettlementOutcome(
  receipt: CityGameRunSettlementReceiptV1 | null,
  input: Readonly<{ reason?: string | null; error?: string | null }> = {},
): RunOutcomeView {
  return receipt ? describeSettlementReceipt(receipt) : describeUnsettledOutcome(input);
}
