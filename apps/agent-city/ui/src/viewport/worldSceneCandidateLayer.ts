/**
 * W05.4 — one City viewport's World Scene candidate layer.
 *
 * The layer owns the stable Three root, the asset lease manager and the W05
 * preview session. It never remounts CityParts/Canvas: a new candidate revision
 * is reconciled into the same root, and only scope disposal tears the layer down.
 */
import * as THREE from "three";
import type { CityProjectAssetCatalogV1, SceneDraftV2 } from "@oh-agent/city-sdk";
import { AssetInstanceManager } from "../engine/world/assetInstanceManager";
import { createAssetResolver, createProjectAssetSources } from "../engine/world/assetSources";
import { WorldPreviewSession } from "../engine/world/worldPreviewSession";
import type { PickAdapter, ReconcileRequest, ReconcileResult, SceneRenderReceipt, SceneRuntimeScope } from "../engine/world/worldSceneReconciler";
import { markPreviewEntityObject, previewEntityMetadata, type PreviewEntityScene, type PreviewEntityObjectKind } from "../engine/previewEntityRegistry";

export type WorldScenePickKind = "model" | "collider" | "anchor";

export interface WorldSceneFrameHost {
  addOverlay(object: THREE.Object3D, options?: Readonly<{ previewEntities?: boolean }>): void;
  removeOverlay(object: THREE.Object3D): void;
  attachWorldPreviewSession(session: WorldPreviewSession): () => void;
  /** Register one reconciled W05 entity after its root exists (optional host seam). */
  registerPreviewEntity?(entityId: string, root: THREE.Object3D, kind?: WorldScenePickKind): void;
  unregisterPreviewEntity?(root: THREE.Object3D): void;
  requestWorldPreviewFrame?(): void;
}

export type WorldSceneCandidateProps = Readonly<{
  scope: SceneRuntimeScope;
  definition: SceneDraftV2;
  sceneDigest: string;
  baseRevision: number;
  candidateRevision: number;
  /** Host-issued W03 preview handle for this exact revision (not the candidateId). */
  hostPreviewId?: string;
  assets: CityProjectAssetCatalogV1;
  files: ReadonlyMap<string, Uint8Array>;
  onReceipt?: (receipt: SceneRenderReceipt) => void;
  onStatus?: (status: ReconcileResult["status"], code?: string) => void;
}>;

export type WorldSceneCandidateLayerOptions = Readonly<{
  scope: SceneRuntimeScope;
  hostPreviewId?: string;
  onReceipt?: (receipt: SceneRenderReceipt) => void;
  onStatus?: (status: ReconcileResult["status"], code?: string) => void;
  /** Test seam; production uses the shared project asset sources. */
  createManager?: (assets: CityProjectAssetCatalogV1, files: ReadonlyMap<string, Uint8Array>) => AssetInstanceManager;
}>;

export class WorldSceneCandidateLayer {
  readonly group = new THREE.Group();
  private readonly host: WorldSceneFrameHost;
  private readonly manager: AssetInstanceManager;
  private readonly session: WorldPreviewSession;
  private readonly detachFrame: () => void;
  private readonly scope: SceneRuntimeScope;
  private sources: ReturnType<typeof createProjectAssetSources> | null = null;
  private disposed = false;
  private reconcileSequence = 0;
  private activeBaseRevision = 0;
  private activeCandidateRevision = 0;
  private activeHostPreviewId: string | undefined;
  private readonly pickedRoots = new Map<string, THREE.Object3D>();
  private readonly pickAdapter: PickAdapter | undefined;

