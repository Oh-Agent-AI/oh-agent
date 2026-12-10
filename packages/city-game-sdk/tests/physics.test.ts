import test from "node:test";
import assert from "node:assert/strict";
import { m, toMeters } from "@oh-agent/city-sdk/scale";
import { buildVersionedCollisionIndex } from "../src/surface/collisionIndex";
import type { SolidInput } from "../src/surface/staticSolidContracts";
import { createMetersPhysicsApi, createUnavailablePhysicsApi } from "../src/surface/metersAdapter";
import type { CollisionResultV1, PhysicsQueryV1 } from "../src/api/types";

/**
 * The collision index works in the engine's native layout units; the public
 * physics surface works in metres. These tests pin both sides of that
 * contract: the metre query must hit the same obstacle as the equivalent
 * layout-unit query, every non-length member must survive the conversion
 * bit-for-bit, and an unconverted query must not silently "work".
 */

/** One building, written in metres and converted once, exactly the way the
 * City side converts its frozen solid set into index space.
 * Metres: x ∈ [110, 130], y ∈ [0, 20], z ∈ [-10, 10]. */
const buildingSolid = (): SolidInput => ({
  id: "building-a",
  role: "structure",
  kind: "box",
  center: { x: m(120), y: m(10), z: 0 },
  halfAxes: [
    { x: m(10), y: 0, z: 0 },
    { x: 0, y: m(10), z: 0 },
    { x: 0, y: 0, z: m(10) },
  ],
});

const index = () => {
  const built = buildVersionedCollisionIndex("solids-rev-1", [buildingSolid()]);
  if (built.status !== "ready") throw new Error(`expected a ready index, got ${built.reason}`);
  return built.index;
};

/** A body in metres: 2 m long, 2 m wide, 1 m tall. */
const BODY = { halfLength: 2, halfWidth: 2, halfHeight: 1 } as const;

/** Head-on: the path runs straight into the building's near face. */
const HEAD_ON: PhysicsQueryV1 = {
  from: [100, 4, 0],
  to: [140, 4, 0],
  heading: 0,
  pitch: 0,
  roll: 0,
  ...BODY,
};

/** Graze: the path only clips the building's front-left corner, and it does
 * so at the very end of the sweep. */
const GRAZE: PhysicsQueryV1 = {
  from: [100, 4, -40],
  to: [110, 4, 11],
  heading: 0,
  pitch: 0,
  roll: 0,
  ...BODY,
};

/** Miss: the path runs past the building at a safe distance. */
const MISS: PhysicsQueryV1 = {
  from: [100, 4, 40],
  to: [140, 4, 40],
  heading: 0,
  pitch: 0,
  roll: 0,
  ...BODY,
};

const physics = () => createMetersPhysicsApi(index());

test("sweep reports the three flight outcomes with their certified safe prefix", () => {
  const api = physics();

  const hit = api.sweep(HEAD_ON);
  assert.equal(hit.status, "contact");
  assert.equal(hit.reason, "solid");
  assert.equal(hit.contact?.obstacleId, "building-a");
  assert.equal(hit.revision, "solids-rev-1");
  assert.ok(hit.lastSafeFraction >= 0 && hit.lastSafeFraction < 0.5,
    `head-on contact must be detected early, got ${hit.lastSafeFraction}`);
  assert.ok(hit.contact !== null && hit.contact.toi > 0 && hit.contact.toi < 1);

  const graze = api.sweep(GRAZE);
  assert.equal(graze.status, "contact");
  assert.equal(graze.contact?.obstacleId, "building-a");
  assert.ok(graze.lastSafeFraction > 0.5,
    `a corner graze must be detected late, got ${graze.lastSafeFraction}`);
  assert.ok(graze.lastSafeFraction > hit.lastSafeFraction);

  const miss = api.sweep(MISS);
  assert.equal(miss.status, "clear");
  assert.equal(miss.reason, "none");
  assert.equal(miss.contact, null);
  assert.equal(miss.lastSafeFraction, 1);
});

test("overlap uses the same solid set and reports an initial overlap", () => {
  const api = physics();
  const inside: PhysicsQueryV1 = { ...HEAD_ON, from: [120, 4, 0], to: [120, 4, 0] };
  const result = api.overlap(inside);
  assert.equal(result.status, "contact");
  assert.equal(result.reason, "initial-overlap");
  assert.equal(result.contact?.obstacleId, "building-a");

  const outside = api.overlap(MISS);
  assert.equal(outside.status, "clear");
  assert.equal(outside.contact, null);
  assert.equal(outside.lastSafeFraction, 1);
});

