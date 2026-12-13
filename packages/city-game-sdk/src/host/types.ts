import type {
  CameraFollowOptionsV1,
  CameraLookAtTargetV1,
  CitySnapshotV1,
  EntitySnapshotV1,
  GameOutcomeV1,
  PhysicsUnavailableReasonV1,
  RouteV1,
  TerrainSampleV1,
  UiActionV1,
  Vec3V1,
  WorldAnchorV1,
  WorldBoundsV1,
  WorldObjectV1,
} from "../api/types";
import type { SemanticActionMapV1 } from "../api/actions";
import type { GamePermissionV1 } from "../protocol/permissions";
import type { EntityIdV1 } from "../protocol/ids";
import type { CodeGameManifestV1 } from "../protocol/manifest";
import type { CollisionIndex } from "../surface/collisionIndex";
import type { SupportCompileReasonV1, SupportSurfaceCompileV1 } from "../surface/supportSurface";

/**
 * The host side of the boundary. `WorldSourceV1` is implemented by the City
 * adapter (or a headless fixture) and is never handed to game code — games see
 * only the permission-checked `WorldAPIV1` facade.
 */
export type WorldSourceV1 = Readonly<{
  city(): CitySnapshotV1;
  listRoutes(): readonly RouteV1[];
  getRoute(routeId: string): RouteV1 | null;
  sampleTerrain(x: number, z: number): TerrainSampleV1 | null;
  listAnchors(): readonly WorldAnchorV1[];
  queryObjects(bounds: WorldBoundsV1): readonly WorldObjectV1[];
}>;

/**
 * Visual ownership is a port, not a Three.js dependency: the City adapter
 * creates/updates/removes meshes, the SDK only reports entity lifecycle.
 * Every run-owned entity gets exactly one `destroy`, including on failure.
 */
export type RenderPortV1 = Readonly<{
  spawn(entity: EntitySnapshotV1): void;
  update(entity: EntitySnapshotV1): void;
  destroy(entityId: EntityIdV1): void;
}>;

export type CodeGameHostStatusV1 =
  | "created"
  | "preparing"
  | "ready"
  | "running"
  | "paused"
  | "finished"
  | "failed"
  | "disposed";

/**
 * Host-injected source for the public `physics` surface.
 *
 * The host owns the frozen static solid set: it compiles the City with the
 * engine surface compiler and hands over the built `CollisionIndex`. The index
 * keeps the engine's native layout units; the SDK's metre adapter is the only
 * place the index space and the public metre space meet.
 *
 * `unavailable` is the fail-closed branch: the solid set could not be
 * compiled (budget overflow or invalid input). The SDK then answers every
 * query with `unresolved` — never with an empty obstacle set (SPEC C-7 / I-3).
 */
export type PhysicsProviderV1 =
  | Readonly<{ readonly status: "ready"; readonly index: CollisionIndex }>
  | Readonly<{
      readonly status: "unavailable";
      /** Revision of the solid set that could not be compiled. */
      readonly revision: string;
      readonly reason: PhysicsUnavailableReasonV1;
    }>;

/**
 * Host-owned kernel collision provider (RUN-03 W3-A, D3-12 route B, 2026-12-11).
 *
 * The `ready` index MUST be the same compiled instance the `physics` provider
 * serves — one capture, one compilation, two faces (I3-02 / I3-04; C-13).
 * `isCurrent` lets a game detect lease revocation; omit it only for hosts
 * with no scene lease. `unavailable` stays explicit so a run whose solid set
 * failed to compile never silently loses the kernel face.
 */
export type KernelCollisionProviderV1 =
  | Readonly<{
      readonly status: "ready";
      readonly index: CollisionIndex;
      /** Revision of the frozen solid set (the versioned index identity). */
      readonly revision: string;
      readonly isCurrent?: () => boolean;
    }>
  | Readonly<{
      readonly status: "unavailable";
      readonly revision: string;
      readonly reason: string;
    }>;

/**
 * Host-injected source for the public `support` surface (RUN-03 W3-B).
 *
 * The host owns the frozen world: it hands over the compiled support region
 * set (the SDK's own region compiler over the frozen snapshot) or an explicit
 * failure. The metre conversion lives in the SDK's surface adapter, so the
 * host never re-implements geometry.
 *
 * `unavailable` is the fail-closed branch: the frozen world could not be
 * compiled (budget overflow, invalid input, or a revision that does not
 * belong to the frozen world). The SDK then answers every query with
 * `unresolved` — never with an empty region list (SPEC §5.1 rule 6,
 * I3-05).
 */
export type SupportProviderV1 =
  | Readonly<{
      readonly status: "ready";
      readonly compiled: SupportSurfaceCompileV1;
      /** Revision of the compiled support surface. */
      readonly revision: string;
      /**
       * Lease currency of the frozen world behind the compiled surface.
       * The host revokes it when the scene lease ends; the trusted kernel
       * face reads it so a kernel can tell a live surface from a stale one
       * (same discipline as the kernel collision provider, RUN-03 W3-A).
       * Omit it only for hosts with no scene lease.
       */
      readonly isCurrent?: () => boolean;
    }>
  | Readonly<{
      readonly status: "unavailable";
      readonly revision: string;
      readonly reason: SupportCompileReasonV1;
    }>;

