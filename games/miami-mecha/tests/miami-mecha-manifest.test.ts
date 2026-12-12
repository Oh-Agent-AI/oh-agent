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
  // RUN-04 W4-B(D4-08/D4-02=A′):storage.game 移除(W4-I 独立立项),实体写入/
  // 相机/地形采样为切片所需;不声明任何远程会话权限(R1)。
  assert.deepEqual([...manifest.permissions].sort(), [
    "camera.control",
    "entities.write.owned",
    "input.read",
    "terrain.sample",
    "ui.hud",
    "world.read",
  ]);
  // D4-02=A′ / D4-13:切片代理 GLB 进 manifest assets[](正式模型迁移 W4-E 后替换)。
  assert.deepEqual(manifest.assets, [
    { id: "mecha", path: "assets/mecha.glb", type: "model/glb" },
    { id: "kaiju", path: "assets/kaiju.glb", type: "model/glb" },
  ]);
});
