import assert from "node:assert/strict";
import { test } from "node:test";
import type { CityGameInstallRowV1 } from "../src/game/codeGameHost/cityRuntimeCalls";

/**
 * I4-12 双入口闸门（2026-12-13 裁定）的守卫。
 *
 * 规则（每条对应一个失败方向）：
 * 1. 开关在**注册表**里、per-game：UI 不得硬编码 gameId；没开闸的游戏保持今天的行为。
 * 2. 只有「正式包入口确实可启动」（launchable + 非 preview 的 exclusive 入口）才隐藏
 *    City 侧内建入口；仅「已安装」不算。
 * 3. 数据不可得（读不到安装列表 / 货架数据出错）→ fail-open，保留内建入口。
 */

/** 正式入口（mecha-run）与 preview 壳（mecha-preview）：与注册表里的 mecha manifest 同形。 */
const FORMAL_ENTRY = [{ id: "mecha-run", presentation: ["exclusive"] }];
const PREVIEW_ONLY_ENTRY = [{ id: "mecha-preview", presentation: ["exclusive"] }];

function installRow(overrides: Partial<CityGameInstallRowV1> & { gameId: string }): CityGameInstallRowV1 {
  return {
    installationId: "install-mecha",
    cityId: "city-a",
    cityName: "A",
    displayName: "Mecha",
    buildId: "b".repeat(64),
    installedCityRevision: 3,
    currentCityRevision: 3,
    status: "installed",
    installedAtMs: 1,
    updatedAtMs: 1,
    activeRunId: null,
    entries: FORMAL_ENTRY,
    launchable: true,
    reason: null,
    ...overrides,
  } as CityGameInstallRowV1;
}

test("a game without the registry switch keeps its City-side built-in entry", async () => {
  const { cityBuiltinEntryHiddenV1 } = await import("../src/game/codeGameHost/cityBuiltinEntryGate");
  const { builtinGameCityEntryGateV1 } = await import("../src/game/runtime/builtinGamesRegistry");
  // 开关是 per-game 的：只有注册表点名的游戏被开闸，其余保持今天的行为。
  assert.equal(builtinGameCityEntryGateV1("miami.mecha"), "hide-when-formal-launchable");
  assert.equal(builtinGameCityEntryGateV1("miami.flight"), null);
  assert.equal(builtinGameCityEntryGateV1("miami.driving"), null);
  // 没开闸 = 即使包里已经有可启动的正式入口，City 侧内建入口也不动。
  assert.equal(cityBuiltinEntryHiddenV1({
    gate: null,
    rows: [installRow({ gameId: "miami.flight" })],
    gameId: "miami.flight",
  }), false);
  assert.equal(cityBuiltinEntryHiddenV1({
    gate: null,
    rows: [installRow({ gameId: "miami.mecha" })],
    gameId: "miami.mecha",
  }), false);
});

test("the switch hides the City-side built-in entry once the formal packaged entry is launchable", async () => {
  const { cityBuiltinEntryHiddenV1 } = await import("../src/game/codeGameHost/cityBuiltinEntryGate");
  assert.equal(cityBuiltinEntryHiddenV1({
    gate: "hide-when-formal-launchable",
    rows: [installRow({ gameId: "miami.mecha" })],
    gameId: "miami.mecha",
  }), true);
  // 别的游戏的正式入口不牵连本游戏。
  assert.equal(cityBuiltinEntryHiddenV1({
    gate: "hide-when-formal-launchable",
    rows: [installRow({ gameId: "miami.flight" })],
    gameId: "miami.mecha",
  }), false);
});

test("merely installed is not enough: the built-in entry stays until the formal entry can actually start", async () => {
  const { cityBuiltinEntryHiddenV1, formalEntryLaunchableV1 } = await import("../src/game/codeGameHost/cityBuiltinEntryGate");
  // 装了但起不来（城市能力不足 / 清单不可用）→ 仍保留内建入口。
  assert.equal(cityBuiltinEntryHiddenV1({
    gate: "hide-when-formal-launchable",
    rows: [installRow({ gameId: "miami.mecha", launchable: false, reason: "city_game_incompatible" })],
    gameId: "miami.mecha",
  }), false);
  // 只有 preview 壳 → 不算「正式入口可启动」，仍保留内建入口。
  assert.equal(cityBuiltinEntryHiddenV1({
    gate: "hide-when-formal-launchable",
    rows: [installRow({ gameId: "miami.mecha", entries: PREVIEW_ONLY_ENTRY })],
    gameId: "miami.mecha",
  }), false);
  assert.equal(formalEntryLaunchableV1(installRow({ gameId: "miami.mecha", entries: PREVIEW_ONLY_ENTRY })), false);
  assert.equal(formalEntryLaunchableV1(installRow({ gameId: "miami.mecha" })), true);
});

test("unavailable shelf data keeps the City-side built-in entry (fail-open)", async () => {
  const { cityBuiltinEntryHiddenV1 } = await import("../src/game/codeGameHost/cityBuiltinEntryGate");
  // 读不到安装列表 → 数据不可得 → 保留内建入口，不藏掉玩家已有功能。
  assert.equal(cityBuiltinEntryHiddenV1({
    gate: "hide-when-formal-launchable",
    rows: null,
    gameId: "miami.mecha",
  }), false);
  // 读到了但这台机器没装 → 同样保留。
  assert.equal(cityBuiltinEntryHiddenV1({
    gate: "hide-when-formal-launchable",
    rows: [],
    gameId: "miami.mecha",
  }), false);
});

test("the registry digest locks the per-game switch", async () => {
  const { BUILTIN_GAME_REGISTRY_V1 } = await import("../src/game/runtime/builtinGamesRegistry");
  const { digestCanonical } = await import("../../../../scripts/builtin-games-lib.mjs");
  assert.equal(digestCanonical({ entries: BUILTIN_GAME_REGISTRY_V1.entries }), BUILTIN_GAME_REGISTRY_V1.registryDigest);
  // 改开关就会改摘要：闸门与封存件一样是摘要锁定的内容。
  const tampered = BUILTIN_GAME_REGISTRY_V1.entries.map((entry) => entry.gameId === "miami.mecha"
    ? { ...entry, cityEntryGate: "never" as never }
    : entry);
  assert.notEqual(digestCanonical({ entries: tampered }), BUILTIN_GAME_REGISTRY_V1.registryDigest);
});

test("the Host preset catalog keeps its frozen schema (the switch never leaks into it)", async () => {
  const { readFile } = await import("node:fs/promises");
  const host = JSON.parse(await readFile(new URL("../../../desktop/src-tauri/builtin-game-resources/builtin-games.json", import.meta.url), "utf8"));
  assert.equal(host.kind, "builtin-games");
  for (const game of host.games) {
    assert.deepEqual(Object.keys(game).sort(), ["buildId", "bundleDir", "contentDigest", "gameId", "pinnedRef"],
      "the Host registry entry schema is frozen; the per-game switch lives in the City registry");
  }
});

test("the City UI never hardcodes a game id for the double-entry switch", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/CityApp.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /miami\.[a-z]+/, "the built-in entry must resolve its game id from the activity catalog");
  assert.match(source, /useCityBuiltinEntryGate/, "the built-in entry must consult the registry gate");
});
