import test from "node:test";
import assert from "node:assert/strict";

Object.assign(globalThis, { window: { parent: null } });
window.parent = window;

// Fixture state consumed by the fake host below. Game-scoped storage and legacy
// plugin state are separate stores on the real host, so they stay separate here.
const gameStore = new Map<string, { value: unknown; revision: number }>();
const legacyState = new Map<string, { value: unknown; revision: number }>();
const legacyCheckpointSlot: { revision: number; raw: string | null } = { revision: 0, raw: null };
const seenRequestIds: string[] = [];

const byteLength = (value: string): number => new TextEncoder().encode(value).length;
const failure = (requestId: unknown, code: string) => ({
  version: 1, requestId, ok: false, result: null, error: { code, retryable: false },
});

// Fake desktop host: mirrors the request envelope rules of
// apps/desktop/src-tauri/src/plugin_host.rs validate_plugin_request (requestId
// non-empty and <= 64 UTF-8 bytes, method non-empty and <= 100 bytes, payload an
// object; violations resolve a bounded error response, they never reject)
// plus the minimal plugin.storage.game.* / plugin.state.read semantics.
window.__TAURI__ = { core: { invoke: async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
  if (command !== "plugin_request") throw new Error(`unexpected command: ${command}`);
  const request = (args as { request: Record<string, unknown> }).request;
  const requestId = request.requestId;
  seenRequestIds.push(String(requestId));
  if (request.version !== 1) return failure(requestId, "unsupported_version");
  if (typeof requestId !== "string" || requestId.length === 0 || byteLength(requestId) > 64) return failure(requestId, "invalid_request");
  const method = request.method;
  if (typeof method !== "string" || method.length === 0 || byteLength(method) > 100) return failure(requestId, "invalid_request");
  const payload = request.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return failure(requestId, "invalid_request");
  const ok = (result: unknown) => ({ version: 1, requestId, ok: true, result, error: null });
  const conflict = () => ({ version: 1, requestId, ok: false, result: null, error: { code: "revision_conflict", retryable: false } });
  if (method === "plugin.storage.game.get") {
    const doc = gameStore.get(String(payload.key));
    return ok(doc ? { value: doc.value, revision: doc.revision } : { value: null, revision: 0 });
  }
  if (method === "plugin.storage.game.cas") {
    // A missing document counts as revision 0 (game_storage.rs write_at_current),
    // so expectedRevision 0 creates it at revision 1.
    const key = String(payload.key);
    const doc = gameStore.get(key);
    const current = doc ? doc.revision : 0;
    if (current !== payload.expectedRevision) return conflict();
    const next = current + 1;
    gameStore.set(key, { value: payload.value, revision: next });
    return ok({ revision: next });
  }
  if (method === "plugin.state.read") {
    // The legacy sequential-checkpoint slot answers {revision, raw}; the generic
    // port answers {value, revision} (plugin_state.rs / game_storage.rs shapes).
    if (payload.format === "sequential-checkpoint-v1") return ok({ revision: legacyCheckpointSlot.revision, raw: legacyCheckpointSlot.raw });
    const doc = legacyState.get(String(payload.key));
    return ok(doc ? { value: doc.value, revision: doc.revision } : { value: null, revision: 0 });
  }
  throw new Error(`unexpected method: ${method}`);
} } };
window.__AV_PLUGIN_INSTANCE__ = "plugin-city-1";

const { checkpointBackend } = await import("../src/game/mecha/sequentialCheckpoint.ts");

function resetFixture() {
  gameStore.clear();
  legacyState.clear();
  legacyCheckpointSlot.revision = 0;
  legacyCheckpointSlot.raw = null;
  seenRequestIds.length = 0;
}

function assertAllEnvelopesValid() {
  assert.ok(seenRequestIds.length > 0, "fake host captured no requests");
  for (const id of seenRequestIds) {
    assert.ok(id.length > 0, "requestId must be non-empty");
    assert.ok(byteLength(id) <= 64, `requestId exceeds the 64-byte host envelope: ${id} (${byteLength(id)} bytes)`);
  }
}

test("first-run checkpoint read stays inside the host envelope and seeds the document", async () => {
  resetFixture();
  const backend = await checkpointBackend();
  // The embedded backend issues plugin_request calls through the fake host; a
  // browser IndexedDB backend would never touch __TAURI__.core.invoke.
  const checkpoint = await backend.read();
  assert.ok(seenRequestIds.length > 0);
  assert.deepEqual(checkpoint, { schemaVersion: 1, revision: 0, raw: null });
  assert.deepEqual(gameStore.get("mecha-checkpoint:v1"),
    { value: { schemaVersion: 1, revision: 0, raw: null }, revision: 1 });
  assertAllEnvelopesValid();
});

test("checkpoint commit passes the envelope check and bumps the stored revision", async () => {
  resetFixture();
  const backend = await checkpointBackend();
  await backend.read(); // seeds the first-run document at revision 1
  const next = await backend.write(0, null);
  assert.equal(next, 1);
  assert.deepEqual(gameStore.get("mecha-checkpoint:v1"),
    { value: { schemaVersion: 1, revision: 1, raw: null }, revision: 2 });
  assert.deepEqual(await backend.read(), { schemaVersion: 1, revision: 1, raw: null });
  assertAllEnvelopesValid();
});