test("unresolved is never reported as clear", () => {
  const api = physics();
  const malformed = api.sweep({ ...HEAD_ON, from: [Number.NaN, 4, 0] });
  assert.equal(malformed.status, "unresolved");
  assert.equal(malformed.reason, "invalid-input");
  assert.notEqual(malformed.status, "clear");
  assert.equal(malformed.contact, null);
});

test("the metre query and the layout-unit query hit the same obstacle (C-10)", () => {
  const built = index();
  const api = createMetersPhysicsApi(built);
  const query = HEAD_ON;

  const metre = api.sweep(query);
  const unit = built.sweep(
    { x: m(query.from[0]), y: m(query.from[1]), z: m(query.from[2]), heading: query.heading, pitch: query.pitch, roll: query.roll },
    { x: m(query.to[0]), y: m(query.to[1]), z: m(query.to[2]), heading: query.heading, pitch: query.pitch, roll: query.roll },
    { halfLength: m(query.halfLength), halfWidth: m(query.halfWidth), halfHeight: m(query.halfHeight) },
  );

  assert.equal(metre.status, "contact");
  assert.equal(unit.status, "contact");
  assert.equal(metre.contact?.obstacleId, unit.contact?.obstacleId);
  assert.equal(metre.contact?.obstacleId, "building-a");

  // contact.point is the only member with a length: it converts, and it
  // converts to exactly the same double.
  assert.ok(metre.contact !== null && unit.contact !== null);
  const expected = unit.contact.point;
  assert.equal(Object.is(metre.contact.point[0], toMeters(expected.x)), true);
  assert.equal(Object.is(metre.contact.point[1], toMeters(expected.y)), true);
  assert.equal(Object.is(metre.contact.point[2], toMeters(expected.z)), true);

  // lastSafeFraction, toi and normal are unit-free and must survive the
  // conversion bit-for-bit.
  assert.equal(Object.is(metre.lastSafeFraction, unit.lastSafeFraction), true);
  assert.equal(Object.is(metre.contact.toi, unit.contact.toi), true);
  assert.equal(Object.is(metre.contact.normal[0], unit.contact.normal.x), true);
  assert.equal(Object.is(metre.contact.normal[1], unit.contact.normal.y), true);
  assert.equal(Object.is(metre.contact.normal[2], unit.contact.normal.z), true);
  assert.equal(metre.revision, unit.revision);
  assert.equal(metre.tests, unit.tests);
});

test("an unconverted metre query must not masquerade as a correct hit (C-10)", () => {
  const built = index();
  const api = createMetersPhysicsApi(built);
  const query = HEAD_ON;

  assert.equal(api.sweep(query).status, "contact");

  // The same metre numbers fed straight into the index as layout units must
  // miss: otherwise the unit contract would be untestable.
  const unconverted = built.sweep(
    { x: query.from[0], y: query.from[1], z: query.from[2], heading: query.heading, pitch: query.pitch, roll: query.roll },
    { x: query.to[0], y: query.to[1], z: query.to[2], heading: query.heading, pitch: query.pitch, roll: query.roll },
    { halfLength: query.halfLength, halfWidth: query.halfWidth, halfHeight: query.halfHeight },
  );
  assert.equal(unconverted.status, "clear");
  assert.equal(unconverted.contact, null);
});

test("an unavailable solid set is explicit, never an empty obstacle set (C-7)", () => {
  const broken = buildVersionedCollisionIndex("solids-rev-broken", [
    { id: "broken", role: "structure", kind: "prism", ring: [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 4 }], yMin: 10, yMax: 5 },
  ]);
  assert.equal(broken.status, "unresolved");
  if (broken.status !== "unresolved") throw new Error("unreachable");

  const unavailable = createUnavailablePhysicsApi("solids-rev-broken", broken.reason);
  const result: CollisionResultV1 = unavailable.sweep(HEAD_ON);
  assert.equal(result.status, "unresolved");
  assert.equal(result.reason, "invalid-input");
  assert.equal(result.revision, "solids-rev-broken");
  assert.equal(result.contact, null);
  assert.notEqual(result.status, "clear");

  const overlap = unavailable.overlap(HEAD_ON);
  assert.equal(overlap.status, "unresolved");
  assert.notEqual(overlap.status, "clear");

  const budget = createUnavailablePhysicsApi("solids-rev-budget", "budget");
  assert.equal(budget.sweep(HEAD_ON).reason, "budget");
});
