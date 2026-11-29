/**
 * 独立 Preview 的 City 快照上报判定。
 *
 * 真实 City 的运行时快照只能由正在渲染的独立预览窗口物化（Host 不重算、不合成）。
 * V1 与 V2 的 Code Game 走不同启动路径，但都必须遵守同一条身份规则：
 * - 只有宿主注入了 previewId（隔离预览窗口）且 boot source 非 synthetic 才上报；
 * - 上报的 cityId / cityRevision 必须优先取启动请求里的权威身份，boot 只作兜底；
 * - 判定是纯函数，便于在没有 WebView 的单测里覆盖 synthetic / 缺参数 / 非法 revision。
 */
export type SnapshotBootSourceV1 = Readonly<{
  cityId?: unknown;
  cityRevision?: unknown;
  synthetic?: unknown;
}>;

export type SnapshotBootV1 = Readonly<{ previewId?: unknown; source?: SnapshotBootSourceV1 | undefined }>;

export type SnapshotIdentityInputV1 = Readonly<{ cityId?: string | undefined; cityRevision?: number | undefined }>;

const validId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128;
const validRevision = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** 只有真实、且确实运行在隔离预览窗口里的城市才允许上报。 */
export function shouldExportCitySnapshot(previewId: unknown, boot: SnapshotBootV1 | undefined): boolean {
  // 没有 boot.source 的窗口不是合法的独立预览；宁可不上报，也不把身份不明的快照写进缓存。
  return validId(previewId) && !!boot?.source && boot.source.synthetic !== true;
}

/** 快照身份：启动请求 > boot source > 兜底；非法值一律回退，绝不把 NaN 写进 header。 */
export function previewSnapshotIdentity(
  input: SnapshotIdentityInputV1,
  boot: SnapshotBootV1 | undefined,
  fallbackRevision: number,
): Readonly<{ cityId: string; cityRevision: number }> {
  const source = boot?.source;
  const cityId = validId(input.cityId) ? input.cityId
    : validId(source?.cityId) ? source.cityId
      : "city:dev";
  const cityRevision = validRevision(input.cityRevision) ? input.cityRevision
    : validRevision(source?.cityRevision) ? source.cityRevision
      : validRevision(fallbackRevision) ? fallbackRevision
        : 0;
  return Object.freeze({ cityId, cityRevision });
}

/** 序列化与上报形状只保留一个入口，避免 V1/V2 两条路径写出不同信封。 */
export function citySnapshotExportPayload(snapshot: unknown): Readonly<{ snapshotJson: string }> {
  return Object.freeze({ snapshotJson: JSON.stringify(snapshot) });
}
