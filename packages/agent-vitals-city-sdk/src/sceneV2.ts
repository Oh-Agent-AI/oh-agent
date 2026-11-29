import { canonicalDigest } from "./digest";
import { CREATOR_LIMITS_V1 } from "./creatorCapabilities";
import { freezeSceneModelRef, normalizeSceneTransform, validSceneModelRef, validSceneVector } from "./scenePrimitives";
import type { ModelAssetRefV1, Result, SceneDraftV1, SceneModelObjectV1, SceneObjectV1, SceneTransformV1 } from "./types";
import { validateSceneDraft } from "./validate";

type Vec3 = SceneTransformV1["positionMeters"];
type Parameters = Readonly<Record<string, string | number | boolean>>;

export type SceneAssetRefV2 =
  | Readonly<{ kind: "model"; ref: ModelAssetRefV1 }>
  | Readonly<{ kind: "factory"; id: string; version: string; digest: string; params: Parameters }>;

export type ScenePlacementV1 =
  | Readonly<{ kind: "absolute" }>
  | Readonly<{ kind: "surface"; offsetMeters: number; allowedSurfaceKinds: readonly string[] }>
  | Readonly<{ kind: "water"; offsetMeters: number }>
  | Readonly<{ kind: "air"; minClearanceMeters: number }>;

export type SceneMotionV1 =
  | Readonly<{ kind: "orbit"; centerMeters: Vec3; radiusMeters: number; speedMetersPerSecond: number; phaseRadians: number; orientToPath: boolean }>
  | Readonly<{ kind: "path-follow"; pathId: string; speedMetersPerSecond: number; loop: boolean; orientToPath: boolean; phase01: number }>;

export interface SceneAnimationV1 {
  readonly id: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly params?: Parameters;
}

export interface SceneModelObjectV2 extends Omit<SceneModelObjectV1, "asset"> {
  readonly asset: SceneAssetRefV2;
  readonly components?: Readonly<{ placement?: ScenePlacementV1; motion?: SceneMotionV1; animation?: SceneAnimationV1 }>;
}

export type SceneObjectV2 = SceneModelObjectV2 | Exclude<SceneObjectV1, SceneModelObjectV1>;

export interface ScenePathV1 {
  readonly id: string;
  readonly interpolation: "polyline" | "spline";
  readonly closed: boolean;
  readonly pointsMeters: readonly Vec3[];
}

export interface SceneDraftV2 {
  readonly schemaVersion: 2;
  readonly objects: readonly SceneObjectV2[];
  readonly paths: readonly ScenePathV1[];
}

export type SceneOperationV2 =
  | Readonly<{ op: "scene.object.upsert"; object: SceneObjectV2 }>
  | Readonly<{ op: "scene.object.remove"; objectId: string }>
  | Readonly<{ op: "scene.path.upsert"; path: ScenePathV1 }>
  | Readonly<{ op: "scene.path.remove"; pathId: string }>;

export const SCENE_V2_LIMITS = Object.freeze({
  objects: 10_000,
  colliders: 256,
  paths: 128,
  pointsPerPath: 256,
  totalPoints: 4_096,
  operations: CREATOR_LIMITS_V1.maxOperationsPerPreview,
  parameterKeys: 16,
});

type JsonRecord = Record<string, unknown>;
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value);
const version = (value: unknown): value is string => identifier(value) && value.length <= 64;
const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const fail = (code: string, path: string, message: string): Result<never> => ({
  ok: false, diagnostics: [{ code, path, message, severity: "error" }],
});
const ok = <T>(value: T): Result<T> => ({ ok: true, value, diagnostics: [] });

function record(value: unknown, allowed?: readonly string[]): value is JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Reflect.ownKeys(value).every(key => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return typeof key === "string" && (allowed ? allowed.includes(key) : identifier(key))
      && !!property?.enumerable && "value" in property && property.value !== undefined;
  });
}

function dataArray(value: unknown, max: number): value is unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
    || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index += 1) {
    const property = Object.getOwnPropertyDescriptor(value, String(index));
    if (!property?.enumerable || !("value" in property)) return false;
  }
  return true;
}

function vector(value: unknown): Vec3 | undefined {
  if (!record(value, ["x", "y", "z"]) || !validSceneVector(value, [-100_000, 100_000])) return undefined;
  return Object.freeze({ x: value.x, y: value.y, z: value.z });
}

function parameters(value: unknown): Parameters | undefined {
  if (!record(value) || Object.keys(value).length > SCENE_V2_LIMITS.parameterKeys) return undefined;
  const entries = Object.entries(value);
  if (!entries.every(([, item]) => typeof item === "boolean"
    || (typeof item === "number" && Number.isFinite(item))
    || (typeof item === "string" && item.length <= 128 && !/\p{Cc}/u.test(item)))) return undefined;
  return Object.freeze(Object.fromEntries(entries) as Parameters);
}

