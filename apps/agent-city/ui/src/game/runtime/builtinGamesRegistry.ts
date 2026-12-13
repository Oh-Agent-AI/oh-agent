/** Typed app-side view of the builtin-games registry (迁移 SPEC §8.2/§8.3,
 * PR-08 主体第一刀). The registry artifact is GENERATED — see
 * `builtin-games.json` / `builtinGamesRegistry.generated.ts` next to this file
 * and `node scripts/build-builtin-games-registry.mjs`. The app may only read
 * the generated artifact (app → generated file); it must never import the
 * games/ packages themselves (boundary guard hard line).
 *
 * Every entry is digest-locked: `bundleDigest` and friends follow the
 * city-game-sdk canonical sha256 convention and are verified against the
 * sealed `dist/<buildId>` artifacts by the seal pipeline. A missing entry is
 * never silently ignored — callers must downgrade explicitly (SPEC §8.3: the
 * activity entry degrades to planned). */

import { BUILTIN_GAME_REGISTRY_JSON } from "./builtinGamesRegistry.generated";

/** Activity binding projected by the registry: the runtime/template link one
 * GameTypeDescriptorV1 needs. Kept in the registry (not the app) so the four
 * builtin game IDs live in exactly one host-side place (SPEC §8.2.3). */
export type BuiltinGameRegistryBindingV1 = Readonly<{
  descriptorId: string;
  gameId: string;
  templateId: string;
  runtimeId: string;
  runtimeContractVersion: number;
}>;

/** I4-12 双入口闸门（2026-12-13 裁定）的取值域。注册表条目上**没有**这个
 * 字段 = 该游戏没开闸 = City 侧内建入口保持可见（今天的默认行为不变）。 */
export type CityEntryGateModeV1 = "hide-when-formal-launchable";

export type BuiltinGameRegistryEntryV1 = Readonly<{
  gameId: string;
  displayName: string;
  packageDir: string;
  manifest: Readonly<Record<string, unknown>>;
  buildId: string;
  bundlePath: string;
  bundleDigest: string;
  sourceMapDigest: string;
  manifestDigest: string;
  contentDigest: string;
  assetDigests: Readonly<Record<string, string>>;
  byteLength: number;
  sourceRevision: string;
  sdkVersion: string;
  toolchainVersion: string;
  sealed: boolean;
  binding?: BuiltinGameRegistryBindingV1;
  /** per-game 双入口闸门（I4-12，2026-12-13 裁定）：见 CityEntryGateModeV1。 */
  cityEntryGate?: CityEntryGateModeV1;
}>;

export type BuiltinGameRegistryV1 = Readonly<{
  schemaVersion: number;
  kind: typeof BUILTIN_GAME_REGISTRY_JSON.kind;
  generatedBy: string;
  digestFormat: string;
  registryDigest: string;
  entries: readonly BuiltinGameRegistryEntryV1[];
}>;

export const BUILTIN_GAME_REGISTRY_V1: BuiltinGameRegistryV1 = Object.freeze({
  schemaVersion: BUILTIN_GAME_REGISTRY_JSON.schemaVersion,
  kind: BUILTIN_GAME_REGISTRY_JSON.kind,
  generatedBy: BUILTIN_GAME_REGISTRY_JSON.generatedBy,
  digestFormat: BUILTIN_GAME_REGISTRY_JSON.digestFormat,
  registryDigest: BUILTIN_GAME_REGISTRY_JSON.registryDigest,
  entries: Object.freeze(BUILTIN_GAME_REGISTRY_JSON.entries.map(entry => Object.freeze({ ...entry }))),
});

const ENTRY_BY_GAME_ID: ReadonlyMap<string, BuiltinGameRegistryEntryV1> = new Map(
  BUILTIN_GAME_REGISTRY_V1.entries.map(entry => [entry.gameId, entry]),
);

const BINDING_BY_DESCRIPTOR_ID: ReadonlyMap<string, BuiltinGameRegistryBindingV1> = new Map(
  BUILTIN_GAME_REGISTRY_V1.entries
    .filter((entry): entry is BuiltinGameRegistryEntryV1 & { binding: BuiltinGameRegistryBindingV1 } => entry.binding !== undefined)
    .map(entry => [entry.binding.descriptorId, Object.freeze({ ...entry.binding })]),
);

/** Registry entry for a game id, or null when the registry does not carry it.
 * Null is an explicit "not sealed/registered" answer, not a silent fallback. */
export function builtinGameEntryV1(gameId: string): BuiltinGameRegistryEntryV1 | null {
  return ENTRY_BY_GAME_ID.get(gameId) ?? null;
}

/** 该游戏的 City 侧内建入口闸门；null = 注册表没有为它开闸（默认保留内建
 * 入口）。这是「City 侧内建入口是否让位给包入口」的唯一开关来源。 */
export function builtinGameCityEntryGateV1(gameId: string): CityEntryGateModeV1 | null {
  return ENTRY_BY_GAME_ID.get(gameId)?.cityEntryGate ?? null;
}

/** Activity binding for a descriptor id (e.g. "miami.flight-v1"), or null when
 * the registry does not bind that activity — the caller must downgrade. */
export function builtinGameBindingV1(descriptorId: string): BuiltinGameRegistryBindingV1 | null {
  return BINDING_BY_DESCRIPTOR_ID.get(descriptorId) ?? null;
}

/** Descriptor ids the registry binds as builtin activities (the four Miami
 * activity entries in this slice; community sample games carry no binding). */
export const BUILTIN_GAME_BINDING_DESCRIPTOR_IDS_V1: readonly string[] = Object.freeze(
  [...BINDING_BY_DESCRIPTOR_ID.keys()].sort((left, right) => left.localeCompare(right)),
);
