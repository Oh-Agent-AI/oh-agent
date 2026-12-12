/**
 * `mecha-run` 在真实 V2 Host 上的合同测试(真机同一路径,无第二套生命周期):
 *  - 早失败(setup 期)绝不调 finish:prepare 通过,start 后由 onStart 兑现
 *    (Host 在 preparing 拒 finish——2026-12-05 真机验收的回归锚);
 *  - 多候选:点选 site:<kind> 才建局;开局后挂起的 onStart 接管会话,
 *    end-turn + fixed step 打到规则层终局。
 * 假 context 抓不到的 Host 合同(状态门、onStart 一次性、事件投递、实体预算)
 * 都在这里走真实现。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CodeGameHostV2, createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { createGameAccessV1, validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { mechaRun } from "../src/run.ts";
import type { CityMechaSite } from "../src/site";

/** 最小快照:宿主的批次核验只读 header 的 cityId/cityRevision/snapshotDigest,
 *  其余查询面在本测试路径上不会被触碰(snapshotWorld 全部懒关闭)。不引入
 *  本包未声明的依赖(I4-09:tests 只准 import city-game-sdk 与 node: 内建)。 */
const frozenWorld = {
  schemaVersion: 4,
  header: {
    schemaVersion: 1,
    cityId: "test-city",
    cityRevision: 1,
    seed: 42,
    snapshotDigest: "sha256:test-city-snapshot",
    capabilities: ["world.snapshot"],
  },
  terrain: { tiles: [] },
  roads: [], sites: [], objects: [], anchors: [], volumes: [], places: [], residents: [],
} as never;

function makeSite(): CityMechaSite {
  const size = 10;
  return {
    originX: 200, originZ: 300, yaw: 0, cellW: 8, cellD: 8,
    heights: Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => 2 + (x + y) * 0.5)),
    terrain: Array.from({ length: size }, () => Array.from({ length: size }, () => "flat" as const)),
    buildings: [], blocked: [],
    mechs: [{ id: "Assault" as const, pos: { x: 1, y: 1 } }, { id: "Gunner" as const, pos: { x: 2, y: 2 } }],
    boss: { x: 8, y: 8 },
    raiders: [{ id: "raider-1", pos: { x: 7, y: 2 } }],
    spawnSpread: 0,
  };
}

async function makeHost(candidates: readonly unknown[] | undefined) {
  const parsed = validateCodeGameManifestV2(
    JSON.parse(readFileSync(new URL("../game.manifest.json", import.meta.url), "utf8")),
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed.ok ? [] : parsed.diagnostics));
  if (!parsed.ok) throw new Error("unreachable");
  const grant = {
    installationId: "installation-run",
    runId: "run-mecha-entry",
    grantedPermissions: [...parsed.value.permissions],
    status: "active" as const,
  };
  const world = createSnapshotWorldAPIV2(frozenWorld);
  // 批次身份取自同一冻结世界(宿主会与冻结头核验,不一致即拒,H3/I4-08)。
  const batch = candidates === undefined ? undefined : {
    world: { cityId: "test-city", cityRevision: 1, snapshotDigest: "sha256:test-city-snapshot" },
    sites: candidates as never,
  };
  const host = new CodeGameHostV2({
    manifest: parsed.value,
    world,
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(parsed.value, [...parsed.value.world.requiredCapabilities], grant),
    grant,
    cleanupTimeoutMs: 50,
    ...(batch !== undefined ? { battleSites: batch as never } : {}),
  });
  return host;
}

test("an absent battle face fails through onStart on the real host, never from setup", async () => {
  const host = await makeHost(undefined);
  // prepare 必须成功:setup 里没有任何 finish 调用(preparing 状态会拒)。
  await host.prepare(mechaRun);
  assert.equal(host.status, "ready");
  await host.start();
  assert.equal(host.status, "finished");
  const telemetry = host.telemetry();
  assert.equal(telemetry.outcome, "failure");
  assert.equal(telemetry.reason, "mecha_battle_site_missing");
});

test("multi-candidate choice then end-turn drives the real host to a rules outcome", async () => {
  const host = await makeHost([
    { id: "battle-site:flat", kind: "flat", payload: makeSite() },
    { id: "battle-site:ridge", kind: "ridge", payload: makeSite({ originZ: 900 }) },
  ]);
  await host.prepare(mechaRun);
  assert.equal(host.status, "ready");
  // 选择前没有实体(MVP-1:点选后才建局)。
  assert.equal(host.telemetry().entities, 0);
  assert.deepEqual(host.telemetry().actions.map((action) => action.id), ["site:flat", "site:ridge"]);
  const started = host.start(); // 挂起的 onStart 接管会话,不提前 await。
  host.emit("ui.action", { action: "site:flat" });
  assert.ok(host.telemetry().entities >= 4, "点选后生成代理单位");
  assert.deepEqual(host.telemetry().actions.map((action) => action.id)[0], "end-turn");
  // 持续 end-turn + fixed step 打到终局(演出 tick 预算有界,不挂起)。
  for (let turn = 0; turn < 400 && host.telemetry().outcome === null; turn += 1) {
    host.emit("ui.action", { action: "end-turn" });
    for (let tick = 0; tick < 120; tick += 1) host.step();
  }
  const telemetry = host.telemetry();
  assert.equal(telemetry.outcome, "success", `reason=${telemetry.reason}`);
  assert.equal(telemetry.reason, "mecha_victory");
  await started;
  assert.equal(host.status, "finished");
  host.dispose();
});
