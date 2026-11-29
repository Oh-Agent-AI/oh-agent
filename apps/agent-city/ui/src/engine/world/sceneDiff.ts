/**
 * W05.1 — 已渲染定义与新候选之间的确定性 Snapshot Diff。
 *
 * 为什么是 Snapshot Diff 而不是 Operation Diff：Agent 连续提交 A/B/C 时，
 * Operation 只说明「它以为自己改了哪几个 id」；重连、切换候选、Host 重基之后
 * 这些提示可能不完整。以两个完整定义做 O(N) 扫描是正确性基线，Typed Ops 的
 * dirty-id 只能在后续版本里做加速，不能替代它。
 *
 * 计划的顺序就是执行的因果顺序：
 *   1. remove  —— 先解除行为/拾取，再移除 root（Reconciler 负责）
 *   2. add / replaceAsset —— 先 stage 资产，等它们都就绪才允许 swap
 *   3. transform / appearance / behavior —— 原位更新
 * 同一阶段内按 entityId 排序，保证同样的输入永远得到同样的计划。
 */
import type { ComponentSignatures, NormalizedWorldScene, SceneEntityDefinition } from "./sceneDefinition";

export type ReconcileOp =
  | Readonly<{ kind: "add"; id: string; after: SceneEntityDefinition }>
  | Readonly<{ kind: "remove"; id: string; before: SceneEntityDefinition }>
  | Readonly<{ kind: "replaceAsset"; id: string; before: SceneEntityDefinition; after: SceneEntityDefinition }>
  | Readonly<{ kind: "transform"; id: string; before: SceneEntityDefinition; after: SceneEntityDefinition }>
  | Readonly<{ kind: "appearance"; id: string; before: SceneEntityDefinition; after: SceneEntityDefinition }>
  | Readonly<{
    kind: "behavior";
    id: string;
    before: SceneEntityDefinition;
    after: SceneEntityDefinition;
    reason: "behavior" | "dependencies" | "both";
  }>;

export type DiffSummary = Readonly<{
  added: number;
  removed: number;
  replacedAssets: number;
  transforms: number;
  appearances: number;
  behaviors: number;
  unchanged: number;
}>;

export type ReconcilePlan = Readonly<{
  from: Readonly<{ sceneDigest: string; renderSignature: string }> | null;
  to: Readonly<{ sceneDigest: string; renderSignature: string }>;
  ops: readonly ReconcileOp[];
  summary: DiffSummary;
  changedEntityIds: readonly string[];
  /** 路径定义（点集/插值/闭合）发生变化的 path id。 */
  changedPathIds: readonly string[];
  /** 因依赖路径变化而必须失效采样/重绑行为的实体（即使实体字段没变）。 */
  dependentEntityIds: readonly string[];
}>;

const compareIds = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const sortedIds = (entities: ReadonlyMap<string, unknown>): string[] => [...entities.keys()].sort(compareIds);

const snapshot = (scene: NormalizedWorldScene | null): ReconcilePlan["from"] =>
  scene ? { sceneDigest: scene.sceneDigest, renderSignature: scene.renderSignature } : null;

function changedPathIds(previous: NormalizedWorldScene, next: NormalizedWorldScene): string[] {
  const ids = new Set([...previous.pathSignatures.keys(), ...next.pathSignatures.keys()]);
  return [...ids].filter(id => previous.pathSignatures.get(id) !== next.pathSignatures.get(id)).sort(compareIds);
}

function dependsOn(entity: SceneEntityDefinition, changed: ReadonlySet<string>): boolean {
  return entity.pathIds.some(id => changed.has(id));
}

function sameSignatures(left: ComponentSignatures, right: ComponentSignatures): boolean {
  return left.asset === right.asset
    && left.transform === right.transform
    && left.appearance === right.appearance
    && left.behavior === right.behavior
    && left.dependencies === right.dependencies;
}

/**
 * 比较两份定义。`previous === null` 表示首次挂载：所有实体都走 add，交给
 * Reconciler 统一 stage。`renderSignature` 相同直接返回空计划，避免路径点
 * 重新序列化导致的无意义全量扫描（签名本身是 canonical hash）。
 */
