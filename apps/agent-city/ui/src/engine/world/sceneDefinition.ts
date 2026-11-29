/**
 * W05.1 — Scene V2 的运行时定义快照。
 *
 * Reconciler 只能比较「作者定义」，不能比较每帧动画/物理算出来的姿态：
 * 一旦把 derive 后的 pose 写回比较输入，同一架飞机每帧都会被判成「变了」，
 * 整座城市会退化成逐帧全量 Diff。这里因此只读取 Host 校验过的 Authored Definition，
 * 并把每个实体拆成互不相同的组件签名（asset / transform / appearance / behavior / dependencies），
 * 让上层可以只重载真正变了的那一层资源。
 *
 * 这里不新建世界 Schema：输入必须已经是 SDK 的 SceneDraftV2，输出只是它的索引视图。
 * 签名使用 SDK 的 canonicalJson —— 同义字段顺序不能触发变更；数组顺序（objects/paths）
 * 由 Host 的 canonical digest 负责，运行时不偷偷重排后回写。
 */
import {
  canonicalJson,
  computeSceneDigestV2,
  resolveSceneAssetFactoryV1,
  sha256Text,
  validateSceneDraftV2,
  validateSceneFactoryBindingsV2,
  type DiagnosticV1,
  type Result,
  type SceneAssetRefV2,
  type SceneDraftV2,
  type SceneObjectV2,
  type ScenePathV1,
} from "@oh-agent/city-sdk";

export type ComponentSignatures = Readonly<{
  /** 精确资产身份（package/assetId/digest 或 factory id/version/digest）。变了才需要重载。 */
  asset: string;
  /** authored transform。运行时 pose 不在这里。 */
  transform: string;
  /** 实例参数（factory 参数、collider/anchor 形状）。颜色等应在原位应用，不重载几何。 */
  appearance: string;
  /** placement / motion / animation 的 authored 配置。 */
  behavior: string;
  /** 依赖的路径内容（点集 + 插值方式）。路径变了，引用它的实体必须失效采样。 */
  dependencies: string;
}>;

export type SceneEntityParameters = Readonly<Record<string, string | number | boolean>>;

export type SceneEntityDefinition = Readonly<{
  id: string;
  object: SceneObjectV2;
  signatures: ComponentSignatures;
  /** 该实体的 motion/path 依赖；空数组表示无路径依赖。 */
  pathIds: readonly string[];
  /** Factory 解析默认值后的实例参数；GLB 与静态对象为 null。 */
  parameters: SceneEntityParameters | null;
}>;

export type NormalizedWorldScene = Readonly<{
  /** Host/Scene V2 合同里的 canonical digest；receipt 用它绑定候选版本。 */
  sceneDigest: string;
  /** 只由实体与路径内容决定、与 objects[] 排列顺序无关的渲染签名。 */
  renderSignature: string;
  entities: ReadonlyMap<string, SceneEntityDefinition>;
  paths: ReadonlyMap<string, ScenePathV1>;
  pathSignatures: ReadonlyMap<string, string>;
}>;

type FactoryRef = Extract<SceneAssetRefV2, { kind: "factory" }>;

const EMPTY_SIGNATURE = sha256Text("{}");

const diagnostic = (code: string, path: string, message: string): DiagnosticV1 => ({
  code, path, message, severity: "error",
});

const fail = (code: string, path: string, message: string): Result<never> => ({
  ok: false, diagnostics: [diagnostic(code, path, message)],
});

const sortedEntries = <T>(values: Iterable<readonly [string, T]>): Array<readonly [string, T]> =>
  [...values].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

function canonicalHash(value: unknown): string {
  return sha256Text(canonicalJson(value));
}

/** Factory 参数先按目录 schema 补齐默认值，`{}` 与「显式写默认值」才是同一个外观。 */
function factoryParameters(ref: FactoryRef, path: string): Readonly<Record<string, string | number | boolean>> {
  const resolved = resolveSceneAssetFactoryV1(ref);
  if (!resolved.ok) throw new Error(`scene_asset_ref_unresolvable:${path}`);
  return resolved.value.params;
}

function assetIdentity(object: SceneObjectV2): unknown {
  if (object.kind !== "model") return { kind: object.kind };
  const asset = object.asset;
  return asset.kind === "model"
    ? { kind: "model", ref: asset.ref }
    : { kind: "factory", id: asset.id, version: asset.version, digest: asset.digest };
}

