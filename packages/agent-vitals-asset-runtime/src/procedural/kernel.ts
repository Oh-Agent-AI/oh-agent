/**
 * PROC-02「内核 MVP」确定性构建入口（RFC §3「Immutable Build」+ §4「参数化优先」+ §11
 * PROC-02 行完成标准：稳定 partKey + golden 与几何合法性）。
 *
 * 与 PROC-01 合同的对接（packages/agent-vitals-city-sdk/src/assetRecipe.ts）：
 *   - 输入是已受控校验的 `ProceduralAssetRecipeV1`（参数已按 schema 规范化、默认值已填充）
 *     + 生成器目录条目 `GeneratorDescriptorV1` + 受信构建函数（官方 Factory 同一输出规范，
 *     RFC §4 API 约束 4；本内核不做任意代码沙箱——隔离执行属 PROC-03，RFC §9/§11 PROC-03）。
 *   - 输出 `ProceduralAssetBuildV1`：每个部件是 city-sdk `PartDescriptorV1` 形状
 *     （partKey / geometryDigest / materialSlot / bounds / dependencyKeys）+ 格点网格本体；
 *     manifest 是 city-sdk `BuiltAssetManifestV1` 并复用其 `validateBuiltAssetManifestV1`
 *     与 `buildDigestV1`（不重复实现 digest：canonicalJson/sha256 全部来自 city-sdk）。
 *
 * partKey 稳定性契约（RFC §3 parts.partKey「稳定的语义部件键」，不能由数组位置充当身份）：
 *   partKey = 派生自「生成器 id + 部件声明路径 + 数组索引」的纯函数
 *   `derivePartKeyV1`，不包含构建顺序、时间戳或计数器；同 (id, path, index) 输入
 *   ⇒ 同字符串。数组索引只作为派生输入出现，部件身份仍由语义路径承载。
 *
 * dependencyKeys 契约：部件声明它依赖的**参数键**与**上游部件路径**（如 windows 依赖
 * deck、deck 依赖 hull），使「参数变更 → 只重建依赖部件」（RFC §12 E02）可在数据层断言；
 * 声明是生成器的优化线索（RFC §3.3），正确性仍以实际输出签名（geometryDigest）兜底。
 *
 * 确定性：构建过程无随机、无时钟、无环境读取；digest 输入全为格点整数 canonical JSON
 * （见 mesh.ts 文件头）。同参数/seed/builder 版本重复构建 ⇒ manifest 逐字节一致（E01）。
 * 颜色等外观参数不进几何 digest（E03：仅改 hullColor ⇒ geometryDigest 不变）。
 *
 * 落点依据见 mesh.ts 文件头：共享包 asset-runtime 的纯数学内核，不 import three / apps。
 */

import {
  ASSET_RECIPE_V1_LIMITS, buildDigestV1, canonicalDigest, recipeDigestV1, validateBuiltAssetManifestV1,
  type BuiltAssetManifestV1, type DigestV1, type GeneratorDescriptorV1,
  type PartDescriptorV1, type ProceduralAssetRecipeV1, type Result,
} from "@oh-agent/city-sdk";
import {
  PROCEDURAL_KERNEL_V1_LIMITS, geometryDigestV1, meshBoundsMetersV1, meshDefectV1,
  type ProceduralMeshV1,
} from "./mesh";

/** 构建器版本：随内核几何编码/语义变化而递增，进 cache key（RFC §3.2）。
 * 与 PROC-01 测试夹具的示例值保持同一命名约定。 */
export const PROCEDURAL_BUILDER_VERSION_V1 = "proc-kernel-0.1.0";

const identifierPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

const fail = (code: string, path: string, message: string): Result<never> => ({
  ok: false,
  diagnostics: [{ code, severity: "error", path, message }],
});

/** 生成器向内核提交部件的规格：path 是声明路径（必须出现在 generator.parts 声明里），
 * arrayIndex 标记线性阵列实例（进 partKey 派生），dependsOn 列参数键与上游部件路径。 */
export interface ProceduralPartSpecV1 {
  readonly path: string;
  readonly mesh: ProceduralMeshV1;
  readonly materialSlot: string;
  readonly dependsOn?: readonly string[];
  readonly arrayIndex?: number;
}

/** 构建上下文：只暴露规范化参数、seed 与受控的部件提交口（RFC §4 API 约束 1 的
 * 最小内核版：无文件系统/网络/宿主能力；渲染器与原生 three 不在此暴露）。 */
export interface ProceduralBuildContextV1 {
  readonly parameters: Readonly<Record<string, string | number | boolean>>;
  readonly seed: number;
  readonly addPart: (spec: ProceduralPartSpecV1) => void;
}

export type ProceduralBuildFunctionV1 = (ctx: ProceduralBuildContextV1) => void;