export function diffWorldScenes(previous: NormalizedWorldScene | null, next: NormalizedWorldScene): ReconcilePlan {
  const to = { sceneDigest: next.sceneDigest, renderSignature: next.renderSignature };
  if (previous && previous.renderSignature === next.renderSignature) {
    return Object.freeze({
      from: snapshot(previous), to, ops: Object.freeze([]),
      summary: Object.freeze({ added: 0, removed: 0, replacedAssets: 0, transforms: 0, appearances: 0, behaviors: 0,
        unchanged: next.entities.size }),
      changedEntityIds: Object.freeze([]), changedPathIds: Object.freeze([]), dependentEntityIds: Object.freeze([]),
    });
  }

  const changedPaths = new Set(previous ? changedPathIds(previous, next) : []);
  const removes: ReconcileOp[] = [];
  const adds: ReconcileOp[] = [];
  const replaces: ReconcileOp[] = [];
  const transforms: ReconcileOp[] = [];
  const appearances: ReconcileOp[] = [];
  const behaviors: ReconcileOp[] = [];
  const dependentIds = new Set<string>();
  let unchanged = 0;

  for (const id of sortedIds(next.entities)) {
    const after = next.entities.get(id)!;
    const before = previous?.entities.get(id);
    if (!before) {
      adds.push(Object.freeze({ kind: "add", id, after }));
      continue;
    }
    const dependencyChange = dependsOn(after, changedPaths) || before.signatures.dependencies !== after.signatures.dependencies;
    if (dependencyChange) dependentIds.add(id);

    if (before.signatures.asset !== after.signatures.asset) {
      replaces.push(Object.freeze({ kind: "replaceAsset", id, before, after }));
    } else {
      if (before.signatures.transform !== after.signatures.transform) {
        transforms.push(Object.freeze({ kind: "transform", id, before, after }));
      }
      if (before.signatures.appearance !== after.signatures.appearance) {
        appearances.push(Object.freeze({ kind: "appearance", id, before, after }));
      }
    }
    const behaviorChanged = before.signatures.behavior !== after.signatures.behavior;
    if (behaviorChanged || dependencyChange) {
      behaviors.push(Object.freeze({
        kind: "behavior", id, before, after,
        reason: behaviorChanged && dependencyChange ? "both" : behaviorChanged ? "behavior" : "dependencies",
      }));
    }
    if (!behaviorChanged && !dependencyChange && before.signatures.transform === after.signatures.transform
      && before.signatures.asset === after.signatures.asset && before.signatures.appearance === after.signatures.appearance) {
      unchanged += 1;
    }
  }

  if (previous) {
    for (const id of sortedIds(previous.entities)) {
      if (next.entities.has(id)) continue;
      removes.push(Object.freeze({ kind: "remove", id, before: previous.entities.get(id)! }));
    }
  }

  const ops = [...removes, ...adds, ...replaces, ...transforms, ...appearances, ...behaviors];
  const changed = new Set<string>();
  for (const op of ops) changed.add(op.id);
  return Object.freeze({
    from: snapshot(previous),
    to,
    ops: Object.freeze(ops),
    summary: Object.freeze({
      added: adds.length,
      removed: removes.length,
      replacedAssets: replaces.length,
      transforms: transforms.length,
      appearances: appearances.length,
      behaviors: behaviors.length,
      unchanged,
    }),
    changedEntityIds: Object.freeze([...changed].sort(compareIds)),
    changedPathIds: Object.freeze([...changedPaths].sort(compareIds)),
    dependentEntityIds: Object.freeze([...dependentIds].sort(compareIds)),
  });
}

/** 计划里是否有任何渲染层工作；空计划不应触发 swap 或 receipt。 */
export function planIsEmpty(plan: ReconcilePlan): boolean {
  return plan.ops.length === 0;
}

/** 组件签名逐项相等；测试与诊断用，避免复制比较逻辑。 */
export function signaturesEqual(left: ComponentSignatures, right: ComponentSignatures): boolean {
  return sameSignatures(left, right);
}
