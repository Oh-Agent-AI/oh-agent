import { Object3D, Quaternion, Vector3 } from "three";
import { OFFICIAL_ASSET_FACTORIES_V1, type SceneModelObjectV2, type SceneObjectV2 } from "@oh-agent/city-sdk";
import type { BehaviorAdapter, BehaviorContext } from "./worldSceneReconciler";
import { WorldBehaviorRuntime } from "./behaviorRuntime";
import { WorldAnimationRuntime } from "./animationRuntime";
import { applyMotionSample } from "./applyMotionSample";

type Entry = { root: Object3D; object: SceneObjectV2; motion: boolean; animation: boolean;
  initialPosition: Vector3; initialRotation: Quaternion };

/** Per-view behavior owner. The City frame loop must explicitly tick and dispose it. */
export class WorldBehaviorAdapter implements BehaviorAdapter {
  private readonly motion = new WorldBehaviorRuntime();
  private readonly animation = new WorldAnimationRuntime();
  private readonly entities = new Map<string, Entry>();
  private readonly samplePose = new Object3D();
  constructor(private readonly scope: string) { if (!scope) throw new Error("behavior_identity_invalid"); }

  validate(id: string, object: SceneObjectV2, _root: Object3D, context: BehaviorContext): void {
    const components = object.kind === "model" ? object.components : undefined;
    if (components?.motion) new WorldBehaviorRuntime().attach(this.scope, id, components.motion, context.path);
    if (components?.animation) new WorldAnimationRuntime().attach(this.scope, id, components.animation, context.animations ?? new Map());
  }

  attach(id: string, object: SceneObjectV2, root: Object3D, context: BehaviorContext): void {
    if (this.entities.has(id)) throw new Error("behavior_already_attached");
    const components = object.kind === "model" ? object.components : undefined;
    try {
      if (components?.motion) this.motion.attach(this.scope, id, components.motion, context.path);
      if (components?.animation) this.animation.attach(this.scope, id, components.animation, context.animations ?? new Map());
    } catch (error) {
      this.motion.detach(this.scope, id);
      this.animation.detach(this.scope, id);
      throw error;
    }
    this.entities.set(id, { root, object, motion: !!components?.motion, animation: !!components?.animation,
      initialPosition: root.position.clone(), initialRotation: root.quaternion.clone() });
  }

  update(id: string, object: SceneObjectV2, root: Object3D, _previous: SceneObjectV2, context: BehaviorContext): void {
    const entry = this.entities.get(id);
    if (!entry || entry.root !== root) throw new Error("behavior_not_found");
    const components = object.kind === "model" ? object.components : undefined;
    // Resolve/validate both bindings before mutating an existing runtime entry.
    if (components?.animation && !context.animations?.has(`${components.animation.id}/${components.animation.version}`))
      throw new Error("animation_binding_unavailable");
    if (components?.motion) {
      if (entry.motion) this.motion.update(this.scope, id, components.motion, context.path);
      else this.motion.attach(this.scope, id, components.motion, context.path);
    } else if (entry.motion) {
      this.motion.detach(this.scope, id);
      root.position.copy(entry.initialPosition);
      root.quaternion.copy(entry.initialRotation);
    }
    if (components?.motion && !components.motion.orientToPath) root.quaternion.copy(entry.initialRotation);
    if (components?.animation) {
      if (entry.animation) this.animation.update(this.scope, id, components.animation, context.animations!);
      else this.animation.attach(this.scope, id, components.animation, context.animations!);
    } else if (entry.animation) this.animation.detach(this.scope, id);
    entry.object = object;
    entry.motion = !!components?.motion;
    entry.animation = !!components?.animation;
  }

  detach(id: string): void {
    this.motion.detach(this.scope, id);
    this.animation.detach(this.scope, id);
    this.entities.delete(id);
  }

  /** The next frame samples the persisted phase, even when the preview is paused. */
  resetMotion(id: string): void {
    if (!this.entities.get(id)?.motion) throw new Error("behavior_not_found");
    this.motion.reset(this.scope, id);
  }

  tick(deltaSeconds: number, paused: boolean): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new Error("motion_clock_invalid");
    if ([...this.entities.values()].some(entry => entry.motion)) {
      const samples = this.motion.tickScope(this.scope, deltaSeconds, paused);
      for (const [id, sample] of samples) {
        const entry = this.entities.get(id)!;
        const model = entry.object as SceneModelObjectV2;
        const asset = model.asset;
        const axis = asset.kind === "factory"
          ? OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === asset.id && item.version === asset.version && item.digest === asset.digest)?.forwardAxis ?? "-Z"
          : "-Z";
        applyMotionSample(this.samplePose, sample, !!model.components?.motion?.orientToPath, axis);
        const parent = entry.root.parent;
        if (parent) {
          parent.updateWorldMatrix(true, false);
          entry.root.position.copy(parent.worldToLocal(this.samplePose.position.clone()));
          if (model.components?.motion?.orientToPath) {
            const parentRotation = parent.getWorldQuaternion(new Quaternion());
            entry.root.quaternion.copy(parentRotation.invert().multiply(this.samplePose.quaternion));
          }
        } else {
          entry.root.position.copy(this.samplePose.position);
          if (model.components?.motion?.orientToPath) entry.root.quaternion.copy(this.samplePose.quaternion);
        }
      }
    }
    if ([...this.entities.values()].some(entry => entry.animation)) this.animation.tickScope(this.scope, deltaSeconds, paused);
  }

  dispose(): void { this.motion.disposeScope(this.scope); this.animation.disposeScope(this.scope); this.entities.clear(); }
}
