/**
 * 最小邮轮样例生成器（RFC §5.1「完整闭环（邮轮示例）」+ §14 建议第二件事的最小官方风格
 * Factory 实现，PROC-02 完成标准：hull/deck/windows 有稳定 partKey）。
 *
 * 参数（与 RFC §3.3 示例同名的最小集）：length（m）、decks（层数）、bowSharpness（0~1）、
 * hullColor（外观，不进几何 digest）、helipad（布尔）。hullColor 是 RFC §12 E03 的
 * 数据层素材：它只属于外观，任何部件的 geometryDigest 都不包含它。
 *
 * 几何构成（全部用受信内核原语组合，无 CSG/任意扫掠）：
 *   - hull：U 型闭合剖面（舷侧直立 + 舭部圆弧）沿 X 轴多站位受限放样（loft），船艉稍收、
 *     船艏按 bowSharpness 收窄；船艏/船艉端盖用质心扇化。+X 船艏、+Y 上、Z 船宽（y-up/m）。
 *   - deck.{i}：上层建筑箱体，逐层内收、堆叠在船壳甲板线之上（数组索引 i 进 partKey）。
 *   - window.{i}：每层甲板两侧的舷窗带——窗段盒体沿 X 线性阵列（linear array）后合并。
 *   - railing.{i}：每层甲板顶部的侧舷 + 前缘细栏杆条（盒体组合）。
 *   - helipad：参数开启时顶层甲板上的停机坪圆盘（圆柱扁盘）。
 *
 * dependencyKeys 声明（数据层依赖链，RFC §12 E02）：deck 依赖 hull 与 shaping 参数；
 * window/railing 依赖 deck（以及 hull、decks、length）；helipad 依赖 deck/hull。
 * 改 decks ⇒ hull 的依赖键不含 decks（缓存命中），deck/window/railing 全部带 decks
 * （依赖重建）；新增的只有高索引部件（甲板自甲板线向上堆叠，低索引几何不变）。
 *
 * 身份：official.ship.cruise@2.0.0，sourceDigest 是常量钉住的不可变源摘要（PROC-01 合同：
 * 发布后的源不可被就地覆盖；真实源码托管与 registry 注册属 Host/PROC-01 目录职责）。
 */

import {
  sha256Text, validateProceduralAssetRecipeV1,
  type GeneratorDescriptorV1, type GeneratorRegistryV1,
  type ProceduralAssetRecipeV1, type Result,
} from "@oh-agent/city-sdk";
import {
  linearArrayV1, mergeMeshesV1, translateMeshV1,
  type ProceduralMeshV1,
} from "../mesh";
import { boxMeshV1, cylinderMeshV1, loftMeshV1, type ProceduralProfileV1 } from "../primitives";
import type { ProceduralBuildContextV1 } from "../kernel";

export const CRUISE_SHIP_GENERATOR_ID_V2 = "official.ship.cruise";
export const CRUISE_SHIP_GENERATOR_VERSION_V2 = "2.0.0";

/** 不可变源摘要：内核几何编码版本 + 生成器语义版本共同钉住；改几何语义必须换版本号
 * 与此摘要（RFC §3.2 生成器语义版本与不可变源码摘要同时保存）。 */
export const CRUISE_SHIP_GENERATOR_SOURCE_DIGEST_V2 = sha256Text(
  "official.ship.cruise@2.0.0#proc-kernel-0.1.0#lattice-v1#hull-loft-deck-window-railing-helipad",
);

/** 目录条目（PROC-01 GeneratorDescriptorV1）：参数 schema 携带 RFC §3.3 的 affects 线索；
 * 部件声明表是构建层部件路径 → 材质槽的绑定词汇表（内核按声明核对 path/slot）。 */
export const CRUISE_SHIP_GENERATOR_V2: GeneratorDescriptorV1 = {
  id: CRUISE_SHIP_GENERATOR_ID_V2,
  version: CRUISE_SHIP_GENERATOR_VERSION_V2,
  sourceDigest: CRUISE_SHIP_GENERATOR_SOURCE_DIGEST_V2,
  apiVersion: "1",
  name: "Cruise ship (procedural kernel)",
  parameterSchema: {
    length: { type: "number", unit: "m", min: 20, max: 400, default: 180, affects: ["hull", "deck", "window", "railing"] },
    decks: { type: "integer", min: 1, max: 12, default: 6, affects: ["deck", "window", "railing", "helipad"] },
    bowSharpness: { type: "number", min: 0, max: 1, default: 0.6, affects: ["hull"] },
    hullColor: { type: "color", default: "#ffffff", affects: ["appearance:hull"] },
    helipad: { type: "boolean", default: false, affects: ["helipad"] },
  },
  parts: [
    { partKey: "hull", materialSlot: "hullPaint" },
    { partKey: "deck", materialSlot: "deckWhite" },
    { partKey: "window", materialSlot: "glass" },
    { partKey: "railing", materialSlot: "deckWhite" },
    { partKey: "helipad", materialSlot: "helipadPaint" },
  ],
};

