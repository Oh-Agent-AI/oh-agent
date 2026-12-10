/**
 * 正式 Run 的冻结实体集 → 公开 `physics` 面的装配（RUN-02 SPEC W-C / §6.1.1）。
 *
 * 三条纪律（本文件的全部职责）：
 *
 *  - **同一次捕获**：宿主复用 prepare 阶段 `gameScenePort.capture` 产出的冻结静态世界，
 *    绝不二次 `acquireStaticSceneSource()`——二次取会长期冻结城市写入，运行期再取还会撞
 *    `canAcquire` 的 busy（F-48 / C-13）。
 *  - **索引留在布局单位**：碰撞索引以引擎原生的布局单位构建并**原样**交给 SDK；米↔布局单位
 *    的换算只发生在 SDK 的薄适配层（C-2 / I-2）。本文件不做任何换算。
 *  - **失败即显式不可用**：编译失败（预算溢出 / 非法输入）→ `physics` 面标 `unavailable`，
 *    绝不退化成「没有障碍」（C-7 / I-3）。
 */
import type { PhysicsUnavailableReasonV1 } from "@oh-agent/city-game-sdk";
import type { PhysicsProviderV1 } from "@oh-agent/city-game-sdk/host";
import type { SolidInput } from "../../engine/surface/collisionIndex";
import type { StructureObstacle } from "../../engine/surface/compileSurface";
import { compileCitySolidInputs, type CitySolidCompilation, type CitySolidInputSnapshot } from "../../engine/surface/compileCitySolidInputs";
import type { RenderedSolid } from "../../engine/surface/renderedSolidTypes";

type ReadyCompilation = Extract<CitySolidCompilation, { status: "ready" }>;

/**
 * 额外 solids（Overlay 显式 collider）的 id 前缀。
 *
 * 城市实体 id 走 `island:` / `scene:` / `structure:` / 渲染族 id 各自的命名空间，
 * 额外 solids 统一加此前缀：既不会与城市实体相撞（`duplicate-static-solid-id`），
 * 又让游戏从 `contact.obstacleId` 一眼分辨「撞的是用户造物」（T-U13）。
 */
export const RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX = "overlay-collider:";

/**
 * 编译器 reason → 公开 `PhysicsUnavailableReasonV1` 的映射表（穷举）。
 *
 * 预算类（实体集超预算、渲染体超预算、索引几何超预算）→ `budget`；
 * 其余（非法预算参数、非法渲染体、重复 id、非法 revision、非法几何）→ `invalid-input`。
 * 表里没有的 reason 一律按 `invalid-input`：不可判定的实体集必须 fail-closed，
 * 绝不能被当成「没有障碍」（C-7 / I-3）。
 */
export const RUN_PHYSICS_REASON_MAP: Readonly<Record<string, PhysicsUnavailableReasonV1>> = Object.freeze({
  "scene-solids-over-budget": "budget",
  "rendered-solids-budget": "budget",
  "invalid-static-solid-geometry:budget": "budget",
  "invalid-solid-build-budget": "invalid-input",
  "invalid-rendered-solid": "invalid-input",
  "duplicate-static-solid-id": "invalid-input",
  "invalid-static-world-revision": "invalid-input",
  "invalid-static-solid-geometry:invalid-input": "invalid-input",
});

/** 映射编译器的 reason；未知 reason 按 `invalid-input`（fail-closed）。 */
export function mapRunPhysicsReason(reason: string): PhysicsUnavailableReasonV1 {
  return RUN_PHYSICS_REASON_MAP[reason] ?? "invalid-input";
}

/**
 * 编译输入：冻结静态世界的**最小子集**。
 *
 * `CityStaticWorldData` 天然满足它；测试与未来的调用方也只需要这四个字段
 * （与 `CitySolidInputSnapshot` 同形）。
 */
export type RunPhysicsWorld = Readonly<{
  revision: string;
  obstacles: readonly StructureObstacle[];
  sceneSolids: readonly SolidInput[];
  renderedSolids: readonly RenderedSolid[];
}>;

export type RunPhysicsInput = Readonly<{
  /** 本次场景捕获里的冻结静态世界；`null` = 拿不到（实体集不可用）。 */
  world: RunPhysicsWorld | null;
  /**
   * 额外 solids（Overlay 显式 collider），并入 **sceneSolids 代理通道**。
   *
   * 契约：调用方给的是**索引空间**（布局单位）的 `SolidInput`，米→单位的折算是
   * Overlay 编译那一波的职责（本包不实现 Overlay 编译）。绝不进 `obstacles` 结构通道——
   * 代理体永远不是「挡住」的精确证据（C-12 / `RoadPassabilityAudit`）。
   */
  solids?: readonly SolidInput[];
  /** 索引 revision；缺省用冻结世界自己的 revision。 */
  indexRevision?: string;
}>;

export type RunPhysicsReport = Readonly<{
  /** 交给 SDK 的 provider：`ready` 带碰撞索引，`unavailable` 带显式原因。 */
  provider: PhysicsProviderV1;
  status: "ready" | "unavailable";
  /** 编译器（或宿主侧）的原始 reason；`ready` 时为 null。 */
  reason: string | null;
  /** 映射后的公开 reason；`ready` 时为 null。 */
  unavailableReason: PhysicsUnavailableReasonV1 | null;
  /** 实体集 revision：索引 revision（ready）或冻结世界 revision（unavailable）。 */
  revision: string;
  /** 实体集覆盖范围（仅 ready）。 */
  coverage: ReadyCompilation["coverage"] | null;
  /** 实体集计数（仅 ready）。 */
  counts: ReadyCompilation["counts"] | null;
}>;

