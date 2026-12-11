/**
 * Course safety regression tests (Flight formal Run, P0 closeout).
 *
 * The properties pinned here are each a defect that let an unverified course
 * fly:
 *
 *  1. a blocked corridor leg makes the course unsafe;
 *  2. unknown terrain is never a safe course;
 *  3. the spawn point keeps its own verified height instead of the first
 *     checkpoint's height;
 *  4. the corridor is swept leg by leg, not sampled at its midpoint;
 *  5. the ground *between* two free checkpoints blocks the leg that crosses
 *     it (a mountain between two rings);
 *  6. ground the terrain face cannot answer leaves the leg undecided;
 *  7. a leg steeper than the flight envelope is unreachable, and so is a
 *     descent below it;
 *  8. a turn the minimum turn radius cannot make is unreachable, and a
 *     hairpin never is;
 *  9. a course without a flight envelope is never reported safe;
 * 10. a mapped semantic action that reads zero is "no input" and never falls
 *     back to the raw key codes.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { CourseRing } from "../src/RaceCourse.ts";
import type { FlightCollisionQuery } from "../src/collision.ts";
import { checkCourseSafety } from "../src/courseSafety.ts";
import { flightInputFromActions, flightRun } from "../src/run.ts";

const DT = 1 / 60;

const ring = (x: number, y: number, z: number): CourseRing => ({
  x, y, z, nx: 0, ny: 0, nz: 1, radius: 12,
});

const CLEAR = { kind: "clear" } as const;

/**
 * The kernel's own envelope for a 200-unit city (flightParamsFor(200)):
 * climb 3.3, sink 2.7, minimum speed 2.4, cruise 6, turn rate 0.9 rad/s.
 *
 * Every course check needs it: without an envelope the climb angles and the
 * turn radii cannot be decided, and the course stays undecided.
 */
const FLIGHT = {
  climbRate: 3.3,
  sinkRate: 2.7,
  minSpeed: 2.4,
  cruiseSpeed: 6,
  turnRate: 0.9,
};

test("a corridor leg the sweep reports as blocked makes the course unsafe", () => {
  const rings = [ring(0, 40, 0), ring(100, 40, 0), ring(200, 40, 0)];
  const report = checkCourseSafety({
    start: [-50, 40, 0],
    rings,
    halfExtents: [2, 2, 2],
    // Every point of the course is free of solids — including the midpoint of
    // the blocked leg. Only the sweep can see the wall.
    overlap: () => CLEAR,
    sweep: (query) => {
      if (query.from[0] === 100 && query.to[0] === 200) {
        return { kind: "contact", safeFraction: 0.4, obstacleId: "block:wall" };
      }
      return CLEAR;
    },
    flight: FLIGHT,
  });

  assert.equal(report.safe, false, "a blocked leg is a blocked course");
  // Leg 0 is the spawn → first checkpoint leg, leg k is checkpoint k-1 → k.
  assert.deepEqual(report.blockedSegments, [2]);
  assert.deepEqual(report.blockedRings, []);
  assert.equal(report.unresolvedChecks, 0);
});

test("the corridor is swept leg by leg, from the spawn through the checkpoints", () => {
  const rings = [ring(0, 40, 0), ring(100, 40, 0), ring(200, 40, 0)];
  const swept: FlightCollisionQuery[] = [];
  const report = checkCourseSafety({
    start: [-50, 40, 0],
    rings,
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    sweep: (query) => {
      swept.push(query);
      return CLEAR;
    },
    flight: FLIGHT,
  });

  assert.equal(report.safe, true);
  // The spawn leg plus one leg per adjacent checkpoint pair.
  assert.equal(swept.length, 3);
  assert.deepEqual(swept[0].from, [-50, 40, 0]);
  assert.deepEqual(swept[0].to, [0, 40, 0]);
  assert.deepEqual(swept[1].from, [0, 40, 0]);
  assert.deepEqual(swept[1].to, [100, 40, 0]);
  assert.deepEqual(swept[2].from, [100, 40, 0]);
  assert.deepEqual(swept[2].to, [200, 40, 0]);
  // The body follows the leg: heading 0 points +X.
  assert.equal(swept[0].heading, 0);
  assert.equal(swept[0].halfLength, 2);
});