/** 样例配方的固定种子（RFC §3：禁止无种子的配方；同 seed 同参数 ⇒ 同构建字节）。 */
export const CRUISE_SHIP_RECIPE_SEED_V2 = 314159;
/** 样例配方的固定资产 ID（Recipe/Asset 身份，独立于实体 ID，RFC §3.1）。 */
export const CRUISE_SHIP_RECIPE_ASSET_ID_V2 = "asset:cruise-ship";

/** 构造并受控校验一份邮轮配方（PROC-01 validateProceduralAssetRecipeV1：参数缺省按
 * schema 填默认值、键序无关规范化）。golden 测试与消费方共用此唯一入口，保证「同参数
 * ⇒ 同 recipeDigest ⇒ 同构建字节」在测试、golden 与未来 Stage 之间不断链。 */
export function cruiseShipRecipeV2(
  parameters: Readonly<Record<string, string | number | boolean>>,
  registry: GeneratorRegistryV1,
): Result<ProceduralAssetRecipeV1> {
  return validateProceduralAssetRecipeV1({
    schemaVersion: 1,
    assetId: CRUISE_SHIP_RECIPE_ASSET_ID_V2,
    generator: {
      id: CRUISE_SHIP_GENERATOR_ID_V2, version: CRUISE_SHIP_GENERATOR_VERSION_V2,
      sourceDigest: CRUISE_SHIP_GENERATOR_SOURCE_DIGEST_V2, apiVersion: "1",
    },
    parameters, seed: CRUISE_SHIP_RECIPE_SEED_V2,
    units: "meters", coordinateSystem: "y-up", dependencies: [],
  }, registry);
}

/** 造型常量（米）。全部是固定值：同参数 ⇒ 同字节（E01）。 */
const HULL_DEPTH = 14;          // 龙骨 → 船壳甲板线
const BILGE_RADIUS = 4.5;       // 舭部圆弧半径（受半宽约束）
const BEAM = 30;                // 型宽（最大半宽 ×2）
const DECK_HEIGHT = 3.2;        // 上层建筑层高
const HULL_STATIONS = 22;       // 放样站位数（含艏艉）
const PROFILE_POINTS = 11;      // U 型剖面顶点数（8 弧点 + 2 舷侧 + 1 甲板闭合）
const WINDOW_SEGMENTS = 8;      // 每侧舷窗带窗段数

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/** 半宽系数（艏艉收窄曲线，纯幂/平滑函数——确定性）：艉部收 34%、艏部按 bowSharpness
 * 最深收 94%，但保底 6% 半宽，避免剖面退化。 */
function halfWidthFactor(normalizedX: number, bowSharpness: number): number {
  const stern = 0.66 + 0.34 * smoothstep(0, 0.1, normalizedX);
  const bowStart = 0.68;
  const bowT = clamp01((normalizedX - bowStart) / (1 - bowStart));
  const bow = 1 - 0.94 * clamp01(bowSharpness) * bowT * bowT;
  return Math.max(0.06, Math.min(stern, bow));
}

/** U 型闭合剖面（[y, z] 折线，逆时针）：舭弧 8 点 + 舷侧上段 + 甲板线闭合。 */
function hullProfile(halfWidth: number): ProceduralProfileV1 {
  const radius = Math.min(BILGE_RADIUS, halfWidth * 0.8);
  const profile: Array<[number, number]> = [];
  for (let index = 0; index < 8; index += 1) {
    const angle = (Math.PI * index) / 7;
    profile.push([radius - radius * Math.sin(angle), halfWidth * Math.cos(angle)]);
  }
  profile.push([HULL_DEPTH, -halfWidth]);
  profile.push([HULL_DEPTH, halfWidth]);
  return profile;
}

function hullMesh(length: number, bowSharpness: number): ProceduralMeshV1 {
  const stations = [];
  for (let index = 0; index < HULL_STATIONS; index += 1) {
    const x = -length / 2 + (length * index) / (HULL_STATIONS - 1);
    const factor = halfWidthFactor((x + length / 2) / length, bowSharpness);
    stations.push({ x, profile: hullProfile((BEAM / 2) * factor) });
  }
  return loftMeshV1({ stations, capStart: true, capEnd: true });
}

/** 上层建筑第 i 层的箱体尺寸与中心（逐层内收 + 堆叠在船壳甲板线之上）。 */
function deckLayout(length: number, index: number): { size: readonly [number, number, number]; center: readonly [number, number, number] } {
  const sizeX = Math.max(8, length * 0.55 * (1 - 0.05 * index));
  const sizeZ = Math.max(5, BEAM * 0.64 * (1 - 0.07 * index));
  const y = HULL_DEPTH + DECK_HEIGHT * (index + 0.5);
  const x = -length * 0.06;
  return { size: [sizeX, DECK_HEIGHT, sizeZ], center: [x, y, 0] };
}

