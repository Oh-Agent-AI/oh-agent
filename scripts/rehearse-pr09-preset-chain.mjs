#!/usr/bin/env node
// PR-09 打包链路演练（可自动化部分）。真机/桌面启动验收仍归桌面会话；本脚本只
// 证明选择→校验→staging 换装的管线机制与 fail-closed 拒绝面。
//
//  0. 守卫：产品选择文件必须为空——演练绝不把任何游戏装进产品。
//  1. 负面腿：对六个真实封存包逐一构造选择，收集显式拒绝原因（当前状态：
//     四官方包 = preset_preview_only（预览壳，玩法接线未落）；两社区包 =
//     preset_manifest_invalid（无 entries））。任何包若意外通过即失败——
//     「可被预置安装」是产品验收后的决定，不是打包链路的副产品。
//  2. 正面腿：合成夹具（临时根目录，绝不触碰产品文件）——复制一份真实 sealed
//     bundle 的字节，改写 manifest 为带真实入口的演练包，按 builtin-games-lib
//     的同一配方重算全部摘要与 buildId，写 canonical manifest/build.json，
//     组装注册表与选择，走 resolvePresetSelection + preparePresetResources 全链，
//     断言 staging 换装后的资源树与 Host 目录形状。
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { canonicalJson, digestArtifactBytes, digestCanonical, verifySealedBuild } from "./builtin-games-lib.mjs";
import { preparePresetResources, resolvePresetSelection } from "./prepare-builtin-game-resources.mjs";

const ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const OFFICIAL = ["miami.flight", "miami.driving", "miami.mecha", "miami.cinema"];
const manifestBytes = (manifest) => `${canonicalJson(manifest)}\n`;
const buildRecordBytes = (record) => `${JSON.stringify(record, null, 2)}\n`;

