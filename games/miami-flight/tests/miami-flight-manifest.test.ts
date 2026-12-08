import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));

test("manifest V2: flight package declares both the preview shell and the formal run entry", () => {
  const manifest = JSON.parse(fs.readFileSync(`${packageRoot}game.manifest.json`, "utf8"));
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.gameId, "miami.flight");
  assert.equal(manifest.entry, "src/index.ts");
  // The formal entry owns two placeholder prefabs; the preview shell still ships as `default`.
  assert.deepEqual(manifest.assets.map((asset: { id: string }) => asset.id).sort(), ["gate", "plane"]);
  assert.ok(manifest.entries.some((entry: { id: string; export: string }) => entry.id === "flight-preview"));
  assert.ok(manifest.entries.some((entry: { id: string; export: string }) => entry.id === "flight-run" && entry.export === "flightRun"));
  assert.ok(manifest.permissions.includes("entities.write.owned"), "the run spawns its plane and gates as owned entities");
  // F13（RUN-01 Linux 真机验收）：正式 Runner 尚未注入 storage 端口，两个入口都不
  // 读写档案；声明一个宿主不提供的权限只会让正式启动在确认框前被拒。档案持久化
  // 接线（README 剩余接线项 1）落地时再随实际调用一起加回。
  assert.ok(!manifest.permissions.includes("storage.game"), "do not request storage.game until the host wires it");
  assert.equal(manifest.limits.maxEntities, 16);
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
