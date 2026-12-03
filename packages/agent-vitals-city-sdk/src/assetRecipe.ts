/**
 * 程序化资产配方与不可变构建（PROC-01「合同与目录」，RFC §3「数据模型：Asset Recipe +
 * Immutable Build」的纯合同层）。
 *
 * 本文件只落三件事，与 RFC §11 PROC-01 完成标准一一对应：
 *   1. Recipe / Build / Part 三层数据形状与受控校验（validate*：canonical JSON + 字节预算 +
 *      逐字段 only/num/id 检查 + diagnostics code，写法对齐 worldPlanPatch.validateWorldPlanPatch；
 *      参数无效一律受控拒绝，不静默修正——RFC §3.2 规定的「参数默认值填充」是唯一的规范化步骤）。
 *   2. Generator Registry（纯注册/查找/枚举的值对象）：条目按 (id, version) 稳定排序，
 *      digest 对排序后的条目 canonical JSON 求 sha256，注册顺序不影响 digest；同一 (id, version)
 *      只有逐字节一致的重复注册才幂等通过，否则受控拒绝（RFC §3.2「发布后的源不可被就地覆盖」）。
 *   3. 与 Scene V2 AssetRef 的兼容适配：official 工厂引用 ↔ recipe 引用互转；GLB——Scene V2 里
 *      kind:"model" 的包引用——按 RFC §10 不做参数化逆映射（只可实例化，不谎称可逆向参数修改）。
 *
 * 边界（RFC §11.1）：数据合同和纯校验，不 import Three.js / apps/* / 文件系统，
 * 也不执行任何生成器代码——几何构建属 PROC-02/03 的隔离构建层。
 */

import { canonicalJson } from "./package";
import { canonicalDigest, sha256Text } from "./digest";
import type { DigestV1 } from "./contracts";
import type { DiagnosticV1, Result } from "./types";
import type { SceneAssetRefV2 } from "./sceneV2";
import {
  OFFICIAL_ASSET_FACTORIES_V1, resolveSceneAssetFactoryV1,
  type CreatorAssetFactoryV1,
} from "./creatorAssetFactories";

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const only = (v: Record<string, unknown>, allowed: readonly string[]) => Object.keys(v).every(key => allowed.includes(key));
const exactKeys = (v: Record<string, unknown>, keys: readonly string[]) => only(v, keys) && Object.keys(v).length === keys.length;
const identifier = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(v);
const boundedVersion = (v: unknown): v is string => identifier(v) && v.length <= 64;
const sha256Digest = (v: unknown): v is string => typeof v === "string" && /^sha256:[a-f0-9]{64}$/.test(v);
const integer = (v: unknown, min: number, max: number) => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const num = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const text = (v: unknown) => typeof v === "string" && v.length > 0 && new TextEncoder().encode(v).length <= 128 && !/\p{Cc}/u.test(v);
const fail = (code: string, path: string, message: string): Result<never> => ({ ok: false, diagnostics: [{ code, severity: "error", path, message } as DiagnosticV1] });
const ok = <T>(value: T): Result<T> => ({ ok: true, value, diagnostics: [] });

/** 版本 1 合同的硬预算。parts 上限取 RFC §9.1 standard profile（≤ 250 parts）向上取整；
 * 配方 canonical 字节预算给 64 KiB——RFC §9.1 的 tiny-code 目标是「源码+配方 ≤ 10 KiB」，
 * 合同层只拦明显越界，具体档位预算由构建层按 profile 收紧。 */
export const ASSET_RECIPE_V1_LIMITS = Object.freeze({
  maxCanonicalBytes: 64 * 1024,
  maxParameterKeys: 16,
  maxDependencies: 32,
  maxParts: 256,
  maxPartDependencyKeys: 16,
  maxRegistryEntries: 512,
});

/** 参数规则（RFC §3.3）：类型 + 默认值 + 范围 + affects 依赖部件线索。affects 只是生成器
 * 声明的优化线索，消费方不得用它跳过正确性验证（RFC §3.3 原文约束）；配方校验不接受
 * 无 schema 的自由参数。 */
export type AssetRecipeParameterRuleV1 =
  | Readonly<{ type: "number"; unit?: "m"; min?: number; max?: number; default?: number; affects?: readonly string[] }>
  | Readonly<{ type: "integer"; unit?: "m"; min?: number; max?: number; default?: number; affects?: readonly string[] }>
  | Readonly<{ type: "string"; maxLength?: number; pattern?: string; default?: string; affects?: readonly string[] }>
  | Readonly<{ type: "color"; default?: string; affects?: readonly string[] }>
  | Readonly<{ type: "boolean"; default?: boolean; affects?: readonly string[] }>;