function assetRef(value: unknown): SceneAssetRefV2 | undefined {
  if (record(value, ["kind", "ref"]) && value.kind === "model"
    && record(value.ref, ["package", "assetId", "digest"])
    && record(value.ref.package, ["kind", "id", "version", "digest"]) && validSceneModelRef(value.ref)) {
    return Object.freeze({ kind: "model", ref: freezeSceneModelRef(value.ref) });
  }
  if (!record(value, ["kind", "id", "version", "digest", "params"]) || value.kind !== "factory"
    || !identifier(value.id) || !version(value.version) || typeof value.digest !== "string"
    || !/^sha256:[a-f0-9]{64}$/.test(value.digest)) return undefined;
  const params = parameters(value.params);
  if (params) return Object.freeze({ kind: "factory", id: value.id, version: value.version, digest: value.digest, params });
}

function placement(value: unknown): ScenePlacementV1 | undefined {
  if (record(value, ["kind"]) && value.kind === "absolute") return Object.freeze({ kind: "absolute" });
  if (record(value, ["kind", "minClearanceMeters"]) && value.kind === "air" && inRange(value.minClearanceMeters, 0, 100_000)) {
    return Object.freeze({ kind: "air", minClearanceMeters: value.minClearanceMeters });
  }
  if (record(value, ["kind", "offsetMeters"]) && value.kind === "water" && inRange(value.offsetMeters, -100_000, 100_000)) {
    return Object.freeze({ kind: "water", offsetMeters: value.offsetMeters });
  }
  if (record(value, ["kind", "offsetMeters", "allowedSurfaceKinds"]) && value.kind === "surface"
    && inRange(value.offsetMeters, -100_000, 100_000) && dataArray(value.allowedSurfaceKinds, 16)
    && value.allowedSurfaceKinds.length > 0 && value.allowedSurfaceKinds.every(identifier)
    && new Set(value.allowedSurfaceKinds).size === value.allowedSurfaceKinds.length) {
    return Object.freeze({ kind: "surface", offsetMeters: value.offsetMeters, allowedSurfaceKinds: Object.freeze([...value.allowedSurfaceKinds]) });
  }
}

function motion(value: unknown): SceneMotionV1 | undefined {
  if (!record(value) || !inRange(value.speedMetersPerSecond, 0.001, 1_000) || typeof value.orientToPath !== "boolean") return undefined;
  const { speedMetersPerSecond, orientToPath } = value;
  if (value.kind === "orbit" && record(value, ["kind", "centerMeters", "radiusMeters", "speedMetersPerSecond", "phaseRadians", "orientToPath"])) {
    const centerMeters = vector(value.centerMeters);
    if (centerMeters && inRange(value.radiusMeters, 0.001, 100_000) && inRange(value.phaseRadians, -6_283, 6_283)) {
      return Object.freeze({ kind: "orbit", centerMeters, radiusMeters: value.radiusMeters, speedMetersPerSecond, phaseRadians: value.phaseRadians, orientToPath });
    }
  }
  if (value.kind === "path-follow" && record(value, ["kind", "pathId", "speedMetersPerSecond", "loop", "orientToPath", "phase01"])
    && identifier(value.pathId) && typeof value.loop === "boolean" && inRange(value.phase01, 0, 1)) {
    return Object.freeze({ kind: "path-follow", pathId: value.pathId, speedMetersPerSecond, loop: value.loop, orientToPath, phase01: value.phase01 });
  }
}

function animation(value: unknown): SceneAnimationV1 | undefined {
  if (!record(value, ["id", "version", "enabled", "params"]) || !identifier(value.id)
    || !version(value.version) || typeof value.enabled !== "boolean") return undefined;
  const params = value.params === undefined ? undefined : parameters(value.params);
  if (value.params !== undefined && !params) return undefined;
  return Object.freeze({ id: value.id, version: value.version, enabled: value.enabled, ...(params && { params }) });
}

