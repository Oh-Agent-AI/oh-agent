/**
 * W05 candidate 场景的中立 DTO 契约。这里只定义跨宿主/引擎共享的数据形状，
 * 不包含 Three.js、渲染器、资产池或 reconciler 实现——实现仍归 City Engine。
 * Studio 与 agent-city 必须消费同一份类型，禁止在应用之间互相 import 这些定义。
 */
import type { CityProjectAssetCatalogV1 } from "./types";
import type { SceneDraftV2 } from "./sceneV2";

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

export type PreviewEntityScene = Readonly<{
  viewRole: "base" | "candidate";
  candidateId?: string;
  candidateRevision?: number;
  baseRevision?: number;
  hostPreviewId?: string;
}>;

export type CityEntitySelection = Readonly<{
  entityId: string;
  label: string;
  kind: "scene-model" | "scene-collider" | "scene-anchor" | "city-building" | "city-decor";
  pose: Readonly<{ x: number; y: number; z: number; heading: number }>;
  /** Present for W05 pickable entities; absent for legacy City buildings/decor. */
  scene?: PreviewEntityScene;
}>;

export type WorldSceneCandidateStatus = "rendered" | "failed" | "stale";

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
  onStatus?: (status: WorldSceneCandidateStatus, code?: string) => void;
}>;
