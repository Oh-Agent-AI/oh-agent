/**
 * Runner 状态轮询核心（RUN-01 T-U3 + RUN-02 最终审核 P0-03）。
 *
 * 旧口径「非 active 即撤销」是竞态的根源：正常通关的 finalize 会把 Run 落成
 * `finished`，轮询在回执到达之前看到非 active 就会把通关判成撤销。现在只有宿主
 * **明确**说授权被撤销才是 `revoked`；其余非 active 状态一律是 `ended`——Run 结束
 * 了，终态是什么由回执决定，不由轮询决定。
 *
 * 宿主瞬时不可达不算失败，连续达到上限才按未知状态 fail-closed 停止（SPEC §7：连续 5 次）。
 */
export type RunPollerOutcome = "active" | "revoked" | "ended" | "unconfirmed";

export function createRunStatusPoller(input: Readonly<{
  readStatus: () => Promise<Readonly<{ status: string; terminal?: string | null; stopReason?: string | null }> | null>;
  maxConsecutiveFailures?: number;
}>): { tick(): Promise<RunPollerOutcome> } {
  let failures = 0;
  const limit = input.maxConsecutiveFailures ?? 5;
  return {
    async tick(): Promise<RunPollerOutcome> {
      try {
        const status = await input.readStatus();
        // null = 宿主面不可达（非桌面或读取缺失）：按失败计数走 fail-closed，
        // 绝不把"读不到状态"当成"仍在运行"。
        if (!status) {
          failures += 1;
          if (failures >= limit) return "unconfirmed";
          return "active";
        }
        failures = 0;
        if (status.status === "active") return "active";
        // 只有宿主明确记录的撤销才是撤销；finished / stopped / expired 都是「已结束」。
        if (status.terminal === "revoked" || status.stopReason === "revoked") return "revoked";
        return "ended";
      } catch {
        failures += 1;
        if (failures >= limit) return "unconfirmed";
        return "active";
      }
    },
  };
}
