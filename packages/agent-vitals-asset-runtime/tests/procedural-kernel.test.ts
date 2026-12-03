// PROC-02 内核单元测试（RFC §4.1 原语、受限 sweep/loft、确定性构建入口的受控拒绝、
// partKey 派生与 three 渲染桥接）。邮轮样例与 golden（RFC §12 E01~E03 数据层）在
// procedural-cruise-golden.test.ts。
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createGeneratorRegistryV1, registerGeneratorV1, type GeneratorRegistryV1 } from "@oh-agent/city-sdk";
import {
  boxMeshV1, buildCruiseShipV2, buildProceduralAssetV1, cruiseShipRecipeV2,
  CRUISE_SHIP_GENERATOR_V2, cylinderMeshV1, derivePartKeyV1, geometryDigestV1,
  linearArrayV1, loftMeshV1, mergeMeshesV1, meshBoundsMetersV1, meshDefectV1,
  meshToBufferGeometryV1, planeMeshV1, sweepMeshV1, transformMeshV1, translateMeshV1,
  type ProceduralMeshV1, type ProceduralPartSpecV1,
} from "../src/procedural/index.ts";

const firstCode = (result: { ok: boolean; diagnostics?: readonly { code: string; path: string }[] }): string =>
  result.ok ? "<ok>" : result.diagnostics?.[0]?.code ?? "<none>";
const firstPath = (result: { ok: boolean; diagnostics?: readonly { path: string }[] }): string =>
  result.ok ? "<ok>" : result.diagnostics?.[0]?.path ?? "<none>";

const testRegistry: GeneratorRegistryV1 = (() => {
  const registered = registerGeneratorV1(createGeneratorRegistryV1(), CRUISE_SHIP_GENERATOR_V2);
  if (!registered.ok) throw new Error("fixture generator registration failed");
  return registered.value;
})();

function testRecipe(parameters: Record<string, string | number | boolean>) {
  const recipe = cruiseShipRecipeV2(parameters, testRegistry);
  if (!recipe.ok) throw new Error(`fixture recipe failed: ${firstCode(recipe)}`);
  return recipe.value;
}

function testBuild(parameters: Record<string, string | number | boolean>) {
  const built = buildProceduralAssetV1(testRecipe(parameters), CRUISE_SHIP_GENERATOR_V2, buildCruiseShipV2);
  if (!built.ok) throw new Error(`fixture build failed: ${firstCode(built)}`);
  return built.value;
}

test("primitives produce bounded lattice meshes with stable digests", () => {
  const box = boxMeshV1(2, 4, 6);
  assert.equal(box.positions.length, 24 * 3);
  assert.equal(box.indices.length, 36);
  assert.equal(meshDefectV1(box), null);
  // 每个顶点都是 0.1mm 格点整数（确定性编码的前提）。
  assert.ok(box.positions.every(value => Number.isSafeInteger(value)));
  // 同参数重复构造 ⇒ 逐字节一致 ⇒ digest 一致；改一个尺寸 ⇒ digest 不同。
  assert.equal(geometryDigestV1(boxMeshV1(2, 4, 6)), geometryDigestV1(boxMeshV1(2, 4, 6)));
  assert.notEqual(geometryDigestV1(boxMeshV1(2, 4, 6)), geometryDigestV1(boxMeshV1(2, 4, 6.001)));

  const cylinder = cylinderMeshV1(1, 2, 12);
  // 12 径向段：两侧环 24 + 2 个端盖中心 = 26 顶点；侧面 24 + 端盖扇 24 = 48 三角形。
  assert.equal(cylinder.positions.length / 3, 26);
  assert.equal(cylinder.indices.length / 3, 48);
  const plane = planeMeshV1(3, 3);
  assert.equal(plane.positions.length / 3, 4);
  assert.equal(plane.indices.length / 3, 2);

  assert.throws(() => boxMeshV1(Number.NaN, 1, 1), /sizeX/);
  assert.throws(() => boxMeshV1(0, 1, 1), /sizeX/);
  assert.throws(() => cylinderMeshV1(1, 1, 2), /radialSegments/);
  assert.throws(() => boxMeshV1(1e6, 1, 1), /within/);
});