function scenePath(value: unknown, path: string): Result<ScenePathV1> {
  if (!record(value, ["id", "interpolation", "closed", "pointsMeters"]) || !identifier(value.id)
    || (value.interpolation !== "polyline" && value.interpolation !== "spline") || typeof value.closed !== "boolean"
    || !dataArray(value.pointsMeters, SCENE_V2_LIMITS.pointsPerPath)) {
    return fail("scene_v2_path_invalid", path, "Path requires an ID, interpolation, closure and a bounded point list.");
  }
  const minimum = value.closed || value.interpolation === "spline" ? 3 : 2;
  const points: Vec3[] = [];
  const samePoint = (a: Vec3, b: Vec3) => a.x === b.x && a.y === b.y && a.z === b.z;
  for (const [index, raw] of value.pointsMeters.entries()) {
    const point = vector(raw);
    const previous = points.at(-1);
    if (!point || (previous && samePoint(point, previous))) {
      return fail("scene_v2_path_invalid", `${path}.pointsMeters[${index}]`, "Path points must be finite with no zero-length segment.");
    }
    points.push(point);
  }
  if (points.length < minimum || (value.closed && samePoint(points[0]!, points.at(-1)!))) {
    return fail("scene_v2_path_invalid", `${path}.pointsMeters`, "Path needs enough points and closed paths close implicitly.");
  }
  return ok(Object.freeze({ id: value.id, interpolation: value.interpolation, closed: value.closed, pointsMeters: Object.freeze(points) }));
}

function sceneObject(value: unknown, path: string): Result<SceneObjectV2> {
  if (!record(value) || !identifier(value.id)) return fail("scene_object_invalid", path, "Scene object requires a stable ID.");
  if (!record(value.transform, ["positionMeters", "rotationRadians", "scale"])
    || !record(value.transform.positionMeters, ["x", "y", "z"])
    || !record(value.transform.rotationRadians, ["x", "y", "z"])
    || !record(value.transform.scale, ["x", "y", "z"])) {
    return fail("scene_transform_invalid", `${path}.transform`, "Transform must use plain data vectors.");
  }
  if (value.kind !== "model") {
    if (value.kind === "anchor" && (!record(value.anchor, ["id", "kind", "capabilities", "geometryRef"])
      || !dataArray(value.anchor.capabilities, 3))) {
      return fail("scene_object_invalid", `${path}.anchor`, "Anchor requires plain data fields and a bounded capability list.");
    }
    if (value.kind === "collider" && !record(value.sizeMeters, ["x", "y", "z"])) {
      return fail("scene_collider_invalid", `${path}.sizeMeters`, "Collider size must use a plain data vector.");
    }
    const legacy = validateSceneDraft({ schemaVersion: 1, objects: [value] });
    if (!legacy.ok) return { ok: false, diagnostics: legacy.diagnostics.map(item => ({ ...item, path: item.path.replace(/^objects\[0\]/, path) })) };
    return ok(legacy.value.objects[0] as Exclude<SceneObjectV1, SceneModelObjectV1>);
  }
  if (!record(value, ["id", "kind", "asset", "transform", "components"])) {
    return fail("scene_object_invalid", path, "Model contains unsupported fields.");
  }
  const transform = normalizeSceneTransform(value.transform);
  if (!transform) return fail("scene_transform_invalid", `${path}.transform`, "Model transform is outside the scene bounds.");
  const asset = assetRef(value.asset);
  if (!asset) return fail("scene_asset_ref_invalid", `${path}.asset`, "Model must reference a pinned asset or factory.");
  const model = { kind: "model", id: value.id, transform, asset } as const;
  if (value.components === undefined) return ok(Object.freeze(model));
  if (!record(value.components, ["placement", "motion", "animation"])) {
    return fail("scene_v2_components_invalid", `${path}.components`, "Model contains unsupported components.");
  }
  const raw = value.components;
  const checkedPlacement = raw.placement === undefined ? undefined : placement(raw.placement);
  const checkedMotion = raw.motion === undefined ? undefined : motion(raw.motion);
  const checkedAnimation = raw.animation === undefined ? undefined : animation(raw.animation);
  if (raw.placement !== undefined && !checkedPlacement) return fail("scene_v2_placement_invalid", `${path}.components.placement`, "Placement kind or parameters are invalid.");
  if (raw.motion !== undefined && !checkedMotion) return fail("scene_v2_motion_invalid", `${path}.components.motion`, "Motion kind or parameters are invalid.");
  if (raw.animation !== undefined && !checkedAnimation) return fail("scene_v2_animation_invalid", `${path}.components.animation`, "Animation requires a named and versioned binding.");
  return ok(Object.freeze({ ...model, components: Object.freeze({
    ...(checkedPlacement && { placement: checkedPlacement }),
    ...(checkedMotion && { motion: checkedMotion }),
    ...(checkedAnimation && { animation: checkedAnimation }),
  }) }));
}