function deckMesh(length: number, index: number): ProceduralMeshV1 {
  const { size, center } = deckLayout(length, index);
  return translateMeshV1(boxMeshV1(size[0], size[1], size[2]), center[0], center[1], center[2]);
}

/** 舷窗带：两侧各 WINDOW_SEGMENTS 段窗盒，沿 X 阵列后合并成单网格（数组原语的样例用法）。 */
function windowBandMesh(length: number, index: number): ProceduralMeshV1 {
  const { size, center } = deckLayout(length, index);
  const segmentLength = (size[0] * 0.82) / WINDOW_SEGMENTS;
  const segment = boxMeshV1(segmentLength * 0.62, 1.1, 0.24);
  const y = center[1] + DECK_HEIGHT * 0.12;
  const segments: ProceduralMeshV1[] = [];
  for (const side of [-1, 1]) {
    const x0 = center[0] - size[0] * 0.41 + segmentLength * 0.5;
    const placed = translateMeshV1(segment, x0, y, side * (size[2] / 2 + 0.02));
    segments.push(...linearArrayV1(placed, WINDOW_SEGMENTS, [segmentLength, 0, 0]));
  }
  return mergeMeshesV1(segments);
}

/** 栏杆：每层甲板顶部的两条侧舷细条 + 一条前缘细条。 */
function railingMesh(length: number, index: number): ProceduralMeshV1 {
  const { size, center } = deckLayout(length, index);
  const topY = HULL_DEPTH + DECK_HEIGHT * (index + 1);
  const rail = boxMeshV1(size[0] * 0.9, 0.12, 0.1);
  const parts: ProceduralMeshV1[] = [];
  for (const side of [-1, 1]) {
    parts.push(translateMeshV1(rail, center[0], topY + 0.55, side * (size[2] / 2 - 0.15)));
  }
  const frontRail = translateMeshV1(boxMeshV1(0.1, 0.12, size[2] * 0.9), center[0] + size[0] * 0.45, topY + 0.55, 0);
  parts.push(frontRail);
  return mergeMeshesV1(parts);
}

/** 停机坪：顶层甲板上的扁圆柱盘。 */
function helipadMesh(length: number, decks: number): ProceduralMeshV1 {
  const { size, center } = deckLayout(length, decks - 1);
  const radius = Math.min(6, size[2] * 0.36);
  const topY = HULL_DEPTH + DECK_HEIGHT * decks;
  return translateMeshV1(cylinderMeshV1(radius, 0.5, 32), center[0] + size[0] * 0.18, topY + 0.25, 0);
}

/** 受信构建函数（官方 Factory 输出规范）：从 ctx 取规范化参数，按 hull → deck → window
 * → railing → helipad 的固定顺序提交部件。顺序是装配拓扑的一部分（PROC-01：parts 数组
 * 顺序变更 ⇒ 不同构建清单）；partKey 与几何身份不依赖该顺序。 */
export function buildCruiseShipV2(ctx: ProceduralBuildContextV1): void {
  const length = ctx.parameters.length as number;
  const decks = ctx.parameters.decks as number;
  const bowSharpness = ctx.parameters.bowSharpness as number;
  const helipad = ctx.parameters.helipad as boolean;
  if (typeof length !== "number" || typeof decks !== "number" || typeof bowSharpness !== "number") {
    throw new TypeError("cruise generator requires numeric length/decks/bowSharpness");
  }
  ctx.addPart({
    path: "hull",
    mesh: hullMesh(length, bowSharpness),
    materialSlot: "hullPaint",
    dependsOn: ["length", "bowSharpness"],
  });
  for (let index = 0; index < decks; index += 1) {
    ctx.addPart({
      path: "deck", arrayIndex: index,
      mesh: deckMesh(length, index),
      materialSlot: "deckWhite",
      dependsOn: ["length", "decks", "hull"],
    });
  }
  for (let index = 0; index < decks; index += 1) {
    ctx.addPart({
      path: "window", arrayIndex: index,
      mesh: windowBandMesh(length, index),
      materialSlot: "glass",
      dependsOn: ["length", "decks", "hull", "deck"],
    });
  }
  for (let index = 0; index < decks; index += 1) {
    ctx.addPart({
      path: "railing", arrayIndex: index,
      mesh: railingMesh(length, index),
      materialSlot: "deckWhite",
      dependsOn: ["length", "decks", "hull", "deck"],
    });
  }
  if (helipad) {
    ctx.addPart({
      path: "helipad",
      mesh: helipadMesh(length, decks),
      materialSlot: "helipadPaint",
      dependsOn: ["length", "decks", "hull", "deck", "helipad"],
    });
  }
}