test("unknown terrain is never a safe course", () => {
  const samples: (number | null | undefined)[] = [null, undefined, Number.NaN];
  for (const sample of samples) {
    const report = checkCourseSafety({
      start: [0, 40, 0],
      rings: [ring(100, 40, 0)],
      halfExtents: [2, 2, 2],
      overlap: () => CLEAR,
      sweep: () => CLEAR,
      terrainHeight: () => sample,
      flight: FLIGHT,
    });
    assert.equal(report.safe, false, `sample=${String(sample)}`);
    assert.ok(report.unresolvedChecks > 0, `sample=${String(sample)}`);
  }
});

test("a course that cannot be swept is never reported safe", () => {
  const report = checkCourseSafety({
    start: [0, 40, 0],
    rings: [ring(100, 40, 0), ring(200, 40, 0)],
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    // No sweep probe: the corridor cannot be decided, and an undecided
    // corridor is never a safe corridor.
    flight: FLIGHT,
  });

  assert.equal(report.safe, false);
  assert.ok(report.unresolvedChecks > 0);
});

test("a course without a flight envelope is never reported safe", () => {
  const report = checkCourseSafety({
    start: [0, 40, 0],
    rings: [ring(100, 40, 0)],
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    sweep: () => CLEAR,
    // No envelope: the climb angles and the turn radii cannot be decided.
  });

  assert.equal(report.safe, false, "an undecidable envelope is not a flyable course");
  assert.equal(report.unresolvedChecks, 1);
  assert.deepEqual(report.unreachableLegs, []);
  assert.deepEqual(report.unreachableTurns, []);
});

test("a blocked checkpoint is lifted into free air and the lifted height is checked again", () => {
  const probes: number[] = [];
  const report = checkCourseSafety({
    start: [0, 200, 0],
    rings: [ring(100, 10, 0)],
    halfExtents: [2, 2, 2],
    overlap: (point) => {
      probes.push(point[1]);
      // A solid up to y = 100.
      return point[1] < 100
        ? { kind: "contact", safeFraction: 0, obstacleId: "block:tower" }
        : CLEAR;
    },
    sweep: () => CLEAR,
    liftStep: 12,
    flight: FLIGHT,
  });

  assert.equal(report.safe, true);
  assert.ok(report.ringHeights[0] >= 100, `height=${report.ringHeights[0]}`);
  // The height that came back is one the probe actually cleared.
  assert.equal(probes[probes.length - 1], report.ringHeights[0]);
});

test("a checkpoint lifted over the ground is lifted further when that height is inside a solid", () => {
  const report = checkCourseSafety({
    // The spawn stays inside the aircraft's descent envelope: the dive to the
    // lifted checkpoint is 32 units over 100, well inside it.
    start: [0, 240, 0],
    rings: [ring(100, 10, 0)],
    halfExtents: [2, 2, 2],
    // The ring's own height (10) is free, but the terrain clearance (100 + 12)
    // lands inside a solid that spans y = 100 … 200.
    overlap: (point) => (point[1] >= 100 && point[1] < 200
      ? { kind: "contact", safeFraction: 0, obstacleId: "block:tower" }
      : CLEAR),
    sweep: () => CLEAR,
    terrainHeight: () => 100,
    flight: FLIGHT,
  });

  assert.equal(report.safe, true);
  assert.ok(report.ringHeights[0] >= 200, `height=${report.ringHeights[0]}`);
});

test("the spawn keeps its own verified height instead of the first checkpoint's", () => {
  const report = checkCourseSafety({
    start: [0, 40, -28],
    rings: [ring(70, 40, 0), ring(0, 40, 70)],
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    sweep: () => CLEAR,
    // The ground under the spawn is a hill the first checkpoint does not fly
    // over: the spawn has to be lifted, and it keeps its own height. The hill
    // is a spike right under the spawn, so the rest of the leg runs over flat
    // ground and stays inside the clearance.
    terrainHeight: (_x, z) => (z <= -28 ? 30 : 0),
    flight: FLIGHT,
  });

  assert.equal(report.safe, true);
  assert.ok(
    report.spawn[1] > report.ringHeights[0],
    `spawn=${report.spawn[1]} ring0=${report.ringHeights[0]}`,
  );
});

