# @agent-vitals/city-game-runtime

Runtime architecture for City game types. This package is intentionally
separate from `@oh-agent/city-sdk`:

- `city-sdk` owns data-only content contracts and validation (`GameTypeDescriptorV1`,
  slots, parameters, rules, packages).
- this package owns the trusted runtime contract (`GameRuntimeV1`), the
  type→adapter registry, and app-injected ports (scene/input/audio/clock/activity).
- it must not import Three.js, React, DOM, or CityEngine. The app supplies ports.

## What is implemented here

- `GameRuntimeRegistryV1`: register a validated descriptor with a runtime
  implementation, resolve by `type + contractVersion`, reject duplicates,
  unknown types and version drift with stable codes.
- `GameRuntimeV1` / `GameRuntimeHandleV1` interfaces.
- Ports: scene, input, audio, clock, activity.
- `BUILTIN_ACTIVITY_TEMPLATE_IDS`: the shared allowlist of built-in template IDs.
  The Miami catalog descriptors live in the app (`apps/agent-city/ui/src/game/runtime/miamiCatalog.ts`),
  not in this package; only the template IDs used by registry validation remain here.
- `FLIGHT_CHECKPOINT_GAME_TYPE_V1`: the generic Creator flight game type descriptor
  (creator.flight-checkpoint-v1 / city-flight-generic).
- `templateCatalog` lockstep: `creator` templates must exist in
  `CREATOR_TEMPLATES_V1`, `builtin` templates must exist in
  `BUILTIN_ACTIVITY_TEMPLATE_IDS`, and `planned` descriptors are rejected by
  the registry until their template lands.

## App-side content (migrated out 2026-12-03)

- `miamiCatalog.ts`: Miami activity descriptors (flight/driving/mecha/cinema),
  ornithopter prototype/planned descriptors, and the deprecated alias.
- `miamiLegacyAdapters.ts`: `createMiamiLegacyRegistry(host)` wraps the four
  Miami activities as host-driven adapters delegating to
  `MiamiLegacyActivityHostV1.enter`. The SDK never double-steps them.

## Not implemented yet

Extracted flight/driving/mecha kernels, Creator templates, capability
publication and actual runtime registration. Those are the next migration
slices; none of them may change Miami behavior without golden tests.

## Migration sequence

1. Wrap `GameSession` (flight), driving session, `MechaModeRuntime`/cinema as
   app-side adapters; register them under a local registry.
2. Move only pure motion/input kernels into `@agent-vitals/city-game-kernels`
   if duplication is proven.
3. Add the ornithopter adapter using flight ports/kernels without editing
   Miami `FlightSimulation`.
4. Wire Creator capabilities/templates to descriptor discovery.
