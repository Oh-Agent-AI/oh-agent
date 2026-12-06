import assert from "node:assert/strict";
import { test } from "node:test";

/** RUN-01 T-U2：Runner 引导参数形状校验——身份不完整、来源缺失、补丁不匹配
 * 一律终止态，绝不回退猜测身份。 */

const VALID_SOURCE = { cityId: "city:one", cityRevision: 7, seed: 42 };
const VALID_BOOT = {
  runId: "game-run-1", cityId: "city:one", cityRevision: 7, gameId: "game.test",
  entry: "main", entryExport: "default", presentation: "exclusive", contentDigest: "sha256:abc",
  source: VALID_SOURCE,
};

function withWindow(boot: unknown): void {
  (globalThis as { window?: Record<string, unknown> }).window = { __AV_RUN_BOOT__: boot };
}

test("readCodeRunBoot accepts a complete boot", async () => {
  withWindow(VALID_BOOT);
  const { readCodeRunBoot } = await import("../src/run/boot");
  const result = readCodeRunBoot();
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.runId, "game-run-1");
    assert.equal(result.value.source.seed, 42);
    assert.equal(result.value.source.planPatch, null);
  }
});

test("readCodeRunBoot rejects incomplete identity or source", async () => {
  const { readCodeRunBoot } = await import("../src/run/boot");
  for (const boot of [
    null, undefined, 7, {},
    { ...VALID_BOOT, runId: "" },
    { ...VALID_BOOT, contentDigest: 7 },
    { ...VALID_BOOT, cityRevision: -1 },
    { ...VALID_BOOT, source: { ...VALID_SOURCE, seed: "42" } },
    { ...VALID_BOOT, source: { ...VALID_SOURCE, cityRevision: "7" } },
    { ...VALID_BOOT, source: { ...VALID_SOURCE, cityId: "" } },
    { ...VALID_BOOT, source: { ...VALID_SOURCE, cityId: "city:other" } },
    { ...VALID_BOOT, source: { ...VALID_SOURCE, cityRevision: 8 } },
  ]) {
    withWindow(boot);
    const result = readCodeRunBoot();
    assert.equal(result.ok, false, JSON.stringify(boot));
  }
});
