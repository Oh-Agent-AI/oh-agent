#!/usr/bin/env node
// End-to-end browser regression: V2 sealed asset bytes must reach GLTFLoader
// without a workspace URL fallback; a short V2 run must remain terminal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../desktop/ui-dev/package.json", import.meta.url));
const { chromium } = require("playwright");
const asset = [...readFileSync(new URL("../../../../games/hello-city/assets/cube.glb", import.meta.url))];
const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader", "--use-gl=swiftshader"] });
const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
const unexpectedFetch = [];
await page.route("**/no-workspace-assets/**", route => { unexpectedFetch.push(route.request().url()); return route.abort(); });
try {
  await page.goto(process.argv[2] ?? "http://127.0.0.1:5199/", { waitUntil: "load", timeout: 60000 });
  await page.waitForFunction(() => window.__ohAgentCodeGame?.ready(), null, { timeout: 60000 });
  const manifest = {
    schemaVersion: 2, kind: "code-game", gameId: "test.sealed-preview", displayName: "Sealed preview", version: "1.0.0",
    entry: "src/index.ts", sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
    citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: ["world.snapshot"], binding: "capability-based" },
    render: { compatibleProfiles: [] }, presentation: { supported: ["exclusive"], default: "exclusive" },
    permissions: ["world.read", "entities.write.owned", "ui.hud"],
    entries: [{ id: "default", export: "default", presentation: ["exclusive"] }],
    limits: { maxEntities: 1, maxProjectiles: 0 }, assets: [{ id: "cube", path: "no-workspace-assets/cube.glb", type: "model/glb" }],
  };
  await page.evaluate(async ({ manifest, asset }) => {
    await window.__ohAgentCodeGame.start({ manifest, assetBytes: { cube: new Uint8Array(asset) },
      assetBaseUrl: location.origin + "/", bundleText: 'export default { id:"test.sealed-preview", setup(ctx) { ctx.entities.spawn("cube", {position:[0,20,0]}); } };' });
  }, { manifest, asset });
  await page.waitForFunction(() => window.__ohAgentCodeGame.status() === "running", null, { timeout: 20000 });
  assert.equal(await page.evaluate(() => window.__ohAgentCodeGame.telemetry().entities), 1);
  assert.deepEqual(unexpectedFetch, [], "sealed assets must not be fetched from the workspace");
  await page.evaluate(() => window.__ohAgentCodeGame.stop());
  await page.waitForFunction(() => window.__ohAgentCodeGame.status() === "finished", null, { timeout: 10000 });
  const missing = await page.evaluate(async (manifest) => {
    try {
      await window.__ohAgentCodeGame.start({ manifest, assetBytes: {}, assetBaseUrl: location.origin + "/",
        bundleText: 'export default { id:"test.sealed-preview", setup() {} };' });
      return "unexpected success";
    } catch (error) { return String(error); }
  }, manifest);
  assert.match(missing, /sealed asset bytes are missing/);
  assert.deepEqual(unexpectedFetch, [], "a missing sealed asset must fail closed without a URL fetch");
  const noAssetManifest = { ...manifest, gameId: "test.instant-preview", assets: [] };
  await page.evaluate(async (manifest) => {
    await window.__ohAgentCodeGame.start({ manifest, assetBytes: {}, bundleText: 'export default { id:"test.instant-preview", setup(ctx) { ctx.onStart(async () => {}); } };' });
  }, noAssetManifest);
  await page.waitForFunction(() => window.__ohAgentCodeGame.status() === "finished", null, { timeout: 10000 });
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__ohAgentCodeGame.status()), "finished");
  console.log("V2 sealed asset forwarding and terminal-state regression: passed");
} finally { await browser.close(); }