test("a mountain between two free checkpoints blocks the leg that crosses it", () => {
  const report = checkCourseSafety({
    start: [-100, 40, 0],
    rings: [ring(0, 40, 0), ring(200, 40, 0)],
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    sweep: () => CLEAR,
    // Both checkpoints sit on flat ground; the peak stands between them.
    terrainHeight: (x) => (x > 80 && x < 120 ? 100 : 0),
    flight: FLIGHT,
  });

  assert.equal(report.safe, false, "a leg that flies into a mountain is not a safe course");
  assert.deepEqual(report.terrainBlockedSegments, [1], "leg 1 is checkpoint 0 → checkpoint 1");
  assert.deepEqual(report.blockedSegments, []);
  assert.deepEqual(report.blockedRings, []);
  assert.equal(report.unresolvedChecks, 0);
});

test("ground the terrain face cannot answer leaves the leg undecided", () => {
  const samples: (number | null | undefined)[] = [null, undefined, Number.NaN];
  for (const sample of samples) {
    const report = checkCourseSafety({
      start: [-100, 40, 0],
      rings: [ring(0, 40, 0), ring(200, 40, 0)],
      halfExtents: [2, 2, 2],
      overlap: () => CLEAR,
      sweep: () => CLEAR,
      // The face exists but cannot answer in the middle of the leg.
      terrainHeight: (x) => (x > 80 && x < 120 ? sample : 0),
      flight: FLIGHT,
    });
    assert.equal(report.safe, false, `sample=${String(sample)}`);
    assert.ok(report.unresolvedChecks > 0, `sample=${String(sample)}`);
  }
});

test("a host without a terrain face puts no terrain constraint on the legs", () => {
  const report = checkCourseSafety({
    start: [-50, 40, 0],
    rings: [ring(0, 40, 0), ring(100, 40, 0)],
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    sweep: () => CLEAR,
    // No terrainHeight at all: flat ground, no constraint.
    flight: FLIGHT,
  });

  assert.equal(report.safe, true);
  assert.deepEqual(report.terrainBlockedSegments, []);
  assert.equal(report.unresolvedChecks, 0);
});

test("a leg steeper than the climb envelope cannot be flown", () => {
  const report = checkCourseSafety({
    start: [-50, 40, 0],
    rings: [ring(0, 40, 0), ring(100, 240, 0)],
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    sweep: () => CLEAR,
    // A climb rate of 1 at the minimum speed caps the climb angle at ~23°;
    // the leg asks for ~63°.
    flight: { ...FLIGHT, climbRate: 1 },
  });

  assert.equal(report.safe, false);
  assert.deepEqual(report.unreachableLegs, [1]);
  assert.deepEqual(report.terrainBlockedSegments, []);
  assert.deepEqual(report.blockedSegments, []);
});

test("a leg steeper than the descent envelope cannot be flown", () => {
  const report = checkCourseSafety({
    start: [-50, 40, 0],
    rings: [ring(0, 40, 0), ring(100, -160, 0)],
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    sweep: () => CLEAR,
    // A sink rate of 1 at the minimum speed caps the descent angle at ~23°;
    // the leg asks for ~63°.
    flight: { ...FLIGHT, sinkRate: 1 },
  });

  assert.equal(report.safe, false);
  assert.deepEqual(report.unreachableLegs, [1]);
  assert.deepEqual(report.terrainBlockedSegments, []);
  assert.deepEqual(report.blockedSegments, []);
});

test("a turn the minimum turn radius cannot make is unreachable", () => {
  const report = checkCourseSafety({
    start: [-40, 40, 0],
    rings: [ring(0, 40, 0), ring(10, 40, 10)],
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    sweep: () => CLEAR,
    // A turn rate of 0.05 rad/s at the minimum speed means a 48-unit radius;
    // the 14-unit leg after the turn cannot hold it.
    flight: { ...FLIGHT, turnRate: 0.05 },
  });

  assert.equal(report.safe, false);
  // The turn sits at checkpoint 0, where the spawn leg meets the first leg.
  assert.deepEqual(report.unreachableTurns, [0]);
  assert.deepEqual(report.unreachableLegs, []);
});

