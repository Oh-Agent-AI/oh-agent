import test from "node:test";
import assert from "node:assert/strict";
import { ContinuousDrivingEnvironment } from "../src/driving/ContinuousDrivingEnvironment.ts";
import { DrivingKernel, validDrivingState } from "../src/driving/DrivingKernel.ts";
import { DRIVING_PARAMS, initialDrivingState, stepDriving, type DrivingEnvironment, type DrivingMoveResult } from "../src/DrivingSimulation.ts";
import { CAR_DIMENSIONS } from "../src/carDimensions.ts";
import { DRIVING_FOOTPRINT } from "../src/driving/vehicleFootprint.ts";
import { footprintSupport } from "../src/driving/surfaceFootprint.ts";
import { combineCameraClearance, createCameraCollisionQuery } from "../src/driving/cameraCollisionQuery.ts";
import { SurfaceWorldValidator } from "../src/driving/SurfaceDrivingWorld.ts";
import { boxSolidFromCorners, buildCollisionIndex, buildSurfaceIndex, buildSurfaceRegions, type CameraClearanceResult, type CompiledCitySurface } from "@oh-agent/city-game-sdk/surface";

/** 端口/预算 fail-closed 契约（与 GR-04 相互独立）：注入的 port 与预算/身份拒绝
 * 必须保持原实现的拒绝词表与抛错边界，迁移不得放宽。 */

function roadSnapshot(): CompiledCitySurface {
  const vertices = new Float32Array([-40, 0, -40, 120, 0, -40, 120, 0, 40, -40, 0, 40]);
  const ring = [{ x: -40, z: -40 }, { x: 120, z: -40 }, { x: 120, z: 40 }, { x: -40, z: 40 }];
  return {
    revision: "ports-road", geometryVersion: 5,
    patches: [{ id: "road", kind: "carriageway", layerId: "ground", source: { kind: "road-edge", id: "road" }, vertices, indices: new Uint32Array([0, 2, 1, 0, 3, 2]), boundaryLoops: [{ hole: false, vertices: ring, segments: ring.map(() => "closed" as const) }] }],
    portals: [], renderBatches: [], report: { candidateLength: 200, geometricallyEligibleLength: 0, issues: [] },
  };
}

function readyWorld() {
  const snapshot = roadSnapshot();
  const regions = buildSurfaceRegions(snapshot, buildSurfaceIndex(snapshot));
  if (regions.status !== "ready") throw new Error("fixture regions not ready");
  return regions;
}

test("surface regions compile from the SDK single source and classify drivability", () => {
  const regions = readyWorld();
  const regionId = regions.regions[0].id;
  const support = footprintSupport(regions, { x: 0, z: 0, heading: 0 }, regionId);
  assert.ok(support.ok, JSON.stringify(support));
  // Off-road probes (beyond the patch) find no support.
  const offRoad = footprintSupport(regions, { x: 500, z: 0, heading: 0 }, regionId);
  assert.equal(offRoad.ok, false);
});

test("continuous world binding rejects stale revision, bad dimensions and invalid policy", () => {
  const regions = readyWorld();
  const dims = { halfLength: DRIVING_FOOTPRINT.halfLength, halfWidth: DRIVING_FOOTPRINT.halfWidth, halfHeight: CAR_DIMENSIONS.height / 2 };
  const solids = buildCollisionIndex([boxSolidFromCorners("wall", "structure", [
    { x: 24, y: 0, z: -3 }, { x: 24, y: 0, z: 1 }, { x: 24, y: 2, z: -3 }, { x: 24, y: 2, z: 1 },
    { x: 26, y: 0, z: -3 }, { x: 26, y: 0, z: 1 }, { x: 26, y: 2, z: -3 }, { x: 26, y: 2, z: 1 },
  ])]).solids();
  const binding = {
    surfaceRevision: regions.revision, worldRevision: "ports", solidRevision: "ports",
    solids, dimensions: dims, centerHeight: CAR_DIMENSIONS.height / 2, isCurrent: () => true,
  };
  assert.throws(() => new ContinuousDrivingEnvironment(regions, { ...binding, solidRevision: "wrong" }), /invalid-continuous-world/);
  assert.throws(() => new ContinuousDrivingEnvironment(regions, { ...binding, dimensions: { ...dims, halfHeight: 0 } }), /invalid-continuous-world/);
  assert.throws(() => new ContinuousDrivingEnvironment(regions, { ...binding, centerHeight: -1 }), /invalid-continuous-world/);
  assert.throws(() => new ContinuousDrivingEnvironment(regions, binding, undefined, undefined, {}, { mountablePolicy: "yolo" as never }), /invalid-continuous-policy/);
  assert.throws(() => new ContinuousDrivingEnvironment(regions, binding, undefined, undefined, {}, { mountablePolicy: "gameplay", boundarySlide: 1 as never }), /invalid-continuous-policy/);
  // A lease revoked mid-run degrades to a resolved stop, not a stale-free success.
  const staleBinding = { ...binding, isCurrent: () => false };
  const stale = new ContinuousDrivingEnvironment(regions, staleBinding);
  const support = footprintSupport(regions, { x: 0, z: 0, heading: 0 }, regions.regions[0].id);
  if (!support.ok) throw new Error("fixture spawn unsupported");
  const start = { ...initialDrivingState(0, 0, 0, regions.regions[0].id), y: support.y, pitch: support.pitch, roll: support.roll };
  const moved = stale.move(start, { x: 4, z: 0, heading: 0, travelBudget: 1 });
  assert.equal(moved.blocked, true);
  assert.equal(moved.reason, "stale-world");
  assert.equal(moved.queryStatus, "unresolved");
});

