/**
 * 飞行档案端口（SPEC §6.3 / §9 G3.2）：FlightProfileV1 的读取/合并契约与宽容校验。
 * 这里只有纯形状与纯函数；三级降级的适配器（原生 plugin.state → 有界 localStorage → 内存）
 * 留应用侧（apps/agent-city/ui/src/data/profile.ts），宿主 storage.game Rust 实现落地后
 * 替换该适配器（R5，旧 stateKeys 做一次性迁移读取）。档案只含玩法记录：无 session handle、
 * 无提示词、无路径、无任务轨迹。
 */
export const PROFILE_KEY = "flight-profile:v1";
export const MAX_RECORDS = 20;

export type FlightRecord = { courseId: string; bestTimeMs: number; collisions: number };

export type FlightProfileV1 = {
  schemaVersion: 1;
  tutorialSeen: boolean;
  preferences: { muted: boolean; reducedCameraMotion: boolean };
  /** 顺序即最近访问序（末尾最新）；超额淘汰最旧（§9）。 */
  records: FlightRecord[];
};

export const EMPTY_PROFILE: FlightProfileV1 = {
  schemaVersion: 1,
  tutorialSeen: false,
  preferences: { muted: false, reducedCameraMotion: false },
  records: [],
};

export type ProfilePortTier = "native" | "local" | "memory";

export type ProfilePort = {
  tier: ProfilePortTier;
  profile: FlightProfileV1;
  /** true = 只读降级（未知新版本/持续写失败）：已知成绩不被旧状态静默覆盖。 */
  readOnly: boolean;
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 读取时验证：字段有限、版本已知；未知新版本只读降级；损坏（缺版本/缺结构）启用空档案。 */
export function parseProfile(value: unknown): { profile: FlightProfileV1; readOnly: boolean } | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (raw.schemaVersion !== 1) {
    if (typeof raw.schemaVersion === "number" && Number.isFinite(raw.schemaVersion) && raw.schemaVersion > 1) {
      // 未知新版本：只读降级为空档案（不写回、不覆盖）。
      return { profile: { ...EMPTY_PROFILE }, readOnly: true };
    }
    return null; // 缺版本/非法版本：按损坏处理（空档案，可写重建）
  }
  const records: FlightRecord[] = [];
  if (Array.isArray(raw.records)) {
    for (const entry of raw.records.slice(0, MAX_RECORDS)) {
      if (typeof entry !== "object" || entry === null) continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.courseId === "string" && record.courseId.length > 0 && record.courseId.length <= 128
        && finite(record.bestTimeMs) && record.bestTimeMs >= 0 && finite(record.collisions) && record.collisions >= 0) {
        records.push({ courseId: record.courseId, bestTimeMs: record.bestTimeMs, collisions: record.collisions });
      }
    }
  }
  const preferences = (typeof raw.preferences === "object" && raw.preferences !== null ? raw.preferences : {}) as Record<string, unknown>;
  return {
    profile: {
      schemaVersion: 1,
      tutorialSeen: raw.tutorialSeen === true,
      preferences: { muted: preferences.muted === true, reducedCameraMotion: preferences.reducedCameraMotion === true },
      records,
    },
    readOnly: false,
  };
}

/** 成绩合并：同路线取更优（最终用时，并列时碰撞少者）；记录移到末尾（最近访问）；超额淘汰最旧。 */
export function mergeRecord(profile: FlightProfileV1, record: FlightRecord): FlightProfileV1 {
  const kept = profile.records.filter((existing) => existing.courseId !== record.courseId);
  const previous = profile.records.find((existing) => existing.courseId === record.courseId);
  const better = !previous
    || record.bestTimeMs < previous.bestTimeMs
    || (record.bestTimeMs === previous.bestTimeMs && record.collisions < previous.collisions);
  const next = better ? record : previous;
  const records = [...kept, next].slice(-MAX_RECORDS);
  return { ...profile, records };
}
