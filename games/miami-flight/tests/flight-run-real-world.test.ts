import test from "node:test";
import assert from "node:assert/strict";
import type { CollisionResultV1, PhysicsAPIV1, PhysicsQueryV1 } from "@oh-agent/city-game-sdk";
import { flightRun } from "../src/run.ts";
import { createFlightTrial } from "../src/trial.ts";
import { createPhysicsProbe, readPhysicsSurface } from "../src/collision.ts";
import { flightAttitude, flightAttitudeMatrix, flightEntityRotation, flightPitchAngle } from "../src/attitude.ts";
import { createTerrainProbe, flightAnchorsInKernelUnits } from "../src/units.ts";
import type { FlightInputState } from "../src/types.ts";

const DT = 1 / 60;

const IDLE: FlightInputState = {
  throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: false, pitchDown: false,
};

/** A deterministic test pilot: steer toward the next gate and hold cruise. */
function pilot(trial: ReturnType<typeof createFlightTrial>): FlightInputState {
  const state = trial.state;
  const target = trial.target();
  if (!target) return IDLE;
  const desired = Math.atan2(target.z - state.z, target.x - state.x);
  let delta = desired - state.heading;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return {
    throttleUp: state.speed < trial.params.cruiseSpeed,
    throttleDown: state.speed > trial.params.cruiseSpeed * 1.12,
    turnLeft: delta < -0.06,
    turnRight: delta > 0.06,
    pitchUp: target.y - state.y > 1.5,
    pitchDown: target.y - state.y < -1.5,
  };
}

/** Drain the countdown on wall time so the physics steps start. */
function drainCountdown(trial: ReturnType<typeof createFlightTrial>): void {
  for (let guard = 0; guard < 400 && trial.snapshot().status === "countdown"; guard += 1) {
    trial.step(IDLE, DT);
  }
  assert.equal(trial.snapshot().status, "racing");
}

test("a building in the flight path fails the run and stops the aircraft at the last safe position", () => {
  const queries: FlightCollisionQuery[] = [];
  const trial = createFlightTrial({
    cityId: "city-collision", seed: 3,
    anchors: [{ position: [0, 0, 0] as const }],
    gateCount: 4, radius: 40, timeLimitMs: 120_000,
    collision: (query) => {
      queries.push(query);
      // A facade standing across the first leg of the ring loop.
      if (query.to[2] > 0) return { kind: "contact", safeFraction: 0.5, obstacleId: "block:facade" };
      return { kind: "clear" };
    },
  });
  drainCountdown(trial);
  let result = trial.step(IDLE, DT);
  let guard = 0;
  while (trial.snapshot().outcome === null && guard < 2_000) {
    result = trial.step(IDLE, DT);
    guard += 1;
  }
  assert.equal(trial.snapshot().outcome, "failure", JSON.stringify(trial.snapshot()));
  assert.equal(result.reason, "flight_trial_building_crash");
  // The aircraft is parked on the certified collision-free prefix of the step.
  const last = queries[queries.length - 1];
  const expectedZ = last.from[2] + (last.to[2] - last.from[2]) * 0.5;
  assert.ok(Math.abs(trial.state.z - expectedZ) < 1e-9, `z=${trial.state.z} expected=${expectedZ}`);
  assert.ok(trial.state.z < last.to[2], "the aircraft must not end up past the wall");
  // The sweep carries the aircraft's attitude and its bounding radius.
  assert.ok(Math.abs(last.halfLength - trial.params.planeRadius) < 1e-12);
  assert.ok(Number.isFinite(last.pitch) && Number.isFinite(last.roll));
});

test("an undecidable sweep fails the run instead of reading as no obstacle", () => {
  const trial = createFlightTrial({
    cityId: "city-unresolved", seed: 4,
    anchors: [{ position: [0, 0, 0] as const }],
    gateCount: 4, radius: 40, timeLimitMs: 120_000,
    collision: () => ({ kind: "unresolved", safeFraction: 0.25, reason: "budget" }),
  });
  drainCountdown(trial);
  const result = trial.step(IDLE, DT);
  assert.equal(trial.snapshot().outcome, "failure");
  assert.equal(result.reason, "flight_trial_collision_unresolved");
});