/** 场景租约上可能带的冻结静态世界（宿主 `gameScenePort.capture` 的产物）。 */
export type FrozenStaticWorldLease = Readonly<{
  snapshot?: Readonly<{
    staticWorld?: Readonly<{ readWorld(): RunPhysicsWorld | null }>;
  }>;
}>;

/**
 * 从场景租约上读本次捕获的冻结静态世界。
 *
 * 读不到（无 snapshot / 无 staticWorld / 租约已失效 / readWorld 抛错）一律返回 null，
 * 由调用方决定 fail-closed 的分支——绝不返回「空世界」冒充成功。
 */
export function readFrozenStaticWorld(lease: unknown): RunPhysicsWorld | null {
  const staticWorld = (lease as FrozenStaticWorldLease | null | undefined)?.snapshot?.staticWorld;
  if (!staticWorld || typeof staticWorld.readWorld !== "function") return null;
  try {
    return staticWorld.readWorld() ?? null;
  } catch {
    return null;
  }
}

/** 额外 solids 的 id 归一：加代理通道前缀，保证不与城市实体 id 相撞。 */
function prepareExtraSolids(solids: readonly SolidInput[]):
  Readonly<{ status: "ready"; solids: SolidInput[] }> | Readonly<{ status: "invalid"; reason: string }> {
  const out: SolidInput[] = [];
  for (const solid of solids) {
    const id = typeof solid?.id === "string" ? solid.id.trim() : "";
    if (!id) return Object.freeze({ status: "invalid", reason: "invalid-overlay-solid-id" });
    const bare = id.startsWith(RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX)
      ? id.slice(RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX.length)
      : id;
    out.push({ ...solid, id: `${RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX}${bare}` } as SolidInput);
  }
  return Object.freeze({ status: "ready", solids: out });
}

/**
 * 额外 solids 的确定性指纹（id + 几何数字）。
 *
 * 索引 revision 必须覆盖**实际进索引的实体集**：并入 Overlay solids 后，实体集与
 * 「只有城市」的那一份不同，revision 必须不同，否则回执里的实体集身份会说谎。
 */
function extraSolidsFingerprint(solids: readonly SolidInput[]): string {
  let hash = 0x811c9dc5;
  const mix = (text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  };
  for (const solid of solids) {
    mix(solid.id);
    mix(solid.kind);
    if (solid.kind === "box") {
      mix(`${solid.center.x},${solid.center.y},${solid.center.z}`);
      for (const axis of solid.halfAxes) mix(`${axis.x},${axis.y},${axis.z}`);
    } else {
      mix(`${solid.yMin},${solid.yMax}`);
      for (const point of solid.ring) mix(`${point.x},${point.z}`);
    }
  }
  return hash.toString(16).padStart(8, "0");
}

function unavailableReport(revision: string, reason: string): RunPhysicsReport {
  const unavailableReason = mapRunPhysicsReason(reason);
  return Object.freeze({
    provider: Object.freeze({ status: "unavailable" as const, revision, reason: unavailableReason }),
    status: "unavailable" as const,
    reason,
    unavailableReason,
    revision,
    coverage: null,
    counts: null,
  });
}

/**
 * 把冻结静态世界编译成公开 `physics` 面的 provider。
 *
 * - 索引以**布局单位**构建并原样交给 SDK（换算在 SDK 的薄适配层）。
 * - 额外 solids 并入 `sceneSolids` 代理通道，绝不进 `obstacles` 结构通道（C-12）。
 * - 编译失败 → `unavailable` + 显式 reason，绝不返回空集合（C-7）。
 */
export function compileRunPhysics(input: RunPhysicsInput): RunPhysicsReport {
  const world = input.world;
  if (!world) return unavailableReport(input.indexRevision ?? "city-static-unavailable", "static-world-unavailable");
  const prepared = prepareExtraSolids(input.solids ?? []);
  if (prepared.status !== "ready") return unavailableReport(world.revision, prepared.reason);
  const indexRevision = input.indexRevision
    ?? (prepared.solids.length > 0 ? `${world.revision}+overlay:${extraSolidsFingerprint(prepared.solids)}` : world.revision);
  const snapshot: CitySolidInputSnapshot = {
    revision: world.revision,
    obstacles: world.obstacles,
    sceneSolids: prepared.solids.length > 0 ? [...world.sceneSolids, ...prepared.solids] : world.sceneSolids,
    renderedSolids: world.renderedSolids,
  };
  let compiled: CitySolidCompilation;
  try {
    compiled = compileCitySolidInputs(snapshot, undefined, indexRevision);
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 120) : "static-solid-compilation-failed";
    return unavailableReport(world.revision, reason);
  }
  if (compiled.status !== "ready") return unavailableReport(world.revision, compiled.reason);
  return Object.freeze({
    provider: Object.freeze({ status: "ready" as const, index: compiled.collisionIndex }),
    status: "ready" as const,
    reason: null,
    unavailableReason: null,
    revision: indexRevision,
    coverage: compiled.coverage,
    counts: compiled.counts,
  });
}
