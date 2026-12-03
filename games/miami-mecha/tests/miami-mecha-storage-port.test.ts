import test from "node:test";
import assert from "node:assert/strict";
import {
  CHECKPOINT_KEY,
  parseCheckpoint,
  parseStoredCheckpoint,
  validRaw,
  validRevision,
} from "../src/storage.ts";

// 存储 port 契约（§6.3）：port 数据校验失败必须显式失败（fail-closed），
// 宿主适配器不得静默回退。这里钉住 port 校验器的行为。
test("checkpoint revisions accept only safe non-negative integers", () => {
  assert.ok(validRevision(0));
  assert.ok(validRevision(42));
  assert.ok(!validRevision(-1));
  assert.ok(!validRevision(1.5));
  assert.ok(!validRevision(Number.MAX_SAFE_INTEGER + 1));
  assert.ok(!validRevision("3"));
});

test("checkpoint payloads fail closed on malformed envelopes", () => {
  assert.ok(!validRaw("not json"));
  assert.ok(!validRaw(JSON.stringify({ schema: "other-schema:v1", savedAt: "2026-01-01T00:00:00.000Z", archive: "x" })));
  assert.ok(!validRaw(JSON.stringify({ schema: "mecha-sequential-replay-entry:v1", savedAt: "not-a-timestamp", archive: "x" })));
  const raw = JSON.stringify({ schema: "mecha-sequential-replay-entry:v1", savedAt: "2026-12-04T00:00:00.000Z", archive: "a".repeat(100) });
  assert.ok(validRaw(raw));
  assert.throws(() => parseCheckpoint({ revision: -1, raw: null }), /checkpoint_unavailable/);
  assert.deepEqual(parseCheckpoint({ revision: 7, raw: null }), { revision: 7, raw: null });
  assert.equal(parseStoredCheckpoint(undefined), null);
  assert.deepEqual(parseStoredCheckpoint({ schemaVersion: 1, revision: 3, raw: null }), { schemaVersion: 1, revision: 3, raw: null });
  assert.throws(() => parseStoredCheckpoint({ schemaVersion: 2, revision: 3, raw: null }), /checkpoint_unavailable/);
});

test("the checkpoint key keeps its player-data stateKey", () => {
  assert.equal(CHECKPOINT_KEY, "mecha-checkpoint:v1");
});
