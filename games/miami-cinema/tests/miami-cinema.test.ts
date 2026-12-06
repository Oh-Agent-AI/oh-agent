import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { CodeGameHostV2, createSnapshotWorldAPIV2, type WorldSourceV1 } from "@oh-agent/city-game-sdk/host";
import { createGameAccessV1, validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { MIAMI_CINEMA_CONTENT_V1 } from "../src/content.ts";
import game from "../src/index.ts";

// 迁移 SPEC PR-04 / GR-04 等价性证据（本包侧）：
//   1) manifest V2 通过宿主同一校验器；
//   2) content/cinema-content.json（清单形态）== src/content.ts（运行时权威）；
//   3) canonical digest 钉死——内容任何一侧单独漂移都在这里失败；
//   4) 真实 V2 Host 冒烟：HUD 发布在 setup、finish 在 onStart，运行以
//      content_preview_complete 收束（HUD payload 形状由 2/3 的内容等价测试钉住）。
const contentJsonUrl = new URL("../content/cinema-content.json", import.meta.url);

/** 稳定键序的 canonical JSON（等价性 digest 的输入；两侧行为一致是前提）。 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const contentDigest = createHash("sha256").update(canonicalJson(MIAMI_CINEMA_CONTENT_V1)).digest("hex");

test("game manifest passes the host V2 validator", () => {
  const manifest = JSON.parse(readFileSync(new URL("../game.manifest.json", import.meta.url), "utf8")) as unknown;
  const validated = validateCodeGameManifestV2(manifest);
  assert.equal(validated.ok, true, JSON.stringify(validated.diagnostics));
  if (validated.ok) assert.equal(validated.value.gameId, game.id);
});

test("cinema content source stays identical to the package authority", () => {
  const raw = readFileSync(contentJsonUrl, "utf8");
  assert.deepEqual(JSON.parse(raw), MIAMI_CINEMA_CONTENT_V1);
});

test("cinema content digest stays pinned (GR-04)", () => {
  // 改内容 = 改片子：必须与引擎侧 miami-cinema-content-source.test.ts 同步更新并说明。
  assert.equal(contentDigest, "7f04bcd598f7a03fb41b025d66e030a9a82a4f70b7ed75d4a62eee4c5226763b");
});

test("the packaged content keeps the migrated Miami cinema numbers", () => {
  // 外置前的原值（engine/CityEngine.ts CINEMATIC_HOUR_FROM/TO 与 cityCinematic.ts 调参）。
  assert.equal(MIAMI_CINEMA_CONTENT_V1.dayNightHours.from, 15);
  assert.equal(MIAMI_CINEMA_CONTENT_V1.dayNightHours.to, 19.6);
  assert.equal(MIAMI_CINEMA_CONTENT_V1.speed.omegaShort, 0.61);
  assert.equal(MIAMI_CINEMA_CONTENT_V1.speed.omegaFull, 0.55);
  assert.deepEqual([...MIAMI_CINEMA_CONTENT_V1.shortCut.sweeps], [1.4, 1.2, 1, 0.85, 0.7, 0.55]);
  assert.equal(MIAMI_CINEMA_CONTENT_V1.shortCut.maxSeconds, 52);
});

/** 与 city-game-sdk 无头夹具同形的最小世界源；避免给本包引入未声明的
 * city-sdk 依赖。宿主侧仍走真实的 CodeGameHostV2 校验与生命周期。 */
const worldSource: WorldSourceV1 = {
  city: () => ({ cityId: "test-city", seed: 42, worldRevision: "world-1", layoutId: null }),
  listRoutes: () => [],
  getRoute: () => null,
  sampleTerrain: () => ({ height: 0, normal: [0, 1, 0], walkable: true }),
  listAnchors: () => [],
  queryObjects: () => [],
};

test("the run finishes cleanly on the real V2 host (finish lives in onStart)", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../game.manifest.json", import.meta.url), "utf8")) as unknown;
  const parsed = validateCodeGameManifestV2(manifest);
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
  assert.equal(host.telemetry().counters.hudUpdates, 1);
  assert.deepEqual(host.telemetry().hud, {
    game: "miami.cinema",
    contentId: "miami-cinema-content-v1",
    dayNightHours: { from: 15, to: 19.6 },
    cardRhythm: { titleAtSec: 0.6, titleUntilSec: 5.2, districtLeadSec: 2, districtTailSec: 2.2, finaleLeadSec: 5, finaleTailSec: 60, growthFraction: 0.7 },
    copy: MIAMI_CINEMA_CONTENT_V1.copy,
  });
  await host.start();
  assert.equal(host.status, "finished");
  const telemetry = host.telemetry();
  assert.equal(telemetry.outcome, "success");
  assert.equal(telemetry.reason, "content_preview_complete");
});
