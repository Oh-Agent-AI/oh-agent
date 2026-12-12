import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  MIAMI_MECHA_ASSET_DECISION_V1,
  MIAMI_MECHA_GLB_MANIFEST_V1,
  MIAMI_MECHA_GLB_TOTAL_BYTES,
  MIAMI_MECHA_PREVIEW_BUDGET_BYTES,
  MIAMI_MECHA_PROXY_ASSETS_V1,
  MIAMI_MECHA_PROXY_TOTAL_BYTES,
} from "../src/assets.ts";

// R4 预算数据守卫：清单内部一致，且继续支撑「GLB 不进预览 build」的定案。
// 应用侧 tests/mecha-asset-budget.test.ts 钉住「包清单 == 应用实际 GLB 文件」。
test("the GLB inventory is internally consistent", () => {
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const asset of MIAMI_MECHA_GLB_MANIFEST_V1) {
    assert.match(asset.id, /^[a-z0-9][a-z0-9._-]{0,63}$/);
    assert.match(asset.path, /\.glb$/);
    assert.match(asset.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isSafeInteger(asset.bytes) && asset.bytes > 0);
    assert.ok(!ids.has(asset.id), "duplicate asset id");
    assert.ok(!paths.has(asset.path), "duplicate asset path");
    ids.add(asset.id);
    paths.add(asset.path);
  }
  assert.equal(MIAMI_MECHA_GLB_MANIFEST_V1.length, 7);
  assert.equal(MIAMI_MECHA_GLB_TOTAL_BYTES, MIAMI_MECHA_GLB_MANIFEST_V1.reduce((total, asset) => total + asset.bytes, 0));
});

test("the R4 decision record stays coherent with the measured budget facts", () => {
  assert.equal(MIAMI_MECHA_PREVIEW_BUDGET_BYTES, 5_000_000);
  assert.equal(MIAMI_MECHA_ASSET_DECISION_V1.decisionId, "miami-mecha-asset-budget:v1");
  assert.equal(MIAMI_MECHA_ASSET_DECISION_V1.choice, "on-demand-install-assets");
  assert.equal(MIAMI_MECHA_ASSET_DECISION_V1.previewBudgetBytes, MIAMI_MECHA_PREVIEW_BUDGET_BYTES);
  assert.equal(MIAMI_MECHA_ASSET_DECISION_V1.glbTotalBytes, MIAMI_MECHA_GLB_TOTAL_BYTES);
  // 六件机甲 GLB 总量超出宿主 5,000,000 字节预览上限——这正是 GLB 走安装资产的原因。
  assert.ok(MIAMI_MECHA_GLB_TOTAL_BYTES > MIAMI_MECHA_PREVIEW_BUDGET_BYTES);
});

// RUN-04 D4-13：切片代理资产单列登记。三处必须一致——本清单、切片 manifest 的
// assets[]、包内实际文件字节；且代理不混进 R4 清单（R4 的总量与结论只针对正式模型）。
test("the slice proxy assets are registered, shipped byte-exact and declared by the manifest", () => {
  const r4Ids = new Set(MIAMI_MECHA_GLB_MANIFEST_V1.map((asset) => asset.id));
  const manifest = JSON.parse(readFileSync(new URL("../game.manifest.json", import.meta.url), "utf8")) as {
    assets: Array<{ id: string; path: string; type: string }>;
  };
  assert.deepEqual(
    manifest.assets.map((asset) => ({ id: asset.id, path: asset.path, type: asset.type })),
    MIAMI_MECHA_PROXY_ASSETS_V1.map((asset) => ({ id: asset.id, path: asset.path, type: "model/glb" })),
    "manifest assets[] must declare exactly the proxy inventory",
  );
  for (const asset of MIAMI_MECHA_PROXY_ASSETS_V1) {
    assert.ok(!r4Ids.has(asset.id), `proxy "${asset.id}" must not be mixed into the R4 model inventory`);
    const bytes = readFileSync(new URL(`../${asset.path}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256, `${asset.path} digest drifted`);
    assert.equal(bytes.byteLength, asset.bytes, `${asset.path} size drifted`);
  }
  assert.equal(MIAMI_MECHA_PROXY_TOTAL_BYTES, MIAMI_MECHA_PROXY_ASSETS_V1.reduce((total, asset) => total + asset.bytes, 0));
  assert.ok(MIAMI_MECHA_PROXY_TOTAL_BYTES < MIAMI_MECHA_PREVIEW_BUDGET_BYTES);
});
