import test from "node:test";
import assert from "node:assert/strict";
import { MotionClock, prepareMotionPath, sampleMotion } from "../src/engine/world/motion";

test("orbit follows metres, with pause and speed changes preserving phase", () => {
  const motion = { kind: "orbit" as const, centerMeters: { x: 2, y: 30, z: 4 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true };
  const clock = new MotionClock();
  assert.deepEqual(sampleMotion(motion, clock.travelMeters).positionMeters, { x: 12, y: 30, z: 4 });
  clock.advance(1, 5, false);
  const before = sampleMotion(motion, clock.travelMeters);
  clock.advance(20, 5, true);
  assert.deepEqual(sampleMotion(motion, clock.travelMeters), before);
  clock.advance(1, 10, false);
  const after = sampleMotion(motion, clock.travelMeters);
  assert.ok(Math.abs(after.positionMeters.x - (2 + 10 * Math.cos(1.5))) < 1e-10);
  assert.throws(() => clock.advance(-1, 5, false), /motion_clock_invalid/);
  assert.throws(() => clock.advance(Number.MAX_VALUE, Number.MAX_VALUE, false), /motion_clock_invalid/);
  assert.equal(clock.travelMeters, 15);
});

test("polyline uses arc length, interpolates altitude and clamps or loops", () => {
  const path = prepareMotionPath({ id: "route", interpolation: "polyline", closed: true,
    pointsMeters: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 }, { x: 3, y: 4, z: 10 }] });
  const motion = { kind: "path-follow" as const, pathId: "route", speedMetersPerSecond: 1, loop: true, orientToPath: true, phase01: 0 };
  assert.deepEqual(sampleMotion(motion, 2.5, path), { positionMeters: { x: 1.5, y: 2, z: 0 }, tangent: { x: 0.6, y: 0.8, z: 0 } });
  assert.deepEqual(sampleMotion(motion, path.lengthMeters, path), sampleMotion(motion, 0, path));
  assert.throws(() => sampleMotion({ ...motion, pathId: "other" }, 0, path), /motion_path_unavailable/);
});

test("spline motion uses the same arc length table at different time steps", () => {
  const path = prepareMotionPath({ id: "curved", interpolation: "spline", closed: false,
    pointsMeters: [{ x: 0, y: 0, z: 0 }, { x: 20, y: 4, z: 0 }, { x: 30, y: 5, z: 20 }] });
  const motion = { kind: "path-follow" as const, pathId: "curved", speedMetersPerSecond: 4, loop: false, orientToPath: true, phase01: 0 };
  const one = new MotionClock();
  const many = new MotionClock();
  one.advance(2, 4, false);
  for (let i = 0; i < 20; i++) many.advance(0.1, 4, false);
  const a = sampleMotion(motion, one.travelMeters, path).positionMeters;
  const b = sampleMotion(motion, many.travelMeters, path).positionMeters;
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-9);
  const end = sampleMotion(motion, path.lengthMeters + 100, path).positionMeters;
  assert.ok(Math.hypot(end.x - 30, end.y - 5, end.z - 20) < 1e-9);
});
