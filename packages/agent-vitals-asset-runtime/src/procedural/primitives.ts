/**
 * PROC-02「内核 MVP」生成器原语（RFC §4.1 第一期极小集合的受信实现）。
 *
 * 覆盖：box / cylinder / plane（primitives）+ transform / linear array / merge（mesh.ts）
 * + 受限 sweep / loft（本文件）。受限项（如实声明，不冒充完整能力）：
 *   - loft 只接受**顶点数相同的闭合剖面序列**、沿严格递增的 X 站位直线放样，端盖用
 *     星形多边形质心扇化；不支持任意曲线路径、扭转、变顶点数剖面（RFC §4.1 第二期再开放）；
 *   - sweep 是 loft 的双站特例（恒定剖面沿一条直线段，可选线性收放）；
 *   - 平移/旋转/缩放只支持轴向欧拉角（X→Y→Z 固定序），不做任意轴四元数。
 *   邮轮船壳用 loft 的 U 型剖面放样实现（hull loft），无 CSG/布尔。
 *
 * 全部原语是纯函数：输入确定 ⇒ 输出格点字节确定；越界/退化输入抛 TypeError，由内核
 * buildProceduralAssetV1 统一捕获转受控拒绝（trusted 内部不变量，PROC-03 沙箱另做隔离）。
 */

import {
  PROCEDURAL_KERNEL_V1_LIMITS, quantizeToLatticeV1,
  type ProceduralMeshV1,
} from "./mesh";

const lattice = (value: number, label: string): number => {
  const quantized = quantizeToLatticeV1(value);
  if (quantized === null) throw new TypeError(`${label} must be finite and within ±${PROCEDURAL_KERNEL_V1_LIMITS.maxCoordinateMeters} m`);
  return quantized;
};

const checkPositive = (value: number, label: string): number => {
  if (!Number.isFinite(value) || value <= 0) throw new TypeError(`${label} must be a positive finite number`);
  return value;
};

const checkSegments = (segments: number, label: string, max = 256): number => {
  if (!Number.isSafeInteger(segments) || segments < 3 || segments > max) {
    throw new TypeError(`${label} must be an integer in [3, ${max}]`);
  }
  return segments;
};

/** 立方体（各向尺寸为正，中心在原点，24 顶点 36 索引——每面独立 4 顶点，渲染桥接
 * computeVertexNormals 得到平面法线）。 */
export function boxMeshV1(sizeX: number, sizeY: number, sizeZ: number): ProceduralMeshV1 {
  const hx = checkPositive(sizeX, "sizeX") / 2;
  const hy = checkPositive(sizeY, "sizeY") / 2;
  const hz = checkPositive(sizeZ, "sizeZ") / 2;
  const corners: Array<readonly [number, number, number]> = [
    [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],       // +Z
    [hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz],   // -Z
    [hx, -hy, hz], [-hx, -hy, hz], [-hx, hy, hz], [hx, hy, hz],       // +X
    [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],   // -X
    [-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz],       // +Y
    [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz],   // -Y
  ];
  const positions: number[] = [];
  for (const [x, y, z] of corners) {
    positions.push(lattice(x, "box corner x"), lattice(y, "box corner y"), lattice(z, "box corner z"));
  }
  const indices: number[] = [];
  for (let face = 0; face < 6; face += 1) {
    const base = face * 4;
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, indices };
}

/** Y 轴圆柱（中心在原点，上下封盖：侧面 + 两个质心扇形端盖）。radialSegments ∈ [3, 256]。 */
export function cylinderMeshV1(radius: number, height: number, radialSegments: number): ProceduralMeshV1 {
  const r = checkPositive(radius, "radius");
  const half = checkPositive(height, "height") / 2;
  const segments = checkSegments(radialSegments, "radialSegments");
  const positions: number[] = [];
  const push = (x: number, y: number, z: number) => positions.push(lattice(x, "cylinder x"), lattice(y, "cylinder y"), lattice(z, "cylinder z"));
  for (const y of [-half, half]) {
    for (let index = 0; index < segments; index += 1) {
      const angle = (2 * Math.PI * index) / segments;
      push(r * Math.cos(angle), y, r * Math.sin(angle));
    }
  }
  const bottomCenter = positions.length / 3; push(0, -half, 0);
  const topCenter = positions.length / 3; push(0, half, 0);
  const indices: number[] = [];
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    indices.push(index, next, segments + next, index, segments + next, segments + index);
    indices.push(bottomCenter, next, index);
    indices.push(topCenter, segments + index, segments + next);
  }
  return { positions, indices };
}

/** XZ 平面朝 +Y 的四边形面片（2 三角形；单面，渲染侧按需开 DoubleSide）。 */
export function planeMeshV1(width: number, depth: number): ProceduralMeshV1 {
  const hw = checkPositive(width, "width") / 2;
  const hd = checkPositive(depth, "depth") / 2;
  const positions: number[] = [];
  for (const [x, z] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]] as const) {
    positions.push(lattice(x, "plane x"), 0, lattice(z, "plane z"));
  }
  return { positions, indices: [0, 1, 2, 0, 2, 3] };
}

/** 闭合 2D 剖面：YZ 平面内的折线点列（[y, z]），放样沿 X 轴推进。 */
export type ProceduralProfileV1 = readonly (readonly [number, number])[];

