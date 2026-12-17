/**
 * RUN-05 W5-C：引擎入口模型端口与「占位 → 替换」（C5-05）。
 *
 * 这些用例跑的是**真引擎代码**：插槽操作器 `EntryModelSlots`、拾取派发
 * （`decorTargets` / `decorAt`）、机甲拾取盒（`parkedMechaPickBoxes`）、共享实例池与
 * 端口编排。只有「场景根」是测试手搭的 Group（`CityEngine` 需要 WebGL 画布，纯 Node 起不来），
 * 引擎里 `replacePlayableEntry` / `removePlayableEntry` 就是这套操作器的三行委托。
 *
 * 覆盖的合同条目：
 * - 第 2 条：异步不改构建时序 —— 插槽同步存在、pending，模型到了才替换；
 * - 第 3 条：机甲 N = 3 各自成 child（间距 22），整 mesh 方案会在这里失败；
 * - 第 4 条：车跨城区共用同一份字节、只解析一次、实例独立；
 * - 第 5 条：卸载 dispose 几何/材质/贴图，池计数归零；
 * - 失败策略（D5-C 未裁定）：keep-placeholder 与 hide 各一条，通过注入参数选择。
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { sha256Bytes } from "@oh-agent/city-sdk";
import {
  ENTRY_MODEL_MECHA_COUNT, ENTRY_MODEL_MECHA_SPACING, createEntryModelSlot, EntryModelSlots,
} from "../src/engine/render/entryModelSlot";
import { claimParkedMechaClick, parkedMechaPickBoxes } from "../src/engine/render/mechaPick";
import { decorAt, decorTargets, type UiOverlayHost } from "../src/engine/systems/uiOverlays";
import { entryModelSlotName, type EntryModelLoadInput } from "../src/game/codeGameHost/entryModelPort";
import { EntryModelInstancePoolV1, type EntryModelAssetKey } from "../src/game/codeGameHost/entryModelInstances";
import {
  ENTRY_MODEL_FIT_TARGETS, createInstalledEntryModelPort, type ResolvedEntryModelSource,
} from "../src/game/codeGameHost/installedEntryModelPort";
import { EntryModelMount } from "../src/game/codeGameHost/entryModelMount";
import { parseEntryModelGlb } from "../src/game/codeGameHost/entryModelLoader";
import { CAR_DIMENSIONS } from "../src/game/carDimensions";
import { VISUAL_BOOST } from "../src/engine/worldScale";

/** 结构合法的最小 GLB（与 W5-B 的 city-install-entry-model.test.ts 同一份夹具形状）。 */
function minimalGlb(): Uint8Array {
  const document = {
    asset: { version: "2.0" }, buffers: [{ byteLength: 12 }], bufferViews: [{ buffer: 0, byteLength: 12 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: "VEC3", min: [0, 0, 0], max: [0, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
  };
  const json = Buffer.from(JSON.stringify(document));
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 0x20);
  json.copy(padded);
  const bytes = Buffer.alloc(12 + 8 + padded.length + 8 + 12);
  bytes.writeUInt32LE(0x46546c67, 0); bytes.writeUInt32LE(2, 4); bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(padded.length, 12); bytes.writeUInt32LE(0x4e4f534a, 16); padded.copy(bytes, 20);
  bytes.writeUInt32LE(12, 20 + padded.length); bytes.writeUInt32LE(0x004e4942, 24 + padded.length);
  return new Uint8Array(bytes);
}

const digestOf = (bytes: Uint8Array): string =>
  `sha256:${Array.from(sha256Bytes(bytes), byte => byte.toString(16).padStart(2, "0")).join("")}`;
const BUILD_ID = "b".repeat(64);

type BoxFixture = Readonly<{ geometry: THREE.BufferGeometry; material: THREE.MeshLambertMaterial; texture: THREE.Texture }>;

/** 一个可量尺寸的模型（GLTFLoader 的替身）；几何/材质/贴图都留在手里，方便断言释放。 */
function boxFixture(size: readonly [number, number, number] = [1, 2, 3]): BoxFixture {
  const texture = new THREE.Texture();
  const material = new THREE.MeshLambertMaterial({ map: texture });
  const geometry = new THREE.BoxGeometry(size[0], size[1], size[2]);
  return { geometry, material, texture };
}

function sourceFor(fixture: BoxFixture, key: EntryModelAssetKey, counters: { loads: number }): ResolvedEntryModelSource {
  return {
    key,
    async load() {
      counters.loads += 1;
      return parseEntryModelGlb(minimalGlb(), async () => new THREE.Mesh(fixture.geometry, fixture.material));
    },
  };
}

function keyFor(assetId: string): EntryModelAssetKey {
  return Object.freeze({
    installationId: "installation-1", buildId: BUILD_ID, assetId, sha256: digestOf(minimalGlb()),
  });
}

/** 引擎侧最小表面：与 `CityEngine.replacePlayableEntry/removePlayableEntry` 同一条路径。 */
function engineRoot() {
  const root = new THREE.Group();
  let changed = 0;
  const slots = new EntryModelSlots(() => root, () => { changed += 1; });
  return {
    root,
    slots,
    get changed() { return changed; },
    target: {
      replacePlayableEntry: (name: string, group: THREE.Object3D) => slots.replace(name, group),
      removePlayableEntry: (name: string) => slots.remove(name),
    },
  };
}

/** 拾取目标收集要求一个 UiOverlayHost；这里只需要 group 与缓存槽（与 CityParts 同形）。 */
function overlayHost(group: THREE.Group): UiOverlayHost {
  const host = { group, decorTargetsCache: null } as unknown as UiOverlayHost;
  return host;
}

/**
 * 真实场景里车挂在 `city-landmark-district:<id>` 下、飞机/机甲挂在机场岛（landmark）下——
 * `decorTargets` 是按祖先的装饰名收集的，所以夹具必须复现这一层，否则「替换后能不能点」
 * 测的就不是引擎的真实路径。
 */
function landmarkGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = "city-landmark-district:test";
  return group;
}

const meshUnder = (node: THREE.Object3D): THREE.Mesh => {
  let found: THREE.Mesh | null = null;
  node.traverse(object => { if (!found && (object as THREE.Mesh).isMesh) found = object as THREE.Mesh; });
  assert.ok(found, "expected a mesh under the replaced content");
  return found;
};

test("the slot is built synchronously with the pickup name, pose and pending flag (and is not pickable yet)", () => {
  const engine = engineRoot();
  const slot = createEntryModelSlot(entryModelSlotName("mecha"), { position: [40, 0, 14] }, { kind: "mecha" });
  engine.root.add(slot);
  // 构建期就有：名字是 F5-07 的契约值、位姿已定、带 pending。
  assert.equal(slot.name, "city-playable-mecha");
  assert.deepEqual(slot.position.toArray(), [40, 0, 14]);
  assert.equal(engine.slots.pending("city-playable-mecha"), true);
  assert.equal(slot.userData.entryModelPending, true);
  // 设计选择（明确断言）：占位是空组，模型未到时没有任何 mesh，所以点不到；
  // 可点性随内容一起到达（替换后下一条用例断言）。
  const host = overlayHost(engine.root);
  assert.deepEqual(decorTargets(host), []);
});

test("replacing the slot keeps the pickup name, clears pending, and makes the new mesh pickable", async () => {
  const engine = engineRoot();
  const name = entryModelSlotName("car", "district-7");
  const landmark = landmarkGroup();
  landmark.add(createEntryModelSlot(name, { position: [3, 0.3, -2] }, { kind: "car", districtId: "district-7" }));
  engine.root.add(landmark);

  const fixture = boxFixture();
  const counters = { loads: 0 };
  const port = createInstalledEntryModelPort({
    resolve: async () => sourceFor(fixture, keyFor("car"), counters),
  });
  const mount = new EntryModelMount({
    port, target: engine.target, name,
    input: { kind: "car", districtId: "district-7", targetMaxUnits: 2.52 },
  });

  // 异步未完成时插槽仍在 pending（首帧时序不被 await 改变）。
  const pending = mount.mount();
  assert.equal(engine.slots.pending(name), true);
  assert.deepEqual(await pending, { status: "replaced" });

  const slot = engine.root.getObjectByName(name) ?? null;
  assert.ok(slot instanceof THREE.Group);
  assert.equal(slot.name, name, "pickup name must not move onto the model");
  assert.deepEqual(slot.position.toArray(), [3, 0.3, -2], "slot pose is authoritative, not the model's");
  assert.equal(slot.userData.entryModelPending, false);
  assert.equal(engine.changed, 1, "pick cache invalidation must have been requested");

  const host = overlayHost(engine.root);
  const targets = decorTargets(host);
  assert.ok(targets.length > 0, "replacement must land in the pick targets");
  for (const mesh of targets) assert.equal(decorAt(host, mesh, undefined), "play:car:district-7");
  // 再替换一次必须失败：有内容的入口要先由它的所有者释放（C5-05 第 6 条）。
  assert.equal(mount.mounted, true);
  assert.equal(engine.target.replacePlayableEntry(name, new THREE.Group()), false);

  mount.unmount();
  port.dispose();
});

test("mecha replacement yields three independently pickable children at the contract spacing (a single whole mesh would fail)", async () => {
  const engine = engineRoot();
  const name = entryModelSlotName("mecha");
  engine.root.add(createEntryModelSlot(name, { position: [40, 0, 14] }, { kind: "mecha" }));

  const fixture = boxFixture([2, 2, 2]);
  const counters = { loads: 0 };
  const port = createInstalledEntryModelPort({ resolve: async () => sourceFor(fixture, keyFor("mecha"), counters) });
  const mount = new EntryModelMount({
    port, target: engine.target, name, input: { kind: "mecha", targetMaxUnits: 21 },
  });
  assert.deepEqual(await mount.mount(), { status: "replaced" });

  const slot = engine.root.getObjectByName(name) as THREE.Group;
  assert.equal(slot.children.length, ENTRY_MODEL_MECHA_COUNT);
  const boxes = parkedMechaPickBoxes(slot);
  assert.equal(boxes.length, ENTRY_MODEL_MECHA_COUNT, "each mech must own its own box");
  const slotX = slot.getWorldPosition(new THREE.Vector3()).x;
  const centers = boxes.map(box => box.getCenter(new THREE.Vector3()).x - slotX).sort((a, b) => a - b);
  assert.deepEqual(centers, [-ENTRY_MODEL_MECHA_SPACING, 0, ENTRY_MODEL_MECHA_SPACING]);

  // 逐台可拾取：射线垂直落在每台的 x 上都能被认领。
  for (const box of boxes) {
    const center = box.getCenter(new THREE.Vector3());
    const ray = new THREE.Ray(new THREE.Vector3(center.x, 100, center.z), new THREE.Vector3(0, -1, 0));
    assert.equal(claimParkedMechaClick({ boxes, ray, hit: null }), true, `mech at x=${center.x} must claim its own click`);
  }
  // 三台之外不认领（否则就退化成「点整个机坪」）。
  const outside = new THREE.Ray(new THREE.Vector3(200, 100, 0), new THREE.Vector3(0, -1, 0));
  assert.equal(claimParkedMechaClick({ boxes, ray: outside, hit: null }), false);

  // 反例：如果模型是「整 mesh」，就只有 1 个 child / 1 个盒——上面 boxes.length === 3 的断言正是钉子。
  const wholeMesh = new THREE.Group();
  wholeMesh.add(new THREE.Mesh(new THREE.BoxGeometry(3 * ENTRY_MODEL_MECHA_SPACING, 21, 10), new THREE.MeshLambertMaterial()));
  assert.equal(parkedMechaPickBoxes(wholeMesh).length, 1);

  mount.unmount();
  port.dispose();
});

test("two districts share one download and one parse, but get independent instances", async () => {
  const fixture = boxFixture();
  const counters = { loads: 0 };
  const key = keyFor("car");
  const pool = new EntryModelInstancePoolV1(async requested => {
    assert.deepEqual(requested, key);
    counters.loads += 1;
    return parseEntryModelGlb(minimalGlb(), async () => new THREE.Mesh(fixture.geometry, fixture.material));
  });
  const port = createInstalledEntryModelPort({
    pool,
    resolve: async () => ({ key, load: async () => { counters.loads += 1; return parseEntryModelGlb(minimalGlb(), async () => new THREE.Mesh(fixture.geometry, fixture.material)); } }),
  });
  const a = await port.load({ kind: "car", districtId: "district-a", targetMaxUnits: 2.52 });
  const b = await port.load({ kind: "car", districtId: "district-b", targetMaxUnits: 2.52 });
  assert.ok(a && b && a !== b);
  assert.equal(pool.stats().parses, 1, "one parse per (installationId, buildId, assetId, sha256)");
  assert.equal(counters.loads, 1, "the injected pool loader is the only byte reader");
  const meshA = meshUnder(a);
  const meshB = meshUnder(b);
  assert.equal(meshA.geometry, meshB.geometry, "geometry is shared between instances");
  assert.notEqual(meshA.material, meshB.material, "materials must be per instance");

  port.release(a);
  port.release(b);
  assert.deepEqual(pool.stats(), { cachedAssets: 0, activeInstances: 0, parses: 1 });
});

test("unmount disposes every geometry/material/texture and empties the pool", async () => {
  const fixture = boxFixture();
  let geometryDisposed = 0;
  let textureDisposed = 0;
  const originalGeometryDispose = fixture.geometry.dispose.bind(fixture.geometry);
  fixture.geometry.dispose = () => { geometryDisposed += 1; originalGeometryDispose(); };
  const originalTextureDispose = fixture.texture.dispose.bind(fixture.texture);
  fixture.texture.dispose = () => { textureDisposed += 1; originalTextureDispose(); };
  let materialDisposed = 0;
  const originalMaterialDispose = THREE.Material.prototype.dispose;
  THREE.Material.prototype.dispose = function patched(this: THREE.Material) {
    materialDisposed += 1;
    return originalMaterialDispose.call(this);
  };

  try {
    const engine = engineRoot();
    const name = entryModelSlotName("plane");
    engine.root.add(createEntryModelSlot(name, { position: [-62, 0, 14] }, { kind: "plane" }));
    const pool = new EntryModelInstancePoolV1(async () =>
      parseEntryModelGlb(minimalGlb(), async () => new THREE.Mesh(fixture.geometry, fixture.material)));
    const port = createInstalledEntryModelPort({ pool, resolve: async () => sourceFor(fixture, keyFor("plane"), { loads: 0 }) });
    const mount = new EntryModelMount({ port, target: engine.target, name, input: { kind: "plane", diagonal: 2400, targetMaxUnits: 4.2 } });
    assert.deepEqual(await mount.mount(), { status: "replaced" });
    assert.ok(pool.stats().activeInstances > 0);
    assert.equal(geometryDisposed, 0, "geometry must survive while the model is mounted");

    assert.equal(mount.unmount(), true);
    assert.equal(engine.root.getObjectByName(name) ?? null, null, "the entry disappears in the same frame");
    assert.deepEqual(pool.stats(), { cachedAssets: 0, activeInstances: 0, parses: 1 });
    assert.equal(geometryDisposed, 1, "shared geometry is disposed when the last instance releases");
    assert.equal(textureDisposed, 1, "textures are disposed with the template");
    assert.ok(materialDisposed >= 2, "the instance material and the template material are both disposed");
  } finally {
    THREE.Material.prototype.dispose = originalMaterialDispose;
  }
});

test("D5-C is injectable: keep-placeholder keeps the pending slot and the entry stays unmodeled", async () => {
  const engine = engineRoot();
  const name = entryModelSlotName("car", "district-1");
  engine.root.add(createEntryModelSlot(name, { position: [1, 0, 1] }, { kind: "car", districtId: "district-1" }));
  const port = createInstalledEntryModelPort({ resolve: async () => null });
  const mount = new EntryModelMount({ port, target: engine.target, name, input: { kind: "car", districtId: "district-1", targetMaxUnits: 2.52 } });
  const result = await mount.mount();
  assert.equal(result.status, "kept-placeholder");
  assert.ok(engine.root.getObjectByName(name), "the slot stays");
  assert.equal(engine.slots.pending(name), true, "still pending, not silently filled");
  assert.deepEqual(decorTargets(overlayHost(engine.root)), []);
  // 解析失败与「没有模型」走同一条策略分支（错误码不同，处置相同）。
  const failing = createInstalledEntryModelPort({
    resolve: async () => ({ key: keyFor("car"), load: async () => { throw new Error("entry_model_parse_failed"); } }),
  });
  const second = new EntryModelMount({ port: failing, target: engine.target, name, input: { kind: "car", districtId: "district-1", targetMaxUnits: 2.52 } });
  assert.equal((await second.mount()).status, "kept-placeholder");
  failing.dispose();
  port.dispose();
});

test("D5-C is injectable: hide removes the entry when the model cannot be produced", async () => {
  const engine = engineRoot();
  const name = entryModelSlotName("mecha");
  engine.root.add(createEntryModelSlot(name, { position: [40, 0, 14] }, { kind: "mecha" }));
  const port = createInstalledEntryModelPort({ resolve: async () => null });
  const mount = new EntryModelMount({
    port, target: engine.target, name,
    input: { kind: "mecha", targetMaxUnits: 21 }, onFailure: "hide",
  });
  const result = await mount.mount();
  assert.equal(result.status, "hidden");
  assert.equal(engine.root.getObjectByName(name) ?? null, null);
  port.dispose();
});

test("a missing slot releases the lease instead of leaking the model, and keeps a clear status", async () => {
  const engine = engineRoot(); // 根上没有任何插槽：接线方没建/名字漂移
  const fixture = boxFixture();
  const pool = new EntryModelInstancePoolV1(async () =>
    parseEntryModelGlb(minimalGlb(), async () => new THREE.Mesh(fixture.geometry, fixture.material)));
  const port = createInstalledEntryModelPort({ pool, resolve: async () => sourceFor(fixture, keyFor("car"), { loads: 0 }) });
  const mount = new EntryModelMount({
    port, target: engine.target, name: entryModelSlotName("car", "district-x"),
    input: { kind: "car", districtId: "district-x", targetMaxUnits: 2.52 },
  });
  assert.deepEqual(await mount.mount(), { status: "slot-missing" });
  assert.deepEqual(pool.stats(), { cachedAssets: 0, activeInstances: 0, parses: 1 });
  assert.equal(mount.mounted, false);
  port.dispose();
});

test("fit defaults come from the registered scale constants, and unset kinds fail closed", () => {
  const car = ENTRY_MODEL_FIT_TARGETS.car!({ kind: "car" } as EntryModelLoadInput);
  assert.equal(car, CAR_DIMENSIONS.length * VISUAL_BOOST.parkedCar);
  const plane = ENTRY_MODEL_FIT_TARGETS.plane!({ kind: "plane", diagonal: 2400 } as EntryModelLoadInput);
  assert.ok(plane !== null && plane > 0);
  assert.equal(ENTRY_MODEL_FIT_TARGETS.plane!({ kind: "plane" } as EntryModelLoadInput), null,
    "a plane without the city diagonal has no registered quota");
  assert.equal(ENTRY_MODEL_FIT_TARGETS.mecha, undefined,
    "mecha target is host-provided until W5-G calibrates it - no guessed number");
});
