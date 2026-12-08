import assert from "node:assert/strict";
import { test } from "node:test";

/** RUN-01b T-U7：预置行安装目标选择——归档城市排除，已装此游戏的城市优先。 */

const CITIES = () => [
  { cityId: "city:a", name: "A", revision: 3, archived: false },
  { cityId: "city:b", name: "B", revision: 5, archived: true },
  { cityId: "city:c", name: "C", revision: 1, archived: false },
];

test("pickInstallTargets excludes archived cities and prefers existing hosts", async () => {
  const { pickInstallTargets } = await import("../src/game/codeGameHost/launchBlockers");
  const row = {
    gameId: "g", displayName: "g", buildId: "b", pinnedRef: "p", contentDigest: "d", presetStatus: "installed",
    permissions: [], entries: [], installable: true, reason: null,
    cities: [{ installationId: "i", cityId: "city:c", installedCityRevision: 1, status: "installed" }],
  };
  const targets = pickInstallTargets(row as never, CITIES() as never);
  assert.deepEqual(targets.map((city) => city.cityId), ["city:c", "city:a"]);
});

test("pickInstallTargets returns all unarchived cities for an uninstalled preset", async () => {
  const { pickInstallTargets } = await import("../src/game/codeGameHost/launchBlockers");
  const row = {
    gameId: "g", displayName: "g", buildId: "b", pinnedRef: "p", contentDigest: "d", presetStatus: "installed",
    permissions: [], entries: [], installable: true, reason: null, cities: [],
  };
  const targets = pickInstallTargets(row as never, CITIES() as never);
  assert.deepEqual(targets.map((city) => city.cityId), ["city:a", "city:c"]);
});

test("pickLaunchEntry prefers the formal run entry and never falls back to a preview shell", async () => {
  const { pickLaunchEntry } = await import("../src/game/codeGameHost/launchBlockers");
  assert.equal(pickLaunchEntry([
    { id: "flight-preview", presentation: ["exclusive"] },
    { id: "flight-run", presentation: ["exclusive"] },
  ])?.id, "flight-run");
  assert.equal(pickLaunchEntry([{ id: "flight-preview", presentation: ["exclusive"] }]), null);
  assert.equal(pickLaunchEntry([{ id: "flight-preview", presentation: ["exclusive"] }, { id: "flight-run", presentation: ["overlay"] }]), null,
    "only exclusive entries are launchable from the City shelf");
});

test("launchBlockerText maps shelf stop and deactivate failures to Chinese", async () => {
  const { launchBlockerText } = await import("../src/game/codeGameHost/launchBlockers");
  assert.equal(launchBlockerText("city_game_installation_not_found"), "安装不存在或已停用");
  assert.equal(launchBlockerText("city_game_installation_changed"), "安装已变更，请刷新后重试");
  assert.equal(launchBlockerText("game_run_authorization_required"), "未授权启动");
  assert.equal(launchBlockerText("game_launch_expired"), "启动确认已过期");
});

/** F38 回归：货架不得用原生阻塞对话框（window.confirm/alert/prompt）。WebKit 模态框会
 * 冻结 City 页面 JS ≥5s，Host 心跳看门狗随即判 plugin_unresponsive。 */
test("installed games shelf never blocks the City page with a native modal", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/InstalledGamesShelf.tsx", import.meta.url), "utf8");
  const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /window\.(confirm|alert|prompt)\s*\(/);
  assert.match(code, /role="alertdialog"/, "deactivate keeps an in-page confirmation step");
});
