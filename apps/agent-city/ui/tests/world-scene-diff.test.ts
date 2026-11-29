import test from "node:test";
import assert from "node:assert/strict";
import type { SceneDraftV2, SceneModelObjectV2, SceneObjectV2, ScenePathV1 } from "@oh-agent/city-sdk";
import { normalizeWorldScene, prepareWorldScene } from "../src/engine/world/sceneDefinition";
import { diffWorldScenes } from "../src/engine/world/sceneDiff";

const BI_PLANE = "official.aircraft.biplane";
const BI_PLANE_VERSION = "1.0.0";
const BI_PLANE_DIGEST = "sha256:aae0e23bb056e111e543970e68bbdf24d94c8e246ccb66f9c0766ec8cf5f6342";

const transform = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => ({
  positionMeters: { x, y, z }, rotationRadians: { x: rx, y: ry, z: rz }, scale: { x: sx, y: sy, z: sz },
});

function factoryPlane(id: string, color = "#c8452c", radiusMeters = 1, position = 0): SceneModelObjectV2 {
  return {
    id, kind: "model",
    asset: { kind: "factory", id: BI_PLANE, version: BI_PLANE_VERSION, digest: BI_PLANE_DIGEST,
      params: { color, radiusMeters } },
    transform: transform(position, 20, -position),
  };
}

function modelGate(id: string, digest: string): SceneModelObjectV2 {
  return {
    id, kind: "model",
    asset: { kind: "model", ref: {
      package: { kind: "city-world", id: "desert", version: "1", digest: "sha256:package" },
      assetId: "gate", digest,
    } },
    transform: transform(),
  };
}

function scene(objects: readonly SceneObjectV2[], paths: readonly ScenePathV1[] = []): SceneDraftV2 {
  return { schemaVersion: 2, objects, paths };
}

function route(id = "route", x = 0, closed = true): ScenePathV1 {
  return { id, interpolation: "polyline", closed, pointsMeters: [
    { x, y: 10, z: 0 }, { x: x + 10, y: 10, z: 0 }, { x: x + 10, y: 10, z: 10 },
  ] };
}

function followPlane(id: string, pathId: string, speed = 5): SceneModelObjectV2 {
  return {
    ...factoryPlane(id), components: { motion: {
      kind: "path-follow", pathId, speedMetersPerSecond: speed, loop: true, orientToPath: true, phase01: 0,
    } },
  };
}

test("a 1000-entity snapshot changes exactly one appearance and touches no other entity", () => {
  const before = Array.from({ length: 1000 }, (_, index) =>
    factoryPlane(`plane-${String(index).padStart(4, "0")}`, "#c8452c", 1, index));
  const after = before.map((object, index) => index === 500
    ? { ...object, asset: { ...object.asset, params: { color: "#ffffff", radiusMeters: 1 } } } as SceneModelObjectV2
    : object);
  const plan = diffWorldScenes(normalizeWorldScene(scene(before)), normalizeWorldScene(scene(after)));
  assert.deepEqual(plan.summary, {
    added: 0, removed: 0, replacedAssets: 0, transforms: 0, appearances: 1, behaviors: 0, unchanged: 999,
  });
  assert.deepEqual(plan.changedEntityIds, ["plane-0500"]);
  assert.equal(plan.ops.length, 1);
  assert.equal(plan.ops[0]!.kind, "appearance");
  assert.equal(plan.ops[0]!.id, "plane-0500");
  assert.deepEqual(plan.changedPathIds, []);
});

test("object and path array order is semantically equivalent; field order and factory defaults do not diff", () => {
  const path = route();
  const first = scene([factoryPlane("a"), followPlane("b", "route")], [path]);
  const reordered = scene([followPlane("b", "route"), factoryPlane("a")], [path]);
  const left = normalizeWorldScene(first);
  const right = normalizeWorldScene(reordered);
  assert.equal(left.renderSignature, right.renderSignature);
  assert.deepEqual(diffWorldScenes(left, right).ops, []);

  // `{}` must resolve to the catalog defaults before hashing; otherwise a UI that omits
  // a default value would look like a colour change on every reconcile.
  const implicit = normalizeWorldScene(scene([{
    ...factoryPlane("a"), asset: { kind: "factory", id: BI_PLANE, version: BI_PLANE_VERSION,
      digest: BI_PLANE_DIGEST, params: {} },
  }]));
  const explicit = normalizeWorldScene(scene([factoryPlane("a", "#c8452c", 1)]));
  assert.deepEqual(diffWorldScenes(implicit, explicit).ops, []);
});

