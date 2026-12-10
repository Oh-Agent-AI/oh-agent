import assert from "node:assert/strict";
import { test } from "node:test";
import { describeSettlementOutcome, describeSettlementReceipt } from "../src/run/runOutcome";

/** RUN-02 Closeout：结束面板按**宿主结算回执**展示——不再按客户端自己的 success
 * 展示。terminal=completed 用回执的 result；cancelled / revoked / expired 各有
 * 自己的文案；回执缺失 / 请求失败一律按未结算（中性文案）处理。 */

// ui-host 在模块顶层访问 window.parent；node 测试先放一个最小 stub。
const stubWindow: Record<string, unknown> = {};
stubWindow.parent = stubWindow;
(globalThis as { window?: unknown }).window = stubWindow;

/** 回执形状取自产出方（cityRuntimeCalls 的回执类型），不手写第二份期望。 */
type SettlementReceipt = Parameters<typeof describeSettlementReceipt>[0];

function receipt(overrides: Partial<SettlementReceipt> = {}): SettlementReceipt {
  return {
    runId: "game-run-1",
    terminal: "completed",
    result: "win",
    outcome: "success",
    reason: "flight_trial_complete",
    recorded: true,
    verified: true,
    code: "ok",
    ...overrides,
  };
}

test("a completed win receipt is shown as a success", () => {
  const view = describeSettlementReceipt(receipt({ result: "win" }));
  assert.equal(view.kind, "win");
  assert.equal(view.title, "挑战成功");
  assert.equal(view.reason, "flight_trial_complete");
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
  const view = describeSettlementReceipt(receipt({ terminal: "cancelled", result: null, outcome: null, reason: "host_terminated" }));
  assert.equal(view.kind, "cancelled");
  assert.equal(view.title, "已取消");
  assert.notEqual(view.title, "挑战成功");
  assert.equal(view.reason, "host_terminated");
});

test("revoked and expired receipts have their own copy", () => {
  const revoked = describeSettlementReceipt(receipt({ terminal: "revoked", result: null, outcome: null }));
  assert.equal(revoked.kind, "revoked");
  assert.equal(revoked.title, "授权已撤销");
  assert.notEqual(revoked.title, "挑战成功");
  const expired = describeSettlementReceipt(receipt({ terminal: "expired", result: null, outcome: null }));
  assert.equal(expired.kind, "expired");
  assert.equal(expired.title, "已过期");
  assert.notEqual(expired.title, "挑战成功");
});

test("a rejected settlement keeps the host settlement code visible", () => {
  const view = describeSettlementReceipt(receipt({
    terminal: "cancelled", result: null, outcome: null, recorded: false, verified: false, code: "game_run_mismatch",
  }));
  assert.equal(view.kind, "cancelled");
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
    identity: { buildId: "build-1", contentDigest: "digest-1", cityId: "city:one", cityRevision: 7 },
    finalize: async (payload) => {
      order.push("finalize");
      assert.equal(payload.outcome, "success");
      assert.equal(payload.buildId, "build-1");
      assert.equal(payload.cityRevision, 7);
      // 宿主白名单只认这几个键（多一个键就是 game_argument_invalid）。
      assert.deepEqual(Object.keys(payload).sort(), ["buildId", "cityId", "cityRevision", "contentDigest", "outcome", "reason"]);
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

test("a failed finalize still tears down and reports the host error code", async () => {
  const { settleRunWithHost } = await import("../src/game/codeGameHost/codeGameRunV2");
  const order: string[] = [];
  const result = await settleRunWithHost({
    outcome: "success",
    reason: "flight_trial_complete",
    identity: { buildId: "build-1", contentDigest: "digest-1", cityId: "city:one", cityRevision: 7 },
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
    identity: { buildId: null, contentDigest: null, cityId: null, cityRevision: null },
    finalize: async () => null,
    teardown: async () => undefined,
  });
  assert.equal(result.receipt, null);
  assert.equal(result.finalizeError, "settlement_receipt_missing");
});

test("a malformed host receipt is read as no receipt at all", async () => {
  const { readSettlementReceipt } = await import("../src/game/codeGameHost/cityRuntimeCalls");
  assert.equal(readSettlementReceipt(receipt())?.terminal, "completed");
  assert.equal(readSettlementReceipt({ ...receipt(), terminal: "unknown" }), null);
  assert.equal(readSettlementReceipt({ ...receipt(), result: "victory" }), null);
  assert.equal(readSettlementReceipt({ ...receipt(), runId: "" }), null);
  assert.equal(readSettlementReceipt(null), null);
});
