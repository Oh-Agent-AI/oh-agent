/**
 * 场景准备阶段（RUN-03 W3-C 收口，SPEC §5.2 / C3-07 / I3-15 / A3-16）。
 *
 * 支撑面能力声明必须**绑定编译结果**：
 *
 *   冻结世界 + Overlay
 *     → 编译 Support Surface（复用 SDK 区域编译器）
 *     → 校验预算 / 版本 / 数据完整性
 *     → （仅成功时）声明 navigation.surface 可用
 *     → 发布快照能力集与授权 access
 *
 * 现行实现把能力声明绑在 **manifest 声明**上（编译失败也先声明），根因是
 * 结构性的时序约束：快照与授权在场景租约**之前**冻结，而编译必须发生在租约
 * **之后**（C3-11 同一次捕获）。本模块把「活动准入 → 场景租约 → 碰撞面编译
 * → 支撑面编译」整段提到发布之前，调用方拿编译结果去建快照能力集与 access。
 *
 * 同一次捕获（C3-11 / C-13）：租约只取一次；碰撞面与支撑面都从这一份租约读，
 * 绝不二次 acquire。
 */
import { GameSdkError, asGameSdkError } from "@oh-agent/city-game-sdk/protocol";
import type { PhysicsProviderV1 } from "@oh-agent/city-game-sdk/host";
import type { SolidInput } from "../../engine/surface/collisionIndex";
import type {
  CodeGameActivityCoordinatorV1,
  CodeGameActivityLeaseV1,
  CodeGameSceneLeaseV1,
  CodeGameScenePortV1,
} from "./codeGameSession";
import { compileRunPhysics, readFrozenStaticWorld, type RunPhysicsReport } from "./runPhysics";
import { compileRunSupport, needsSupportSurface, type RunSupportReport } from "./runSupport";

/** manifest 要求支撑面能力（判定单源在 runSupport）。 */
export { needsSupportSurface };

/**
 * 准备阶段的产物：活动租约 + 场景租约 + 两份编译报告。
 *
 * 所有权：调用方在交给会话前持有；`release()` 幂等，交接后由会话负责收尾。
 */
export type CodeGameScenePreparationV2<Visual> = Readonly<{
  /** 活动租约（会话接管后由会话负责 activate / release）。 */
  activity: CodeGameActivityLeaseV1;
  /** 本次场景捕获的租约（同一次捕获，绝不二次 acquire）。 */
  lease: CodeGameSceneLeaseV1<Visual>;
  /** 碰撞面编译报告；宿主自带 physics 时为 null。 */
  physicsReport: RunPhysicsReport | null;
  /** 支撑面编译报告；manifest 未要求支撑面时为 null。 */
  supportReport: RunSupportReport | null;
  /** 归还租约与活动（幂等：重复调用安全）。 */
  release(): void;
}>;

/**
 * 取得场景租约并完成两份编译。
 *
 * 失败一律显式：活动忙 → game_activity_busy；捕获失败 → game_runtime_fault；
 * 超时 → game_execution_timeout。任何失败都不留下半启动的租约或活动占用。
 */
export async function prepareCodeGameScene<Visual>(input: Readonly<{
  manifest: Readonly<{ world: { requiredCapabilities: readonly string[] } }>;
  scenePort: CodeGameScenePortV1<Visual>;
  coordinator: CodeGameActivityCoordinatorV1;
  /** 宿主自带 physics 面时缺席（宿主同时拥有内核面）。 */
  physics?: PhysicsProviderV1;
  /** 用本次捕获的冻结静态世界编译碰撞面；省略 → 不编译。 */
  frozenPhysics?: Readonly<{ solids?: readonly SolidInput[] }>;
  /** 本阶段的时限（毫秒）。 */
  timeoutMs?: number;
  /** 外部取消信号。 */
  signal?: AbortSignal;
}>): Promise<CodeGameScenePreparationV2<Visual>> {
  const admission = input.coordinator.tryAcquire("code-game");
  if (!admission.ok) {
    throw new GameSdkError("game_activity_busy", `City activity "${admission.active.activityId}" is already running.`, "prepare");
  }
  const activity = admission.lease;
  const controller = new AbortController();
  // 外部取消信号只做转发：本模块永远把**自己**的 signal 交给场景端口，
  // 超时 / 失败时 abort 的一定是端口真正收到的那个信号。
  if (input.signal) {
    if (input.signal.aborted) controller.abort();
    else input.signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  const signal = controller.signal;
  let lease: CodeGameSceneLeaseV1<Visual> | null = null;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    try { lease?.release(); } catch { /* cleanup continues */ }
    try { activity.release(); } catch { /* cleanup continues */ }
  };
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    deadline = setTimeout(() => {
      controller.abort();
      reject(new GameSdkError("game_execution_timeout", "The Code Game did not finish preparing in time.", "prepare"));
    }, input.timeoutMs ?? 30_000);
  });
  try {
    const acquiring = input.scenePort.acquireResult(
      {
        vehicle: "game",
        activity: "code",
        // 同一次捕获：manifest 要求支撑面才携带路面（C3-11 / R3-15）。
        ...(needsSupportSurface(input.manifest) ? { supportSurface: true } : {}),
      },
      activity.runId,
      signal,
    ).then((result) => {
      if (signal.aborted && result.status === "ready") result.lease.release();
      return result;
    });
    const acquisition = await Promise.race([acquiring, timeout]);
    if (acquisition.status !== "ready") {
      throw new GameSdkError(
        acquisition.status === "busy" ? "game_activity_busy" : "game_runtime_fault",
        acquisition.reason,
        "prepare",
      );
    }
    lease = acquisition.lease;
    // 碰撞面：与支撑面同一次捕获（C-13）；宿主自带 physics 时不派生。
    const physicsReport = input.physics ? null : (input.frozenPhysics
      ? compileRunPhysics({ world: readFrozenStaticWorld(lease), solids: input.frozenPhysics.solids })
      : null);
    // 支撑面：编译失败即显式不可用，绝不退化成「到处可行走」（C3-07 / I3-05）。
    const supportReport = needsSupportSurface(input.manifest)
      ? compileRunSupport({ lease, physicsRevision: physicsReport?.revision ?? null })
      : null;
    return Object.freeze({ activity, lease, physicsReport, supportReport, release });
  } catch (error) {
    controller.abort();
    release();
    throw asGameSdkError(error, "game_runtime_fault", "prepare");
  } finally {
    if (deadline !== undefined) clearTimeout(deadline);
  }
}
