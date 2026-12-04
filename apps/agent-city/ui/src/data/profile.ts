/**
 * 飞行档案端口（§9，G3.2）的应用侧适配器：三级降级（原生 plugin.storage.game →
 * 浏览器预览 origin 的有界 localStorage → 内存）。契约与宽容校验单源在
 * @oh-agent/miami-flight/profilePort（SPEC PR-06）。R5：原生 tier 已切换到游戏
 * 作用域 KV（SPEC §6.3，作用域 = installationId + playerScope + gameId）；旧
 * stateKeys（plugin.state flight-profile:v1）做一次性迁移读取（读兼容一个版本）。
 */
import { embedded } from "../host";
import { builtinGameScope, gameStorageCas, gameStorageGetMigrated, type GameStorageRecordV1 } from "./gameStorage";
import { EMPTY_PROFILE, PROFILE_KEY, mergeRecord, parseProfile,
  type FlightProfileV1, type FlightRecord, type ProfilePort } from "@oh-agent/miami-flight/profilePort";
export { EMPTY_PROFILE, PROFILE_KEY, parseProfile, mergeRecord,
  type FlightProfileV1, type FlightRecord, type ProfilePort, type ProfilePortTier } from "@oh-agent/miami-flight/profilePort";

const LOCAL_STORAGE_KEY = "city.flight-profile.v1";
const FLIGHT_SCOPE = builtinGameScope("miami-flight");

async function nativeRead(): Promise<{ value: unknown; revision: number } | null> {
  const record = await gameStorageGetMigrated(FLIGHT_SCOPE, PROFILE_KEY, async () => {
    // 旧 stateKeys（读兼容一个版本，R5）：迁移前的档案仍在 plugin.state 通道；
    // 档案迁移走尽力而为——旧通道失败按无旧数据处理，不阻塞新作用域。
    try {
      const { invokeHost } = await import("../host");
      const requestId = `city-profile-read-${Date.now()}`;
      const response = await invokeHost<{ version: number; requestId: string; ok: boolean;
        result?: { value: unknown; revision: number } }>("plugin_request", { request: {
        version: 1, instanceId: window.__AV_PLUGIN_INSTANCE__, requestId, method: "plugin.state.read",
        payload: { key: PROFILE_KEY },
      } });
      if (response.version !== 1 || response.requestId !== requestId || !response.ok || !response.result) return null;
      return response.result as GameStorageRecordV1;
    } catch {
      return null;
    }
  });
  return { value: record.value, revision: record.revision };
}

async function nativeWrite(revision: number, value: FlightProfileV1): Promise<number> {
  return gameStorageCas(FLIGHT_SCOPE, PROFILE_KEY, revision, value, `city-profile-write-${Date.now()}`);
}

/** 原生 IO 面（注入点：测试用假实现替换，不触达 host 信封）。 */
export type NativeStateIo = {
  read: typeof nativeRead;
  write: typeof nativeWrite;
};

const defaultNativeIo: NativeStateIo = { read: nativeRead, write: nativeWrite };

function localRead(): { value: unknown } | null {
  try {
    const text = localStorage.getItem(LOCAL_STORAGE_KEY);
    return text === null ? null : { value: JSON.parse(text) };
  } catch {
    return null; // 解析失败或存储不可用 → 空档案/内存
  }
}

function localWrite(value: FlightProfileV1): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(value));
  } catch {
    throw new Error("local_storage_unavailable");
  }
}

/**
 * 载入档案：优先原生端口（真实 WebView）。原生读取报「损坏」（state_unavailable）时
 * 先尝试一次修复写（revision 0 + 空档案）——宿主会备份损坏副本并重建文件，原生层
 * 自愈后再继续用原生；修复失败或其他错误（端口不存在/未授权）才降级 localStorage。
 * 不做修复写的旧问题：原生持续损坏、成绩永远只落在回退层（Rust 端备份逻辑永不触发）。
 */
