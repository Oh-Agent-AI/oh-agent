/**
 * 正式 Runner 的引导参数（RUN-01 SPEC §5.2）：由 Host 初始化脚本注入的
 * `__AV_RUN_BOOT__`，键集固定，绝不包含 grant、权限清单或字节。校验失败即
 * 终止态——绝不回退猜测身份。
 */
import { validateCityWorldProfile } from "@oh-agent/city-sdk";
import { MIAMI_CITY_WORLD_V1, type CityWorldProfileV1 } from "../engine/cityWorldProfile";
import { coercePlanPatch, type PlanPatchV1 } from "../engine/planPatch";

export type CodeRunSource = Readonly<{
  cityId: string;
  cityRevision: number;
  seed: number;
  profile: CityWorldProfileV1;
  planPatch: PlanPatchV1 | null;
  /** RUN-02A：启动时冻结的 Scene Overlay digest；无 overlay 的旧 City 为 null。 */
  sceneDigest: string | null;
  /** RUN-02A：若 overlay 引用 model 资产，bootstrap 附带 world-package 身份；factory-only 为 null。 */
  worldPackage: Readonly<{ packageId: string; version: string; contentDigest?: string | null }> | null;
}>;

export type CodeRunBoot = Readonly<{
  runId: string;
  cityId: string;
  cityRevision: number;
  gameId: string;
  entry: string;
  entryExport: string;
  presentation: string;
  contentDigest: string;
  source: CodeRunSource;
}>;

export type CodeRunBootResult =
  | Readonly<{ ok: true; value: CodeRunBoot }>
  | Readonly<{ ok: false; error: string }>;

declare global {
  interface Window {
    __AV_RUN_BOOT__?: unknown;
    __AV_RUN_ID__?: string;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function requiredString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value.length > 0 && value.length <= 256 ? value : null;
}

export function readCodeRunBoot(): CodeRunBootResult {
  const candidate = window.__AV_RUN_BOOT__;
  if (!isRecord(candidate)) return { ok: false, error: "运行参数不可用，请从 City 重新启动。" };
  const runId = requiredString(candidate, "runId");
  const gameId = requiredString(candidate, "gameId");
  const entry = requiredString(candidate, "entry");
  const entryExport = requiredString(candidate, "entryExport");
  const presentation = requiredString(candidate, "presentation");
  const contentDigest = requiredString(candidate, "contentDigest");
  const cityId = requiredString(candidate, "cityId");
  const cityRevision = candidate.cityRevision;
  if (!runId || !gameId || !entry || !entryExport || !presentation || !contentDigest
    || !cityId || typeof cityRevision !== "number" || !Number.isSafeInteger(cityRevision) || cityRevision < 0) {
    return { ok: false, error: "运行身份不完整，请从 City 重新启动。" };
  }
  const source = candidate.source;
  if (!isRecord(source)) return { ok: false, error: "运行城市来源无效，请重新启动。" };
  const sourceCityId = requiredString(source, "cityId");
  const sourceRevision = source.cityRevision;
  const seed = source.seed;
  if (!sourceCityId || typeof sourceRevision !== "number" || !Number.isSafeInteger(sourceRevision) || sourceRevision < 0
    || typeof seed !== "number" || !Number.isFinite(seed)) {
    return { ok: false, error: "运行城市来源无效，请重新启动。" };
  }
  if (sourceCityId !== cityId || sourceRevision !== cityRevision) {
    return { ok: false, error: "运行城市身份不一致，请重新启动。" };
  }
  let profile: CityWorldProfileV1 = MIAMI_CITY_WORLD_V1;
  if (source.profile !== undefined) {
    const parsed = validateCityWorldProfile(source.profile);
    if (!parsed.ok) return { ok: false, error: `城市 Profile 无效（${parsed.diagnostics[0]?.code ?? "world_profile_invalid"}）。` };
    profile = parsed.value;
  }
  let planPatch: PlanPatchV1 | null = null;
  if (source.planPatch !== undefined && source.planPatch !== null) {
    planPatch = coercePlanPatch(source.planPatch);
    if (!planPatch || planPatch.seed !== seed) return { ok: false, error: "城市编辑补丁无效或与当前城市不匹配。" };
  }
  // RUN-02A：sceneDigest / worldPackage 可空（旧 City 无 overlay）；非法形状 fail-closed。
  let sceneDigest: string | null = null;
  if (source.sceneDigest !== undefined && source.sceneDigest !== null) {
    if (typeof source.sceneDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(source.sceneDigest)) {
      return { ok: false, error: "运行世界身份无效，请重新启动。" };
    }
    sceneDigest = source.sceneDigest;
  }
  let worldPackage: CodeRunSource["worldPackage"] = null;
  if (source.worldPackage !== undefined && source.worldPackage !== null) {
    if (!isRecord(source.worldPackage)) return { ok: false, error: "运行世界资产身份无效，请重新启动。" };
    const packageId = requiredString(source.worldPackage, "packageId");
    const version = requiredString(source.worldPackage, "version");
    if (!packageId || !version) return { ok: false, error: "运行世界资产身份无效，请重新启动。" };
    const contentDigest = source.worldPackage.contentDigest;
    if (contentDigest !== undefined && contentDigest !== null
      && (typeof contentDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(contentDigest))) {
      return { ok: false, error: "运行世界资产身份无效，请重新启动。" };
    }
    worldPackage = {
      packageId, version,
      ...(typeof contentDigest === "string" ? { contentDigest } : contentDigest === null ? { contentDigest: null } : {}),
    };
  }
  return { ok: true, value: {
    runId, cityId, cityRevision, gameId, entry, entryExport, presentation, contentDigest,
    source: { cityId: sourceCityId, cityRevision: sourceRevision, seed, profile, planPatch, sceneDigest, worldPackage },
  } };
}
