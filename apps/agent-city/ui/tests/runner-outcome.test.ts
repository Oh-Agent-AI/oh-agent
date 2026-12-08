import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyRunResult, describeRunOutcome } from "../src/run/runOutcome";

/** F37：结束面板区分 胜利 / 失败（坠毁）/ 超时；原始 reason 只作次要细节。 */

test("success is a win with Chinese copy and the raw reason as secondary detail", () => {
  const view = describeRunOutcome({ outcome: "success", reason: "flight_trial_complete" });
  assert.equal(view.kind, "win");
  assert.equal(view.title, "挑战成功");
  assert.equal(view.reason, "flight_trial_complete");
});

test("a ground crash is a loss titled as a crash, not the raw reason", () => {
  const view = describeRunOutcome({ outcome: "failure", reason: "flight_trial_ground_crash" });
  assert.equal(view.kind, "loss");
  assert.equal(view.title, "坠毁 · 挑战失败");
  assert.notEqual(view.title, view.reason);
  assert.equal(view.reason, "flight_trial_ground_crash");
});

test("a timeout failure is its own result", () => {
  const view = describeRunOutcome({ outcome: "failure", reason: "flight_trial_timeout" });
  assert.equal(view.kind, "timeout");
  assert.equal(view.title, "时间到 · 挑战失败");
  for (const reason of ["race_timeout", "time_up", "mission.timed_out"]) assert.equal(classifyRunResult("failure", reason), "timeout", reason);
});

test("other failures are a plain loss; no outcome is a neutral stop", () => {
  assert.equal(describeRunOutcome({ outcome: "failure", reason: "flight_trial_failed" }).title, "挑战失败");
  const stopped = describeRunOutcome({ outcome: null, reason: "game_finished" });
  assert.equal(stopped.kind, "stopped");
  assert.equal(stopped.reason, null);
  assert.equal(classifyRunResult("failure", "timeoutish_crash"), "loss");
  assert.equal(classifyRunResult(undefined, "flight_trial_timeout"), "stopped");
});
