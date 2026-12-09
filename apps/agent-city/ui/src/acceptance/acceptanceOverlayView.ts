/**
 * 仅验收用（RUN-02A (a) 对照）。Host 只在环境变量 OH_AGENT_ACCEPTANCE=1 时，
 * 在窗口 initialization script 写入 window.__OH_AGENT_ACCEPTANCE__ = true，
 * 并给 City 插件窗口写入 window.__OH_AGENT_ACCEPTANCE_CITY__（已提交 overlay + seed/profile）。
 * 开关关闭时本模块不做任何事。
 */
import { computeSceneDigestV2, validateCityWorldProfile, validateSceneDraftV2 } from "@oh-agent/city-sdk";
import type { CityWorldProfileV1 } from "@oh-agent/city-sdk";
import type { WorldSceneCandidateProps } from "@oh-agent/city-sdk/scene-runtime";

type AcceptanceWindow = Window & {
  __OH_AGENT_ACCEPTANCE__?: unknown;
  __OH_AGENT_ACCEPTANCE_CITY__?: unknown;
};

export function acceptanceEnabled(scope: AcceptanceWindow | undefined = typeof window === "undefined" ? undefined : window): boolean {
  return scope?.__OH_AGENT_ACCEPTANCE__ === true;
}

export type AcceptanceCitySceneV1 = Readonly<{
  cityId: string;
  revision: number;
  seed: number | null;
  profile: CityWorldProfileV1 | null;
  candidate: WorldSceneCandidateProps | null;
  sceneDigest: string | null;
  /** 选作对照的实体（离原点最近的 model）。 */
  focusEntityId: string | null;
}>;

/** 选离原点最近的对象，作为两张对照图共同对准的实体。 */
export function pickFocusEntity(objects: readonly Readonly<{ id: string; transform?: { positionMeters?: { x: number; y: number; z: number } } }>[]): string | null {
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const object of objects) {
    const p = object.transform?.positionMeters;
    const distance = p ? Math.hypot(p.x, p.z) : Number.POSITIVE_INFINITY;
    if (best === null || distance < bestDistance) { best = object.id; bestDistance = distance; }
  }
  return best;
}

export function parseAcceptanceCityScene(raw: unknown): AcceptanceCitySceneV1 | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.cityId !== "string" || typeof value.revision !== "number") return null;
  const seed = typeof value.seed === "number" && Number.isSafeInteger(value.seed) ? value.seed : null;
  let profile: CityWorldProfileV1 | null = null;
  if (value.profile != null) {
    const checked = validateCityWorldProfile(value.profile);
    if (checked.ok) profile = checked.value;
  }
  let candidate: WorldSceneCandidateProps | null = null;
  let sceneDigest: string | null = null;
  let focusEntityId: string | null = null;
  const overlay = value.sceneOverlay;
  if (overlay && typeof overlay === "object" && !Array.isArray(overlay)) {
    const o = overlay as Record<string, unknown>;
    if (o.schemaVersion === 1 && typeof o.sceneDigest === "string") {
      const scene = validateSceneDraftV2(o.scene);
      if (scene.ok && computeSceneDigestV2(scene.value) === o.sceneDigest) {
        sceneDigest = o.sceneDigest;
        candidate = {
          scope: { cityId: value.cityId, editorSessionId: "acceptance-city", viewRole: "base" },
          definition: scene.value,
          sceneDigest: o.sceneDigest,
          baseRevision: value.revision,
          candidateRevision: value.revision,
          assets: { schemaVersion: 1, entries: [] },
          files: new Map(),
        };
        focusEntityId = pickFocusEntity(scene.value.objects as never);
      }
    }
  }
  return { cityId: value.cityId, revision: value.revision, seed, profile, candidate, sceneDigest, focusEntityId };
}

export function readAcceptanceCityScene(scope: AcceptanceWindow | undefined = typeof window === "undefined" ? undefined : window): AcceptanceCitySceneV1 | null {
  if (!acceptanceEnabled(scope)) return null;
  return parseAcceptanceCityScene(scope?.__OH_AGENT_ACCEPTANCE_CITY__);
}
