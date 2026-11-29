import { OFFICIAL_ASSET_FACTORIES_V1 } from "./creatorAssetFactories.generated";
import type { SceneAssetRefV2, SceneDraftV2 } from "./sceneV2";
import type { Result } from "./types";

export { OFFICIAL_ASSET_FACTORIES_V1 } from "./creatorAssetFactories.generated";

type FactoryRef = Extract<SceneAssetRefV2, { kind: "factory" }>;
type ParameterValue = FactoryRef["params"][string];
type ParameterSchema =
  | Readonly<{ type: "number"; minimum?: number; maximum?: number; default?: number }>
  | Readonly<{ type: "string"; pattern?: string; maxLength?: number; default?: string }>
  | Readonly<{ type: "boolean"; default?: boolean }>;

interface ParametersSchema {
  readonly type: "object";
  readonly additionalProperties: false;
  readonly properties: Readonly<Record<string, ParameterSchema>>;
  readonly required?: readonly string[];
}

export interface CreatorAssetFactoryV1 {
  readonly id: string;
  readonly version: string;
  readonly digest: string;
  readonly name: string;
  readonly description: string;
  readonly sourceKind: "builtin-factory";
  readonly tags: readonly string[];
  readonly boundsMeters: Readonly<{ x: number; y: number; z: number }>;
  readonly forwardAxis: "+X" | "-Z";
  readonly parameterSchema: ParametersSchema;
  readonly animations: readonly Readonly<{ id: string; version: string; parameterSchema?: ParametersSchema }>[];
  readonly license: string;
  readonly attribution?: string;
}

const fail = (code: string, path: string, message: string): Result<never> => ({
  ok: false, diagnostics: [{ code, path, message, severity: "error" }],
});

function validParameter(value: ParameterValue, rule: ParameterSchema): boolean {
  switch (rule.type) {
    case "number":
      return typeof value === "number" && Number.isFinite(value)
        && value >= (rule.minimum ?? -Infinity) && value <= (rule.maximum ?? Infinity);
    case "string":
      return typeof value === "string" && value.length <= (rule.maxLength ?? 128)
        && (rule.pattern === undefined || new RegExp(rule.pattern).test(value));
    case "boolean":
      return typeof value === "boolean";
  }
}

function resolveParameters(params: FactoryRef["params"], schema: ParametersSchema): FactoryRef["params"] | undefined {
  if (Object.keys(params).some(key => !Object.hasOwn(schema.properties, key))) return undefined;
  const resolved: [string, ParameterValue][] = [];
  for (const [key, rule] of Object.entries(schema.properties)) {
    const value = (Object.hasOwn(params, key) ? params[key] : undefined) ?? rule.default;
    if (value === undefined) {
      if (schema.required?.includes(key)) return undefined;
    } else {
      if (!validParameter(value, rule)) return undefined;
      resolved.push([key, value]);
    }
  }
  return Object.freeze(Object.fromEntries(resolved));
}

/** Resolve a structurally validated reference. The caller owns the trusted catalog. */
export function resolveSceneAssetFactoryV1(ref: FactoryRef, catalog: readonly CreatorAssetFactoryV1[] = OFFICIAL_ASSET_FACTORIES_V1):
  Result<Readonly<{ descriptor: CreatorAssetFactoryV1; params: FactoryRef["params"] }>> {
  const descriptor = catalog.find(entry => entry.id === ref.id && entry.version === ref.version && entry.digest === ref.digest);
  if (!descriptor) return fail("scene_v2_factory_unavailable", "asset", "Factory ID, version and digest must match the official catalog.");
  const params = resolveParameters(ref.params, descriptor.parameterSchema);
  if (!params) return fail("scene_v2_factory_params_invalid", "asset.params", "Factory parameters do not match the catalog schema.");
  return { ok: true, value: Object.freeze({ descriptor, params }), diagnostics: [] };
}

/** Verify catalog bindings after structural validation. Packaged GLB assets still use their scoped asset proof. */
export function validateSceneFactoryBindingsV2(scene: SceneDraftV2): Result<SceneDraftV2> {
  for (const [index, object] of scene.objects.entries()) {
    if (object.kind !== "model") continue;
    const animation = object.components?.animation;
    const path = `objects[${index}]`;
    let binding: CreatorAssetFactoryV1["animations"][number] | undefined;
    if (object.asset.kind === "factory") {
      const resolved = resolveSceneAssetFactoryV1(object.asset);
      if (!resolved.ok) return { ok: false, diagnostics: resolved.diagnostics.map(item => ({ ...item, path: `${path}.${item.path}` })) };
      binding = animation && resolved.value.descriptor.animations.find(item => item.id === animation.id && item.version === animation.version);
    }
    const parameters = animation?.params ?? {};
    if (animation && (!binding || (binding.parameterSchema
      ? !resolveParameters(parameters, binding.parameterSchema)
      : Object.keys(parameters).length > 0))) {
      return fail("scene_v2_animation_unavailable", `${path}.components.animation`, "The pinned asset does not support the requested animation version or parameters.");
    }
  }
  return { ok: true, value: scene, diagnostics: [] };
}
