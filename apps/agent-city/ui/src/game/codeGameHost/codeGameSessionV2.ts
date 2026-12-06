import type { GameDefinitionV2 } from "@oh-agent/city-game-sdk";
import type { PlayerScopeV1 } from "@oh-agent/city-sdk/contracts";
import { CodeGameHostV2 } from "@oh-agent/city-game-sdk/host";
import type { CodeGameHostOptionsV2, CodeGameHostStatusV2 } from "@oh-agent/city-game-sdk/host";
import type { GameTelemetryV1 } from "@oh-agent/city-game-sdk/host";
import { GameSdkError, asGameSdkError } from "@oh-agent/city-game-sdk/protocol";
import { FixedStepClock } from "../runtime/FixedStepClock";
import type { CodeGameActivityCoordinatorV1, CodeGameActivityLeaseV1, CodeGameRenderFactoryV1, CodeGameSceneLeaseV1, CodeGameScenePortV1 } from "./codeGameSession";

export type CodeGameTelemetryV2 = Omit<GameTelemetryV1, "status"> & { status: CodeGameHostStatusV2 };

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
  scenePort: CodeGameScenePortV1<Visual>;
  coordinator: CodeGameActivityCoordinatorV1;
  createRender: CodeGameRenderFactoryV1<Visual>;
  fixedDtSeconds?: number;
  preparationTimeoutMs?: number;
  nowMs?: () => number;
  onStop?: (event: Readonly<{ reason: string; telemetry: CodeGameTelemetryV2 }>) => void;
}>;

export class CodeGameRunV2<Visual> {
  private static readonly active = new Map<string, Promise<CodeGameRunV2<never>>>();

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
    private readonly onStop: CodeGameRunOptionsV2<Visual>["onStop"],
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
    if (!this.disposed) this.host.setInput(actions);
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

  private onFrame(frameSeconds: number): void {
    if (this.disposed) return;
    if (!this.lease.isCurrent()) {
      void this.stop("world_changed");
      return;
    }
    try {
      const frame = this.clock.advance(frameSeconds, false, () => this.host.step());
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
    const existing = CodeGameRunV2.active.get(options.launchId);
    if (existing) return existing as Promise<CodeGameRunV2<Visual>>;
    const pending = CodeGameRunV2.startInternal(options);
    CodeGameRunV2.active.set(options.launchId, pending as Promise<CodeGameRunV2<never>>);
    try {
      return await pending;
    } catch (error) {
      CodeGameRunV2.active.delete(options.launchId);
      throw error;
    }
  }

  private static async startInternal<Visual>(options: CodeGameRunOptionsV2<Visual>): Promise<CodeGameRunV2<Visual>> {
    const admission = options.coordinator.tryAcquire("code-game");
    if (!admission.ok) throw new GameSdkError("game_activity_busy", `City activity "${admission.active.activityId}" is already running.`, "prepare");
    const activity = admission.lease;
    const controller = new AbortController();
    let lease: CodeGameSceneLeaseV1<Visual> | null = null;
    let render: { port: unknown; dispose(): void } | null = null;
    let host: CodeGameHostV2 | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => {
        reject(new GameSdkError("game_execution_timeout", "The Code Game did not finish preparing in time.", "prepare"));
        controller.abort();
      }, options.preparationTimeoutMs ?? 30_000);
    });
    try {
      const acquiring = options.scenePort.acquireResult(
        { vehicle: "game", activity: "code" },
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
        render: render.port as CodeGameHostOptionsV2["render"],
        ...(options.fixedDtSeconds !== undefined ? { fixedDtSeconds: options.fixedDtSeconds } : {}),
        ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
      });
      await Promise.race([host.prepare(options.definition), timeout]);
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
    const run = new CodeGameRunV2(
      host,
      options.launchId,
      lease,
      activity,
      render,
      new FixedStepClock(options.fixedDtSeconds ?? 1 / 60, 10, 1),
      options.onStop,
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
