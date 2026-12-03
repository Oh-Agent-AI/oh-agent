import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";

// 包形态守卫（hello-city/cinema 同款）：manifest V2 必须通过宿主同一校验器，
// 且声明与本包规则内核匹配的最小权限面（SPEC §7.1）。
const manifestUrl = new URL("../game.manifest.json", import.meta.url);

test("game manifest passes the host V2 validator", () => {
  const manifest = JSON.parse(readFileSync(manifestUrl, "utf8")) as unknown;
  const validated = validateCodeGameManifestV2(manifest);
  assert.equal(validated.ok, true, JSON.stringify(validated.ok ? [] : validated.diagnostics));
  if (validated.ok) {
    assert.equal(validated.value.gameId, "miami.mecha");
    assert.equal(validated.value.entry, "src/index.ts");
    assert.equal(validated.value.schemaVersion, 2);
  }
});

test("the manifest declares the mecha permission surface without remote escape hatches", () => {
  const manifest = JSON.parse(readFileSync(manifestUrl, "utf8")) as { permissions: string[]; assets: unknown[] };
  // storage.game 是 §6.3 的既定权限；mecha 远程对战保持宿主内（R1），manifest
  // 不声明任何远程会话权限——外置口子随单独 RFC 落地后再进 manifest。
  assert.deepEqual([...manifest.permissions].sort(), ["input.read", "storage.game", "ui.hud", "world.read"]);
  // R4 定案：预览 build 不携带 GLB；模型资产在打包期（PR-08）以安装资产声明。
  assert.deepEqual(manifest.assets, []);
});