/** 生成器侧的输出部件声明（RFC §1：官方 Factory 注册成资产生成器目录时要「声明参数
 * schema、输出部件及依赖」）。PROC-01 只承载声明本身；partKey 与真实几何的对应校验
 * 属 PROC-02 的构建内核，因此声明表允许为空（官方 builtin 工厂尚未声明部件）。 */
export interface PartDeclarationV1 {
  readonly partKey: string;
  readonly materialSlot: string;
}

/** 构建产物里的部件（RFC §3 BuiltAssetManifestV1.parts 内联形状的具名提取）。bounds 是
 * [minX,minY,minZ,maxX,maxY,maxZ] 六元组；dependencyKeys 声明该部件依赖哪些参数键，
 * 供后续「参数变更 → 局部重建」的依赖 Diff（RFC §7）做静态线索。 */
export interface PartDescriptorV1 {
  readonly partKey: string;
  readonly geometryDigest: DigestV1;
  readonly materialSlot: string;
  readonly bounds: readonly [number, number, number, number, number, number];
  readonly dependencyKeys: readonly string[];
}

/** 生成器目录条目：RFC §3.1 的 Generator 身份（id@version + 不可变 sourceDigest）+
 * RFC §3.3 参数 schema + RFC §1 输出部件声明。id/version/sourceDigest 三元组一起构成
 * 可复建锚点，禁止合并成单一字符串使用（RFC §3.1「不得把四种身份合成一个字符串」）。 */
export interface GeneratorDescriptorV1 {
  readonly id: string;
  readonly version: string;
  readonly sourceDigest: DigestV1;
  readonly apiVersion: string;
  readonly name: string;
  readonly parameterSchema: Readonly<Record<string, AssetRecipeParameterRuleV1>>;
  readonly parts: readonly PartDeclarationV1[];
}

/** 参数化配方（RFC §3 ProceduralAssetRecipeV1 原文形状）。RFC 把 parameters 写作
 * Record<string, unknown>，但同时要求「经过独立 schema 校验及规范化」——本合同的规范化
 * 输出只会是 string|number|boolean 三类 JSON 标量（配色是 #RRGGBB 字符串），因此与
 * Scene V2 的 Parameters 同形收窄，canonical JSON 由此保持全函数。 */
export interface ProceduralAssetRecipeV1 {
  readonly schemaVersion: 1;
  readonly assetId: string;
  readonly generator: Readonly<{ id: string; version: string; sourceDigest: DigestV1; apiVersion: string }>;
  readonly parameters: Readonly<Record<string, string | number | boolean>>;
  readonly seed: number;
  readonly units: "meters";
  readonly coordinateSystem: "y-up";
  readonly dependencies: readonly string[];
}

/** 不可变构建清单（RFC §3 BuiltAssetManifestV1 原文形状）。buildDigest 不落字段：构建身份
 * 由 buildDigestV1() 对整份 canonical 清单求 sha256 得出，避免「自报身份」与「实算身份」
 * 分叉；来源 recipe digest 经 recipeDigest 字段传递，canonical 化参数随 recipeDigest 间接
 * 钉住（RFC §3.2：配方先校验、填充默认值、键排序后再求摘要）。 */
export interface BuiltAssetManifestV1 {
  readonly recipeDigest: DigestV1;
  readonly builderVersion: string;
  readonly artifactDigest: DigestV1;
  readonly modelFormat: "glb" | "internal-mesh-package";
  readonly sourcePreserved: boolean;
  readonly parts: readonly PartDescriptorV1[];
  readonly triangles: number;
  readonly drawCallsEstimated: number;
  readonly validationReportDigest: DigestV1;
}

/** 生成器注册表：纯值对象（无类实例状态）。entries 按 (id, version) 稳定排序并冻结，
 * digest 是排序后条目 canonical JSON 的 sha256——同一组生成器无论注册顺序如何，
 * digest 逐字节一致。 */
export interface GeneratorRegistryV1 {
  readonly entries: readonly GeneratorDescriptorV1[];
  readonly digest: DigestV1;
}

/** Scene V2 的 official 工厂引用形状（kind:"factory"）。GLB 资产在 Scene V2 里是
 * kind:"model" 的包引用，不走本合同。 */
export type SceneFactoryAssetRefV2 = Extract<SceneAssetRefV2, { kind: "factory" }>;

const affectsOk = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.length <= ASSET_RECIPE_V1_LIMITS.maxParts
  && value.every(item => identifier(item)) && new Set(value as string[]).size === value.length;

