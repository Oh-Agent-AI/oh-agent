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
