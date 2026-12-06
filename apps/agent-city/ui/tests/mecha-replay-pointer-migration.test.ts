import test from "node:test";
import assert from "node:assert/strict";

Object.assign(globalThis, { window: { parent: null } });
window.parent = window;
const { createReplayPointerStore } = await import("../src/game/mecha/replayBackend.ts");
const pointer = { schemaVersion: 2 as const, scopeHandle: `sc_${"a".repeat(32)}` };

test("replay pointer migrates once and subsequent writes use scoped storage", async () => {
  let record: { revision: number; value: unknown } = { revision: 0, value: null };
  let legacyReads = 0;
  const io = { request: async <T>(_scope: unknown, action: string, payload: Record<string, unknown>): Promise<T> => {
    if (action === "get") return structuredClone(record) as T;
    assert.equal(action, "cas");
    assert.equal(payload.expectedRevision, record.revision);
    assert.match(payload.operationId as string, /^[a-zA-Z0-9._-]{1,128}$/);
    record = { revision: record.revision + 1, value: payload.value };
    return { revision: record.revision } as T;
  } };
  const store = createReplayPointerStore(async () => { legacyReads += 1; return { revision: 7, value: pointer }; }, io);
  assert.deepEqual(await store.read(), { revision: 1, value: pointer });
  await store.write(1, pointer);
  assert.deepEqual(await store.read(), { revision: 2, value: pointer });
  assert.equal(legacyReads, 1);
});

test("deleted or malformed replay pointers cannot resurrect legacy data", async () => {
  let legacyReads = 0, writes = 0;
  const legacy = async () => { legacyReads += 1; return { revision: 1, value: pointer }; };
  const tombstoneIo = { request: async <T>(): Promise<T> => ({ revision: 3, value: null } as T) };
  await assert.rejects(createReplayPointerStore(legacy, tombstoneIo).read());
  assert.equal(legacyReads, 0);
  const emptyIo = { request: async <T>(_scope: unknown, action: string): Promise<T> => {
    if (action === "cas") writes += 1;
    return { revision: 0, value: null } as T;
  } };
  await assert.rejects(createReplayPointerStore(async () => ({ revision: 1, value: { schemaVersion: 9 } }), emptyIo).read());
  assert.equal(writes, 0);
});
