import { invokeHost } from "../../host";
import type { CityTemporalSnapshotV1 } from "@oh-agent/city-sdk/contracts";
import type { StoryEventRuleV1 } from "@oh-agent/city-game-sdk";
import type { CityGameInstallAssetV1 } from "./installedGameAssets";

type PluginResponse<T> = { version: number; requestId: string; ok: boolean; result?: T; error?: { code: string } };
export type CityGameRunHandleV1 = Readonly<{ runId: string; cityId: string; gameId: string; storyId?: string; storyRunId?: string; playerScope: Readonly<{ playerId: string; kind: "local-profile" | "preview" }>; status: "active" }>;
export type CityStoryReceiptV1 = Readonly<{ eventId: string; operationId: string; storyRevision: string; clockRevision: string; status: "committed" }>;

function desktopAvailable(): boolean {
  return typeof window !== "undefined" && !!window.__TAURI__?.core?.invoke;
}

async function hostCall<T>(method: string, payload: Record<string, unknown>): Promise<T> {
  const requestId = `city-runtime-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const response = await invokeHost<PluginResponse<T>>("plugin_request", {
    request: { version: 1, instanceId: window.__AV_PLUGIN_INSTANCE__, requestId, method, payload },
  });
  if (!response.ok) throw new Error(response.error?.code ?? "city_runtime_unavailable");
  return response.result as T;
}

export type CityCodePreviewEnvelopeV1 = Readonly<{
  requestId: string;
  previewId: string;
  buildId: string;
  seed: number;
  source: Readonly<{ cityId: string; cityRevision?: number; synthetic?: boolean }>;
  manifest: unknown;
  snapshotId: string;
}>;

export type CityCodePreviewControlV1 = Readonly<{ control: "stop"; previewId: string; buildId: string; runId: string }>;

/// PR08 自动化试玩的宿主→webview 控制信封：与 stop control 同一条 pull 通道
/// （city.code.preview.next 轮询），宿主已做白名单/预算校验，这里只做防御性
/// 形状复核后再应用到本窗口自己的 game host（焦点隔离：主 City 窗口收不到）。
export type PlaytestInputControlV1 = Readonly<{ control: "playtest.input"; previewId: string; sessionId: string; seq: number; actions: Readonly<Record<string, number | boolean>>; holdMs: number }>;
export type PlaytestCaptureControlV1 = Readonly<{ control: "playtest.capture"; previewId: string; captureId: string }>;
export type PlaytestEndControlV1 = Readonly<{ control: "playtest.end"; previewId: string; sessionId: string; reason: string }>;

export async function takeCityCodePreview(): Promise<CityCodePreviewEnvelopeV1 | CityCodePreviewControlV1 | PlaytestInputControlV1 | PlaytestCaptureControlV1 | PlaytestEndControlV1 | null> {
  if (!desktopAvailable()) return null;
  return hostCall("city.code.preview.next", {});
}

export async function closeCityCodePreview(snapshotId: string): Promise<void> {
  await hostCall("city.code.preview.close", { snapshotId });
}

/// 预览与正式 Run 共用的分块读取循环（RUN-01）：512 KiB base64 分块按序拼接，
/// 形状异常一律按完整性失败处理，绝不静默截断。
type ChunkFetcher = (path: string, offset: number) => Promise<Readonly<{ contentBase64: string; byteLength: number; nextOffset: number; complete: boolean }>>;

export async function readChunkedBase64(fetchChunk: ChunkFetcher, path: string): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  for (let count = 0; count < 64; count += 1) {
    const chunk = await fetchChunk(path, offset);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(chunk.contentBase64) || chunk.contentBase64.length % 4 !== 0 || chunk.nextOffset <= offset && !chunk.complete) {
      throw new Error("game_package_integrity_failed");
    }
    const bytes = Uint8Array.from(atob(chunk.contentBase64), (character) => character.charCodeAt(0));
    chunks.push(bytes);
    offset = chunk.nextOffset;
    if (chunk.complete) {
      const result = new Uint8Array(chunk.byteLength);
      let cursor = 0;
      for (const part of chunks) { result.set(part, cursor); cursor += part.length; }
      if (cursor !== result.length) throw new Error("game_package_integrity_failed");
      return result;
    }
  }
  throw new Error("game_package_integrity_failed");
}

export async function readCityCodePreviewBytes(snapshotId: string, path: string): Promise<Uint8Array> {
  return readChunkedBase64((path, offset) => hostCall("city.code.preview.read", { snapshotId, path, offset }), path);
}

// ── 正式 Run（RUN-01）────────────────────────────────────────────
// Runner 窗口里 invokeHost 整体改道到 city_game_run_request（ui-host），因此
// 这里普通 hostCall 即可达窄命令面；claim 是命令面自己的顶层命令（无信封）。

export async function claimCityGameRun(): Promise<CityGameRunClaimV1> {
  return invokeHost<CityGameRunClaimV1>("claim", {});
}

/** RUN-02A：只读本 Run 启动时冻结的世界（Scene Overlay + 资产目录）。 */
export type CityGameRunWorldV1 = Readonly<{
  cityId: string;
  cityRevision: number;
  sceneDigest: string | null;
  sceneOverlay: Readonly<{ schemaVersion: 1; sceneDigest: string; scene: unknown }> | null;
  worldPackage: Readonly<{ packageId: string; version: string; contentDigest?: string | null }> | null;
  assets: unknown | null;
}>;

export async function readCityGameRunWorld(runId?: string): Promise<CityGameRunWorldV1> {
  return hostCall<CityGameRunWorldV1>("city.game.run.world.read", runId ? { runId } : {});
}

/** RUN-02A：分块读冻结 world-package 内相对路径文件。 */
export async function readCityGameRunWorldAsset(path: string): Promise<Uint8Array> {
  return readChunkedBase64((path, offset) => hostCall("city.game.run.world.asset", { path, offset }), path);
}

export async function readCityGameRunBytes(path: string): Promise<Uint8Array> {
  return readChunkedBase64((path, offset) => hostCall("city.game.run.bytes", { path, offset }), path);
}

export type CityGameRunStatusV1 = Readonly<{
  runId: string;
  status: string;
  expiresAtMs: number;
  installationId: string | null;
  /** 宿主已落库的终态（completed / cancelled / revoked / expired）；未结算为 null。 */
  terminal: string | null;
  /** Run 行的终止原因（finalized / host_stop / revoked / runner_stop / expired）；运行中为 null。 */
  stopReason: string | null;
}>;

export async function readCityGameRunStatus(): Promise<CityGameRunStatusV1 | null> {
  if (!desktopAvailable()) return null;
  return hostCall<CityGameRunStatusV1>("city.game.run.read", {});
}

/** City-side status peek for a known formal run (payload must include runId). */
export async function readCityGameRunById(runId: string): Promise<CityGameRunStatusV1 | null> {
  if (!desktopAvailable() || !runId) return null;
  return hostCall<CityGameRunStatusV1>("city.game.run.read", { runId });
}

/** Runner 主动停止：幂等（Host 对已停 Run 是 no-op），失败不阻断自停流程。 */
export async function stopRunnerRun(): Promise<void> {
  if (desktopAvailable()) await hostCall("city.game.run.stop", {}).catch(() => undefined);
}

// ── 结算回执（RUN-02 Closeout）────────────────────────────────────
// 终态由宿主裁定：客户端只提交声明，宿主回一份结构化回执。回执缺失（宿主不可达 /
// 方法未上线 / 形状异常）一律按「未结算」处理——绝不回退到客户端自己的胜负判定。

/**
 * 回执的四级证据（RUN-02 最终审核 P1-02）。**没有** `verified`：一个布尔量同时承担
 * 「身份核验 / 结算落库 / 世界身份 / 规则判定」四种语义，会让消费方把「宿主接受了
 * 客户端声明」误读成「宿主复算出了通关事实」。四个量各自只回答一个问题，并且**没有
 * 任何一个等于「玩家真的完成了全部检查点」**——宿主不复算玩法。
 */
export type CityGameRunVerificationV1 = Readonly<{
  /** 上报身份与宿主冻结记录逐项吻合（buildId / contentDigest / cityId / cityRevision / sceneDigest）。 */
  identityVerified: boolean;
  /** 库里确实存在这条 Run 的终态行（本次写入或此前已写入）。 */
  settlementRecorded: boolean;
  /** 宿主冻结过 sceneDigest 且上报吻合；宿主没冻结世界身份（无 overlay）时为 false。 */
  worldVerified: boolean;
  /** result 由宿主按规则判定得出——不是宿主复算出的通关事实。 */
  rulesVerified: boolean;
}>;

/** 宿主结算回执（字段固定）。 */
export type CityGameRunSettlementReceiptV1 = Readonly<{
  runId: string;
  terminal: "completed" | "cancelled" | "revoked" | "expired";
  result: "win" | "loss" | "timeout" | "unverified" | null;
  outcome: "success" | "failure" | null;
  reason: string;
  /** 本次调用是否**新写入**了终态行（重复结算为 false）。 */
  recorded: boolean;
  verification: CityGameRunVerificationV1;
  code: string;
}>;

/**
 * 结算声明：客户端只交声明，终态与结论由宿主裁定。
 *
 * 身份是**完整**的（RUN-02 最终审核 P1-01）：宿主冻结过哪一项就必须声明哪一项，缺项
 * （game_run_identity_incomplete）与非法值（game_run_mismatch）是两个可区分的码。
 * sceneDigest 是 RUN-02A 冻结的世界身份，参与核验；snapshotDigest / collisionRevision
 * 仍然只是上报遥测，不参与结算核验。
 */
export type CityGameRunFinalizePayloadV1 = Readonly<{
  outcome: "success" | "failure" | null;
  reason: string;
  buildId: string | null;
  contentDigest: string | null;
  cityId: string | null;
  cityRevision: number | null;
  sceneDigest: string | null;
}>;

const SETTLEMENT_TERMINALS: readonly string[] = ["completed", "cancelled", "revoked", "expired"];
const SETTLEMENT_RESULTS: readonly string[] = ["win", "loss", "timeout", "unverified"];

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

/**
 * 回执**严格**形状复核（RUN-02 最终审核 P1-01 / P1-05）：字段缺失、类型不对、取值越界、
 * runId 与本 Run 不吻合——一律按「无回执」处理，绝不乐观解读未知形状，也绝不把字符串
 * 强转成布尔或把缺失当 null 蒙混过去。
 */
export function readSettlementReceipt(value: unknown, expectedRunId?: string): CityGameRunSettlementReceiptV1 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const receipt = value as Record<string, unknown>;
  if (typeof receipt.runId !== "string" || !receipt.runId) return null;
  // 回执必须是**本 Run** 的：runId 不吻合一律按无回执处理。
  if (expectedRunId !== undefined && receipt.runId !== expectedRunId) return null;
  const terminal = receipt.terminal;
  if (typeof terminal !== "string" || !SETTLEMENT_TERMINALS.includes(terminal)) return null;
  const result = receipt.result;
  if (result !== null && (typeof result !== "string" || !SETTLEMENT_RESULTS.includes(result))) return null;
  const outcome = receipt.outcome;
  if (outcome !== null && (typeof outcome !== "string" || (outcome !== "success" && outcome !== "failure"))) return null;
  if (typeof receipt.reason !== "string" || typeof receipt.code !== "string") return null;
  if (!isBoolean(receipt.recorded)) return null;
  const verification = receipt.verification;
  if (!verification || typeof verification !== "object" || Array.isArray(verification)) return null;
  const evidence = verification as Record<string, unknown>;
  if (!isBoolean(evidence.identityVerified) || !isBoolean(evidence.settlementRecorded)
    || !isBoolean(evidence.worldVerified) || !isBoolean(evidence.rulesVerified)) return null;
  return {
    runId: receipt.runId,
    terminal: terminal as CityGameRunSettlementReceiptV1["terminal"],
    result: result as CityGameRunSettlementReceiptV1["result"],
    outcome: outcome as CityGameRunSettlementReceiptV1["outcome"],
    reason: receipt.reason.slice(0, 120),
    recorded: receipt.recorded,
    verification: {
      identityVerified: evidence.identityVerified,
      settlementRecorded: evidence.settlementRecorded,
      worldVerified: evidence.worldVerified,
      rulesVerified: evidence.rulesVerified,
    },
    code: receipt.code.slice(0, 64),
  };
}

/**
 * 结算收尾：把声明交给宿主裁定终态并取回回执。
 * 宿主不可达 → 返回 null（未结算）；宿主回错 / 方法未上线 → 抛错（错误码由调用方展示）。
 * expectedRunId 让回执身份与本 Run 绑定：别的 Run 的回执一律按无回执处理。
 */
export async function finalizeCityGameRun(
  payload: CityGameRunFinalizePayloadV1,
  expectedRunId?: string,
): Promise<CityGameRunSettlementReceiptV1 | null> {
  if (!desktopAvailable()) return null;
  return readSettlementReceipt(await hostCall<unknown>("city.game.run.finalize", { ...payload }), expectedRunId);
}

export type CityGameInstallRowV1 = Readonly<{
  installationId: string; cityId: string; cityName: string; gameId: string; displayName: string; buildId: string;
  installedCityRevision: number; currentCityRevision: number | null; status: "installed";
  installedAtMs: number; updatedAtMs: number;
  activeRunId: string | null;
  entries: readonly Readonly<{ id: string; presentation: readonly string[] }>[];
  /**
   * RUN-05 C5-01（W5-A 起）：该安装的资产清单——`assetId/path/type` 来自 manifest，
   * `sha256` 来自 build 记录（`sha256:` + 64 位小写 hex），`byteLength` 来自文件 stat。
   *
   * **这是展示数据，不是授权**（I5-08）：字节通道每次都重新核验，本字段只用来知道
   * 「有哪些资产、叫什么」。读取与解析见 `installedGameAssets.ts` / `entryModelLoader.ts`；
   * 字段可能缺失（老宿主），消费方一律走 `readInstallAssets` 做运行时复核。
   */
  assets: readonly CityGameInstallAssetV1[];
  launchable: boolean; reason: string | null;
}>;

export async function listCityGameInstallations(input: Readonly<{ cityId?: string; limit?: number }> = {}): Promise<readonly CityGameInstallRowV1[]> {
  if (!desktopAvailable()) return [];
  const result = await hostCall<Readonly<{ installations: readonly CityGameInstallRowV1[] }>>("city.game.install.list", {
    ...(input.cityId ? { cityId: input.cityId } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  });
  return result.installations;
}

export type CityGamePresetRowV1 = Readonly<{
  gameId: string; displayName: string; buildId: string; pinnedRef: string; contentDigest: string; presetStatus: string;
  permissions: readonly string[];
  entries: readonly Readonly<{ id: string; presentation: readonly string[] }>[];
  cities: readonly Readonly<{ installationId: string; cityId: string; installedCityRevision: number; status: string }>[];
  installable: boolean; reason: string | null;
}>;

export async function listCityGamePresets(input: Readonly<{ cityId?: string; limit?: number }> = {}): Promise<readonly CityGamePresetRowV1[]> {
  if (!desktopAvailable()) return [];
  const result = await hostCall<Readonly<{ presets: readonly CityGamePresetRowV1[] }>>("city.game.preset.list", {
    ...(input.cityId ? { cityId: input.cityId } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  });
  return result.presets;
}

export type CityGameCityRowV1 = Readonly<{ cityId: string; name: string; revision: number; archived: boolean }>;

export async function listCityGameCities(limit = 20): Promise<readonly CityGameCityRowV1[]> {
  if (!desktopAvailable()) return [];
  const result = await hostCall<Readonly<{ cities: readonly CityGameCityRowV1[] }>>("city.game.city.list", { limit });
  return result.cities;
}

export type CityGamePresetInstallResultV1 =
  | Readonly<{ kind: "installed"; installationId: string; cityId: string; gameId: string; buildId: string; cityRevision: number; status: "installed" }>
  | Readonly<{ kind: "blocked"; canInstall: false; diagnostics: readonly Readonly<{ code: string }>[] }>;

/** 玩家面预置安装（RUN-01b）：成功返回安装行摘要；城市能力不足时宿主原样
 * 返回预览结果（canInstall=false + diagnostics），不 commit。其余失败以
 * 稳定码抛错（city_install_existing_game / city_install_revision_conflict / …）。 */
export async function installCityGamePreset(input: Readonly<{
  gameId: string; cityId: string; expectedCityRevision: number; operationId: string;
}>): Promise<CityGamePresetInstallResultV1> {
  const result = await hostCall<Record<string, unknown>>("city.game.install.preset", { ...input });
  if (result.status === "installed") {
    return { kind: "installed", installationId: String(result.installationId), cityId: String(result.cityId),
      gameId: String(result.gameId), buildId: String(result.buildId), cityRevision: Number(result.cityRevision), status: "installed" };
  }
  const diagnostics = Array.isArray(result.diagnostics) ? (result.diagnostics as readonly Readonly<{ code: string }>[]) : [];
  return { kind: "blocked", canInstall: false, diagnostics };
}

/** F27：玩家面停用/卸载，走与 Studio 相同的 city.game.install.deactivate。 */
export async function deactivateCityGameInstall(input: Readonly<{
  installationId: string; cityId: string; buildId: string; expectedUpdatedAtMs: number;
  action: "disable" | "uninstall"; operationId: string;
}>): Promise<Readonly<{ installationId: string; cityId: string; buildId: string; status: string }>> {
  return hostCall("city.game.install.deactivate", { ...input });
}

export type CityGameLaunchSummaryV1 = Readonly<{
  runId: string; cityId: string; gameId: string; installationId: string; buildId: string; entry: string; entryExport: string;
  presentation: string; cityRevision: number; contentDigest: string; status: "active"; expiresAtMs: number;
  playerScope: Readonly<{ playerId: string; kind: "local-profile" | "preview" }>;
}>;

export function launchCityGameRun(input: Readonly<{
  installationId: string; cityId: string; expectedCityRevision: number; entry: string; presentation: string;
}>): Promise<CityGameLaunchSummaryV1> {
  return hostCall<CityGameLaunchSummaryV1>("city.game.run.launch", { ...input });
}

export type CityGameRunClaimV1 = Readonly<{
  run: CityGameLaunchSummaryV1;
  grant: Readonly<{ installationId: string; runId: string; playerScope: Readonly<{ playerId: string; kind: "local-profile" | "preview" }>; grantedPermissions: readonly string[]; status: string }>;
  manifest: Record<string, unknown>;
  contentDigest: string;
}>;

export async function startCityGameRun(input: Readonly<{ cityId: string; gameId: string; buildId?: string; storyRunId?: string }>): Promise<CityGameRunHandleV1 | null> {
  if (!desktopAvailable()) return null;
  return hostCall("city.game.run.start", {
    cityId: input.cityId, gameId: input.gameId,
    ...(input.buildId ? { buildId: input.buildId } : {}),
    ...(input.storyRunId ? { storyRunId: input.storyRunId } : {}),
  });
}

export async function stopCityGameRun(runId: string): Promise<void> {
  if (desktopAvailable()) await hostCall("city.game.run.stop", { runId });
}

export async function readCityTime(cityId: string): Promise<CityTemporalSnapshotV1 | null> {
  if (!desktopAvailable()) return null;
  return hostCall("city.time.read", { cityId });
}

export type PreparedCityStory = Readonly<{
  storyRunId: string; storyId: string; cityId: string; cityName: string; title: string; storyVersion: string;
}>;

export type CityStoryRunView = Readonly<{
  storyRunId: string; storyRevision: string;
  dialogue: readonly Readonly<{ eventId: string; intent: { text?: string; edgeId?: string }; replyToEventId: string | null }>[];
  presentation: Readonly<{
    beat: Readonly<{ title?: string; kind: string }> | null;
    characters: readonly Readonly<{ id: string; name: string }>[];
  }> | null;
}>;

export async function listPreparedCityStories(): Promise<readonly PreparedCityStory[]> {
  const result = await hostCall<Readonly<{ runs: readonly PreparedCityStory[] }>>("city.story.prepared.list", {});
  return result.runs;
}

export type CityStoryCompletionAction = "finish" | "restart";

export function completeCityStory(runId: string, action: CityStoryCompletionAction): Promise<Readonly<{
  action: CityStoryCompletionAction; runId: string; storyRunId: string;
}>> {
  return hostCall("city.story.playtest.complete", { runId, action });
}

export function readCityStoryRun(runId: string): Promise<CityStoryRunView> {
  return hostCall("city.story.run.read", { runId });
}

export async function readCityStory(runId: string): Promise<Readonly<{ storyRevision: string; state: Record<string, unknown> }>> {
  return hostCall("city.story.read", { runId });
}

export async function commitCityStory(input: Readonly<{
  runId: string;
  operationId: string;
  eventId: string;
  residentId?: string;
  expectedStoryRevision: string;
  expectedClockRevision: string;
  intent: Readonly<Record<string, unknown>>;
}>): Promise<CityStoryReceiptV1> {
  return hostCall("city.story.commit", {
    runId: input.runId, operationId: input.operationId, eventId: input.eventId,
    ...(input.residentId ? { residentId: input.residentId } : {}),
    expectedStoryRevision: input.expectedStoryRevision, expectedClockRevision: input.expectedClockRevision,
    intent: input.intent,
  });
}

export async function scheduleCityStory(runId: string, rule: StoryEventRuleV1, options: Readonly<{
  expectedStoryRevision: string;
  expectedClockRevision: string;
  operationId: string;
}>): Promise<Readonly<{ ruleId: string; storyRevision: string; nextDueUtcMs?: number }>> {
  return hostCall("city.story.schedule", { runId, rule, options });
}

export async function cancelCityStory(runId: string, ruleId: string, options: Readonly<{
  expectedStoryRevision: string;
  operationId: string;
}>): Promise<void> {
  await hostCall("city.story.cancel", { runId, ruleId, options });
}

export async function listCityStory(runId: string): Promise<readonly Readonly<{ ruleId: string; nextDueUtcMs?: number }>[]> {
  const result = await hostCall<Readonly<{ rules: readonly Readonly<{ ruleId: string; nextDueUtcMs?: number }>[] }>>("city.story.list", { runId });
  return result.rules;
}
