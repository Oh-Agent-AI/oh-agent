import assert from "node:assert/strict";
import { test } from "node:test";
import { describeSettlementOutcome, describeSettlementReceipt } from "../src/run/runOutcome";

/**
 * RUN-02 最终审核：结束面板按**宿主结算回执**展示——不再按客户端自己的 success 展示。
 *
 * 回执带四级证据（identityVerified / settlementRecorded / worldVerified /
 * rulesVerified），没有一个等于「玩家真的完成了全部检查点」：宿主核验身份、落库终态、
 * 按规则判定客户端交出的声明，**不复算玩法**。面板只在身份核验通过 + 终态已落库 +
 * 规则判定成立时才显示「挑战成功」。
 */

// ui-host 在模块顶层访问 window.parent；node 测试先放一个最小 stub。
const stubWindow: Record<string, unknown> = {};
stubWindow.parent = stubWindow;
(globalThis as { window?: unknown }).window = stubWindow;

/** 回执形状取自产出方（cityRuntimeCalls 的回执类型），不手写第二份期望。 */
type SettlementReceipt = Parameters<typeof describeSettlementReceipt>[0];
type Verification = SettlementReceipt["verification"];

const evidence = (overrides: Partial<Verification> = {}): Verification => ({
  identityVerified: true,
  settlementRecorded: true,
  // 宿主没冻结世界身份（无 Scene Overlay）时的缺省：明确未验证。
  worldVerified: false,
  rulesVerified: true,
  ...overrides,
});

function receipt(overrides: Partial<SettlementReceipt> = {}): SettlementReceipt {
  return {
    runId: "game-run-1",
    terminal: "completed",
    result: "win",
    outcome: "success",
    reason: "flight_trial_complete",
    recorded: true,
    verification: evidence(),
    code: "ok",
    ...overrides,
  };
}

test("a completed win receipt is shown as a success, with the unverified world marked", () => {
  const view = describeSettlementReceipt(receipt({ result: "win" }));
  assert.equal(view.kind, "win");
  assert.equal(view.title, "挑战成功");
  assert.equal(view.reason, "flight_trial_complete");
  // 宿主没冻结世界身份 → 面板如实标注，不冒充已验证。
  assert.ok(view.detail.includes("世界未经核验"), view.detail);
});

test("a verified world identity drops the unverified-world note", () => {
  const view = describeSettlementReceipt(receipt({ verification: evidence({ worldVerified: true }) }));
  assert.equal(view.title, "挑战成功");
  assert.ok(!view.detail.includes("世界未经核验"), view.detail);
});

test("a receipt without a recorded terminal row is never shown as a success", () => {
  const view = describeSettlementReceipt(receipt({ verification: evidence({ settlementRecorded: false }) }));
  assert.equal(view.kind, "unverified");
  assert.equal(view.title, "结算未完成");
  assert.notEqual(view.title, "挑战成功");
});

test("a completed receipt without identity or rule verification is not a win", () => {
  for (const flags of [{ identityVerified: false }, { rulesVerified: false }]) {
    const view = describeSettlementReceipt(receipt({ verification: evidence(flags) }));
    assert.equal(view.kind, "unverified", JSON.stringify(flags));
    assert.equal(view.title, "完成未验证");
    assert.notEqual(view.title, "挑战成功");
  }
});

test("a completed loss or timeout receipt keeps its own copy", () => {
  assert.equal(describeSettlementReceipt(receipt({ result: "loss", outcome: "failure" })).title, "挑战失败");
  assert.equal(describeSettlementReceipt(receipt({ result: "timeout", outcome: "failure" })).title, "时间到 · 挑战失败");
  const unverified = describeSettlementReceipt(receipt({ result: "unverified" }));
  assert.equal(unverified.kind, "unverified");
  assert.notEqual(unverified.title, "挑战成功");
  const unknown = describeSettlementReceipt(receipt({ result: null, outcome: null }));
  assert.equal(unknown.kind, "unverified");
  assert.notEqual(unknown.title, "挑战成功");
});