  constructor(host: WorldSceneFrameHost, assets: CityProjectAssetCatalogV1,
    files: ReadonlyMap<string, Uint8Array>, options: WorldSceneCandidateLayerOptions) {
    this.host = host;
    this.scope = options.scope;
    this.activeHostPreviewId = options.hostPreviewId;
    this.group.name = "world-scene-candidate";
    if (options.createManager) {
      this.manager = options.createManager(assets, files);
    } else {
      this.sources = createProjectAssetSources(assets, files);
      this.manager = new AssetInstanceManager(createAssetResolver(this.sources));
    }
    const register = host.registerPreviewEntity?.bind(host);
    const unregister = host.unregisterPreviewEntity?.bind(host);
    this.pickAdapter = register && unregister ? {
      register: (entityId, root, kind) => {
        this.markPickRoot(entityId, root, kind);
        this.pickedRoots.set(entityId, root);
        register(entityId, root, kind);
      },
      unregister: entityId => {
        const root = this.pickedRoots.get(entityId);
        this.pickedRoots.delete(entityId);
        if (root) unregister(root);
      },
    } : undefined;
    this.session = new WorldPreviewSession({
      root: this.group,
      scope: options.scope,
      assets: this.manager,
      ...(this.pickAdapter ? { pick: this.pickAdapter } : {}),
      onReceipt: options.onReceipt,
      onFrameRequested: () => this.host.requestWorldPreviewFrame?.(),
      // Candidate disposal must invalidate its receipt, but normal teardown of
      // a committed base layer is not a failure to load the saved scene.
      onUnavailable: () => {
        if (!this.disposed || this.scope.viewRole !== "base") options.onStatus?.("failed", "scene_frame_unavailable");
      },
    });
    // Individual reconciled entities register themselves through `pickAdapter`;
    // the overlay root is intentionally not a pick root (it is empty at this point).
    this.host.addOverlay(this.group);
    this.detachFrame = this.host.attachWorldPreviewSession(this.session);
    this.status = options.onStatus;
  }

  private readonly status: ((status: ReconcileResult["status"], code?: string) => void) | undefined;

  private sceneMetadata(): PreviewEntityScene | undefined {
    if (this.scope.viewRole === "base") return { viewRole: "base" };
    if (!this.scope.previewId) return undefined;
    return {
      viewRole: "candidate",
      candidateId: this.scope.previewId,
      candidateRevision: this.activeCandidateRevision,
      baseRevision: this.activeBaseRevision,
      ...(this.activeHostPreviewId ? { hostPreviewId: this.activeHostPreviewId } : {}),
    };
  }

  private markPickRoot(entityId: string, root: THREE.Object3D, kind?: WorldScenePickKind): void {
    const scene = this.sceneMetadata();
    const metadataKind: PreviewEntityObjectKind = kind === "collider" ? "scene-collider"
      : kind === "anchor" ? "scene-anchor" : kind === "model" ? "scene-model"
      : previewEntityMetadata(root)?.kind ?? "scene-model";
    markPreviewEntityObject(root, {
      entityId, label: entityId, kind: metadataKind,
      // A V1 world scene may use the same entityId; namespace only the registry
      // key so selection still reports the real entityId.
      pickId: `${this.scope.viewRole}:${this.scope.cityId}:${this.scope.editorSessionId}:${this.scope.previewId ?? "committed"}:${entityId}`,
      ...(scene ? { scene } : {}),
    });
  }

  async reconcile(input: Readonly<{
    baseRevision: number;
    candidateRevision: number;
    sceneDigest: string;
    definition: SceneDraftV2;
    /** Host-issued preview handle updates on every candidate revision. */
    hostPreviewId?: string;
  }>): Promise<ReconcileResult> {
    if (this.disposed) throw new Error("scene_scope_disposed");
    const sequence = ++this.reconcileSequence;
    this.activeBaseRevision = input.baseRevision;
    this.activeCandidateRevision = input.candidateRevision;
    if (input.hostPreviewId !== undefined) this.activeHostPreviewId = input.hostPreviewId;
    const request: ReconcileRequest = {
      scope: this.scope,
      baseRevision: String(input.baseRevision),
      candidateRevision: String(input.candidateRevision),
      sceneDigest: input.sceneDigest,
      definition: input.definition,
    };
    const result = await this.session.reconcile(request);
    if (!this.disposed && sequence === this.reconcileSequence && result.status === "rendered") {
      // Appearance-only updates keep the same root; refresh its pick metadata so
      // selecting it reports this candidate revision, not the previous one.
      for (const [entityId, root] of this.pickedRoots) this.markPickRoot(entityId, root);
      this.status?.(result.status, result.diagnostics[0]?.code);
    } else if (!this.disposed && sequence === this.reconcileSequence) {
      this.status?.(result.status, result.diagnostics[0]?.code);
    }
    return result;
  }

  get isDisposed(): boolean { return this.disposed; }

  stats(): ReturnType<WorldPreviewSession["stats"]> { return this.session.stats(); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachFrame();
    this.host.removeOverlay(this.group);
    this.session.dispose();
    // Reconciler disposal unregisters every entity, but keep the layer safe if a
    // future host/session fails before its first cleanup pass.
    for (const root of this.pickedRoots.values()) this.host.unregisterPreviewEntity?.(root);
    this.pickedRoots.clear();
    this.manager.dispose();
    this.sources?.gltf.dispose();
  }
}