function main() {
  const registry = JSON.parse(readFileSync(join(ROOT, "apps/agent-city/ui/src/game/runtime/builtin-games.json"), "utf8"));
  const productSelection = JSON.parse(readFileSync(join(ROOT, "apps/desktop/preset-games.selection.json"), "utf8"));

  // 0. 产品选择守卫。
  if (JSON.stringify(productSelection) !== JSON.stringify({ schemaVersion: 1, games: [] })) {
    throw new Error("rehearse_aborted_product_selection_not_empty");
  }

  // 1. 负面腿：当前没有任何包允许进入预置选择。
  const rejections = [];
  for (const entry of registry.entries) {
    const selection = { schemaVersion: 1, games: [{ gameId: entry.gameId, buildId: entry.buildId }] };
    try {
      resolvePresetSelection(ROOT, registry, selection);
      rejections.push({ gameId: entry.gameId, error: "UNEXPECTEDLY_ACCEPTED" });
    } catch (error) {
      rejections.push({ gameId: entry.gameId, error: error.message });
    }
  }
  // driving 的 sourcemap（5.67MB）先撞 2MB 单文件默认上限（preset_unsafe_file），
  // 随后总量（7.08MB）也会撞 5MB 预算——SPEC §7.1/§13 R4 已登记的预览预算决策；
  // 在 R4 落定前这是诚实的现状，不是门缺陷。
  const expected = Object.fromEntries([
    ["miami.flight", "preset_preview_only"],
    ["miami.driving", "preset_unsafe_file"],
    ["miami.mecha", "preset_preview_only"],
    ["miami.cinema", "preset_preview_only"],
    ["community.hello-city", "preset_manifest_invalid"],
    ["community.tower-defense", "preset_manifest_invalid"],
  ]);
  for (const item of rejections) {
    if (item.error !== expected[item.gameId]) {
      throw new Error(`rehearse_negative_leg_drift: ${item.gameId} -> ${item.error} (expected ${expected[item.gameId]})`);
    }
  }

  // 2. 正面腿：合成夹具全链。
  const baseEntry = registry.entries.find(item => item.gameId === "community.hello-city");
  const baseDir = join(ROOT, baseEntry.packageDir, "dist", baseEntry.buildId);
  const temp = mkdtempSync(join(tmpdir(), "pr09-rehearse-"));
  try {
    const fixtureRoot = join(temp, "root");
    const gameId = "rehearsal.preset-fixture";
    const packageDir = "games/rehearsal-fixture";
    const bundle = readFileSync(join(baseDir, "game.js"));
    const sourceMap = readFileSync(join(baseDir, "game.js.map"));
    const manifest = {
      schemaVersion: 2, kind: "code-game", gameId, displayName: "PR-09 Rehearsal Fixture",
      version: "0.1.0", entry: "src/index.ts",
      sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
      citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
      world: { requiredCapabilities: ["world.snapshot"], binding: "capability-based" },
      render: { compatibleProfiles: [] },
      presentation: { supported: ["exclusive"], default: "exclusive" },
      permissions: ["world.read"],
      entries: [{ id: "default", export: "default", presentation: ["exclusive"] }],
      limits: { maxEntities: 1, maxProjectiles: 0 },
      assets: [],
    };
    const manifestJson = manifestBytes(manifest);
    const manifestDigest = digestCanonical(manifest);
    const bundleDigest = digestArtifactBytes(bundle);
    const sourceMapDigest = digestArtifactBytes(sourceMap);
    const assetDigests = {};
    const contentDigest = digestCanonical({ manifestDigest, bundleDigest, sourceMapDigest, assetDigests });
    const sourceRevision = "rehearsal";
    const sdkVersion = baseEntry.sdkVersion;
    const toolchainVersion = baseEntry.toolchainVersion;
    const identity = { domain: "oh-agent-code-game-build-v2", gameId: manifest.gameId, gameVersion: manifest.version,
      manifestDigest, contentDigest, sourceRevision, sdkVersion, toolchainVersion };
    const buildId = createHash("sha256").update(canonicalJson(identity)).digest("hex");
    const record = { schemaVersion: 2, kind: "code-game-build", buildId, gameId: manifest.gameId, gameVersion: manifest.version,
      entry: "default", bundleDigest, sourceMapDigest, manifestDigest, contentDigest, sourceRevision, sdkVersion,
      toolchainVersion, bundler: baseEntry.toolchainVersion.split(";").find(part => part.startsWith("esbuild@")) ?? "esbuild@0.25.12",
      byteLength: bundle.byteLength, assetDigests };
    const dist = join(fixtureRoot, packageDir, "dist", buildId);
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "manifest.json"), manifestJson);
    writeFileSync(join(dist, "build.json"), buildRecordBytes(record));
    writeFileSync(join(dist, "game.js"), bundle);
    writeFileSync(join(dist, "game.js.map"), sourceMap);

    const fixtureEntry = {
      gameId, displayName: manifest.displayName, packageDir, manifest: JSON.parse(manifestJson), buildId,
      bundlePath: `${packageDir}/dist/${buildId}/game.js`, bundleDigest, sourceMapDigest, manifestDigest,
      contentDigest, assetDigests, byteLength: record.byteLength, sourceRevision, sdkVersion, toolchainVersion, sealed: true,
    };
    const registryDigest = digestCanonical({ entries: [fixtureEntry] });
    const fixtureRegistry = { schemaVersion: 1, kind: "builtin-games-registry", generatedBy: "rehearse-pr09-preset-chain.mjs",
      digestFormat: registry.digestFormat, registryDigest, entries: [fixtureEntry] };
    const fixtureSelection = { schemaVersion: 1, games: [{ gameId, buildId }] };
    const resolved = resolvePresetSelection(fixtureRoot, fixtureRegistry, fixtureSelection);
    if (resolved.length !== 1 || resolved[0].hostEntry.gameId !== gameId) throw new Error("rehearse_positive_resolve_failed");
    const target = join(fixtureRoot, "builtin-game-resources");
    const host = preparePresetResources(fixtureRoot, fixtureRegistry, fixtureSelection, target);
    if (host.games.length !== 1 || host.games[0].gameId !== gameId) throw new Error("rehearse_positive_host_failed");
    for (const relative of [".generated-by-oh-agent", "builtin-games.json", join("games", gameId, buildId, "game.js"),
      join("games", gameId, buildId, "manifest.json"), join("games", gameId, buildId, "build.json")]) {
      if (!existsSync(join(target, relative))) throw new Error(`rehearse_positive_missing:${relative}`);
    }
    const swapped = verifySealedBuild(join(target, "games", gameId, buildId));
    if (!swapped.ok) throw new Error(`rehearse_positive_swap_corrupt:${swapped.diagnostics.join(";")}`);

    console.log(JSON.stringify({
      ok: true, script: "scripts/rehearse-pr09-preset-chain.mjs",
      negativeLeg: rejections,
      positiveLeg: { gameId, buildId, hostGames: host.games.map(item => item.gameId) },
      note: "fail-closed gate documented; mechanics proven end-to-end; real desktop acceptance remains open",
    }, null, 2));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

main();
