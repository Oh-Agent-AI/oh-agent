// ui-host 在模块顶层访问 window.parent；node 测试先放一个最小 stub。
const stubWindow: Record<string, unknown> = {};
stubWindow.parent = stubWindow;
(globalThis as { window?: unknown }).window = stubWindow;

import assert from "node:assert/strict";
import { test } from "node:test";

/** RUN-01 T-U4 + T-U5：claim 配对校验与共用分块读取。配对不一致即拒绝启动；
 * 畸形 base64 / 错序 offset 按完整性失败处理。 */

const VALID_CLAIM = () => ({
  run: {
    runId: "game-run-1", cityId: "city:one", gameId: "game.test", installationId: "inst-1", buildId: "b",
    entry: "main", entryExport: "default", presentation: "exclusive", cityRevision: 7, contentDigest: "d",
    status: "active" as const, expiresAtMs: 1, playerScope: { playerId: "p", kind: "local-profile" as const },
  },
  grant: {
    installationId: "inst-1", runId: "game-run-1", status: "active",
    playerScope: { playerId: "p", kind: "local-profile" as const }, grantedPermissions: ["world.read"],
  },
  manifest: {}, contentDigest: "d",
});

test("validateRunGrantPairing requires run and grant to agree", async () => {
  const { validateRunGrantPairing } = await import("../src/game/codeGameHost/codeGameRunV2");
  assert.equal(validateRunGrantPairing(VALID_CLAIM()), true);
  for (const mutate of [
    (claim: ReturnType<typeof VALID_CLAIM>) => { claim.grant.runId = "game-run-other"; },
    (claim: ReturnType<typeof VALID_CLAIM>) => { claim.grant.installationId = "inst-other"; },
    (claim: ReturnType<typeof VALID_CLAIM>) => { claim.grant.status = "revoked"; },
    (claim: ReturnType<typeof VALID_CLAIM>) => { claim.grant.playerScope.playerId = "someone-else"; },
    (claim: ReturnType<typeof VALID_CLAIM>) => { claim.run.runId = ""; },
    (claim: ReturnType<typeof VALID_CLAIM>) => { claim.contentDigest = "other"; },
  ]) {
    const claim = VALID_CLAIM();
    mutate(claim);
    assert.equal(validateRunGrantPairing(claim), false, JSON.stringify(claim.grant));
  }
});

test("boot must match the claimed run and frozen content identity", async () => {
  const { validateRunBootPairing } = await import("../src/game/codeGameHost/codeGameRunV2");
  const claim = VALID_CLAIM();
  const boot = { ...claim.run };
  assert.equal(validateRunBootPairing(boot, claim), true);
  for (const field of ["runId", "cityId", "gameId", "entry", "entryExport", "presentation", "contentDigest"] as const) {
    assert.equal(validateRunBootPairing({ ...boot, [field]: "different" }, claim), false, field);
  }
  assert.equal(validateRunBootPairing({ ...boot, cityRevision: 8 }, claim), false);
  assert.equal(validateRunBootPairing(boot, { ...claim, contentDigest: "other" }), false);
});

test("only the claimed entry and presentation can be selected", async () => {
  const { selectAuthorizedEntry } = await import("../src/game/codeGameHost/codeGameRunV2");
  const { validateCodeGameManifestV2 } = await import("@oh-agent/city-game-sdk/protocol");
  const manifest = validateCodeGameManifestV2({ schemaVersion: 2, kind: "code-game", gameId: "game.test", displayName: "Test", version: "1.0.0", entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 }, citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: [], binding: "capability-based" }, render: { compatibleProfiles: [] },
    presentation: { supported: ["exclusive", "overlay"], default: "exclusive" }, permissions: ["ui.hud"],
    entries: [{ id: "main", export: "default", presentation: ["exclusive"] }, { id: "other", export: "default", presentation: ["overlay"] }],
    limits: { maxEntities: 1, maxProjectiles: 0 }, assets: [] });
  assert.ok(manifest.ok, manifest.ok ? "" : JSON.stringify(manifest.diagnostics));
  const run = VALID_CLAIM().run;
  assert.equal(selectAuthorizedEntry(manifest.value, run)?.id, "main");
  assert.equal(selectAuthorizedEntry(manifest.value, { ...run, entry: "other", presentation: "overlay" })?.id, "other");
  assert.equal(selectAuthorizedEntry(manifest.value, { ...run, entry: "other" }), undefined);
  assert.equal(selectAuthorizedEntry(manifest.value, { ...run, entry: "missing" }), undefined);
  assert.equal(selectAuthorizedEntry(manifest.value, { ...run, entryExport: "other" }), undefined);
});

