import test from "node:test";
import assert from "node:assert/strict";

// 普通 Studio 校验入口不能顺带改变调用方全局状态；QuickJS 的 globalThis 注册
// 只属于 embedded-gate。把两个入口混回同一个 barrel 时，这条守卫应失败。
test("the general gate entry does not register the embedded QuickJS global", async () => {
  assert.equal("citySdkGate" in globalThis, false);
  const gate = await import("../dist/gate.js");
  assert.equal("citySdkGate" in globalThis, false);
  assert.equal(typeof gate.applyCityWorldOperations, "function");
  assert.equal(typeof gate.normalizeVehicleProfileInput, "function");
});

test("the embedded gate owns the QuickJS global registration", async () => {
  const embedded = await import("../dist/embeddedGate.js");
  assert.equal(globalThis.citySdkGate, embedded.citySdkGate);
});
