/**
 * 引擎中立的 game scene 契约（PR-03 §10 引擎反向依赖剪断）。
 *
 * 这里是宿主（CityEngine）与游戏模式（game/、remote/）之间的单一 seam：
 * 场景租约 port、场景快照 DTO、返回视角与相机安全类型，以及 HostGameScenePort
 * 租约机器（SPEC §6.1：实现侧归引擎）。本模块只允许依赖 engine 自身
 * （surface 捕获 DTO、three 类型），禁止依赖 `../game/*`——game 侧经
 * `game/runtime/*` 与 `game/types` 的 re-export shim 保持既有导入兼容。
 * 将来 GameScenePortV2（§6.1 SDK 契约）落 SDK 后，纯类型从这里平移。
 */
import type * as THREE from "three";
import type { SurfaceRegionsBuild } from "./surface/surfaceRegions";
import type { ReadyCitySurfaceCapture } from "./surface/citySurfacePort";
import type { ReadyCityStaticWorldCapture } from "./surface/cityStaticWorldPort";

/** 场景租约的游戏入口选择（宿主据此决定捕获哪类世界）。 */
export type GameSelection =
  | Readonly<{ vehicle: "plane"; activity: "practice" | "race" }>
  | Readonly<{ vehicle: "car"; activity: "free" }>
  /** Code Game（Agent 写的 TS 游戏）。静态世界 + 场景独占 + 相机；manifest 声明
   *  `navigation.surface` 时携带路面捕获（RUN-03 W3-C，C3-11 同一次捕获）。 */
  | Readonly<{ vehicle: "game"; activity: "code"; supportSurface?: boolean }>;
export type CameraPose = Readonly<{
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  up: readonly [number, number, number];
  fov: number;
}>;
export interface RuntimeSceneLease {
  readonly revision: string;
  isCurrent(): boolean;
  setFrameHook(callback: ((dt: number) => void) | null): void;
  release(): void;
}
export interface GameSceneLease<Snapshot, VisualObject> extends RuntimeSceneLease {
  readonly token: symbol;
  readonly hostEpoch: number;
  readonly selection: GameSelection;
  readonly runId: number;
  readonly snapshot: Snapshot;
  attach(objects: readonly VisualObject[]): void;
  detach(objects: readonly VisualObject[]): void;
  setCamera(pose: CameraPose): void;
  setAmbientCarsVisible(visible: boolean): void;
  /** Token-checked and idempotent; restores ReturnState and releases the static pin. */
  release(): void;
}
export interface GameScenePort<Snapshot, VisualObject> {
  acquire(selection: GameSelection, runId: number, signal: AbortSignal): Promise<GameSceneLease<Snapshot, VisualObject>>;
  acquireResult(selection: GameSelection, runId: number, signal: AbortSignal): Promise<GameSceneAcquisition<Snapshot, VisualObject>>;
}
export type GameSceneAcquisition<Snapshot, VisualObject> =
  | Readonly<{ status: "ready"; lease: GameSceneLease<Snapshot, VisualObject> }>
  | Readonly<{ status: "busy" | "cancelled" | "unavailable"; reason: string }>;
export interface VehicleAdapter<Input = unknown> {
  readonly revision: string;
  isCurrent(): boolean;
  prepare(signal: AbortSignal): void | Promise<void>;
  /** false ends this frame's catch-up at an activity boundary (e.g. countdown). */
  fixedStep(input: Readonly<Input>, dt: number): void | boolean;
  present(alpha: number, frameSeconds: number): void;
  settle(): void;
  reset(): void;
  dispose(): void;
}

/** One reservation carries a road-neutral static world plus roads only when requested. */
export type GameSceneSnapshot = Readonly<{
  staticWorld: ReadyCityStaticWorldCapture;
  drivingWorld?: ReadyCitySurfaceCapture;
}>;

/** 引擎侧相机快照（§8 ReturnState 的相机部分；与 photoView 分开，不共用生命周期）。 */
export type ReturnCameraView = {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  fov: number;
  /** OrbitControls 在进入前被游戏改动的参数，退出时归还。 */
  controls: {
    minDistance: number;
    maxDistance: number;
    enablePan: boolean;
    zoomToCursor: boolean;
    orbitLockedId: string | null;
  };
};