test("a hairpin turn is never flyable", () => {
  const report = checkCourseSafety({
    start: [-50, 40, 0],
    // The second checkpoint is behind the first one: the aircraft would have
    // to turn around on the spot.
    rings: [ring(0, 40, 0), ring(-10, 40, 0)],
    halfExtents: [2, 2, 2],
    overlap: () => CLEAR,
    sweep: () => CLEAR,
    flight: FLIGHT,
  });

  assert.equal(report.safe, false);
  assert.deepEqual(report.unreachableTurns, [0]);
});

test("the formal entry spawns the plane at the verified spawn height, not at the first checkpoint's", () => {
  const spawned: { prefabId: string; position: readonly number[] }[] = [];
  const finished: { outcome: string; reason?: string }[] = [];
  const context = {
    world: {
      header: () => ({ cityId: "city-spawn-height", seed: 21 }),
      anchors: () => ({ items: [{ id: "a1", kind: "route", position: [0, 0, 0] }] }),
      // Metres. The ground under the spawn (negative z) carries a hill; the
      // first checkpoint sits on flat ground. The hill is a spike right under
      // the spawn (the entry starts 28 layout units = 56 m before the first
      // checkpoint), so the rest of the leg runs over flat ground and the
      // corridor stays inside the terrain clearance.
      terrainSample: (_x: number, z: number) => ({
        height: z > -57 && z < -55 ? 30 : 0,
        normal: [0, 1, 0],
        walkable: true,
      }),
    },
    entities: {
      spawn: (prefabId: string, options: { position: readonly number[] }) => {
        spawned.push({ prefabId, position: options.position });
        return `entity-${spawned.length}`;
      },
      update: () => ({ id: "entity-1", prefabId: "plane", transform: { position: [0, 0, 0] }, props: {} }),
      destroy: () => true,
    },
    input: { actions: () => ({}), action: () => 0 },
    clock: { fixedDtSeconds: DT, nowMs: () => 0, activeRunMs: () => 0 },
    ui: { setHud: () => {} },
    onFixedUpdate: () => () => {},
    onDispose: () => () => {},
    finish: (outcome: string, reason?: string) => { finished.push({ outcome, reason }); },
    physics: {
      sweep: () => ({ status: "clear", reason: "none", revision: "rev-1", lastSafeFraction: 1, contact: null, tests: 1 }),
      overlap: () => ({ status: "clear", reason: "none", revision: "rev-1", lastSafeFraction: 1, contact: null, tests: 0 }),
    },
  };

  flightRun.setup(context as never);

  const plane = spawned.find(entry => entry.prefabId === "plane");
  const gate = spawned.find(entry => entry.prefabId === "gate");
  assert.ok(plane && gate, JSON.stringify(spawned));
  // The plane spawns on the verified spawn height, which the safety pass
  // lifted over the hill — not on the first checkpoint's height.
  assert.ok(
    plane.position[1] > gate.position[1],
    `plane=${String(plane.position[1])} gate=${String(gate.position[1])}`,
  );
  assert.notEqual(plane.position[1], gate.position[1]);
  assert.equal(finished.length, 0, JSON.stringify(finished));
});

test("a mapped semantic action that reads zero never falls back to the raw keys", () => {
  // The host mapped "throttle" and reports it released: that is "no input",
  // not a reason to read the key code that happens to be held.
  const mapped = flightInputFromActions({
    actions: () => ({ KeyW: true }),
    action: () => 0,
    actionMapped: (name: string) => name === "throttle",
  });
  assert.equal(mapped.throttleUp, false, "a mapped action owns its value");

  // An action the host did not map keeps the legacy key fallback.
  const unmapped = flightInputFromActions({
    actions: () => ({ KeyW: true }),
    action: () => 0,
    actionMapped: () => false,
  });
  assert.equal(unmapped.throttleUp, true, "an unmapped action still reads the raw keys");

  // A host without the mapping probe at all behaves exactly as before.
  const legacyOnly = flightInputFromActions({
    actions: () => ({ KeyW: true }),
    action: () => 0,
  });
  assert.equal(legacyOnly.throttleUp, true);
});
