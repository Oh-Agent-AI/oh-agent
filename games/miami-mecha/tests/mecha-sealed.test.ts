/**
 * Sealed build(封存产物)合同测试:钉住 dist/ 下唯一的封存目录,并在真实 V2
 * Host 上按正式 Run 的同一条件驱动封存的 mecha-run 入口打到规则层终局。
 * 镜像 miami-flight/tests/flight-sealed.test.ts 的先例;但本包依赖边界禁
 * @oh-agent/city-sdk(I4-09),冻结世界沿用 run-entry-host.test.ts 的最小
 * 快照形状,候选批次身份与该冻结头逐字段一致(宿主在 prepare() 拒不一致)。
 *
 * 钉住:
 *  - dist/ 恰有一个含 build.json 的封存目录(0 → 未封存;>1 → 列出陈旧产物);
 *  - 封存 manifest 过 V2 校验且与源 game.manifest.json 深相等(陈旧封存必红);
 *  - build.json 的 bundle/asset 摘要与字节数逐一匹配磁盘字节;
 *  - 封存 bundle 同时导出 mechaRun 与 default(预览壳必须留出口);
 *  - 封存 mecha-run:候选选择前无实体 → 点选开局 → 规划相位经真实事件路径
 *    实体拾取 + 地面拾取(坐标 = cellToMeters 格心,落在高度闸容差内)→
 *    end-turn + fixed step 打到 success / mecha_victory(默认 doctrine 自动
 *    对局在该合成站点上确定性获胜,与 run-entry-host.test.ts 同一口径);
 *  - 收束后 dispose 不漏实体;封存的 default 预览壳仍以 mecha_preview_shell:*
 *    在真实 Host 上收束(镜像 preview-shell-host.test.ts 的断言)。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CodeGameHostV2, createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { createGameAccessV1, validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { cellToMeters } from "../src/run.ts";
import type { CityMechaSite } from "../src/site";

type SealedManifest = Extract<ReturnType<typeof validateCodeGameManifestV2>, { ok: true }>["value"];

/** 封存目录定位与完整性:恰一个 build.json 目录;manifest 过 V2 校验、与源
 *  manifest 深相等;bundle/asset 摘要与字节数逐一核对磁盘字节。 */
function sealedBuild(): { dir: URL; manifest: SealedManifest } {
  const root = new URL("../dist/", import.meta.url);
  let entries: ReturnType<typeof readdirSync>;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    assert.fail("seal is missing, run npm run build");
  }
  const dirs = entries.filter((entry) => entry.isDirectory());
  const sealed = dirs
    .map((entry) => new URL(`${entry.name}/`, root))
    .filter((dir) => {
      try { readFileSync(new URL("build.json", dir)); return true; } catch { return false; }
    });
  if (sealed.length === 0) assert.fail("seal is missing, run npm run build");
  assert.equal(sealed.length, 1,
    `dist/ must hold exactly one sealed build, found ${sealed.length}: ${sealed.map((dir) => fileURLToPath(dir)).join(", ")}`);
  const dir = sealed[0]!;
  const manifestRaw = JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8"));
  const parsed = validateCodeGameManifestV2(manifestRaw);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.ok ? [] : parsed.diagnostics));
  if (!parsed.ok) throw new Error("unreachable");
  // 陈旧封存:源 manifest 漂移后,封存副本必须原样暴露差异。
  assert.deepEqual(manifestRaw, JSON.parse(readFileSync(new URL("../game.manifest.json", import.meta.url), "utf8")),
    "the sealed manifest must deep-equal the source game.manifest.json (a stale seal must fail)");
  // 出口表:预览壳(default)与正式对局(mechaRun)各占一条,均为独占呈现。
  assert.deepEqual(parsed.value.entries, [
    { id: "mecha-preview", export: "default", presentation: ["exclusive"] },
    { id: "mecha-run", export: "mechaRun", presentation: ["exclusive"] },
  ]);
  assert.ok(!parsed.value.permissions.includes("storage.game"), "the sealed manifest must not declare the storage.game permission");
  const record = JSON.parse(readFileSync(new URL("build.json", dir), "utf8")) as {
    bundleDigest: string;
    byteLength: number;
    assetDigests: Record<string, string>;
  };
  const bundle = readFileSync(new URL("game.js", dir));
  assert.equal(`sha256:${createHash("sha256").update(bundle).digest("hex")}`, record.bundleDigest);
  assert.equal(bundle.byteLength, record.byteLength);
  for (const [asset, digest] of Object.entries(record.assetDigests)) {
    assert.equal(`sha256:${createHash("sha256").update(readFileSync(new URL(asset, dir))).digest("hex")}`, digest, asset);
  }
  return { dir, manifest: parsed.value };
}