export interface ProceduralLoftSpecV1 {
  /** 站位序列：x 严格递增，每个剖面的顶点数必须相同且 ≥ 3。 */
  readonly stations: ReadonlyArray<Readonly<{ x: number; profile: ProceduralProfileV1 }>>;
  readonly capStart: boolean;
  readonly capEnd: boolean;
}

const fanCapIndices = (baseVertex: number, pointCount: number, centroidVertex: number, reverse: boolean): number[] => {
  const indices: number[] = [];
  for (let index = 0; index < pointCount; index += 1) {
    const a = baseVertex + index;
    const b = baseVertex + ((index + 1) % pointCount);
    if (reverse) indices.push(centroidVertex, a, b);
    else indices.push(centroidVertex, b, a);
  }
  return indices;
};

const sectionCentroid = (profile: ProceduralProfileV1): readonly [number, number] => {
  let y = 0, z = 0;
  for (const point of profile) { y += point[0]; z += point[1]; }
  return [y / profile.length, z / profile.length];
};

/** 受限放样：等顶点闭合剖面沿 X 直线放样 + 端盖质心扇化（见文件头受限项）。 */
export function loftMeshV1(spec: ProceduralLoftSpecV1): ProceduralMeshV1 {
  if (!Array.isArray(spec.stations) || spec.stations.length < 2) {
    throw new TypeError("loft requires at least two stations");
  }
  let previousX = -Infinity;
  let pointCount = -1;
  for (const station of spec.stations) {
    if (!Number.isFinite(station.x) || station.x <= previousX) {
      throw new TypeError("loft station x values must be finite and strictly increasing");
    }
    previousX = station.x;
    if (!Array.isArray(station.profile) || station.profile.length < 3) {
      throw new TypeError("loft profiles need at least three points");
    }
    if (pointCount === -1) pointCount = station.profile.length;
    else if (station.profile.length !== pointCount) {
      throw new TypeError("loft profiles must all carry the same vertex count");
    }
  }
  const positions: number[] = [];
  const indices: number[] = [];
  for (const station of spec.stations) {
    for (const [y, z] of station.profile) {
      positions.push(lattice(station.x, "loft station x"), lattice(y, "loft profile y"), lattice(z, "loft profile z"));
    }
  }
  const ringCount = spec.stations.length;
  for (let ring = 0; ring + 1 < ringCount; ring += 1) {
    const baseA = ring * pointCount;
    const baseB = (ring + 1) * pointCount;
    for (let index = 0; index < pointCount; index += 1) {
      const next = (index + 1) % pointCount;
      indices.push(baseA + index, baseB + index, baseB + next);
      indices.push(baseA + index, baseB + next, baseA + next);
    }
  }
  const addCap = (ring: number, reverse: boolean) => {
    const profile = spec.stations[ring]!.profile;
    const [cy, cz] = sectionCentroid(profile);
    const centroidVertex = positions.length / 3;
    positions.push(lattice(spec.stations[ring]!.x, "loft cap x"), lattice(cy, "loft cap y"), lattice(cz, "loft cap z"));
    indices.push(...fanCapIndices(ring * pointCount, pointCount, centroidVertex, reverse));
  };
  if (spec.capStart) addCap(0, true);
  if (spec.capEnd) addCap(ringCount - 1, false);
  return { positions, indices };
}

export interface ProceduralSweepSpecV1 {
  readonly profile: ProceduralProfileV1;
  readonly from: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  /** 终点线性收放系数（1 = 恒定剖面；0 < scale ≤ 上限）。 */
  readonly endScale?: number;
  readonly capStart: boolean;
  readonly capEnd: boolean;
}

/** 受限扫掠：恒定剖面沿一条直线段放样的 loft 特例（可选终点线性收放）。路径仅支持
 * 平行于 +X 的直线段（y/z 起终点相同、x 严格前进）——剖面定义在 YZ 平面、沿 X 放样
 * 是本内核的统一约定，任意路径/旋转对齐留待第二期。 */
export function sweepMeshV1(spec: ProceduralSweepSpecV1): ProceduralMeshV1 {
  if (spec.from[1] !== spec.to[1] || spec.from[2] !== spec.to[2]) {
    throw new TypeError("restricted sweep only supports paths parallel to the X axis");
  }
  if (!Number.isFinite(spec.from[0]) || !Number.isFinite(spec.to[0]) || spec.from[0] >= spec.to[0]) {
    throw new TypeError("sweep path must strictly advance along +X");
  }
  const endScale = spec.endScale ?? 1;
  if (!Number.isFinite(endScale) || endScale <= 0 || endScale > 16) {
    throw new TypeError("sweep endScale must be finite in (0, 16]");
  }
  const profileAt = (point: readonly [number, number, number], scale: number): ProceduralProfileV1 =>
    spec.profile.map(([y, z]) => [point[1] + y * scale, point[2] + z * scale] as const);
  return loftMeshV1({
    stations: [
      { x: spec.from[0], profile: profileAt(spec.from, 1) },
      { x: spec.to[0], profile: profileAt(spec.to, endScale) },
    ],
    capStart: spec.capStart,
    capEnd: spec.capEnd,
  });
}
