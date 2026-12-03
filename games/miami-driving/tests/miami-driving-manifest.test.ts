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
  assert.ok(manifest.permissions.includes("surface.read"), "the driving kernel reads the deterministic surface contracts");
  assert.ok(manifest.permissions.includes("scene.camera"), "chase-camera safety drives the scene.camera port");
  assert.ok(manifest.permissions.includes("roads.read"), "drive anchors require the roads.graph capability");
  assert.ok(manifest.world.requiredCapabilities.includes("roads.graph"));
  assert.equal(manifest.limits.maxEntities, 1);
});

test("template registers the driving content under the fixed template id", () => {
  const template = JSON.parse(fs.readFileSync(`${packageRoot}template.json`, "utf8"));
  assert.equal(template.templateId, "miami-driving");
  assert.equal(template.runtime, "code");
});
