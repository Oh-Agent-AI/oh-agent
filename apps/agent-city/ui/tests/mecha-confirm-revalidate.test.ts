import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mechaReplayFingerprint, resolveMechaConfirm, type MechaConfirmLatest,
} from "../src/game/mecha/mechaConfirm";

/** F42 最终评审：确认卡打开期间状态变化时，点确认要按最新状态重新校验。 */
const latest = (over: Partial<MechaConfirmLatest> = {}): MechaConfirmLatest => ({
  locked: false, revision: 5, resetUsed: false, archiveChoice: "replay-a", archiveKeys: ["replay-a", "replay-b"],
  replayFingerprint: "fp-a", resumeAvailable: true, archiveBusy: false, recoveryAvailable: true, ...over,
});

test("reset turn: proceeds only if the live match revision is unchanged and reset is unused", () => {
  const intent = { kind: "resetTurn", revision: 5 } as const;
  assert.deepEqual(resolveMechaConfirm(intent, latest()), { status: "proceed", kind: "resetTurn" });
  // 确认期间对局推进（revision 变了）→ 取消
  assert.deepEqual(resolveMechaConfirm(intent, latest({ revision: 6 })), { status: "cancelled", reason: "state_changed" });
  assert.deepEqual(resolveMechaConfirm(intent, latest({ resetUsed: true })), { status: "cancelled", reason: "state_changed" });
  assert.deepEqual(resolveMechaConfirm(intent, latest({ locked: true })), { status: "cancelled", reason: "state_changed" });
});

test("delete replay: acts only on the replay selected when the card opened", () => {
  const intent = { kind: "removeReplay", archiveKey: "replay-a" } as const;
  assert.deepEqual(resolveMechaConfirm(intent, latest()), { status: "proceed", kind: "removeReplay", archiveKey: "replay-a" });
  // 确认期间用户改选了 replay-b → 取消，不删 b
  assert.deepEqual(resolveMechaConfirm(intent, latest({ archiveChoice: "replay-b" })), { status: "cancelled", reason: "target_changed" });
  assert.deepEqual(resolveMechaConfirm(intent, latest({ archiveChoice: "" })), { status: "cancelled", reason: "target_changed" });
  // 目标已被删除
  assert.deepEqual(resolveMechaConfirm(intent, latest({ archiveKeys: ["replay-b"] })), { status: "cancelled", reason: "target_missing" });
  assert.deepEqual(resolveMechaConfirm(intent, latest({ archiveBusy: true })), { status: "cancelled", reason: "state_changed" });
});

test("resume replay: acts only on the replay being viewed when the card opened", () => {
  const intent = { kind: "resumeReplay", replayFingerprint: "fp-a" } as const;
  assert.deepEqual(resolveMechaConfirm(intent, latest()), { status: "proceed", kind: "resumeReplay" });
  // 确认期间换成了另一条回放 → 取消
  assert.deepEqual(resolveMechaConfirm(intent, latest({ replayFingerprint: "fp-b" })), { status: "cancelled", reason: "target_changed" });
  // 确认期间退出了回放（返回对局）
  assert.deepEqual(resolveMechaConfirm(intent, latest({ replayFingerprint: null })), { status: "cancelled", reason: "target_missing" });
  // 回退了步骤 / 演出中 / 恢复错误 → 按钮条件不再满足
  assert.deepEqual(resolveMechaConfirm(intent, latest({ resumeAvailable: false })), { status: "cancelled", reason: "state_changed" });
});

test("restart match: cancels if the live match moved on or recovery is unavailable", () => {
  const intent = { kind: "restartMatch", revision: 5 } as const;
  assert.deepEqual(resolveMechaConfirm(intent, latest()), { status: "proceed", kind: "restartMatch" });
  assert.deepEqual(resolveMechaConfirm(intent, latest({ revision: 7 })), { status: "cancelled", reason: "state_changed" });
  assert.deepEqual(resolveMechaConfirm(intent, latest({ archiveBusy: true })), { status: "cancelled", reason: "state_changed" });
  assert.deepEqual(resolveMechaConfirm(intent, latest({ recoveryAvailable: false })), { status: "cancelled", reason: "state_changed" });
});

test("replay fingerprint distinguishes different replays and ignores object identity", () => {
  const a = { initial: { revision: 0 }, placements: [], records: [{ revision: 1 }], enemyPolicy: "x" };
  const aCopy = { initial: { revision: 0 }, placements: [], records: [{ revision: 1 }], enemyPolicy: "x" };
  const b = { initial: { revision: 0 }, placements: [], records: [{ revision: 2 }], enemyPolicy: "x" };
  assert.equal(mechaReplayFingerprint(a), mechaReplayFingerprint(aCopy));
  assert.notEqual(mechaReplayFingerprint(a), mechaReplayFingerprint(b));
  assert.equal(mechaReplayFingerprint(null), null);
});