/** 单个已构建部件：PROC-01 的 PartDescriptorV1 + 参与摘要的格点网格本体（供渲染桥接）。 */
export interface ProceduralBuiltPartV1 {
  readonly descriptor: PartDescriptorV1;
  readonly mesh: ProceduralMeshV1;
}

/** 构建产物：manifest 通过 city-sdk validateBuiltAssetManifestV1；buildDigest 即
 * buildDigestV1(manifest)（RFC §3.1 的 Build 身份，不与 generator/asset/entity 身份合并）。 */
export interface ProceduralAssetBuildV1 {
  readonly recipeDigest: DigestV1;
  readonly buildDigest: DigestV1;
  readonly manifest: BuiltAssetManifestV1;
  readonly parts: readonly ProceduralBuiltPartV1[];
}

/** partKey 派生（纯函数，稳定契约见文件头）：生成器 id + 声明路径 [+ 数组索引]。
 * id/path 均为 bounded identifier（点号分隔），派生结果仍是 PROC-01 合同接受的
 * bounded identifier（城侧校验 partKey 用同一字符集）。 */
export function derivePartKeyV1(generatorId: string, path: string, arrayIndex?: number): string {
  return arrayIndex === undefined ? `${generatorId}.${path}` : `${generatorId}.${path}.${arrayIndex}`;
}

const declaredParts = (generator: GeneratorDescriptorV1): ReadonlyMap<string, string> =>
  new Map(generator.parts.map(part => [part.partKey, part.materialSlot] as const));

function buildDiagnosticsRecipe(recipe: ProceduralAssetRecipeV1, generator: GeneratorDescriptorV1): Result<null> {
  const g = recipe.generator;
  if (g.id !== generator.id || g.version !== generator.version
    || g.sourceDigest !== generator.sourceDigest || g.apiVersion !== generator.apiVersion) {
    return fail("procedural_kernel_generator_mismatch", "generator",
      "Recipe generator triple must match the descriptor exactly (id, version, sourceDigest, apiVersion).");
  }
  for (const key of Object.keys(generator.parameterSchema)) {
    if (!Object.hasOwn(recipe.parameters, key)) {
      return fail("procedural_kernel_parameter_missing", `parameters.${key}`,
        "Canonical recipes fill schema defaults; kernel requires every schema parameter to be present.");
    }
  }
  for (const key of Object.keys(recipe.parameters)) {
    if (!Object.hasOwn(generator.parameterSchema, key)) {
      return fail("procedural_kernel_parameter_unknown", `parameters.${key}`,
        "Recipe parameter is not declared by the generator schema.");
    }
  }
  return { ok: true, value: null, diagnostics: [] };
}

/** 确定性构建入口。步骤：绑定与参数防御性核对 → 受信构建函数在受控上下文里提交部件 →
 * 逐部件结构/预算/声明核对 → 派生 PartDescriptorV1 → 组装并通过 PROC-01 manifest 校验。
 * 任何失败都是带 diagnostics 的受控拒绝；生成器抛出的异常统一转 procedural_kernel_build_threw。 */
