import assert from "node:assert/strict";
import { test } from "node:test";
import { createRunStatusPoller, type RunPollerOutcome } from "../src/run/runStatusPoller";

/** RUN-01 T-U3：状态轮询——非 active 即撤销；瞬时失败不算，连续到上限才
 * fail-closed；恢复后计数清零。 */

test("poller reports revoked on any non-active status", async () => {
  let status: { status: string } | null = { status: "active" };
  const poller = createRunStatusPoller({ readStatus: async () => status, maxConsecutiveFailures: 3 });
  assert.equal(await poller.tick(), "active");
  status = { status: "stopped" };
  assert.equal(await poller.tick(), "revoked");
  status = { status: "expired" };
  assert.equal(await poller.tick(), "revoked");
  // null（宿主面不可达）按失败计数：未到上限保持 active，是重试不是撤销。
  status = null;
  assert.equal(await poller.tick(), "active");
});

test("poller fails closed only after consecutive failures", async () => {
  let failures = 0;
  const poller = createRunStatusPoller({
    readStatus: async () => { if (failures > 0) throw new Error("down"); return { status: "active" }; },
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
