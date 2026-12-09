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

/** P0（#73 审查）：货架轮询异步乱序——晚到的旧响应不得覆盖最新运行状态。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

test("latest-only loader drops a stale poll that resolves after a newer forced refresh", async () => {
  const { createLatestOnlyLoader } = await import("../src/game/codeGameHost/latestOnly");
  const calls: ReturnType<typeof deferred<string>>[] = [];
  const applied: string[] = [];
  const loader = createLatestOnlyLoader(() => { const call = deferred<string>(); calls.push(call); return call.promise; },
    (value) => applied.push(value), () => applied.push("error"));
  // 1) 轮询发出（Host 当时仍在运行）。
  const poll = loader.refresh();
  // 2) 用户点停止：作废在飞轮询；停止完成后强制刷新。
  loader.invalidate();
  const forced = loader.refresh({ force: true });
  // 3) 强制刷新先回来（已停止），旧轮询后回来（仍显示运行中）。
  calls[1].resolve("stopped");
  await forced;
  calls[0].resolve("running");
  await poll;
  assert.deepEqual(applied, ["stopped"], "the late 'running' response must be discarded");
});

test("latest-only loader never overlaps timer polls and ignores errors from stale requests", async () => {
  const { createLatestOnlyLoader } = await import("../src/game/codeGameHost/latestOnly");
  const calls: ReturnType<typeof deferred<number>>[] = [];
  const applied: number[] = [];
  const errors: unknown[] = [];
  const loader = createLatestOnlyLoader(() => { const call = deferred<number>(); calls.push(call); return call.promise; },
    (value) => applied.push(value), (reason) => errors.push(reason));
  const first = loader.refresh();
  void loader.refresh();
  void loader.refresh();
  assert.equal(calls.length, 1, "timer ticks while a poll is in flight are skipped");
  assert.equal(loader.inFlight, true);
  calls[0].resolve(1);
  await first;
  assert.equal(loader.inFlight, false);
  // 乱序：A 发出，强制 B 发出；A 先失败、B 后成功——A 的错误不显示。
  const a = loader.refresh();
  const b = loader.refresh({ force: true });
  calls[1].reject(new Error("stale failure"));
  await a;
  calls[2].resolve(3);
  await b;
  assert.deepEqual(applied, [1, 3]);
  assert.deepEqual(errors, []);
  // 卸载后任何响应都不再应用。
  const late = loader.refresh();
  loader.dispose();
  calls[3].resolve(4);
  await late;
  assert.deepEqual(applied, [1, 3]);
});

test("installed games shelf routes polling and actions through the latest-only loader", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/InstalledGamesShelf.tsx", import.meta.url), "utf8");
  assert.match(source, /createLatestOnlyLoader\(listCityGameInstallations/);
  assert.match(source, /if \(mutating\.current === 0\) refresh\(\)/, "timer polls pause during a user action");
  for (const call of ["launchCityGameRun", "stopCityGameRun", "deactivateCityGameInstall", "installCityGamePreset"]) {
    assert.match(source, new RegExp(`mutate\\(\\(\\) => ${call}\\(`), `${call} invalidates in-flight polls`);
  }
});

/** F42：City 页与 Runner 页（同一 apps/agent-city/ui/src 源）任何地方都不得调用原生阻塞对话框。 */
/** F44：Studio 往返后，挂起期的轮询拒绝不得在货架上残留 plugin_instance_mismatch 红字。
 *  最终评审：actionError 与 pollError 两路分离，visibleError = actionError ?? pollError。 */
