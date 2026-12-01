/**
 * W05.3 的内核 — 单 Candidate Viewport 的 WorldSceneReconciler。
 *
 * 它不是第二套 ECS，也不是 React 树：`Map<EntityId, RuntimeEntity>` 只负责稳定查找，
 * Three.js SceneGraph 仍负责父子变换；本类只做三件事：
 *   1. 以 Host 校验后的 Scene V2 定义做 Snapshot Diff；
 *   2. 先把可能失败的资产 stage 好，再在帧边界同步 swap（JS 帧内没有数据库事务）；
 *   3. 真实观察到一帧之后才产出与 generation/digest 绑定的 receipt。
 *
 * 关键约束：
 * - 只读 authored transform；运行时 pose 由 W04 行为层采样到 content 子节点，不参与 Diff。
 * - 旧 generation 的异步回包不得写 runtime / rendered / receipt。
 * - 同一 Candidate 内更新 never remount Canvas / CityParts；重建只发生在 scope dispose。
 * - Base 与 Candidate 是两个 Reconciler 实例，不共享可变 Object3D/Material。
 */
import * as THREE from "three";
import type { SceneDraftV2, SceneObjectV2, ScenePathV1 } from "@oh-agent/city-sdk";
import {
  appliedEntitySignature,
  prepareWorldScene,
  type ComponentSignatures,
  type NormalizedWorldScene,
  type SceneEntityDefinition,
} from "./sceneDefinition";
import { diffWorldScenes, type DiffSummary, type ReconcilePlan } from "./sceneDiff";
import type { AssetInstance, AssetInstanceLease, AssetInstanceManager } from "./assetInstanceManager";
import { m, METER_MODEL_SCALE } from "../worldScale";

export type ViewRole = "base" | "candidate" | "asset-stage";

export type SceneRuntimeScope = Readonly<{
  cityId: string;
  editorSessionId: string;
  viewRole: ViewRole;
  /** 精确候选身份；不用于 React key（key 用 cityId + session + role）。 */
  previewId?: string;
}>;

export type ReconcileRequest = Readonly<{
  scope: SceneRuntimeScope;
  baseRevision: string;
  candidateRevision: string;
  sceneDigest: string;
  definition: SceneDraftV2;
}>;

export type SceneDiagnostic = Readonly<{
  code: string;
  path: string;
  message: string;
  severity: "error" | "warning";
}>;

export type SceneRenderReceipt = Readonly<{
  cityId: string;
  previewId: string | null;
  baseRevision: string;
  candidateRevision: string;
  sceneDigest: string;
  generation: number;
  frameId: number;
  status: "rendered" | "failed";
  renderedEntityIds: readonly string[];
  errors: readonly string[];
}>;

export type ReconcileResult = Readonly<{
  generation: number;
  candidateRevision: string;
  sceneDigest: string;
  diff: DiffSummary | null;
  status: "rendered" | "failed" | "stale";
  receipt?: SceneRenderReceipt;
  diagnostics: readonly SceneDiagnostic[];
}>;

export type PickAdapter = Readonly<{
  register(entityId: string, root: THREE.Object3D, kind: SceneObjectV2["kind"]): void;
  unregister(entityId: string): void;
}>;

export type BehaviorContext = Readonly<{
  /** Resolved from the exact candidate being swapped, never from a global latest scene. */
  path?: ScenePathV1;
  /** Animation callbacks belong to this entity's current asset lease. */
  animations?: AssetInstance["animations"];
}>;

export type BehaviorAdapter = Readonly<{
  /** Must not mutate runtime state; reject unsupported bindings before the swap frame. */
  validate?(entityId: string, object: SceneObjectV2, root: THREE.Object3D, context: BehaviorContext): void;
  attach(entityId: string, object: SceneObjectV2, root: THREE.Object3D, context: BehaviorContext): void;
  update?(entityId: string, object: SceneObjectV2, root: THREE.Object3D, previous: SceneObjectV2, context: BehaviorContext): void;
  detach(entityId: string): void;
}>;

