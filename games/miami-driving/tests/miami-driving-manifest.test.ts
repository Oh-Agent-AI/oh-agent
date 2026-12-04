import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));

test("manifest V2: driving package declares the code-game contract without payload assets", () => {
  const manifest = JSON.parse(fs.readFileSync(`${packageRoot}game.manifest.json`, "utf8"));
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.gameId, "miami.driving");
  assert.equal(manifest.entry, "src/index.ts");
  assert.deepEqual(manifest.assets, [], "the rules kernel is pure code; GLB/audio assets follow the PR-08 pipeline");
  assert.deepEqual(
    manifest.permissions,
    ["world.read", "roads.read", "input.read", "ui.hud", "audio.play.assets"],
    "permissions must stay inside the SDK GAME_PERMISSIONS_V2 vocabulary; the surface reads go through the in-package city-sdk surface library, not a host grant",
  );
  assert.ok(manifest.permissions.includes("roads.read"), "drive anchors require the roads.graph capability");
  assert.ok(manifest.world.requiredCapabilities.includes("roads.graph"));
  assert.deepEqual(
    manifest.citySdk,
    { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    "the v2 protocol requires an explicit City SDK pin",
  );
  assert.equal(manifest.limits.maxEntities, 1);
});

test("template registers the driving content under the fixed template id", () => {
  const template = JSON.parse(fs.readFileSync(`${packageRoot}template.json`, "utf8"));
  assert.equal(template.templateId, "miami-driving");
  assert.equal(template.runtime, "code");
});