function parameterRuleOk(name: string, raw: unknown): Result<AssetRecipeParameterRuleV1> {
  const path = `parameterSchema.${name}`;
  if (!obj(raw)) return fail("asset_recipe_generator_invalid", path, "Each parameter rule must be a plain object.");
  if (raw.affects !== undefined && !affectsOk(raw.affects)) {
    return fail("asset_recipe_generator_invalid", `${path}.affects`, "affects must be a unique list of bounded part-key tokens.");
  }
  const affects = raw.affects === undefined ? undefined : Object.freeze([...raw.affects as readonly string[]]);
  switch (raw.type) {
    case "number":
    case "integer": {
      if (!only(raw, ["type", "unit", "min", "max", "default", "affects"])) return fail("asset_recipe_generator_invalid", path, "Numeric rules accept type, unit, min, max, default and affects only.");
      if (raw.unit !== undefined && raw.unit !== "m") return fail("asset_recipe_generator_invalid", `${path}.unit`, "Version 1 supports meters only.");
      if ((raw.min !== undefined && !Number.isFinite(raw.min)) || (raw.max !== undefined && !Number.isFinite(raw.max))) {
        return fail("asset_recipe_generator_invalid", path, "Rule bounds must be finite numbers.");
      }
      if (raw.min !== undefined && raw.max !== undefined && (raw.min as number) > (raw.max as number)) {
        return fail("asset_recipe_generator_invalid", path, "Rule min must not exceed max.");
      }
      if (raw.default !== undefined) {
        const valid = raw.type === "integer" ? Number.isSafeInteger(raw.default) : Number.isFinite(raw.default);
        if (!valid || (raw.min !== undefined && (raw.default as number) < (raw.min as number)) || (raw.max !== undefined && (raw.default as number) > (raw.max as number))) {
          return fail("asset_recipe_generator_invalid", `${path}.default`, "Rule default must satisfy its own bounds.");
        }
      }
      return ok(Object.freeze({
        type: raw.type as "number" | "integer",
        ...(raw.unit !== undefined && { unit: "m" as const }),
        ...(raw.min !== undefined && { min: raw.min as number }),
        ...(raw.max !== undefined && { max: raw.max as number }),
        ...(raw.default !== undefined && { default: raw.default as number }),
        ...(affects !== undefined && { affects }),
      }));
    }
    case "string": {
      if (!only(raw, ["type", "maxLength", "pattern", "default", "affects"])) return fail("asset_recipe_generator_invalid", path, "String rules accept type, maxLength, pattern, default and affects only.");
      if (raw.maxLength !== undefined && (!Number.isSafeInteger(raw.maxLength) || (raw.maxLength as number) < 1 || (raw.maxLength as number) > 1024)) {
        return fail("asset_recipe_generator_invalid", `${path}.maxLength`, "maxLength must be a bounded positive integer.");
      }
      if (raw.pattern !== undefined && (typeof raw.pattern !== "string" || raw.pattern.length > 256)) {
        return fail("asset_recipe_generator_invalid", `${path}.pattern`, "pattern must be a bounded string.");
      }
      if (typeof raw.pattern === "string") { try { new RegExp(raw.pattern); } catch { return fail("asset_recipe_generator_invalid", `${path}.pattern`, "pattern must compile as a regular expression."); } }
      if (raw.default !== undefined) {
        const maxLength = typeof raw.maxLength === "number" ? raw.maxLength : 128;
        const valid = typeof raw.default === "string" && raw.default.length <= maxLength && !/\p{Cc}/u.test(raw.default)
          && (typeof raw.pattern !== "string" || new RegExp(raw.pattern).test(raw.default));
        if (!valid) return fail("asset_recipe_generator_invalid", `${path}.default`, "Rule default must satisfy its own pattern and maxLength.");
      }
      return ok(Object.freeze({
        type: "string" as const,
        ...(raw.maxLength !== undefined && { maxLength: raw.maxLength as number }),
        ...(raw.pattern !== undefined && { pattern: raw.pattern as string }),
        ...(raw.default !== undefined && { default: raw.default as string }),
        ...(affects !== undefined && { affects }),
      }));
    }
    case "color": {
      if (!only(raw, ["type", "default", "affects"])) return fail("asset_recipe_generator_invalid", path, "Color rules accept type, default and affects only.");
      if (raw.default !== undefined && (typeof raw.default !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(raw.default))) {
        return fail("asset_recipe_generator_invalid", `${path}.default`, "Color defaults must be #RRGGBB strings.");
      }
      return ok(Object.freeze({
        type: "color" as const,
        ...(raw.default !== undefined && { default: raw.default as string }),
        ...(affects !== undefined && { affects }),
      }));
    }
    case "boolean": {
      if (!only(raw, ["type", "default", "affects"])) return fail("asset_recipe_generator_invalid", path, "Boolean rules accept type, default and affects only.");
      if (raw.default !== undefined && typeof raw.default !== "boolean") {
        return fail("asset_recipe_generator_invalid", `${path}.default`, "Boolean defaults must be booleans.");
      }
      return ok(Object.freeze({
        type: "boolean" as const,
        ...(raw.default !== undefined && { default: raw.default as boolean }),
        ...(affects !== undefined && { affects }),
      }));
    }
    default:
      return fail("asset_recipe_generator_invalid", `${path}.type`, "Parameter rules must declare a supported version 1 type.");
  }
}

