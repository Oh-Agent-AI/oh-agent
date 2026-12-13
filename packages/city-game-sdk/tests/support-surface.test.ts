import test from "node:test";
import assert from "node:assert/strict";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { defineGame } from "../src/api/defineGame";
import { defineGameV2 } from "../src/api/v2";
import type { GameContextV2 } from "../src/api/v2";
import type { SupportSurfaceV1, TraversalModeV1 } from "../src/api/support";
import { CodeGameHostV1, type CodeGameHostContextV1 } from "../src/host/codeGameHost";
import { CodeGameHostV2 } from "../src/host/codeGameHostV2";
import { createSnapshotWorldAPIV2 } from "../src/host/snapshotWorld";
import type { SupportProviderV1 } from "../src/host/types";
import { createGameAccessV1, type HostGrantV1 } from "../src/protocol/access";
import { validateCodeGameManifestV2, type CodeGameManifestV2 } from "../src/protocol/manifestV2";
import {
  compileSupportSurface,
  createSupportSurfaceApi,
  createUnavailableSupportSurfaceApi,
  parseSupportId,
  supportIdOf,
} from "../src/surface/supportSurface";
import type { CompiledCitySurface, SurfaceKind } from "../src/surface/surfaceTypes";
import { createGameTestWorld, createTestManifest } from "../src/testing/headless";

/**
 * RUN-03 W3-B (SPEC §5.1): the support-surface contract.
 *
 * The surface speaks metres, radians and dimensionless normals; the region
 * compiler behind it keeps the engine's layout units (1 unit = 2 m). These
 * tests pin both sides of that contract: the metre query must find the same
 * support as the equivalent layout-unit point, `unresolved` must never read
 * as `supported`, an unimplemented traversal mode must never fall back to
 * vehicle semantics, and an unavailable surface must never read as "nothing
 * is there".
 */

type Vec2 = Readonly<{ x: number; z: number }>;