/**
 * Host-owned camera port (RUN-02 W-D, SPEC §5.2 / D-5).
 *
 * The City adapter owns the chase camera kernel; the SDK never links the
 * camera runtime. The port is the injection point: the SDK forwards control
 * requests behind the `camera.control` permission gate, the host performs
 * the work, and the host takes the camera back when the run ends.
 *
 * `release()` must be idempotent: the host calls it once more when the run
 * ends, so a port may be released after the game already gave it back.
 *
 * `setTactical` (RUN-04 W4-P2/D4-04) is the board-game view: a fixed look-at
 * over a centre with a visibility radius, no pan/zoom/rotate. It is a
 * separate method, never a `follow` mode — the chase port rejects modes it
 * does not implement, and a tactical view is not a chase. The view is in
 * **metres** (the public boundary unit); the port converts to its scene
 * space. A later `follow()` takes the camera back from the tactical view.
 */
export type CameraPortV1 = Readonly<{
  follow(entityId: string, options: Readonly<CameraFollowOptionsV1>): void;
  release(): void;
  lookAt(target: Readonly<CameraLookAtTargetV1>): void;
  setTactical(view: Readonly<{
    /** 场景中心(米)。 */
    centerMeters: Vec3V1;
    /** 可视半径(米):宿主据此摆放相机距离与视锥,保证整块战场可见。 */
    radiusMeters: number;
    /** 俯角(弧度,可选):0 = 水平看向中心;缺省由宿主选择俯视角度。 */
    pitchRadians?: number;
  }>): void;
}>;

/**
 * Host-owned monotonic run clock (RUN-02 W-F, SPEC §5.3 / D-4).
 *
 * `elapsedMs()` returns the milliseconds elapsed since the run started. It
 * never goes backwards, it advances with the **real wall interval** (a slow
 * frame advances it once, not once per fixed step) and it keeps advancing
 * while the run is paused or the window is suspended.
 */
export type RunClockV1 = Readonly<{
  elapsedMs(): number;
}>;

export type CodeGameHostOptionsV1 = Readonly<{
  manifest: CodeGameManifestV1;
  world: WorldSourceV1;
  seed: number;
  runId?: string;
  fixedDtSeconds?: number;
  /** Diagnostics clock only. Defaults to 0 so headless runs are deterministic
   * even if someone forgets to inject one. */
  nowMs?: () => number;
  render?: RenderPortV1;
  hudByteLimit?: number;
  /** Frozen static solid set behind the public `physics` surface. Omit it
   * when the host has no collision set at all: `context.physics` is then
   * absent and the game must feature-detect it. */
  physics?: PhysicsProviderV1;
  /** Trusted layout-unit kernel face over the SAME frozen index (RUN-03
   * W3-A, D3-12 route B). Omit it when the host serves no kernel face:
   * `context.kernelCollision` is then absent and the game must
   * feature-detect it. */
  kernelCollision?: KernelCollisionProviderV1;
  /** Frozen support surface behind the public `support` face. Omit it and
   * `context.support` is absent: the game must feature-detect it and fail
   * closed (RUN-03 W3-B). */
  support?: SupportProviderV1;
  /** Additional Host authorization for every invocation on a delegated capability. */
  authorizePermission?: (
    permission: GamePermissionV1,
    surface?: string,
    navigationMode?: "surface" | "volume",
  ) => void;
  /** Host-owned camera port behind the public `camera` surface. Omit it and
   * `context.camera` is absent: the game must feature-detect it, never read
   * the absence as "this game has no camera". */
  camera?: CameraPortV1;
  /** Host-owned semantic action map (RUN-02 W-F). Defaults to
   * `DEFAULT_SEMANTIC_ACTION_MAP_V1`; the host may configure its own. */
  actionMap?: SemanticActionMapV1;
  /** Host-owned monotonic run clock. When omitted the SDK derives the run
   * clock from the injected wall clock (`nowMs`), run-relative and monotonic;
   * with neither injected, headless runs report 0 and stay deterministic. */
  runClock?: RunClockV1;
}>;

export type GameTelemetryV1 = Readonly<{
  runId: string;
  status: CodeGameHostStatusV1;
  disposed: boolean;
  tick: number;
  outcome: GameOutcomeV1 | null;
  reason: string | null;
  entities: number;
  hud: Readonly<Record<string, unknown>> | null;
  /** 当前声明的 HUD 动作表(RUN-04 W4-P3/D4-06);未声明为空表。宿主渲染层
   * 据此绘制按钮,点击经 `ui.action` 事件回投。 */
  actions: readonly UiActionV1[];
  counters: Readonly<{
    spawns: number;
    destroys: number;
    fixedUpdates: number;
    hudUpdates: number;
    audioPlays: number;
    events: number;
    errors: number;
  }>;
  diagnostics: number;
}>;