/** PR-07（迁移 SPEC §6.1/§6.2 首片）：追逐相机净空契约单源下沉 @oh-agent/city-game-sdk/surface；
 * 宿主与游戏包从 SDK 取同一份类型，这里 re-export 保持引擎内既有导入兼容。 */
import type { CameraClearanceResult, CameraClearanceQuery, ChaseCameraSafety } from "@oh-agent/city-game-sdk/surface";
export type { CameraClearanceResult, CameraClearanceQuery, ChaseCameraSafety };

export type CapturedStaticScene<Snapshot> = Readonly<{
  revision: string;
  snapshot: Snapshot;
  isCurrent(): boolean;
  verifyCurrent?(): boolean;
  release(): void;
}>;
export type HostCaptureResult<Snapshot> =
  | Readonly<{ status: "ready"; capture: CapturedStaticScene<Snapshot> }>
  | Readonly<{ status: "cancelled" | "unavailable"; reason?: string }>;
export type HostAvailability = true | false | Readonly<{ status: "busy" | "unavailable"; reason: string }>;
export type HostReturnState = unknown;

/** 一次游戏侧指针拾取的命中(RUN-04 W4-P1,D4-05 投递为准)。世界坐标由
 *  引擎转换为**米**(公共边界单位);kind 与 SDK 的 PickResultV1 对齐。 */
export type GamePickHitV1 = Readonly<{
  entityId?: string;
  worldPosition: readonly [number, number, number];
  surfaceId?: string;
  kind: "entity" | "ground" | "obstacle";
}>;

export type HostGameScenePortOptions<Snapshot, VisualObject> = Readonly<{
  epoch(): number;
  isAlive(): boolean;
  canAcquire(selection: GameSelection): HostAvailability;
  capture(selection: GameSelection, signal: AbortSignal): Promise<HostCaptureResult<Snapshot>>;
  captureReturnState(): HostReturnState;
  takeOwnership(token: symbol): boolean;
  restoreReturnState(token: symbol, state: HostReturnState): void;
  setFrameHook(token: symbol, hook: ((dt: number) => void) | null): void;
  /** 注册游戏侧拾取出口(RUN-04 W4-P1):引擎在指针释放且射线命中场景时把
   *  命中交给 sink;null = 清除。同一时刻只有一个 sink(游戏独占指针)。 */
  setPickSink(token: symbol, sink: ((hit: GamePickHitV1) => void) | null): void;
  attach(token: symbol, objects: readonly VisualObject[]): void;
  detach(token: symbol, objects: readonly VisualObject[]): void;
  setCamera(token: symbol, pose: CameraPose): void;
  setAmbientCarsVisible(token: symbol, visible: boolean): void;
  onReleased?(token: symbol): void;
  /** 场景捕获看门狗（桌面准备卡死防护）：capture 超过该时限仍未就绪时，
   *  acquireResult 以 unavailable/capture-timeout 显式失败而不是让 preparing
   *  永久停留。缺省 60s；测试可注入小值。迟到的 capture 结果按已释放路径
   *  归还资源（与下方 await 后的 released 检查同一语义）。 */
  captureTimeoutMs?: number;
}>;

/** capture 看门狗竞速结果：settled = capture 本体落定（含被拒绝转 unavailable），
 *  timeout = 看门狗先到（capture 仍在途，continuation 按已释放路径归还资源）。 */
type CaptureRaceOutcome<Snapshot> =
  | { kind: "settled"; value: HostCaptureResult<Snapshot> }
  | { kind: "timeout" };

type Active<Snapshot, VisualObject> = {
  token: symbol; epoch: number; selection: GameSelection; runId: number;  returned: HostReturnState; capture: CapturedStaticScene<Snapshot> | null;
  released: boolean; tookOwnership: boolean; attached: Set<VisualObject>;
};

