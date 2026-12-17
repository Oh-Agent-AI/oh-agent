/**
 * RUN-05 W5-B：安装态入口模型的「读得到」这一半。
 *
 * 三件事，全部是纯逻辑（node 可测）：读安装行的资产清单（C5-01）、把一条资产拼成
 * `ohcityasset://` 的安装作用域 URL（W5-A 的 scheme 形状）、用 HTTP 单区间 `Range`
 * 分块取字节并**在 City 侧复核长度与 sha256**（I5-01 / I5-08）。
 *
 * 边界（为什么这里看起来「什么都不决定」）：
 * - 这份清单是**展示数据，不是授权**（C5-01 / I5-08）。字节通道由宿主每次重新核验
 *   sealed build；这里再核一次是防御性复核——客户端复核不过就丢字节，绝不放宽。
 * - **不决定「哪个资产是入口模型」**（那是 D5-F 尚未裁定的判据，W5-B 只提供能力）：
 *   本文件只按调用方给的 `assetId` 取资产，不维护 gameId → assetId 的映射表。
 * - **不解析 GLB**：字节交给 `entryModelLoader.ts`，解析失败与取字节失败是两种错误。
 * - 只读：不发写请求、不启动 Run、不碰 `city.game.run.bytes`（C5-08 红线 1）。
 */
import { sha256Bytes } from "@oh-agent/city-sdk";

/**
 * C5-01 的资产清单条目。字段与宿主 `creator_code_game::build_asset_index` 逐字对应：
 * `assetId/path/type` 来自 manifest，`sha256` 来自 build 记录（`sha256:` + 64 位小写 hex），
 * `byteLength` 来自文件 stat。
 */
export type CityGameInstallAssetV1 = Readonly<{
  assetId: string;
  path: string;
  type: string;
  sha256: string;
  byteLength: number;
}>;

/** 唯一能经字节通道取的资产类型（宿主也只服务这一类，其余 403 game_asset_invalid）。 */
export const ENTRY_MODEL_ASSET_TYPE = "model/glb";

/** 单次读取上限 512 KiB（G5-MVP-6；与宿主 `plugin_host.rs::MAX_ASSET_CHUNK_BYTES` 同值）。 */
export const INSTALL_ASSET_CHUNK_BYTES = 512 * 1024;

/** 单资产上限 8 MiB（与宿主 `city_game_install.rs::MAX_INSTALL_ASSET_BYTES` 同值）。 */
export const INSTALL_ASSET_MAX_BYTES = 8 * 1024 * 1024;

/** 一次读取最多发几个分块请求：8 MiB / 512 KiB = 16，留 4× 余量防对端回短块时死循环。 */
const MAX_CHUNKS = 64;

/**
 * scheme 路径段的字符集，与宿主 `valid_asset_id` / `valid_id` 同一口径：起首字母数字、
 * ≤128、字母数字加 `:. _-`。City 侧先挡一遍，避免拼出宿主一定不认的 URL。
 */
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const SHA256_DIGEST = /^sha256:[a-f0-9]{64}$/;
const BUILD_ID = /^[a-f0-9]{64}$/;

/**
 * 宿主错误码（`plugin_host.rs::asset_failure` 把码原样写进响应体）。City 侧只用这些码
 * 区分「没装 / 换 build / 摘要不命中 / 包坏了 / 太大 / 没授权」，不自行编造同义码。
 */
const HOST_ASSET_CODES: ReadonlySet<string> = new Set([
  "city_game_installation_not_found",
  "city_game_installation_changed",
  "game_asset_invalid",
  "game_package_integrity_failed",
  "game_asset_too_large",
  "game_argument_invalid",
  "permission_denied",
]);

/**
 * 运行时读清单：形状不对的条目**直接丢弃**（不编造摘要、不修正长度）；整份不是数组
 * （老宿主没有这个字段）→ 空清单。空清单在入口模型这条路上的含义是「该安装没有可用
 * 清单」，由调用方按 fail-closed 处理（无清单 ≠ 入口不存在，见 D5-C）。
 */