test("F20: a formal named-export entry is selected and resolved without falling back to default", async () => {
  const { selectAuthorizedEntry, resolveEntryExport } = await import("../src/game/codeGameHost/codeGameRunV2");
  const { validateCodeGameManifestV2 } = await import("@oh-agent/city-game-sdk/protocol");
  const manifest = validateCodeGameManifestV2({ schemaVersion: 2, kind: "code-game", gameId: "game.test", displayName: "Test", version: "1.0.0", entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 }, citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: [], binding: "capability-based" }, render: { compatibleProfiles: [] },
    presentation: { supported: ["exclusive"], default: "exclusive" }, permissions: ["ui.hud"],
    entries: [{ id: "flight-preview", export: "default", presentation: ["exclusive"] }, { id: "flight-run", export: "flightRun", presentation: ["exclusive"] }],
    limits: { maxEntities: 1, maxProjectiles: 0 }, assets: [] });
  assert.ok(manifest.ok, manifest.ok ? "" : JSON.stringify(manifest.diagnostics));
  const run = { ...VALID_CLAIM().run, entry: "flight-run", entryExport: "flightRun" };
  assert.equal(selectAuthorizedEntry(manifest.value, run)?.id, "flight-run");
  assert.equal(selectAuthorizedEntry(manifest.value, { ...run, entryExport: "default" }), undefined);
  const formal = { id: "formal" };
  const preview = { id: "preview" };
  assert.equal(resolveEntryExport({ default: preview, flightRun: formal }, "flightRun"), formal);
  assert.equal(resolveEntryExport({ default: preview, flightRun: formal }, "default"), preview);
  assert.throws(() => resolveEntryExport({ default: preview }, "flightRun"), /game_entry_invalid/, "never falls back to default");
  assert.throws(() => resolveEntryExport({ default: preview }, "__proto__"), /game_entry_invalid/);
  assert.throws(() => resolveEntryExport({ default: preview }, "toString"), /game_entry_invalid/);
  assert.throws(() => resolveEntryExport(null, "default"), /game_entry_invalid/);
});

test("readChunkedBase64 joins ordered chunks and rejects malformed payloads", async () => {
  const { readChunkedBase64 } = await import("../src/game/codeGameHost/cityRuntimeCalls");
  const joined = await readChunkedBase64(async (path, offset) => {
    assert.equal(path, "game.js");
    if (offset === 0) return { contentBase64: Buffer.from("ex").toString("base64"), byteLength: 5, nextOffset: 2, complete: false };
    return { contentBase64: Buffer.from("it!").toString("base64"), byteLength: 5, nextOffset: 5, complete: true };
  }, "game.js");
  assert.equal(Buffer.from(joined).toString(), "exit!");
  for (const bad of [
    async () => readChunkedBase64(async () => ({ contentBase64: "!!", byteLength: 0, nextOffset: 0, complete: true }), "p"),
    async () => readChunkedBase64(async () => ({ contentBase64: Buffer.from("x").toString("base64"), byteLength: 5, nextOffset: 1, complete: true }), "p"),
    async () => readChunkedBase64(async () => ({ contentBase64: Buffer.from("x").toString("base64"), byteLength: 1, nextOffset: 1, complete: false }), "p"),
  ]) {
    await assert.rejects(bad(), /game_package_integrity_failed/);
  }
});

test("launchBlockerText maps host reason codes and passes unknown ones through", async () => {
  const { launchBlockerText } = await import("../src/game/codeGameHost/launchBlockers");
  assert.equal(launchBlockerText("city_game_incompatible"), "城市缺少所需能力");
  assert.equal(launcherBlocker("game_entry_preview_only"), "缺少正式入口");
  assert.equal(launcherBlocker("some_future_code"), "some_future_code");
  assert.equal(launcherBlocker(null), "暂不可启动");
  function launcherBlocker(reason: string | null): string { return launchBlockerText(reason); }
});
