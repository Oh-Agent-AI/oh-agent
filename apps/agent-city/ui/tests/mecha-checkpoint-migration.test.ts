import test from "node:test";
import assert from "node:assert/strict";

Object.assign(globalThis, { window: { parent: null } });
window.parent = window;
const { loadCheckpointFromPorts } = await import("../src/game/mecha/sequentialCheckpoint.ts");

test("checkpoint migration never restores a deleted record, including a concurrent deletion", async () => {
  let legacyReads = 0, writes = 0;
  const legacy = async () => { legacyReads += 1; return { revision: 4, raw: null }; };
  const tombstone = async () => ({ storageRevision: 3, checkpoint: null });
  await assert.rejects(loadCheckpointFromPorts(tombstone, legacy, async () => { writes += 1; return { revision: 4 }; }), /checkpoint_unavailable/);
  assert.equal(legacyReads, 0);
  assert.equal(writes, 0);
  let reads = 0;
  const concurrentDelete = async () => ++reads === 1 ? { storageRevision: 0, checkpoint: null } : tombstone();
  await assert.rejects(loadCheckpointFromPorts(concurrentDelete, legacy, async () => { throw new Error("revision_conflict"); }), /checkpoint_unavailable/);
  assert.equal(legacyReads, 1);
});

test("checkpoint migration returns the persisted legacy value on first use", async () => {
  let saved: { schemaVersion: 1; revision: number; raw: null } | null = null;
  const read = async () => ({ storageRevision: saved ? 1 : 0, checkpoint: saved });
  const result = await loadCheckpointFromPorts(read, async () => ({ revision: 4, raw: null }), async (revision, value) => {
    assert.equal(revision, 0);
    saved = value as { schemaVersion: 1; revision: number; raw: null };
    return { revision: 1 };
  });
  assert.deepEqual(result, { storageRevision: 1, checkpoint: { schemaVersion: 1, revision: 4, raw: null } });
});
