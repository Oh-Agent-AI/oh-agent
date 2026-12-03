import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MIAMI_MECHA_ASSET_DECISION_V1, MIAMI_MECHA_GLB_MANIFEST_V1, MIAMI_MECHA_GLB_TOTAL_BYTES, MIAMI_MECHA_PREVIEW_BUDGET_BYTES } from "@oh-agent/miami-mecha/assets";

// R4 两侧钉死：包 `assets.ts` 的 GLB 清单（id/path/bytes/sha256）必须与
// apps/agent-city/ui/src/assets/mecha 下实际文件逐字节一致。包侧
// games/miami-mecha/tests/miami-mecha-assets.test.ts 钉内部一致性；
// 本测试钉「包清单 == 应用实际资产」。GLB 迁入包资产随 PR-08 打包接线。

const glbDir = fileURLToPath(new URL("../src/assets/mecha/", import.meta.url));

test("the packaged GLB inventory matches the shipped asset bytes", () => {
  assert.equal(MIAMI_MECHA_GLB_MANIFEST_V1.length, 7);
  for (const asset of MIAMI_MECHA_GLB_MANIFEST_V1) {
    const fileName = asset.path.replace(/^models\//, "");
    const bytes = readFileSync(glbDir + fileName);
    const digest = createHash("sha256").update(bytes).digest("hex");
    assert.equal(digest, asset.sha256, `${fileName} digest drifted from the packaged inventory`);
    assert.equal(bytes.byteLength, asset.bytes, `${fileName} size drifted from the packaged inventory`);
  }
  assert.equal(MIAMI_MECHA_GLB_TOTAL_BYTES, 6_124_829);
});

test("the mecha GLBs exceed the host preview budget, so the R4 decision keeps them out of preview builds", () => {
  assert.equal(MIAMI_MECHA_PREVIEW_BUDGET_BYTES, 5_000_000);
  assert.ok(MIAMI_MECHA_GLB_TOTAL_BYTES > MIAMI_MECHA_PREVIEW_BUDGET_BYTES);
  assert.equal(MIAMI_MECHA_ASSET_DECISION_V1.choice, "on-demand-install-assets");
  assert.equal(MIAMI_MECHA_ASSET_DECISION_V1.wiringPending, true);
});
