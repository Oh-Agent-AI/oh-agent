/**
 * PROC-02「内核 MVP」几何数据层（RFC §3.2「规范化、缓存与确定性」/ §4.1「标准几何构件接口」）。
 *
 * 落点依据（RFC §11.1 候选核实）：Geometry build 内核放共享包 asset-runtime 的
 * `src/procedural/`，而不是 `apps/agent-city/ui/src/engine/assets/`——本包已声明 three 与
 * city-sdk 依赖，不产生 package→app 边（守卫 scripts/verify-decoupling-boundaries.mjs 强制）；
 * 内核本身是**纯数学数据驱动**：只产出部件描述与 0.1 mm 格点顶点数组，不 import three、
 * 不建 three 对象，digest 对自产整数数组 canonical JSON 求值（three 的 BufferGeometry
 * 序列化随版本/属性集漂移，不能当确定字节源）。渲染桥接在 threeAdapter.ts 单列。
 *
 * 确定性核心约定：
 *   - 顶点坐标在进入 mesh 前一律量化到 0.1 mm 整数格（positions 全为安全整数），因此
 *     geometryDigest 的输入是跨引擎逐字节稳定的整数 JSON（ECMA-262 规定整数与
 *     Number::toString 的序列化，浮点最短表示歧义不出现在 digest 输入里）；
 *   - bounds 按「格点整数 ÷ 量化步长」换算成米（RFC units:"meters"），除法是规范定义的
 *     IEEE754 运算，输出字节稳定；
 *   - 不读系统时间 / 网络环境 / 设备状态（RFC §3.2 禁项）；随机性一律来自 recipe.seed，
 *     由生成器自行消费，本层无随机。
 *
 * 边界：只 import @oh-agent/city-sdk（digest 与 PROC-01 合同类型），不 import three / apps。
 */

import { canonicalDigest } from "@oh-agent/city-sdk";
import type { DigestV1 } from "@oh-agent/city-sdk";

/** 内核硬预算（RFC §9.1：三角形总额对齐 standard profile ≤ 150k；parts 上限沿用 PROC-01
 * 合同的 maxParts）。坐标上限 1e5 m 只拦明显越界（PROC-E06 的完整预算隔离属 PROC-03）。 */
export const PROCEDURAL_KERNEL_V1_LIMITS = Object.freeze({
  quantization: 1e4, // 0.1 mm 格点步长
  maxCoordinateMeters: 1e5,
  maxVerticesPerMesh: 65536,
  maxTrianglesPerMesh: 32768,
  maxTrianglesTotal: 150000,
});

/** 单个标量 → 格点整数；越界或非有限返回 null（由调用方转成受控拒绝）。 */
export function quantizeToLatticeV1(value: number): number | null {
  if (!Number.isFinite(value) || Math.abs(value) > PROCEDURAL_KERNEL_V1_LIMITS.maxCoordinateMeters) return null;
  return Math.round(value * PROCEDURAL_KERNEL_V1_LIMITS.quantization);
}

/** 格点整数 → 米（确定性除法，见文件头）。 */
export function latticeToMetersV1(value: number): number {
  return value / PROCEDURAL_KERNEL_V1_LIMITS.quantization;
}

/** 内核内部网格表示：positions 是 [x,y,z,...] 的 0.1 mm 格点整数；indices 是三角形索引。
 * 生成器原语产出的 mesh 已在构造边界量化，本类型不再接受未量化坐标。 */
export interface ProceduralMeshV1 {
  readonly positions: readonly number[];
  readonly indices: readonly number[];
}

/** 结构合法性检查（NaN / 非整数 / 越界索引 / 预算）。返回 null 表示合法，否则给出原因。 */
export function meshDefectV1(mesh: ProceduralMeshV1): string | null {
  if (!Number.isInteger(mesh.positions.length) || mesh.positions.length === 0 || mesh.positions.length % 3 !== 0) {
    return "positions must be a non-empty flat xyz triple list";
  }
  if (mesh.positions.length / 3 > PROCEDURAL_KERNEL_V1_LIMITS.maxVerticesPerMesh) {
    return "vertex count exceeds the version 1 per-mesh budget";
  }
  for (const value of mesh.positions) {
    if (!Number.isSafeInteger(value)) return "positions must be quantized lattice integers";
    if (Math.abs(value) > PROCEDURAL_KERNEL_V1_LIMITS.maxCoordinateMeters * PROCEDURAL_KERNEL_V1_LIMITS.quantization) {
      return "coordinates exceed the version 1 range";
    }
  }
  const vertexCount = mesh.positions.length / 3;
  if (!Number.isInteger(mesh.indices.length) || mesh.indices.length === 0 || mesh.indices.length % 3 !== 0) {
    return "indices must be a non-empty triangle index list";
  }
  if (mesh.indices.length / 3 > PROCEDURAL_KERNEL_V1_LIMITS.maxTrianglesPerMesh) {
    return "triangle count exceeds the version 1 per-mesh budget";
  }
  for (const index of mesh.indices) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= vertexCount) {
      return "indices must reference existing vertices";
    }
  }
  return null;
}

/** 部件包围盒（米，[minX,minY,minZ,maxX,maxY,maxZ]，RFC §3 BuiltAssetManifestV1.parts.bounds）。 */
export function meshBoundsMetersV1(mesh: ProceduralMeshV1): [number, number, number, number, number, number] {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    const x = mesh.positions[index]!, y = mesh.positions[index + 1]!, z = mesh.positions[index + 2]!;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return [
    latticeToMetersV1(minX), latticeToMetersV1(minY), latticeToMetersV1(minZ),
    latticeToMetersV1(maxX), latticeToMetersV1(maxY), latticeToMetersV1(maxZ),
  ];
}