test("a cancelled receipt is never shown as a success", () => {
  const view = describeSettlementReceipt(receipt({
    terminal: "cancelled", result: null, outcome: null, reason: "host_terminated",
    verification: evidence({ rulesVerified: false }),
  }));
  assert.equal(view.kind, "cancelled");
  assert.equal(view.title, "已取消");
  assert.notEqual(view.title, "挑战成功");
  assert.equal(view.reason, "host_terminated");
});

test("revoked and expired receipts have their own copy", () => {
  const revoked = describeSettlementReceipt(receipt({
    terminal: "revoked", result: null, outcome: null, verification: evidence({ rulesVerified: false }),
  }));
  assert.equal(revoked.kind, "revoked");
  assert.equal(revoked.title, "授权已撤销");
  assert.notEqual(revoked.title, "挑战成功");
  const expired = describeSettlementReceipt(receipt({
    terminal: "expired", result: null, outcome: null, verification: evidence({ rulesVerified: false }),
  }));
  assert.equal(expired.kind, "expired");
  assert.equal(expired.title, "已过期");
  assert.notEqual(expired.title, "挑战成功");
});

test("a rejected settlement keeps the host settlement code visible", () => {
  const view = describeSettlementReceipt(receipt({
    terminal: "cancelled", result: null, outcome: null, recorded: false,
    verification: evidence({ identityVerified: false, settlementRecorded: false, rulesVerified: false }),
    code: "game_run_mismatch",
  }));
  assert.equal(view.kind, "unverified");
  assert.equal(view.title, "结算未完成");
  assert.notEqual(view.title, "挑战成功");
  assert.ok(view.detail.includes("game_run_mismatch"), view.detail);
});

test("a missing receipt is shown as unsettled, never as a success", () => {
  const view = describeSettlementOutcome(null, { reason: "flight_trial_complete" });
  assert.equal(view.kind, "unverified");
  assert.equal(view.title, "结算未完成");
  assert.notEqual(view.title, "挑战成功");
  assert.equal(view.reason, "flight_trial_complete");
});

test("a failed finalize is shown as unsettled and keeps the host error code", () => {
  const view = describeSettlementOutcome(null, { reason: "flight_trial_complete", error: "run_method_unavailable" });
  assert.equal(view.title, "结算未完成");
  assert.notEqual(view.title, "挑战成功");
  assert.ok(view.detail.includes("run_method_unavailable"), view.detail);
  assert.equal(view.reason, "flight_trial_complete");
});

test("the run finalizes before it tears down, and the receipt drives the panel", async () => {
  const { settleRunWithHost } = await import("../src/game/codeGameHost/codeGameRunV2");
  const order: string[] = [];
  const result = await settleRunWithHost({
    outcome: "success",
    reason: "flight_trial_complete",
    identity: { buildId: "build-1", contentDigest: "digest-1", cityId: "city:one", cityRevision: 7, sceneDigest: null },
    finalize: async (payload) => {
      order.push("finalize");
      assert.equal(payload.outcome, "success");
      assert.equal(payload.buildId, "build-1");
      assert.equal(payload.cityRevision, 7);
      // 宿主白名单只认这几个键（多一个键就是 game_argument_invalid）；sceneDigest 参与核验。
      assert.deepEqual(Object.keys(payload).sort(), ["buildId", "cityId", "cityRevision", "contentDigest", "outcome", "reason", "sceneDigest"]);
      return receipt({ result: "win" });
    },
    teardown: async () => { order.push("teardown"); },
  });
  // 顺序是契约：先 finalize（宿主裁定终态）再收尾——先 stop 会让宿主记成取消。
  assert.deepEqual(order, ["finalize", "teardown"]);
  assert.equal(result.finalizeError, null);
  const view = describeSettlementOutcome(result.receipt, { reason: "flight_trial_complete" });
  assert.equal(view.title, "挑战成功");
});