/** 受控校验一个生成器目录条目（registerGeneratorV1 的唯一入口检查）：身份、digest 格式、
 * 逐条参数规则与部件声明都过一遍，任何越界都以 diagnostics 拒绝。 */
export function validateGeneratorDescriptorV1(input: unknown): Result<GeneratorDescriptorV1> {
  let raw: string, value: unknown;
  try { raw = canonicalJson(input); value = JSON.parse(raw); }
  catch { return fail("asset_recipe_generator_invalid", "$", "Generator descriptor must be finite plain JSON."); }
  if (new TextEncoder().encode(raw).length > ASSET_RECIPE_V1_LIMITS.maxCanonicalBytes) {
    return fail("asset_recipe_budget_exceeded", "$", "Generator descriptor exceeds the version 1 canonical byte budget.");
  }
  if (!obj(value) || !exactKeys(value, ["id", "version", "sourceDigest", "apiVersion", "name", "parameterSchema", "parts"])) {
    return fail("asset_recipe_generator_invalid", "$", "Generator descriptor must contain exactly the version 1 fields.");
  }
  if (!identifier(value.id) || !boundedVersion(value.version) || !sha256Digest(value.sourceDigest)
    || !boundedVersion(value.apiVersion) || !text(value.name)) {
    return fail("asset_recipe_generator_invalid", "$", "Generator identity requires a bounded ID, version, apiVersion, sha256 source digest and display name.");
  }
  if (!obj(value.parameterSchema) || Object.keys(value.parameterSchema).length > ASSET_RECIPE_V1_LIMITS.maxParameterKeys) {
    return fail("asset_recipe_generator_invalid", "parameterSchema", "Parameter schema must be a bounded plain record.");
  }
  const parameterSchema: Record<string, AssetRecipeParameterRuleV1> = {};
  for (const [name, rule] of Object.entries(value.parameterSchema)) {
    if (!identifier(name)) return fail("asset_recipe_generator_invalid", `parameterSchema.${name}`, "Parameter keys must be bounded identifiers.");
    const checked = parameterRuleOk(name, rule);
    if (!checked.ok) return checked;
    parameterSchema[name] = checked.value;
  }
  if (!Array.isArray(value.parts) || value.parts.length > ASSET_RECIPE_V1_LIMITS.maxParts) {
    return fail("asset_recipe_generator_invalid", "parts", "Part declarations must be a bounded list.");
  }
  const partKeys = new Set<string>();
  const parts: PartDeclarationV1[] = [];
  for (const [index, raw] of value.parts.entries()) {
    if (!obj(raw) || !exactKeys(raw, ["partKey", "materialSlot"]) || !identifier(raw.partKey) || !identifier(raw.materialSlot)) {
      return fail("asset_recipe_generator_invalid", `parts[${index}]`, "Each declared part needs a bounded partKey and materialSlot.");
    }
    if (partKeys.has(raw.partKey)) return fail("asset_recipe_generator_invalid", `parts[${index}].partKey`, "Declared part keys must be unique.");
    partKeys.add(raw.partKey);
    parts.push(Object.freeze({ partKey: raw.partKey as string, materialSlot: raw.materialSlot as string }));
  }
  return ok(Object.freeze({
    id: value.id as string, version: value.version as string, sourceDigest: value.sourceDigest as string,
    apiVersion: value.apiVersion as string, name: value.name as string,
    parameterSchema: Object.freeze(parameterSchema), parts: Object.freeze(parts),
  }));
}

const sortDescriptors = (entries: readonly GeneratorDescriptorV1[]): GeneratorDescriptorV1[] =>
  [...entries].sort((a, b) => a.id === b.id ? (a.version < b.version ? -1 : a.version > b.version ? 1 : 0) : a.id < b.id ? -1 : 1);
const digestRegistry = (entries: readonly GeneratorDescriptorV1[]): DigestV1 => sha256Text(canonicalJson(entries));

export function createGeneratorRegistryV1(): GeneratorRegistryV1 {
  return Object.freeze({ entries: Object.freeze([]), digest: digestRegistry([]) });
}