/** 部件几何摘要（RFC §3.2「固定精度与网格编码规范，对输出字节求 digest」）：对量化格点、
 * 索引与量化步长整体求 canonical sha256。网格字节相同 ⇔ digest 相同；网格字节不同
 * （哪怕一个顶点挪一格）⇒ digest 不同。 */
export function geometryDigestV1(mesh: ProceduralMeshV1): DigestV1 {
  return canonicalDigest({
    schemaVersion: 1,
    encoding: "lattice-int-xyz-triangles",
    quantization: PROCEDURAL_KERNEL_V1_LIMITS.quantization,
    positions: mesh.positions,
    indices: mesh.indices,
  });
}

/** 合并同部件网格：positions 直拼、indices 按顶点基址偏移。空列表受控拒绝。 */
export function mergeMeshesV1(meshes: readonly ProceduralMeshV1[]): ProceduralMeshV1 {
  if (meshes.length === 0) throw new TypeError("mergeMeshesV1 requires at least one mesh");
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of meshes) {
    const base = positions.length / 3;
    for (const value of mesh.positions) positions.push(value);
    for (const index of mesh.indices) indices.push(base + index);
  }
  return { positions, indices };
}

/** 线性阵列原语（RFC §4.1 instance/array 的受限形态）：同一网格沿固定步长复制 count 份，
 * 第 i 份平移 (stride × i)。decks/窗户等规则重复件用它展开，数组索引只进 partKey 派生，
 * 不改几何身份。 */
export function linearArrayV1(mesh: ProceduralMeshV1, count: number, stride: readonly [number, number, number]): ProceduralMeshV1[] {
  if (!Number.isSafeInteger(count) || count < 1 || count > PROCEDURAL_KERNEL_V1_LIMITS.maxVerticesPerMesh) {
    throw new TypeError("linearArrayV1 count must be a bounded positive integer");
  }
  const instances: ProceduralMeshV1[] = [];
  for (let index = 0; index < count; index += 1) {
    instances.push(index === 0 ? mesh : translateMeshV1(mesh,
      stride[0] * index, stride[1] * index, stride[2] * index));
  }
  return instances;
}

type Matrix3x3 = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];

function applyMatrix(positions: readonly number[], matrix: Matrix3x3, translation: readonly [number, number, number]): number[] {
  const output: number[] = [];
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index]! / PROCEDURAL_KERNEL_V1_LIMITS.quantization;
    const y = positions[index + 1]! / PROCEDURAL_KERNEL_V1_LIMITS.quantization;
    const z = positions[index + 2]! / PROCEDURAL_KERNEL_V1_LIMITS.quantization;
    const transformed = [
      matrix[0]![0]! * x + matrix[0]![1]! * y + matrix[0]![2]! * z + translation[0],
      matrix[1]![0]! * x + matrix[1]![1]! * y + matrix[1]![2]! * z + translation[1],
      matrix[2]![0]! * x + matrix[2]![1]! * y + matrix[2]![2]! * z + translation[2],
    ];
    for (const value of transformed) {
      const quantized = quantizeToLatticeV1(value);
      if (quantized === null) throw new TypeError(`transform produced a non-finite or out-of-range coordinate: ${value}`);
      output.push(quantized);
    }
  }
  return output;
}

export type ProceduralTransformV1 = Readonly<{
  translate?: readonly [number, number, number];
  /** 欧拉角（弧度），按 X → Y → Z 的固定顺序施加；受限于轴向旋转，不做任意轴/四元数。 */
  rotateXyzRadians?: Readonly<{ x?: number; y?: number; z?: number }>;
  scale?: readonly [number, number, number];
}>;

/** 变换原语：scale → rotate(X→Y→Z) → translate 的固定复合顺序，输出重新量化到格点。
 * 固定顺序是确定性契约的一部分：同参数同顺序 ⇒ 同字节。 */
export function transformMeshV1(mesh: ProceduralMeshV1, transform: ProceduralTransformV1): ProceduralMeshV1 {
  const scale = transform.scale ?? [1, 1, 1];
  const rotation = transform.rotateXyzRadians ?? {};
  const cosX = Math.cos(rotation.x ?? 0), sinX = Math.sin(rotation.x ?? 0);
  const cosY = Math.cos(rotation.y ?? 0), sinY = Math.sin(rotation.y ?? 0);
  const cosZ = Math.cos(rotation.z ?? 0), sinZ = Math.sin(rotation.z ?? 0);
  // R = Rz · Ry · Rx（先绕 X，再绕 Y，最后绕 Z）；缩放按列右乘折进矩阵：M = R · S。
  const matrix: Matrix3x3 = [
    [
      cosZ * cosY * scale[0],
      (cosZ * sinY * sinX - sinZ * cosX) * scale[1],
      (cosZ * sinY * cosX + sinZ * sinX) * scale[2],
    ],
    [
      sinZ * cosY * scale[0],
      (sinZ * sinY * sinX + cosZ * cosX) * scale[1],
      (sinZ * sinY * cosX - cosZ * sinX) * scale[2],
    ],
    [
      -sinY * scale[0],
      cosY * sinX * scale[1],
      cosY * cosX * scale[2],
    ],
  ];
  const translation = transform.translate ?? [0, 0, 0];
  const positions = applyMatrix(mesh.positions, matrix, translation);
  return { positions, indices: mesh.indices };
}

/** 纯平移快捷路径（不经过三角函数，性能与可读性）。 */
export function translateMeshV1(mesh: ProceduralMeshV1, x: number, y: number, z: number): ProceduralMeshV1 {
  return transformMeshV1(mesh, { translate: [x, y, z] });
}
