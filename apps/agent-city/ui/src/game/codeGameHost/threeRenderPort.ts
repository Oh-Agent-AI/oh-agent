import * as THREE from "three";
import type { CameraFollowOptionsV1, CameraLookAtTargetV1, EntitySnapshotV1, Vec3V1 } from "@oh-agent/city-game-sdk";
import type { CameraPortV1, RenderPortV1 } from "@oh-agent/city-game-sdk/host";
import type { CameraClearanceQuery } from "@oh-agent/city-game-sdk/surface";
import { m } from "@oh-agent/city-sdk/scale";
import type { CodeGameAssetV1 } from "@oh-agent/city-game-sdk/protocol";
import { GameSdkError } from "@oh-agent/city-game-sdk/protocol";
import { VehicleChaseCamera, type ChaseCameraConfig, type ChaseTarget } from "../VehicleChaseCamera";
import type {
  CodeGameRenderV1,
  CodeGameSceneLeaseV1,
} from "./codeGameSession";

/**
 * P0 visual ownership for code games. One group is attached to the City scene
 * through the scene lease; every run-owned entity becomes an object inside it.
 *
 * Assets are preloaded once, before the run starts: `spawn()` is synchronous by
 * contract, so a GLB fetch inside it would either block a frame or force the
 * host to expose an async entity API. The loader is injectable so the unit test
 * does not need a browser fetch and the City can later reuse an asset cache.
 *
 * Clones share the template's geometry/material. Disposing per clone would
 * corrupt every other entity built from the same GLB; resources are released
 * once, when the whole render is disposed.
 */

export type CodeGameAssetLoaderV1 = (url: string) => Promise<THREE.Object3D>;

/** Chase defaults of the SDK camera port (metres / degrees). */
const DEFAULT_DISTANCE_METERS = 20;
const DEFAULT_HEIGHT_METERS = 14;
/** Base field of view (deg). The port has no speed signal, so it never widens. */
const CAMERA_FOV_BASE = 55;
/** FOV smoothing rate (1/s). */
const CAMERA_FOV_DAMPING = 3;
/** Ground clamp margin (metres). */
const CAMERA_GROUND_MARGIN_METERS = 2;
/**
 * The kernel's own plane defaults (1/s): position 4.2, look 10. A follow
 * request without a damping factor keeps them; `damping: 0` snaps.
 */
const KERNEL_POSITION_DAMPING = 4.2;
const KERNEL_LOOK_DAMPING = 10;
/** "Snap" damping: 1 - exp(-1000 * dt) is 1 for any frame length. */
const SNAP_DAMPING = 1000;
/**
 * Near plane of the shadow chase camera (layout units). 0.15 is the value
 * `CityEngine.takeOwnership` installs when a game takes the City camera, so
 * the certified clearance envelope matches the real lens.
 */
const DEFAULT_CAMERA_NEAR = 0.15;
/** Aspect ratio of the shadow chase camera (only feeds the near-plane envelope). */
const DEFAULT_CAMERA_ASPECT = 16 / 9;
/** Far plane of the shadow camera; the kernel never reads it. */
const SHADOW_CAMERA_FAR = 10_000;
/** Longest frame step the camera accepts (seconds). */
const MAX_FRAME_DT_SECONDS = 0.1;
/**
 * Consecutive kernel "held" frames tolerated before the port degrades this
 * follow request to uncertified driving (RUN-02 真机回归 2026-12-11). The
 * kernel holds its last certified pose whenever the clearance sweep cannot
 * answer — that is fail-closed and right for a transient occlusion (the
 * kernel's own docs expect 1–2 frame self-healing). But when the sweep
 * cannot certify anything for the whole session — as observed in the formal
 * City Game run window, where the camera froze on its anchor for minutes
 * while the plane flew on — a held pose stops being a safety answer and
 * becomes a dead camera. Past this budget the port stops claiming
 * certification and drives the kernel without the sweep, exactly like the
 * no-query preview path (uncertified motion, never a false "clear"). A new
 * follow() re-arms certified sweeping; an explicit
 * `collisionAvoidance: true` never degrades — its hold is the requested
 * loud capability gap, not a silent one.
 */
