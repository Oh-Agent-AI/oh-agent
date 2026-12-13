import type { Object3D } from "three";
import type { CodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { createGameAccessV1, GameSdkError, type HostGrantV1 } from "@oh-agent/city-game-sdk/protocol";
import { createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { defineGameV2, type DialogueAPIV1, type StoryEventAPIV1 } from "@oh-agent/city-game-sdk";
import type { CodeGameTelemetryV2 } from "./codeGameSessionV2";
import { CodeGameRunV2, launchIdentityV2 } from "./codeGameSessionV2";
import { InstalledGameRegistryV1, InteractionRouter, type GameLaunchRequestV1 } from "@agent-vitals/city-game-runtime";
import { createCitySnapshotV4, supportSurfaceCapabilities } from "./citySnapshot";
import { prepareCodeGameScene, type CodeGameScenePreparationV2 } from "./runPreparation";
import { supportSurfaceFailureReason } from "./runSupport";
import { createMetreTerrainSampler } from "./terrainSampler";
import { citySnapshotExportPayload, shouldExportCitySnapshot, type SnapshotBootV1 } from "./citySnapshotExport";
import { createThreeCodeGameRender } from "./threeRenderPort";
import { publish } from "../../host";
import type { CityEngine } from "../../engine/CityEngine";
import type { CityActivityCoordinator } from "../activity/CityActivityCoordinator";
import type { SolidInput } from "../../engine/surface/collisionIndex";
import { cancelCityStory, listCityStory, readCityTime, scheduleCityStory, startCityGameRun, stopCityGameRun } from "./cityRuntimeCalls";

export type CodeGamePreviewStartV2 = Readonly<{
  definition: unknown;
  manifest: CodeGameManifestV2;
  engine: CityEngine;
  coordinator: CityActivityCoordinator;
  seed?: number;
  buildId?: string;
  cityId?: string;
  cityRevision?: number;
  assetBaseUrl?: string;
  assetBytes?: Readonly<Record<string, Uint8Array>>;
  /**
   * Overlay 显式 collider（索引空间）。Preview 与正式 Run 用**同一份**物理编译路径，
   * 因此 Overlay 实体在预览里同样可撞（RUN-02 Closeout P1-9）。
   */
  physicsSolids?: readonly SolidInput[];
  /**
   * 准备阶段的时限（毫秒）：场景准备 + 渲染 + prepare 共享这一份预算。
   */
  preparationTimeoutMs?: number;
  nowMs?: () => number;
  dialogue?: DialogueAPIV1;
  onStop: (event: Readonly<{ reason: string; telemetry: CodeGameTelemetryV2 }>) => void;
}>;

export async function startCodeGamePreviewV2(input: CodeGamePreviewStartV2): Promise<CodeGameRunV2<Object3D>> {
  const definition = defineGameV2(input.definition as Parameters<typeof defineGameV2>[0]);
  const entry = input.manifest.entries.find((candidate) =>
    candidate.export === "default" && candidate.presentation.includes(input.manifest.presentation.default));
  if (!entry) throw new Error("The Code Game does not expose a default export for its default presentation.");
  const view = input.engine.getCitySdkLayoutView();
  const layout = input.engine.currentLayout;
  if (!view || !layout) throw new Error("City layout is not ready.");
  const previewCityId = input.cityId ?? "city:live-preview";
  const hostRun = await startCityGameRun({
    cityId: previewCityId,
    gameId: input.manifest.gameId,
    ...(input.buildId ? { buildId: input.buildId } : {}),
  });
  const playerScope = hostRun?.playerScope ?? { playerId: `preview-${previewCityId}`, kind: "local-profile" as const };
  const launchId = hostRun?.runId ?? (input.buildId ? `launch-${input.buildId}` : crypto.randomUUID());
  const story: StoryEventAPIV1 | undefined = hostRun ? {
    resolveLocalTime: async ({ localDate, localTime }) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate) || !/^\d{2}:\d{2}$/.test(localTime)) throw new Error("game_argument_invalid");
      const atUtcMs = Date.parse(`${localDate}T${localTime}:00.000Z`);
      if (!Number.isFinite(atUtcMs) || new Date(atUtcMs).toISOString().slice(0, 16) !== `${localDate}T${localTime}`) throw new Error("game_argument_invalid");
      const clock = await readCityTime(previewCityId);
      if (!clock) throw new Error("city_time_unavailable");
      return { atUtcMs, clockRevision: clock.clockRevision };
    },
    schedule: (rule, options) => scheduleCityStory(hostRun.runId, rule, options),
    cancel: (ruleId, options) => cancelCityStory(hostRun.runId, ruleId, options),
    list: () => listCityStory(hostRun.runId),
  } : undefined;
  const grant: HostGrantV1<typeof playerScope> = {
    installationId: input.buildId ?? `preview-${launchId}`,
    runId: launchId,
    playerScope,
    grantedPermissions: input.manifest.permissions,
    status: "active",
  };
  const registry = new InstalledGameRegistryV1();
  registry.register({
    installationId: grant.installationId,
    gameId: input.manifest.gameId,
    gameVersion: input.manifest.version,
    kind: "code",
    ...(input.buildId ? { buildId: input.buildId } : {}),
    contentDigest: input.buildId ?? `sha256:${"0".repeat(64)}`,
    trustLevel: "local-trusted",
    status: "installed",
    entries: input.manifest.entries.map((entry) => ({ id: entry.id, presentations: entry.presentation })),
  });
  // RUN-03 W3-C 收口（§5.2 / C3-07）：Preview 与正式 Run 同一条推导——能力按
  // **编译结果**声明，编译在快照与授权发布之前。
  // 身份指纹的种子必须与会话实际用的那个一致（会话用 `input.seed ?? 快照种子`，
  // 快照种子取自 layout.seed）——否则幂等重入永远对不上。
  const identity = launchIdentityV2({ manifest: input.manifest, seed: input.seed ?? layout.seed, grant });
  const resumed = await CodeGameRunV2.activeRun(launchId, identity);
  if (resumed) {
    if (hostRun) await stopCityGameRun(hostRun.runId).catch(() => undefined);
    return resumed as CodeGameRunV2<Object3D>;
  }
  const budgetMs = input.preparationTimeoutMs ?? 30_000;
  const deadline = Date.now() + budgetMs;
  let preparation: CodeGameScenePreparationV2<Object3D> | null = null;
  try {
    const prepared = await prepareCodeGameScene({
      manifest: input.manifest,
      scenePort: input.engine.gameScenePort,
      coordinator: input.coordinator,
      frozenPhysics: { solids: input.physicsSolids ?? [] },
      timeoutMs: budgetMs,
    });
    preparation = prepared;
    // 支撑面编译失败 → 能力**不声明**，且在启动前给出可读原因（A3-16）。
    const supportFailure = supportSurfaceFailureReason(input.manifest, prepared.supportReport);
    if (supportFailure) throw new Error(supportFailure);
    const snapshot = createCitySnapshotV4({
      cityId: previewCityId,
      cityRevision: input.cityRevision ?? layout.derivedNetworkVersion ?? 0,
      layout,
      view,
      // RUN-03 W3-C（C3-07）：与正式 Run 同一条推导——能力按编译结果声明；
      // 编译失败绝不声明（先声明再失败是本轮要收口的偏差）。
      extraCapabilities: supportSurfaceCapabilities(prepared.supportReport),
    });
    // PR05 渲染端导出（PR08 补齐）：真实 City 的独立 Preview 在快照物化后上报一份
    // 给宿主缓存（code_preview_window 的 plugin_message 窄面 city.snapshot.export；
    // 宿主做三重身份绑定后有界落盘）。身份取自注入的 boot source——绝不在这里自报
    // cityRevision，宿主按 preview 请求源与权威 revision 复核。合成 fixture 与
    // 主 City 窗口（无独立 previewId）不上报：主窗口的 plugin_message 面没有该
    // 类型，宿主无法做 preview 配对。
    exportCitySnapshotOnce(snapshot);
    const world = createSnapshotWorldAPIV2(snapshot, {
      terrain: createMetreTerrainSampler(layout.terrain),
    });
    // 相机贴地夹持读**布局单位**地形面（与上面公开世界面的米制采样器不是同一份）。
    // 在闭包外取引用：`layout` 的 null 收窄不会带进 createRender 闭包。
    const cameraTerrain = layout.terrain;
    let launched: CodeGameRunV2<Object3D> | null = null;
    const start = async (request: GameLaunchRequestV1) => {
      launched = await CodeGameRunV2.start({
        launchId: request.launchId,
        definition,
        manifest: input.manifest,
        world,
        seed: input.seed ?? snapshot.header.seed,
        access: createGameAccessV1(input.manifest, snapshot.header.capabilities, grant),
        grant,
        playerScope,
        ...(story ? { story } : {}),
        ...(input.dialogue ? { dialogue: input.dialogue } : {}),
        scenePort: input.engine.gameScenePort,
        coordinator: input.coordinator,
        // Preview 复用**正式 Run 的物理编译路径**（同一份 `compileRunPhysics`、同一份
        // 冻结世界），不再自带一套碰撞系统；Preview 的验收标准与正式 Run 不同：
        // 它的结束结论必须带降级标记，绝不可当成可信通关（RUN-02 Closeout P1-9）。
        frozenPhysics: { solids: input.physicsSolids ?? [] },
        // 已备好的场景：会话接管，不再二次 acquire（C3-11）。
        preparation: prepared,
        // 准备阶段的剩余预算：场景准备 + 渲染 + prepare 共享同一份时限。
        preparationTimeoutMs: Math.max(1, deadline - Date.now()),
        createRender: (lease) => createThreeCodeGameRender(lease, {
          assets: input.manifest.assets,
          assetBaseUrl: input.assetBaseUrl ?? new URL(".", location.href).href,
          ...(input.assetBytes ? { assetBytes: input.assetBytes } : {}),
          // P0-01：与正式 Run 同一份贴地夹持（布局单位原样采样，失败不吞）。
          terrainHeight: (x, z) => cameraTerrain.height(x, z),
        }),
        nowMs: input.nowMs ?? (() => performance.now()),
        onStop: (event) => {
          if (hostRun) void stopCityGameRun(hostRun.runId).catch(() => undefined);
          input.onStop(event);
        },
      });
      return {
        launchId: request.launchId,
        runId: launched.host.runId,
        installationId: grant.installationId,
        gameId: request.gameId,
        entry: request.entry,
        presentation: request.presentation,
      };
    };
    const router = new InteractionRouter(registry, {
      declarative: { launch: start },
      "legacy-runtime": { launch: start },
      code: { launch: start },
      revisions: () => ({
        worldRevision: snapshot.header.revisions.worldRevision,
        interactionRevision: snapshot.header.revisions.interactionRevision,
      }),
    });
    const request: GameLaunchRequestV1 = {
      launchId,
      cityId: snapshot.header.cityId,
      cityRevision: snapshot.header.cityRevision,
      worldRevision: snapshot.header.revisions.worldRevision,
      snapshotDigest: snapshot.header.snapshotDigest,
      interactionRevision: snapshot.header.revisions.interactionRevision,
      target: { kind: "world-object", id: "object:preview" },
      gameId: input.manifest.gameId,
      entry: entry.id,
      presentation: input.manifest.presentation.default,
      playerScope,
    };
    await router.launch(request, createGameAccessV1(input.manifest, snapshot.header.capabilities, grant), grant);
    if (!launched) throw new Error("Code Game launch did not produce a run.");
    return launched;
  } catch (error) {
    // 准备阶段的租约与活动归还（幂等）。
    preparation?.release();
    if (hostRun) await stopCityGameRun(hostRun.runId).catch(() => undefined);
    throw error;
  }
}

/// PR05/PR08：真实 City 的独立 Preview 上报一次物化快照。仅当宿主注入了
/// `__AV_CODE_PREVIEW_ID__`（隔离 preview 窗口）且 boot source 非 synthetic 时
/// 才发；重复 start 会在新快照物化时重新上报（宿主按 (cityId, revision) 覆盖
/// 同身份缓存，天然幂等）。上报失败静默——宿主侧缓存缺席是显式的
/// `creator_city_snapshot_not_cached`，绝不回退合成世界。
export function canExportCitySnapshot(): boolean {
  return shouldExportCitySnapshot(window.__AV_CODE_PREVIEW_ID__, window.__AV_CODE_PREVIEW_BOOT__ as SnapshotBootV1 | undefined);
}

export function exportCitySnapshotOnce(snapshot: ReturnType<typeof createCitySnapshotV4>): void {
  if (!canExportCitySnapshot()) return;
  void publish("city.snapshot.export", citySnapshotExportPayload(snapshot)).catch(() => {});
}
