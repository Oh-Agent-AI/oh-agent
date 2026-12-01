import * as THREE from "three";
import type { AssetInstanceManager } from "./assetInstanceManager";
import { RenderFrameObserver } from "./renderFrameObserver";
import { WorldBehaviorAdapter } from "./worldBehaviorAdapter";
import { WorldSceneReconciler, type PickAdapter, type ReconcileRequest, type ReconcileResult,
  type SceneRenderReceipt, type SceneRuntimeScope } from "./worldSceneReconciler";

/** One isolated preview; its owner supplies the engine's frame loop and renderer. */
export class WorldPreviewSession {
  private readonly frames: RenderFrameObserver;
  private readonly behavior: WorldBehaviorAdapter;
  private readonly reconciler: WorldSceneReconciler;
  private paused = false;
  private disposed = false;
  private readonly onUnavailable: (() => void) | undefined;

  constructor(options: { root: THREE.Object3D; scope: SceneRuntimeScope; assets: AssetInstanceManager;
    pick?: PickAdapter; onReceipt?: (receipt: SceneRenderReceipt) => void; onUnavailable?: () => void;
    onFrameRequested?: () => void }) {
    // Each adapter is session-owned, so the scope string need not identify a global registry.
    this.behavior = new WorldBehaviorAdapter("preview");
    this.frames = new RenderFrameObserver(10_000, options.onFrameRequested);
    this.onUnavailable = options.onUnavailable;
    this.reconciler = new WorldSceneReconciler({ ...options, behavior: this.behavior, requestFrame: this.frames.requestFrame });
  }

  reconcile(request: ReconcileRequest): Promise<ReconcileResult> { return this.reconciler.stageAndApply(request); }
  setPaused(paused: boolean): void { this.paused = paused; }
  resetMotion(entityId: string): void { this.behavior.resetMotion(entityId); }

  /** Advance behavior only; the owning engine calls this from its own frame loop. */
  tick(deltaSeconds: number): void {
    if (this.disposed) throw new Error("scene_scope_disposed");
    try {
      this.behavior.tick(deltaSeconds, this.paused);
    } catch (error) {
      this.suspend();
      throw error;
    }
  }

  /** Call only after the owning renderer actually drew the scene this frame. */
  presented(): void {
    if (!this.disposed) this.frames.presented();
  }

  /** Invoke once from the existing engine loop. A failed draw never confirms a frame. */
  renderFrame(deltaSeconds: number, draw: () => void): void {
    if (this.disposed) throw new Error("scene_scope_disposed");
    this.tick(deltaSeconds);
    try {
      draw();
      this.presented();
    } catch (error) {
      this.suspend();
      throw error;
    }
  }

  suspend(): void { if (!this.disposed) { this.frames.suspend(); this.onUnavailable?.(); } }
  resume(): void { if (!this.disposed) this.frames.resume(); }
  stats(): ReturnType<WorldSceneReconciler["stats"]> { return this.reconciler.stats(); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onUnavailable?.();
    this.frames.dispose();
    this.reconciler.dispose();
    this.behavior.dispose();
  }
}
