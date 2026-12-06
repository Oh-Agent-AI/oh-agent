/**
 * 游戏作用域 KV 的应用侧适配器（迁移 SPEC §6.3 / R5）：GameStorageAPIV1
 * （city-game-sdk src/api/v2.ts）的宿主方法面 plugin.storage.game.get/put/cas/delete/
 * listKeys（宿主实现 apps/desktop/src-tauri/src/game_storage.rs）。作用域 =
 * installationId + playerScope + gameId，由可信 City 适配器声明（宿主只做形状与
 * 遍历防护）；内置游戏与 App 同生命周期（installationId = builtin，playerScope =
 * 本地档案主体），代码游戏包接入时改传 launch grant 的 installationId/playerScope。
 * 一次性迁移读取（读兼容一个版本）：新作用域 miss 时读旧 stateKey 一次，读到即
 * cas(expectedRevision=0) 写回新作用域——并发首迁只成功一份，冲突后以新作用域现值
 * 为准，绝不写回旧通道。旧通道读取失败由调用方决定策略（档案尽力兼容、检查点
 * fail-closed）。错误通道只携带宿主原因码（storage_unavailable / revision_conflict /
 * permission_denied / …），当前 revision 经 get 重读取得。
 */
import { invokeHost } from "../host";
import type { PluginResponseV1 } from "@agent-vitals/app-sdk";

export type GameStorageScopeV1 = Readonly<{
  gameId: string;
  installationId: string;
  playerScope: Readonly<{ playerId: string; kind: "local-profile" | "preview" }>;
}>;

export type GameStorageRecordV1 = Readonly<{ value: unknown; revision: number }>;

/** 内置游戏与 App 同生命周期：档案随本机 App 留存，无独立安装记录。 */
export const BUILTIN_INSTALLATION_ID = "builtin";
/** 本地玩家主体（与 city_runtime 的 local player 同一稳定主体）。 */
const LOCAL_PLAYER_SCOPE = { playerId: "local-profile-v1", kind: "local-profile" } as const;

export function builtinGameScope(gameId: string): GameStorageScopeV1 {
  return { gameId, installationId: BUILTIN_INSTALLATION_ID, playerScope: { ...LOCAL_PLAYER_SCOPE } };
}

/** 原生 IO 面（注入点：测试用假实现替换，不触达 host 信封）。 */
export type GameStorageIo = {
  request: <T>(scope: GameStorageScopeV1, action: string, payload: Record<string, unknown>) => Promise<T>;
};

async function nativeRequest<T>(scope: GameStorageScopeV1, action: string, payload: Record<string, unknown>): Promise<T> {
  const requestId = `city-game-storage-${crypto.randomUUID()}`;
  const response = await invokeHost<PluginResponseV1<T>>("plugin_request", { request: {
    version: 1, instanceId: window.__AV_PLUGIN_INSTANCE__, requestId,
    method: `plugin.storage.game.${action}`,
    payload: { ...scope, ...payload },
  } });
  if (response.version !== 1 || response.requestId !== requestId || !response.ok || !response.result) {
    throw new Error(response.error?.code ?? "storage_unavailable");
  }
  return response.result;
}

const defaultIo: GameStorageIo = { request: nativeRequest };

function validRevision(revision: unknown): revision is number {
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0;
}

export async function gameStorageGet(scope: GameStorageScopeV1, key: string, io: GameStorageIo = defaultIo): Promise<GameStorageRecordV1> {
  const result = await io.request<GameStorageRecordV1>(scope, "get", { key });
  if (!validRevision(result.revision)) throw new Error("storage_unavailable");
  return result;
}

/** 无条件覆盖（宿主 put）：新 revision 由返回值给出，调用方按语义校验。 */
export async function gameStoragePut(scope: GameStorageScopeV1, key: string, value: object, io: GameStorageIo = defaultIo): Promise<number> {
  const result = await io.request<{ revision: number }>(scope, "put", { key, value });
  if (!validRevision(result.revision) || result.revision < 1) throw new Error("storage_unavailable");
  return result.revision;
}

/** revision CAS（宿主 cas）：冲突 fail-closed（revision_conflict），当前 revision 由 get 重读取得。 */
export async function gameStorageCas(scope: GameStorageScopeV1, key: string, expectedRevision: number, value: object,
  operationId: string, io: GameStorageIo = defaultIo): Promise<number> {
  const result = await io.request<{ revision: number }>(scope, "cas", { key, expectedRevision, value, operationId });
  if (result.revision !== expectedRevision + 1) throw new Error("storage_unavailable");
  return result.revision;
}

export async function gameStorageDelete(scope: GameStorageScopeV1, key: string, expectedRevision: number,
  operationId: string, io: GameStorageIo = defaultIo): Promise<void> {
  const result = await io.request<{ deleted: boolean }>(scope, "delete", { key, expectedRevision, operationId });
  if (result.deleted !== true) throw new Error("storage_unavailable");
}

export async function gameStorageListKeys(scope: GameStorageScopeV1, prefix: string | undefined,
  io: GameStorageIo = defaultIo): Promise<{ keys: readonly string[]; truncated: boolean }> {
  const result = await io.request<{ keys: string[]; truncated: boolean }>(scope, "listKeys",
    prefix === undefined ? {} : { prefix });
  if (!Array.isArray(result.keys) || typeof result.truncated !== "boolean") throw new Error("storage_unavailable");
  return { keys: result.keys, truncated: result.truncated };
}

/**
 * 一次性迁移读取（读兼容一个版本，SPEC §6.3）：新作用域命中直接返回；miss 时
 * `readLegacy` 读旧通道一次，读到非空即 cas(expectedRevision=0) 写回新作用域。
 * 旧通道读取错误按原样抛出（fail-closed 语义由调用方决定是否 try/catch 吞掉）。
 */
export async function gameStorageGetMigrated(scope: GameStorageScopeV1, key: string,
  readLegacy: () => Promise<GameStorageRecordV1 | null>, io: GameStorageIo = defaultIo): Promise<GameStorageRecordV1> {
  const current = await gameStorageGet(scope, key, io);
  // A nonzero revision with a null value is a deletion marker. Reading the
  // old channel again would resurrect data that the user already deleted.
  if (current.value !== null || current.revision !== 0) return current;
  const legacy = await readLegacy();
  if (!legacy || legacy.value === null || legacy.value === undefined) return current;
  try {
    const revision = await gameStorageCas(scope, key, current.revision, legacy.value as object,
      `city-game-storage-migrate-${crypto.randomUUID()}`, io);
    return { value: legacy.value, revision };
  } catch (error) {
    if (error instanceof Error && error.message === "revision_conflict") {
      // 并发首迁：另一路已写回，以新作用域现值为准（不覆盖、不写回旧通道）。
      return gameStorageGet(scope, key, io);
    }
    throw error;
  }
}
