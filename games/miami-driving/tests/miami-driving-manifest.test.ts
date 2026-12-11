import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));

test("manifest V2: driving package declares the code-game contract with the formal entries", () => {
  const manifest = JSON.parse(fs.readFileSync(`${packageRoot}game.manifest.json`, "utf8"));
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.gameId, "miami.driving");
  assert.equal(manifest.entry, "src/index.ts");
  // The formal entry spawns the declared car model: the rules kernel has no
  // art, so the model is a declared placeholder asset (RUN-03 W3-G, G3-14).
  assert.deepEqual(
    manifest.assets,
    [{ id: "car", path: "assets/car.glb", type: "model/glb" }],
    "the formal entry's car model must be a declared model/glb asset",
  );
  assert.deepEqual(
    manifest.permissions,
    [
      "world.read",
      "roads.read",
      "entities.write.owned",
      "input.read",
      "ui.hud",
      "terrain.sample",
      "camera.control",
      "navigation.query",
    ],
    "permissions must stay inside the SDK GAME_PERMISSIONS_V2 vocabulary and inside the runner's supported set; unimplemented permissions (audio) must not be declared",
  );
  assert.ok(manifest.permissions.includes("roads.read"), "drive anchors require the roads.graph capability");
  assert.ok(manifest.permissions.includes("navigation.query"), "the support surface reads go through the navigation permission");
  assert.ok(manifest.world.requiredCapabilities.includes("roads.graph"));
  // The support surface is a declared capability: the host compiles it and
  // binds the capability to the compile result (SPEC §5.2, C3-07).
  assert.ok(manifest.world.requiredCapabilities.includes("navigation.surface"));
  assert.deepEqual(
    manifest.entries.map((entry: { id: string }) => entry.id),
    ["driving-preview", "driving-run", "driving-run-vtol"],
    "the formal entry ids must not end with preview (pickLaunchEntry)",
  );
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
