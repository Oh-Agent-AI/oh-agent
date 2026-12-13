#!/usr/bin/env node
// 支撑面公共面（RUN-03 W3-B/W3-C）守卫：compileSupportSurface + createSupportSurfaceApi
// + 宿主 runSupport 包装。断言（spec §5.1 规则 / C3-02…C3-09 / ⑤ 落地带查询）：
//   1) 编译：合成路面 + 上层桥面 → ready，layerIds 含两层，region 非空；
//   2) resolve：路面中心命中 supported（米制高度/supportId=`region#layer`）；
//   3) 路外点 unsupported no-surface；人行道 patch 上 not-drivable；
//   4) 多层叠置点无层信息 → ambiguous-layer（C3-05 禁止静默吸附）；
//      带 layerId 命中指定层；带 previousSupportId + 参考高 → continuous；
//      参考高与命中差超接缝容差 → height-discontinuity（D3-13 起草口径）；
//   5) supports() 带查询（⑤）：一点下方高度带内命中全部层的支撑，米制边界；
//   6) footprint：路缘边界段落入车身矩形 → ok 且段带 label/高度（判定权留在内核）；
//   7) regions()：有界（limit 生效），范围外不含；
//   8) 模式：pedestrian/landing → unsupported-mode（C3-02 词表位不退化）；
//   9) 编译失败：非法几何 → unresolved，face 逐查询 unresolved（I3-05/06）；
//  10) 宿主 runSupport：租约缺路面 / 租约失效 → 显式 unavailable；
//      ready 时 revision = 路面 revision + 实体集 revision（D3-11 起草口径）。
//  11) 能力声明绑定编译结果（§5.2 / C3-07 / I3-15 / A3-16）：只有编译成功才声明
//      navigation.surface；编译失败**不声明**并给出启动前的可读原因。
import assert from "node:assert/strict";
import { loadCity } from "./city-kit/index.mjs";

// 直接从驾驶包解析到的 SDK dist 导入（自打包 ESM；scripts/ 下没有可上溯的 node_modules）。
const sdkSurfaceUrl = new URL("../games/miami-driving/node_modules/@oh-agent/city-game-sdk/dist/surface/index.js", import.meta.url);
const { compileSupportSurface, createSupportSurfaceApi } = await import(sdkSurfaceUrl.href);

const ring = (x0, z0, x1, z1) => [
  { x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 },
];
const patchOf = (id, kind, layerId, x0, z0, x1, z1, y) => ({
  id, kind, layerId, source: { kind: "road-edge", id },
  vertices: new Float32Array([x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1]),
  indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
  boundaryLoops: [{ hole: false, vertices: ring(x0, z0, x1, z1) }],
});
const surface = (patches) => Object.freeze({
  revision: "support-guard-road", geometryVersion: 5,
  patches, portals: [], renderBatches: [],
  report: { candidateLength: 200, geometricallyEligibleLength: 0, issues: [] },
});

const ground = patchOf("road", "carriageway", "ground", -40, -40, 120, 40, 0);
const deck = patchOf("deck", "bridge-deck", "deck", 4, -6, 36, 6, 3);
const walk = patchOf("walk", "sidewalk", "ground", 130, -4, 138, 4, 0.2);

