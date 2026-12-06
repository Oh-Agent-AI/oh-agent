import test from "node:test";
import assert from "node:assert/strict";

Object.assign(globalThis, { window: { parent: null } });
window.parent = window;

const { gameStorageGetMigrated } = await import("../src/data/gameStorage.ts");
const scope = {
  gameId: "fixture",
  installationId: "builtin",
  playerScope: { playerId: "local", kind: "local-profile" as const },
};

test("a deleted record is not restored from legacy storage", async () => {
  let legacyReads = 0;
  const io = {
    request: async <T>(): Promise<T> => ({ value: null, revision: 2 } as T),
  };
  const record = await gameStorageGetMigrated(scope, "slot:v1", async () => {
    legacyReads += 1;
    return { value: { stale: true }, revision: 1 };
  }, io);
  assert.deepEqual(record, { value: null, revision: 2 });
  assert.equal(legacyReads, 0);
});

test("migration uses a valid unique operation ID and retains the migrated value", async () => {
  const ids: string[] = [];
  const io = {
    request: async <T>(_scope: typeof scope, action: string, payload: Record<string, unknown>): Promise<T> => {
      if (action === "get") return { value: null, revision: 0 } as T;
      assert.equal(action, "cas");
      assert.equal(payload.expectedRevision, 0);
      assert.deepEqual(payload.value, { score: 42 });
      const id = payload.operationId;
      assert.equal(typeof id, "string");
      assert.match(id as string, /^[a-zA-Z0-9._-]{1,128}$/);
      ids.push(id as string);
      return { revision: 1 } as T;
    },
  };
  const readLegacy = async () => ({ value: { score: 42 }, revision: 5 });
  assert.deepEqual(await gameStorageGetMigrated(scope, "flight-profile:v1", readLegacy, io),
    { value: { score: 42 }, revision: 1 });
  await gameStorageGetMigrated(scope, "flight-profile:v1", readLegacy, io);
  assert.notEqual(ids[0], ids[1]);
});
