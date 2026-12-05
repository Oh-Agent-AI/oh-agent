import test from "node:test";
import assert from "node:assert/strict";
import { validateGameTypeDescriptorV1 } from "@oh-agent/city-sdk";
import { createGameRuntimeRegistry, GameRuntimeError, validateTemplateLink } from "../src/index.ts";
import type { GameRuntimeHandleV1, GameRuntimeV1 } from "../src/index.ts";

const descriptor = {
  schemaVersion: 1,
  id: "creator.test-flight-v1",
  version: 1,
  label: "Test flight",
  templateCatalog: "creator",
  template: "checkpoint-race",
  runtime: { id: "test.flight", contractVersion: 3 },
  slots: { gates: { kind: "route", min: 1, max: 4, requires: ["fly"] } },
  parameters: { timeLimit: { min: 10, max: 100, default: 30 } },
  assetRoles: { vehicle: { kind: "model-glb", required: true } },
  hud: "test-flight-hud",
};

function fakeRuntime(type = "test.flight", contractVersion = 3): GameRuntimeV1 {
  return {
    type, contractVersion, execution: "fixed-step",
    prepare: async (): Promise<{ ok: true; value: GameRuntimeHandleV1 }> => ({
      ok: true,
      value: { telemetry: () => ({ status: "ready", tick: 0, counters: {}, metrics: {}, reason: null }), fixedStep: () => {}, dispose: () => {} },
    }),
  };
}

test("registers and resolves a validated game type by exact contract version", () => {
  const registry = createGameRuntimeRegistry();
  assert.equal(Object.isFrozen(registry.register(descriptor, fakeRuntime())), true);
  assert.equal(registry.resolve("creator.test-flight-v1", 3).type, "test.flight");
  assert.equal(registry.descriptors().length, 1);
});

test("rejects planned templates and template ids outside their declared catalog", () => {
  const registry = createGameRuntimeRegistry();
  const planned = { ...descriptor, id: "creator.planned-v1", templateCatalog: "planned" };
  assert.throws(() => registry.register(planned, fakeRuntime()), (error: unknown) => error instanceof GameRuntimeError && error.code === "game_type_template_mismatch");
  const wrongCreator = { ...descriptor, id: "creator.wrong-v1", template: "not-a-creator-template" };
  assert.throws(() => registry.register(wrongCreator, fakeRuntime()), (error: unknown) => error instanceof GameRuntimeError && error.code === "game_type_template_mismatch");
  const wrongBuiltin = { ...descriptor, id: "generic.wrong-v1", templateCatalog: "builtin", template: "not-a-builtin-template" };
  assert.throws(() => registry.register(wrongBuiltin, fakeRuntime()), (error: unknown) => error instanceof GameRuntimeError && error.code === "game_type_template_mismatch");
});

test("fails closed on duplicate ids, unknown types and contract drift", () => {
  const registry = createGameRuntimeRegistry();
  registry.register(descriptor, fakeRuntime());
  assert.throws(() => registry.register(descriptor, fakeRuntime()), (error: unknown) => error instanceof GameRuntimeError && error.code === "game_type_duplicate");
  assert.throws(() => registry.resolve("creator.missing-v1", 3), (error: unknown) => error instanceof GameRuntimeError && error.code === "game_type_unknown");
  assert.throws(() => registry.resolve("creator.test-flight-v1", 2), (error: unknown) => error instanceof GameRuntimeError && error.code === "game_type_version_mismatch");
});

test("rejects implementation/descriptor mismatches and unbounded descriptors", () => {
  const registry = createGameRuntimeRegistry();
  assert.throws(() => registry.register(descriptor, fakeRuntime("other.flight")), (error: unknown) => error instanceof GameRuntimeError && error.code === "game_runtime_invalid");
  assert.throws(() => registry.register(descriptor, fakeRuntime("test.flight", 2)), (error: unknown) => error instanceof GameRuntimeError && error.code === "game_runtime_invalid");
  assert.throws(() => registry.register({ ...descriptor, code: "run()" }, fakeRuntime()), (error: unknown) => error instanceof GameRuntimeError && error.code === "game_type_invalid");
});

test("template validation fails closed on the builtin catalog and rejects planned templates", () => {
  // PR-08: built-in games are installed sealed bundles (builtin-games registry),
  // never runtime-registry entries — every builtin template link is rejected.
  for (const template of ["sealed-flight", "sealed-driving", "sealed-mecha", "sealed-cinema", "any-other"]) {
    const builtIn = { ...descriptor, id: `creator.builtin-${template}`, templateCatalog: "builtin", template };
    assert.match(validateTemplateLink(builtIn) ?? "", /builtin catalog/);
    assert.throws(() => createGameRuntimeRegistry().register(builtIn, fakeRuntime()),
      (error: unknown) => error instanceof GameRuntimeError && error.code === "game_type_template_mismatch");
  }
  const planned = { ...descriptor, id: "creator.planned-test-v1", templateCatalog: "planned" };
  assert.match(validateTemplateLink(planned) ?? "", /planned template/);
});