/** P0-03 延迟：finalize 迟迟不回时，收尾必须等它——回执到达后仍然由回执决定面板。 */
test("a delayed finalize still tears down only after it answers, and the late receipt drives the panel", async () => {
  const { settleRunWithHost } = await import("../src/game/codeGameHost/codeGameRunV2");
  const order: string[] = [];
  let release: (value: SettlementReceipt) => void = () => {};
  const pending = new Promise<SettlementReceipt>((resolve) => { release = resolve; });
  const settled = settleRunWithHost({
    outcome: "success",
    reason: "flight_trial_complete",
    identity: { buildId: "build-1", contentDigest: "digest-1", cityId: "city:one", cityRevision: 7, sceneDigest: null },
    finalize: async () => { order.push("finalize"); return pending; },
    teardown: async () => { order.push("teardown"); },
  });
  // finalize 未回：收尾还没有发生。
  await Promise.resolve();
  assert.deepEqual(order, ["finalize"]);
  release(receipt({ terminal: "revoked", result: null, outcome: null, verification: evidence({ rulesVerified: false }) }));
  const result = await settled;
  assert.deepEqual(order, ["finalize", "teardown"]);
  // 迟到的回执是撤销 → 面板不得显示成功。
  const view = describeSettlementOutcome(result.receipt, { reason: "flight_trial_complete" });
  assert.equal(view.kind, "revoked");
  assert.notEqual(view.title, "挑战成功");
});

test("a failed finalize still tears down and reports the host error code", async () => {
  const { settleRunWithHost } = await import("../src/game/codeGameHost/codeGameRunV2");
  const order: string[] = [];
  const result = await settleRunWithHost({
    outcome: "success",
    reason: "flight_trial_complete",
    identity: { buildId: "build-1", contentDigest: "digest-1", cityId: "city:one", cityRevision: 7, sceneDigest: null },
    finalize: async () => { order.push("finalize"); throw new Error("run_method_unavailable"); },
    teardown: async () => { order.push("teardown"); },
  });
  assert.deepEqual(order, ["finalize", "teardown"]);
  assert.equal(result.receipt, null);
  assert.equal(result.finalizeError, "run_method_unavailable");
  const view = describeSettlementOutcome(result.receipt, { reason: "flight_trial_complete", error: result.finalizeError });
  assert.notEqual(view.title, "挑战成功");
  assert.equal(view.title, "结算未完成");
});

test("a finalize without a receipt counts as unsettled", async () => {
  const { settleRunWithHost } = await import("../src/game/codeGameHost/codeGameRunV2");
  const result = await settleRunWithHost({
    outcome: "success",
    reason: "flight_trial_complete",
    identity: { buildId: null, contentDigest: null, cityId: null, cityRevision: null, sceneDigest: null },
    finalize: async () => null,
    teardown: async () => undefined,
  });
  assert.equal(result.receipt, null);
  assert.equal(result.finalizeError, "settlement_receipt_missing");
});

/** P1-01：回执形状与身份严格校验——缺失、类型错、越界、runId 不吻合一律按无回执处理。 */
test("a malformed or foreign host receipt is read as no receipt at all", async () => {
  const { readSettlementReceipt } = await import("../src/game/codeGameHost/cityRuntimeCalls");
  assert.equal(readSettlementReceipt(receipt())?.terminal, "completed");
  // runId 绑定：别的 Run 的回执不是本 Run 的结论。
  assert.equal(readSettlementReceipt(receipt(), "game-run-1")?.terminal, "completed");
  assert.equal(readSettlementReceipt(receipt(), "game-run-other"), null);
  // 取值越界。
  assert.equal(readSettlementReceipt({ ...receipt(), terminal: "unknown" }), null);
  assert.equal(readSettlementReceipt({ ...receipt(), result: "victory" }), null);
  assert.equal(readSettlementReceipt({ ...receipt(), runId: "" }), null);
  assert.equal(readSettlementReceipt(null), null);
  // 字段缺失（缺失 ≠ null）。
  const { recorded, ...withoutRecorded } = receipt();
  assert.equal(readSettlementReceipt(withoutRecorded), null);
  const { verification, ...withoutVerification } = receipt();
  assert.equal(readSettlementReceipt(withoutVerification), null);
  const { reason, ...withoutReason } = receipt();
  assert.equal(readSettlementReceipt(withoutReason), null);
  // 类型错：不得把字符串强转成布尔、也不得把 undefined 当 null 蒙混过去。
  assert.equal(readSettlementReceipt({ ...receipt(), recorded: "true" }), null);
  assert.equal(readSettlementReceipt({ ...receipt(), verification: { ...evidence(), rulesVerified: 1 } }), null);
  assert.equal(readSettlementReceipt({ ...receipt(), result: undefined }), null);
});
