import type { GameTypeDescriptorV1 } from "@oh-agent/city-sdk";
import { BUILTIN_ACTIVITY_TEMPLATE_IDS } from "@agent-vitals/city-game-runtime";
import { builtinGameBindingV1, type BuiltinGameRegistryBindingV1 } from "./builtinGamesRegistry";

/** Miami activity descriptors (迁移 SPEC §8.3, PR-08 主体第一刀): the runtime
 * binding of the four builtin activities is read from the generated
 * builtin-games registry (builtin-games.json) instead of being hardcoded here.
 * Display names/labels stay in the app on purpose — deleting the Miami naming
 * is the NEXT slice, after preset install lands; this slice only moves the
 * runtime binding and the build-artifact source of truth to the registry.
 *
 * Dual track: the legacy literals below remain only as the explicit fallback
 * of the old hardcoded path (`BUILTIN_ACTIVITY_TEMPLATE_IDS` consumption stays
 * pinned equal to the registry by tests) and are deleted together with the
 * Miami directory/adapters in the next slice. */

/** Binding seed per activity: display facts (label/hud) plus the legacy
 * fallback runtime binding. The registry is authoritative when it carries a
 * binding for the descriptor id. */
export type MiamiActivityBindingSourceV1 = Readonly<{
  key: keyof typeof BUILTIN_ACTIVITY_TEMPLATE_IDS;
  descriptorId: string;
  gameId: string;
  label: string;
  hud: string;
  fallbackRuntimeId: string;
  fallbackContractVersion: number;
  fallbackTemplateId: string;
}>;

export const MIAMI_ACTIVITY_BINDING_SOURCES_V1: readonly MiamiActivityBindingSourceV1[] = Object.freeze([
  {
    key: "flight", descriptorId: "miami.flight-v1", gameId: "miami.flight", label: "驾驶飞机", hud: "miami-flight-hud",
    fallbackRuntimeId: "miami.flight", fallbackContractVersion: 1, fallbackTemplateId: BUILTIN_ACTIVITY_TEMPLATE_IDS.flight,
  },
  {
    key: "driving", descriptorId: "miami.driving-v1", gameId: "miami.driving", label: "驾车", hud: "miami-driving-hud",
    fallbackRuntimeId: "miami.driving", fallbackContractVersion: 1, fallbackTemplateId: BUILTIN_ACTIVITY_TEMPLATE_IDS.driving,
  },
  {
    key: "mecha", descriptorId: "miami.mecha-v1", gameId: "miami.mecha", label: "机甲战棋", hud: "miami-mecha-hud",
    fallbackRuntimeId: "miami.mecha", fallbackContractVersion: 1, fallbackTemplateId: BUILTIN_ACTIVITY_TEMPLATE_IDS.mecha,
  },
  {
    key: "cinema", descriptorId: "miami.cinema-v1", gameId: "miami.cinema", label: "航拍", hud: "miami-cinema-hud",
    fallbackRuntimeId: "miami.cinema", fallbackContractVersion: 1, fallbackTemplateId: BUILTIN_ACTIVITY_TEMPLATE_IDS.cinema,
  },
] satisfies readonly MiamiActivityBindingSourceV1[]);

/** Catalog of built-in activity types. These descriptors are NOT capability
 * declarations: until an adapter is registered, they cannot be resolved or
 * surfaced as playable game types. These are descriptors only: the app
 * must wrap the existing Miami implementations as runtime adapters before they
 * can be registered. Catalog validation happens in tests. */
export type MiamiActivityDescriptorV1 = Readonly<{
  descriptor: GameTypeDescriptorV1;
  source: MiamiActivityBindingSourceV1;
  /** True when the runtime/template binding came from the registry. False
   * means the registry entry was missing and the descriptor degraded. */
  registryBound: boolean;
}>;

/** Build one activity descriptor from an explicit binding answer. A null
 * binding is the SPEC §8.3 downgrade: the activity becomes planned (never
 * registrable — validateTemplateLink rejects planned templates) instead of
 * silently claiming a runtime it has no sealed build for. The legacy literals
 * keep the descriptor well-formed for display; they are NOT a registration
 * claim. */
export function miamiActivityDescriptorV1(
  source: MiamiActivityBindingSourceV1,
  binding: BuiltinGameRegistryBindingV1 | null,
): MiamiActivityDescriptorV1 {
  const runtime = binding
    ? { id: binding.runtimeId, contractVersion: binding.runtimeContractVersion }
    : { id: source.fallbackRuntimeId, contractVersion: source.fallbackContractVersion };
  const template = binding ? binding.templateId : source.fallbackTemplateId;
  const templateCatalog = binding ? "builtin" as const : "planned" as const;
  return {
    registryBound: binding !== null,
    source,
    descriptor: {
      schemaVersion: 1, id: source.descriptorId, version: 1, label: source.label,
      templateCatalog, template, runtime, slots: {}, parameters: {}, assetRoles: {}, hud: source.hud,
    },
  };
}

const MIAMI_ACTIVITY_DESCRIPTORS_V1: readonly MiamiActivityDescriptorV1[] = Object.freeze(
  MIAMI_ACTIVITY_BINDING_SOURCES_V1.map(source => miamiActivityDescriptorV1(source, builtinGameBindingV1(source.descriptorId))),
);