export function buildProceduralAssetV1(
  recipe: ProceduralAssetRecipeV1,
  generator: GeneratorDescriptorV1,
  build: ProceduralBuildFunctionV1,
): Result<ProceduralAssetBuildV1> {
  const binding = buildDiagnosticsRecipe(recipe, generator);
  if (!binding.ok) return binding;

  const declared = declaredParts(generator);
  const specs: ProceduralPartSpecV1[] = [];
  const ctx: ProceduralBuildContextV1 = {
    parameters: recipe.parameters,
    seed: recipe.seed,
    addPart: (spec: ProceduralPartSpecV1) => { specs.push(spec); },
  };
  try {
    build(ctx);
  } catch (error) {
    return fail("procedural_kernel_build_threw", "build",
      `Generator build threw: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (specs.length === 0) {
    return fail("procedural_kernel_empty", "parts", "A build must emit at least one part.");
  }
  if (specs.length > ASSET_RECIPE_V1_LIMITS.maxParts) {
    return fail("procedural_kernel_budget_exceeded", "parts", "Part count exceeds the version 1 manifest budget.");
  }

  const seenKeys = new Set<string>();
  const parts: ProceduralBuiltPartV1[] = [];
  let triangles = 0;
  const slots = new Set<string>();
  for (const [index, spec] of specs.entries()) {
    const path = `parts[${index}]`;
    if (!identifierPattern.test(spec.path)) {
      return fail("procedural_kernel_part_invalid", `${path}.path`, "Part path must be a bounded identifier.");
    }
    const declaredSlot = declared.get(spec.path);
    if (declaredSlot === undefined) {
      return fail("procedural_kernel_part_undeclared", `${path}.path`,
        `Part path "${spec.path}" is not declared by the generator descriptor.`);
    }
    if (spec.materialSlot !== declaredSlot) {
      return fail("procedural_kernel_part_slot_mismatch", `${path}.materialSlot`,
        `Material slot must match the declaration for part path "${spec.path}".`);
    }
    if (spec.arrayIndex !== undefined && (!Number.isSafeInteger(spec.arrayIndex) || spec.arrayIndex < 0 || spec.arrayIndex > 4095)) {
      return fail("procedural_kernel_part_invalid", `${path}.arrayIndex`, "Array index must be a bounded non-negative integer.");
    }
    const defect = meshDefectV1(spec.mesh);
    if (defect !== null) {
      return fail("procedural_kernel_mesh_invalid", path, `Part mesh is not a valid version 1 lattice mesh: ${defect}`);
    }
    const partKey = derivePartKeyV1(generator.id, spec.path, spec.arrayIndex);
    if (seenKeys.has(partKey)) {
      return fail("procedural_kernel_part_duplicate", `${path}.partKey`, `Derived part key "${partKey}" is duplicated within the build.`);
    }
    seenKeys.add(partKey);
    const declaredDependencies = spec.dependsOn ?? [];
    if (new Set(declaredDependencies).size !== declaredDependencies.length) {
      return fail("procedural_kernel_part_invalid", `${path}.dependencyKeys`, "Dependency keys must be unique (declarations are intentional, not deduped silently).");
    }
    const dependencyKeys = [...declaredDependencies].sort();
    for (const key of dependencyKeys) {
      if (!identifierPattern.test(key)) {
        return fail("procedural_kernel_part_invalid", `${path}.dependencyKeys`, "Dependency keys must be bounded identifiers.");
      }
    }
    triangles += spec.mesh.indices.length / 3;
    slots.add(spec.materialSlot);
    parts.push(Object.freeze({
      descriptor: Object.freeze({
        partKey,
        geometryDigest: geometryDigestV1(spec.mesh),
        materialSlot: spec.materialSlot,
        bounds: Object.freeze(meshBoundsMetersV1(spec.mesh)),
        dependencyKeys: Object.freeze(dependencyKeys),
      }),
      mesh: Object.freeze(spec.mesh),
    }));
    if (triangles > PROCEDURAL_KERNEL_V1_LIMITS.maxTrianglesTotal) {
      return fail("procedural_kernel_budget_exceeded", path,
        "Total triangle estimate exceeds the version 1 kernel budget (RFC §9.1 standard profile).");
    }
  }

  const manifestInput: BuiltAssetManifestV1 = {
    recipeDigest: recipeDigestV1(recipe),
    builderVersion: PROCEDURAL_BUILDER_VERSION_V1,
    // 几何载荷身份：部件键 + 几何摘要 + 三角形数（键序无关 canonical，数组序即装配拓扑序）。
    artifactDigest: artifactDigestV1(parts, triangles),
    modelFormat: "internal-mesh-package",
    sourcePreserved: true,
    parts: parts.map(part => part.descriptor),
    triangles,
    drawCallsEstimated: slots.size,
    validationReportDigest: validationReportDigestV1(parts, triangles),
  };
  const checked = validateBuiltAssetManifestV1(manifestInput);
  if (!checked.ok) return checked;
  const manifest = checked.value;
  return {
    ok: true,
    diagnostics: [],
    value: Object.freeze({
      recipeDigest: manifest.recipeDigest,
      buildDigest: buildDigestV1(manifest),
      manifest,
      parts,
    }),
  };
}

function artifactDigestV1(parts: readonly ProceduralBuiltPartV1[], triangles: number): DigestV1 {
  // 几何载荷身份：对「部件键 + 部件几何摘要 + 三角形数」清单求 canonical sha256（city-sdk
  // canonicalDigest；数组序即装配拓扑序，与 PROC-01 的 parts 顺序语义一致）。
  return canonicalDigest({
    schemaVersion: 1,
    parts: parts.map(part => ({ partKey: part.descriptor.partKey, geometryDigest: part.descriptor.geometryDigest })),
    triangles,
  });
}

function validationReportDigestV1(parts: readonly ProceduralBuiltPartV1[], triangles: number): DigestV1 {
  // 验证报告摘要：内核在组装 manifest 前实际执行的检查（几何合法性、partKey 唯一、声明
  // 匹配）与量化编码、三角形总数一起进入 digest，验证证据与构建产物同源不可变。
  return canonicalDigest({
    builderVersion: PROCEDURAL_BUILDER_VERSION_V1,
    quantization: PROCEDURAL_KERNEL_V1_LIMITS.quantization,
    checks: { latticeIntegers: true, boundsFinite: true, partKeysUnique: true, declarationsMatched: true },
    triangles,
    parts: parts.length,
  });
}
