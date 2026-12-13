import type { GameDefinitionV2, SemanticActionMapV1 } from "@oh-agent/city-game-sdk";
import type { PlayerScopeV1 } from "@oh-agent/city-sdk/contracts";
import { CodeGameHostV2 } from "@oh-agent/city-game-sdk/host";
import type { BattleSiteBatchV1 } from "@oh-agent/city-game-sdk";
import type { CodeGameHostOptionsV2, CodeGameHostStatusV2, KernelCollisionProviderV1, PhysicsProviderV1, RunClockV1 } from "@oh-agent/city-game-sdk/host";
import type { GameTelemetryV1 } from "@oh-agent/city-game-sdk/host";
import { GameSdkError, asGameSdkError, validGameInvocationIdentity } from "@oh-agent/city-game-sdk/protocol";
import type { SolidInput } from "../../engine/surface/collisionIndex";
import { FixedStepClock } from "../runtime/FixedStepClock";
import { RUN_SEMANTIC_ACTION_MAP_V1 } from "../input/semanticActionMap";
import type { CodeGameActivityCoordinatorV1, CodeGameActivityLeaseV1, CodeGameRenderFactoryV1, CodeGameRenderV1, CodeGameSceneLeaseV1, CodeGameScenePortV1 } from "./codeGameSession";
import type { RunPhysicsReport } from "./runPhysics";
import { prepareCodeGameScene, type CodeGameScenePreparationV2 } from "./runPreparation";
import { createCameraCollisionQuery } from "../driving/cameraCollisionQuery";

export type CodeGameTelemetryV2 = Omit<GameTelemetryV1, "status"> & { status: CodeGameHostStatusV2 };

/** RUN-03 W3-C（C3-07）：只有 manifest **要求** `navigation.surface` 的 Run 才请求
 *  路面捕获与支撑面编译；「要求」（请求捕获）与「声明」（能力进快照）是两件事，
 *  声明由编译结果决定（`supportSurfaceCapabilities）。 */
export { needsSupportSurface } from "./runPreparation";

/** RUN-03 W3-F1（D3-14 起草口径，待评审确认）：会话缺省时间源——以调用时刻为
 *  锚的真实墙间隔（单调；暂停 / 挂起期间继续推进，即 D-4）。宿主可用
 *  `options.runClock` 覆盖以实现自己的策略，但那属于 RUN-02 的合同变更。 */
export function sessionRunClock(now: () => number = () => performance.now()): RunClockV1 {
  const startedAtMs = now();
  return Object.freeze({ elapsedMs: () => Math.max(0, now() - startedAtMs) });
}