/** A synchronous exclusive reservation around an asynchronous static-world capture. */
export class HostGameScenePort<Snapshot, VisualObject> implements GameScenePort<Snapshot, VisualObject> {
  private active: Active<Snapshot, VisualObject> | null = null;
  constructor(private readonly host: HostGameScenePortOptions<Snapshot, VisualObject>) {}
  /** 见 HostGameScenePortOptions.captureTimeoutMs。getter 以避开参数属性与字段
   *  初始化器的赋值顺序问题。 */
  private get captureTimeoutMs(): number { return this.host.captureTimeoutMs ?? 60_000; }

  async acquire(selection: GameSelection, runId: number, signal: AbortSignal): Promise<GameSceneLease<Snapshot, VisualObject>> {
    const result = await this.acquireResult(selection, runId, signal);
    if (result.status === "ready") return result.lease;
    throw new Error(result.reason);
  }

  async acquireResult(selection: GameSelection, runId: number, signal: AbortSignal): Promise<GameSceneAcquisition<Snapshot, VisualObject>> {
    if (signal.aborted) return Object.freeze({ status: "cancelled", reason: "cancelled" });
    try { if (!this.host.isAlive()) return Object.freeze({ status: "unavailable", reason: "host-disposed" }); }
    catch { return Object.freeze({ status: "unavailable", reason: "host-unavailable" }); }
    if (this.active) return Object.freeze({ status: "busy", reason: "scene-already-leased" });
    let availability: HostAvailability;
    try { availability = this.host.canAcquire(selection); }
    catch { return Object.freeze({ status: "unavailable", reason: "host-availability-failed" }); }
    if (availability !== true) return Object.freeze(typeof availability === "object" ? availability : { status: "busy", reason: "host-busy" });
    let returned: HostReturnState, epoch: number;
    try { returned = this.host.captureReturnState(); epoch = this.host.epoch(); }
    catch { return Object.freeze({ status: "unavailable", reason: "host-state-unavailable" }); }
    const token = Symbol(`game-scene-${runId}`);
    const state: Active<Snapshot, VisualObject> = { token, epoch, selection, runId, returned, capture: null, released: false, tookOwnership: false, attached: new Set<VisualObject>() };
    this.active = state; // Reserve before the first await; preparing is exclusive too.
    if (signal.aborted) { this.releaseState(state); return Object.freeze({ status: "cancelled", reason: "cancelled" }); }
    const abort = () => this.releaseState(state);
    signal.addEventListener("abort", abort, { once: true });
    try {
      // 捕获看门狗：capture 永不就绪（桌面卡死的观测形态）时显式失败，preparing
      // 不再无限停留。迟到的 settled 结果在 continuation 里按已释放路径归还资源。
      //（不用 as const：--experimental-transform-types 的纯类型擦除对泛型实参内的
      // as const 擦除不干净，会留下语法残留；具名类型 + 返回注解是安全的写法。）
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const outcome: CaptureRaceOutcome<Snapshot> = await Promise.race([
        this.host.capture(selection, signal).then(
          (value): CaptureRaceOutcome<Snapshot> => {
            if (state.released && value.status === "ready") {
              value.capture.release();
              // The continuation owns this late capture. Do not hand it to the
              // awaiting branch as ready, which would release the same pin again.
              return { kind: "settled", value: { status: "cancelled", reason: "cancelled" } };
            }
            return { kind: "settled", value };
          },
          (error): CaptureRaceOutcome<Snapshot> => {
            return { kind: "settled", value: { status: "unavailable", reason: boundedReason(error) } };
          },
        ),
        new Promise<CaptureRaceOutcome<Snapshot>>((resolve) => {
          watchdog = setTimeout(() => resolve({ kind: "timeout" }), this.captureTimeoutMs);
        }),
      ]).finally(() => { if (watchdog !== undefined) clearTimeout(watchdog); });
      if (outcome.kind === "timeout") {
        this.releaseState(state);
        return Object.freeze({ status: "unavailable", reason: "capture-timeout" });
      }
      const captured = outcome.value;
      if (captured.status !== "ready") {
        this.releaseState(state);
        return Object.freeze({ status: captured.status, reason: boundedReason(captured.reason ?? captured.status) });
      }
      const capture = captured.capture;
      if (state.released) { capture.release(); return Object.freeze({ status: "cancelled", reason: "cancelled" }); }
      state.capture = capture;
      this.assertCurrent(state, signal);
      if (!capture.isCurrent() || (capture.verifyCurrent && !capture.verifyCurrent())) throw new Error("stale-game-world");
      if (!this.host.takeOwnership(token)) throw new Error("host-ownership-refused");
      state.tookOwnership = true;
      this.assertCurrent(state, signal);
      return Object.freeze({ status: "ready", lease: this.makeLease(state, capture) });
    } catch (error) {
      this.releaseState(state);
      return Object.freeze({ status: signal.aborted ? "cancelled" : "unavailable", reason: boundedReason(error) });
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  invalidate(): void { const state = this.active; if (state) this.releaseState(state); }
  private current(state: Active<Snapshot, VisualObject>): boolean {
    return !state.released && this.active === state && this.host.isAlive() && this.host.epoch() === state.epoch &&
      !!state.capture?.isCurrent();
  }
  private assertCurrent(state: Active<Snapshot, VisualObject>, signal: AbortSignal): void {
    if (signal.aborted) throw new Error("cancelled");
    if (this.active !== state || state.released) throw new Error("stale-game-scene");
    if (!this.host.isAlive()) throw new Error("host-disposed");
    if (this.host.epoch() !== state.epoch) throw new Error("stale-game-world");
  }
  private makeLease(state: Active<Snapshot, VisualObject>, capture: CapturedStaticScene<Snapshot>): GameSceneLease<Snapshot, VisualObject> {
    const host = this.host;
    const isCurrent = () => this.current(state);
    const requireCurrent = () => { if (!isCurrent()) throw new Error("stale-game-scene"); };
    return Object.freeze({
      token: state.token, hostEpoch: state.epoch, selection: state.selection, runId: state.runId,
      revision: capture.revision, snapshot: capture.snapshot, isCurrent,
      setFrameHook: (hook: ((dt: number) => void) | null) => {
        if (hook === null) { if (this.active === state && !state.released) host.setFrameHook(state.token, null); return; }
        requireCurrent(); host.setFrameHook(state.token, (dt) => { if (isCurrent()) hook(dt); });
      },
      setPickSink: (sink: ((hit: GamePickHitV1) => void) | null) => {
        if (sink === null) { if (this.active === state && !state.released) host.setPickSink(state.token, null); return; }
        requireCurrent(); host.setPickSink(state.token, (hit) => { if (isCurrent()) sink(hit); });
      },
      attach: (objects: readonly VisualObject[]) => {
        requireCurrent();
        objects.forEach((object) => state.attached.add(object));
        try { host.attach(state.token, objects); }
        catch (error) {
          // A host callback may partially attach before throwing. Clean only this
          // lease's objects, and retain their ownership record if cleanup fails
          // so terminal release can retry the detach.
          if (this.active === state && !state.released) {
            try {
              host.detach(state.token, objects);
              objects.forEach((object) => state.attached.delete(object));
            } catch { /* preserve attach failure; release retries */ }
          }
          throw error;
        }
      },
      detach: (objects: readonly VisualObject[]) => {
        // Old leases may only remove objects they attached, and after release they are no-ops.
        if (this.active === state && !state.released) {
          const owned = objects.filter((object) => state.attached.has(object));
          if (owned.length) host.detach(state.token, owned);
          owned.forEach((object) => state.attached.delete(object));
        }
      },
      setCamera: (pose: CameraPose) => { requireCurrent(); validatePose(pose); host.setCamera(state.token, pose); },
      setAmbientCarsVisible: (visible: boolean) => { requireCurrent(); host.setAmbientCarsVisible(state.token, visible); },
      release: () => this.releaseState(state),
    });
  }
  private releaseState(state: Active<Snapshot, VisualObject>): void {
    if (state.released) return;
    state.released = true;
    const ownsSlot = this.active === state;
    if (ownsSlot) this.active = null;
    if (ownsSlot) {
      try { this.host.setFrameHook(state.token, null); } catch { /* continue cleanup */ }
      try { this.host.setPickSink(state.token, null); } catch { /* continue cleanup */ }
      if (state.attached.size) { try { this.host.detach(state.token, [...state.attached]); } catch { /* continue cleanup */ } state.attached.clear(); }
      try { this.host.onReleased?.(state.token); } catch { /* continue cleanup */ }
      if (state.tookOwnership) { try { this.host.restoreReturnState(state.token, state.returned); } catch { /* continue cleanup */ } }
    }
    try { state.capture?.release(); } catch { /* continue cleanup */ }
  }
}

function boundedReason(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "capture-failed";
  return raw.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 120) || "capture-failed";
}

function validatePose(pose: CameraPose): void {
  if (![...pose.position, ...pose.target, ...pose.up, pose.fov].every(Number.isFinite) || pose.fov <= 0 || pose.fov >= 180) {
    throw new Error("invalid-camera-pose");
  }
  const direction = pose.target.map((value, index) => value - pose.position[index]);
  const upLength = Math.hypot(...pose.up), directionLength = Math.hypot(...direction);
  if (upLength < 1e-8 || directionLength < 1e-8) throw new Error("invalid-camera-pose");
  const cross = [pose.up[1] * direction[2] - pose.up[2] * direction[1],
    pose.up[2] * direction[0] - pose.up[0] * direction[2], pose.up[0] * direction[1] - pose.up[1] * direction[0]];
  if (Math.hypot(...cross) <= upLength * directionLength * 1e-8) throw new Error("invalid-camera-pose");
}

/** ── §6.1 相机策略 port：引擎只认接口，CarCamera/FlightCameraControls 等实现
 *  由游戏侧经 CityEngineOptions.drivingCamera 注入（引擎不 import 相机实现）。── */

/** 引擎投给追逐相机的每帧目标（引擎负责 token 授权、dt 夹取与位姿读回）。 */
export type DrivingChaseTarget = Readonly<{
  x: number; y: number; z: number; heading: number; speed: number;
  /** 载具极速：距离随 speed/maxSpeed 拉远。 */
  maxSpeed: number;
  /** 净空扫掠起点抬升（y 传支撑面高度时必须传半高，否则包络与车下实体重叠假报）。 */
  sweepLift: number;
}>;
export interface DrivingChaseCamera {
  reset(target: DrivingChaseTarget): void;
  update(dt: number, target: DrivingChaseTarget, queries: {
    terrain: (x: number, z: number) => number;
    cameraSweep: CameraClearanceQuery;
  }): ChaseCameraSafety;
  dispose(): void;
}
/** 画布环绕/缩放输入（拖动 = 环绕、滚轮 = 缩放、双击 = 复位）。 */
export interface DrivingChaseControls {
  attach(): void;
  detach(): void;
}
export type DrivingCameraFactoryContext = Readonly<{
  /** 引擎相机的克隆：追逐相机驱动它，引擎每帧读回位姿写入场景租约。 */
  scratch: THREE.PerspectiveCamera;
  reducedMotion: boolean;
  /** 非 DOM 画布（headless/worker）为 null：注入实现此时不得挂输入监听。 */
  canvas: HTMLElement | null;
  /** 当前是否接受视角输入（场景租约活着且未暂停）。 */
  isActive: () => boolean;
}>;
export type DrivingCameraInjection = Readonly<{
  /** 载具尺度参数：极速（target.maxSpeed）与半高（target.sweepLift）。 */
  tuning: Readonly<{ maxSpeed: number; sweepLift: number }>;
  /** 惰性构造：引擎只在驾驶首帧调用一次；null = 该宿主不提供追逐相机。 */
  create(context: DrivingCameraFactoryContext): { camera: DrivingChaseCamera; controls: DrivingChaseControls | null } | null;
}>;

/** ── 地面接触检查的载具支撑探针（inspectGroundContact；支撑语义归游戏注入）── */
export type GroundSupportInput = Readonly<{ x: number; z: number; heading: number; y?: number }>;
export type GroundSupportResult =
  | Readonly<{ ok: true; layerId: string; y: number; pitch: number; roll: number;
      /** front-left, front-right, rear-left, rear-right。 */
      wheels: readonly [number, number, number, number];
      normal: Readonly<{ x: number; y: number; z: number }> }>
  | Readonly<{ ok: false; reason: string; detail: string }>;
export type GroundSupportProbe = (
  regions: SurfaceRegionsBuild, input: GroundSupportInput, regionId: string) => GroundSupportResult;

/** ── 停靠载具造型 port：造型归游戏（CarVisuals/FlightVisuals），引擎只摆位、
 *  登记可拾取名字与阴影开关。机甲停靠用 app render 模型（parkedMechaSquad），不走此口。── */
export interface ParkedVehiclePort {
  /** 地标停车场的可开走汽车（城区配色，车头朝局部 +z）。 */
  car(districtId: string, color: string, disposables: Array<{ dispose: () => void }>): THREE.Group;
  /** 机坪上的可开走飞机；diagonal = 城区对角线（与飞行游戏同一份尺度）。 */
  plane(diagonal: number, disposables: Array<{ dispose: () => void }>): THREE.Group;
}

/** ── N5 开车模式解析街灯通道 port（PR-08 streetLights 随包）：引擎把材质 shader 注入
 *  面收敛为接口——蝙蝠翼光度学形状、钠灯 warm-up 曲线、GLSL 求值块、最近灯选取与贴纸
 *  交叉淡化全部由注入实现供给（车灯语义随 driving 游戏包）；引擎消费方
 *  （roadSurfaceSystem/terrainSystem/nightLighting/cityParts）只调接口，宿主经
 *  CityEngineOptions.streetLights 注入。注入方向只能是 宿主→包→接口回填：引擎不 import
 *  games、注入实现不 import apps。── */

/** 引擎灯位纯函数表（nightLighting 的 StreetLampPlan）交给通道的结构子集；
 *  实现侧不 import 引擎类型，结构等价由宿主装配处的 port 标注校验。 */
export type StreetLampFeed = Readonly<{
  x: number; z: number;
  /** 灯头光学中心。 */
  hx: number; hy: number; hz: number;
  /** 路面法向（发射轴朝 −n 下倾）。 */
  nx: number; nz: number;
  /** warm-up 确定性哈希种子。 */
  seed: number;
  /** 道路等级（lampTier）。 */
  tier: number;
}>;

/** N4 预算锚点（LIGHT_BUDGET.street 单源，随 update 注入）：解析光的 cd 标定锚是被它
 *  在交叉带里替换掉的贴纸光斑——强度数值留引擎，注入实现不得自备，避免漂移。 */
export type StreetLampBudgetFeed = Readonly<{
  analyticCd: number;
  warmStrike: readonly [number, number, number];
  warmWorking: readonly [number, number, number];
  warmthFloor: number;
}>;

export interface DrivingStreetLightChannel {
  /** 受光材质（Lambert/Standard 通用）共享 uniforms：onBeforeCompile 里合并进 shader.uniforms
   *  （同一对象引用，更新一处全体可见）。 */
  litUniforms(): Record<string, { value: unknown }>;
  /** fragment <common> 注入的 GLSL：声明 + 求值函数。 */
  readonly litDeclarations: string;
  /** fragment <lights_fragment_end> 注入的求值块（worldPos/worldNormal = 材质自己的世界 varying 名）。 */
  litFragmentAdd(worldPos: string, worldNormal: string): string;
  /** 贴纸光斑交叉淡化 uniforms（nightLighting 的 pools 材质）。 */
  poolFadeUniforms(): Record<string, { value: unknown }>;
  /** 交叉淡化带（米）：解析光淡出、贴纸光斑淡入。 */
  readonly poolFadeBand: Readonly<{ near: number; far: number }>;
  /** 每帧（仅开车相机）：取相机最近灯写入共享 uniform；night ∈ [0,1]，budget 为 N4 锚点。 */
  update(lamps: readonly StreetLampFeed[], camX: number, camZ: number, night: number, budget: StreetLampBudgetFeed): void;
  /** 退出开车模式（或白天）：清零解析灯、放开贴纸光斑。 */
  clear(): void;
}