export const MAX_CAMERA_SWEEP_HOLDS = 90;
/** 战术俯视的最大水平后撤系数(高度 × 该值):俯角很小时防止相机飘得太远。 */
const MAX_TACTICAL_TAN = 6;

export type ThreeCodeGameRenderOptionsV1 = Readonly<{
  assets: readonly CodeGameAssetV1[];
  /** Absolute base URL; manifest asset paths are workspace-relative. */
  assetBaseUrl: string;
  /** Sealed in-memory bytes keyed by manifest asset id; when supplied, no URL fallback is allowed. */
  assetBytes?: Readonly<Record<string, Uint8Array>>;
  /** Test seam. Defaults to GLTFLoader over `assetBaseUrl`. */
  loadModel?: CodeGameAssetLoaderV1;
  /**
   * Near plane of the shadow chase camera (layout units). Defaults to 0.15 —
   * the value `CityEngine.takeOwnership` installs when a game takes the City
   * camera, so the certified clearance envelope matches the real lens.
   */
  cameraNear?: number;
  /**
   * Aspect ratio of the shadow chase camera. Defaults to 16/9; it only feeds
   * the near-plane envelope the kernel sweeps against the collision index.
   */
  cameraAspect?: number;
  /**
   * Ground height probe (layout units) used by the kernel's ground clamp.
   * Omitted → no ground protection beyond the kernel's own margin.
   */
  terrainHeight?: (x: number, z: number) => number;
  /**
   * Test seam: monotonic clock in **milliseconds** for the chase dt.
   * Defaults to `performance.now()`; the port never reads the wall clock
   * otherwise.
   */
  nowMs?: () => number;
}>;

/** One follow request, in the units the SDK speaks. */
type CameraControl = Readonly<{
  entityId: string;
  distanceMeters: number;
  heightMeters: number;
  /** undefined → kernel default; 0 → snap; otherwise a 0..1 damping factor. */
  damping: number | undefined;
  /** undefined → use the injected clearance query when there is one; true → require one; false → never sweep. */
  collisionAvoidance: boolean | undefined;
}>;

/**
 * A look-at override installed by `camera.lookAt`. It only redirects the
 * aim; it never takes the follow target away.
 */
type LookOverride =
  | Readonly<{ kind: "entity"; entityId: string; offset: THREE.Vector3 }>
  | Readonly<{ kind: "point"; point: THREE.Vector3 }>;