export type CodeGameRunOptionsV2<Visual> = Readonly<{
  launchId: string;
  definition: GameDefinitionV2;
  manifest: CodeGameHostOptionsV2["manifest"];
  world: CodeGameHostOptionsV2["world"];
  seed: number;
  access: CodeGameHostOptionsV2["access"];
  grant: CodeGameHostOptionsV2["grant"];
  playerScope?: PlayerScopeV1;
  story?: CodeGameHostOptionsV2["story"];
  dialogue?: CodeGameHostOptionsV2["dialogue"];
  storage?: CodeGameHostOptionsV2["storage"];
  /**
   * W-C（RUN-02 §6.1.1）：宿主已备好的碰撞面。优先于 `frozenPhysics`。
   * 省略 → `context.physics` 缺席，游戏必须 feature-detect。
   */
  physics?: PhysicsProviderV1;
  /**
   * W-C：用**本次场景捕获里的冻结静态世界**编译碰撞索引（正式 Run 打开）。
   *
   * 冻结源只取一次：复用 prepare 阶段 `scenePort.acquireResult` 拿到的同一个租约里的
   * `staticWorld`，绝不二次 acquire（C-13 / F-48）。`solids` 是额外 solids
   * （Overlay 显式 collider），并入 sceneSolids 代理通道（C-12）。
   */
  frozenPhysics?: Readonly<{ solids?: readonly SolidInput[] }>;
  /**
   * W3-A（RUN-03 D3-12 路线 B）：可信内核碰撞端口的宿主注入。缺省时由本次
   * `frozenPhysics` 编译的**同一个索引实例**派生（一份捕获、一次编译、两个面，
   * I3-02 / I3-04）；宿主自带 `physics` 时端口缺省缺席——宿主同时拥有内核面。
   */
  kernelCollision?: KernelCollisionProviderV1;
  scenePort: CodeGameScenePortV1<Visual>;
  coordinator: CodeGameActivityCoordinatorV1;
  /** 已派生的战场候选批次(RUN-04 W4-A/D4-03 候选 C):宿主侧派生并绑定冻结
   *  世界身份(宿主在 prepare() 里核验,H3/I4-08),游戏经 ctx.battle.sites() /
   *  ctx.battle.worldIdentity() 只读消费。缺省 = 无候选(ctx.battle 缺席)。 */
  battleSites?: BattleSiteBatchV1;
  createRender: CodeGameRenderFactoryV1<Visual>;
  /**
   * RUN-03 W3-C 收口（§5.2 / C3-07）：**已备好的场景**（活动租约 + 场景租约 +
   * 两份编译报告）。
   *
   * 能力声明要绑编译结果，而编译必须在快照 / 授权发布**之前**——所以正式 Run 与
   * Preview 路径先备好场景，再拿编译结果建能力集。省略 → 会话自己准备一次
   * （同一条路径、同一次捕获，绝不二次 acquire）。
   */
  preparation?: CodeGameScenePreparationV2<Visual>;
  fixedDtSeconds?: number;
  preparationTimeoutMs?: number;
  nowMs?: () => number;
  /**
   * RUN-03 W3-F1（D3-14 起草口径，待评审确认）：宿主拥有的运行钟。省略 → 会话
   * 注入缺省时间源（以准备起点为锚的真实墙间隔；按 D-4 暂停期间继续走），
   * `activeRunMs()` 由宿主策略决定而不是 SDK 墙钟推导。
   */
  runClock?: RunClockV1;
  /**
   * W-F：宿主拥有的语义动作表。省略 → 用宿主默认表
   * （`game/input/semanticActionMap.ts`），游戏只读动作名，不读物理键码。
   */
  actionMap?: SemanticActionMapV1;
  onStop?: (event: Readonly<{ reason: string; telemetry: CodeGameTelemetryV2 }>) => void;
  /** F23 诊断：每 ~2 s 一份墙钟 vs 游戏时钟汇总。 */
  onTiming?: (sample: CodeGameTimingSampleV2) => void;
}>;

export type CodeGameTimingSampleV2 = Readonly<{
  frames: number;
  wallMs: number;
  gameMs: number;
  fps: number;
  ratio: number;
  maxFrameMs: number;
  pauses: number;
}>;

function launchFingerprint<Visual>(options: CodeGameRunOptionsV2<Visual>): string {
  return JSON.stringify({ manifest: options.manifest, worldHeader: options.world.header(), seed: options.seed, fixedDtSeconds: options.fixedDtSeconds ?? 1 / 60,
    installationId: options.grant.installationId, runId: options.grant.runId, playerScope: options.access.playerScope,
    requested: [...options.access.requestedPermissions].sort(), granted: [...options.access.grantedPermissions].sort(),
    liveGranted: [...options.grant.grantedPermissions].sort(), capabilities: [...options.access.availableCapabilities].sort() });
}

/**
 * 启动身份指纹：**与编译结果无关**的那部分（包 / 种子 / 授权 / 作用域）。
 *
 * 完整指纹含世界头与能力集，而能力集现在由编译结果决定——同一 launchId 的
 * 幂等重入必须在**准备场景之前**判定身份（那时还没有编译结果），因此这里留
 * 一份不含编译结果的身份指纹。
 */
export function launchIdentityV2(input: Readonly<{
  manifest: Readonly<{ permissions: readonly string[] }>;
  seed: number;
  fixedDtSeconds?: number;
  grant: Readonly<{ installationId: string; runId: string; grantedPermissions: readonly string[]; playerScope?: unknown }>;
}>): string {
  return JSON.stringify({
    manifest: input.manifest,
    seed: input.seed,
    fixedDtSeconds: input.fixedDtSeconds ?? 1 / 60,
    installationId: input.grant.installationId,
    runId: input.grant.runId,
    playerScope: input.grant.playerScope ?? null,
    requested: [...input.manifest.permissions].sort(),
    granted: [...input.grant.grantedPermissions].sort(),
  });
}

export class CodeGameRunV2<Visual> {
  private static readonly active = new Map<string, { fingerprint: string; identity: string; valid: () => boolean; run: Promise<CodeGameRunV2<never>> }>();