test("authored transform changes produce a transform op without reloading the asset or resetting behavior", () => {
  const before = normalizeWorldScene(scene([factoryPlane("plane", "#c8452c", 1, 10)]));
  const after = normalizeWorldScene(scene([factoryPlane("plane", "#c8452c", 1, 11)]));
  const plan = diffWorldScenes(before, after);
  assert.deepEqual(plan.ops.map(op => op.kind), ["transform"]);
  assert.equal(plan.summary.transforms, 1);
  assert.equal(plan.summary.appearances, 0);
  assert.equal(plan.summary.behaviors, 0);
});

test("a path geometry edit invalidates every dependent entity even when its own authored fields are unchanged", () => {
  const before = normalizeWorldScene(scene([followPlane("a", "route"), followPlane("b", "route"), factoryPlane("c")], [route()]));
  const after = normalizeWorldScene(scene([followPlane("a", "route"), followPlane("b", "route"), factoryPlane("c")], [route("route", 1)]));
  const plan = diffWorldScenes(before, after);
  assert.deepEqual(plan.changedPathIds, ["route"]);
  assert.deepEqual(plan.dependentEntityIds, ["a", "b"]);
  assert.deepEqual(plan.ops.map(op => `${op.kind}:${op.id}`), ["behavior:a", "behavior:b"]);
  for (const op of plan.ops) assert.equal(op.kind === "behavior" ? op.reason : null, "dependencies");
  assert.equal(plan.summary.behaviors, 2);
  assert.equal(plan.summary.unchanged, 1);
});

test("add / remove / replace asset / transform are ordered by phase and stable id", () => {
  const before = normalizeWorldScene(scene([factoryPlane("b"), modelGate("c", `sha256:${"a".repeat(64)}`), factoryPlane("a")]));
  const after = normalizeWorldScene(scene([
    factoryPlane("b", "#c8452c", 1, 3),
    modelGate("c", `sha256:${"b".repeat(64)}`),
    modelGate("d", `sha256:${"c".repeat(64)}`),
  ]));
  const plan = diffWorldScenes(before, after);
  assert.deepEqual(plan.ops.map(op => `${op.kind}:${op.id}`),
    ["remove:a", "add:d", "replaceAsset:c", "transform:b"]);
  assert.deepEqual(plan.summary, {
    added: 1, removed: 1, replacedAssets: 1, transforms: 1, appearances: 0, behaviors: 0, unchanged: 0,
  });
});

test("shuffled but semantically identical scenes produce byte-identical plans", () => {
  const objects = Array.from({ length: 40 }, (_, index) => factoryPlane(`plane-${index}`, index % 2 ? "#ffffff" : "#c8452c"));
  const previous = normalizeWorldScene(scene(objects));
  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x1_0000_0000;
  let expected: unknown = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const shuffled = [...objects].sort(() => (random() < 0.5 ? -1 : 1));
    const changed = shuffled.map(object => object.id === "plane-17" ? factoryPlane("plane-17", "#00ff00") : object);
    const plan = diffWorldScenes(previous, normalizeWorldScene(scene(changed)));
    const shape = { summary: plan.summary, ops: plan.ops.map(op => `${op.kind}:${op.id}`) };
    if (expected === null) expected = shape;
    else assert.deepEqual(shape, expected);
  }
});

test("scene digest / signature are deterministic across repeated normalization", () => {
  const definition = scene([factoryPlane("a"), followPlane("b", "route")], [route()]);
  const left = normalizeWorldScene(definition);
  const right = normalizeWorldScene(definition);
  assert.equal(left.sceneDigest, right.sceneDigest);
  assert.equal(left.renderSignature, right.renderSignature);
  assert.equal(left.entities.get("a")!.signatures.asset, right.entities.get("a")!.signatures.asset);
});

test("prepareWorldScene rejects invalid structure and unresolvable factory bindings", () => {
  assert.equal(prepareWorldScene({ schemaVersion: 2, objects: [{ id: "x", kind: "model" }], paths: [] }).ok, false);
  const broken = { schemaVersion: 2, objects: [{
    id: "a", kind: "model",
    asset: { kind: "factory", id: BI_PLANE, version: BI_PLANE_VERSION, digest: `sha256:${"0".repeat(64)}`, params: {} },
    transform: transform(),
  }], paths: [] };
  const rejected = prepareWorldScene(broken);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.diagnostics[0]!.code, "scene_v2_factory_unavailable");
  const accepted = prepareWorldScene(scene([factoryPlane("a")]));
  assert.equal(accepted.ok, true);
  assert.equal(accepted.ok && accepted.value.entities.size, 1);
});

test("removing a path-dependent entity is a remove, not a dependency update", () => {
  const before = normalizeWorldScene(scene([followPlane("a", "route")], [route()]));
  const after = normalizeWorldScene(scene([], [route()]));
  const plan = diffWorldScenes(before, after);
  assert.deepEqual(plan.ops.map(op => `${op.kind}:${op.id}`), ["remove:a"]);
  assert.equal(plan.summary.removed, 1);
});
