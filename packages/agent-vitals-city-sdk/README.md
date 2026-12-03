# @oh-agent/city-sdk

Version 0.1.0 is a pre-release SDK for data-only City mini-games. It provides
versioned layout and mount contracts, validation diagnostics, deterministic
rule execution, and headless playtest evidence. It does not load executable
content, access the host, or provide a general 3D game engine.

## Build

Requires Node.js 20 or newer. Install this package's development dependencies,
then run these commands from the SDK package directory. The UI's `file:` link
does not install this package's build-time dependencies, so build the SDK before
running the City UI's typecheck or production build in a clean checkout.

```sh
cd packages/agent-vitals-city-sdk
npm ci
npm run typecheck
npm run build
npm test
npm run pack:check
```

The package emits bundled ESM entry points and TypeScript declarations under
`dist/`. The npm package also includes the `oh-agent-sdk` command-line entry
point. Tests, source files, build scripts, and local dependencies are excluded
from the npm tarball. `npm pack --dry-run` is a packaging check; it does not
publish.

## CLI quick start

```sh
oh-agent-sdk init app-game ./my-app-game
oh-agent-sdk init city-minigame ./my-city-game
oh-agent-sdk validate ./my-city-game
oh-agent-sdk playtest ./my-city-game --seed 42
oh-agent-sdk pack ./my-city-game --out ./my-city-game.ohcity.json
oh-agent-sdk verify ./my-city-game.ohcity.json
oh-agent-sdk init city-world ./my-world --generator arid-dunes
oh-agent-sdk validate-world ./my-world
oh-agent-sdk init city-project ./my-city --generator arid-dunes
oh-agent-sdk init city-minigame ./my-city/games/my-game
oh-agent-sdk validate-world ./my-city/world
oh-agent-sdk asset inspect ./models/bridge.glb
oh-agent-sdk asset import ./my-city-game ./models/bridge.glb --asset-id bridge
oh-agent-sdk asset verify ./my-city-game
```

`app-game` creates a Vite WebView starter wired to the local `@agent-vitals/app-sdk` checkout. It demonstrates App Game startup, host lifecycle, and locale. The generated UI is not registered or installed by this command; official plugin registration, descriptor grants, and desktop distribution remain host-controlled.

To consume an isolated App SDK tarball, run `npm pack` in `packages/agent-vitals-app-sdk`, then pass its `.tgz` path with `oh-agent-sdk init app-game ./my-app-game --app-sdk-tarball /absolute/path/agent-vitals-app-sdk-0.0.0.tgz`. This supports local consumer validation and controlled distribution; the App SDK remains private and is not published to a registry.

The starter project contains `layout.json`, `game.json`, `mount.json`,
`scene.json`, and `trace.json`. `validate` checks the layout, declarative game
rules, slot bindings, entry anchor, and any scene asset refs against the local
catalog. `playtest` runs the trace through the deterministic
headless runtime and exits nonzero unless the expected success outcome is
reached. `pack` creates an unsigned JSON development artifact containing the
validated layout, game, mount, and (when present) project asset catalog plus
GLB files encoded as base64. Binary manifest digests cover the original GLB
bytes; `verify` checks decoded length, digest, and bounded GLB structure.
`sync-refs` refreshes mount digests after layout or rule edits. The artifact
cannot be installed or published. The CLI never loads executable content and
does not connect to the desktop host.
`city-world` scaffolds and validates the public world profile contract only; it
does not run the City generator or create an installable world package.
`city-project` creates a new source root with `world/`, `games/`, `design/`,
and `tests/`, following the City project directory convention. It refuses an
existing directory. Mini-games are independent projects inside `games/`;
the starter game uses a synthetic layout and must be rebound to a real City.
This scaffold does not export Studio's existing SQLite projects, install a
world, or create a City instance.
`asset inspect` reads one explicitly named local GLB of at most 64 MiB, runs the
bounded in-memory structural inspector, and computes a SHA-256 digest of the
bytes it read. `asset import` adds a checked GLB to a project-local,
content-addressed `assets/` directory and `assets/catalog.json`; `asset verify`
rechecks the catalog, bytes, digest, and GLB structure. `pack` includes imported
files and their project catalog in an unsigned development artifact, but does
not create Creator model instances, verify a publisher signature, publish, or
install them.

## Entry points

- `@oh-agent/city-sdk`: contracts, content parsing, layout/mount validation,
  anchor, scene object, and validated asset catalog queries, asset reference
  checks, data-only City skin and world-profile validation, bounded in-memory GLB
  v2 inspection, package manifest validation and canonical JSON, rule
  compilation, and headless playtests.
- `@oh-agent/city-sdk/contracts`: shared world primitives, DTOs, capabilities,
  revisions, time, interaction, and actor-intent types.
- `@oh-agent/city-sdk/authoring`: `WorldPlanV1`, stable-ID helpers, seeded
  randomness, and the deterministic World Compiler.
- `@oh-agent/city-sdk/validate`: the legacy validators plus same-source JSON
  Schema and runtime validation for shared world plans, snapshots, and compile
  contexts.
- `@oh-agent/city-sdk/testing`: deterministic world fixtures, collection-order
  variation, and cross-run compiler evidence.
- `@oh-agent/city-sdk/runtime`: the unchanged legacy rule compilation, run
  creation, and headless playtests.
- `@oh-agent/city-sdk/gate`: Creator preview validation envelopes, vehicle
  normalization, and deterministic `world.set` operations shared with Studio.
- `@oh-agent/city-sdk/embedded-gate`: the same-source QuickJS bridge used by
  the desktop host. Importing it registers `globalThis.citySdkGate`; normal
  Studio validation consumers should use `./gate` and do not get this side effect.
- `@oh-agent/city-sdk/scene-runtime`: neutral candidate-scene DTOs
  (`SceneRuntimeScope`, `SceneRenderReceipt`, `ReconcileRequest`,
  `WorldSceneCandidateProps`) and selection data (`PreviewEntityScene`,
  `CityEntitySelection`). These are shared data shapes only; Three.js,
  asset leases, and the Reconciler implementation stay in City Engine.
- `@oh-agent/city-sdk/layout-adapter`: deterministic road-fact projection,
  Creator layout snapshots, checkpoint-course selection, and nearest-road
  picking (`nearestRoadTarget`) with its shared distance/lock predicates.
  The engine's `CityLayout`/Terrain adapter stays in City Engine.
- `@oh-agent/city-sdk/scale`: the shared 1-unit = 2 m conversion helpers.
  Visual boosts and game-specific size policies stay in City Engine.
- The root entry also exports `hashSeed`, the same FNV-1a function used by
  the City model and layout projections.
- `@oh-agent/city-sdk/generator-version`: the shared `CITY_GENERATOR_VERSION`
  compatibility contract used by Studio, Host validation and CityEngine.
  The generator identity digest still hashes the original engine path label
  and identical source bytes; moving the constant does not change City identity.

The package is not yet published. Its API is pre-release and may change before
the first public release. Package validation does not replace manifest digest
verification, package signatures, installation consent, or runtime sandboxing.
Published-package asset catalog APIs operate on caller-provided metadata
snapshots; they do not scan local storage. The CLI's separate project asset
catalog validates its metadata, while `asset verify` reads the referenced local
files explicitly. The GLB helper checks container boundaries, embedded references, supported scalar/vector
accessor ranges, and basic mesh metadata; it rejects sparse/matrix accessors,
declared extensions, and multi-buffer assets. It is not a complete glTF validator
or a trusted package importer.