  /**
   * 同一 launchId 的活跃运行（幂等重入）。
   *
   * 身份不符或已失效时返回 null——绝不把「同 runId 换包 / 换种子 / 换授权」
   * 当成重入（RUN-01 T-U4 的授权语义：正式通道只认同一份授权）。
   */
  static async activeRun(launchId: string, identity: string): Promise<CodeGameRunV2<never> | null> {
    const entry = CodeGameRunV2.active.get(launchId);
    if (!entry || !entry.valid() || entry.identity !== identity) return null;
    try {
      return await entry.run;
    } catch {
      return null;
    }
  }

  private disposed = false;
  private stopNotified = false;
  private stopPromise: Promise<void> | null = null;

  private constructor(
    readonly host: CodeGameHostV2,
    private readonly launchId: string,
    private readonly lease: CodeGameSceneLeaseV1<Visual>,
    private readonly activity: CodeGameActivityLeaseV1,
    private readonly render: { port: unknown; dispose(): void },
    private readonly clock: FixedStepClock,
    private readonly authorizationValid: () => boolean,
    private readonly onStop: CodeGameRunOptionsV2<Visual>["onStop"],
    private readonly onTiming: CodeGameRunOptionsV2<Visual>["onTiming"] = undefined,
    private readonly wallNowMs: () => number = () => performance.now(),
    /** 碰撞索引 revision（实体集身份）；未编译碰撞面时为 null。 */
    readonly physicsRevision: string | null = null,
  ) {}

  get isDisposed(): boolean { return this.disposed; }

  telemetry(): CodeGameTelemetryV2 {
    return this.host.telemetry();
  }

  pause(): void { if (!this.disposed) this.host.pause(); }
  resume(): void { if (!this.disposed) this.host.resume(); }

  /** PR08 自动化试玩的有界输入推送（宿主侧 setInput 白名单归一化，游戏经
   * ctx.input.actions() 读取；run 已停止时静默忽略）。 */
  setInput(actions: Readonly<Record<string, number | boolean>>): void {
    if (this.disposed) return;
    if (!this.authorizationValid()) { void this.stop("authorization_revoked"); return; }
    this.host.setInput(actions);
  }

  /** Runner 渲染的 HUD 动作按钮点击经此回投（RUN-04 W4-P3/D4-06）：宿主把
   * `ui.action` 事件投给游戏，动作 id 由游戏定义、原样回传（宿主不解释）。
   * run 已停止时静默忽略；授权被撤销时按撤销路径停。 */
  dispatchUiAction(id: string): void {
    if (this.disposed) return;
    if (!this.authorizationValid()) { void this.stop("authorization_revoked"); return; }
    this.host.emit("ui.action", { action: id });
  }

