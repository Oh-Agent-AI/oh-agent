// F14（RUN-01 Linux 真机验收）：打包选品不能再是空数组，且每个被选中的预置游戏
// 必须真能走正式 Runner——有非 preview 的 exclusive 入口，且声明的权限全部在
// Runner allow-list（city_run_window.rs SUPPORTED_RUN_PERMISSIONS）之内；否则
// 玩家装上就只能看到 game_permission_unsupported（F13）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePresetSelection } from "../prepare-builtin-game-resources.mjs";

const ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const read = (path) => readFileSync(join(ROOT, path), "utf8");

function runnerAllowList() {
  const source = read("apps/desktop/src-tauri/src/city_run_window.rs");
  const match = source.match(/const SUPPORTED_RUN_PERMISSIONS: \[&str; \d+\] = \[([^\]]*)\];/);
  assert.ok(match, "SUPPORTED_RUN_PERMISSIONS must stay a literal array");
  return new Set([...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]));
}

test("the release selection ships the sealed formal Flight entry", () => {
  const registry = JSON.parse(read("apps/agent-city/ui/src/game/runtime/builtin-games.json"));
  const selection = JSON.parse(read("apps/desktop/preset-games.selection.json"));
  const resolved = resolvePresetSelection(ROOT, registry, selection);
  const flight = resolved.find((item) => item.hostEntry.gameId === "miami.flight");
  assert.ok(flight, "miami.flight must be selected for the desktop package");
  const registryEntry = registry.entries.find((entry) => entry.gameId === "miami.flight");
  assert.equal(flight.hostEntry.buildId, registryEntry.buildId, "selection pins the currently sealed build");
  const formal = registryEntry.manifest.entries.find((entry) => entry.id === "flight-run");
  assert.ok(formal && formal.presentation.includes("exclusive"), "flight-run is the launchable exclusive entry");
});

test("every selected preset only requests permissions the formal Runner provides", () => {
  const allow = runnerAllowList();
  const registry = JSON.parse(read("apps/agent-city/ui/src/game/runtime/builtin-games.json"));
  const selection = JSON.parse(read("apps/desktop/preset-games.selection.json"));
  for (const item of selection.games) {
    const entry = registry.entries.find((candidate) => candidate.gameId === item.gameId);
    const unsupported = entry.manifest.permissions.filter((permission) => !allow.has(permission));
    assert.deepEqual(unsupported, [], `${item.gameId} would be rejected with game_permission_unsupported`);
    const launchable = entry.manifest.entries.filter((candidate) => candidate.presentation.includes("exclusive")
      && !/(^|[-_.])preview$/i.test(candidate.id));
    assert.ok(launchable.length > 0, `${item.gameId} needs a non-preview exclusive entry`);
  }
});

test("the committed Host preset catalog matches the selection", () => {
  const host = JSON.parse(read("apps/desktop/src-tauri/builtin-game-resources/builtin-games.json"));
  const selection = JSON.parse(read("apps/desktop/preset-games.selection.json"));
  assert.deepEqual(host.games.map((game) => [game.gameId, game.buildId]),
    selection.games.map((game) => [game.gameId, game.buildId]).sort((a, b) => a[0].localeCompare(b[0])));
});
