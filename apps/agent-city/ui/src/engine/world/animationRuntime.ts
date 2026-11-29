import type { SceneAnimationV1 } from "@oh-agent/city-sdk";

type Binding = (deltaSeconds: number, params?: SceneAnimationV1["params"]) => void;
interface Entry {
  binding: Binding;
  definition: SceneAnimationV1;
}

/** Advances instance-owned animation bindings on the caller's simulation clock. */
export class WorldAnimationRuntime {
  private readonly scopes = new Map<string, Map<string, Entry>>();

  attach(scope: string, entityId: string, definition: SceneAnimationV1, bindings: ReadonlyMap<string, Binding>): void {
    if (!scope || !entityId) throw new Error("animation_identity_invalid");
    const entries = this.scopes.get(scope);
    if (entries?.has(entityId)) throw new Error("animation_already_attached");
    const entry = this.resolve(definition, bindings);
    const target = entries ?? new Map<string, Entry>();
    target.set(entityId, entry);
    if (!entries) this.scopes.set(scope, target);
  }

  update(scope: string, entityId: string, definition: SceneAnimationV1, bindings: ReadonlyMap<string, Binding>): void {
    const entries = this.scopes.get(scope);
    if (!entries?.has(entityId)) throw new Error("animation_not_found");
    entries.set(entityId, this.resolve(definition, bindings));
  }

  tick(deltaSeconds: number, paused: boolean): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new Error("animation_clock_invalid");
    if (paused || deltaSeconds === 0) return;
    for (const entries of this.scopes.values()) this.advanceEntries(entries, deltaSeconds);
  }

  tickScope(scope: string, deltaSeconds: number, paused: boolean): void {
    const entries = this.scopes.get(scope);
    if (!entries) throw new Error("animation_scope_not_found");
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new Error("animation_clock_invalid");
    if (!paused && deltaSeconds !== 0) this.advanceEntries(entries, deltaSeconds);
  }

  private advanceEntries(entries: Map<string, Entry>, deltaSeconds: number): void {
    for (const entry of entries.values()) if (entry.definition.enabled) entry.binding(deltaSeconds, entry.definition.params);
  }

  detach(scope: string, entityId: string): void {
    const entries = this.scopes.get(scope);
    entries?.delete(entityId);
    if (entries?.size === 0) this.scopes.delete(scope);
  }

  disposeScope(scope: string): void { this.scopes.delete(scope); }

  private resolve(definition: SceneAnimationV1, bindings: ReadonlyMap<string, Binding>): Entry {
    const binding = bindings.get(`${definition.id}/${definition.version}`);
    if (!binding) throw new Error("animation_binding_unavailable");
    return { binding, definition: structuredClone(definition) };
  }
}