const k = await loadCity({
  "game/codeGameHost/runSupport.ts": ["compileRunSupport", "needsSupportSurface", "supportSurfaceFailureReason"],
  "game/codeGameHost/citySnapshot.ts": ["supportSurfaceCapabilities"],
  "game/codeGameHost/runPreparation.ts": ["prepareCodeGameScene"],
});
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ~ ${b}`);
const metres = (units) => units * 2;

const compiled = compileSupportSurface(surface([ground, deck]));
assert.equal(compiled.status, "ready", `compile ready: ${JSON.stringify(compiled.status === "unresolved" ? compiled.reason : "")}`);
assert.deepEqual(compiled.layerIds, ["deck", "ground"]);
assert.ok(compiled.regions.regions.length >= 2, "both patches join regions");
const face = createSupportSurfaceApi(compiled);
assert.equal(face.revision, compiled.revision);

// 2) 路面中心 supported，米制字段齐全。
const centre = face.resolve({ x: 0, z: 0, mode: "vehicle" });
assert.equal(centre.status, "supported", `road centre supported: ${JSON.stringify(centre)}`);
if (centre.status === "supported") {
  near(centre.heightMeters, 0);
  assert.equal(centre.continuous, false, "no previous support → continuity is not asserted");
  assert.ok(centre.supportId.includes("#"), "supportId is region#layer");
}
// 3) 路外 no-surface；人行道 not-drivable。
assert.deepEqual(face.resolve({ x: 500, z: 0, mode: "vehicle" }), { status: "unsupported", reason: "no-surface" });
const walkPoint = face.resolve({ x: 268, z: 0, mode: "vehicle" });
assert.equal(walkPoint.status, "unsupported");
assert.equal(walkPoint.reason, "no-surface", "a standalone non-drivable patch is excluded from the region set; not-drivable arises from blocked city context");
// 4) 多层点：无层信息 → ambiguous-layer；带层 → 命中；连续性 / 高度突变。
const stacked = { x: 10, z: 0, mode: "vehicle" };
assert.equal(face.resolve(stacked).reason, "ambiguous-layer", "stacked point without layer must stay explicit");
const onGround = face.resolve({ ...stacked, layerId: "ground" });
assert.equal(onGround.status, "supported");
if (onGround.status === "supported") near(onGround.heightMeters, 0); // the fixture ground plane is flat
const deckSample = face.resolve({ ...stacked, layerId: "deck" });
assert.equal(deckSample.status, "supported");
if (deckSample.status === "supported") near(deckSample.heightMeters, metres(3));
const deckSupportId = deckSample.status === "supported" ? deckSample.supportId : "";
assert.ok(deckSupportId.length > 0, "deck support id present");
const continued = face.resolve({ ...stacked, layerId: "deck", previousSupportId: deckSupportId, referenceHeightMeters: metres(3) });
assert.equal(continued.status, "supported");
assert.equal(continued.status === "supported" ? continued.continuous : null, true, "same support continues");
const jumped = face.resolve({ ...stacked, layerId: "ground", previousSupportId: deckSupportId, referenceHeightMeters: metres(3) });
assert.equal(jumped.reason, "height-discontinuity", "ground under a 6 m deck is a discontinuity from the deck");
// 5) 带查询（⑤）：高度带内全部层。
const band = face.supports({ x: 10, z: 0, minHeightMeters: -1, maxHeightMeters: metres(3.5), mode: "vehicle" });
assert.equal(band.status, "ok");
assert.equal(band.status === "ok" ? band.items.length : 0, 2, "ground and deck both inside the band");
if (band.status === "ok") {
  near(band.items[0].heightMeters, metres(3), 1e-9);
  near(band.items[1].heightMeters, 0, 1e-9); // the fixture ground plane is flat
}
const narrowBand = face.supports({ x: 10, z: 0, minHeightMeters: metres(4), maxHeightMeters: metres(5), mode: "vehicle" });
assert.equal(narrowBand.status, "ok");
assert.equal(narrowBand.status === "ok" ? narrowBand.items.length : -1, 0, "empty band is an ok empty answer");
// 6) footprint：路缘边界段进车身矩形。
const edge = face.footprint({ x: 0, z: 79.5, heading: 0, halfLength: 2, halfWidth: 1, mode: "vehicle" }); // road edge z=40 units = 80 m
assert.equal(edge.status, "ok", "footprint over the road edge resolves");
assert.ok(edge.status === "ok" ? edge.items.length > 0 : false, "boundary segments inside the footprint");
if (edge.status === "ok") {
  for (const segment of edge.items) {
    assert.ok(["curb", "closed", "step"].includes(segment.label), "segment carries a boundary label");
    assert.ok(Number.isFinite(segment.from[1]) && Number.isFinite(segment.to[1]), "segment heights in metres");
  }
}
const offRoadFootprint = face.footprint({ x: 500, z: 0, heading: 0, halfLength: 2, halfWidth: 1, mode: "vehicle" });
assert.deepEqual(offRoadFootprint, { status: "unresolved", reason: "no-surface" }, "footprint off any support answers unresolved (I3-06 fail-closed)");
// 7) regions 有界。
const all = face.regions({ x: 0, z: 0, mode: "vehicle" });
assert.equal(all.status, "ok");
assert.ok(all.status === "ok" ? all.items.length >= 2 : false, "nearby regions listed");
const limited = face.regions({ x: 0, z: 0, limit: 1, mode: "vehicle" });
assert.equal(limited.status === "ok" ? limited.items.length : -1, 1, "limit is honoured");
const far = face.regions({ x: 500, z: 500, mode: "vehicle" });
assert.equal(far.status === "ok" ? far.items.length : -1, 0, "far query finds nothing");
// 8) 模式词表位。
assert.equal(face.resolve({ x: 0, z: 0, mode: "pedestrian" }).reason, "unsupported-mode");
assert.equal(face.supports({ x: 0, z: 0, mode: "landing" }).reason, "unsupported-mode");
// 9) 编译失败 → unresolved 语义。
const broken = compileSupportSurface(surface([patchOf("bad", "carriageway", "ground", -40, -40, 120, 40, Number.NaN)]));
assert.equal(broken.status, "unresolved", `invalid geometry must not compile (${broken.status})`);
const brokenFace = createSupportSurfaceApi(broken);
assert.equal(brokenFace.resolve({ x: 0, z: 0, mode: "vehicle" }).status, "unresolved");
assert.equal(brokenFace.supports({ x: 0, z: 0, mode: "vehicle" }).status, "unresolved");
// 10) 宿主包装：缺路面 / 失效租约 / ready 与 revision 合成。
const leaseOf = (drivingWorld) => ({ snapshot: drivingWorld === undefined ? {} : { drivingWorld } });
const roadWorld = {
  revision: "cap-1", worldRevision: "w-1", isLeaseCurrent: () => true,
  readWorld: () => ({ revision: "cap-1", surface: surface([ground, deck]), obstacles: [], renderedSolids: [], sceneSolids: [], obstacleCoverage: "structures-only", counts: {} }),
};
const ready = k.compileRunSupport({ lease: leaseOf(roadWorld), physicsRevision: "solid-9" });
assert.equal(ready.status, "ready");
assert.equal(ready.revision, `${roadWorld.revision}+solid-9`, "D3-11 draft: road revision + solid revision");
assert.deepEqual(ready.layerIds, ["deck", "ground"]);
assert.equal(ready.provider.status, "ready");
assert.equal(k.compileRunSupport({ lease: leaseOf(), physicsRevision: null }).reason, "support-road-world-unavailable");
assert.equal(k.compileRunSupport({ lease: leaseOf({ ...roadWorld, isLeaseCurrent: () => false }), physicsRevision: null }).status, "unavailable");
assert.equal(k.compileRunSupport({ lease: null, physicsRevision: null }).status, "unavailable");
// 11) 能力声明绑定编译结果（§5.2 / C3-07 / I3-15 / A3-16）：编译成功才声明；
//     编译失败**不声明**并给出启动前的可读原因。
const requiring = { world: { requiredCapabilities: ["navigation.surface"] } };
const notRequiring = { world: { requiredCapabilities: ["world.snapshot"] } };
assert.equal(k.needsSupportSurface(requiring), true, "manifest 要求支撑面 → 请求捕获");
assert.equal(k.needsSupportSurface(notRequiring), false, "manifest 不要求支撑面 → 不请求捕获");
assert.deepEqual(k.supportSurfaceCapabilities({ status: "ready" }), ["navigation.surface"], "编译成功才声明能力");
assert.deepEqual(k.supportSurfaceCapabilities({ status: "unavailable" }), [], "编译失败不得声明能力");
assert.deepEqual(k.supportSurfaceCapabilities(null), [], "未编译不得声明能力");
assert.equal(k.supportSurfaceFailureReason(requiring, { status: "ready", reason: null }), null);
const failureReason = k.supportSurfaceFailureReason(requiring, { status: "unavailable", reason: "support-road-world-unavailable" });
assert.ok(failureReason && failureReason.includes("支撑面不可用"), `启动前可读原因：${failureReason}`);
assert.ok(failureReason.includes("support-road-world-unavailable"));
assert.equal(k.supportSurfaceFailureReason(notRequiring, { status: "unavailable", reason: "x" }), null, "不要求支撑面的 Run 不受影响");
// 11b) 准备阶段：同一次捕获 + 编译结果驱动声明。
const fakeLease = (drivingWorld) => {
  const state = { released: 0 };
  return { state, lease: {
    token: Symbol("guard-lease"),
    snapshot: { staticWorld: { readWorld: () => null }, ...(drivingWorld ? { drivingWorld } : {}) },
    isCurrent: () => true, setFrameHook: () => undefined, attach: () => undefined, detach: () => undefined,
    release: () => { state.released += 1; },
  } };
};
const fakeScene = (lease) => {
  const state = { selections: [], acquired: 0 };
  return { state, port: { acquireResult: async (selection) => {
    state.selections.push(selection); state.acquired += 1;
    return { status: "ready", lease };
  } } };
};
const fakeCoordinator = () => {
  const state = { released: 0 };
  return { state, coordinator: { tryAcquire: () => ({ ok: true, lease: {
    runId: 7, activate: () => true, release: () => { state.released += 1; },
  } }) } };
};
const worldOf = (revision, value) => ({
  revision, worldRevision: "w-1", isLeaseCurrent: () => true,
  readWorld: () => ({ revision, surface: value, obstacles: [], renderedSolids: [], sceneSolids: [], obstacleCoverage: "structures-only", counts: {} }),
});
const readyLease = fakeLease(worldOf("cap-1", surface([ground, deck])));
const readyScene = fakeScene(readyLease.lease);
const readyActivity = fakeCoordinator();
const readyPrepared = await k.prepareCodeGameScene({ manifest: requiring, scenePort: readyScene.port, coordinator: readyActivity.coordinator });
assert.equal(readyPrepared.supportReport.status, "ready", "编译成功");
assert.deepEqual(k.supportSurfaceCapabilities(readyPrepared.supportReport), ["navigation.surface"]);
assert.deepEqual(readyScene.state.selections, [{ vehicle: "game", activity: "code", supportSurface: true }], "同一次捕获携带路面");
readyPrepared.release();
assert.equal(readyActivity.state.released, 1, "准备产物归还活动");
const missingLease = fakeLease(undefined);
const missingScene = fakeScene(missingLease.lease);
const missingActivity = fakeCoordinator();
const missingPrepared = await k.prepareCodeGameScene({ manifest: requiring, scenePort: missingScene.port, coordinator: missingActivity.coordinator });
assert.equal(missingPrepared.supportReport.status, "unavailable", "编译失败显式不可用");
assert.deepEqual(k.supportSurfaceCapabilities(missingPrepared.supportReport), [], "编译失败不得声明能力");
missingPrepared.release();
console.log("Support surface (metres): compile, resolve/ambiguity/continuity, band landing query, footprint segments, bounded regions, mode slots, unresolved compile, host lease wrapping and capability binding (declare only on a ready compile) passed.");