/** 注册一个生成器条目：先受控校验，再按 (id, version) 冲突检查。同一身份只有逐字节一致的
 * 重复注册幂等通过（返回原注册表）；不同内容一律 asset_recipe_generator_conflict——
 * 发布后的源不可被就地覆盖（RFC §3.2）。 */
export function registerGeneratorV1(registry: GeneratorRegistryV1, input: unknown): Result<GeneratorRegistryV1> {
  if (registry.entries.length >= ASSET_RECIPE_V1_LIMITS.maxRegistryEntries) {
    return fail("asset_recipe_registry_full", "registry", "The generator registry is full.");
  }
  const checked = validateGeneratorDescriptorV1(input);
  if (!checked.ok) return checked;
  const descriptor = checked.value;
  const existing = registry.entries.find(entry => entry.id === descriptor.id && entry.version === descriptor.version);
  if (existing) {
    if (canonicalJson(existing) === canonicalJson(descriptor)) return ok(registry);
    return fail("asset_recipe_generator_conflict", "generator", "A different generator with the same ID and version is already registered.");
  }
  const entries = Object.freeze(sortDescriptors([...registry.entries, descriptor]));
  return ok(Object.freeze({ entries, digest: digestRegistry(entries) }));
}

/** 精确查找：ID + version 都必须匹配；不做模糊「latest」解析（RFC §3：依赖不允许漂移）。 */
export function findGeneratorV1(registry: GeneratorRegistryV1, id: string, version: string): GeneratorDescriptorV1 | undefined {
  return registry.entries.find(entry => entry.id === id && entry.version === version);
}

/** 枚举：entries 已按 (id, version) 排序冻结，直接暴露即可保证遍历稳定。 */
export function listGeneratorsV1(registry: GeneratorRegistryV1): readonly GeneratorDescriptorV1[] {
  return registry.entries;
}

function parameterValueOk(rule: AssetRecipeParameterRuleV1, value: unknown): boolean {
  switch (rule.type) {
    case "number":
      return num(value, rule.min ?? -Infinity, rule.max ?? Infinity);
    case "integer":
      return integer(value, rule.min ?? -Number.MAX_SAFE_INTEGER, rule.max ?? Number.MAX_SAFE_INTEGER);
    case "string":
      return typeof value === "string" && value.length <= (rule.maxLength ?? 128) && !/\p{Cc}/u.test(value)
        && (rule.pattern === undefined || new RegExp(rule.pattern).test(value));
    case "color":
      return typeof value === "string" && /^#[0-9A-Fa-f]{6}$/.test(value);
    case "boolean":
      return typeof value === "boolean";
  }
}

/** 受控校验一份程序化配方（RFC §3.2 顺序：schema 校验 → 参数默认值填充 → 键排序 → 求摘要）。
 * 生成器三元组（id/version/sourceDigest/apiVersion）必须与注册表条目精确匹配；参数键必须在
 * 生成器 schema 内、值必须满足规则、缺省且无 default 的参数显式报错——绝不静默补零。
 * 返回值是 detachment 后的冻结副本，其 canonical JSON 即 recipeDigestV1 的输入。 */
