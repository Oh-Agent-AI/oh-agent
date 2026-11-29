import type { Object3D } from "three";
import { OFFICIAL_ASSET_FACTORIES_V1, resolveSceneAssetFactoryV1, type Result, type SceneAssetRefV2 } from "@oh-agent/city-sdk";
import { createBiplaneSceneModel } from "./biplaneSceneFactory";

type FactoryRef = Extract<SceneAssetRefV2, { kind: "factory" }>;

export interface SceneFactoryModel {
  readonly root: Object3D;
  readonly animations: ReadonlyMap<string, (deltaSeconds: number, params?: FactoryRef["params"]) => void>;
  /** W05：参数变更能否原位应用。缺省时调用方必须走 REPLACE_ASSET（先 stage 再 swap）。 */
  canApplyParameters?(params: FactoryRef["params"]): boolean;
  /** W05：原位应用参数；返回 false 表示必须换实例，调用方应保留旧实例。 */
  applyParameters?(params: FactoryRef["params"]): boolean;
  dispose(): void;
}

type CatalogFactory = (typeof OFFICIAL_ASSET_FACTORIES_V1)[number];
type FactoryKey<T> = T extends { id: infer Id extends string; version: infer Version extends string } ? `${Id}/${Version}` : never;
type ModelBuilder = (params: FactoryRef["params"]) => SceneFactoryModel | undefined;

const builders: Readonly<Partial<Record<string, ModelBuilder>>> = {
  "official.aircraft.biplane/1.0.0": createBiplaneSceneModel,
} satisfies Record<FactoryKey<CatalogFactory>, ModelBuilder>;

/** Instantiate a trusted factory with instance-owned render resources and animation bindings. */
export function createSceneFactoryModel(ref: FactoryRef): Result<SceneFactoryModel> {
  const resolved = resolveSceneAssetFactoryV1(ref);
  if (!resolved.ok) return resolved;
  const { descriptor, params } = resolved.value;
  const model = builders[`${descriptor.id}/${descriptor.version}`]?.(params);
  if (!model) return { ok: false, diagnostics: [{
    code: "scene_v2_factory_unavailable", path: "asset", message: "The trusted factory cannot instantiate this asset.", severity: "error",
  }] };
  return { ok: true, value: model, diagnostics: [] };
}