  stop(reason = "stopped"): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.stopInternal(reason);
    return this.stopPromise;
  }

  private async stopInternal(reason: string): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try { this.lease.setFrameHook(null); } catch { /* stale lease is already released */ }
    try { await this.host.dispose(); } catch { /* cleanup continues */ }
    try { this.render.dispose(); } catch { /* cleanup continues */ }
    try { this.lease.release(); } catch { /* cleanup continues */ }
    try { this.activity.release(); } catch { /* cleanup continues */ }
    CodeGameRunV2.active.delete(this.launchId);
    if (!this.stopNotified) {
      this.stopNotified = true;
      const telemetry = this.host.telemetry();
      const reportedReason = reason === "game_finished" ? telemetry.reason ?? reason : reason;
      try { this.onStop?.({ reason: reportedReason, telemetry }); } catch { /* observers cannot retain resources */ }
    }
  }

  private lastFrameWallAt = 0;
  private timingWindow = { startedAt: 0, frames: 0, wallMs: 0, gameMs: 0, maxFrameMs: 0, pauses: 0 };

  /** F23：每 2 s 汇总一次墙钟 vs 游戏时钟（帧数、墙钟、游戏推进、最大帧间隔），
   * 经 onTiming 交给宿主写日志；只含有界数字，不含游戏内容。 */
  private recordTiming(wallNow: number, wallGapMs: number, gameMs: number, pause: string | null): void {
    const acc = this.timingWindow;
    if (acc.startedAt === 0) acc.startedAt = wallNow;
    acc.frames += 1;
    acc.wallMs += wallGapMs;
    acc.gameMs += gameMs;
    acc.maxFrameMs = Math.max(acc.maxFrameMs, wallGapMs);
    if (pause) acc.pauses += 1;
    if (wallNow - acc.startedAt < 2000) return;
    const sample: CodeGameTimingSampleV2 = {
      frames: acc.frames,
      wallMs: Math.round(acc.wallMs),
      gameMs: Math.round(acc.gameMs),
      fps: acc.wallMs > 0 ? Math.round((acc.frames * 10_000) / acc.wallMs) / 10 : 0,
      ratio: acc.wallMs > 0 ? Math.round((acc.gameMs / acc.wallMs) * 1000) / 1000 : 0,
      maxFrameMs: Math.round(acc.maxFrameMs),
      pauses: acc.pauses,
    };
    this.timingWindow = { startedAt: wallNow, frames: 0, wallMs: 0, gameMs: 0, maxFrameMs: 0, pauses: 0 };
    try { this.onTiming?.(sample); } catch { /* diagnosis must never affect the run */ }
  }

  private onFrame(frameSeconds: number): void {
    if (this.disposed) return;
    if (!this.lease.isCurrent()) {
      void this.stop("world_changed");
      return;
    }
    if (!this.authorizationValid()) {
      void this.stop("authorization_revoked");
      return;
    }
    try {
      const wallNow = this.wallNowMs();
      const wallGapMs = this.lastFrameWallAt > 0 ? wallNow - this.lastFrameWallAt : frameSeconds * 1000;
      this.lastFrameWallAt = wallNow;
      const frame = this.clock.advance(frameSeconds, false, () => this.host.step());
      this.recordTiming(wallNow, wallGapMs, frame.steps * this.clock.dt * 1000, frame.pauseRequired ? frame.cause : null);
      if (frame.pauseRequired) {
        if (frame.cause === "catch-up-budget") return;
        void this.stop("frame_gap");
        return;
      }
      if (this.host.status !== "running" && this.host.status !== "ready") void this.stop("game_finished");
    } catch {
      void this.stop("error");
    }
  }

  static async start<Visual>(options: CodeGameRunOptionsV2<Visual>): Promise<CodeGameRunV2<Visual>> {
    if (!options.launchId || options.definition.id !== options.manifest.gameId
      || !validGameInvocationIdentity({ runId: options.launchId, playerScope: options.playerScope }, options.access, options.grant)) {
      throw new GameSdkError("game_permission_denied", "The launch identity or grant is invalid.", "prepare");
    }
    const fingerprint = launchFingerprint(options);
    const identity = launchIdentityV2({
      manifest: options.manifest,
      seed: options.seed,
      ...(options.fixedDtSeconds !== undefined ? { fixedDtSeconds: options.fixedDtSeconds } : {}),
      grant: options.grant,
    });
    const existing = CodeGameRunV2.active.get(options.launchId);
    if (existing) {
      if (!existing.valid() || existing.fingerprint !== fingerprint) throw new GameSdkError("game_permission_denied", "The launch identity is already in use or revoked.", "prepare");
      const run = await existing.run as CodeGameRunV2<Visual>;
      if (!existing.valid() || !validGameInvocationIdentity({ runId: options.launchId, playerScope: options.playerScope }, options.access, options.grant)
        || launchFingerprint(options) !== fingerprint) {
        throw new GameSdkError("game_permission_denied", "The launch grant changed while waiting.", "prepare");
      }
      return run;
    }
    const pending = CodeGameRunV2.startInternal(options, fingerprint);
    CodeGameRunV2.active.set(options.launchId, { fingerprint, identity,
      valid: () => validGameInvocationIdentity({ runId: options.launchId, playerScope: options.playerScope }, options.access, options.grant)
        && launchFingerprint(options) === fingerprint,
      run: pending as Promise<CodeGameRunV2<never>> });
    try {
      return await pending;
    } catch (error) {
      CodeGameRunV2.active.delete(options.launchId);
      throw error;
    }
  }

  private static async startInternal<Visual>(options: CodeGameRunOptionsV2<Visual>, fingerprint: string): Promise<CodeGameRunV2<Visual>> {
    const controller = new AbortController();
    // RUN-03 W3-C 收口：场景与编译报告由准备阶段产出（能力声明绑编译结果 →
    // 编译必须在快照 / 授权发布之前）。会话接管后负责收尾。
    let preparation: CodeGameScenePreparationV2<Visual> | null = null;
    let activity: CodeGameActivityLeaseV1 | null = null;
    let lease: CodeGameSceneLeaseV1<Visual> | null = null;
    let render: CodeGameRenderV1<Visual> | null = null;
    let host: CodeGameHostV2 | null = null;
    // 碰撞面编译报告：revision 是实体集身份，回执据此可复算（P1-11）。
    let physicsReport: RunPhysicsReport | null = null;
    // 准备阶段的时限：场景准备 + 渲染 + prepare 共享**同一份**预算。RUN-03 W3-C
    // 收口把捕获提到会话之前，预算必须显式共享，绝不变成两份额度。
    const budgetMs = options.preparationTimeoutMs ?? 30_000;
    const deadlineAt = Date.now() + budgetMs;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    // 超时 promise 在**准备完成之后**才创建：准备阶段有自己的时限，提前挂一个
    // 无人竞争的 promise 会在慢机器上变成未处理的 rejection。
    const armTimeout = (): Promise<never> => new Promise<never>((_, reject) => {
      deadline = setTimeout(() => {
        reject(new GameSdkError("game_execution_timeout", "The Code Game did not finish preparing in time.", "prepare"));
        controller.abort();
      }, Math.max(1, deadlineAt - Date.now()));
    });
    try {
      // RUN-03 W3-C 收口（§5.2 / C3-07）：场景与两份编译报告由调用方提前备好
      // ——能力声明绑编译结果，编译就必须在快照 / 授权发布**之前**。没给就自己
      // 准备一次：同一条路径、同一次捕获，绝不二次 acquire（C3-11 / C-13）。
      preparation = options.preparation ?? await prepareCodeGameScene({
        manifest: options.manifest,
        scenePort: options.scenePort,
        coordinator: options.coordinator,
        ...(options.physics ? { physics: options.physics } : {}),
        ...(options.frozenPhysics ? { frozenPhysics: options.frozenPhysics } : {}),
        timeoutMs: budgetMs,
      });
      activity = preparation.activity;
      lease = preparation.lease;
      // 冻结实体集：与本次场景捕获同一个租约，绝不二次 acquire（C-13）。
      // 编译报告里的 revision 是**实体集身份**：它绑定被冻结的静态世界内容摘要
      // （Overlay 额外 solids 以摘要后缀体现），运行回执据此可复算（P1-11）。
      physicsReport = preparation.physicsReport;
      const creatingRender = Promise.resolve(options.createRender(lease)).then((result) => {
        if (controller.signal.aborted) result.dispose();
        return result;
      });
      const renderTimeout = armTimeout();
      render = await Promise.race([creatingRender, renderTimeout]);
      const physics = options.physics ?? physicsReport?.provider;
      // W3-A（D3-12 路线 B）：可信内核碰撞端口与 metres physics 共用**同一个**
      // 编译索引（一份捕获、一次编译，C-13）；租约失效经 isCurrent 显式暴露。
      // 宿主自带 physics 时缺省不派生——内核面归宿主决定（feature-detect）。
      const kernelCollision = options.kernelCollision ?? (physicsReport?.status === "ready" && physicsReport.provider.status === "ready"
        ? {
            status: "ready" as const,
            index: physicsReport.provider.index,
            revision: physicsReport.revision,
            isCurrent: () => lease?.isCurrent() ?? false,
          }
        : undefined);
      // RUN-03 W3-C：支撑面与 physics 同一次捕获（C3-11）；编译失败 → provider
      // 显式 unavailable（面按 SDK 语义在场，逐查询以 unresolved 应答，I3-05）。
      // 报告来自准备阶段——编译必须早于能力声明（§5.2 / C3-07）。
      const supportReport = preparation.supportReport;
      // The chase camera sweeps against the **same** collision index the run
      // already uses: the frozen compiler's index, or the host-provided one.
      // The camera never gets a second index (RUN-02 W-C / W-D).
      const clearanceIndex = physicsReport?.status === "ready" && physicsReport.provider.status === "ready"
        ? physicsReport.provider.index
        : options.physics?.status === "ready" ? options.physics.index : null;
      render.setCameraClearance?.(clearanceIndex ? createCameraCollisionQuery(clearanceIndex) : null);
      host = new CodeGameHostV2({
        manifest: options.manifest,
        world: options.world,
        seed: options.seed,
        runId: options.launchId,
        access: options.access,
        grant: options.grant,
        ...(options.playerScope ? { playerScope: options.playerScope } : {}),
        ...(options.story ? { story: options.story } : {}),
        ...(options.dialogue ? { dialogue: options.dialogue } : {}),
        ...(options.storage ? { storage: options.storage } : {}),
        ...(physics ? { physics } : {}),
        ...(kernelCollision ? { kernelCollision } : {}),
        ...(supportReport ? { support: supportReport.provider } : {}),
        ...(options.battleSites ? { battleSites: options.battleSites } : {}),
        // W-D：渲染后端能驱动 City 相机时，把 SDK 相机面交给游戏；
        // 没有相机端口的游戏必须 feature-detect `context.camera`。
        ...(render.camera ? { camera: render.camera } : {}),
        actionMap: options.actionMap ?? RUN_SEMANTIC_ACTION_MAP_V1,
        render: render.port as CodeGameHostOptionsV2["render"],
        ...(options.fixedDtSeconds !== undefined ? { fixedDtSeconds: options.fixedDtSeconds } : {}),
        ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
        // RUN-03 W3-F1（D3-14 起草口径，待评审确认）：正式 Run 注入宿主运行钟，
        // 只换时间源、明确保持 D-4（按真实墙间隔推进、暂停期间继续走）；
        // `activeRunMs()` 不再回落 SDK 墙钟推导（F3-18 关闭）。
        runClock: options.runClock ?? sessionRunClock(),
      });
      await Promise.race([host.prepare(options.definition), renderTimeout]);
      if (!validGameInvocationIdentity({ runId: options.launchId, playerScope: options.playerScope }, options.access, options.grant)
        || launchFingerprint(options) !== fingerprint) {
        throw new GameSdkError("game_permission_denied", "The launch grant changed during preparation.", "prepare");
      }
      if (!activity.activate()) throw new GameSdkError("game_activity_busy", "The activity lease was lost before the run started.", "prepare");
    } catch (error) {
      controller.abort();
      if (host) await host.dispose().catch(() => undefined);
      try { render?.dispose(); } catch { /* preserve original error */ }
      // 归还租约与活动：准备产物统一归还（幂等，重复调用安全）。
      try { preparation?.release(); } catch { /* preserve original error */ }
      throw asGameSdkError(error, "game_runtime_fault", "prepare");
    } finally {
      clearTimeout(deadline);
    }
    if (!lease || !render || !host || !activity) throw new GameSdkError("game_runtime_fault", "Code game acquisition did not produce a scene lease.", "prepare");
    const grantedPermissions = JSON.stringify([...options.grant.grantedPermissions].sort());
    const run = new CodeGameRunV2(
      host,
      options.launchId,
      lease,
      activity,
      render,
      new FixedStepClock(options.fixedDtSeconds ?? 1 / 60, 10, 1),
      () => {
        try {
          return validGameInvocationIdentity({ runId: options.launchId, playerScope: options.playerScope }, options.access, options.grant)
            && JSON.stringify([...options.grant.grantedPermissions].sort()) === grantedPermissions;
        } catch { return false; }
      },
      options.onStop,
      options.onTiming,
      options.nowMs ?? (() => performance.now()),
      physicsReport?.revision ?? null,
    );
    try {
      lease.setFrameHook((frameSeconds) => run.onFrame(frameSeconds));
      // Picking(RUN-04 W4-P1/D4-05):引擎在指针释放且射线命中场景时把命中交给
      // 这里,会话再经 host.emit("pick") 推给游戏——游戏不读 DOM(I4-04),屏幕
      // 坐标只存在于引擎侧;命中坐标已是米(引擎在边界处换算)。测试替身没有
      // 这个面,可选链跳过。
      lease.setPickSink?.((hit) => {
        try {
          host.emit("pick", {
            ...(hit.entityId !== undefined ? { entityId: hit.entityId } : {}),
            worldPosition: [hit.worldPosition[0], hit.worldPosition[1], hit.worldPosition[2]],
            ...(hit.surfaceId !== undefined ? { surfaceId: hit.surfaceId } : {}),
            kind: hit.kind,
          });
        } catch { /* 拾取投递不得影响运行 */ }
      });
      void host.start().then(() => {
        if (host.status !== "running" && host.status !== "paused") void run.stop("game_finished");
      }).catch(() => run.stop("error"));
    } catch (error) {
      await run.stop("error");
      throw asGameSdkError(error, "game_runtime_fault", "prepare");
    }
    return run;
  }
}