test("shelf error channels: poll errors never overwrite or clear action errors", async () => {
  const m = await import("../src/game/codeGameHost/shelfErrors");
  let s = m.EMPTY_SHELF_ERRORS;
  // 用户操作失败 → actionError
  s = m.setShelfActionError(s, new Error("city_game_installation_changed"));
  assert.equal(m.visibleShelfError(s), "city_game_installation_changed");
  // 非瞬时轮询错误不能覆盖 actionError
  s = m.recordShelfPollError(s, new Error("city_game_list_failed"));
  assert.equal(s.pollError, "city_game_list_failed");
  assert.equal(m.visibleShelfError(s), "city_game_installation_changed");
  // 瞬时挂起期拒绝不记录
  const before = s;
  s = m.recordShelfPollError(s, new Error("plugin_instance_mismatch"));
  assert.equal(s, before);
  // 轮询成功只清 pollError，actionError 保留
  s = m.clearShelfPollError(s);
  assert.equal(s.pollError, null);
  assert.equal(m.visibleShelfError(s), "city_game_installation_changed");
  // 两路文本相同时，轮询成功也不会误清 actionError
  s = m.setShelfActionError(s, "plugin_timeout");
  s = m.recordShelfPollError(s, "plugin_timeout");
  s = m.clearShelfPollError(s);
  assert.equal(m.visibleShelfError(s), "plugin_timeout");
  // 用户开始新操作只清 actionError；之后可见的是仍存在的 pollError
  s = m.recordShelfPollError(s, "city_game_list_failed");
  s = m.clearShelfActionError(s);
  assert.equal(s.actionError, null);
  assert.equal(m.visibleShelfError(s), "city_game_list_failed");
  // 只有轮询错误时显示轮询错误
  assert.equal(m.visibleShelfError({ actionError: null, pollError: "p" }), "p");

  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/InstalledGamesShelf.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bsetError\b/, "the shared error state is gone");
  assert.match(source, /const \[actionError, setActionError\] = useState<string \| null>\(null\);/);
  assert.match(source, /const \[pollError, setPollError\] = useState<string \| null>\(null\);/);
  assert.match(source, /visibleShelfError\(\{ actionError, pollError \}\)/);
  assert.equal((source.match(/\}, reportPollError\)/g) ?? []).length, 2, "both poll loaders use the poll error sink");
  assert.match(source, /setRows\(installations\);\s*clearPollError\(\);/, "a successful install poll clears only pollError");
});

/** F42 最终评审：源码守卫覆盖裸 confirm()/alert()/prompt() 与全局对象成员，且不误报方法声明。 */
test("native dialog guard catches bare and global dialog calls without false positives", async () => {
  const { findNativeDialogCalls } = await import("../src/game/codeGameHost/nativeDialogGuard");
  const flagged = [
    'confirm("x")', 'if (a) confirm("x");', 'prompt("x")', 'alert(1)',
    'window.confirm("x")', 'globalThis.prompt("x")', 'self.alert("x")', 'window["confirm"]("x")', "window . confirm('x')",
    'const url = "https://x"; confirm(y)',
  ];
  for (const code of flagged) assert.equal(findNativeDialogCalls(code).length, 1, `should flag: ${code}`);
  const clean = [
    'confirm(binding: SpawnConfirmationBinding, spawnId: string): boolean {', '  async confirm(x) {', 'function confirm(x) {}',
    'store.confirm(x)', 'askConfirm(a)', 'SpawnConfirmation.confirm(a)', 'onConfirm()',
    '// window.confirm("x")', '/* confirm("x") */', 'confirm(): void;', 'private confirm(x): boolean {', 'confirm(x): Promise<void>;',
  ];
  for (const code of clean) assert.deepEqual(findNativeDialogCalls(code), [], `should not flag: ${code}`);
});

test("no City or Runner page source calls a native blocking dialog (bare or window.*)", async () => {
  const { findNativeDialogCalls } = await import("../src/game/codeGameHost/nativeDialogGuard");
  const { readdir, readFile } = await import("node:fs/promises");
  const root = new URL("../src/", import.meta.url);
  const offenders: string[] = [];
  const walk = async (dir: URL): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const next = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) { await walk(next); continue; }
      if (!/\.(ts|tsx|js|mjs)$/.test(entry.name)) continue;
      const hits = findNativeDialogCalls(await readFile(next, "utf8"));
      if (hits.length) offenders.push(`${next.pathname.split("/src/").pop()!} ${hits.join(" ")}`);
    }
  };
  await walk(root);
  assert.deepEqual(offenders, [], `native dialogs freeze the page JS (F38/F42): ${offenders.join(", ")}`);
});
