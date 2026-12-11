import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileWorld } from "@oh-agent/city-sdk";
import { CodeGameHostV2, createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { buildCollisionIndex, buildSurfaceIndex, buildSurfaceRegions } from "@oh-agent/city-game-sdk/surface";
import { createGameAccessV1, validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { drivingInputFrom, drivingInputFromActions, drivingThrusterFrom, drivingRun, drivingVtolRun } from "../src/index.ts";

const DT = 1 / 60;

/** 与正式 Run 同一份能力集：支撑面、路面图、地形。 */
const CAPABILITIES = ["world.snapshot", "roads.graph", "navigation.surface", "terrain.heightfield"] as const;

function manifest() {
  const parsed = validateCodeGameManifestV2(JSON.parse(readFileSync(new URL("../game.manifest.json", import.meta.url), "utf8")));
  assert.equal(parsed.ok, true, JSON.stringify(parsed.ok ? [] : parsed.diagnostics));
  if (!parsed.ok) throw new Error("unreachable");
  return parsed.value;
}

/** A straight drivable strip in City layout units (1 unit = 2 m). */
function roadSurface() {
  const vertices = new Float32Array([-20, 0, -20, 260, 0, -20, 260, 0, 20, -20, 0, 20]);
  const ring = [{ x: -20, z: -20 }, { x: 260, z: -20 }, { x: 260, z: 20 }, { x: -20, z: 20 }];
  return {
    revision: "driving-run-road", geometryVersion: 5,
    patches: [{
      id: "road", kind: "carriageway", layerId: "ground", source: { kind: "road-edge", id: "road" },
      vertices, indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
      boundaryLoops: [{ hole: false, vertices: ring, segments: ring.map(() => "closed") }],
    }],
    portals: [], renderBatches: [],
    report: { candidateLength: 200, geometricallyEligibleLength: 0, issues: [] },
  };
}

/** The compiled support surface the host would hand over (the SDK compiler). */
function supportProvider() {
  const surface = roadSurface();
  const index = buildSurfaceIndex(surface as never);
  if (index.status !== "ready") throw new Error(`fixture index not ready: ${JSON.stringify(index)}`);
  const regions = buildSurfaceRegions(surface as never, index);
  if (regions.status !== "ready") throw new Error(`fixture regions not ready: ${JSON.stringify(regions)}`);
  const layerIds = [...new Set(regions.regions.flatMap((region) => region.layerIds))].sort();
  return {
    status: "ready" as const,
    compiled: { status: "ready" as const, revision: regions.revision, regions, layerIds, index },
    revision: regions.revision,
    isCurrent: () => true,
  };
}

/** A world with two roads: the spawn road and the goal road, 300 m apart. */
function fixtureWorld() {
  const plan = {
    schemaVersion: 1,
    terrain: { format: "heightfield-tiles-v1", tiles: [] },
    sites: [], places: [], residents: [], volumes: [], objects: [],
    routes: [
      { id: "road:a", kind: "road", fromAnchorId: "anchor:a0", toAnchorId: "anchor:a1", bidirectional: true, travelModes: ["drive"], centerline: [[0, 0, 0], [100, 0, 0]] },
      { id: "road:b", kind: "road", fromAnchorId: "anchor:b0", toAnchorId: "anchor:b1", bidirectional: true, travelModes: ["drive"], centerline: [[300, 0, 0], [400, 0, 0]] },
    ],
    anchors: [
      { id: "anchor:a0", kind: "spawn", position: [0, 0, 0], travelModes: ["drive"] },
      { id: "anchor:a1", kind: "route", position: [100, 0, 0], travelModes: ["drive"] },
      { id: "anchor:b0", kind: "spawn", position: [300, 0, 0], travelModes: ["drive"] },
      { id: "anchor:b1", kind: "route", position: [400, 0, 0], travelModes: ["drive"] },
    ],
  };
  const snapshot = compileWorld(plan as never, {
    cityId: "city-driving-fixture", cityRevision: 1, seed: 42,
    generator: { id: "driving-fixture", contractVersion: 1, version: "1.0.0", codeDigest: `sha256:${"a".repeat(64)}` },
    assetsDigest: `sha256:${"b".repeat(64)}`,
    capabilities: [...CAPABILITIES],
  });
  return createSnapshotWorldAPIV2(snapshot, {
    terrain: () => ({ height: 0, normal: [0, 1, 0] as const, walkable: true }),
  });
}

function makeHost(options: { support?: boolean; collision?: boolean } = {}) {
  const parsed = manifest();
  const grant = {
    installationId: "installation-driving",
    runId: "run-driving",
    grantedPermissions: [...parsed.permissions],
    status: "active" as const,
  };
  let clockMs = 0;
  return new CodeGameHostV2({
    manifest: parsed,
    world: fixtureWorld(),
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(parsed, [...CAPABILITIES], grant),
    grant,
    fixedDtSeconds: DT,
    cleanupTimeoutMs: 50,
    physics: { status: "ready", index: buildCollisionIndex([]) },
    ...(options.support ? { support: supportProvider() } : {}),
    ...(options.collision ? {
      kernelCollision: {
        status: "ready" as const,
        index: buildCollisionIndex([]),
        revision: "driving-run-world-1",
        isCurrent: () => true,
      },
    } : {}),
    nowMs: () => (clockMs += 1000 / 60),
  });
}

test("the manifest declares the formal entries, the car asset and the surface capability", () => {
  const parsed = manifest();
  assert.ok(parsed.entries.some((entry) => entry.id === "driving-run" && entry.export === "drivingRun"));
  assert.ok(parsed.entries.some((entry) => entry.id === "driving-run-vtol" && entry.export === "drivingVtolRun"));
  assert.deepEqual(parsed.assets.map((asset) => asset.id), ["car"]);
  assert.equal(parsed.limits.maxEntities, 1);
  assert.ok(parsed.world.requiredCapabilities.includes("navigation.surface"));
  // 权限先实现后放开：声明的权限必须都在 Runner 的支持集里（Rust 侧 8 项）。
  const runner = new Set(["world.read", "roads.read", "input.read", "ui.hud", "entities.write.owned", "terrain.sample", "camera.control", "navigation.query"]);
  for (const permission of parsed.permissions) assert.ok(runner.has(permission), `permission ${permission} is not supported by the runner`);
  // 未实现的权限不得声明（音频延后，W3-F3）。
  assert.equal(parsed.permissions.includes("audio.play.assets" as never), false);
});

test("the formal driving-run entry spawns the car and reaches the goal", async () => {
  const host = makeHost({ support: true, collision: true });
  await host.prepare(drivingRun);
  await host.start();
  assert.equal(host.status, "running");
  // The whole visual set is the declared car model — one entity, one spawn.
  assert.equal(host.telemetry().counters.spawns, 1);
  const hud = host.telemetry().hud as Record<string, unknown>;
  assert.equal(hud.game, "miami.driving");
  assert.equal(hud.mode, "drive");

  let steps = 0;
  while (host.status === "running" && steps < 8000) {
    host.setInput({ KeyW: true });
    host.step();
    steps += 1;
  }
  const finalHud = host.telemetry().hud as Record<string, unknown>;
  assert.equal(host.status, "finished", `steps=${steps} hud=${JSON.stringify(finalHud)}`);
  assert.equal(host.telemetry().outcome, "success");
  assert.equal(host.telemetry().reason, "driving-run:target-reached");
  assert.ok((finalHud.distanceMeters as number) > 250, `distance=${finalHud.distanceMeters}`);
});

test("the formal entry fails the run when the host injects no support surface", async () => {
  const host = makeHost({ support: false, collision: true });
  await host.prepare(drivingRun);
  await host.start();
  assert.equal(host.status, "finished");
  // A run that could not check the surface must not look like a drive.
  assert.equal(host.telemetry().outcome, "failure");
  assert.equal(host.telemetry().reason, "driving-run:support-surface-unavailable");
});

test("the formal entry fails the run when the host injects no solid set", async () => {
  const host = makeHost({ support: true, collision: false });
  await host.prepare(drivingRun);
  await host.start();
  assert.equal(host.status, "finished");
  assert.equal(host.telemetry().outcome, "failure");
  assert.equal(host.telemetry().reason, "driving-run:collision-surface-unavailable");
});

test("the thruster car leaves the ground when the thruster is held", async () => {
  const host = makeHost({ support: true, collision: true });
  await host.prepare(drivingVtolRun);
  await host.start();
  assert.equal(host.telemetry().counters.spawns, 1);
  for (let step = 0; step < 120; step += 1) {
    host.setInput({ Space: true });
    host.step();
  }
  const hud = host.telemetry().hud as Record<string, unknown>;
  assert.equal(hud.mode, "fly");
  assert.ok((hud.altitudeMeters as number) > 0, `hud=${JSON.stringify(hud)}`);
});

test("the input mapping keeps the raw keys and reads the thruster from Space", () => {
  assert.deepEqual(drivingInputFrom({ KeyW: true, ArrowLeft: true }), {
    forward: true, backward: false, left: true, right: false,
  });
  // The semantic layer owns the action when the host mapped it.
  const semantic = drivingInputFromActions({
    actions: () => ({}),
    action: (name: string) => (name === "throttle" ? 1 : name === "steer" ? -1 : 0),
  });
  assert.deepEqual(semantic, { forward: true, backward: false, left: true, right: false });
  // A host without a semantic layer falls back to the raw keys.
  const legacy = drivingInputFromActions({ actions: () => ({ KeyD: true, KeyS: true }) });
  assert.deepEqual(legacy, { forward: false, backward: true, left: false, right: true });
  // Space is the thruster, not the brake: the kernel brakes by reverse input.
  assert.equal(drivingThrusterFrom({ Space: true }), true);
  assert.equal(drivingThrusterFrom({}), false);
});