export function readInstallAssets(value: unknown): readonly CityGameInstallAssetV1[] {
  if (!Array.isArray(value)) return [];
  const assets: CityGameInstallAssetV1[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const { assetId, path, type, sha256, byteLength } = row;
    if (typeof assetId !== "string" || !SAFE_SEGMENT.test(assetId)) continue;
    if (typeof path !== "string" || path.length === 0 || path.length > 512 || path.includes("\\")) continue;
    if (typeof type !== "string" || type.length === 0 || type.length > 64) continue;
    if (typeof sha256 !== "string" || !SHA256_DIGEST.test(sha256)) continue;
    if (typeof byteLength !== "number" || !Number.isSafeInteger(byteLength) || byteLength <= 0) continue;
    assets.push({ assetId, path, type, sha256, byteLength });
  }
  return assets;
}

/** 安装行上的清单（`assets` 可能缺失：老宿主 / 预置行不承载入口模型）。 */
export function installAssetsOf(row: Readonly<{ assets?: unknown }>): readonly CityGameInstallAssetV1[] {
  return readInstallAssets(row.assets);
}

/**
 * 按 assetId 取一份入口模型资产。只认 `model/glb`——清单里有、但不是模型，等于
 * 「没有这个入口模型」，按 `entry_model_asset_missing` fail-closed（不静默挑别的资产）。
 */
export function entryModelAsset(assets: readonly CityGameInstallAssetV1[], assetId: string): CityGameInstallAssetV1 {
  const asset = assets.find(item => item.assetId === assetId && item.type === ENTRY_MODEL_ASSET_TYPE);
  if (!asset) throw new Error("entry_model_asset_missing");
  return asset;
}

export type InstallAssetScopeV1 = Readonly<{ installationId: string; buildId: string }>;

/**
 * W5-A 的安装作用域 URL（§6.6 #2 的修订形状）：
 * `ohcityasset://localhost/v1/install/<installationId>/<buildId>/<assetId>/<sha256>.glb`
 *
 * 三段都必须是宿主认得的形状：installationId/assetId 走 `SAFE_SEGMENT`，buildId 是 64 位
 * 小写 hex，摘要带 `sha256:` 前缀且只进文件名（不带冒号）。拼不出合法 URL 就报错——
 * 绝不「尽力拼一个」让宿主去猜（那会把错误变成 404）。
 */
export function installAssetUrl(scope: InstallAssetScopeV1, asset: CityGameInstallAssetV1): string {
  if (!SAFE_SEGMENT.test(scope.installationId)) throw new Error("entry_model_asset_ref_invalid");
  if (!BUILD_ID.test(scope.buildId)) throw new Error("entry_model_asset_ref_invalid");
  if (!SAFE_SEGMENT.test(asset.assetId)) throw new Error("entry_model_asset_ref_invalid");
  if (!SHA256_DIGEST.test(asset.sha256)) throw new Error("entry_model_asset_ref_invalid");
  return `ohcityasset://localhost/v1/install/${scope.installationId}/${scope.buildId}/${asset.assetId}/${asset.sha256.slice("sha256:".length)}.glb`;
}

/** 一次单区间读取的结果；`status` 是 HTTP 状态（宿主对 Range 回 206，越界回 416）。 */
export type InstallAssetRangeReadV1 = Readonly<{ status: number; body: Uint8Array }>;

/** 注入点：测试用它模拟宿主（分块、截断、错误码、200 整份），生产实现走 XHR。 */
export type InstallAssetRangeReaderV1 =
  (url: string, start: number, endExclusive: number) => Promise<InstallAssetRangeReadV1>;

/**
 * 生产实现：XHR + 单区间 `Range`。用 XHR 而不是 fetch，是因为 `ohcityasset://` 在这个
 * webview 里已被 `GLTFLoader`（走 `FileLoader` → XHR）验证可用；Range 由宿主
 * `requested_range` 按 512 KiB 裁块。
 */
function rangeReaderViaXhr(url: string, start: number, endExclusive: number): Promise<InstallAssetRangeReadV1> {
  if (typeof XMLHttpRequest === "undefined") return Promise.reject(new Error("entry_model_asset_transport_failed"));
  return new Promise<InstallAssetRangeReadV1>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("GET", url, true);
    request.responseType = "arraybuffer";
    request.setRequestHeader("Range", `bytes=${start}-${endExclusive - 1}`);
    request.onerror = () => reject(new Error("entry_model_asset_transport_failed"));
    request.ontimeout = () => reject(new Error("entry_model_asset_transport_failed"));
    request.onload = () => resolve({
      status: request.status,
      body: request.response instanceof ArrayBuffer ? new Uint8Array(request.response) : new Uint8Array(0),
    });
    request.send();
  });
}