export async function createThreeCodeGameRender(
  lease: CodeGameSceneLeaseV1<THREE.Object3D>,
  options: ThreeCodeGameRenderOptionsV1,
): Promise<CodeGameRenderV1<THREE.Object3D>> {
  const loader = options.loadModel ?? loadGlb;
  const templates = new Map<string, THREE.Object3D>();
  const models = options.assets.filter((asset) => asset.type === "model/glb");
  await Promise.all(
    models.map(async (asset) => {
      const url = new URL(asset.path, options.assetBaseUrl).href;
      try {
        const bytes = options.assetBytes?.[asset.id];
        if (options.assetBytes && !bytes) throw new Error("sealed asset bytes are missing");
        templates.set(asset.id, bytes ? await loadGlbBytes(bytes) : await loader(url));
      } catch (error) {
        throw new GameSdkError(
          "game_asset_invalid",
          `Failed to load "${asset.id}" from ${url}: ${error instanceof Error ? error.message : String(error)}`,
          "prepare",
        );
      }
    }),
  );

  const group = new THREE.Group();
  group.name = "code-game";
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0369a1,
    emissiveIntensity: 0.9,
    roughness: 0.5,
    metalness: 0.08,
  });
  const meshes = new Map<string, THREE.Object3D>();
  const snapshots = new Map<string, EntitySnapshotV1>();
  let focus: string | null = null;
  let disposed = false;

  lease.attach([group]);

  // --- SDK camera face (RUN-02 W-D) ---------------------------------------
  // The game asks the camera to follow a **named** entity; the host owns the
  // chase kernel. This port is a thin adapter over the shared
  // `VehicleChaseCamera` core (the same kernel the flight and driving shells
  // drive) — it never grows a second, simplified camera implementation.
  //
  // `release()` is idempotent: the SDK calls it once more when the run ends,
  // and the City restores its own view when the scene lease is released.
  // Release is **not** permanent (P1-06): a later `follow()` takes the
  // camera back.
  //
  // The kernel drives a **shadow camera** that never enters the scene: the
  // pose it produces is handed to the City through `lease.setCamera`, so the
  // City keeps owning its own camera object.

  const cameraAspect = Number.isFinite(options.cameraAspect) && (options.cameraAspect as number) > 0
    ? (options.cameraAspect as number)
    : DEFAULT_CAMERA_ASPECT;
  const cameraNear = Number.isFinite(options.cameraNear) ? (options.cameraNear as number) : DEFAULT_CAMERA_NEAR;
  const shadowCamera = new THREE.PerspectiveCamera(CAMERA_FOV_BASE, cameraAspect, cameraNear, SHADOW_CAMERA_FAR);
  shadowCamera.updateProjectionMatrix();
  const reducedMotion = typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const nowMs = options.nowMs ?? ((): number => performance.now());

  let cameraControl: CameraControl | null = null;
  let cameraReleased = false;
  let lastPose: { position: readonly [number, number, number]; fov: number } | null = null;
  /** Certified clearance sweep injected by the host (same index the physics surface uses). */
  let clearanceQuery: CameraClearanceQuery | null = null;
  /** The kernel instance; rebuilt per follow() because its config is fixed at construction. */
  let kernel: VehicleChaseCamera | null = null;
  /** The next drive re-anchors the kernel (certified first position for a new target). */
  let pendingReset = true;
  /** A look-at override: where the camera aims while it keeps following. */
  let lookOverride: LookOverride | null = null;
  let lastFrameMs: number | null = null;
  /** 战术俯视(RUN-04 W4-P2/D4-04):非 null 时相机锁定在该固定视图,实体更新
   *  不再驱动追尾;follow() / release() 清除。position/target 已在 setTactical
   *  里一次性发布。 */
  let tactical: { center: THREE.Vector3; radius: number; pitch: number } | null = null;
  /** Consecutive "held" frames of the current follow request (see MAX_CAMERA_SWEEP_HOLDS). */
  let sweepHolds = 0;
  /** True once this follow request stopped claiming certification (sweep dropped). */
  let sweepDegraded = false;

  const snapshotOf = (entityId: string): EntitySnapshotV1 | undefined => snapshots.get(entityId);

  /**
   * The entity heading, in the kernel's convention (forward = (cos h, 0, sin h)).
   *
   * The model's local **+X** is the forward axis, read with the *same* Euler
   * convention the renderer uses (`object.rotation.set(rx, ry, rz)` — THREE's
   * default "XYZ" order).
   *
   * A missing `transform.rotation` is an **explicit** default, never a
   * silent skip: heading = 0 (the model faces +X), which parks the camera on
   * the entity's -X side.
   */
  const headingOf = (rotation: readonly [number, number, number] | undefined): number => {
    if (!rotation) return 0;
    const forward = new THREE.Vector3(1, 0, 0).applyEuler(new THREE.Euler(rotation[0], rotation[1], rotation[2], "XYZ"));
    return Math.atan2(forward.z, forward.x);
  };

  /**
   * The chase target of one entity.
   *
   * The port cannot read the vehicle envelope (wheelbase / half height), so
   * every speed-driven term stays 0: no speed pull-back (`speedBackBoost`),
   * no speed FOV (`fovSpeedSpan`). Only the heading and the metres→layout
   * conversion feed the kernel.
   */
  const chaseTargetOf = (entity: EntitySnapshotV1): ChaseTarget => ({
    x: entity.transform.position[0],
    y: entity.transform.position[1],
    z: entity.transform.position[2],
    heading: headingOf(entity.transform.rotation),
    speed: 0,
    speedRatio: 0,
    fovSpeedRatio: 0,
  });

  /**
   * Kernel configuration for one follow request.
   *
   * The SDK options are metres; the City scene is layout units, so the
   * distance/height go through `m()`. `damping` is a 0..1 factor that maps
   * onto the kernel's exponential damping: undefined keeps the kernel's own
   * plane defaults (position 4.2 / look 10), 0 snaps (damping 1000), and any
   * other value divides those defaults by the factor. The port has no drag
   * input, so the drag damping equals the position damping.
   */
  const buildConfig = (control: CameraControl): ChaseCameraConfig => {
    const baseBack = m(control.distanceMeters);
    const baseHeight = m(control.heightMeters);
    const positionDamping = control.damping === undefined
      ? KERNEL_POSITION_DAMPING
      : control.damping === 0 ? SNAP_DAMPING : KERNEL_POSITION_DAMPING / control.damping;
    const lookDamping = control.damping === undefined
      ? KERNEL_LOOK_DAMPING
      : control.damping === 0 ? SNAP_DAMPING : KERNEL_LOOK_DAMPING / control.damping;
    return {
      positionDamping,
      dragPositionDamping: positionDamping,
      lookDamping,
      baseBack,
      baseHeight,
      speedBackBoost: 0,
      lookAhead: baseBack * 0.5,
      fovBase: CAMERA_FOV_BASE,
      fovSpeedSpan: 0,
      groundMargin: m(CAMERA_GROUND_MARGIN_METERS),
      fovDamping: CAMERA_FOV_DAMPING,
      ...(options.terrainHeight ? { terrainHeight: options.terrainHeight } : {}),
    };
  };

  /**
   * The clearance sweep for one follow request.
   *
   * - `false` → the game asked for no sweep: honour it (this is compliance,
   *   not an ignored option).
   * - `true` → a certified query is **required**; without one this is a
   *   capability gap, never a silent downgrade.
   * - `undefined` → sweep when the host injected a query, otherwise run
   *   **unauthenticated**: the kernel reports "unresolved", never a false
   *   "clear". The port does not claim certification it does not have.
   */
  const clearanceFor = (control: CameraControl): CameraClearanceQuery | undefined => {
    if (control.collisionAvoidance === false) return undefined;
    if (control.collisionAvoidance === true && !clearanceQuery) {
      throw new GameSdkError(
        "game_world_capability_missing",
        "camera.follow({ collisionAvoidance: true }) needs a certified clearance query, but the host has none.",
        "runtime",
      );
    }
    return clearanceQuery ?? undefined;
  };

  /** The current aim point of an installed look-at override (null → the kernel's own aim). */
  const resolveLookOverride = (): THREE.Vector3 | null => {
    if (!lookOverride) return null;
    if (lookOverride.kind === "point") return lookOverride.point;
    const entity = snapshotOf(lookOverride.entityId);
    if (!entity) return null;
    const base = entity.transform.position;
    return new THREE.Vector3(base[0], base[1], base[2]).add(lookOverride.offset);
  };

  /**
   * Drive the camera for one entity update and publish the pose.
   *
   * dt comes from the port's own monotonic clock and is clamped to [0, 0.1];
   * the first drive after a follow request re-anchors the kernel
   * (`reset`) so the first certified position comes from the clearance sweep
   * instead of an unchecked anchor.
   */
  const driveCamera = (entity: EntitySnapshotV1, dt: number): void => {
    if (!lease.setCamera || !kernel || !cameraControl) return;
    const target = chaseTargetOf(entity);
    if (pendingReset) {
      kernel.reset(target);
      pendingReset = false;
    }
    const sweep = clearanceFor(cameraControl);
    // Degrade (see MAX_CAMERA_SWEEP_HOLDS): after a sustained hold the sweep is
    // dropped for this follow request, so the kernel runs uncertified — the
    // same contract as a host that never injected a query. An explicit
    // `collisionAvoidance: true` never degrades: its hold is the requested
    // loud capability gap. The kernel still answers "unresolved" in degraded
    // mode, which is honest — the port simply no longer sweeps.
    const useSweep = sweep !== undefined && !sweepDegraded;
    const safety = kernel.update(dt, target, useSweep ? { cameraSweep: sweep } : undefined);
    if (useSweep) {
      if (safety === "held") {
        sweepHolds += 1;
        if (sweepHolds >= MAX_CAMERA_SWEEP_HOLDS && cameraControl.collisionAvoidance !== true) {
          sweepDegraded = true;
        }
      } else {
        sweepHolds = 0;
      }
    }
    const position = shadowCamera.position.clone();
    // A look-at override only redirects the aim; the position stays the last
    // certified pose the kernel committed.
    const override = resolveLookOverride();
    if (override) shadowCamera.lookAt(override);
    const direction = shadowCamera.getWorldDirection(new THREE.Vector3());
    const ahead = position.clone().addScaledVector(direction, 10);
    const aim = override && override.distanceTo(position) > 1e-6 ? override : ahead;
    lease.setCamera({
      position: position.toArray() as [number, number, number],
      target: aim.toArray() as [number, number, number],
      up: shadowCamera.up.toArray() as [number, number, number],
      fov: shadowCamera.fov,
    });
    lastPose = { position: position.toArray() as [number, number, number], fov: shadowCamera.fov };
  };

  /**
   * The frame step for one camera drive, from the port's monotonic clock.
   * The first drive after a follow request has no predecessor: dt = 0.
   */
  const nextDt = (): number => {
    const now = nowMs();
    const previous = lastFrameMs;
    lastFrameMs = now;
    if (previous === null) return 0;
    const seconds = (now - previous) / 1000;
    if (!Number.isFinite(seconds)) return 0;
    return Math.max(0, Math.min(MAX_FRAME_DT_SECONDS, seconds));
  };

  /**
   * Start (or replace) a follow request. Both the SDK face and the implicit
   * fallback go through here, so there is exactly one camera implementation.
   */
  const startFollow = (entityId: string, followOptions: Readonly<CameraFollowOptionsV1>): void => {
    const mode = followOptions?.mode;
    // Only "chase" (and the default) has a meaning here. The other two modes
    // are **explicitly rejected** — silently running a chase camera under an
    // "orbit"/"first-person" request would be a lie about what the game asked
    // for.
    if (mode !== undefined && mode !== "chase") {
      throw new GameSdkError(
        "game_world_capability_missing",
        `The code-game camera port does not implement follow mode "${mode}".`,
        "runtime",
      );
    }
    const control: CameraControl = {
      entityId,
      distanceMeters: followOptions?.distanceMeters ?? DEFAULT_DISTANCE_METERS,
      heightMeters: followOptions?.heightMeters ?? DEFAULT_HEIGHT_METERS,
      damping: followOptions?.damping,
      collisionAvoidance: followOptions?.collisionAvoidance,
    };
    // "true" without a certified query is a capability gap, not something to
    // downgrade silently.
    clearanceFor(control);
    // Release is not permanent: a follow request takes the camera back.
    cameraReleased = false;
    cameraControl = control;
    lookOverride = null;
    lastPose = null;
    // A new follow request takes the camera back from a tactical view (W4-P2).
    tactical = null;
    // A new follow request re-arms certified sweeping: the previous request's
    // degradation was about that request's sweep, not about the query itself.
    sweepHolds = 0;
    sweepDegraded = false;
    kernel?.dispose();
    kernel = new VehicleChaseCamera(shadowCamera, buildConfig(control), reducedMotion);
    pendingReset = true;
    lastFrameMs = null;
  };

  /** 战术俯视(W4-P2/D4-04):把相机摆到「中心 + 可视半径」的固定俯视位。
   *  视图以米表达(公共边界单位),这里换到布局单位;几何:高度 = 2×半径
   *  (俯角越大越高),水平后撤 = 高度 / tan(俯角),fov 用基础 55°——在这个
   *  距离上俯角 0.35~1.45 rad 都能把半径完整放进视锥并留出余量。一次性发布
   *  位姿;视图固定,实体更新不再驱动它(棋盘是静态的)。follow() 把相机
   *  拿回去;release() 归还宿主。 */
  const publishTactical = (): void => {
    if (!tactical || !lease.setCamera) return;
    const height = tactical.radius * 2;
    const back = Math.min(MAX_TACTICAL_TAN * height, height / Math.max(0.1, Math.tan(tactical.pitch)));
    const position = new THREE.Vector3(tactical.center.x, tactical.center.y + height, tactical.center.z + back);
    shadowCamera.position.copy(position);
    shadowCamera.up.set(0, 1, 0);
    shadowCamera.lookAt(tactical.center);
    const pose = {
      position: position.toArray() as [number, number, number],
      target: tactical.center.toArray() as [number, number, number],
      up: shadowCamera.up.toArray() as [number, number, number],
      fov: shadowCamera.fov,
    };
    lease.setCamera(pose);
    lastPose = { position: pose.position, fov: pose.fov };
  };

  const camera: CameraPortV1 = Object.freeze({
    follow(entityId: string, followOptions: Readonly<CameraFollowOptionsV1>) {
      if (disposed) return;
      startFollow(entityId, followOptions);
    },
    release() {
      if (cameraReleased) return;
      // The game gave the camera back: the host stops driving it (the implicit
      // fallback stands down as well) and restores its own view when the scene
      // lease is released.
      cameraReleased = true;
      cameraControl = null;
      lookOverride = null;
      lastPose = null;
      tactical = null;
      pendingReset = false;
      kernel?.dispose();
      kernel = null;
      lastFrameMs = null;
    },
    lookAt(target: Readonly<CameraLookAtTargetV1>) {
      if (disposed) return;
      // Released → there is no camera to aim at.
      if (cameraReleased) {
        throw new GameSdkError(
          "game_argument_invalid",
          "camera.lookAt() was called after release(); the host owns the camera again.",
          "runtime",
        );
      }
      const offset = target?.offset;
      // The offset is metres; the scene is layout units.
      const offsetVector = offset
        ? new THREE.Vector3(m(offset[0]), m(offset[1]), m(offset[2]))
        : null;
      if (target?.entityId !== undefined) {
        if (!snapshotOf(target.entityId)) {
          throw new GameSdkError(
            "game_entity_unknown",
            `Entity ${target.entityId} does not belong to this run.`,
            "runtime",
          );
        }
        lookOverride = { kind: "entity", entityId: target.entityId, offset: offsetVector ?? new THREE.Vector3() };
      } else if (offsetVector) {
        // Offset only → an **absolute** world point in metres. It is never
        // silently folded back to the origin.
        lookOverride = { kind: "point", point: offsetVector };
      } else {
        throw new GameSdkError(
          "game_argument_invalid",
          "camera.lookAt() needs an entity or an offset.",
          "runtime",
        );
      }
      // The override does not steal the follow target: the camera keeps
      // following the entity and only aims somewhere else, until the next
      // follow() or release() clears it. The position stays the last
      // certified pose.
      const aim = resolveLookOverride();
      if (aim && lastPose && lease.setCamera) {
        lease.setCamera({
          position: lastPose.position,
          target: aim.toArray() as [number, number, number],
          up: shadowCamera.up.toArray() as [number, number, number],
          fov: lastPose.fov,
        });
      }
    },
    /** 战术俯视(RUN-04 W4-P2/D4-04):固定俯视位,视图以米表达。后续的
     *  follow() 把相机拿回去;release() 归还宿主。 */
    setTactical(view: Readonly<{ centerMeters: Vec3V1; radiusMeters: number; pitchRadians?: number }>) {
      if (disposed || cameraReleased) return;
      const center = new THREE.Vector3(m(view.centerMeters[0]), m(view.centerMeters[1]), m(view.centerMeters[2]));
      const pitch = view.pitchRadians ?? 0.9;
      tactical = { center, radius: m(view.radiusMeters), pitch: Math.max(0.1, Math.min(1.45, pitch)) };
      // 战术视图取代跟随:追尾内核退场,实体更新不再驱动相机(棋盘是静态的)。
      kernel?.dispose();
      kernel = null;
      cameraControl = null;
      lookOverride = null;
      pendingReset = false;
      lastFrameMs = null;
      publishTactical();
    },
  });

  const apply = (object: THREE.Object3D, entity: EntitySnapshotV1): void => {
    const { position, rotation, scale } = entity.transform;
    object.position.set(position[0], position[1], position[2]);
    if (rotation) object.rotation.set(rotation[0], rotation[1], rotation[2]);
    if (scale) object.scale.set(scale[0], scale[1], scale[2]);
    object.name = entity.id;
  };

  const port: RenderPortV1 = {
    spawn(entity) {
      if (disposed) return;
      const template = templates.get(entity.prefabId);
      const object = template ? template.clone(true) : new THREE.Mesh(geometry, material);
      apply(object, entity);
      group.add(object);
      meshes.set(entity.id, object);
      snapshots.set(entity.id, entity);
      if (focus === null) {
        focus = entity.id;
        // Implicit fallback: the first spawned entity is followed through the
        // **same** kernel — there is no fixed-offset branch left.
        if (!cameraControl && !cameraReleased) startFollow(entity.id, {});
      }
    },
    update(entity) {
      const object = meshes.get(entity.id);
      if (!object) return;
      apply(object, entity);
      snapshots.set(entity.id, entity);
      // A released camera is not driven any more — neither by an explicit
      // follow nor by the implicit fallback.
      if (cameraReleased) return;
      // A tactical view is fixed: entity updates never drive it (the board is
      // static; W4-P2/D4-04).
      if (tactical) return;
      const control = cameraControl;
      if (!control || control.entityId !== entity.id) return;
      driveCamera(entity, nextDt());
    },
    destroy(entityId) {
      const object = meshes.get(entityId);
      if (!object) return;
      group.remove(object);
      meshes.delete(entityId);
      snapshots.delete(entityId);
      if (focus === entityId) focus = null;
      if (lookOverride?.kind === "entity" && lookOverride.entityId === entityId) lookOverride = null;
    },
  };

  return Object.freeze({
    port,
    camera,
    /**
     * The certified clearance query the chase camera sweeps against. The host
     * injects the query built over the **same** collision index the physics
     * surface uses; the camera never compiles a second index. `null` means
     * "no certified clearance" — the camera then runs unauthenticated unless
     * the game demands `collisionAvoidance: true`.
     */
    setCameraClearance(query: CameraClearanceQuery | null): void {
      clearanceQuery = query;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      kernel?.dispose();
      kernel = null;
      cameraControl = null;
      lookOverride = null;
      for (const object of meshes.values()) group.remove(object);
      meshes.clear();
      lease.detach([group]);
      group.clear();
      geometry.dispose();
      material.dispose();
      for (const template of templates.values()) disposeObject(template);
      templates.clear();
    },
  });
}

async function loadGlb(url: string): Promise<THREE.Object3D> {
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const gltf = await new GLTFLoader().loadAsync(url);
  return gltf.scene;
}

async function loadGlbBytes(bytes: Uint8Array): Promise<THREE.Object3D> {
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(bytes.slice().buffer as ArrayBuffer, "");
  return gltf.scene;
}

/** Release template-owned GPU resources exactly once. Clones share them. */
function disposeObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) for (const item of material) item.dispose();
    else material?.dispose();
  });
}
