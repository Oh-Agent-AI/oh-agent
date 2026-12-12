import assert from "node:assert/strict";
import test from "node:test";

// ui-host.ts picks its transport once at load, so the browser Preview branch needs its own process.
test("browser Preview rejects an oversized plugin_request id before posting to the parent", async () => {
  const posted = [];
  globalThis.window = { parent: { postMessage: (message) => posted.push(message) }, addEventListener: () => {} };
  globalThis.location = { href: "http://localhost/preview.html?instanceId=preview-request-id", origin: "http://localhost" };
  try {
    const { invokeHost } = await import("../src/ui-host.ts");
    await assert.rejects(
      invokeHost("plugin_request", { request: { version: 1, requestId: "a".repeat(65), method: "m", payload: {} } }),
      { message: "plugin_request_id_invalid" },
    );
    assert.deepEqual(posted, []);
  } finally {
    delete globalThis.window;
    delete globalThis.location;
  }
});