export function validateProceduralAssetRecipeV1(input: unknown, registry: GeneratorRegistryV1): Result<ProceduralAssetRecipeV1> {
  let raw: string, value: unknown;
  try { raw = canonicalJson(input); value = JSON.parse(raw); }
  catch { return fail("asset_recipe_invalid_shape", "$", "Recipe must be finite plain JSON."); }
  if (new TextEncoder().encode(raw).length > ASSET_RECIPE_V1_LIMITS.maxCanonicalBytes) {
    return fail("asset_recipe_budget_exceeded", "$", "Recipe exceeds the version 1 canonical byte budget.");
  }
  if (!obj(value) || !exactKeys(value, ["schemaVersion", "assetId", "generator", "parameters", "seed", "units", "coordinateSystem", "dependencies"])) {
    return fail("asset_recipe_invalid_shape", "$", "Recipe must contain exactly the version 1 recipe fields.");
  }
  if (value.schemaVersion !== 1 || value.units !== "meters" || value.coordinateSystem !== "y-up") {
    return fail("asset_recipe_invalid_shape", "$", "Only version 1 meters/y-up recipes are supported.");
  }
  if (!identifier(value.assetId)) return fail("asset_recipe_identity_invalid", "assetId", "Asset ID must be a bounded identifier distinct from entity IDs.");
  if (!integer(value.seed, 0, 0xffffffff)) return fail("asset_recipe_seed_invalid", "seed", "Seed must be a 32-bit unsigned integer; seedless recipes are rejected (RFC §3).");
  if (!obj(value.generator) || !exactKeys(value.generator, ["id", "version", "sourceDigest", "apiVersion"])
    || !identifier(value.generator.id) || !boundedVersion(value.generator.version)
    || !sha256Digest(value.generator.sourceDigest) || !boundedVersion(value.generator.apiVersion)) {
    return fail("asset_recipe_generator_invalid", "generator", "Generator requires a bounded ID, version, apiVersion and sha256 source digest.");
  }
  const generator = findGeneratorV1(registry, value.generator.id, value.generator.version);
  if (!generator || generator.sourceDigest !== value.generator.sourceDigest || generator.apiVersion !== value.generator.apiVersion) {
    return fail("asset_recipe_generator_unavailable", "generator", "Recipe generator must match a registered descriptor by ID, version, source digest and API version.");
  }
  if (!obj(value.parameters) || Object.keys(value.parameters).length > ASSET_RECIPE_V1_LIMITS.maxParameterKeys) {
    return fail("asset_recipe_parameter_invalid", "parameters", "Parameters must be a bounded plain record.");
  }
  for (const key of Object.keys(value.parameters)) {
    if (!Object.hasOwn(generator.parameterSchema, key)) {
      return fail("asset_recipe_parameter_unknown", `parameters.${key}`, "Parameter is not declared by the generator schema.");
    }
  }
  const parameters: Record<string, string | number | boolean> = {};
  for (const [key, rule] of Object.entries(generator.parameterSchema)) {
    const supplied = Object.hasOwn(value.parameters, key) ? value.parameters[key] : undefined;
    if (supplied === undefined) {
      if (rule.default === undefined) {
        return fail("asset_recipe_parameter_missing", `parameters.${key}`, `Parameter "${key}" is required and declares no default.`);
      }
      parameters[key] = rule.default;
      continue;
    }
    if (!parameterValueOk(rule, supplied)) {
      return fail("asset_recipe_parameter_invalid", `parameters.${key}`, `Parameter "${key}" violates its declared schema rule.`);
    }
    parameters[key] = supplied as string | number | boolean;
  }
  if (!Array.isArray(value.dependencies) || value.dependencies.length > ASSET_RECIPE_V1_LIMITS.maxDependencies
    || !value.dependencies.every(item => identifier(item) && item !== "latest" && !item.endsWith("@latest"))
    || new Set(value.dependencies as string[]).size !== value.dependencies.length) {
    return fail("asset_recipe_dependency_invalid", "dependencies", "Dependencies must be unique bounded identifiers pinned to exact versions; drifting to latest is not allowed.");
  }
  return ok(Object.freeze({
    schemaVersion: 1,
    assetId: value.assetId as string,
    generator: Object.freeze({
      id: value.generator.id as string, version: value.generator.version as string,
      sourceDigest: value.generator.sourceDigest as string, apiVersion: value.generator.apiVersion as string,
    }),
    parameters: Object.freeze(parameters),
    seed: value.seed as number,
    units: "meters" as const,
    coordinateSystem: "y-up" as const,
    dependencies: Object.freeze([...value.dependencies] as string[]),
  }));
}

/** 规范化配方摘要：对（已校验）配方的 canonical JSON 求 sha256。键序无关：同一配方无论
 * 字段/参数以什么顺序构造，摘要逐字节一致；digest 的输入是校验后的规范化值，不是调用方
 * 原始对象。 */
export function recipeDigestV1(recipe: ProceduralAssetRecipeV1): DigestV1 {
  return canonicalDigest(recipe);
}

/** 受控校验一份不可变构建清单（RFC §3 BuiltAssetManifestV1）。给出 expectedRecipeDigest 时
 * 额外钉住来源配方（候选/构建错帧必须拒绝，RFC §7 receipt 语义的合同层前奏）。 */
