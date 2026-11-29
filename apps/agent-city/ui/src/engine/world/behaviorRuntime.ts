import { canonicalJson, type SceneMotionV1, type ScenePathV1 } from "@oh-agent/city-sdk";
import { MotionClock, prepareMotionPath, sampleMotion, type MotionSample, type PreparedPath } from "./motion";

interface Entry {
  motion: SceneMotionV1;
  path?: PreparedPath;
  definition: string;
  clock: MotionClock;
}

function geometryIdentity(motion: SceneMotionV1, path?: ScenePathV1): string {
  if (motion.kind === "orbit") return canonicalJson([motion.kind, motion.centerMeters, motion.radiusMeters, motion.phaseRadians]);
  return canonicalJson([motion.kind, motion.pathId, motion.loop, motion.phase01, path]);
}

/** Runtime state belongs to an explicit City or Game scope and is advanced by the caller's clock. */
export class WorldBehaviorRuntime {
  private readonly scopes = new Map<string, Map<string, Entry>>();

  attach(scope: string, entityId: string, motion: SceneMotionV1, path?: ScenePathV1): void {
    if (!scope || !entityId) throw new Error("behavior_identity_invalid");
    const entities = this.scopes.get(scope);
    if (entities?.has(entityId)) throw new Error("behavior_already_attached");
    const entry = this.makeEntry(motion, path);
    const target = entities ?? new Map<string, Entry>();
    target.set(entityId, entry);
    if (!entities) this.scopes.set(scope, target);
  }

  update(scope: string, entityId: string, motion: SceneMotionV1, path?: ScenePathV1): void {
    const entities = this.scopes.get(scope);
    const previous = entities?.get(entityId);
    if (!entities || !previous) throw new Error("behavior_not_found");
    const next = this.makeEntry(motion, path);
    if (next.definition === previous.definition) next.clock = previous.clock;
    entities.set(entityId, next);
  }

  detach(scope: string, entityId: string): void {
    const entities = this.scopes.get(scope);
    entities?.delete(entityId);
    if (entities?.size === 0) this.scopes.delete(scope);
  }

  /** Reset only this entity to its persisted phase; no City revision changes. */
  reset(scope: string, entityId: string): void {
    const entry = this.scopes.get(scope)?.get(entityId);
    if (!entry) throw new Error("behavior_not_found");
    entry.clock = new MotionClock();
  }

  disposeScope(scope: string): void { this.scopes.delete(scope); }

  /** Advance only the selected owner; callers can pause a preview without stopping its neighbors. */
  tickScope(scope: string, deltaSeconds: number, paused: boolean): ReadonlyMap<string, MotionSample> {
    const entities = this.scopes.get(scope);
    if (!entities) throw new Error("behavior_scope_not_found");
    this.validateTick([entities], deltaSeconds, paused);
    return this.advanceEntries(entities, deltaSeconds, paused);
  }

  tick(deltaSeconds: number, paused: boolean): ReadonlyMap<string, ReadonlyMap<string, MotionSample>> {
    this.validateTick(this.scopes.values(), deltaSeconds, paused);
    const results = new Map<string, Map<string, MotionSample>>();
    for (const [scope, entities] of this.scopes) results.set(scope, this.advanceEntries(entities, deltaSeconds, paused));
    return results;
  }

  private validateTick(scopes: Iterable<Map<string, Entry>>, deltaSeconds: number, paused: boolean): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new Error("motion_clock_invalid");
    for (const entities of scopes) {
      for (const entry of entities.values()) {
        const speed = entry.motion.speedMetersPerSecond;
        if (!Number.isFinite(speed) || speed < 0 || !Number.isFinite(entry.clock.travelMeters + (paused ? 0 : deltaSeconds * speed))) {
          throw new Error("motion_clock_invalid");
        }
      }
    }
  }

  private advanceEntries(entities: Map<string, Entry>, deltaSeconds: number, paused: boolean): Map<string, MotionSample> {
    const samples = new Map<string, MotionSample>();
    for (const [id, entry] of entities) {
      const distance = entry.clock.advance(deltaSeconds, entry.motion.speedMetersPerSecond, paused);
      samples.set(id, sampleMotion(entry.motion, distance, entry.path));
    }
    return samples;
  }

  private makeEntry(motion: SceneMotionV1, path?: ScenePathV1): Entry {
    if (!Number.isFinite(motion.speedMetersPerSecond) || motion.speedMetersPerSecond < 0) throw new Error("motion_clock_invalid");
    const definition = structuredClone(motion);
    const route = path && structuredClone(path);
    const prepared = route && prepareMotionPath(route);
    sampleMotion(definition, 0, prepared);
    return { motion: definition, path: prepared, definition: geometryIdentity(definition, route), clock: new MotionClock() };
  }
}