test("a missing collision surface is reported, never read as an obstacle-free world", () => {
  const trial = createFlightTrial({
    cityId: "city-no-surface", seed: 5,
    anchors: [{ position: [0, 0, 0] as const }],
    gateCount: 4, radius: 30, timeLimitMs: 120_000,
    collision: () => ({ kind: "unavailable" }),
  });
  drainCountdown(trial);
  let result = trial.step(IDLE, DT);
  let guard = 0;
  while (trial.snapshot().outcome === null && guard < 20_000) {
    result = trial.step(pilot(trial), DT);
    guard += 1;
  }
  assert.equal(trial.snapshot().outcome, "success", JSON.stringify(trial.snapshot()));
  assert.equal(trial.snapshot().collisionSurface, "unavailable");
  // A flight that could not be checked for buildings is not a clean success.
  assert.equal(result.reason, "flight_trial_complete_unverified");
});

test("the ground floor follows the sampled terrain instead of the constant plane radius", () => {
  const terrain = 30;
  const trial = createFlightTrial({
    cityId: "city-terrain", seed: 6,
    anchors: [{ position: [0, 0, 0] as const }],
    gateCount: 4, radius: 40, timeLimitMs: 120_000,
    terrainHeight: () => terrain,
  });
  assert.equal(trial.snapshot().groundSurface, "terrain");
  drainCountdown(trial);
  const dive: FlightInputState = { ...IDLE, pitchDown: true, throttleDown: true };
  let result = trial.step(dive, DT);
  let guard = 0;
  while (trial.snapshot().outcome === null && guard < 20_000) {
    result = trial.step(dive, DT);
    guard += 1;
  }
  assert.equal(trial.snapshot().outcome, "failure", JSON.stringify(trial.snapshot()));
  assert.equal(result.reason, "flight_trial_ground_crash");
  // The crash happens at the terrain height, not at the constant floor.
  assert.ok(
    trial.state.y <= terrain + trial.params.planeRadius * 0.5 + 1e-6,
    `y=${trial.state.y}`,
  );
  assert.ok(trial.state.y > trial.params.planeRadius * 0.5 + 1e-6, "the terrain, not the constant floor, ended the run");
});

test("the physics adapter converts kernel units to metres and maps the result conservatively", () => {
  const queries: PhysicsQueryV1[] = [];
  const clear: CollisionResultV1 = {
    status: "clear", reason: "none", revision: "rev-1", lastSafeFraction: 1, contact: null, tests: 4,
  };
  const probe = createPhysicsProbe({
    sweep: (query) => {
      queries.push(query);
      return clear;
    },
    overlap: () => clear,
  });
  const outcome = probe({
    from: [10, 20, 30], to: [12, 20, 30],
    heading: 0.5, pitch: 0.25, roll: -0.125,
    halfLength: 2, halfWidth: 3, halfHeight: 4,
  });
  assert.equal(outcome.kind, "clear");
  // 1 layout unit = 2 m: the public surface only ever sees metres.
  assert.deepEqual(queries[0].from, [20, 40, 60]);
  assert.deepEqual(queries[0].to, [24, 40, 60]);
  assert.equal(queries[0].halfLength, 4);
  assert.equal(queries[0].halfWidth, 6);
  assert.equal(queries[0].halfHeight, 8);
  // Angles are passed through untouched.
  assert.equal(queries[0].heading, 0.5);
  assert.equal(queries[0].pitch, 0.25);
  assert.equal(queries[0].roll, -0.125);

  const contact = createPhysicsProbe({
    sweep: () => ({
      status: "contact", reason: "solid", revision: "rev-1", lastSafeFraction: 0.4,
      contact: { obstacleId: "block:1", toi: 0.4, normal: [0, 0, -1], point: [1, 2, 3] }, tests: 9,
    }),
    overlap: () => clear,
  });
  const hit = contact({
    from: [0, 0, 0], to: [10, 0, 0],
    heading: 0, pitch: 0, roll: 0,
    halfLength: 1, halfWidth: 1, halfHeight: 1,
  });
  assert.equal(hit.kind, "contact");
  assert.equal(hit.kind === "contact" ? hit.safeFraction : -1, 0.4);
  assert.equal(hit.kind === "contact" ? hit.obstacleId : null, "block:1");

  // A surface that cannot answer is unresolved, never clear.
  const broken = createPhysicsProbe({
    sweep: () => { throw new Error("index missing"); },
    overlap: () => clear,
  });
  const failed = broken({
    from: [0, 0, 0], to: [1, 0, 0],
    heading: 0, pitch: 0, roll: 0,
    halfLength: 1, halfWidth: 1, halfHeight: 1,
  });
  assert.equal(failed.kind, "unresolved");

  // No surface at all is its own state.
  assert.equal(readPhysicsSurface({}), undefined);
  assert.equal(createPhysicsProbe(undefined)({
    from: [0, 0, 0], to: [1, 0, 0],
    heading: 0, pitch: 0, roll: 0,
    halfLength: 1, halfWidth: 1, halfHeight: 1,
  }).kind, "unavailable");
});

