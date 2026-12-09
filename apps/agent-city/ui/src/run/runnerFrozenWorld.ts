/**
 * RUN-02A：从 Host 窄面读取本 Run 启动时冻结的世界，投影为 W05
 * WorldSceneCandidateProps（viewRole=base）。无 overlay → null（旧 City 正常）；
 * 形状损坏 → 抛错 fail-closed。不新建世界状态协议。
 */
import {
  validateCityProjectAssetCatalog,
  validateSceneDraftV2,
  type CityProjectAssetCatalogV1,
} from "@oh-agent/city-sdk";
import type { WorldSceneCandidateProps } from "@oh-agent/city-sdk/scene-runtime";
import type { CodeRunBoot } from "./boot";

/** Host city.game.run.world.read 回包（与 cityRuntimeCalls.CityGameRunWorldV1 对齐）。 */
export type CityGameRunWorldV1 = Readonly<{
  cityId: string;
  cityRevision: number;
  sceneDigest: string | null;
  sceneOverlay: Readonly<{ schemaVersion: 1; sceneDigest: string; scene: unknown }> | null;
  worldPackage: Readonly<{ packageId: string; version: string; contentDigest?: string | null }> | null;
  assets: unknown | null;
}>;

const emptyAssets: CityProjectAssetCatalogV1 = { schemaVersion: 1, entries: [] };

export type RunnerFrozenWorldV1 = Readonly<{
  cityId: string;
  cityRevision: number;
  sceneDigest: string | null;
  candidate: WorldSceneCandidateProps | null;
  raw: CityGameRunWorldV1;
}>;

function isOverlay(value: unknown): value is Readonly<{ schemaVersion: 1; sceneDigest: string; scene: unknown }> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && (value as { schemaVersion?: unknown }).schemaVersion === 1
    && typeof (value as { sceneDigest?: unknown }).sceneDigest === "string"
    && /^sha256:[0-9a-f]{64}$/.test((value as { sceneDigest: string }).sceneDigest)
    && (value as { scene?: unknown }).scene !== undefined;
}

/** 解析 Host world.read 回包；可选对照 boot 身份。 */
export function parseRunnerFrozenWorld(
  raw: CityGameRunWorldV1,
  boot: Pick<CodeRunBoot, "cityId" | "cityRevision" | "source">,
  files: ReadonlyMap<string, Uint8Array> = new Map(),
): RunnerFrozenWorldV1 {
  if (raw.cityId !== boot.cityId || raw.cityRevision !== boot.cityRevision) {
    throw new Error("run_city_scene_mismatch");
  }
  const expectedDigest = boot.source.sceneDigest;
  if (raw.sceneOverlay == null || raw.sceneOverlay === undefined) {
    if (expectedDigest) throw new Error("run_city_scene_mismatch");
    if (raw.sceneDigest != null && raw.sceneDigest !== undefined) throw new Error("run_city_scene_invalid");
    return { cityId: raw.cityId, cityRevision: raw.cityRevision, sceneDigest: null, candidate: null, raw };
  }
  if (!isOverlay(raw.sceneOverlay)) throw new Error("run_city_scene_invalid");
  if (raw.sceneDigest != null && raw.sceneDigest !== raw.sceneOverlay.sceneDigest) {
    throw new Error("run_city_scene_invalid");
  }
  if (expectedDigest && expectedDigest !== raw.sceneOverlay.sceneDigest) {
    throw new Error("run_city_scene_mismatch");
  }
  const sceneChecked = validateSceneDraftV2(raw.sceneOverlay.scene);
  if (!sceneChecked.ok) throw new Error("run_city_scene_invalid");
  const scene = sceneChecked.value;
  let assets = emptyAssets;
  if (raw.assets != null && raw.assets !== undefined) {
    const checked = validateCityProjectAssetCatalog(raw.assets);
    if (!checked.ok) throw new Error("run_city_scene_invalid");
    assets = checked.value;
  }
  const candidate: WorldSceneCandidateProps = {
    scope: { cityId: raw.cityId, editorSessionId: "runner-frozen", viewRole: "base" },
    definition: scene,
    sceneDigest: raw.sceneOverlay.sceneDigest,
    baseRevision: raw.cityRevision,
    candidateRevision: raw.cityRevision,
    assets,
    files,
  };
  return {
    cityId: raw.cityId,
    cityRevision: raw.cityRevision,
    sceneDigest: raw.sceneOverlay.sceneDigest,
    candidate,
    raw,
  };
}

/** 读取冻结世界并按需拉齐 model 资产字节。Host 调用延迟 import，便于纯解析单测。 */
export async function loadRunnerFrozenWorld(boot: CodeRunBoot): Promise<RunnerFrozenWorldV1> {
  const { readCityGameRunWorld, readCityGameRunWorldAsset } = await import("../game/codeGameHost/cityRuntimeCalls");
  const raw = await readCityGameRunWorld();
  const files = new Map<string, Uint8Array>();
  if (raw.assets && typeof raw.assets === "object" && !Array.isArray(raw.assets)) {
    const entries = (raw.assets as { entries?: unknown }).entries;
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (!entry || typeof entry !== "object") continue;
        const path = (entry as { relativePath?: unknown }).relativePath;
        if (typeof path !== "string" || !path) continue;
        files.set(path, await readCityGameRunWorldAsset(path));
      }
    }
  }
  return parseRunnerFrozenWorld(raw, boot, files);
}
