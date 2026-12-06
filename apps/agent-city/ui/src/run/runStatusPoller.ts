/**
 * Runner 状态轮询核心（RUN-01 T-U3）：非 active 即撤销；宿主瞬时不可达不算
 * 失败，连续达到上限才按未知状态 fail-closed 停止（SPEC §7：连续 5 次）。
 */
export type RunPollerOutcome = "active" | "revoked" | "unconfirmed";

export function createRunStatusPoller(input: Readonly<{
  readStatus: () => Promise<Readonly<{ status: string }> | null>;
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
        return "revoked";
      } catch {
        failures += 1;
        if (failures >= limit) return "unconfirmed";
        return "active";
      }
    },
  };
}