export async function loadProfilePort(native: NativeStateIo = defaultNativeIo): Promise<ProfilePort> {
  if (embedded() && window.__AV_PLUGIN_INSTANCE__) {
    try {
      const read = await native.read();
      if (read && read.value !== null) {
        const parsed = parseProfile(read.value);
        if (parsed) {
          return {
            tier: "native",
            profile: parsed.profile,
            readOnly: parsed.readOnly,
            revision: read.revision,
          } as ProfilePort & { revision: number };
        }
        // 结构损坏（宿主信封有效、档案内容不合法）：只读降级——原件原封保留在
        // 原生存储（宿主按设计不感知业务 schema，不会备份这类文件），空档案仅在
        // 内存启用，绝不写回覆盖（§9「不能静默覆盖」；新成绩经 HUD 标注未保存）。
        return {
          tier: "native",
          profile: { ...EMPTY_PROFILE },
          readOnly: true,
          revision: read.revision,
        } as ProfilePort & { revision: number };
      }
      return {
        tier: "native",
        profile: { ...EMPTY_PROFILE },
        readOnly: false,
        revision: read?.revision ?? 0,
      } as ProfilePort & { revision: number };
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "state_unavailable" || code === "storage_unavailable") {
        try {
          // 修复写：宿主端 load() 仍读出损坏 → 备份 .corrupt-* → 落新档
          // （storage.game 与旧 plugin.state 同一自愈路径；若此刻文件已变有效会
          // 得到 revision_conflict，同样落到降级分支）。
          const revision = await native.write(0, { ...EMPTY_PROFILE });
          return { tier: "native", profile: { ...EMPTY_PROFILE }, readOnly: false, revision } as ProfilePort & { revision: number };
        } catch {
          // 修复失败（IO 故障/宿主拒绝）：降级。
        }
      }
      // 原生端口不可用（预览 iframe / 宿主旧版本 / 持续 IO 故障）：降到 localStorage。
    }
  }
  const local = localRead();
  const parsed = local?.value ? parseProfile(local.value) : null;
  if (parsed) {
    if (parsed.readOnly) return { tier: "local", profile: parsed.profile, readOnly: true };
    try {
      localWrite(parsed.profile);
      return { tier: "local", profile: parsed.profile, readOnly: parsed.readOnly };
    } catch {
      // 存储只读/满：内存档。
    }
  }
  return { tier: "memory", profile: parsed?.profile ?? { ...EMPTY_PROFILE }, readOnly: false };
}

/** 保存档案（设置变更与比赛结算时调用，不逐帧）。失败返回 false（HUD 显示「本次成绩尚未保存」）。 */
export async function saveProfile(port: ProfilePort, profile: FlightProfileV1, native: NativeStateIo = defaultNativeIo): Promise<ProfilePort> {
  if (port.readOnly) return port; // 只读降级不写回（未知版本不覆盖）
  if (port.tier === "native" && "revision" in port) {
    const revision = (port as ProfilePort & { revision: number }).revision;
    try {
      const next = await native.write(revision, profile);
      return { ...port, profile, revision: next } as ProfilePort & { revision: number };
    } catch (error) {
      if (error instanceof Error && error.message === "revision_conflict") {
        // 冲突：重读 → 合并（已知成绩不被旧状态静默覆盖）→ 重写一次。
        try {
          const read = await native.read();
          const parsed = read && read.value !== null ? parseProfile(read.value) : null;
          if (read && read.value !== null && (!parsed || parsed.readOnly)) {
            return { ...port, profile, readOnly: true };
          }
          const merged = parsed ? parsed.profile : { ...EMPTY_PROFILE };
          let combined = merged;
          for (const record of profile.records) combined = mergeRecord(combined, record);
          const next = await native.write(read?.revision ?? 0, combined);
          return { tier: "native", profile: combined, readOnly: false, revision: next } as ProfilePort & { revision: number };
        } catch {
          return { ...port, profile, readOnly: true };
        }
      }
      return { ...port, profile, readOnly: true };
    }
  }
  if (port.tier === "local") {
    try {
      localWrite(profile);
      return { ...port, profile };
    } catch {
      return { tier: "memory", profile, readOnly: false };
    }
  }
  return { ...port, profile }; // 内存档：本次会话内保留
}