/** Validate the scene data and path graph. Asset resolution and animation allowlists are Host responsibilities. */
export function validateSceneDraftV2(value: unknown): Result<SceneDraftV2> {
  if (!record(value, ["schemaVersion", "objects", "paths"]) || value.schemaVersion !== 2) {
    return fail("scene_v2_invalid_shape", "$", "An explicit Scene V2 version is required.");
  }
  if (!dataArray(value.objects, SCENE_V2_LIMITS.objects) || !dataArray(value.paths, SCENE_V2_LIMITS.paths)) {
    return fail("scene_v2_collection_invalid", "$", "Scene objects and paths must be bounded data arrays.");
  }
  const paths = new Map<string, ScenePathV1>();
  let totalPoints = 0;
  for (const [index, valuePath] of value.paths.entries()) {
    const key = `paths[${index}]`;
    const parsed = scenePath(valuePath, key);
    if (!parsed.ok) return parsed;
    if (paths.has(parsed.value.id)) return fail("scene_v2_path_duplicate_id", `${key}.id`, "Path IDs must be unique.");
    totalPoints += parsed.value.pointsMeters.length;
    if (totalPoints > SCENE_V2_LIMITS.totalPoints) return fail("scene_v2_path_budget_exceeded", "paths", "Scene exceeds its total path point budget.");
    paths.set(parsed.value.id, parsed.value);
  }
  const objects: SceneObjectV2[] = [];
  const ids = new Set<string>();
  let colliders = 0;
  for (const [index, valueObject] of value.objects.entries()) {
    const key = `objects[${index}]`;
    const parsed = sceneObject(valueObject, key);
    if (!parsed.ok) return parsed;
    const object = parsed.value;
    if (ids.has(object.id)) return fail("scene_object_duplicate_id", `${key}.id`, "Scene object IDs must be unique.");
    ids.add(object.id);
    if (object.kind === "collider" && ++colliders > SCENE_V2_LIMITS.colliders) {
      return fail("scene_collider_budget_exceeded", "objects", "Scene exceeds its static collider budget.");
    }
    const motion = object.kind === "model" ? object.components?.motion : undefined;
    if (motion?.kind === "path-follow") {
      const path = paths.get(motion.pathId);
      if (!path || (motion.loop && !path.closed)) {
        return fail("scene_v2_motion_path_invalid", `${key}.components.motion.pathId`, "Motion requires an existing path and looped motion requires a closed path.");
      }
    }
    objects.push(object);
  }
  return ok(Object.freeze({ schemaVersion: 2, objects: Object.freeze(objects), paths: Object.freeze([...paths.values()]) }));
}

/** V1 models retain their exact asset, transform and implicit absolute placement. */
export function migrateSceneDraftV1(value: unknown): Result<SceneDraftV2> {
  const legacy: Result<SceneDraftV1> = validateSceneDraft(value);
  if (!legacy.ok) return legacy;
  return validateSceneDraftV2({
    schemaVersion: 2, paths: [],
    objects: legacy.value.objects.map(object => object.kind === "model"
      ? { ...object, asset: { kind: "model", ref: object.asset } } : object),
  });
}

/** Atomically apply a batch to a detached V2 draft, then validate the final reference graph. */
export function applySceneOperationsV2(base: unknown, operations: unknown): Result<SceneDraftV2> {
  const scene = validateSceneDraftV2(base);
  if (!scene.ok) return scene;
  if (!dataArray(operations, SCENE_V2_LIMITS.operations) || operations.length === 0) {
    return fail("scene_v2_operations_invalid", "operations", "A batch requires a bounded, nonempty data array.");
  }
  const objects = new Map(scene.value.objects.map(object => [object.id, object]));
  const paths = new Map(scene.value.paths.map(path => [path.id, path]));
  for (const [index, operation] of operations.entries()) {
    const key = `operations[${index}]`;
    if (!record(operation)) return fail("scene_v2_operation_invalid", key, "Operation must be a data object.");
    if (operation.op === "scene.object.upsert" && record(operation, ["op", "object"])) {
      const result = sceneObject(operation.object, `${key}.object`);
      if (!result.ok) return result;
      objects.set(result.value.id, result.value);
    } else if (operation.op === "scene.path.upsert" && record(operation, ["op", "path"])) {
      const result = scenePath(operation.path, `${key}.path`);
      if (!result.ok) return result;
      paths.set(result.value.id, result.value);
    } else if (operation.op === "scene.object.remove" && record(operation, ["op", "objectId"]) && identifier(operation.objectId)) {
      objects.delete(operation.objectId);
    } else if (operation.op === "scene.path.remove" && record(operation, ["op", "pathId"]) && identifier(operation.pathId)) {
      paths.delete(operation.pathId);
    } else {
      return fail("scene_v2_operation_invalid", key, "Unsupported scene operation or fields.");
    }
  }
  return validateSceneDraftV2({ schemaVersion: 2, objects: [...objects.values()], paths: [...paths.values()] });
}

/** Content identity for a validated Scene V2. Runtime positions and City revisions are outside this domain. */
export function computeSceneDigestV2(scene: SceneDraftV2) {
  return canonicalDigest({ domain: "oh-agent.scene.v2", scene });
}