test("transform applies scale, axis rotation and translate in a fixed composite order", () => {
  const unit = boxMeshV1(2, 2, 2);
  // 纯平移：bounds 精确平移。
  const moved = translateMeshV1(unit, 10, 0, 0);
  assert.deepEqual(meshBoundsMetersV1(moved), [9, -1, -1, 11, 1, 1]);
  // 90° 绕 Y：X 轴范围映射到 Z 轴（±1 保持不变，轴互换）。
  const rotated = transformMeshV1(unit, { rotateXyzRadians: { y: Math.PI / 2 } });
  const rotatedBounds = meshBoundsMetersV1(rotated);
  for (const axis of [0, 2, 3, 5]) assert.ok(Math.abs(rotatedBounds[axis]! - (axis < 3 ? -1 : 1)) < 1e-9, `axis ${axis}`);
  // 缩放 + 平移复合：先缩放后平移。
  const composed = transformMeshV1(unit, { scale: [2, 1, 1], translate: [1, 0, 0] });
  assert.deepEqual(meshBoundsMetersV1(composed), [-1, -1, -1, 3, 1, 1]);
  // 固定复合顺序 ⇒ 同变换同字节（digest 稳定）。
  assert.equal(
    geometryDigestV1(transformMeshV1(unit, { scale: [2, 1, 1], translate: [1, 0, 0] })),
    geometryDigestV1(transformMeshV1(unit, { scale: [2, 1, 1], translate: [1, 0, 0] })),
  );
  // 变换把顶点推出坐标预算时受控抛出（内核统一转受控拒绝）。
  assert.throws(() => transformMeshV1(unit, { translate: [1e6, 0, 0] }), /out-of-range/);
});

test("linear array and merge compose deterministically", () => {
  const segment = boxMeshV1(1, 1, 1);
  const instances = linearArrayV1(segment, 4, [2, 0, 0]);
  assert.equal(instances.length, 4);
  const merged = mergeMeshesV1(instances);
  assert.equal(merged.positions.length / 3, 4 * 24);
  assert.equal(merged.indices.length / 3, 4 * 12);
  // 索引基址偏移正确：第 2 份实例占索引 36..71，其首个索引指向顶点基址 24。
  assert.equal(merged.indices[36], 24);
  // 阵列是纯函数：重复调用字节一致。
  assert.equal(geometryDigestV1(mergeMeshesV1(linearArrayV1(segment, 4, [2, 0, 0]))), geometryDigestV1(merged));
  assert.throws(() => mergeMeshesV1([]), /at least one/);
  assert.throws(() => linearArrayV1(segment, 0, [1, 0, 0]), /count/);
});

test("restricted loft stitches equal-vertex sections and rejects malformed stations", () => {
  const profileAt = (halfWidth: number): Array<[number, number]> => [
    [0, halfWidth], [0, -halfWidth], [4, -halfWidth], [4, halfWidth],
  ];
  const loft = loftMeshV1({
    stations: [
      { x: -2, profile: profileAt(2) },
      { x: 0, profile: profileAt(3) },
      { x: 2, profile: profileAt(1) },
    ],
    capStart: true, capEnd: true,
  });
  // 3 站 × 4 点 + 2 端盖质心 = 14 顶点；侧壁 2×4×2 + 端盖 2×4 = 24 三角形。
  assert.equal(loft.positions.length / 3, 14);
  assert.equal(loft.indices.length / 3, 24);
  assert.equal(meshDefectV1(loft), null);
  // 站位必须严格递增。
  assert.throws(() => loftMeshV1({
    stations: [{ x: 1, profile: profileAt(1) }, { x: 1, profile: profileAt(1) }],
    capStart: false, capEnd: false,
  }), /strictly increasing/);
  // 等顶点数约束。
  assert.throws(() => loftMeshV1({
    stations: [{ x: 0, profile: profileAt(1) }, { x: 1, profile: [...profileAt(1), [1, 0] as const] }],
    capStart: false, capEnd: false,
  }), /same vertex count/);
  // 受限 sweep：恒定剖面沿 X 直线段的双站特例（4 侧壁 ×2 + 4 盖 ×2 = 16 三角形）。
  const swept = sweepMeshV1({ profile: profileAt(1), from: [-1, 0, 0], to: [1, 0, 0], capStart: true, capEnd: true });
  assert.equal(swept.indices.length / 3, 16);
  // 收放 sweep：endScale 线性缩放终点剖面。profileAt(2) 的 y∈{0,4}、z∈{±2}；
  // endScale 0.5 ⇒ 终点 y∈{0,2}、z∈{±1}，整段 bounds y 上沿 = 4、z 上沿 = 2。
  const tapered = sweepMeshV1({ profile: profileAt(2), from: [0, 0, 0], to: [4, 0, 0], endScale: 0.5, capStart: true, capEnd: true });
  const taperedBounds = meshBoundsMetersV1(tapered);
  assert.ok(Math.abs(taperedBounds[3] - 4) < 1e-9);
  assert.ok(Math.abs(taperedBounds[4] - 4) < 1e-9);
  assert.ok(Math.abs(taperedBounds[5] - 2) < 1e-9);
  // 仅支持平行于 X 的路径（受限项，如实拒绝）。
  assert.throws(() => sweepMeshV1({ profile: profileAt(1), from: [0, 0, 0], to: [0, 1, 0], capStart: true, capEnd: true }), /parallel to the X axis/);
  assert.throws(() => sweepMeshV1({ profile: profileAt(1), from: [0, 0, 0], to: [1, 0, 0], endScale: 0, capStart: true, capEnd: true }), /endScale/);
});