/** Grid mesh over [x0,x1]x[z0,z1] in layout units; `keep` drops cells. */
const grid = (
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  nx: number,
  nz: number,
  h: (x: number, z: number) => number = () => 0,
  keep: (i: number, j: number) => boolean = () => true,
) => {
  const positions: number[] = [];
  const indices: number[] = [];
  const id = (i: number, j: number) => j * (nx + 1) + i;
  for (let j = 0; j <= nz; j += 1) {
    for (let i = 0; i <= nx; i += 1) {
      const x = x0 + ((x1 - x0) * i) / nx;
      const z = z0 + ((z1 - z0) * j) / nz;
      positions.push(x, h(x, z), z);
    }
  }
  for (let j = 0; j < nz; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      if (!keep(i, j)) continue;
      const a = id(i, j);
      const b = id(i + 1, j);
      const c = id(i + 1, j + 1);
      const d = id(i, j + 1);
      // Same winding as the City compiler: the XZ signed area is negative.
      indices.push(a, c, b, a, d, c);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
};

const patch = (
  id: string,
  kind: SurfaceKind,
  layerId: string,
  mesh: { positions: Float32Array; indices: Uint32Array },
  loops: readonly Readonly<{ hole: boolean; vertices: readonly Vec2[] }>[],
) => ({
  id,
  kind,
  layerId,
  vertices: mesh.positions,
  indices: mesh.indices,
  boundaryLoops: loops.map((entry) => ({
    hole: entry.hole,
    vertices: entry.vertices,
    segments: entry.vertices.map(() => "driveable" as const),
  })),
  source: { kind: "road" as const, id },
});

const snapshotOf = (patches: readonly unknown[]): CompiledCitySurface =>
  ({
    revision: "support-fixture-rev",
    geometryVersion: 1,
    patches,
    portals: [],
    renderBatches: [],
    report: { candidateLength: 0, geometricallyEligibleLength: 0, issues: [] },
  }) as unknown as CompiledCitySurface;

/**
 * Ground: 40x40 layout units (80x80 m) with a 5x5 unit (10x10 m) hole at
 * layout (20..25, 20..25) — i.e. metres (40..50, 40..50). Deck: a second
 * layer over the far corner, 2 layout units (4 m) above the ground.
 */
const FIXTURE = (): CompiledCitySurface => {
  const ground = patch(
    "ground-a",
    "carriageway",
    "ground",
    grid(0, 0, 40, 40, 8, 8, () => 0, (i, j) => !(i === 4 && j === 4)),
    [
      {
        hole: false,
        vertices: [
          { x: 0, z: 0 },
          { x: 40, z: 0 },
          { x: 40, z: 40 },
          { x: 0, z: 40 },
        ],
      },
      {
        hole: true,
        vertices: [
          { x: 20, z: 20 },
          { x: 25, z: 20 },
          { x: 25, z: 25 },
          { x: 20, z: 25 },
        ],
      },
    ],
  );
  // A sidewalk next to the road: it is not traversable, so the road edge
  // becomes a curb and a point on it answers not-drivable.
  const walk = patch(
    "walk-a",
    "sidewalk",
    "ground",
    grid(40, 0, 44, 40, 1, 4, () => 0),
    [
      {
        hole: false,
        vertices: [
          { x: 40, z: 0 },
          { x: 44, z: 0 },
          { x: 44, z: 40 },
          { x: 40, z: 40 },
        ],
      },
    ],
  );
  const deck = patch(
    "deck-a",
    "carriageway",
    "deck",
    grid(30, 30, 40, 40, 2, 2, () => 2),
    [
      {
        hole: false,
        vertices: [
          { x: 30, z: 30 },
          { x: 40, z: 30 },
          { x: 40, z: 40 },
          { x: 30, z: 40 },
        ],
      },
    ],
  );
  return snapshotOf([ground, walk, deck]);
};

/** A snapshot whose geometry cannot be compiled (a degenerate triangle). */
const BROKEN = (): CompiledCitySurface =>
  snapshotOf([
    {
      id: "broken-a",
      kind: "carriageway",
      layerId: "ground",
      vertices: new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
      boundaryLoops: [
        {
          hole: false,
          vertices: [
            { x: 0, z: 0 },
            { x: 1, z: 0 },
            { x: 1, z: 1 },
            { x: 0, z: 1 },
          ],
          segments: ["driveable", "driveable", "driveable", "driveable"],
        },
      ],
      source: { kind: "road", id: "broken-a" },
    },
  ]);

const surface = (): SupportSurfaceV1 => {
  const compiled = compileSupportSurface(FIXTURE());
  assert.equal(compiled.status, "ready", compiled.status === "ready" ? "" : compiled.reason);
  return createSupportSurfaceApi(compiled);
};

const VEHICLE = { mode: "vehicle" as TraversalModeV1 };

test("W3-B: the public surface answers in metres, not in layout units", () => {
  const api = surface();

  // Metres (10, 10) -> layout (5, 5): flat ground, 0 m above the datum.
  const onGround = api.resolve({ x: 10, z: 10, ...VEHICLE });
  assert.equal(onGround.status, "supported");
  if (onGround.status !== "supported") throw new Error("unreachable");
  assert.equal(onGround.heightMeters, 0);
  assert.equal(onGround.layerId, "ground");
  assert.ok(onGround.normal[1] > 0.999, "the normal must point up");
  assert.equal(Math.abs(onGround.slopeRadians), 0);
  assert.ok(
    Math.abs(Math.hypot(...onGround.normal) - 1) < 1e-12,
    "the normal is a dimensionless unit vector",
  );

  // Metres (45, 45) -> layout (22.5, 22.5): inside the hole.
  const inHole = api.resolve({ x: 45, z: 45, ...VEHICLE });
  assert.equal(inHole.status, "unsupported");
  if (inHole.status !== "supported") assert.equal(inHole.reason, "no-surface");

  // The same numbers fed as layout units land on solid ground: only the
  // metre conversion puts the query inside the hole.
  const unconverted = api.resolve({ x: 22.5, z: 22.5, ...VEHICLE });
  assert.equal(unconverted.status, "supported");
});

test("W3-B: a traversal mode that is not implemented is explicitly unsupported", () => {
  const api = surface();
  for (const mode of ["pedestrian", "ground-unit", "landing"] as const) {
    const sample = api.resolve({ x: 10, z: 10, mode });
    assert.equal(sample.status, "unsupported");
    if (sample.status === "supported") throw new Error("unreachable");
    assert.equal(sample.reason, "unsupported-mode");

    const regions = api.regions({ x: 10, z: 10, mode });
    assert.equal(regions.status, "unsupported");
    if (regions.status === "ok") throw new Error("unreachable");
    assert.equal(regions.reason, "unsupported-mode");

    const footprint = api.footprint({
      x: 10,
      z: 10,
      heading: 0,
      halfLength: 4,
      halfWidth: 2,
      mode,
    });
    assert.equal(footprint.status, "unsupported");
    if (footprint.status === "ok") throw new Error("unreachable");
    assert.equal(footprint.reason, "unsupported-mode");

    const band = api.supports({ x: 10, z: 10, mode });
    assert.equal(band.status, "unsupported");
    if (band.status === "ok") throw new Error("unreachable");
    assert.equal(band.reason, "unsupported-mode");
  }
});

test("W3-B: several layers without a reference are ambiguous, never snapped", () => {
  const api = surface();

  // Metres (70, 70) -> layout (35, 35): ground AND deck claim the point.
  const ambiguous = api.resolve({ x: 70, z: 70, ...VEHICLE });
  assert.equal(ambiguous.status, "unresolved");
  if (ambiguous.status === "supported") throw new Error("unreachable");
  assert.equal(ambiguous.reason, "ambiguous-layer");

  // An explicit layer resolves it.
  const ground = api.resolve({ x: 70, z: 70, layerId: "ground", ...VEHICLE });
  assert.equal(ground.status, "supported");
  if (ground.status !== "supported") throw new Error("unreachable");
  assert.equal(ground.layerId, "ground");
  assert.equal(ground.heightMeters, 0);

  const deck = api.resolve({ x: 70, z: 70, layerId: "deck", ...VEHICLE });
  assert.equal(deck.status, "supported");
  if (deck.status !== "supported") throw new Error("unreachable");
  assert.equal(deck.layerId, "deck");
  assert.equal(deck.heightMeters, 4, "the deck sits 2 layout units = 4 m above the ground");

  // A reference height picks the layer without naming it.
  const byReference = api.resolve({ x: 70, z: 70, referenceHeightMeters: 4, ...VEHICLE });
  assert.equal(byReference.status, "supported");
  if (byReference.status !== "supported") throw new Error("unreachable");
  assert.equal(byReference.layerId, "deck");
  assert.equal(byReference.heightDeltaMeters, 0);
});

test("W3-B: a support far from the declared reference height is not accepted", () => {
  const api = surface();
  const drifted = api.resolve({ x: 10, z: 10, referenceHeightMeters: 100, ...VEHICLE });
  assert.equal(drifted.status, "unresolved");
  if (drifted.status === "supported") throw new Error("unreachable");
  assert.equal(drifted.reason, "height-discontinuity");
});

test("W3-B: continuity follows the previous support, and is never assumed", () => {
  const api = surface();

  const first = api.resolve({ x: 10, z: 10, ...VEHICLE });
  assert.equal(first.status, "supported");
  if (first.status !== "supported") throw new Error("unreachable");
  assert.equal(first.continuous, false, "no previous support: continuity cannot be asserted");

  const second = api.resolve({
    x: 10,
    z: 10,
    previousSupportId: first.supportId,
    ...VEHICLE,
  });
  assert.equal(second.status, "supported");
  if (second.status !== "supported") throw new Error("unreachable");
  assert.equal(second.continuous, true);
  assert.equal(second.supportId, first.supportId);
  assert.equal(second.heightDeltaMeters, 0);

  // A foreign previous support is honoured on ITS layer but cannot claim
  // continuity: this surface never reported it.
  const unknown = api.resolve({
    x: 10,
    z: 10,
    previousSupportId: "region:nope:nope#ground",
    ...VEHICLE,
  });
  assert.equal(unknown.status, "supported");
  if (unknown.status !== "supported") throw new Error("unreachable");
  assert.equal(unknown.layerId, "ground");
  assert.equal(unknown.continuous, false);
  assert.equal(unknown.heightDeltaMeters, null, "no reference height: unknown, not zero");

  // A layer change of 4 m is not a continuity: the height discontinuity is
  // far beyond the seam tolerance, so the support is not accepted
  // (SPEC §5.1 rule 3).
  const jumped = api.resolve({
    x: 70,
    z: 70,
    layerId: "deck",
    previousSupportId: first.supportId,
    ...VEHICLE,
  });
  assert.equal(jumped.status, "unresolved");
  if (jumped.status === "supported") throw new Error("unreachable");
  assert.equal(jumped.reason, "height-discontinuity");

  // The support id carries the region and the layer.
  const parsed = parseSupportId(first.supportId);
  assert.ok(parsed);
  assert.equal(parsed.layerId, "ground");
  assert.equal(parsed.regionId, "region:ground:ground-a");
  assert.equal(supportIdOf("region:ground:ground-a", "ground"), first.supportId);
});

test("W3-B: region and footprint queries stay local and bounded", () => {
  const api = surface();

  const near = api.regions({ x: 10, z: 10, radiusMeters: 5, ...VEHICLE });
  assert.equal(near.status, "ok");
  if (near.status !== "ok") throw new Error("unreachable");
  assert.ok(near.items.length >= 1);
  assert.ok(near.items.length <= 128, "the result is bounded");
  assert.ok(
    near.items.every((region) => region.layerIds.includes("ground")),
    "only regions of the queried neighbourhood come back",
  );

  // A footprint over the hole edge reports the boundary segments under it.
  const footprint = api.footprint({
    x: 35,
    z: 35,
    heading: 0,
    halfLength: 8,
    halfWidth: 8,
    layerId: "ground",
    ...VEHICLE,
  });
  assert.equal(footprint.status, "ok");
  if (footprint.status !== "ok") throw new Error("unreachable");
  assert.ok(footprint.items.length >= 1, "the hole edge is inside the footprint");
  for (const segment of footprint.items) {
    assert.equal(segment.regionId, "region:ground:ground-a");
    assert.equal(segment.layerId, "ground");
    for (const value of [...segment.from, ...segment.to]) {
      assert.ok(Number.isFinite(value), "every endpoint is a finite metre value");
    }
    // Metres, not layout units: the hole edge sits at metre 40..50.
    assert.ok(
      segment.from[0] >= 30 && segment.from[0] <= 55,
      `segment x is in metres, got ${segment.from[0]}`,
    );
  }

  // A footprint far from the hole reports nothing — and says so as "ok",
  // not as an unavailable surface.
  const clear = api.footprint({
    x: 10,
    z: 10,
    heading: 0,
    halfLength: 2,
    halfWidth: 2,
    layerId: "ground",
    ...VEHICLE,
  });
  assert.equal(clear.status, "ok");
  if (clear.status !== "ok") throw new Error("unreachable");
  assert.equal(clear.items.length, 0);
});

test("W3-B: the band query finds every layer under a point", () => {
  const api = surface();
  const band = api.supports({ x: 70, z: 70, ...VEHICLE });
  assert.equal(band.status, "ok");
  if (band.status !== "ok") throw new Error("unreachable");
  const layers = band.items.map((item) => (item.status === "supported" ? item.layerId : "none"));
  assert.deepEqual([...layers].sort(), ["deck", "ground"]);

  const high = api.supports({ x: 70, z: 70, minHeightMeters: 2, ...VEHICLE });
  assert.equal(high.status, "ok");
  if (high.status !== "ok") throw new Error("unreachable");
  assert.equal(high.items.length, 1);
  if (high.items[0].status !== "supported") throw new Error("unreachable");
  assert.equal(high.items[0].layerId, "deck");
});

test("W3-B: a previous support id is never answered on another layer", () => {
  const api = surface();

  // A foreign id still names a layer: the query answers THAT layer and
  // never swaps it for another one (SPEC §5.1 rule 3, C3-05).
  const foreign = api.resolve({
    x: 70,
    z: 70,
    previousSupportId: "region:nope:nope#deck",
    ...VEHICLE,
  });
  assert.equal(foreign.status, "supported");
  if (foreign.status !== "supported") throw new Error("unreachable");
  assert.equal(foreign.layerId, "deck", "the named layer is honoured, never swapped");
  assert.equal(foreign.continuous, false, "a support this surface never reported cannot claim continuity");

  // An id that is not a support id at all is a malformed query.
  const garbage = api.resolve({
    x: 10,
    z: 10,
    previousSupportId: "not-a-support-id",
    ...VEHICLE,
  });
  assert.equal(garbage.status, "unresolved");
  if (garbage.status === "supported") throw new Error("unreachable");
  assert.equal(garbage.reason, "invalid-input");
});

test("W3-B: the region query refuses a radius the boundary grid cannot address", () => {
  const api = surface();
  // 5 km spans more grid cells than the compiler allows: every region would
  // answer "budget", which the adapter cannot read as "touches the disc".
  const huge = api.regions({ x: 10, z: 10, radiusMeters: 5_000, ...VEHICLE });
  assert.equal(huge.status, "unresolved");
  if (huge.status === "ok") throw new Error("unreachable");
  assert.equal(huge.reason, "budget");

  // The radius is never silently clamped: a sane radius still answers.
  const near = api.regions({ x: 10, z: 10, radiusMeters: 20, ...VEHICLE });
  assert.equal(near.status, "ok");
});

test("W3-B: the seam tolerance decides what counts as a discontinuity", () => {
  const api = surface();
  // The seam tolerance is the region's own alias tolerance: 0.1 layout
  // units = 0.2 m. A delta of exactly the tolerance is accepted.
  const within = api.resolve({ x: 10, z: 10, referenceHeightMeters: 0.2, ...VEHICLE });
  assert.equal(within.status, "supported");
  if (within.status !== "supported") throw new Error("unreachable");
  assert.equal(within.heightDeltaMeters, -0.2);

  const beyond = api.resolve({ x: 10, z: 10, referenceHeightMeters: 0.3, ...VEHICLE });
  assert.equal(beyond.status, "unresolved");
  if (beyond.status === "supported") throw new Error("unreachable");
  assert.equal(beyond.reason, "height-discontinuity");
});

test("W3-B: a non-traversable surface answers not-drivable, not no-surface", () => {
  const api = surface();
  // The sidewalk patch sits at layout (40..44, 0..40) = metres (80..88).
  const walk = api.resolve({ x: 84, z: 20, ...VEHICLE });
  assert.equal(walk.status, "unsupported");
  if (walk.status === "supported") throw new Error("unreachable");
  assert.equal(walk.reason, "not-drivable");

  // The road edge next to it is a curb, and the curb carries that cause.
  const curb = api.footprint({
    x: 79,
    z: 20,
    heading: 0,
    halfLength: 4,
    halfWidth: 2,
    layerId: "ground",
    ...VEHICLE,
  });
  assert.equal(curb.status, "ok");
  if (curb.status !== "ok") throw new Error("unreachable");
  assert.ok(curb.items.length >= 1, "the road edge is inside the footprint");
  assert.ok(curb.items.some((segment) => segment.label === "curb"));
  assert.ok(curb.items.every((segment) => segment.cause === "not-drivable" || segment.cause === "step"));
});

test("W3-B: malformed queries are invalid-input, and band bounds are checked", () => {
  const api = surface();
  const empty = api.resolve({} as never);
  assert.equal(empty.status, "unresolved");
  if (empty.status === "supported") throw new Error("unreachable");
  assert.equal(empty.reason, "invalid-input");

  const badBand = api.supports({
    x: 10,
    z: 10,
    minHeightMeters: "low" as never,
    ...VEHICLE,
  });
  assert.equal(badBand.status, "unresolved");
  if (badBand.status === "ok") throw new Error("unreachable");
  assert.equal(badBand.reason, "invalid-input");

  // An empty band is an ok empty answer, not a failure.
  const emptyBand = api.supports({
    x: 70,
    z: 70,
    minHeightMeters: 10,
    maxHeightMeters: 20,
    ...VEHICLE,
  });
  assert.equal(emptyBand.status, "ok");
  if (emptyBand.status !== "ok") throw new Error("unreachable");
  assert.equal(emptyBand.items.length, 0);
});

test("W3-B: the returned lists are frozen", () => {
  const api = surface();
  const regions = api.regions({ x: 10, z: 10, ...VEHICLE });
  assert.equal(regions.status, "ok");
  if (regions.status !== "ok") throw new Error("unreachable");
  assert.equal(Object.isFrozen(regions.items), true);
  assert.equal(Object.isFrozen(regions.items[0]), true);
});

test("W3-B: an uncompiled surface is explicit, never an empty world", () => {
  const compiled = compileSupportSurface(BROKEN());
  assert.equal(compiled.status, "unresolved");
  if (compiled.status === "ready") throw new Error("unreachable");
  assert.equal(compiled.reason, "invalid-input");

  const api = createSupportSurfaceApi(compiled);
  const sample = api.resolve({ x: 10, z: 10, ...VEHICLE });
  assert.equal(sample.status, "unresolved");
  if (sample.status === "supported") throw new Error("unreachable");
  assert.equal(sample.reason, "invalid-input");

  const regions = api.regions({ x: 10, z: 10, ...VEHICLE });
  assert.equal(regions.status, "unresolved");
  if (regions.status === "ok") throw new Error("unreachable");

  const unavailable = createUnavailableSupportSurfaceApi("support-rev", "budget");
  const budgetSample = unavailable.resolve({ x: 10, z: 10, ...VEHICLE });
  assert.equal(budgetSample.status, "unresolved");
  if (budgetSample.status === "supported") throw new Error("unreachable");
  assert.equal(budgetSample.reason, "budget");
  assert.equal(unavailable.regions({ x: 10, z: 10, ...VEHICLE }).status, "unresolved");
  assert.equal(unavailable.footprint({
    x: 10,
    z: 10,
    heading: 0,
    halfLength: 1,
    halfWidth: 1,
    ...VEHICLE,
  }).status, "unresolved");
  assert.equal(unavailable.supports({ x: 10, z: 10, ...VEHICLE }).status, "unresolved");
});

const provider = (): SupportProviderV1 => {
  const compiled = compileSupportSurface(FIXTURE());
  assert.equal(compiled.status, "ready");
  return { status: "ready", compiled, revision: "support-fixture-rev" };
};

test("W3-B: the V1 host injects the surface behind the navigation.query gate", async () => {
  const world = createGameTestWorld();
  let context: CodeGameHostContextV1 | undefined;
  const host = new CodeGameHostV1({
    manifest: createTestManifest("test.support.v1", {
      permissions: ["world.read", "navigation.query"],
      world: { requiredCapabilities: [] },
    }),
    world: world.source,
    seed: 42,
    support: provider(),
  });
  await host.prepare(
    defineGame({
      id: "test.support.v1",
      setup(value) {
        context = value as CodeGameHostContextV1;
      },
    }),
  );
  assert.ok(context);
  const support = context.support;
  assert.ok(support, "the support surface exists when the host injected a provider");
  const sample = support.resolve({ x: 10, z: 10, mode: "vehicle" });
  assert.equal(sample.status, "supported");

  // Without the permission the surface is not reachable at all.
  const denied = new CodeGameHostV1({
    manifest: createTestManifest("test.support.v1.denied", {
      permissions: ["world.read"],
      world: { requiredCapabilities: [] },
    }),
    world: world.source,
    seed: 42,
    support: provider(),
  });
  let deniedContext: CodeGameHostContextV1 | undefined;
  await denied.prepare(
    defineGame({
      id: "test.support.v1.denied",
      setup(value) {
        deniedContext = value as CodeGameHostContextV1;
      },
    }),
  );
  assert.ok(deniedContext?.support);
  assert.throws(
    () => deniedContext.support?.resolve({ x: 10, z: 10, mode: "vehicle" }),
    (error: unknown) => (error as { code?: string }).code === "game_permission_denied",
  );
});

function v2Manifest(permissions: readonly string[]): CodeGameManifestV2 {
  const result = validateCodeGameManifestV2({
    schemaVersion: 2,
    kind: "code-game",
    gameId: "test.support.v2",
    displayName: "Support V2",
    version: "0.1.0",
    entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
    citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: [], binding: "capability-based" },
    render: { compatibleProfiles: [] },
    presentation: { supported: ["exclusive"], default: "exclusive" },
    permissions,
    entries: [{ id: "default", export: "default", presentation: ["exclusive"] }],
    limits: { maxEntities: 4, maxProjectiles: 0 },
    assets: [{ id: "cube", path: "assets/cube.glb", type: "model/glb" }],
  });
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.diagnostics));
  if (!result.ok) throw new Error("unreachable");
  return result.value;
}