const decodeText = (bytes: Uint8Array): string => {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes).trim();
  } catch {
    return "";
  }
};

/**
 * HTTP 状态 → City 侧错误码。宿主在响应体里放的就是错误码，所以优先用 body 逐字映射
 * （409 与 403 里都藏着不同语义：换 build / 资产无效 / 包坏了 / 没授权）；body 不可读时
 * 才退回状态码的通用含义。**任何失败都不返回字节**（I5-03）。
 */
function failureFromResponse(status: number, body: Uint8Array): Error {
  if (status === 0) return new Error("entry_model_asset_transport_failed");
  const text = decodeText(body);
  if (HOST_ASSET_CODES.has(text)) return new Error(text);
  if (status === 404) return new Error("city_game_installation_not_found");
  if (status === 409) return new Error("city_game_installation_changed");
  if (status === 413) return new Error("game_asset_too_large");
  if (status === 400) return new Error("game_argument_invalid");
  // 416 只会在「我们以为的长度」与宿主不一致时出现：那是字节身份问题，不是网络问题。
  if (status === 416) return new Error("entry_model_asset_integrity_failed");
  if (status === 403) return new Error("permission_denied");
  if (status >= 500) return new Error("entry_model_asset_transport_failed");
  return new Error("entry_model_asset_integrity_failed");
}

const digestOf = (bytes: Uint8Array): string =>
  `sha256:${Array.from(sha256Bytes(bytes), byte => byte.toString(16).padStart(2, "0")).join("")}`;

/**
 * 分块取一份安装资产的字节（I5-01 / I5-08）。
 *
 * 预算是硬约束（G5-MVP-6）：单次请求 ≤ 512 KiB、单资产 ≤ 8 MiB、最多 `MAX_CHUNKS` 轮。
 * 宿主若忽略 Range 回 200 整份，只有「≤ 1 块」时才接受——否则那一次读取本身就超预算，
 * 直接失败而不是把 2 MB 吞进内存。
 *
 * 任何一步不过都抛错，**不返回部分字节**：长度不符、sha256 不命中、块过大、Range 越界
 * 一律 fail-closed。
 */
export async function readInstalledAssetBytes(input: Readonly<{
  scope: InstallAssetScopeV1;
  asset: CityGameInstallAssetV1;
  readRange?: InstallAssetRangeReaderV1;
}>): Promise<Uint8Array> {
  const { scope, asset } = input;
  const readRange = input.readRange ?? rangeReaderViaXhr;
  const url = installAssetUrl(scope, asset);
  const total = asset.byteLength;
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error("entry_model_asset_integrity_failed");
  if (total > INSTALL_ASSET_MAX_BYTES) throw new Error("entry_model_asset_budget_exceeded");
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (let count = 0; count < MAX_CHUNKS; count += 1) {
    const end = Math.min(offset + INSTALL_ASSET_CHUNK_BYTES, total);
    const chunk = await readRange(url, offset, end);
    if (chunk.status !== 200 && chunk.status !== 206) throw failureFromResponse(chunk.status, chunk.body);
    if (chunk.body.length === 0) throw new Error("entry_model_asset_integrity_failed");
    if (chunk.body.length > INSTALL_ASSET_CHUNK_BYTES) throw new Error("entry_model_asset_budget_exceeded");
    // 超出清单宣称的长度：字节不是同一个东西（或宿主在发别的内容）。
    if (offset + chunk.body.length > total) throw new Error("entry_model_asset_integrity_failed");
    bytes.set(chunk.body, offset);
    offset += chunk.body.length;
    if (offset === total) {
      // 客户端复核不是授权，而是「我拿到的就是清单里那一条」的自证（I5-08）。
      if (digestOf(bytes) !== asset.sha256) throw new Error("entry_model_asset_integrity_failed");
      return bytes;
    }
  }
  throw new Error("entry_model_asset_integrity_failed");
}