export type WorldSceneReconcilerOptions = Readonly<{
  /** 稳定的 Scene overlay 层，由 Engine 生命周期持有，不能随候选 revision 重建。 */
  root: THREE.Object3D;
  scope: SceneRuntimeScope;
  assets: AssetInstanceManager;
  pick?: PickAdapter;
  behavior?: BehaviorAdapter;
  createStaticObject?: (object: SceneObjectV2) => THREE.Object3D;
  /** Resolve only after the renderer has presented a frame, with an increasing frame ID. */
  requestFrame: () => Promise<number>;
  now?: () => number;
  onReceipt?: (receipt: SceneRenderReceipt) => void;
}>;

type RuntimeEntity = {
  readonly entityId: string;
  readonly root: THREE.Group;
  content: THREE.Object3D;
  lease: AssetInstanceLease | null;
  object: SceneObjectV2;
  signatures: ComponentSignatures;
  appliedSignature: string;
};

type StagedEntity = {
  content: THREE.Object3D;
  lease: AssetInstanceLease | null;
};

type PendingStage = {
  generation: number;
  staged: Map<string, StagedEntity>;
  leases: Map<string, AssetInstanceLease>;
};

export type AppliedCounts = Readonly<{
  added: number;
  removed: number;
  transforms: number;
  appearancesInPlace: number;
  assetReplacements: number;
  behaviorUpdates: number;
}>;

export type ReconcilerStats = Readonly<{
  generation: number;
  committedGeneration: number;
  entities: number;
  leases: ReturnType<AssetInstanceManager["stats"]>;
  /** 实际执行的动作，不以 Diff 计划代替：同一个 appearance 计划可能升级为换实例。 */
  applied: AppliedCounts;
  lastReconcileDurationMs: number;
  lastStageDurationMs: number;
  lastSwapDurationMs: number;
  lastPlan: DiffSummary | null;
}>;

const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
const anchorGeometry = new THREE.OctahedronGeometry(m(1));
const colliderMaterial = new THREE.MeshBasicMaterial({ color: 0x32edb4, wireframe: true, transparent: true, opacity: 0.8 });
const anchorMaterial = new THREE.MeshBasicMaterial({ color: 0xf4c95d });

/** 非 model 的作者对象只做可视化占位；真正的碰撞/锚点语义仍在 Scene V2 里。 */
function defaultStaticObject(object: SceneObjectV2): THREE.Object3D {
  if (object.kind === "collider") {
    const mesh = new THREE.Mesh(boxGeometry, colliderMaterial);
    mesh.scale.set(m(object.sizeMeters.x), m(object.sizeMeters.y), m(object.sizeMeters.z));
    mesh.name = `world-collider:${object.id}`;
    return mesh;
  }
  const mesh = new THREE.Mesh(anchorGeometry, anchorMaterial);
  mesh.name = `world-anchor:${object.id}`;
  return mesh;
}

function applyAuthoredTransform(root: THREE.Object3D, transform: SceneEntityDefinition["object"]["transform"]): void {
  const { positionMeters, rotationRadians, scale } = transform;
  root.position.set(m(positionMeters.x), m(positionMeters.y), m(positionMeters.z));
  root.rotation.set(rotationRadians.x, rotationRadians.y, rotationRadians.z);
  root.scale.set(scale.x, scale.y, scale.z);
}

function sameScope(left: SceneRuntimeScope, right: SceneRuntimeScope): boolean {
  return left.cityId === right.cityId
    && left.editorSessionId === right.editorSessionId
    && left.viewRole === right.viewRole
    && (left.previewId ?? null) === (right.previewId ?? null);
}

class StaleStage extends Error {
  constructor() {
    super("scene_stage_stale");
    this.name = "StaleStage";
  }
}

class BehaviorStageError extends Error {}

export class WorldSceneReconciler {
  private readonly root: THREE.Object3D;
  private readonly scope: SceneRuntimeScope;
  private readonly assets: AssetInstanceManager;
  private readonly pick: PickAdapter | undefined;
  private readonly behavior: BehaviorAdapter | undefined;
  private readonly createStaticObject: (object: SceneObjectV2) => THREE.Object3D;
  private readonly requestFrame: () => Promise<number>;
  private readonly now: () => number;
  private readonly onReceipt: ((receipt: SceneRenderReceipt) => void) | undefined;

