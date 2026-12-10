import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { CodeGameHostV2, createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { buildCollisionIndex } from "@oh-agent/city-game-sdk/surface";
import { createGameAccessV1, validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { flightInputFrom, flightInputFromActions, flightRun } from "../src/index.ts";
import { createFlightTrial } from "../src/trial.ts";
import { flightAnchorsInKernelUnits } from "../src/units.ts";
import type { FlightInputState } from "../src/types.ts";
import { createMissionClock } from "../src/missionClock.ts";

const DT = 1 / 60;

const IDLE_INPUT: FlightInputState = {
  throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: false, pitchDown: false,
};

/** A deterministic test pilot: steer toward the next gate and hold cruise. */
function pilot(trial: ReturnType<typeof createFlightTrial>): FlightInputState {
  const state = trial.state;
  const target = trial.target();
  if (!target) return { throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: false, pitchDown: false };
  const desired = Math.atan2(target.z - state.z, target.x - state.x);
  let delta = desired - state.heading;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  const climb = target.y - state.y;
  return {
    throttleUp: state.speed < trial.params.cruiseSpeed,
    throttleDown: state.speed > trial.params.cruiseSpeed * 1.12,
    turnLeft: delta < -0.06,
    turnRight: delta > 0.06,
    pitchUp: climb > 1.5,
    pitchDown: climb < -1.5,
  };
}

function keys(input: FlightInputState): Record<string, boolean> {
  return {
    ...(input.throttleUp ? { KeyW: true } : {}),
    ...(input.throttleDown ? { KeyS: true } : {}),
    ...(input.turnLeft ? { KeyA: true } : {}),
    ...(input.turnRight ? { KeyD: true } : {}),
    ...(input.pitchUp ? { ArrowUp: true } : {}),
    ...(input.pitchDown ? { ArrowDown: true } : {}),
  };
}

function manifest() {
  const parsed = validateCodeGameManifestV2(JSON.parse(readFileSync(new URL("../game.manifest.json", import.meta.url), "utf8")));
  assert.equal(parsed.ok, true, JSON.stringify(parsed.ok ? [] : parsed.diagnostics));
  if (!parsed.ok) throw new Error("unreachable");
  return parsed.value;
}

test("the trial course is deterministic and the kernel can be flown to completion", () => {
  const anchors = [{ position: [0, 0, 0] as const }, { position: [10, 0, 0] as const }];
  const first = createFlightTrial({ cityId: "city-fixture", seed: 42, anchors, gateCount: 4, radius: 30 });
  const second = createFlightTrial({ cityId: "city-fixture", seed: 42, anchors, gateCount: 4, radius: 30 });
  assert.equal(first.course.courseId, second.course.courseId);
  assert.deepEqual(first.course.rings, second.course.rings);
  assert.equal(first.course.rings.length, 4);

  let result = first.step({ throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: false, pitchDown: false }, DT);
  assert.equal(result.outcome, null);
  let steps = 0;
  while (first.snapshot().outcome === null && steps < 20_000) {
    result = first.step(pilot(first), DT);
    steps += 1;
  }
  assert.equal(first.snapshot().outcome, "success", JSON.stringify(first.snapshot()));
  assert.equal(first.snapshot().gatesPassed, 4);
  assert.equal(result.outcome, "success");
});

test("the formal flight-run entry spawns the plane and gates on the V2 host and finishes by input", async () => {
  const parsed = manifest();
  assert.ok(parsed.entries.some(entry => entry.id === "flight-run" && entry.export === "flightRun"));
  assert.deepEqual(parsed.assets.map(asset => asset.id).sort(), ["gate", "plane"]);
  const grant = {
    installationId: "installation-flight",
    runId: "run-flight",
    grantedPermissions: [...parsed.permissions],
    status: "active" as const,
  };
  // The formal Run host injects three things the entry depends on: a real
  // snapshot world with a metre terrain face, the frozen collision surface
  // (here: an empty solid set — "no buildings") and a monotonic wall clock.
  const world = createSnapshotWorldAPIV2(compileWorldFixtureV1(), {
    terrain: () => ({ height: 0, normal: [0, 1, 0] as const, walkable: true }),
  });
  let clockMs = 0;
  const host = new CodeGameHostV2({
    manifest: parsed,
    world,
    seed: 42,
    runId: grant.runId,
    // `terrain.sample` is only granted when the snapshot declares the
    // `terrain.heightfield` capability — the same rule the formal Run uses.
    access: createGameAccessV1(parsed, ["world.snapshot", "terrain.heightfield"], grant),
    grant,
    fixedDtSeconds: DT,
    cleanupTimeoutMs: 50,
    physics: { status: "ready", index: buildCollisionIndex([]) },
    nowMs: () => (clockMs += 1000 / 60),
  });
  await host.prepare(flightRun);
  await host.start();
  assert.equal(host.status, "running");
  // 8 gates + the plane; the entry's whole visual set comes from manifest assets.
  assert.equal(host.telemetry().counters.spawns, 9);
  assert.equal((host.telemetry().hud as Record<string, unknown>).game, "miami.flight");

  // The entry converts the world API's metre anchors into kernel units; the
  // pilot has to fly the very same course.
  const anchors = flightAnchorsInKernelUnits(world.anchors({ limit: 64 }).items.map(anchor => ({ position: anchor.position })));
  const trial = createFlightTrial({ cityId: world.header().cityId, seed: world.header().seed, anchors });
  let steps = 0;
  while (host.status === "running" && steps < 20_000) {
    const input = pilot(trial);
    trial.step(input, DT);
    host.setInput(keys(input));
    host.step();
    steps += 1;
  }
  assert.equal(host.status, "finished", `steps=${steps} hud=${JSON.stringify(host.telemetry().hud)}`);
  assert.equal(host.telemetry().outcome, "success");
  // A trusted success: the collision surface answered, so the run is not the
  // explicitly unverified variant.
  assert.equal(host.telemetry().reason, "flight_trial_complete");
  assert.equal((host.telemetry().hud as Record<string, unknown>).collisionSurface, "available");
});

test("the formal entry fails the run when the host injects no collision surface", async () => {
  const parsed = manifest();
  const grant = {
    installationId: "installation-flight-no-surface",
    runId: "run-flight-no-surface",
    grantedPermissions: [...parsed.permissions],
    status: "active" as const,
  };
  const world = createSnapshotWorldAPIV2(compileWorldFixtureV1(), {
    terrain: () => ({ height: 0, normal: [0, 1, 0] as const, walkable: true }),
  });
  let clockMs = 0;
  // No `physics` option: the host injected no frozen solid set at all.
  const host = new CodeGameHostV2({
    manifest: parsed,
    world,
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(parsed, ["world.snapshot", "terrain.heightfield"], grant),
    grant,
    fixedDtSeconds: DT,
    cleanupTimeoutMs: 50,
    nowMs: () => (clockMs += 1000 / 60),
  });
  await host.prepare(flightRun);
  await host.start();
  for (let step = 0; step < 600 && host.status === "running"; step += 1) {
    host.setInput(keys(IDLE_INPUT));
    host.step();
  }
  assert.equal(host.status, "finished", `hud=${JSON.stringify(host.telemetry().hud)}`);
  // A flight that could not be checked for buildings must not be a success.
  assert.equal(host.telemetry().outcome, "failure");
  assert.equal(host.telemetry().reason, "flight_trial_collision_surface_unavailable");
});

test("the entry reads semantic actions and falls back to the legacy key mapping", () => {
  // The host maps keys, gamepad axes and touch controls onto gameplay action
  // names; the game asks for the action, not the key code.
  const semantic = flightInputFromActions({
    actions: () => ({}),
    action: (name: string) => (name === "throttle" ? 1 : name === "steer" ? -1 : name === "pitch" ? 1 : 0),
  });
  assert.deepEqual(semantic, {
    throttleUp: true, throttleDown: false,
    turnLeft: true, turnRight: false,
    pitchUp: true, pitchDown: false,
  });

  // A host that exposes no semantic layer at all: the legacy mapping is the
  // fallback, and an unmapped action reads as "no input", never as a guess.
  const legacyOnly = flightInputFromActions({
    actions: () => ({ KeyW: true, ArrowLeft: true, ArrowUp: true }),
  });
  assert.equal(legacyOnly.throttleUp, true);
  assert.equal(legacyOnly.turnLeft, true);
  assert.equal(legacyOnly.pitchUp, true);

  // The legacy mapping itself is unchanged: ArrowUp is pitch, and the thrust
  // alias only falls back to throttle while ArrowUp is not held.
  const legacy = flightInputFrom({ ArrowUp: true, thrust: true });
  assert.equal(legacy.throttleUp, false);
  assert.equal(legacy.pitchUp, true);
});
test("input mapping keeps ArrowUp as pitch and only lets the thrust alias fall back to throttle", () => {
  assert.deepEqual(flightInputFrom({ ArrowUp: true, thrust: true }), {
    throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: true, pitchDown: false,
  });
  assert.equal(flightInputFrom({ thrust: true }).throttleUp, true);
  assert.equal(flightInputFrom({ KeyA: true, ArrowDown: true }).turnLeft, true);
  assert.equal(flightInputFrom({ KeyA: true, ArrowDown: true }).pitchDown, true);
});

test("mission remaining advances on wall dt even when physics dt is tiny (F23)", () => {
  const trial = createFlightTrial({
    cityId: "city-fixture", seed: 7, anchors: [{ position: [0, 40, 0] as const }],
    gateCount: 4, radius: 40, timeLimitMs: 10_000,
  });
  const idle = { throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: false, pitchDown: false };
  // Drain the 3s countdown with wall time.
  let guard = 0;
  while (trial.snapshot().status === "countdown" && guard < 20) {
    trial.step(idle, 1 / 60, 0.5);
    guard += 1;
  }
  assert.equal(trial.snapshot().status, "racing", JSON.stringify(trial.snapshot()));
  const before = trial.snapshot().remainingMs;
  // One wall second with a tiny physics step must cut remaining by ~1000ms.
  trial.step(idle, 1 / 600, 1);
  const after = trial.snapshot().remainingMs;
  assert.ok(before - after >= 900 && before - after <= 1100, `before=${before} after=${after}`);
});

test("pitching into the ground fails the formal trial (F24)", () => {
  const trial = createFlightTrial({
    cityId: "city-fixture", seed: 9, anchors: [{ position: [0, 5, 0] as const }],
    gateCount: 4, radius: 30, timeLimitMs: 120_000,
  });
  const idle = { throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: false, pitchDown: false };
  const dive = { ...idle, pitchDown: true, throttleDown: true };
  let guard = 0;
  while (trial.snapshot().status === "countdown" && guard < 200) {
    trial.step(idle, 1 / 60);
    guard += 1;
  }
  assert.equal(trial.snapshot().status, "racing");
  let result = trial.step(dive, 1 / 60);
  guard = 0;
  while (trial.snapshot().outcome === null && guard < 20_000) {
    result = trial.step(dive, 1 / 60);
    guard += 1;
  }
  assert.equal(trial.snapshot().outcome, "failure", JSON.stringify(trial.snapshot()));
  assert.equal(result.reason, "flight_trial_ground_crash");
  assert.ok(trial.state.y <= trial.params.planeRadius * 0.5 + 1e-6, `y=${trial.state.y}`);
});

test("mission clock credits a slow frame's wall gap once, not once per fixed step (F23)", () => {
  let now = 10_000;
  const clock = createMissionClock(() => now);
  let credited = 0;
  // 10 slow frames: 200 ms wall each, engine dt clamped to 0.1 s → 6 fixed steps per frame.
  for (let frame = 0; frame < 10; frame += 1) {
    now += 200;
    for (let step = 0; step < 6; step += 1) credited += clock.advance(1 / 60);
  }
  // Clock starts at the first frame: 9 × 200 ms wall gaps + the first step's seed.
  // Per-step crediting (the db2c8fb4 bug) would give ~2.8 s here.
  assert.ok(Math.abs(credited - (1.8 + 1 / 60)) < 1e-6, String(credited));
  // A fast/simulated host (no wall progress) still advances by the fixed step.
  const frozen = createMissionClock(() => 0);
  let total = 0;
  for (let step = 0; step < 60; step += 1) total += frozen.advance(1 / 60);
  assert.ok(Math.abs(total - 1) < 1e-9, String(total));
});

test("trial.step treats wallDt=0 as zero mission time, not as the fixed step (F36)", () => {
  const trial = createFlightTrial({ cityId: "city-wall0", seed: 7, anchors: [], timeLimitMs: 120_000 } as never);
  const input: FlightInputState = { throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: false, pitchDown: false } as never;
  // Finish the countdown on wall time.
  for (let i = 0; i < 40 && trial.snapshot().status === "countdown"; i += 1) trial.step(input, DT, 0.25);
  assert.equal(trial.snapshot().status, "racing");
  const before = trial.snapshot().remainingMs;
  // One slow frame: 6 fixed steps, wall credited once (0.28 s) then 5 × 0.
  trial.step(input, DT, 0.28);
  for (let i = 0; i < 5; i += 1) trial.step(input, DT, 0);
  const spent = before - trial.snapshot().remainingMs;
  assert.ok(Math.abs(spent - 280) <= 2, `spent ${spent} ms, expected ~280`);
});
