import test from "node:test";
import assert from "node:assert/strict";
import { diagnoseMotionClearance, type ClearanceSnapshot } from "../src/engine/world/clearance";

const motion = { kind: "orbit" as const, centerMeters: { x: 0, y: 20, z: 0 }, radiusMeters: 10,
  speedMetersPerSecond: 1, phaseRadians: 0, orientToPath: true };
const options = { motion, startMeters: 0, endMeters: 10, spacingMeters: 5, maxSamples: 3,
  assetRadiusMeters: 2, minClearanceMeters: 3 };
const snapshot = (distanceMeters: number): ClearanceSnapshot => ({ revision: "city-1", isCurrent: () => true,
  distanceToSolid: () => ({ status: "resolved", distanceMeters }) });

test("clearance uses the asset envelope and reports sampled clearance as approximate", () => {
  assert.deepEqual(diagnoseMotionClearance({ ...options, snapshot: snapshot(5) }),
    { status: "approximate-clear", revision: "city-1", samplesChecked: 3 });
  assert.deepEqual(diagnoseMotionClearance({ ...options, snapshot: snapshot(4.9) }),
    { status: "blocked", revision: "city-1", samplesChecked: 1, reason: "clearance", blockedAtMeters: 0 });
});

test("missing, invalid, stale and budget-limited evidence cannot pass", () => {
  assert.equal(diagnoseMotionClearance({ ...options, maxSamples: 2, snapshot: snapshot(20) }).reason, "budget");
  assert.equal(diagnoseMotionClearance({ ...options, snapshot: snapshot(NaN) }).reason, "unresolved");
  assert.equal(diagnoseMotionClearance({ ...options, snapshot: { ...snapshot(20), distanceToSolid: () => ({ status: "unresolved" }) } }).status, "inconclusive");
  let current = true;
  const stale = { ...snapshot(20), isCurrent: () => current, distanceToSolid: () => { current = false; return { status: "resolved" as const, distanceMeters: 20 }; } };
  assert.equal(diagnoseMotionClearance({ ...options, snapshot: stale }).reason, "stale");
  assert.equal(diagnoseMotionClearance({ ...options, spacingMeters: 0, snapshot: snapshot(20) }).reason, "invalid-query");
});
