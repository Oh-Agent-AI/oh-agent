// F22 end-to-end through the real ui-host: createCityDraft's validation must tell plugin_host it is
// about to block (heartbeat busyMs) and wait for the acknowledgement before the plan runs.
import test from "node:test";
import assert from "node:assert/strict";

const calls: Array<{ command: string; message?: Record<string, unknown>; at: number }> = [];
Object.assign(globalThis, { window: {
  parent: undefined,
  __AV_PLUGIN_INSTANCE__: "plugin-creator-studio-1",
  __TAURI__: { core: { invoke: async (command: string, args: { message?: Record<string, unknown> }) => {
    calls.push({ command, message: args.message, at: performance.now() });
    await new Promise(resolve => setTimeout(resolve, 15));
  } } },
} });

test("cityDraftValidation declares busy to the host before the blocking plan (F22)", async () => {
  const { cityDraftValidation } = await import("../src/contracts/cityLifecycle.ts");
  const start = performance.now();
  const result = await cityDraftValidation("Draft City", 20261117, "f22-op-1");
  const done = performance.now();
  assert.equal(result.ok, true);
  const busy = calls.filter(call => call.command === "plugin_message" && call.message?.type === "heartbeat" && (call.message.diagnostic as { busyMs?: number } | undefined)?.busyMs === 15_000);
  assert.equal(busy.length, 1, "exactly one busy heartbeat for the one blocking stretch");
  assert.equal(busy[0]!.message!.instanceId, "plugin-creator-studio-1");
  assert.ok(busy[0]!.at >= start && busy[0]!.at + 15 <= done, "acknowledged before the validation completed");
  // The plan is cold in this process, so the blocking stretch starts only after the ack (>=15ms) and tick.
  assert.ok(done - (busy[0]!.at + 15) > 50, "the blocking plan ran after the busy acknowledgement");
});