test("derivePartKeyV1 is a pure function of generator id, declared path and array index", () => {
  assert.equal(derivePartKeyV1("official.ship.cruise", "hull"), "official.ship.cruise.hull");
  assert.equal(derivePartKeyV1("official.ship.cruise", "deck", 3), "official.ship.cruise.deck.3");
  assert.equal(derivePartKeyV1("official.ship.cruise", "deck", 3), derivePartKeyV1("official.ship.cruise", "deck", 3));
  assert.notEqual(derivePartKeyV1("official.ship.cruise", "deck", 3), derivePartKeyV1("official.ship.cruise", "deck", 4));
  // 派生结果是 PROC-01 合同接受的 bounded identifier。
  assert.ok([derivePartKeyV1("official.ship.cruise", "hull"), derivePartKeyV1("official.ship.cruise", "deck", 12)]
    .every(key => /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(key)));
});

test("kernel controlled-rejects binding drift, undeclared parts, slots, duplicates and broken meshes", () => {
  const recipe = testRecipe({});
  // 生成器三元组不一致（digest 漂移）⇒ 绑定拒绝。
  const mismatched = buildProceduralAssetV1(recipe, {
    ...CRUISE_SHIP_GENERATOR_V2, sourceDigest: "sha256:" + "0".repeat(64),
  }, buildCruiseShipV2);
  assert.equal(firstCode(mismatched), "procedural_kernel_generator_mismatch");

  // 手工构建函数：未声明的部件路径 / 声明槽位不符 / 重复 partKey / NaN 网格 / 越界索引。
  const cases: Array<[ProceduralPartSpecV1, string, string]> = [
    [{ path: "bowthruster", mesh: boxMeshV1(1, 1, 1), materialSlot: "hullPaint" }, "procedural_kernel_part_undeclared", "parts[1].path"],
    [{ path: "hull", mesh: boxMeshV1(1, 1, 1), materialSlot: "glass" }, "procedural_kernel_part_slot_mismatch", "parts[1].materialSlot"],
    [{ path: "hull", mesh: boxMeshV1(1, 1, 1), materialSlot: "hullPaint" }, "procedural_kernel_part_duplicate", "parts[1].partKey"],
    [{ path: "deck", mesh: { positions: [Number.NaN, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 1, 2, 0, 2, 3] }, materialSlot: "deckWhite", arrayIndex: 99 }, "procedural_kernel_mesh_invalid", "parts[1]"],
    [{ path: "deck", mesh: boxMeshV1(1, 1, 1), materialSlot: "deckWhite", arrayIndex: 1.5 }, "procedural_kernel_part_invalid", "parts[1].arrayIndex"],
    [{ path: "deck", mesh: boxMeshV1(1, 1, 1), materialSlot: "deckWhite", dependsOn: ["decks", "decks"] }, "procedural_kernel_part_invalid", "parts[1].dependencyKeys"],
    [{ path: "deck", mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 1, 2, 0, 2, 9] }, materialSlot: "deckWhite", arrayIndex: 5 }, "procedural_kernel_mesh_invalid", "parts[1]"],
  ];
  for (const [spec, code, path] of cases) {
    const built = buildProceduralAssetV1(recipe, CRUISE_SHIP_GENERATOR_V2, (ctx) => {
      ctx.addPart({ path: "hull", mesh: boxMeshV1(1, 1, 1), materialSlot: "hullPaint" });
      ctx.addPart(spec);
    });
    assert.equal(built.ok, false);
    assert.equal(firstCode(built), code);
    assert.equal(firstPath(built), path);
  }

  // 生成器抛异常 ⇒ 统一转受控拒绝（PROC-E06 的完整沙箱属 PROC-03，这里先兜底）。
  const threw = buildProceduralAssetV1(recipe, CRUISE_SHIP_GENERATOR_V2, () => {
    throw new Error("boom");
  });
  assert.equal(firstCode(threw), "procedural_kernel_build_threw");
  // 空构建拒绝。
  assert.equal(firstCode(buildProceduralAssetV1(recipe, CRUISE_SHIP_GENERATOR_V2, () => { /* no parts */ })), "procedural_kernel_empty");

  // 预算：三角形总额超 RFC §9.1 standard profile（150k）时受控拒绝——每只 256 段圆柱
  // 1024 三角形，第 147 只让总额越过 150000。
  const fatCylinder = cylinderMeshV1(1, 1, 256);
  assert.equal(fatCylinder.indices.length / 3, 1024);
  const triBudget = buildProceduralAssetV1(recipe, CRUISE_SHIP_GENERATOR_V2, (ctx: ProceduralBuildContextV1) => {
    for (let index = 0; index < 150; index += 1) {
      ctx.addPart({ path: "deck", mesh: fatCylinder, materialSlot: "deckWhite", arrayIndex: index });
    }
  });
  assert.equal(firstCode(triBudget), "procedural_kernel_budget_exceeded");
  // parts 预算沿用 PROC-01 maxParts（256）。
  const manyParts = buildProceduralAssetV1(recipe, CRUISE_SHIP_GENERATOR_V2, (ctx) => {
    for (let index = 0; index <= 256; index += 1) {
      ctx.addPart({ path: "deck", mesh: boxMeshV1(1, 1, 1), materialSlot: "deckWhite", arrayIndex: index });
    }
  });
  assert.equal(firstCode(manyParts), "procedural_kernel_budget_exceeded");
});

