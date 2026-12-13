/**
 * 正式 Run 的启动器（RUN-01 SPEC §7）：与 Preview 共用 CodeGameRunV2 会话与
 * InteractionRouter，但授权语义不同——原样消费 Host 发放的 grant 与 run，绝不
 * 调用 city.game.run.start，也绝不自行拼装授权。runId / playerScope 不一致即
 * 拒绝启动（T-U4）。Story、storage 在 RUN-01 不接入（SPEC D-8 / P1-5）。
 *
 * RUN-03 W3-C 收口（SPEC §5.2 / C3-07 / I3-15）：**支撑面能力声明绑定编译
 * 结果**，而编译必须发生在快照与授权发布**之前**。所以这里的顺序是：
 *
 *   场景准备（同一次捕获）→ 碰撞面 / 支撑面编译 → 按结果建能力集与授权
 *   → 过启动门禁 → 会话接管已备好的场景
 *
 * 编译失败 → 能力**不声明**，且在启动前给出可读原因（A3-16）。
 */
import type { Object3D } from "three";
import type { CodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { createGameAccessV1, GameSdkError, type HostGrantV1 } from "@oh-agent/city-game-sdk/protocol";
import { createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { defineGameV2, type DialogueAPIV1 } from "@oh-agent/city-game-sdk";
import type { PlayerScopeV1, CityWorldHeaderV1 } from "@oh-agent/city-sdk/contracts";
import type { CodeGameTelemetryV2 } from "./codeGameSessionV2";
import { CodeGameRunV2, launchIdentityV2 } from "./codeGameSessionV2";
import type { BattleSiteBatchV1, BattleSiteCandidateV1 } from "@oh-agent/city-game-sdk";
import type { CityLayout } from "../../engine/cityLayout";
import type { CityLayoutSdkViewV1 } from "../../engine/sdk/cityLayoutAdapter";
import { InstalledGameRegistryV1, InteractionRouter, type GameLaunchRequestV1 } from "@agent-vitals/city-game-runtime";
import { createCitySnapshotV4, supportSurfaceCapabilities } from "./citySnapshot";
import { prepareCodeGameScene, type CodeGameScenePreparationV2 } from "./runPreparation";
import { supportSurfaceFailureReason } from "./runSupport";
import { createThreeCodeGameRender } from "./threeRenderPort";
import { createMetreTerrainSampler } from "./terrainSampler";
import type { SolidInput } from "../../engine/surface/collisionIndex";
import type { CityEngine } from "../../engine/CityEngine";
import type { CityActivityCoordinator } from "../activity/CityActivityCoordinator";
import { publish } from "../../host";
import {
  finalizeCityGameRun, stopRunnerRun, type CityGameRunClaimV1, type CityGameRunFinalizePayloadV1,
  type CityGameRunSettlementReceiptV1,
} from "./cityRuntimeCalls";

/** RUN-04 W4-A(D4-03 候选 C)宿主侧候选派生回调:入参是冻结进本 Run 快照的
 *  那一份布局与其 SDK 视图(派生与冻结同源,H3/I4-08 的世界身份绑定由此成立)。 */
export type DeriveBattleSitesV1 = (frozen: Readonly<{
  layout: CityLayout;
  view: CityLayoutSdkViewV1;
}>) => Promise<readonly BattleSiteCandidateV1[]>;

export type CodeGameRunStartV2 = Readonly<{
  definition: unknown;
  manifest: CodeGameManifestV2;
  claim: CityGameRunClaimV1;
  engine: CityEngine;
  coordinator: CityActivityCoordinator;
  seed: number;
  cityId: string;
  cityRevision: number;
  assetBytes: Readonly<Record<string, Uint8Array>>;
  dialogue?: DialogueAPIV1;
  /**
   * W-C：额外冻结 solids（Overlay 显式 collider），并入 sceneSolids 代理通道。
   * 本包不实现 Overlay 编译本身——这里只留接缝（索引空间 = 布局单位）。
   */
  physicsSolids?: readonly SolidInput[];
  /**
   * RUN-02A 冻结的世界身份（Scene Overlay 摘要；无 overlay 为 null）。结算时交给宿主
   * 与冻结记录比对——P1-03：世界身份参与正式结算核验，不再只是上报日志。
   */
  sceneDigest: string | null;
  /** RUN-04 W4-A(D4-03 候选 C):宿主侧战场候选派生。回调拿到的是**已冻结进
   *  本 Run 快照的那一份布局**(H3/I4-08:派生与冻结同源,宿主再把派生出的
   *  候选批次与快照头身份绑定后交给 SDK 核验);返回空表 = 无候选
   *  (ctx.battle 缺席,游戏显式失败,合法结果)。回调失败 = Run 显式失败
   *  (mecha_battle_site_derivation_failed,原因入宿主日志),绝不降级成
   *  「没有候选」。 */
  deriveBattleSites?: DeriveBattleSitesV1;
  /**
   * 准备阶段的时限（毫秒）：场景准备 + 渲染 + prepare 共享这一份预算。
   */
  preparationTimeoutMs?: number;
  /**
   * 结算**开始**（finalize 发出之前）通知 UI 进入 settling：终态展示只等宿主回执，
   * 状态轮询不得在此期间宣布撤销（P0-03）。
   */
  onSettling?: () => void;
  onStop: (event: Readonly<{
    reason: string;
    telemetry: CodeGameTelemetryV2;
    /** 宿主结算回执；宿主不可达 / 方法未上线 / 回执形状异常 → null（= 未结算）。 */
    receipt: CityGameRunSettlementReceiptV1 | null;
    /** 未结算的原因（宿主错误码，或"回执缺失"）。 */
    finalizeError: string | null;
  }>) => void;
}>;

/** claim 结果的 run 与 grant 必须互相同意（RUN-01 T-U4）：正式通道绝不接受
 * 客户端拼装的授权，配对不一致视为授权失败。 */
export function validateRunGrantPairing(claim: CityGameRunClaimV1): boolean {
  const { run, grant } = claim;
  return typeof run?.runId === "string" && run.runId.length > 0
    && grant?.runId === run.runId
    && grant.installationId === run.installationId
    && !!run.playerScope && !!grant.playerScope
    && run.playerScope.playerId === grant.playerScope.playerId
    && run.playerScope.kind === grant.playerScope.kind
    && run.status === "active" && typeof claim.contentDigest === "string" && claim.contentDigest.length > 0
    && claim.contentDigest === run.contentDigest
    && grant.status === "active";
}

export function validateRunBootPairing(boot: Readonly<{ runId: string; cityId: string; cityRevision: number; gameId: string; entry: string; entryExport: string; presentation: string; contentDigest: string }>, claim: CityGameRunClaimV1): boolean {
  const run = claim.run;
  return !!run && boot.runId === run.runId && boot.cityId === run.cityId && boot.cityRevision === run.cityRevision
    && boot.gameId === run.gameId && boot.entry === run.entry && boot.entryExport === run.entryExport
    && boot.presentation === run.presentation && boot.contentDigest === run.contentDigest
    && claim.contentDigest === run.contentDigest;
}

/**
 * 从冻结 bundle 的模块命名空间里取 Host 绑定的入口导出（F20，RUN-01 Linux 真机
 * 验收）。正式入口可以是具名导出（Flight 的 `flight-run` → `flightRun`）；只认
 * claim 里的 `entryExport`，绝不回退到 default——回退会把 preview 壳冒充正式入口。
 */
export function resolveEntryExport(namespace: unknown, entryExport: string): unknown {
  if (!namespace || typeof namespace !== "object") throw new Error("game_entry_invalid");
  if (!/^(?:default|[A-Za-z_$][A-Za-z0-9_$]*)$/.test(entryExport)
    || !Object.prototype.hasOwnProperty.call(namespace, entryExport)) throw new Error("game_entry_invalid");
  const definition = (namespace as Record<string, unknown>)[entryExport];
  if (definition === undefined || definition === null) throw new Error("game_entry_invalid");
  return definition;
}

export function selectAuthorizedEntry(manifest: CodeGameManifestV2, run: CityGameRunClaimV1["run"]) {
  return manifest.entries.find((candidate) => candidate.id === run.entry
    && candidate.export === run.entryExport
    && candidate.presentation.includes(run.presentation as "exclusive" | "overlay"));
}

/**
 * RUN-02 Closeout 收尾序列：**先 finalize（宿主裁定终态并给回执），再收尾**。
 *
 * 顺序是契约的一部分：旧顺序（先 stop 再上报结果）让宿主按「宿主终止」把 Run
 * 记成 cancelled，随后到达的结算声明被宿主结算校验拒收——玩家看到胜利，宿主
 * 却记成取消。finalize 失败（宿主不可达 / 方法未上线）也照常收尾，但回执为
 * null：UI 只能按未结算展示，绝不按客户端自己的判定展示成功。
 */
export async function settleRunWithHost(input: Readonly<{
  outcome: "success" | "failure" | null;
  reason: string;
  identity: Readonly<{ buildId: string | null; contentDigest: string | null; cityId: string | null; cityRevision: number | null; sceneDigest: string | null }>;
  finalize: (payload: CityGameRunFinalizePayloadV1) => Promise<CityGameRunSettlementReceiptV1 | null>;
  teardown: () => Promise<void>;
}>): Promise<Readonly<{ receipt: CityGameRunSettlementReceiptV1 | null; finalizeError: string | null }>> {
  let receipt: CityGameRunSettlementReceiptV1 | null = null;
  let finalizeError: string | null = null;
  try {
    receipt = await input.finalize({
      outcome: input.outcome,
      reason: input.reason,
      buildId: input.identity.buildId,
      contentDigest: input.identity.contentDigest,
      cityId: input.identity.cityId,
      cityRevision: input.identity.cityRevision,
      sceneDigest: input.identity.sceneDigest,
    });
    if (!receipt) finalizeError = "settlement_receipt_missing";
  } catch (error) {
    finalizeError = error instanceof Error ? error.message : String(error);
  }
  // 收尾照旧执行：宿主对已终止 Run 是幂等 no-op，不会覆盖终态。
  await input.teardown();
  return { receipt, finalizeError };
}

/**
 * RUN-04 W4-A(D4-03 候选 C)+ H3/I4-08:在**冻结进本 Run 快照的那一份布局**上
 * 派生战场候选,并把派生身份绑到快照头上,交给 SDK 在 prepare() 里核验。
 *  - 回调失败 = 显式失败(`mecha_battle_site_derivation_failed:<有界原因>`),
 *    原因同时经 code-game.state 窄面进宿主日志(与 timing/state 同一纪律)——
 *    绝不把派生故障静默降级成「没有候选」;
 *  - 派生是异步的:回调返回时引擎的当前布局若已不是冻结的那一份,显式失败,
 *    绝不静默复用过期候选;
 *  - 空候选表 = 这座城 genuinely 没有战场:返回 undefined(ctx.battle 缺席),
 *    这是合法的显式结果,不是故障。
 */
export async function deriveBattleSiteBatchV1(input: Readonly<{
  header: CityWorldHeaderV1;
  layout: CityLayout;
  view: CityLayoutSdkViewV1;
  engine: Readonly<{ currentLayout: CityLayout | null }>;
  derive: DeriveBattleSitesV1;
}>): Promise<BattleSiteBatchV1 | undefined> {
  let sites: readonly BattleSiteCandidateV1[];
  try {
    sites = await input.derive({ layout: input.layout, view: input.view });
  } catch (cause) {
    throw battleSiteDerivationFailure(cause);
  }
  if (input.engine.currentLayout !== input.layout) throw new Error("mecha_battle_site_world_changed_during_derivation");
  if (sites.length === 0) return undefined;
  return {
    world: {
      cityId: input.header.cityId,
      cityRevision: input.header.cityRevision,
      snapshotDigest: input.header.snapshotDigest,
    },
    sites,
  };
}

/** 派生失败的显式面:面板拿到带原因的 message(useCodeGameRun 的 catch 显示
 *  error.message),宿主日志拿到同一条有界原因(Rust 侧截到 120 字符)。 */
function battleSiteDerivationFailure(cause: unknown): Error {
  const text = (cause instanceof Error ? cause.message : String(cause)).replace(/\s+/g, " ").trim().slice(0, 160);
  // 与 code-game.timing 同一条窄面、同一丢弃语义:宿主日志是诊断,不是终态
  // (终态仍由 useCodeGameRun 的 catch → stopRunnerRun 收口)。
  void publish("code-game.state", { state: { status: "error", reason: `mecha_battle_site_derivation_failed: ${text}`.slice(0, 120) } })
    .catch(() => undefined);
  return new Error(`mecha_battle_site_derivation_failed: ${text}`);
}

export async function startCodeGameRunV2(input: CodeGameRunStartV2): Promise<CodeGameRunV2<Object3D>> {
  if (!validateRunGrantPairing(input.claim)) throw new Error("game_run_authorization_required");
  if (input.manifest.gameId !== input.claim.run.gameId || input.cityId !== input.claim.run.cityId
    || input.cityRevision !== input.claim.run.cityRevision) throw new Error("game_run_authorization_required");
  const definition = defineGameV2(input.definition as Parameters<typeof defineGameV2>[0]);
  const entry = selectAuthorizedEntry(input.manifest, input.claim.run);
  if (!entry) throw new Error("game_entry_invalid");
  const view = input.engine.getCitySdkLayoutView();
  const layout = input.engine.currentLayout;
  if (!view || !layout) throw new Error("City layout is not ready.");

  const grant = { ...input.claim.grant, status: "active" as const } as HostGrantV1<PlayerScopeV1>;
  const playerScope = grant.playerScope as PlayerScopeV1;
  const launchId = grant.runId;
  // 幂等重入：同一 launchId 的活跃运行直接复用（绝不二次捕获场景）。身份指纹
  // 不含编译结果——此刻还没编译（`launchIdentityV2）。
  const identity = launchIdentityV2({ manifest: input.manifest, seed: input.seed, grant });
  const resumed = await CodeGameRunV2.activeRun(launchId, identity);
  if (resumed) return resumed as CodeGameRunV2<Object3D>;
  // 准备阶段的时限：场景准备 + 渲染 + prepare 共享这一份预算。
  const budgetMs = input.preparationTimeoutMs ?? 30_000;
  const deadline = Date.now() + budgetMs;
  let preparation: CodeGameScenePreparationV2<Object3D> | null = null;
  try {
    // RUN-03 W3-C 收口：场景与两份编译报告先备好（同一次捕获，绝不二次 acquire）。
    const prepared = await prepareCodeGameScene({
      manifest: input.manifest,
      scenePort: input.engine.gameScenePort,
      coordinator: input.coordinator,
      // 冻结实体集：用本次场景捕获里的冻结静态世界编译（同一租约）。
      frozenPhysics: { solids: input.physicsSolids ?? [] },
      timeoutMs: budgetMs,
    });
    preparation = prepared;
    // 支撑面编译失败 → 能力**不声明**，且在启动前给出可读原因（A3-16）。
    const supportFailure = supportSurfaceFailureReason(input.manifest, prepared.supportReport);
    if (supportFailure) throw new Error(supportFailure);
    const snapshot = createCitySnapshotV4({
      cityId: input.cityId, cityRevision: input.cityRevision, layout, view,
      // RUN-03 W3-C（C3-07）：能力按**编译结果**进快照能力集——编译失败绝不声明。
      extraCapabilities: supportSurfaceCapabilities(prepared.supportReport),
    });
    // 公开世界面一律米：地形采样器入参米、返回米（RUN-02 SPEC F-44 / C-11）。
    // 换算只在 terrainSampler 这一个共用件里发生，正式 Run 与其它调用方共用它。
    const world = createSnapshotWorldAPIV2(snapshot, { terrain: createMetreTerrainSampler(layout.terrain) });
    // RUN-04 W4-A(D4-03 候选 C)：战场候选从**冻结进快照的这一份 layout**派生，
    // 身份绑快照头（H3/I4-08）。授权校验已在函数开头完成；派生失败在此显式终止
    // 启动（stopRunnerRun 由 useCodeGameRun 的 catch 收口）。
    // 合并 RUN-03 W3-C 后的顺序：快照必须等场景编译完成（能力按编译结果声明），
    // 所以战场派生跟到快照之后，而不是启动函数的开头。
    const battleSites = input.deriveBattleSites
      ? await deriveBattleSiteBatchV1({ header: snapshot.header, layout, view, engine: input.engine, derive: input.deriveBattleSites })
      : undefined;
    // 相机贴地夹持读的是**布局单位**地形面（端口与 shadowCamera 的坐标系），与上面
    // 公开世界面的米制采样器不是同一份。在闭包外取引用：`layout` 的 null 收窄不会
    // 带进 createRender 闭包。
    const cameraTerrain = layout.terrain;
    const registry = new InstalledGameRegistryV1();
    registry.register({
      installationId: grant.installationId,
      gameId: input.manifest.gameId,
      gameVersion: input.manifest.version,
      kind: "code",
      buildId: input.claim.run.buildId,
      contentDigest: input.claim.contentDigest,
      trustLevel: "local-trusted",
      status: "installed",
      entries: input.manifest.entries.map((candidate) => ({ id: candidate.id, presentations: candidate.presentation })),
    });
    let launched: CodeGameRunV2<Object3D> | null = null;
    const start = async (request: GameLaunchRequestV1) => {
      launched = await CodeGameRunV2.start({
        ...(battleSites ? { battleSites } : {}),
        launchId: request.launchId,
        definition,
        manifest: input.manifest,
        world,
        seed: input.seed,
        access: createGameAccessV1(input.manifest, snapshot.header.capabilities, grant),
        grant,
        playerScope,
        ...(input.dialogue ? { dialogue: input.dialogue } : {}),
        scenePort: input.engine.gameScenePort,
        // 冻结实体集：用本次场景捕获里的冻结静态世界编译（同一租约，绝不二次 acquire）。
        frozenPhysics: { solids: input.physicsSolids ?? [] },
        // 已备好的场景：会话接管，不再二次 acquire（C3-11）。
        preparation: prepared,
        // 准备阶段的剩余预算：场景准备 + 渲染 + prepare 共享同一份时限。
        preparationTimeoutMs: Math.max(1, deadline - Date.now()),
        coordinator: input.coordinator,
        createRender: (lease) => createThreeCodeGameRender(lease, {
          assets: input.manifest.assets,
          assetBaseUrl: new URL(".", location.href).href,
          assetBytes: input.assetBytes,
          // P0-01：追尾相机的贴地夹持读宿主地形面。端口与它的 shadowCamera 都在
          // **布局单位**里工作（米经 worldScale 的 m() 换算），所以这里给原样的
          // 布局单位采样，不经 createMetreTerrainSampler（那是公开世界面的米制面）。
          // 采样失败**不吞**：地形面抛错就是真故障，与游戏侧 trial 的显式失败同一面，
          // 绝不把「采不到」读成「平地」。
          terrainHeight: (x, z) => cameraTerrain.height(x, z),
        }),
        nowMs: () => performance.now(),
        // F23：Runner 帧率/时钟比经窄面 plugin_message 进宿主 app.log（city_run timing）。
        onTiming: (sample) => { void publish("code-game.timing", { timing: sample }).catch(() => undefined); },
        onStop: (event) => {
          // RUN-02 Closeout：收尾顺序改为**先 finalize、再收尾**。终态由宿主裁定，
          // 客户端只提交声明并取回回执；回执缺失时 UI 按未结算展示。
          //
          // P1-11：收尾仍经窄面 code-game.state 交出**回执身份**——游戏构建、
          // 城市 revision、快照摘要、交互 revision 与碰撞索引 revision。判定行
          // 因此可复算：同一条结论对应哪一份世界、哪一份构建、哪一张碰撞索引。
          const outcome = event.telemetry.outcome ?? null;
          const reason = event.reason.slice(0, 120);
          // P0-03：结算开始前先进 settling——从这一刻起 UI 的终态只等宿主回执，
          // 状态轮询不再宣布撤销。
          input.onSettling?.();
          void (async () => {
            const { receipt, finalizeError } = await settleRunWithHost({
              outcome,
              reason,
              identity: {
                buildId: input.claim.run.buildId,
                contentDigest: input.claim.contentDigest,
                cityId: snapshot.header.cityId,
                cityRevision: snapshot.header.cityRevision,
                sceneDigest: input.sceneDigest,
              },
              // 回执身份绑定本 Run：别的 Run 的回执一律按无回执处理（P1-01）。
              finalize: (payload) => finalizeCityGameRun(payload, grant.runId),
              teardown: async () => {
                await stopRunnerRun();
                await publish("code-game.state", {
                  state: {
                    status: outcome ? "finished" : "stopped",
                    outcome,
                    reason,
                    runId: grant.runId,
                    buildId: input.claim.run.buildId,
                    contentDigest: input.claim.contentDigest,
                    cityId: snapshot.header.cityId,
                    cityRevision: snapshot.header.cityRevision,
                    worldRevision: snapshot.header.revisions.worldRevision,
                    snapshotDigest: snapshot.header.snapshotDigest,
                    interactionRevision: snapshot.header.revisions.interactionRevision,
                    collisionRevision: launched?.physicsRevision ?? null,
                  },
                }).catch(() => undefined);
              },
            });
            input.onStop({ reason: event.reason, telemetry: event.telemetry, receipt, finalizeError });
          })();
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
      target: { kind: "world-object", id: "object:run" },
      gameId: input.manifest.gameId,
      entry: entry.id,
      presentation: input.claim.run.presentation as "exclusive" | "overlay",
      playerScope,
    };
    await router.launch(request, createGameAccessV1(input.manifest, snapshot.header.capabilities, grant), grant);
    if (!launched) throw new Error("Code Game launch did not produce a run.");
    return launched;
  } catch (error) {
    // 准备阶段的租约与活动归还（幂等：会话已接管时同样安全）。
    preparation?.release();
    // 同一 launchId 的并发重入：先到的那次赢了准备阶段 → 复用它的运行，
    // 绝不把正在跑的那一局当成失败停掉。
    if (error instanceof GameSdkError && error.code === "game_activity_busy") {
      const concurrent = await CodeGameRunV2.activeRun(launchId, identity);
      if (concurrent) return concurrent as CodeGameRunV2<Object3D>;
    }
    // 启动失败：Host 侧 Run 一并落停，不留半启动残留。
    void stopRunnerRun();
    throw error;
  }
}