/** 导入封存 bundle。先 fileURLToPath:Windows 的 URL pathname 已带盘符
 *  ("/C:/…"),直接 pathToFileURL 会再补一个盘符。 */
async function importSealedBundle(dir: URL): Promise<{ mechaRun?: unknown; default?: unknown }> {
  return await import(pathToFileURL(fileURLToPath(new URL("game.js", dir))).href) as {
    mechaRun?: unknown;
    default?: unknown;
  };
}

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

/** 与 run-entry-host.test.ts 同一合成站点(默认 doctrine 自动对局在此确定性
 *  获胜);coordinates 也从这里经 cellToMeters 换算。 */
function makeSite(overrides: Partial<CityMechaSite> = {}): CityMechaSite {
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
    ...overrides,
  };
}

test("the sealed artifact exposes mechaRun and drives a picked move to a deterministic victory on the real host", async () => {
  const sealed = sealedBuild();
  const module = await importSealedBundle(sealed.dir);
  assert.equal(typeof module.mechaRun, "object");
  assert.equal(typeof module.default, "object", "the preview shell stays exported for Studio previews");
  const parsed = sealed.manifest;
  const grant = {
    installationId: "installation-sealed",
    runId: "run-sealed",
    grantedPermissions: [...parsed.permissions],
    status: "active" as const,
  };
  const world = createSnapshotWorldAPIV2(frozenWorld);
  // 批次身份取自同一冻结世界(宿主会与冻结头核验,不一致即拒,H3/I4-08)。
  const site = makeSite();
  const batch = {
    world: { cityId: "test-city", cityRevision: 1, snapshotDigest: "sha256:test-city-snapshot" },
    sites: [
      { id: "battle-site:flat", kind: "flat", payload: site },
      { id: "battle-site:ridge", kind: "ridge", payload: makeSite({ originZ: 900 }) },
    ] as never,
  };
  const host = new CodeGameHostV2({
    manifest: parsed,
    world,
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(parsed, [...parsed.world.requiredCapabilities], grant),
    grant,
    battleSites: batch as never,
    cleanupTimeoutMs: 50,
  });
  await host.prepare(module.mechaRun as never);
  assert.equal(host.status, "ready");
  // 选择前没有实体(MVP-1:点选后才建局);HUD 动作就是两个候选。
  const before = host.telemetry();
  assert.equal(before.entities, 0);
  assert.deepEqual(before.actions.map((action) => action.id), ["site:flat", "site:ridge"]);
  assert.equal((before.hud as { phase?: string } | null)?.phase, "choosing_site");
  const started = host.start(); // 挂起的 onStart 接管会话,不提前 await。
  host.emit("ui.action", { action: "site:flat" });
  const opened = host.telemetry();
  assert.ok(opened.entities >= 4, "点选后生成代理单位");
  assert.equal(opened.actions.map((action) => action.id)[0], "end-turn", "开局后动作表切到玩法动作");
  // 泵过开场 enemy_prepare 演出,进入规划相位。
  let phase = "";
  for (let tick = 0; tick < 200; tick += 1) {
    host.step();
    phase = ((host.telemetry().hud as { phase?: string } | null)?.phase) ?? "";
    if (phase === "player_plan") break;
  }
  assert.equal(phase, "player_plan", `开场演出未收束:phase=${phase}`);
  // ── 一段经真实宿主事件路径的交互:实体拾取选中 Assault,地面拾取下发移动。
  // 实体 id 来自宿主 EntityStoreV1 的确定性 e1..eN 计数(sdk host/entities.ts);
  // 对账生成顺序 = 快照顺序(机甲 → boss → raiders),首个实体 = 首台机甲
  // Assault。宿主公开面(telemetry/hud/actions)不暴露实体 id,因此以游戏
  // 自己的 HUD 回显作为该拾取确实命中的可信确认——id 错则 onPick 静默忽略,
  // selected 不会变成 "Assault"。
  host.emit("pick", { entityId: "e1", worldPosition: cellToMeters(site, { x: 1, y: 1 }), kind: "entity" });
  const selected = host.telemetry().hud as { selected?: string };
  assert.equal(selected.selected, "Assault", "实体拾取必须经宿主路径命中首台机甲");
  // 格心命中(高度 = heights*2,落在高度闸容差内)→ 移动指令显式接受。
  host.emit("pick", { worldPosition: cellToMeters(site, { x: 2, y: 1 }), kind: "ground" });
  const ordered = host.telemetry().hud as { feedback?: string; orders?: Array<{ id: string; move: string | null }> };
  assert.match(ordered.feedback ?? "", /Assault → 2,1/, "移动必须显式接受或显式拒绝并反馈,不得静默忽略");
  assert.equal(ordered.orders?.find((order) => order.id === "Assault")?.move, "2,1");
  // 持续 end-turn + fixed step 打到终局(演出 tick 预算有界,不挂起)。
  for (let turn = 0; turn < 400 && host.telemetry().outcome === null; turn += 1) {
    host.emit("ui.action", { action: "end-turn" });
    for (let tick = 0; tick < 120; tick += 1) host.step();
  }
  const telemetry = host.telemetry();
  assert.equal(telemetry.outcome, "success", `reason=${telemetry.reason}`);
  assert.equal(telemetry.reason, "mecha_victory");
  // 真实对局确实跑过固定步:生成计数 = 2 机甲 + boss + 开场 siege 袭扰者×2,
  // 与 flight-sealed 的精确 spawns 钉法同一口径(对局确定性,计数恒定)。
  assert.equal(telemetry.counters.spawns, 5);
  await started;
  assert.equal(host.status, "finished");
  await host.dispose();
  // 退出不漏实体(与 sibling 测试 disposeAll 后 entitiesLeft === 0 同口径)。
  assert.equal(host.telemetry().entities, 0);
});

test("the sealed preview shell still finishes on the real host with its documented reason", async () => {
  const sealed = sealedBuild();
  const module = await importSealedBundle(sealed.dir);
  const parsed = sealed.manifest;
  const grant = {
    installationId: "installation-sealed-shell",
    runId: "run-sealed-shell",
    grantedPermissions: [...parsed.permissions],
    status: "active" as const,
  };
  const host = new CodeGameHostV2({
    manifest: parsed,
    world: createSnapshotWorldAPIV2(frozenWorld),
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(parsed, [...parsed.world.requiredCapabilities], grant),
    grant,
    cleanupTimeoutMs: 50,
  });
  await host.prepare(module.default as never);
  assert.equal(host.status, "ready");
  await host.start();
  assert.equal(host.status, "finished");
  const telemetry = host.telemetry();
  assert.equal(telemetry.outcome, "success");
  assert.match(telemetry.reason ?? "", /^mecha_preview_shell:/);
  await host.dispose();
  assert.equal(host.telemetry().entities, 0);
});