test("kernel passes geometryDigest through a city-sdk manifest bound to the recipe", () => {
  const built = testBuild({ decks: 2 });
  const hull = built.parts[0]!;
  const digest = geometryDigestV1(hull.mesh);
  assert.equal(hull.descriptor.partKey, "official.ship.cruise.hull");
  assert.equal(digest, built.manifest.parts[0]!.geometryDigest);
  assert.match(digest, /^sha256:[a-f0-9]{64}$/);
  // digest 覆盖格点字节：挪一个顶点一格 ⇒ digest 变（编码确实是内容寻址）。
  const nudged: ProceduralMeshV1 = {
    positions: [...hull.mesh.positions],
    indices: [...hull.mesh.indices],
  };
  nudged.positions[0] = (nudged.positions[0] ?? 0) + 1;
  assert.notEqual(geometryDigestV1(nudged), digest);
  // manifest 是 PROC-01 形状；buildDigest/recipeDigest 都是 sha256 身份。
  assert.equal(built.manifest.modelFormat, "internal-mesh-package");
  assert.equal(built.manifest.sourcePreserved, true);
  assert.equal(built.buildDigest.length, "sha256:".length + 64);
  assert.ok(built.recipeDigest.startsWith("sha256:"));
  assert.equal(built.buildDigest, built.buildDigest);
});

test("three adapter restores meters from the same lattice bytes the digest covered", () => {
  const built = testBuild({ decks: 2 });
  const hull = built.parts[0]!;
  const geometry = meshToBufferGeometryV1(hull.mesh);
  geometry.computeBoundingBox();
  assert.equal(geometry.attributes.position.count, hull.mesh.positions.length / 3);
  assert.equal(geometry.index!.count / 3, hull.mesh.indices.length / 3);
  // 桥接还原的米制包围盒与部件描述一致（digest 输入与渲染网格同源）。
  const bounds = hull.descriptor.bounds;
  assert.ok(Math.abs(geometry.boundingBox!.min.x - bounds[0]) < 1e-9);
  assert.ok(Math.abs(geometry.boundingBox!.max.x - bounds[3]) < 1e-9);
  assert.ok(geometry.attributes.normal);
  assert.ok(geometry instanceof THREE.BufferGeometry);
});