function appearanceIdentity(object: SceneObjectV2): string {
  if (object.kind === "model") {
    return object.asset.kind === "factory"
      ? canonicalHash(factoryParameters(object.asset, object.id))
      : EMPTY_SIGNATURE;
  }
  if (object.kind === "collider") return canonicalHash({ shape: object.shape, sizeMeters: object.sizeMeters });
  return canonicalHash({ anchor: object.anchor });
}

function behaviorIdentity(object: SceneObjectV2): string {
  if (object.kind !== "model") return EMPTY_SIGNATURE;
  const components = object.components;
  return canonicalHash({
    placement: components?.placement ?? null,
    motion: components?.motion ?? null,
    animation: components?.animation ?? null,
  });
}

function pathDependencies(pathIds: readonly string[], signatures: ReadonlyMap<string, string>): string {
  if (!pathIds.length) return EMPTY_SIGNATURE;
  return canonicalHash(pathIds.map(id => ({ id, signature: signatures.get(id) ?? null })));
}

function entitySignatures(object: SceneObjectV2, pathSignatures: ReadonlyMap<string, string>): ComponentSignatures {
  const pathIds = object.kind === "model" && object.components?.motion?.kind === "path-follow"
    ? [object.components.motion.pathId]
    : [];
  return {
    asset: canonicalHash(assetIdentity(object)),
    transform: canonicalHash(object.transform),
    appearance: appearanceIdentity(object),
    behavior: behaviorIdentity(object),
    dependencies: pathDependencies(pathIds, pathSignatures),
  };
}

function entitySignature(signatures: ComponentSignatures): string {
  return canonicalHash(signatures);
}

/**
 * 把已验证的 Scene V2 折成按 entityId 索引的定义快照。
 *
 * 调用方必须先跑 `validateSceneDraftV2` + `validateSceneFactoryBindingsV2`；本函数不做
 * 结构校验，只在 factory 目录对不上时抛错（`prepareWorldScene` 会把它转成 Result）。
 * 这里不读 Three.js 对象，也不缓存运行时状态，保证纯函数可测、可在 Node 里跑。
 */
export function normalizeWorldScene(scene: SceneDraftV2): NormalizedWorldScene {
  const paths = new Map(sortedEntries(scene.paths.map(path => [path.id, path] as const)));
  const pathSignatures = new Map(sortedEntries([...paths].map(([id, path]) => [id, canonicalHash(path)] as const)));
  const entities = new Map<string, SceneEntityDefinition>();
  for (const [id, object] of sortedEntries(scene.objects.map(object => [object.id, object] as const))) {
    const signatures = entitySignatures(object, pathSignatures);
    const pathIds = object.kind === "model" && object.components?.motion?.kind === "path-follow"
      ? [object.components.motion.pathId]
      : [];
    const parameters = object.kind === "model" && object.asset.kind === "factory"
      ? factoryParameters(object.asset, id)
      : null;
    entities.set(id, Object.freeze({
      id, object, signatures: Object.freeze(signatures), pathIds: Object.freeze(pathIds), parameters,
    }));
  }
  const renderSignature = canonicalHash({
    entities: [...entities.values()].map(entity => ({ id: entity.id, signatures: entity.signatures })),
    paths: [...pathSignatures],
  });
  return Object.freeze({
    sceneDigest: computeSceneDigestV2(scene),
    renderSignature,
    entities,
    paths,
    pathSignatures,
  });
}

/**
 * 校验原始候选并生成运行时快照。Host 已经校验过的定义可以直接 `normalizeWorldScene`；
 * Studio 收到 wire 数据时必须走这里——把「结构合法」和「factory 目录可解析」放进同一个 Result，
 * 避免 Reconciler 在 stage 到一半时才发现资产引用不可用。
 */
export function prepareWorldScene(value: unknown): Result<NormalizedWorldScene> {
  const validated = validateSceneDraftV2(value);
  if (!validated.ok) return validated;
  const bound = validateSceneFactoryBindingsV2(validated.value);
  if (!bound.ok) return bound;
  try {
    return { ok: true, value: normalizeWorldScene(bound.value), diagnostics: [] };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "scene_definition_invalid";
    const [code, path = "$"] = reason.split(":", 2);
    return fail(code, path, "Scene definition cannot be resolved by the runtime.");
  }
}

/** 一个实体在一次提交里的完整签名；用于 RuntimeEntity.appliedSignature 与回执去重。 */
export function appliedEntitySignature(entity: SceneEntityDefinition): string {
  return entitySignature(entity.signatures);
}
