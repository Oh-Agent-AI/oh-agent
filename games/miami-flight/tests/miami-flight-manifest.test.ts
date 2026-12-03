import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));

test("manifest V2: flight package declares the code-game contract without payload assets", () => {
  const manifest = JSON.parse(fs.readFileSync(`${packageRoot}game.manifest.json`, "utf8"));
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.gameId, "miami.flight");
  assert.equal(manifest.entry, "src/index.ts");
  assert.deepEqual(manifest.assets, [], "the rules kernel is pure code; GLB/preview assets follow the PR-08 pipeline");
  assert.ok(manifest.permissions.includes("storage.game"), "profile persistence goes through the storage.game permission");
  assert.equal(manifest.limits.maxEntities, 1);
});

test("profile port: parse is fail-closed and merge prefers the better record", async () => {
  const { parseProfile, mergeRecord, EMPTY_PROFILE } = await import("../src/profilePort");
  assert.equal(parseProfile(null), null);
  assert.equal(parseProfile({ schemaVersion: "x" }), null);
  const readOnly = parseProfile({ schemaVersion: 2 });
  assert.equal(readOnly?.readOnly, true, "unknown future versions degrade to read-only");
  const parsed = parseProfile({ schemaVersion: 1, tutorialSeen: true, preferences: { muted: true }, records: [{ courseId: "a", bestTimeMs: -5, collisions: 0 }] });
  assert.equal(parsed?.profile.records.length, 0, "negative times are dropped");
  const merged = mergeRecord(EMPTY_PROFILE, { courseId: "a", bestTimeMs: 100, collisions: 1 });
  assert.equal(merged.records[0].bestTimeMs, 100);
  const better = mergeRecord(merged, { courseId: "a", bestTimeMs: 90, collisions: 2 });
  assert.equal(better.records[0].bestTimeMs, 90, "the better final time wins");
});
