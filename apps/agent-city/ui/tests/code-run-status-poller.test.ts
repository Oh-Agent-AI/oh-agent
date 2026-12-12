import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunStatusPoller, type RunPollerOutcome } from "../src/run/runStatusPoller";

/**
 * RUN-01 T-U3 + RUN-02 最终审核 P0-03：状态轮询。
 *
 * 旧口径「非 active 即撤销」会把正常通关误判成撤销——finalize 把 Run 落成 finished，
 * 轮询在回执到达之前看到非 active 就宣布撤销。现在只有宿主明确记录的撤销才是
 * revoked；其余非 active 一律是 ended（终态由回执决定）。瞬时失败不算，连续到上限才
 * fail-closed；恢复后计数清零。
 */

const status = (overrides: Partial<{ status: string; terminal: string | null; stopReason: string | null }> = {}) => ({
  status: "active", terminal: null, stopReason: null, ...overrides,
});

test("an active run stays active", async () => {
  const poller = createRunStatusPoller({ readStatus: async () => status(), maxConsecutiveFailures: 3 });
  assert.equal(await poller.tick(), "active");
});

test("a finished run is ended, never revoked", async () => {
  // 正常通关：finalize 把 Run 落成 finished / terminal=completed / stop_reason=finalized。
  let current: ReturnType<typeof status> | null = status({ status: "finished", terminal: "completed", stopReason: "finalized" });
  const poller = createRunStatusPoller({ readStatus: async () => current, maxConsecutiveFailures: 3 });
  assert.equal(await poller.tick(), "ended");
  // 宿主主动停止 / 过期 / 无终态的旧行：同样只是「已结束」。
  current = status({ status: "stopped", terminal: "cancelled", stopReason: "host_stop" });
  assert.equal(await poller.tick(), "ended");
  current = status({ status: "expired" });
  assert.equal(await poller.tick(), "ended");
  current = status({ status: "stopped" });
  assert.equal(await poller.tick(), "ended");
});

test("only a host-recorded revocation reads as revoked", async () => {
  let current: ReturnType<typeof status> | null = status({ status: "stopped", terminal: "revoked", stopReason: "revoked" });
  const poller = createRunStatusPoller({ readStatus: async () => current, maxConsecutiveFailures: 3 });
  assert.equal(await poller.tick(), "revoked");
  // 终止原因单独就能判（终态行还没落库时也一样）。
  current = status({ status: "stopped", terminal: null, stopReason: "revoked" });
  assert.equal(await poller.tick(), "revoked");
});

test("an unreadable host face counts as a failure, not as a revocation", async () => {
  // null（宿主面不可达）按失败计数：未到上限保持 active，是重试不是撤销。
  let current: ReturnType<typeof status> | null = null;
  const poller = createRunStatusPoller({ readStatus: async () => current, maxConsecutiveFailures: 3 });
  assert.equal(await poller.tick(), "active");
  assert.equal(await poller.tick(), "active");
  assert.equal(await poller.tick(), "unconfirmed");
});

test("poller fails closed only after consecutive failures", async () => {
  let failures = 0;
  const poller = createRunStatusPoller({
    readStatus: async () => { if (failures > 0) throw new Error("down"); return status(); },
    maxConsecutiveFailures: 3,
  });
  const outcomes: RunPollerOutcome[] = [];
  failures = 1; outcomes.push(await poller.tick());
  failures = 2; outcomes.push(await poller.tick());
  assert.deepEqual(outcomes, ["active", "active"]);
  failures = 3; outcomes.push(await poller.tick());
  assert.equal(outcomes[2], "unconfirmed");
  // 恢复后计数清零。
  failures = 0;
  assert.equal(await poller.tick(), "active");
  failures = 1;
  assert.equal(await poller.tick(), "active");
});

/** 乱序：一条迟到的 active 读数不会把已经结束的 Run 变回运行中——轮询本身不锁存，
 *  UI 侧的停止标记（stoppedRef）负责忽略停止之后的读数。 */
test("a late active reading does not resurrect an ended run", async () => {
  const readings = [
    status({ status: "finished", terminal: "completed", stopReason: "finalized" }),
    status(),
  ];
  let index = 0;
  const poller = createRunStatusPoller({ readStatus: async () => readings[index++] ?? null, maxConsecutiveFailures: 3 });
  assert.equal(await poller.tick(), "ended");
  // 轮询如实报告它读到的每一条；UI 在第一次 ended 之后就停止采信（见 useCodeGameRun）。
  assert.equal(await poller.tick(), "active");
});
