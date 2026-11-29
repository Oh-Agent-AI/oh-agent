import test from "node:test";
import assert from "node:assert/strict";
import { MotionClock, prepareMotionPath, sampleMotion } from "../src/engine/world/motion";
import { WorldBehaviorRuntime } from "../src/engine/world/behaviorRuntime";
import { WorldAnimationRuntime } from "../src/engine/world/animationRuntime";

test("world and game scopes can independently pause motion and animation", () => {
  const motion = { kind: "orbit" as const, centerMeters: { x: 0, y: 20, z: 0 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true };
  const behavior = new WorldBehaviorRuntime();
  const animations = new WorldAnimationRuntime();
  const totals = new Map([["city", 0], ["game", 0]]);
  for (const scope of ["city", "game"]) {
    behavior.attach(scope, "entity", motion);
    animations.attach(scope, "entity", { id: "spin", version: "1", enabled: true },
      new Map([["spin/1", (delta: number) => totals.set(scope, totals.get(scope)! + delta)]]));
  }
  const cityStart = behavior.tickScope("city", 0, false).get("entity");
  behavior.tickScope("city", 5, true);
  animations.tickScope("city", 5, true);
  behavior.tickScope("game", 5, false);
  animations.tickScope("game", 5, false);
  assert.deepEqual(behavior.tickScope("city", 0, false).get("entity"), cityStart);
  assert.notDeepEqual(behavior.tickScope("game", 0, false).get("entity"), cityStart);
  assert.deepEqual([...totals.values()], [0, 5]);
  behavior.tickScope("city", 1, false);
  animations.tickScope("city", 1, false);
  assert.equal(totals.get("city"), 1);
  behavior.disposeScope("city");
  animations.disposeScope("city");
  assert.throws(() => behavior.tickScope("city", 1, false), /behavior_scope_not_found/);
  assert.throws(() => animations.tickScope("city", 1, false), /animation_scope_not_found/);
  assert.equal(behavior.tickScope("game", 0, false).size, 1);
});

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

test("behavior scopes retain phase on speed edits and release independently", async () => {
  const { WorldBehaviorRuntime } = await import("../src/engine/world/behaviorRuntime");
  const runtime = new WorldBehaviorRuntime();
  const motion = { kind: "orbit" as const, centerMeters: { x: 0, y: 20, z: 0 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0, orientToPath: true };
  runtime.attach("city-a", "plane", motion);
  runtime.attach("city-b", "plane", motion);
  const before = runtime.tick(1, false).get("city-a")!.get("plane");
  runtime.update("city-a", "plane", { ...motion, speedMetersPerSecond: 10 });
  assert.deepEqual(runtime.tick(0, false).get("city-a")!.get("plane"), before);
  const paused = runtime.tick(5, true);
  assert.deepEqual(paused.get("city-a")!.get("plane"), before);
  const after = runtime.tick(1, false);
  assert.notDeepEqual(after.get("city-a")!.get("plane"), after.get("city-b")!.get("plane"));
  const prior = runtime.tick(0, false);
  assert.throws(() => runtime.tick(Number.MAX_VALUE, false), /motion_clock_invalid/);
  assert.deepEqual(runtime.tick(0, false), prior);
  runtime.disposeScope("city-a");
  assert.equal(runtime.tick(0, false).has("city-a"), false);
  assert.ok(runtime.tick(0, false).get("city-b")!.has("plane"));
  runtime.detach("city-b", "plane");
  assert.equal(runtime.tick(0, false).size, 0);
});

test("reset returns one entity to persisted phase without changing neighboring scopes", () => {
  const runtime = new WorldBehaviorRuntime();
  const motion = { kind: "orbit" as const, centerMeters: { x: 0, y: 20, z: 0 }, radiusMeters: 10,
    speedMetersPerSecond: 5, phaseRadians: 0.7, orientToPath: true };
  runtime.attach("city-a", "one", motion);
  runtime.attach("city-a", "two", motion);
  runtime.attach("city-b", "one", motion);
  const initial = runtime.tick(0, false).get("city-a")!.get("one");
  runtime.tick(3, false);
  const before = runtime.tick(0, false);
  runtime.reset("city-a", "one");
  const after = runtime.tick(0, true);
  assert.deepEqual(after.get("city-a")!.get("one"), initial);
  assert.deepEqual(after.get("city-a")!.get("two"), before.get("city-a")!.get("two"));
  assert.deepEqual(after.get("city-b")!.get("one"), before.get("city-b")!.get("one"));
  assert.throws(() => runtime.reset("city-b", "missing"), /behavior_not_found/);
  runtime.disposeScope("city-a");
  runtime.attach("city-a", "one", motion);
  assert.deepEqual(runtime.tickScope("city-a", 0, true).get("one"), initial);
});


test("equivalent reordered geometry preserves phase on update", async () => {
  const { WorldBehaviorRuntime } = await import("../src/engine/world/behaviorRuntime");
  const runtime = new WorldBehaviorRuntime();
  const motion = { kind: "orbit" as const, centerMeters: { x: 1, y: 2, z: 3 }, radiusMeters: 20,
    speedMetersPerSecond: 1, phaseRadians: 0, orientToPath: true };
  runtime.attach("city", "entity", motion);
  const sample = runtime.tick(3, false).get("city")!.get("entity");
  runtime.update("city", "entity", { ...motion, centerMeters: { z: 3, x: 1, y: 2 } });
  assert.deepEqual(runtime.tick(0, false).get("city")!.get("entity"), sample);
});

test("small forward distances do not disappear in modular arithmetic", () => {
  const motion = { kind: "orbit" as const, centerMeters: { x: 0, y: 0, z: 0 }, radiusMeters: 100000,
    speedMetersPerSecond: 1, phaseRadians: 0, orientToPath: true };
  assert.ok(sampleMotion(motion, 1e-12).positionMeters.z > 0);
});

test("applies metre positions and maps each asset forward axis to the sampled tangent", async () => {
  const { Group, Vector3 } = await import("three");
  const { m } = await import("../src/engine/worldScale");
  const { applyMotionSample } = await import("../src/engine/world/applyMotionSample");
  const sample = { positionMeters: { x: 12, y: 40, z: -8 }, tangent: { x: 0, y: 0.6, z: 0.8 } };
  for (const [axis, forward] of [["+X", new Vector3(1, 0, 0)], ["-Z", new Vector3(0, 0, -1)]] as const) {
    const target = new Group();
    applyMotionSample(target, sample, true, axis);
    assert.deepEqual(target.position.toArray(), [m(12), m(40), m(-8)]);
    assert.ok(forward.applyQuaternion(target.quaternion).distanceTo(new Vector3(0, 0.6, 0.8)) < 1e-10);
    const rotation = target.quaternion.clone();
    applyMotionSample(target, { ...sample, tangent: { x: 1, y: 0, z: 0 } }, false, axis);
    assert.ok(target.quaternion.equals(rotation));
  }
});

test("world animations use scoped bindings, pause, and replace atomically", async () => {
  const { WorldAnimationRuntime } = await import("../src/engine/world/animationRuntime");
  const runtime = new WorldAnimationRuntime();
  const stepsA: number[] = [];
  const stepsB: number[] = [];
  const bindingA = new Map([["propeller/1", (dt: number) => stepsA.push(dt)]]);
  const bindingB = new Map([["propeller/1", (dt: number) => stepsB.push(dt)]]);
  const spec = { id: "propeller", version: "1", enabled: true };
  runtime.attach("city-a", "plane", spec, bindingA);
  runtime.attach("city-b", "plane", spec, bindingB);
  runtime.tick(0.5, false);
  runtime.tick(10, true);
  assert.deepEqual(stepsA, [0.5]);
  assert.deepEqual(stepsB, [0.5]);
  assert.throws(() => runtime.update("city-a", "plane", { ...spec, version: "2" }, bindingA), /animation_binding_unavailable/);
  runtime.update("city-b", "plane", { ...spec, enabled: false }, bindingB);
  runtime.tick(0.25, false);
  assert.deepEqual(stepsA, [0.5, 0.25]);
  assert.deepEqual(stepsB, [0.5]);
  runtime.disposeScope("city-a");
  runtime.update("city-b", "plane", spec, bindingB);
  runtime.tick(0.75, false);
  assert.deepEqual(stepsA, [0.5, 0.25]);
  assert.deepEqual(stepsB, [0.5, 0.75]);
  runtime.detach("city-b", "plane");
  runtime.tick(1, false);
  assert.deepEqual(stepsB, [0.5, 0.75]);
  assert.throws(() => runtime.tick(NaN, false), /animation_clock_invalid/);
});

test("independent official models animate without a Flight Game run", async () => {
  const { installCanvasShim } = await import("../../../../scripts/city-kit/scene-hash.mjs");
  installCanvasShim();
  const { createSceneFactoryModel } = await import("../src/engine/assets/sceneAssetFactories");
  const { OFFICIAL_ASSET_FACTORIES_V1 } = await import("@oh-agent/city-sdk");
  const { WorldAnimationRuntime } = await import("../src/engine/world/animationRuntime");
  const descriptor = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;
  const ref = { kind: "factory" as const, id: descriptor.id, version: descriptor.version, digest: descriptor.digest, params: {} };
  const first = createSceneFactoryModel(ref);
  const second = createSceneFactoryModel(ref);
  assert.ok(first.ok && second.ok);
  const runtime = new WorldAnimationRuntime();
  runtime.attach("city", "first", { id: "propeller", version: "1", enabled: true }, first.value.animations);
  runtime.attach("city", "second", { id: "propeller", version: "1", enabled: false }, second.value.animations);
  const propellerA = first.value.root.children[8]!;
  const propellerB = second.value.root.children[8]!;
  runtime.tick(0.5, false);
  assert.notEqual(propellerA.rotation.x, 0);
  assert.equal(propellerB.rotation.x, 0);
  runtime.disposeScope("city");
  first.value.dispose();
  second.value.dispose();
});