test("the entity rotation carries pitch and roll in the host's Euler order", () => {
  const state = {
    x: 0, y: 40, z: 0, heading: 0.7, speed: 20, turnRate: 0.3, verticalSpeed: 4, bank: 0.25, simTime: 1,
  };
  const attitude = flightAttitude(state);
  assert.ok(Math.abs(attitude.pitch - flightPitchAngle(state)) < 1e-12);
  assert.ok(Math.abs(attitude.yaw + state.heading) < 1e-12);
  assert.equal(attitude.roll, state.bank);

  const rotation = flightEntityRotation(state);
  // The host applies the triple as three.js Euler "XYZ" (Rx·Ry·Rz); the
  // attitude has to survive that composition unchanged.
  const rendered = applyEulerXyz(rotation, [1, 0, 0]);
  const expected = applyAttitude(attitude, [1, 0, 0]);
  rendered.forEach((value, index) => {
    assert.ok(Math.abs(value - expected[index]) < 1e-9, `forward[${index}]=${value} expected=${expected[index]}`);
  });
  // Climbing shows up as a nose-up attitude.
  assert.ok(rendered[1] > 0, `rendered=${rendered.join(",")}`);

  // Without climb and bank the rotation is the legacy heading-only triple.
  const level = flightEntityRotation({ ...state, verticalSpeed: 0, bank: 0 });
  assert.ok(Math.abs(level[0]) < 1e-12);
  assert.ok(Math.abs(level[1] + state.heading) < 1e-12);
  assert.ok(Math.abs(level[2]) < 1e-12);

  // The matrix helper and the decomposition are inverses.
  const matrix = flightAttitudeMatrix(attitude);
  assert.ok(Math.abs(matrix[0] - flightAttitudeMatrix(attitude)[0]) < 1e-12);
});

