/** PR-08 closure (迁移 SPEC §7.2): the built-in activity template allowlist
 * (`BUILTIN_ACTIVITY_TEMPLATE_IDS`) was deleted together with the host-driven
 * Miami adapters. Built-in games are installed sealed bundles served through
 * the builtin-games registry, never runtime-registry entries, so this package
 * keeps no built-in template list; `validateTemplateLink` fails closed on the
 * `builtin` catalog. Only the Creator platform descriptor below remains. */

/** Generic Creator flight game type (2026-11-15): launch spawn + ordered gate
 * zones, driven by the versioned `city-flight-generic` runtime contract and a
 * VehicleProfileV1 preset (fixed-wing / flapping / vtol). Data-only descriptor;
 * registration still requires an app-side adapter. This is a Creator platform
 * game type, not a Miami activity descriptor. */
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
} as const) satisfies import("@oh-agent/city-sdk").GameTypeDescriptorV1;
