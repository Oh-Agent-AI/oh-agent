import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CodeGameHostV2, createSnapshotWorldAPIV2, type WorldSourceV1 } from "@oh-agent/city-game-sdk/host";
import { createGameAccessV1, validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import game from "../src/index.ts";

// 预览壳必须在真实 V2 Host 上可运行：finish 只允许出现在 onStart（Host 进入
// running 之后）。setup 内直接 finish 会在 prepare() 期被 preparing 状态拒绝
// （真机验收 2026-12-05 的 finish() requires a running game (status preparing)）。

/** 与 SDK 无头夹具同形的最小世界源；不引入本包未声明的依赖。 */
const worldSource: WorldSourceV1 = {
  city: () => ({ cityId: "test-city", seed: 42, worldRevision: "world-1", layoutId: null }),
  listRoutes: () => [],
  getRoute: () => null,
  sampleTerrain: () => ({ height: 0, normal: [0, 1, 0], walkable: true }),
  listAnchors: () => [],
  queryObjects: () => [],
};

test("the preview shell prepares and finishes on the real V2 host", async () => {
  const parsed = validateCodeGameManifestV2(
    JSON.parse(readFileSync(new URL("../game.manifest.json", import.meta.url), "utf8")),
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed.ok ? [] : parsed.diagnostics));
  if (!parsed.ok) return;
  const grant = {
    installationId: "installation-shell",
    runId: "run-shell",
    grantedPermissions: [...parsed.value.permissions],
    status: "active" as const,
  };
  const host = new CodeGameHostV2({
    manifest: parsed.value,
    world: createSnapshotWorldAPIV2(worldSource),
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(parsed.value, [...parsed.value.world.requiredCapabilities], grant),
    grant,
    cleanupTimeoutMs: 50,
  });
  await host.prepare(game);
  assert.equal(host.status, "ready");
  await host.start();
  assert.equal(host.status, "finished");
  const telemetry = host.telemetry();
  assert.equal(telemetry.outcome, "success");
  assert.match(telemetry.reason ?? "", /^driving_preview_shell:/);
});
