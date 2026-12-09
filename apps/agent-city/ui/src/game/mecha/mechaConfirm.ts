/**
 * F42（#73 最终评审）：Mecha 游戏内确认卡的目标与状态一致性。
 *
 * 原生 window.confirm 会阻塞 JS，确认期间游戏状态不会变；游戏内确认卡不会阻塞，
 * 所以确认期间状态仍可能变化（自动对战、远程控制、异步回放/检查点操作、切换选中的回放）。
 *
 * 做法：打开确认卡时不保存回调，只保存一个「意图 + 打开时的目标指纹」；
 * 点确认时用最新状态重新解析，目标或状态变了就取消并提示，绝不执行打开时的旧目标。
 */

export type MechaReplayRef = Readonly<{ initial: unknown; placements: unknown; records: readonly unknown[]; enemyPolicy: unknown }>;

/** 回放内容指纹（完整内容序列化），避免两次不同回放被当成同一目标。 */
export function mechaReplayFingerprint(replay: MechaReplayRef | null | undefined): string | null {
  if (!replay) return null;
  return JSON.stringify([replay.initial, replay.placements, replay.records, replay.enemyPolicy]);
}

export type MechaConfirmIntent =
  | Readonly<{ kind: "resetTurn"; revision: number }>
  | Readonly<{ kind: "removeReplay"; archiveKey: string }>
  | Readonly<{ kind: "resumeReplay"; replayFingerprint: string }>
  | Readonly<{ kind: "restartMatch"; revision: number }>;

export type MechaConfirmLatest = Readonly<{
  /** 游戏输入是否被锁（不含确认卡本身）。 */
  locked: boolean;
  /** 运行时对局（live match）的 revision。 */
  revision: number;
  resetUsed: boolean;
  archiveChoice: string;
  archiveKeys: readonly string[];
  /** 当前正在查看的回放指纹；没在看回放为 null。 */
  replayFingerprint: string | null;
  /** 「继续此对局」按钮的可用条件（回放到末尾、无未结束演出、无恢复错误）。 */
  resumeAvailable: boolean;
  archiveBusy: boolean;
  recoveryAvailable: boolean;
}>;

export type MechaConfirmResolution =
  | Readonly<{ status: "proceed"; kind: "resetTurn" }>
  | Readonly<{ status: "proceed"; kind: "removeReplay"; archiveKey: string }>
  | Readonly<{ status: "proceed"; kind: "resumeReplay" }>
  | Readonly<{ status: "proceed"; kind: "restartMatch" }>
  | Readonly<{ status: "cancelled"; reason: "state_changed" | "target_changed" | "target_missing" }>;

export function resolveMechaConfirm(intent: MechaConfirmIntent, latest: MechaConfirmLatest): MechaConfirmResolution {
  switch (intent.kind) {
    case "resetTurn":
      if (latest.locked || latest.resetUsed || latest.revision !== intent.revision) return { status: "cancelled", reason: "state_changed" };
      return { status: "proceed", kind: "resetTurn" };
    case "removeReplay":
      // 删除必须作用在打开确认卡时选中的那条回放：选中项变了就取消，不删新选的。
      if (latest.archiveBusy) return { status: "cancelled", reason: "state_changed" };
      if (!latest.archiveKeys.includes(intent.archiveKey)) return { status: "cancelled", reason: "target_missing" };
      if (latest.archiveChoice !== intent.archiveKey) return { status: "cancelled", reason: "target_changed" };
      return { status: "proceed", kind: "removeReplay", archiveKey: intent.archiveKey };
    case "resumeReplay":
      if (latest.replayFingerprint === null) return { status: "cancelled", reason: "target_missing" };
      if (latest.replayFingerprint !== intent.replayFingerprint) return { status: "cancelled", reason: "target_changed" };
      if (!latest.resumeAvailable) return { status: "cancelled", reason: "state_changed" };
      return { status: "proceed", kind: "resumeReplay" };
    case "restartMatch":
      if (latest.archiveBusy || !latest.recoveryAvailable) return { status: "cancelled", reason: "state_changed" };
      if (latest.revision !== intent.revision) return { status: "cancelled", reason: "state_changed" };
      return { status: "proceed", kind: "restartMatch" };
  }
}
