import type { GameDefinitionV2, SemanticActionMapV1 } from "@oh-agent/city-game-sdk";
import type { PlayerScopeV1 } from "@oh-agent/city-sdk/contracts";
import { CodeGameHostV2 } from "@oh-agent/city-game-sdk/host";
import type { CodeGameHostOptionsV2, CodeGameHostStatusV2, KernelCollisionProviderV1, PhysicsProviderV1 } from "@oh-agent/city-game-sdk/host";
import type { GameTelemetryV1 } from "@oh-agent/city-game-sdk/host";
import { GameSdkError, asGameSdkError, validGameInvocationIdentity } from "@oh-agent/city-game-sdk/protocol";
import type { SolidInput } from "../../engine/surface/collisionIndex";
import { FixedStepClock } from "../runtime/FixedStepClock";
import { RUN_SEMANTIC_ACTION_MAP_V1 } from "../input/semanticActionMap";
import type { CodeGameActivityCoordinatorV1, CodeGameActivityLeaseV1, CodeGameRenderFactoryV1, CodeGameRenderV1, CodeGameSceneLeaseV1, CodeGameScenePortV1 } from "./codeGameSession";
import { compileRunPhysics, readFrozenStaticWorld, type RunPhysicsReport } from "./runPhysics";
import { compileRunSupport } from "./runSupport";
import { createCameraCollisionQuery } from "../driving/cameraCollisionQuery";

export type CodeGameTelemetryV2 = Omit<GameTelemetryV1, "status"> & { status: CodeGameHostStatusV2 };

/** RUN-03 W3-C（C3-07）：只有 manifest 声明 `navigation.surface` 的 Run 才请求
 *  路面捕获与支撑面编译；未声明能力的 Run 请求与行为逐位不变（I3-13 同款）。 */
export function needsSupportSurface(manifest: CodeGameHostOptionsV2["manifest"]): boolean {
  return manifest.world.requiredCapabilities.includes("navigation.surface");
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
  createRender: CodeGameRenderFactoryV1<Visual>;
  fixedDtSeconds?: number;
  preparationTimeoutMs?: number;
  nowMs?: () => number;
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

export class CodeGameRunV2<Visual> {
  private static readonly active = new Map<string, { fingerprint: string; valid: () => boolean; run: Promise<CodeGameRunV2<never>> }>();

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
    CodeGameRunV2.active.set(options.launchId, { fingerprint,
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
    const admission = options.coordinator.tryAcquire("code-game");
    if (!admission.ok) throw new GameSdkError("game_activity_busy", `City activity "${admission.active.activityId}" is already running.`, "prepare");
    const activity = admission.lease;
    const controller = new AbortController();
    let lease: CodeGameSceneLeaseV1<Visual> | null = null;
    let render: CodeGameRenderV1<Visual> | null = null;
    let host: CodeGameHostV2 | null = null;
    // 碰撞面编译报告：revision 是实体集身份，回执据此可复算（P1-11）。
    let physicsReport: RunPhysicsReport | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => {
        reject(new GameSdkError("game_execution_timeout", "The Code Game did not finish preparing in time.", "prepare"));
        controller.abort();
      }, options.preparationTimeoutMs ?? 30_000);
    });
    try {
      const acquiring = options.scenePort.acquireResult(
        {
          vehicle: "game",
          activity: "code",
          // RUN-03 W3-C：manifest 声明 navigation.surface 才携带路面捕获
          // （能力按需声明，捕获代价只在声明了能力的 Run 上发生，R3-15）。
          ...(needsSupportSurface(options.manifest) ? { supportSurface: true } : {}),
        },
        activity.runId,
        controller.signal,
      ).then((result) => {
        if (controller.signal.aborted && result.status === "ready") result.lease.release();
        return result;
      });
      const acquisition = await Promise.race([acquiring, timeout]);
      if (acquisition.status !== "ready") {
        throw new GameSdkError(acquisition.status === "busy" ? "game_activity_busy" : "game_runtime_fault", acquisition.reason, "prepare");
      }
      lease = acquisition.lease;
      const creatingRender = Promise.resolve(options.createRender(lease)).then((result) => {
        if (controller.signal.aborted) result.dispose();
        return result;
      });
      render = await Promise.race([creatingRender, timeout]);
      // 冻结实体集：与本次场景捕获同一个租约，绝不二次 acquire（C-13）。
      // 编译报告里的 revision 是**实体集身份**：它绑定被冻结的静态世界内容摘要
      // （Overlay 额外 solids 以摘要后缀体现），运行回执据此可复算（P1-11）。
      physicsReport = options.physics ? null : (options.frozenPhysics
        ? compileRunPhysics({ world: readFrozenStaticWorld(lease), solids: options.frozenPhysics.solids })
        : null);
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
      const supportReport = needsSupportSurface(options.manifest)
        ? compileRunSupport({ lease, physicsRevision: physicsReport?.revision ?? null })
        : null;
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
        // W-D：渲染后端能驱动 City 相机时，把 SDK 相机面交给游戏；
        // 没有相机端口的游戏必须 feature-detect `context.camera`。
        ...(render.camera ? { camera: render.camera } : {}),
        actionMap: options.actionMap ?? RUN_SEMANTIC_ACTION_MAP_V1,
        render: render.port as CodeGameHostOptionsV2["render"],
        ...(options.fixedDtSeconds !== undefined ? { fixedDtSeconds: options.fixedDtSeconds } : {}),
        ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
      });
      await Promise.race([host.prepare(options.definition), timeout]);
      if (!validGameInvocationIdentity({ runId: options.launchId, playerScope: options.playerScope }, options.access, options.grant)
        || launchFingerprint(options) !== fingerprint) {
        throw new GameSdkError("game_permission_denied", "The launch grant changed during preparation.", "prepare");
      }
      if (!activity.activate()) throw new GameSdkError("game_activity_busy", "The activity lease was lost before the run started.", "prepare");
    } catch (error) {
      controller.abort();
      if (host) await host.dispose().catch(() => undefined);
      try { render?.dispose(); } catch { /* preserve original error */ }
      try { lease?.release(); } catch { /* preserve original error */ }
      try { activity.release(); } catch { /* preserve original error */ }
      throw asGameSdkError(error, "game_runtime_fault", "prepare");
    } finally {
      clearTimeout(deadline);
    }
    if (!lease || !render || !host) throw new GameSdkError("game_runtime_fault", "Code game acquisition did not produce a scene lease.", "prepare");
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
