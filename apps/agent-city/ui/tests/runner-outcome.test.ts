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

/** RUN-02 Closeout P1-9：降级 / 未验证 / 预览的成功不得显示成胜利。 */
test("a degraded success is never shown as a win", () => {
  for (const reason of ["flight_trial_complete_unverified", "degraded: no camera", "flight_preview_shell: kernel shipped"]) {
    assert.equal(classifyRunResult("success", reason), "unverified", reason);
  }
  const view = describeRunOutcome({ outcome: "success", reason: "degraded: no camera" });
  assert.equal(view.kind, "unverified");
  assert.notEqual(view.title, "挑战成功");
  assert.equal(view.reason, "degraded: no camera");
  assert.equal(classifyRunResult("success", "flight_trial_complete"), "win");
});

/** 与 city_runtime.rs::classify_run_result 同一规则：按非字母数字边界切词。 */
test("timeout words match on any non-alphanumeric boundary, not only _ . -", () => {
  for (const reason of ["timeout: exceeded", "timed out", "time up", "out of time"]) {
    assert.equal(classifyRunResult("failure", reason), "timeout", reason);
  }
});
