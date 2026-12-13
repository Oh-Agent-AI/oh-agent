/**
 * 正式 Run 的支撑面编译（RUN-03 W3-C / SPEC §5.2）。
 *
 * 三条纪律与 runPhysics.ts 相同：
 *
 *  - **同一次捕获**（C3-11 / C-13）：编译输入是 prepare 阶段租约快照里的
 *    `drivingWorld`——场景捕获按 manifest 的 `navigation.surface` 要求携带
 *    路面（gamePort selection `supportSurface`，CityEngine 的捕获条件不再只看
 *    `vehicle === "car"`），绝不二次 acquire。
 *  - **编译单源**（C3-03）：SDK 的 `compileSupportSurface`（`buildSurfaceIndex`
 *    + `buildSurfaceRegions`，规则版本 4）。本文件不做任何几何。
 *  - **失败即显式**（C3-07 / I3-05）：编译失败 → provider 显式 `unavailable`
 *    并透传稳定 reason；绝不退化成「到处可行走」。
 *
 * surfaceRevision 构成（D3-11 起草口径，待评审确认）：以路面捕获自带的
 * revision 为基，附实体集 revision（physicsRevision）。cityRevision 经 launch
 * 上下文由游戏侧比对——A3-17 的故障注入验收尚未实施。
 */
import { compileSupportSurface } from "@oh-agent/city-game-sdk/surface";
import type { SupportProviderV1 } from "@oh-agent/city-game-sdk/host";
import type { CityDrivingSnapshot, ReadyCitySurfaceCapture } from "../../engine/surface/citySurfacePort";

/**
 * manifest **要求**支撑面能力 → 捕获时携带路面并编译。
 *
 * 「要求」（请求捕获 / 编译）与「声明」（能力出现在快照与授权里）是两件事：
 * 要求由 manifest 决定，声明由编译结果决定（§citySnapshot.supportSurfaceCapabilities）。
 */
export function needsSupportSurface(
  manifest: Readonly<{ world: { requiredCapabilities: readonly string[] } }>,
): boolean {
  return manifest.world.requiredCapabilities.includes("navigation.surface");
}

/**
 * 支撑面编译失败时给**启动前**的可读原因（A3-16）。
 *
 * manifest 要求支撑面能力但编译失败 → 能力不声明，且启动前必须给出人话原因；
 * 不要求支撑面的 Run 不受支撑面编译结果影响（逐位不变）。
 */
export function supportSurfaceFailureReason(
  manifest: Readonly<{ world: { requiredCapabilities: readonly string[] } }>,
  report: RunSupportReport | null,
): string | null {
  if (!needsSupportSurface(manifest)) return null;
  if (report?.status === "ready") return null;
  const reason = report?.reason ?? "support-not-compiled";
  return `支撑面不可用，本次运行不启动（${reason}）`;
}

/** 场景租约上可能携带的路面世界（selection.supportSurface 时的捕获产物）。 */
export type RunSupportLease = Readonly<{
  snapshot?: Readonly<{
    drivingWorld?: ReadyCitySurfaceCapture;
  }>;
}>;

export type RunSupportReport = Readonly<{
  /** 交给 SDK 的 provider：ready 带 compiled 区域集，unavailable 显式失败。 */
  provider: SupportProviderV1;
  status: "ready" | "unavailable";
  /** 编译失败的宿主侧原因；ready 时为 null。 */
  reason: string | null;
  /** 支撑面 revision（D3-11 起草：路面 revision + 实体集 revision）。 */
  revision: string | null;
  /** 区域集覆盖的层（仅 ready）。 */
  layerIds: readonly string[] | null;
}>;

/**
 * 从场景租约上读本次捕获的路面世界。
 *
 * 读不到（无 snapshot / 未按需捕获 / 租约已失效 / readWorld 抛错）一律返回
 * null，由调用方走 fail-closed 分支——绝不返回「没有路面」冒充成功。
 */
export function readFrozenRoadWorld(lease: unknown): {
  revision: string;
  surface: CityDrivingSnapshot["surface"];
  /** 租约是否仍然有效（内核支撑面用它判「面是否还新鲜」）。 */
  isCurrent: () => boolean;
} | null {
  const drivingWorld = (lease as RunSupportLease | null | undefined)?.snapshot?.drivingWorld;
  if (!drivingWorld || !drivingWorld.isLeaseCurrent()) return null;
  try {
    const world = drivingWorld.readWorld();
    if (!world?.surface) return null;
    return Object.freeze({
      revision: drivingWorld.revision,
      surface: world.surface,
      isCurrent: () => drivingWorld.isLeaseCurrent(),
    });
  } catch {
    return null;
  }
}

/** 捕获缺失时支撑面必须显式不可用的原因码（与 SupportCompileReasonV1 同族）。 */
export const RUN_SUPPORT_MISSING_ROAD_REASON = "invalid-input" as const;

/**
 * 编译本次租约的支撑面。provider 无条件返回：ready 供宿主注入公共面，
 * unavailable 让宿主与回执显式记录原因（C3-07）。
 */
export function compileRunSupport(input: Readonly<{ lease: unknown; physicsRevision: string | null }>): RunSupportReport {
  const road = readFrozenRoadWorld(input.lease);
  if (!road) {
    return Object.freeze({
      provider: Object.freeze({ status: "unavailable", revision: "", reason: RUN_SUPPORT_MISSING_ROAD_REASON }),
      status: "unavailable",
      reason: "support-road-world-unavailable",
      revision: null,
      layerIds: null,
    });
  }
  const compiled = compileSupportSurface(road.surface);
  if (compiled.status !== "ready") {
    return Object.freeze({
      provider: Object.freeze({ status: "unavailable", revision: compiled.revision, reason: compiled.reason }),
      status: "unavailable",
      reason: `support-compile-${compiled.reason}`,
      revision: compiled.revision || null,
      layerIds: null,
    });
  }
  // D3-11 起草口径：以路面捕获自带的 revision 为基（捕获身份，F3-36），附实体集 revision。
  const revision = input.physicsRevision ? `${road.revision}+${input.physicsRevision}` : road.revision;
  return Object.freeze({
    // 租约语义随 provider 一起下发：可信内核支撑面据此判「面是否还新鲜」
    // （与 W3-A 的 kernelCollision provider 同一纪律）。
    provider: Object.freeze({ status: "ready", compiled, revision, isCurrent: road.isCurrent }),
    status: "ready",
    reason: null,
    revision,
    layerIds: compiled.layerIds,
  });
}
