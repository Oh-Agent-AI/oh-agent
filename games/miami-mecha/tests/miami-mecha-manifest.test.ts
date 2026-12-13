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
  // RUN-04 W4-B(D4-08/D4-02=A′):storage.game 移除(W4-I 独立立项)。切片入口
  // (mecha-run)只用到四个面:战场候选(world.read)、HUD(ui.hud)、实体
  // (entities.write.owned)、战术相机(camera.control)。正式 Run 启动前玩家
  // 会看到这份授权清单——input.read / terrain.sample 入口并不使用,不声明
  // (最小授权;I4-07 权限先实现后放开,更不该声明用不到的);不声明任何远程
  // 会话权限(R1)。
  assert.deepEqual([...manifest.permissions].sort(), [
    "camera.control",
    "entities.write.owned",
    "ui.hud",
    "world.read",
  ]);
  // D4-02=A′ / D4-13:切片代理 GLB 进 manifest assets[](正式模型迁移 W4-E 后替换)。
  assert.deepEqual(manifest.assets, [
    { id: "mecha", path: "assets/mecha.glb", type: "model/glb" },
    { id: "kaiju", path: "assets/kaiju.glb", type: "model/glb" },
  ]);
});

test("every declared optional permission is actually used by the entry sources", () => {
  // 最小授权守卫:可选权限各对应一个 SDK 面;声明了却在入口源码里找不到那个面,
  // 就是在向玩家多要授权。
  const manifest = JSON.parse(readFileSync(manifestUrl, "utf8")) as { permissions: string[] };
  const sources = ["../src/index.ts", "../src/run.ts"]
    .map((path) => readFileSync(new URL(path, import.meta.url), "utf8"))
    .join("\n");
  const surfaceOf: Readonly<Record<string, RegExp>> = {
    "input.read": /context\.input\b/,
    "roads.read": /context\.world\??\.roads\b|getRoute\(/,
    "terrain.sample": /terrainSample\(/,
    "storage.game": /context\.storage\b/,
    "audio.play.assets": /context\.audio\b/,
    "entities.write.owned": /context\.entities\b/,
    "camera.control": /context\.camera\b/,
    "ui.hud": /context\.ui\b/,
    "world.read": /context\.world\b|context\.battle\b/,
  };
  for (const permission of manifest.permissions) {
    const surface = surfaceOf[permission];
    assert.ok(surface, `未知权限 "${permission}":先在这里登记它对应的面`);
    assert.match(sources, surface, `权限 "${permission}" 已声明,但入口源码没有用到对应的面——去掉它`);
  }
});