function v2Host(
  permissions: readonly string[],
  capabilities: readonly ("navigation.surface" | "navigation.volume")[],
): CodeGameHostV2 {
  const game = v2Manifest(permissions);
  const grant: HostGrantV1 = Object.freeze({
    installationId: "installation-support",
    runId: "run-support",
    grantedPermissions: [...permissions],
    status: "active",
  });
  return new CodeGameHostV2({
    manifest: game,
    world: createSnapshotWorldAPIV2(compileWorldFixtureV1()),
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(game, [...capabilities], grant),
    grant,
    support: provider(),
  });
}

test("W3-B: the V2 host needs the navigation capability, not just the permission", async () => {
  let granted: GameContextV2 | undefined;
  const host = v2Host(["navigation.query"], ["navigation.surface"]);
  await host.prepare(
    defineGameV2({
      id: "test.support.v2",
      setup(context) {
        granted = context;
      },
    }),
  );
  assert.ok(granted?.support);
  assert.equal(granted.support.resolve({ x: 10, z: 10, mode: "vehicle" }).status, "supported");
  await host.dispose();

  // The permission alone is not enough: the capability is what the surface
  // is compiled from (SPEC §5.2, C3-07).
  let missing: GameContextV2 | undefined;
  const withoutCapability = v2Host(["navigation.query"], []);
  await withoutCapability.prepare(
    defineGameV2({
      id: "test.support.v2",
      setup(context) {
        missing = context;
      },
    }),
  );
  assert.ok(missing?.support);
  assert.throws(
    () => missing.support?.resolve({ x: 10, z: 10, mode: "vehicle" }),
    (error: unknown) => (error as { code?: string }).code === "game_permission_denied",
  );
  await withoutCapability.dispose();

  // No permission, no surface.
  let ungranted: GameContextV2 | undefined;
  const withoutPermission = v2Host(["world.read"], ["navigation.surface"]);
  await withoutPermission.prepare(
    defineGameV2({
      id: "test.support.v2",
      setup(context) {
        ungranted = context;
      },
    }),
  );
  assert.ok(ungranted?.support);
  assert.throws(
    () => ungranted.support?.resolve({ x: 10, z: 10, mode: "vehicle" }),
    (error: unknown) => (error as { code?: string }).code === "game_permission_denied",
  );
  await withoutPermission.dispose();
});