  private readonly runtime = new Map<string, RuntimeEntity>();
  private rendered: NormalizedWorldScene | null = null;
  private generation = 0;
  private committedGeneration = 0;
  private disposed = false;
  private pendingStage: PendingStage | null = null;
  private lastPlan: DiffSummary | null = null;
  private appliedAdds = 0;
  private appliedRemoves = 0;
  private appliedTransforms = 0;
  private appliedAppearancesInPlace = 0;
  private appliedAssetReplacements = 0;
  private appliedBehaviorUpdates = 0;
  private lastReconcileDurationMs = 0;
  private lastStageDurationMs = 0;
  private lastSwapDurationMs = 0;

  constructor(options: WorldSceneReconcilerOptions) {
    this.root = options.root;
    this.scope = options.scope;
    this.assets = options.assets;
    this.pick = options.pick;
    this.behavior = options.behavior;
    this.createStaticObject = options.createStaticObject ?? defaultStaticObject;
    if (typeof options.requestFrame !== "function") throw new Error("scene_frame_observer_required");
    this.requestFrame = options.requestFrame;
    this.now = options.now ?? (() => (typeof performance === "undefined" ? Date.now() : performance.now()));
    this.onReceipt = options.onReceipt;
  }

  get renderedDefinition(): NormalizedWorldScene | null {
    return this.rendered;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  stats(): ReconcilerStats {
    return Object.freeze({
      generation: this.generation,
      committedGeneration: this.committedGeneration,
      entities: this.runtime.size,
      leases: this.assets.stats(),
      applied: Object.freeze({
        added: this.appliedAdds,
        removed: this.appliedRemoves,
        transforms: this.appliedTransforms,
        appearancesInPlace: this.appliedAppearancesInPlace,
        assetReplacements: this.appliedAssetReplacements,
        behaviorUpdates: this.appliedBehaviorUpdates,
      }),
      lastReconcileDurationMs: this.lastReconcileDurationMs,
      lastStageDurationMs: this.lastStageDurationMs,
      lastSwapDurationMs: this.lastSwapDurationMs,
      lastPlan: this.lastPlan,
    });
  }

  /**
   * 提交一个 Host 校验后的候选。A/B/C 连续提交时，只有最后返回且 generation
   * 仍有效的调用会写 runtime；旧调用返回 `stale` 并释放自己 stage 的资源。
   */
  async stageAndApply(request: ReconcileRequest): Promise<ReconcileResult> {
    const started = this.now();
    const generation = ++this.generation;
    if (this.disposed) return this.failed(generation, request, null, [{ code: "scene_scope_disposed", path: "$", message: "Scene scope is disposed.", severity: "error" }]);
    if (!sameScope(request.scope, this.scope)) {
      return this.failed(generation, request, null, [{ code: "scene_scope_mismatch", path: "scope", message: "Candidate belongs to another City/session/role.", severity: "error" }]);
    }
    const prepared = prepareWorldScene(request.definition);
    if (!prepared.ok) {
      return this.failed(generation, request, null, prepared.diagnostics.map(item => ({
        code: item.code, path: item.path, message: item.message, severity: item.severity,
      })));
    }
    const next = prepared.value;
    if (next.sceneDigest !== request.sceneDigest) {
      return this.failed(generation, request, null, [{
        code: "scene_digest_mismatch", path: "sceneDigest",
        message: "Renderer normalized a different canonical Scene V2 digest.", severity: "error",
      }]);
    }

    const plan = diffWorldScenes(this.rendered, next);
    this.lastPlan = plan.summary;
    const stage: PendingStage = { generation, staged: new Map(), leases: new Map() };
    this.pendingStage = stage;
    const stageStarted = this.now();
    try {
      for (const op of plan.ops) {
        if (op.kind === "add" || op.kind === "replaceAsset") {
          await this.stageEntity(op.after, stage, generation);
        } else if (op.kind === "appearance" && !this.canApplyInPlace(op.id, op.after)) {
          await this.stageEntity(op.after, stage, generation);
        }
      }
      if (generation !== this.generation || this.disposed) throw new StaleStage();
      if (this.behavior?.validate) {
        const affected = new Set(plan.ops.filter(op => op.kind === "add" || op.kind === "replaceAsset" || op.kind === "behavior"
          || (op.kind === "appearance" && stage.staged.has(op.id))).map(op => op.id));
        for (const id of affected) {
          const definition = next.entities.get(id);
          const staged = stage.staged.get(id);
          const current = this.runtime.get(id);
          if (!definition || (!staged && !current)) throw new BehaviorStageError("behavior_entity_unavailable");
          const root = staged?.content ?? current!.content;
          const lease = staged ? staged.lease : current!.lease;
          try { this.behavior.validate(id, definition.object, root, this.behaviorContext(definition, lease, next)); }
          catch (error) { throw new BehaviorStageError(error instanceof Error ? error.message : "behavior_invalid"); }
        }
      }
    } catch (error) {
      this.releaseStage(stage);
      if (this.pendingStage === stage) this.pendingStage = null;
      if (generation !== this.generation || this.disposed) return this.stale(generation, request, plan);
      return this.failed(generation, request, plan.summary, [{
        code: error instanceof StaleStage ? "scene_stage_stale" : error instanceof BehaviorStageError ? "scene_behavior_stage_failed" : "scene_asset_stage_failed",
        path: error instanceof BehaviorStageError ? "behavior" : "asset", message: error instanceof Error ? error.message : "Asset staging failed.", severity: "error",
      }]);
    }
    this.lastStageDurationMs = this.now() - stageStarted;
    if (generation !== this.generation || this.disposed) {
      this.releaseStage(stage);
      if (this.pendingStage === stage) this.pendingStage = null;
      return this.stale(generation, request, plan);
    }

    let frameId: number;
    try {
      frameId = await this.requestFrame();
      if (!Number.isSafeInteger(frameId) || frameId < 0) throw new Error("scene_frame_invalid");
    } catch {
      this.releaseStage(stage);
      if (this.pendingStage === stage) this.pendingStage = null;
      return this.failed(generation, request, plan.summary, [{
        code: "scene_frame_unavailable", path: "$", message: "Draft renderer did not present a frame.", severity: "error",
      }]);
    }
    if (generation !== this.generation || this.disposed) {
      this.releaseStage(stage);
      if (this.pendingStage === stage) this.pendingStage = null;
      return this.stale(generation, request, plan);
    }

    const swapStarted = this.now();
    const diagnostics: SceneDiagnostic[] = [];
    const appearance = this.applyInPlaceAppearances(plan, stage);
    if (!appearance.ok) {
      this.releaseStage(stage);
      if (this.pendingStage === stage) this.pendingStage = null;
      if (!appearance.restored) {
        // An adapter that cannot restore its previous parameters is no longer
        // trustworthy. Do not let a later empty diff certify its state.
        this.clearRuntime();
        this.rendered = null;
      }
      return this.failed(generation, request, plan.summary, [{
        code: appearance.restored ? "scene_appearance_not_applied" : "scene_appearance_restore_failed",
        path: appearance.id, message: "Asset appearance update failed.", severity: "error",
      }]);
    }
    const childrenBeforeSwap = new Set(this.root.children);
    try {
      if (plan.ops.length > 0) this.applyPlan(plan, stage, diagnostics, next);
      if (diagnostics.some(item => item.severity === "error")) throw new Error("scene_swap_incomplete");
    } catch {
      this.invalidateFailedSwap(plan, stage, childrenBeforeSwap);
      return this.failed(generation, request, plan.summary, [{
        code: "scene_swap_failed", path: "$", message: "Scene swap failed; the preview must be rebuilt.", severity: "error",
      }]);
    }
    this.rendered = next;
    this.committedGeneration = generation;
    this.pendingStage = null;
    this.releaseStage(stage);
    this.lastSwapDurationMs = this.now() - swapStarted;

    // 只证明「提交到了真实渲染路径」需要一次真实帧观察；如果观察帧到来前已有
    // 更新候选，旧回执必须作废，不能让 A 的 receipt 认证 C 的画面。
    let observedFrame: number;
    try {
      observedFrame = await this.requestFrame();
      if (!Number.isSafeInteger(observedFrame) || observedFrame <= frameId) throw new Error("scene_frame_invalid");
    } catch {
      return this.failed(generation, request, plan.summary, [{
        code: "scene_frame_unavailable", path: "$", message: "Frame observation failed after swap.", severity: "error",
      }]);
    }
    if (generation !== this.generation || this.disposed) return this.stale(generation, request, plan);

    const failed = diagnostics.some(item => item.severity === "error");
    const receipt = this.makeReceipt(request, generation, observedFrame, failed ? "failed" : "rendered", diagnostics);
    this.onReceipt?.(receipt);
    this.lastReconcileDurationMs = this.now() - started;
    return Object.freeze({
      generation,
      candidateRevision: request.candidateRevision,
      sceneDigest: request.sceneDigest,
      diff: plan.summary,
      status: failed ? "failed" as const : "rendered" as const,
      receipt,
      diagnostics: Object.freeze(diagnostics),
    });
  }

  /** 取消进行中的 stage。reject/expired 保留当前已渲染版本；close/switch 释放整个 scope。 */
  discardCandidate(reason: "reject" | "switch" | "close" | "expired"): void {
    this.generation += 1;
    if (this.pendingStage) {
      this.releaseStage(this.pendingStage);
      this.pendingStage = null;
    }
    if (reason === "close" || reason === "switch") {
      this.clearRuntime();
      this.rendered = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation += 1;
    if (this.pendingStage) {
      this.releaseStage(this.pendingStage);
      this.pendingStage = null;
    }
    this.clearRuntime();
    this.rendered = null;
  }

  private canApplyInPlace(id: string, after: SceneEntityDefinition): boolean {
    const entity = this.runtime.get(id);
    const instance = entity?.lease?.instance;
    if (!instance?.applyParameters || after.parameters === null) return false;
    // An updater alone is not a promise that this particular edit is safe in
    // place. Without an affirmative preflight, stage a replacement instead.
    return instance.canApplyParameters?.(after.parameters) === true;
  }

  private async stageEntity(entity: SceneEntityDefinition, stage: PendingStage, generation: number): Promise<void> {
    if (entity.object.kind !== "model") {
      stage.staged.set(entity.id, { content: this.createStaticObject(entity.object), lease: null });
      return;
    }
    const lease = await this.assets.acquire(
      entity.object.asset,
      entity.parameters ?? {},
      `${entity.signatures.asset}:${entity.signatures.appearance}`,
    );
    if (generation !== this.generation || this.disposed) {
      lease.release();
      throw new StaleStage();
    }
    stage.leases.set(entity.id, lease);
    // Keep the asset's authored root transform intact: behavior writes its pose to
    // this separate container, while the asset remains expressed in metres.
    const content = new THREE.Group();
    content.scale.setScalar(METER_MODEL_SCALE);
    content.add(lease.instance.root);
    stage.staged.set(entity.id, { content, lease });
  }

  /** Apply only reversible parameter edits before mutating the scene graph. */
  private applyInPlaceAppearances(plan: ReconcilePlan, stage: PendingStage):
    { ok: true } | { ok: false; id: string; restored: boolean } {
    const applied: Array<{ instance: AssetInstance; previous: NonNullable<SceneEntityDefinition["parameters"]> }> = [];
    for (const op of plan.ops) {
      if (op.kind !== "appearance" || stage.staged.has(op.id)) continue;
      const instance = this.runtime.get(op.id)?.lease?.instance;
      let ok = false;
      const restorable = !!(instance?.applyParameters && op.before.parameters && op.after.parameters);
      if (instance?.applyParameters && op.before.parameters && op.after.parameters) {
        // Include the current instance: a failed adapter may already have mutated it.
        applied.push({ instance, previous: op.before.parameters });
        try { ok = instance.applyParameters(op.after.parameters); } catch { /* restore below */ }
      }
      if (!ok) {
        let restored = restorable;
        for (const entry of applied.reverse()) {
          try { if (entry.instance.applyParameters?.(entry.previous) !== true) restored = false; }
          catch { restored = false; }
        }
        return { ok: false, id: op.id, restored };
      }
    }
    return { ok: true };
  }

  private applyPlan(plan: ReconcilePlan, stage: PendingStage, diagnostics: SceneDiagnostic[], next: NormalizedWorldScene): void {
    const replaced = new Set<string>();
    for (const op of plan.ops) {
      switch (op.kind) {
        case "remove":
          this.detach(op.id);
          this.appliedRemoves += 1;
          break;
        case "add": {
          const staged = stage.staged.get(op.id);
          if (!staged) {
            diagnostics.push({ code: "scene_stage_missing", path: op.id, message: "Staged entity disappeared.", severity: "error" });
            break;
          }
          this.attach(op.after, staged, next);
          stage.leases.delete(op.id);
          this.appliedAdds += 1;
          break;
        }
        case "replaceAsset": {
          const staged = stage.staged.get(op.id);
          if (!staged) {
            diagnostics.push({ code: "scene_stage_missing", path: op.id, message: "Staged replacement disappeared.", severity: "error" });
            break;
          }
          if (this.replace(op.id, op.after, staged, next)) {
            replaced.add(op.id);
            stage.leases.delete(op.id);
            this.appliedAssetReplacements += 1;
          }
          break;
        }
        case "transform": {
          const entity = this.runtime.get(op.id);
          if (!entity) break;
          applyAuthoredTransform(entity.root, op.after.object.transform);
          this.commitEntity(entity, op.after, op.after.object);
          this.appliedTransforms += 1;
          break;
        }
        case "appearance": {
          if (replaced.has(op.id)) break;
          const staged = stage.staged.get(op.id);
          if (staged) {
            this.replace(op.id, op.after, staged, next);
            replaced.add(op.id);
            stage.leases.delete(op.id);
            this.appliedAssetReplacements += 1;
            break;
          }
          const entity = this.runtime.get(op.id);
          if (!entity) break;
          this.commitEntity(entity, op.after, op.after.object);
          this.appliedAppearancesInPlace += 1;
          break;
        }
        case "behavior": {
          if (replaced.has(op.id)) break;
          const entity = this.runtime.get(op.id);
          if (!entity) break;
          const context = this.behaviorContext(op.after, entity.lease, next);
          if (this.behavior?.update) this.behavior.update(op.id, op.after.object, entity.content, op.before.object, context);
          else if (this.behavior) { this.behavior.detach(op.id); this.behavior.attach(op.id, op.after.object, entity.content, context); }
          this.commitEntity(entity, op.after, op.after.object);
          this.appliedBehaviorUpdates += 1;
          break;
        }
      }
    }
  }

  private behaviorContext(entity: SceneEntityDefinition, lease: AssetInstanceLease | null, next: NormalizedWorldScene): BehaviorContext {
    const path = entity.pathIds.length ? next.paths.get(entity.pathIds[0]!) : undefined;
    return Object.freeze({ ...(path ? { path } : {}), ...(lease?.instance.animations ? { animations: lease.instance.animations } : {}) });
  }

  private attach(entity: SceneEntityDefinition, staged: StagedEntity, next: NormalizedWorldScene): void {
    const container = new THREE.Group();
    container.name = `world-entity:${entity.id}`;
    applyAuthoredTransform(container, entity.object.transform);
    container.add(staged.content);
    this.root.add(container);
    this.pick?.register(entity.id, container, entity.object.kind);
    this.behavior?.attach(entity.id, entity.object, staged.content, this.behaviorContext(entity, staged.lease, next));
    this.runtime.set(entity.id, {
      entityId: entity.id,
      root: container,
      content: staged.content,
      lease: staged.lease,
      object: entity.object,
      signatures: entity.signatures,
      appliedSignature: appliedEntitySignature(entity),
    });
  }

  private replace(id: string, after: SceneEntityDefinition, staged: StagedEntity, next: NormalizedWorldScene): boolean {
    const entity = this.runtime.get(id);
    if (!entity) {
      this.attach(after, staged, next);
      return true;
    }
    const previous = entity.content;
    const previousLease = entity.lease;
    entity.root.remove(previous);
    this.behavior?.detach(id);
    this.pick?.unregister(id);
    applyAuthoredTransform(entity.root, after.object.transform);
    entity.root.add(staged.content);
    this.pick?.register(id, entity.root, after.object.kind);
    this.behavior?.attach(id, after.object, staged.content, this.behaviorContext(after, staged.lease, next));
    previousLease?.release();
    this.commitEntity(entity, after, after.object);
    entity.content = staged.content;
    entity.lease = staged.lease;
    return true;
  }

  private commitEntity(entity: RuntimeEntity, definition: SceneEntityDefinition, object: SceneObjectV2): void {
    entity.object = object;
    entity.signatures = definition.signatures;
    entity.appliedSignature = appliedEntitySignature(definition);
  }

  private detach(id: string): void {
    const entity = this.runtime.get(id);
    if (!entity) return;
    this.pick?.unregister(id);
    this.behavior?.detach(id);
    entity.lease?.release();
    entity.root.removeFromParent();
    this.runtime.delete(id);
  }

  private clearRuntime(): void {
    for (const id of [...this.runtime.keys()].sort()) this.detach(id);
  }

  /** Adapter exceptions can leave a partial swap. Clear this scope, not sibling views. */
  private invalidateFailedSwap(plan: ReconcilePlan, stage: PendingStage, previousChildren: Set<THREE.Object3D>): void {
    const ids = new Set([...this.runtime.keys(), ...plan.changedEntityIds]);
    for (const id of ids) {
      try { this.pick?.unregister(id); } catch { /* continue cleanup */ }
      try { this.behavior?.detach(id); } catch { /* continue cleanup */ }
    }
    for (const entity of this.runtime.values()) {
      try { entity.lease?.release(); } catch { /* continue cleanup */ }
      entity.root.removeFromParent();
    }
    this.runtime.clear();
    for (const child of [...this.root.children]) if (!previousChildren.has(child)) child.removeFromParent();
    for (const lease of stage.leases.values()) {
      try { lease.release(); } catch { /* continue cleanup */ }
    }
    stage.leases.clear();
    stage.staged.clear();
    if (this.pendingStage === stage) this.pendingStage = null;
    this.rendered = null;
  }

  private releaseStage(stage: PendingStage): void {
    for (const lease of stage.leases.values()) lease.release();
    stage.leases.clear();
    stage.staged.clear();
  }

  private makeReceipt(
    request: ReconcileRequest,
    generation: number,
    frameId: number,
    status: "rendered" | "failed",
    diagnostics: readonly SceneDiagnostic[],
  ): SceneRenderReceipt {
    return Object.freeze({
      cityId: this.scope.cityId,
      previewId: this.scope.previewId ?? null,
      baseRevision: request.baseRevision,
      candidateRevision: request.candidateRevision,
      sceneDigest: request.sceneDigest,
      generation,
      frameId,
      status,
      renderedEntityIds: Object.freeze([...this.runtime.keys()].sort()),
      errors: Object.freeze(diagnostics.filter(item => item.severity === "error").map(item => item.code)),
    });
  }

  private failed(
    generation: number,
    request: ReconcileRequest,
    diff: DiffSummary | null,
    diagnostics: readonly SceneDiagnostic[],
  ): ReconcileResult {
    return Object.freeze({
      generation,
      candidateRevision: request.candidateRevision,
      sceneDigest: request.sceneDigest,
      diff,
      status: "failed" as const,
      diagnostics: Object.freeze([...diagnostics]),
    });
  }

  private stale(generation: number, request: ReconcileRequest, plan: ReconcilePlan): ReconcileResult {
    return Object.freeze({
      generation,
      candidateRevision: request.candidateRevision,
      sceneDigest: request.sceneDigest,
      diff: plan.summary,
      status: "stale" as const,
      diagnostics: Object.freeze([{
        code: "scene_stale_generation", path: "$",
        message: "A newer candidate replaced this reconcile.", severity: "warning" as const,
      }]),
    });
  }
}
