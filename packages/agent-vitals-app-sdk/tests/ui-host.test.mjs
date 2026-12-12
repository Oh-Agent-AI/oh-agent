import assert from "node:assert/strict";
import test from "node:test";

test("independent Preview wraps calls in the Tauri request envelope", async () => {
  const calls = [];
  globalThis.window = {
    parent: null,
    __AV_CODE_PREVIEW_ID__: "preview-ipc-test",
    __TAURI__: { core: { invoke: async (command, args) => { calls.push({ command, args }); return { ok: true }; } } },
  };
  const { invokeHost } = await import("../src/ui-host.ts");
  await invokeHost("plugin_request", { request: { version: 1, requestId: "request-1" } });
  assert.deepEqual(calls, [{
    command: "code_game_preview_request",
    args: { request: { previewId: "preview-ipc-test", command: "plugin_request", args: { request: { version: 1, requestId: "request-1" } } } },
  }]);
  delete globalThis.window;
});

test("plugin_request requestId over the 64-byte host limit rejects before invoke", async () => {
  const calls = [];
  globalThis.window = {
    parent: null,
    __TAURI__: { core: { invoke: async (command, args) => { calls.push({ command, args }); return { ok: true }; } } },
  };
  const { invokeHost } = await import("../src/ui-host.ts");
  await assert.rejects(
    invokeHost("plugin_request", { request: { version: 1, instanceId: "inst", requestId: "a".repeat(65), method: "m", payload: {} } }),
    { message: "plugin_request_id_invalid" },
  );
  assert.deepEqual(calls, []);
  delete globalThis.window;
});

test("plugin_request requestId of exactly 64 bytes passes through", async () => {
  const calls = [];
  globalThis.window = {
    parent: null,
    __TAURI__: { core: { invoke: async (command, args) => { calls.push({ command, args }); return { ok: true }; } } },
  };
  const { invokeHost } = await import("../src/ui-host.ts");
  await invokeHost("plugin_request", { request: { version: 1, instanceId: "inst", requestId: "a".repeat(64), method: "m", payload: {} } });
  assert.deepEqual(calls, [{
    command: "plugin_request",
    args: { request: { version: 1, instanceId: "inst", requestId: "a".repeat(64), method: "m", payload: {} } },
  }]);
  delete globalThis.window;
});

test("plugin_request with an empty requestId rejects", async () => {
  const calls = [];
  globalThis.window = {
    parent: null,
    __TAURI__: { core: { invoke: async (command, args) => { calls.push({ command, args }); return { ok: true }; } } },
  };
  const { invokeHost } = await import("../src/ui-host.ts");
  await assert.rejects(
    invokeHost("plugin_request", { request: { version: 1, instanceId: "inst", requestId: "", method: "m", payload: {} } }),
    { message: "plugin_request_id_invalid" },
  );
  assert.deepEqual(calls, []);
  delete globalThis.window;
});

test("plugin_request requestId limit counts UTF-8 bytes, not characters", async () => {
  const calls = [];
  globalThis.window = {
    parent: null,
    __TAURI__: { core: { invoke: async (command, args) => { calls.push({ command, args }); return { ok: true }; } } },
  };
  const { invokeHost } = await import("../src/ui-host.ts");
  // 21 CJK characters = 63 UTF-8 bytes: under the limit.
  await invokeHost("plugin_request", { request: { version: 1, instanceId: "inst", requestId: "あ".repeat(21), method: "m", payload: {} } });
  assert.deepEqual(calls, [{
    command: "plugin_request",
    args: { request: { version: 1, instanceId: "inst", requestId: "あ".repeat(21), method: "m", payload: {} } },
  }]);
  // 22 CJK characters = 66 UTF-8 bytes: over the limit despite only 22 characters.
  await assert.rejects(
    invokeHost("plugin_request", { request: { version: 1, instanceId: "inst", requestId: "あ".repeat(22), method: "m", payload: {} } }),
    { message: "plugin_request_id_invalid" },
  );
  assert.deepEqual(calls, [{
    command: "plugin_request",
    args: { request: { version: 1, instanceId: "inst", requestId: "あ".repeat(21), method: "m", payload: {} } },
  }]);
  delete globalThis.window;
});

test("non-plugin_request commands bypass the requestId guard", async () => {
  const calls = [];
  globalThis.window = {
    parent: null,
    __TAURI__: { core: { invoke: async (command, args) => { calls.push({ command, args }); return { ok: true }; } } },
  };
  const { invokeHost } = await import("../src/ui-host.ts");
  const args = { message: { version: 1, instanceId: "inst", type: "toolbar.update", blob: "x".repeat(500) } };
  await invokeHost("plugin_message", args);
  assert.deepEqual(calls, [{ command: "plugin_message", args }]);
  delete globalThis.window;
});