export function validateBuiltAssetManifestV1(input: unknown, expectedRecipeDigest?: DigestV1): Result<BuiltAssetManifestV1> {
  let raw: string, value: unknown;
  try { raw = canonicalJson(input); value = JSON.parse(raw); }
  catch { return fail("asset_recipe_build_invalid", "$", "Build manifest must be finite plain JSON."); }
  if (new TextEncoder().encode(raw).length > ASSET_RECIPE_V1_LIMITS.maxCanonicalBytes) {
    return fail("asset_recipe_budget_exceeded", "$", "Build manifest exceeds the version 1 canonical byte budget.");
  }
  if (!obj(value) || !exactKeys(value, ["recipeDigest", "builderVersion", "artifactDigest", "modelFormat", "sourcePreserved", "parts", "triangles", "drawCallsEstimated", "validationReportDigest"])) {
    return fail("asset_recipe_build_invalid", "$", "Build manifest must contain exactly the version 1 fields.");
  }
  if (!sha256Digest(value.recipeDigest) || !sha256Digest(value.artifactDigest) || !sha256Digest(value.validationReportDigest)
    || !boundedVersion(value.builderVersion) || (value.modelFormat !== "glb" && value.modelFormat !== "internal-mesh-package")
    || typeof value.sourcePreserved !== "boolean") {
    return fail("asset_recipe_build_invalid", "$", "Build identity requires sha256 digests, a bounded builder version and a supported model format.");
  }
  if (expectedRecipeDigest !== undefined && value.recipeDigest !== expectedRecipeDigest) {
    return fail("asset_recipe_build_recipe_mismatch", "recipeDigest", "Build must reference the exact expected recipe digest.");
  }
  if (!Array.isArray(value.parts) || value.parts.length > ASSET_RECIPE_V1_LIMITS.maxParts || value.parts.length === 0) {
    return fail("asset_recipe_build_invalid", "parts", "A build must declare a bounded, non-empty part list.");
  }
  const partKeys = new Set<string>();
  const parts: PartDescriptorV1[] = [];
  for (const [index, raw] of value.parts.entries()) {
    const path = `parts[${index}]`;
    if (!obj(raw) || !exactKeys(raw, ["partKey", "geometryDigest", "materialSlot", "bounds", "dependencyKeys"])
      || !identifier(raw.partKey) || !sha256Digest(raw.geometryDigest) || !identifier(raw.materialSlot)) {
      return fail("asset_recipe_build_invalid", path, "Each part needs a bounded key, sha256 geometry digest and material slot.");
    }
    if (partKeys.has(raw.partKey)) return fail("asset_recipe_build_invalid", `${path}.partKey`, "Part keys must be unique within a build.");
    partKeys.add(raw.partKey);
    const bounds = raw.bounds;
    if (!Array.isArray(bounds) || bounds.length !== 6 || !bounds.every(item => Number.isFinite(item))
      || (bounds[0] as number) > (bounds[3] as number) || (bounds[1] as number) > (bounds[4] as number) || (bounds[2] as number) > (bounds[5] as number)) {
      return fail("asset_recipe_build_invalid", `${path}.bounds`, "Bounds must be six finite numbers ordered min before max per axis.");
    }
    if (!Array.isArray(raw.dependencyKeys) || raw.dependencyKeys.length > ASSET_RECIPE_V1_LIMITS.maxPartDependencyKeys
      || !raw.dependencyKeys.every(item => identifier(item)) || new Set(raw.dependencyKeys as string[]).size !== raw.dependencyKeys.length) {
      return fail("asset_recipe_build_invalid", `${path}.dependencyKeys`, "Dependency keys must be unique bounded parameter identifiers.");
    }
    parts.push(Object.freeze({
      partKey: raw.partKey as string, geometryDigest: raw.geometryDigest as string, materialSlot: raw.materialSlot as string,
      bounds: Object.freeze([...bounds] as [number, number, number, number, number, number]),
      dependencyKeys: Object.freeze([...raw.dependencyKeys] as string[]),
    }));
  }
  if (!integer(value.triangles, 0, Number.MAX_SAFE_INTEGER) || !integer(value.drawCallsEstimated, 0, Number.MAX_SAFE_INTEGER)) {
    return fail("asset_recipe_build_invalid", "$", "Triangle and draw call estimates must be non-negative integers.");
  }
  return ok(Object.freeze({
    recipeDigest: value.recipeDigest as string, builderVersion: value.builderVersion as string,
    artifactDigest: value.artifactDigest as string, modelFormat: value.modelFormat as "glb" | "internal-mesh-package",
    sourcePreserved: value.sourcePreserved as boolean, parts: Object.freeze(parts),
    triangles: value.triangles as number, drawCallsEstimated: value.drawCallsEstimated as number,
    validationReportDigest: value.validationReportDigest as string,
  }));
}

/** 不可变构建身份（RFC §3.1 的 Build 身份）：对整份 canonical 构建清单求 sha256。
 * 同一清单无论键序如何，digest 逐字节一致。 */
export function buildDigestV1(build: BuiltAssetManifestV1): DigestV1 {
  return canonicalDigest(build);
}