test("kernel step rejects invalid states and impossible position jumps", () => {
  const world: DrivingEnvironment = { move: (previous, desired): DrivingMoveResult => ({ ...desired, y: previous.y, pitch: 0, roll: 0, surfaceId: previous.surfaceId, blocked: false }) };
  const kernel = new DrivingKernel(world, { baseSnapshotHash: "ports", vehicleConfigHash: "ports-car", kernelBuildId: "ports-kernel", physicsVersion: 3, collisionVersion: 4, queryVersion: 5 });
  assert.throws(() => kernel.step({ ...initialDrivingState(), speed: Number.NaN }, { forward: false, backward: false, left: false, right: false }), /invalid-driving-state/);
  const teleport = new DrivingKernel({ move: (previous, desired): DrivingMoveResult => ({ ...desired, x: previous.x + 50, y: previous.y, pitch: 0, roll: 0, surfaceId: previous.surfaceId, blocked: false }) },
    { baseSnapshotHash: "ports", vehicleConfigHash: "ports-car", kernelBuildId: "ports-kernel", physicsVersion: 3, collisionVersion: 4, queryVersion: 5 });
  assert.throws(() => teleport.step(initialDrivingState(), { forward: true, backward: false, left: false, right: false }), /unexpected-position-jump/);
  assert.equal(validDrivingState(initialDrivingState()), true);
});

test("surface validator independently re-fits the support and rejects forged states", () => {
  const regions = readyWorld();
  const regionId = regions.regions[0].id;
  const support = footprintSupport(regions, { x: 0, z: 0, heading: 0 }, regionId);
  if (!support.ok) throw new Error("fixture spawn unsupported");
  const environment = new ContinuousDrivingEnvironment(regions, {
    surfaceRevision: regions.revision, worldRevision: "ports", solidRevision: "ports",
    solids: [], dimensions: { halfLength: DRIVING_FOOTPRINT.halfLength, halfWidth: DRIVING_FOOTPRINT.halfWidth, halfHeight: CAR_DIMENSIONS.height / 2 },
    centerHeight: CAR_DIMENSIONS.height / 2, isCurrent: () => true,
  });
  const start = { ...initialDrivingState(0, 0, 0, regionId), y: support.y, pitch: support.pitch, roll: support.roll };
  const validator = new SurfaceWorldValidator(regions, (s: { x: number }) => s.x);
  const moved = { ...start, x: 0.05 };
  const movedStep = { state: moved, motion: { blocked: false, reason: null } };
  assert.equal(validator.validate(start, movedStep), "valid");
  // A forged y (floating above the road) must not pass the independent fit.
  const forged = { ...moved, y: moved.y + 0.5 };
  const forgedStep = { state: forged, motion: { blocked: false, reason: null } };
  assert.notEqual(validator.validate(start, forgedStep), "valid");
});

test("camera clearance query enforces budgets and conjunction policy", () => {
  const collision = buildCollisionIndex([boxSolidFromCorners("wall", "structure", [
    { x: 8, y: 0, z: -6 }, { x: 8, y: 0, z: 6 }, { x: 8, y: 3, z: -6 }, { x: 8, y: 3, z: 6 },
    { x: 9, y: 0, z: -6 }, { x: 9, y: 0, z: 6 }, { x: 9, y: 3, z: -6 }, { x: 9, y: 3, z: 6 },
  ])]);
  const sweep = createCameraCollisionQuery(collision, "disabled");
  assert.throws(() => createCameraCollisionQuery(collision, "teleport" as never), /invalid-camera-mountable-policy/);
  const bad: CameraClearanceResult = sweep({ x: Number.NaN, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 1);
  assert.equal(bad.status, "unresolved");
  const negativeRadius: CameraClearanceResult = sweep({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, -1);
  assert.equal(negativeRadius.status, "unresolved");
  const clear = sweep({ x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 }, 0.3);
  assert.equal(clear.status, "clear");
  const blocked = sweep({ x: 6, y: 1, z: 0 }, { x: 12, y: 1, z: 0 }, 0.3);
  assert.equal(blocked.status, "blocked");
  if (blocked.status === "blocked") assert.ok(blocked.safeFraction >= 0 && blocked.safeFraction < 1);
  // Multi-source conjunction: any unresolved source is fail-closed, blocked narrows to the minimum.
  assert.equal(combineCameraClearance([{ status: "clear" }, { status: "unresolved" }]).status, "unresolved");
  const both = combineCameraClearance([{ status: "blocked", safeFraction: 0.4 }, { status: "blocked", safeFraction: 0.7 } as CameraClearanceResult]);
  assert.equal(both.status, "blocked");
  if (both.status === "blocked") assert.equal(both.safeFraction, 0.4);
  assert.equal(combineCameraClearance([{ status: "clear" }, { status: "clear" }]).status, "clear");
});

test("physics keeps its public parameter identities", () => {
  assert.equal(DRIVING_PARAMS.maxForward, 13);
  assert.equal(DRIVING_PARAMS.wheelbase, CAR_DIMENSIONS.wheelbase);
  assert.equal(DRIVING_PARAMS.steeringReturnResponse, 1.33);
  const state = stepDriving(initialDrivingState(0, 0, 0, "pad"), { forward: true, backward: false, left: false, right: false },
    { move: (previous, desired): DrivingMoveResult => ({ ...desired, y: previous.y, pitch: 0, roll: 0, surfaceId: previous.surfaceId, blocked: false }) });
  assert.ok(state.speed > 0 && state.speed <= DRIVING_PARAMS.maxForward);
  assert.equal(state.surfaceId, "pad");
});
