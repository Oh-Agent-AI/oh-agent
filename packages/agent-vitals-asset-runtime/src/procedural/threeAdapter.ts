/**
 * 内核网格 → three.js BufferGeometry 的渲染桥接（RFC §11.1 Model Stage 责任：复用
 * three.js 舞台）。构建内核本身是纯数学（见 mesh.ts 文件头落点依据）；本文件是唯一
 * import three 的内核配套文件，供 Asset Stage（PROC-04）把 build 部件挂上场景。
 *
 * 顶点数据与 geometryDigestV1 的 digest 输入同源：digest 覆盖的格点整数在这里除以量化
 * 步长还原成米（除法是规范定义的运算），渲染网格与摘要字节一致。法线在桥接时计算
 * （digest 不含法线：法线是渲染派生量，不属于几何身份）。
 */

import * as THREE from "three";
import { PROCEDURAL_KERNEL_V1_LIMITS, type ProceduralMeshV1 } from "./mesh";

/** 每次调用产出独立 BufferGeometry；资源生命周期（dispose）由调用方持有。 */
export function meshToBufferGeometryV1(mesh: ProceduralMeshV1): THREE.BufferGeometry {
  const meters = new Float32Array(mesh.positions.length);
  for (let index = 0; index < mesh.positions.length; index += 1) {
    meters[index] = mesh.positions[index]! / PROCEDURAL_KERNEL_V1_LIMITS.quantization;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(meters, 3));
  geometry.setIndex([...mesh.indices]);
  geometry.computeVertexNormals();
  return geometry;
}
