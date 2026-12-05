import test from "node:test";
import assert from "node:assert/strict";
import { validateTemplateLink } from "@agent-vitals/city-game-runtime";
import { CITY_GAME_TYPE_CATALOG, gameTypeBlockReason, PLANNED_GAME_TYPE_IDS, PROTOTYPE_GAME_TYPE_IDS } from "../src/game/runtime/gameTypeCatalog.ts";
import { BUILTIN_GAME_REGISTRY_V1, builtinGameBindingV1 } from "../src/game/runtime/builtinGamesRegistry.ts";
import { MIAMI_ACTIVITY_BINDING_SOURCES_V1 } from "../src/game/runtime/builtinActivityCatalog.ts";
import { CREATOR_GAME_TYPES_V1 } from "@oh-agent/city-sdk";

// PR-08 closure：四款内置活动由 sealed registry 提供绑定，不再构造 host-driven
// runtime registry。这里保留目录与能力投影测试，不恢复已删除的适配器。
test("the sealed registry supplies the four activity bindings without a runtime registry", () => {
  assert.equal(BUILTIN_GAME_REGISTRY_V1.entries.length, 6);
  for (const source of MIAMI_ACTIVITY_BINDING_SOURCES_V1) {
    const binding = builtinGameBindingV1(source.descriptorId);
    assert.ok(binding, `registry must bind ${source.descriptorId}`);
    assert.equal(binding.gameId, source.gameId);
    assert.equal(binding.templateId, source.fallbackTemplateId);
    assert.equal(binding.runtimeId, source.fallbackRuntimeId);
    // builtin catalog 现在 fail closed：不得再从 runtime registry 启动旧双轨。
    assert.notEqual(validateTemplateLink({
      schemaVersion: 1, id: source.descriptorId, version: 1, label: source.label,
      templateCatalog: "builtin", template: binding.templateId,
      runtime: { id: binding.runtimeId, contractVersion: binding.runtimeContractVersion },
      slots: {}, parameters: {}, assetRoles: {}, hud: source.hud,
    }), null);
  }
});

test("the app catalog exposes the preset-driven flight prototype and keeps the planned ornithopter blocked", () => {
  assert.equal(CITY_GAME_TYPE_CATALOG.length, 6);
  assert.deepEqual(PLANNED_GAME_TYPE_IDS, ["creator.flight-ornithopter-v1"]);
  assert.deepEqual(PROTOTYPE_GAME_TYPE_IDS, ["creator.flight-ornithopter-prototype-v1"]);
  assert.match(gameTypeBlockReason("creator.flight-ornithopter-v1") ?? "", /planned template/);
  assert.equal(gameTypeBlockReason("creator.flight-ornithopter-prototype-v1"), null);
});

test("Creator capability game types stay separate from the legacy activity catalog", () => {
  assert.deepEqual(CREATOR_GAME_TYPES_V1.map(item => item.id), [
    "creator.flight-ornithopter-prototype-v1", "creator.flight-ornithopter-v1",
  ]);
  const prototype = CREATOR_GAME_TYPES_V1[0];
  assert.equal(prototype.template, "flight-checkpoint");
  assert.equal(prototype.templateCatalog, "creator");
  assert.equal(prototype.runtime.id, "city-flight-generic");
  assert.equal(prototype.status, "prototype");
  for (const source of MIAMI_ACTIVITY_BINDING_SOURCES_V1) {
    assert.equal(CREATOR_GAME_TYPES_V1.some(item => item.id === source.descriptorId), false);
  }
});