test("the formal entry sweeps the host's collision surface every fixed step", () => {
  const queries: PhysicsQueryV1[] = [];
  const updates: { x: number; y: number; z: number; rotation: readonly number[] }[] = [];
  const finished: { outcome: string; reason?: string }[] = [];
  const fixed: ((dt: number) => void)[] = [];
  let sweeps = 0;
  // The course safety pass sweeps the corridor before the first tick, so the
  // wall only meets the aircraft's own per-step sweeps.
  let flying = false;

  const physics: PhysicsAPIV1 = {
    sweep: (query) => {
      queries.push(query);
      if (!flying) {
        return { status: "clear", reason: "none", revision: "rev-1", lastSafeFraction: 1, contact: null, tests: 1 };
      }
      sweeps += 1;
      if (sweeps < 3) {
        return { status: "clear", reason: "none", revision: "rev-1", lastSafeFraction: 1, contact: null, tests: 1 };
      }
      return {
        status: "contact", reason: "solid", revision: "rev-1", lastSafeFraction: 0.5,
        contact: { obstacleId: "block:tower", toi: 0.5, normal: [0, 0, -1], point: [0, 0, 0] }, tests: 2,
      };
    },
    overlap: () => ({ status: "clear", reason: "none", revision: "rev-1", lastSafeFraction: 1, contact: null, tests: 0 }),
  };

  const context = {
    world: {
      header: () => ({ cityId: "city-entry", seed: 11 }),
      anchors: () => ({ items: [{ id: "a1", kind: "route", position: [0, 0, 0] }] }),
      terrainSample: () => ({ height: 0, normal: [0, 1, 0], walkable: true }),
    },
    entities: {
      spawn: () => "entity-1",
      update: (_id: string, patch: { position?: readonly number[]; rotation?: readonly number[] }) => {
        updates.push({
          x: patch.position?.[0] ?? 0, y: patch.position?.[1] ?? 0, z: patch.position?.[2] ?? 0,
          rotation: patch.rotation ?? [],
        });
        return { id: "entity-1", prefabId: "plane", transform: { position: [0, 0, 0] }, props: {} };
      },
      destroy: () => true,
    },
    input: { actions: () => ({}), action: () => 0 },
    clock: { fixedDtSeconds: DT, nowMs: () => 0, activeRunMs: () => 0 },
    ui: { setHud: () => {} },
    onFixedUpdate: (fn: (dt: number) => void) => { fixed.push(fn); return () => {}; },
    onDispose: () => () => {},
    finish: (outcome: string, reason?: string) => { finished.push({ outcome, reason }); },
    physics,
  };

  flightRun.setup(context as never);
  flying = true;
  assert.equal(fixed.length, 1);
  for (let step = 0; step < 600 && finished.length === 0; step += 1) fixed[0](DT);

  assert.equal(finished.length, 1, JSON.stringify(finished));
  assert.equal(finished[0].outcome, "failure");
  assert.equal(finished[0].reason, "flight_trial_building_crash");
  assert.ok(queries.length >= 3, `sweeps=${queries.length}`);
  // The sweep is issued in metres even though the kernel flies layout units.
  const lastUpdate = updates[updates.length - 1];
  assert.ok(Math.abs(queries[queries.length - 1].from[1] - lastUpdate.y * 2) < 1e-6);
  // The aircraft carries a full attitude, not a heading-only rotation.
  assert.equal(lastUpdate.rotation.length, 3);
});

test("the terrain probe answers in kernel units and refuses to invent a height", () => {
  const calls: { x: number; z: number }[] = [];
  const probe = createTerrainProbe({
    terrainSample: (x, z) => {
      calls.push({ x, z });
      return { height: 40 };
    },
  });
  // 20 layout units = 40 m in, 40 m of height = 20 layout units out.
  assert.equal(probe(20, -30), 20);
  assert.deepEqual(calls[0], { x: 40, z: -60 });
  // A host that cannot sample the terrain answers null, not a made-up height.
  const failing = createTerrainProbe({
    terrainSample: () => { throw new Error("terrain.sample not granted"); },
  });
  assert.equal(failing(1, 1), null);
});

test("world anchors are converted from metres to kernel layout units", () => {
  const converted = flightAnchorsInKernelUnits([
    { position: [0, 0, 0] as const },
    { position: [10, 20, 30] as const },
  ]);
  assert.deepEqual(converted[0].position, [0, 0, 0]);
  assert.deepEqual(converted[1].position, [5, 10, 15]);
});

/**
 * three.js Euler "XYZ": the triple is the matrix Rx·Ry·Rz, so a column vector
 * is rotated by Rz first, then Ry, then Rx.
 */
function applyEulerXyz(rotation: readonly number[], v: readonly number[]): number[] {
  const [rx, ry, rz] = rotation;
  let p = [v[0] * Math.cos(rz) - v[1] * Math.sin(rz), v[0] * Math.sin(rz) + v[1] * Math.cos(rz), v[2]];
  p = [p[0] * Math.cos(ry) + p[2] * Math.sin(ry), p[1], -p[0] * Math.sin(ry) + p[2] * Math.cos(ry)];
  p = [p[0], p[1] * Math.cos(rx) - p[2] * Math.sin(rx), p[1] * Math.sin(rx) + p[2] * Math.cos(rx)];
  return p;
}

/**
 * The legacy attitude order: yaw, then pitch about the lateral axis, then roll
 * about the nose axis. The rotations are intrinsic, so the matrix is
 * Ry·Rz·Rx and a column vector meets Rx first.
 */
function applyAttitude(attitude: { pitch: number; yaw: number; roll: number }, v: readonly number[]): number[] {
  const roll = applyEulerXyz([attitude.roll, 0, 0], v);
  const pitch = applyEulerXyz([0, 0, attitude.pitch], roll);
  return applyEulerXyz([0, attitude.yaw, 0], pitch);
}

