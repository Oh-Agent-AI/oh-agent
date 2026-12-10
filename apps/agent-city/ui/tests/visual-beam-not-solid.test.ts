/**
 * 纯视觉光束不得成为碰撞实体（2026-12-10 用户实测：飞行撞上灯塔光柱）。
 *
 * 根因在**城市静态世界的 solids 采集层**：`collectSceneSolids` 按祖先家族名白名单
 * （`city-landmark-` 等）采集场景网格，于是灯塔组里的 role:"beam" 光柱（两束 160 m
 * 长的加色锥）也被当成实体写进冻结实体集，飞行与行车都会撞上它。
 *
 * 声明式模型里 `role:"beam"` 早就被物理层（models/physical.ts）与平面投影
 * （models/planProjection.ts）显式排除；本测试钉住同一条不变量在**场景 solids
 * 采集**上也成立：
 *
 *  1. 编译器给 role:"beam" 的网格打上 `cityVisualBeam` 标记；
 *  2. 采集跳过被标记的网格（纯视觉，不是实体）；
 *  3. 同一组里的真实几何（塔身、灯室、观景廊）仍然是实体——修复不得过度排除。
 */
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { compileBuilding, type CompileTarget } from "../src/engine/render/buildingCompiler";
import { lighthouseModel } from "../src/engine/models/landmarks/lighthouse";
import { collectSceneSolids } from "../src/engine/surface/sceneSolids";

/** 编译灯塔（霓虹开 → 有光束），返回组、部件与网格的对应关系。 */
function compileLighthouse(): {
  group: THREE.Group;
  solids: ReturnType<typeof collectSceneSolids>;
  beamMeshes: THREE.Mesh[];
  solidMeshes: THREE.Mesh[];
} {
  const plan = lighthouseModel.geometry({ seed: 7, sizing: { neon: 1, cap: 32 } });
  const group = new THREE.Group();
  // 地标组的命名决定它落在采集白名单里（city-landmark- 前缀）。
  group.name = "city-landmark-lighthouse";
  const disposables: Array<{ dispose: () => void }> = [];
  const beamMeshes: THREE.Mesh[] = [];
  const solidMeshes: THREE.Mesh[] = [];
  const target: CompileTarget = {
    group,
    disposables,
    material: ((color: string) => new THREE.MeshStandardMaterial({ color })) as CompileTarget["material"],
    onPart: (part, object) => {
      object.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        if (part.role === "beam") beamMeshes.push(child as THREE.Mesh);
        else solidMeshes.push(child as THREE.Mesh);
      });
    },
  };
  compileBuilding(plan, target);
  return { group, solids: collectSceneSolids(group), beamMeshes, solidMeshes };
}

test("the lighthouse light beam is compiled as a visual-only mesh", () => {
  const { beamMeshes, solidMeshes } = compileLighthouse();
  // 灯塔开了霓虹就有两束对向的旋转光柱。
  assert.ok(beamMeshes.length >= 2, `beam meshes=${beamMeshes.length}`);
  for (const mesh of beamMeshes) {
    assert.equal(mesh.userData.cityVisualBeam, true, "role:beam meshes carry the visual-only marker");
  }
  // 塔身等真实几何不得被误标。
  assert.ok(solidMeshes.length > 0, "the lighthouse has real geometry");
  for (const mesh of solidMeshes) {
    assert.equal(mesh.userData.cityVisualBeam, undefined, "real geometry must not be marked visual-only");
  }
});

test("the frozen solid set contains the lighthouse body but never the light beam", () => {
  const { solids, beamMeshes, solidMeshes } = compileLighthouse();
  assert.ok(solidMeshes.length > 0);
  // 采集只认实体几何：数量与实体件数一致（灯塔无 instanced 件，1 件 = 1 solid）。
  assert.equal(solids.length, solidMeshes.length, `solids=${solids.length} meshes=${solidMeshes.length}`);
  // 光束的中心不得出现在任何 solid 里。
  for (const beam of beamMeshes) {
    beam.updateMatrixWorld(true);
    const center = new THREE.Vector3();
    beam.geometry.computeBoundingBox();
    beam.geometry.boundingBox!.getCenter(center).applyMatrix4(beam.matrixWorld);
    for (const solid of solids) {
      const dx = Math.abs(solid.center.x - center.x);
      const dy = Math.abs(solid.center.y - center.y);
      const dz = Math.abs(solid.center.z - center.z);
      const sameBox = dx <= solid.halfAxes[0].x + 1e-6 && dy <= solid.halfAxes[1].y + 1e-6 && dz <= solid.halfAxes[2].z + 1e-6;
      assert.ok(!sameBox, `the light beam at (${center.x},${center.y},${center.z}) must not be a solid`);
    }
  }
});

test("an unmarked mesh in a whitelisted family is still collected", () => {
  // 防过度排除：修复只跳过被标记的纯视觉光束，不改变其它家族的行为。
  const group = new THREE.Group();
  group.name = "city-landmark-lighthouse";
  const body = new THREE.Mesh(new THREE.BoxGeometry(4, 12, 4), new THREE.MeshStandardMaterial());
  body.position.set(0, 6, 0);
  group.add(body);
  const beam = new THREE.Mesh(new THREE.ConeGeometry(7, 160, 8, 1, true), new THREE.MeshBasicMaterial());
  beam.position.set(0, 20, 0);
  beam.userData.cityVisualBeam = true;
  group.add(beam);

  const solids = collectSceneSolids(group);
  assert.equal(solids.length, 1, "only the body is a solid");
  assert.ok(solids[0].role.startsWith("city-landmark"), solids[0].role);
});