/** Creator 工厂参数 schema → 配方参数规则（适配的内部翻译，两个目录共用同一套校验代码路径）。 */
function parameterRuleFromCreatorSchema(rule: CreatorAssetFactoryV1["parameterSchema"]["properties"][string]): AssetRecipeParameterRuleV1 {
  switch (rule.type) {
    case "number":
      return Object.freeze({
        type: "number",
        ...(rule.minimum !== undefined && { min: rule.minimum }),
        ...(rule.maximum !== undefined && { max: rule.maximum }),
        ...(rule.default !== undefined && { default: rule.default }),
      });
    case "string":
      return Object.freeze({
        type: "string",
        ...(rule.maxLength !== undefined && { maxLength: rule.maxLength }),
        ...(rule.pattern !== undefined && { pattern: rule.pattern }),
        ...(rule.default !== undefined && { default: rule.default }),
      });
    case "boolean":
      return Object.freeze({ type: "boolean", ...(rule.default !== undefined && { default: rule.default }) });
  }
}

/** Scene V2 official 工厂引用 → 程序化配方（RFC §14「与现有 Factory/GLB 的兼容映射」）。
 * 引用先经 resolveSceneAssetFactoryV1 用官方目录受控校验（ID/version/digest/参数都不过关
 * 直接拒绝，沿用 Scene V2 诊断码）；generator.sourceDigest 沿用引用 digest（Scene V2 要求
 * 与官方目录逐字节一致，映射因此天然可回写），apiVersion 固定 "1"。seed 必须显式传入：
 * 官方工厂本身无种子，配方合同按 RFC「禁止无种子的环境随机数」要求显式声明，本适配不给
 * 隐式默认值。 */
export function factoryRefToRecipeV1(ref: SceneFactoryAssetRefV2, seed: number, factory?: CreatorAssetFactoryV1): Result<ProceduralAssetRecipeV1> {
  if (!integer(seed, 0, 0xffffffff)) return fail("asset_recipe_seed_invalid", "seed", "Seed must be a 32-bit unsigned integer.");
  const resolved = resolveSceneAssetFactoryV1(ref, factory ? [factory] : OFFICIAL_ASSET_FACTORIES_V1);
  if (!resolved.ok) return { ok: false, diagnostics: resolved.diagnostics };
  const descriptor = validateGeneratorDescriptorV1({
    id: resolved.value.descriptor.id, version: resolved.value.descriptor.version,
    sourceDigest: resolved.value.descriptor.digest, apiVersion: "1",
    name: resolved.value.descriptor.name,
    parameterSchema: Object.fromEntries(Object.entries(resolved.value.descriptor.parameterSchema.properties)
      .map(([key, rule]) => [key, parameterRuleFromCreatorSchema(rule)])),
    parts: [],
  });
  if (!descriptor.ok) return descriptor;
  const registryResult = registerGeneratorV1(createGeneratorRegistryV1(), descriptor.value);
  if (!registryResult.ok) return registryResult;
  const recipe = {
    schemaVersion: 1, assetId: ref.id,
    generator: { id: ref.id, version: ref.version, sourceDigest: ref.digest, apiVersion: "1" },
    parameters: { ...resolved.value.params }, seed,
    units: "meters", coordinateSystem: "y-up", dependencies: [],
  };
  return validateProceduralAssetRecipeV1(recipe, registryResult.value);
}

/** 程序化配方 → Scene V2 official 工厂引用（与 factoryRefToRecipeV1 成对的回写方向）。
 * 只有 generator 三元组与官方目录精确匹配、参数能通过目录 schema 解析的配方可回写；回写
 * 结果的授权仍由 Scene V2 既有 resolveSceneAssetFactoryV1 判定（RFC §3：不改变既有 Scene V2
 * 形状及授权语义）。seed ≠ 0 的配方无法无损表示为无种子的工厂引用，受控拒绝、绝不静默丢
 * 种子；kind:"model" 的 GLB 包引用按 RFC §10 不做参数化逆映射。 */
export function recipeToFactoryAssetRefV1(recipe: ProceduralAssetRecipeV1, catalog: readonly CreatorAssetFactoryV1[] = OFFICIAL_ASSET_FACTORIES_V1): Result<SceneFactoryAssetRefV2> {
  if (recipe.seed !== 0) {
    return fail("asset_recipe_ref_seed_unrepresentable", "seed", "A seeded recipe cannot be represented as a seed-less Scene V2 factory reference.");
  }
  const candidate: SceneFactoryAssetRefV2 = Object.freeze({
    kind: "factory" as const, id: recipe.generator.id, version: recipe.generator.version,
    digest: recipe.generator.sourceDigest, params: { ...recipe.parameters },
  });
  const resolved = resolveSceneAssetFactoryV1(candidate, catalog);
  if (!resolved.ok) {
    return fail("asset_recipe_ref_not_factory_compatible", "generator", "Recipe generator must match the official factory catalog exactly (ID, version, digest) with resolvable parameters.");
  }
  return ok(Object.freeze({ ...candidate, params: resolved.value.params }));
}
