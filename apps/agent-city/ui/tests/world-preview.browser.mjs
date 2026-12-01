#!/usr/bin/env node
// Run against the City Vite server; this is WebGL integration, not Desktop E2E.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../desktop/ui-dev/package.json", import.meta.url));
const { chromium } = require("playwright");
const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader", "--use-gl=swiftshader"] });
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
const errors = [];
page.on("pageerror", error => errors.push(error.message));
try {
  await page.goto(`${process.argv[2] ?? "http://127.0.0.1:5199"}/tests/world-preview-fixture.html`, { waitUntil: "load" });
  await page.waitForFunction(() => window.worldPreviewTest);
  const initial = await page.evaluate(() => window.worldPreviewTest.apply("#c8452c", "one"));
  assert.equal(initial.status, "rendered", JSON.stringify(initial.diagnostics));
  const before = await page.evaluate(() => window.worldPreviewTest.inspect());
  assert.equal(before.children.length, 3);
  assert.ok(before.calls > 0);
  await page.waitForTimeout(250);
  const moving = await page.evaluate(() => window.worldPreviewTest.inspect());
  for (let index = 0; index < before.children.length; index++) {
    assert.notDeepEqual(moving.children[index].position, before.children[index].position, `plane ${index} must move independently`);
  }
  const updated = await page.evaluate(() => window.worldPreviewTest.apply("#0000ff", "two"));
  assert.equal(updated.status, "rendered", JSON.stringify(updated.diagnostics));
  const after = await page.evaluate(() => window.worldPreviewTest.inspect());
  assert.deepEqual(after.children.map(item => item.uuid), before.children.map(item => item.uuid));
  assert.deepEqual(after.children[0].textures, before.children[0].textures);
  assert.notDeepEqual(after.children[1].textures, before.children[1].textures);
  assert.deepEqual(after.children[2].textures, before.children[2].textures);
  assert.deepEqual(after.camera, before.camera);
  assert.equal(after.stats.leases.created, 3);
  assert.equal(after.stats.applied.appearancesInPlace, 1);
  await page.screenshot({ path: "/tmp/living-world-preview-webgl.png" });
  const disposed = await page.evaluate(() => window.worldPreviewTest.dispose());
  assert.equal(disposed.children, 0);
  assert.equal(disposed.stats.leases.live, 0);
  assert.equal(disposed.stats.leases.released, 3);
  assert.equal(disposed.geometries, 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, firstFrame: initial.receipt.frameId, updatedFrame: updated.receipt.frameId,
    drawCalls: after.calls, geometriesBefore: before.geometries, geometriesAfterDispose: disposed.geometries,
    screenshot: "/tmp/living-world-preview-webgl.png" }));
} finally { await browser.close(); }