export const MIAMI_ACTIVITY_CATALOG_V1: readonly GameTypeDescriptorV1[] = Object.freeze(
  MIAMI_ACTIVITY_DESCRIPTORS_V1.map(item => item.descriptor),
);

/** Activities whose registry entry is currently missing and therefore degraded
 * to planned. CI pins this to empty: a drift between the registry and the app
 * catalog must fail loudly here instead of silently downgrading (SPEC §8.3
 * 「缺失 → 该活动按 planned 降级，不静默」). */
export const MIAMI_ACTIVITY_REGISTRY_DEGRADED_V1: readonly string[] = Object.freeze(
  MIAMI_ACTIVITY_DESCRIPTORS_V1.filter(item => !item.registryBound).map(item => item.source.descriptorId),
);

/** First planned Creator flight game type; not registered until its runtime
 * adapter lands. Kept here so capability/editor work can consume the contract. */
/** Phase-1 flight prototype: reuses the trusted Miami flight runtime and
 * built-in flight template. It intentionally has no flap physics, wing
 * animation or Creator flight template; those belong to the planned type. */
export const ORNITHOPTER_PROTOTYPE_GAME_TYPE_V1 = Object.freeze({
  schemaVersion: 1, id: "creator.flight-ornithopter-prototype-v1", version: 1,
  label: "扑翼飞行（飞行原型）", templateCatalog: "builtin", template: BUILTIN_ACTIVITY_TEMPLATE_IDS.flight,
  runtime: { id: "miami.flight", contractVersion: 1 },
  slots: { gates: { kind: "route", min: 3, max: 12, requires: ["fly"], role: "gates" } },
  parameters: { flapPower: { min: 1, max: 10, default: 6 } },
  assetRoles: { vehicle: { kind: "model-glb", required: false, nodeRoles: ["leftWing", "rightWing"] } },
  hud: "flight-hud",
} as const) satisfies GameTypeDescriptorV1;

export const ORNITHOPTER_GAME_TYPE_V1 = Object.freeze({
  schemaVersion: 1, id: "creator.flight-ornithopter-v1", version: 1, label: "扑翼飞行", templateCatalog: "planned", template: "ornithopter-flight",
  runtime: { id: "city-flight-ornithopter", contractVersion: 1 },
  slots: {
    launch: { kind: "spawn", min: 1, max: 1, requires: ["fly"] },
    gates: { kind: "route", min: 3, max: 12, requires: ["fly"], role: "gate" },
  },
  parameters: {
    flapPower: { min: 1, max: 10, default: 6 },
    glideRatio: { min: 1, max: 20, default: 8 },
    turnRate: { min: 1, max: 10, default: 5 },
    wind: { min: 0, max: 10, default: 2 },
    timeLimit: { min: 30, max: 600, default: 120, unit: "seconds" },
  },
  assetRoles: { vehicle: { kind: "model-glb", required: true, maxBytes: 64 * 1024 * 1024, nodeRoles: ["wing.left", "wing.right"] } },
  hud: "flight-hud",
} as const) satisfies GameTypeDescriptorV1;

/** Deprecated preset-backed alias (2026-11-15 flight-generalization slice).
 * `creator.flight-ornithopter-v1` predates the generic flight contract; it is
 * superseded by FLIGHT_CHECKPOINT_GAME_TYPE_V1 (creator.flight-checkpoint-v1 /
 * city-flight-generic) whose vehicle behavior comes from VehicleProfileV1
 * presets instead of a dedicated template name. It stays exportable so the
 * app prototype entry (creator.flight-ornithopter-prototype-v1 keeps reusing
 * miami.flight) and catalog discovery do not break; `templateCatalog` stays
 * "planned" so it can never be registered. Removal plan: delete this alias
 * once Creator projects migrate to creator.flight-checkpoint-v1 and the
 * prototype entry is preset-driven (see ORNITHOPTER_VEHICLE_PRESET_V1). */
export const DEPRECATED_GAME_TYPE_IDS_V1 = Object.freeze({ flightOrnithopter: "creator.flight-ornithopter-v1" } as const);

/** Generic Creator flight game type (2026-11-15): launch spawn + ordered gate
 * zones, driven by the versioned `city-flight-generic` runtime contract and a
 * VehicleProfileV1 preset (fixed-wing / flapping / vtol). Data-only descriptor;
 * registration still requires an app-side adapter, and the app catalog adopts
 * it together with the Creator capability projection (next slice). */
export const FLIGHT_CHECKPOINT_GAME_TYPE_V1 = Object.freeze({
  schemaVersion: 1, id: "creator.flight-checkpoint-v1", version: 1, label: "飞行检查点",
  templateCatalog: "creator", template: "flight-checkpoint",
  runtime: { id: "city-flight-generic", contractVersion: 1 },
  slots: {
    launch: { kind: "spawn", min: 1, max: 1, requires: ["fly"] },
    gates: { kind: "zone", min: 3, max: 8, requires: ["fly"], role: "gate" },
  },
  parameters: { timeLimitTicks: { min: 60, max: 36000, default: 3600 } },
  assetRoles: { vehicle: { kind: "model-glb", required: false, nodeRoles: ["leftWing", "rightWing"] } },
  hud: "flight-hud",
} as const) satisfies GameTypeDescriptorV1;