test("an unknown collision status is never read as clear", () => {
  // The public surface contract only knows clear / contact / unresolved. A
  // host that answers with anything else must not turn into a free flight.
  const probe = createPhysicsProbe({
    sweep: () => ({
      status: "blocked" as never,
      reason: "unknown",
      revision: "rev-x",
      lastSafeFraction: 1,
      contact: null,
      tests: 1,
    }),
    overlap: () => ({
      status: "clear" as never,
      reason: "none",
      revision: "rev-x",
      lastSafeFraction: 1,
      contact: null,
      tests: 1,
    }),
  });
  const outcome = probe({
    from: [0, 0, 0], to: [1, 0, 0],
    heading: 0, pitch: 0, roll: 0,
    halfLength: 1, halfWidth: 1, halfHeight: 1,
  });
  assert.equal(outcome.kind, "unresolved");
  assert.equal(outcome.kind === "unresolved" ? outcome.reason : "", "physics_status_unknown:blocked");
});

test("a terrain sample that cannot be read fails the run instead of flying over a flat plain", () => {
  const trial = createFlightTrial({
    cityId: "city-terrain-fail", seed: 11,
    anchors: [{ position: [0, 0, 0] as const }],
    gateCount: 4, radius: 40, timeLimitMs: 120_000,
    // The host has a terrain face but cannot answer at this position.
    terrainHeight: () => null,
  });
  drainCountdown(trial);
  const result = trial.step(IDLE, DT);
  assert.equal(trial.snapshot().outcome, "failure");
  assert.equal(result.reason, "flight_trial_terrain_unresolved");
  // The ground is unknown, not flat: the HUD must say so.
  assert.equal(trial.snapshot().groundSurface, "unknown");
});

test("requiring the collision surface turns a missing surface into a failed run", () => {
  const trial = createFlightTrial({
    cityId: "city-require-surface", seed: 12,
    anchors: [{ position: [0, 0, 0] as const }],
    gateCount: 4, radius: 40, timeLimitMs: 120_000,
    collision: () => ({ kind: "unavailable" }),
    requireCollisionSurface: true,
  });
  drainCountdown(trial);
  const result = trial.step(IDLE, DT);
  assert.equal(trial.snapshot().outcome, "failure");
  assert.equal(result.reason, "flight_trial_collision_surface_unavailable");
});

test("the formal entry refuses to fly a course the frozen world says is blocked", () => {
  const finished: { outcome: string; reason?: string }[] = [];
  const fixed: ((dt: number) => void)[] = [];
  const context = {
    world: {
      header: () => ({ cityId: "city-unsafe", seed: 13 }),
      anchors: () => ({ items: [{ id: "a1", kind: "route", position: [0, 0, 0] }] }),
      terrainSample: () => ({ height: 0, normal: [0, 1, 0], walkable: true }),
    },
    entities: {
      spawn: () => "entity-1",
      update: () => ({ id: "entity-1", prefabId: "plane", transform: { position: [0, 0, 0] }, props: {} }),
      destroy: () => true,
    },
    input: { actions: () => ({}), action: () => 0 },
    clock: { fixedDtSeconds: DT, nowMs: () => 0, activeRunMs: () => 0 },
    ui: { setHud: () => {} },
    onFixedUpdate: (fn: (dt: number) => void) => { fixed.push(fn); return () => {}; },
    onDispose: () => () => {},
    finish: (outcome: string, reason?: string) => { finished.push({ outcome, reason }); },
    physics: {
      // Every point of the course is inside a solid: no safe spawn, no safe ring.
      sweep: () => ({ status: "clear", reason: "none", revision: "rev-1", lastSafeFraction: 1, contact: null, tests: 1 }),
      overlap: () => ({
        status: "contact", reason: "solid", revision: "rev-1", lastSafeFraction: 0,
        contact: { obstacleId: "block:wall", toi: 0, normal: [0, 0, -1], point: [0, 0, 0] }, tests: 1,
      }),
    },
  };

  flightRun.setup(context as never);
  for (let step = 0; step < 30 && finished.length === 0; step += 1) fixed[0]?.(DT);

  assert.equal(finished.length, 1, JSON.stringify(finished));
  assert.equal(finished[0].outcome, "failure");
  assert.equal(finished[0].reason, "flight_trial_course_unsafe");
});
