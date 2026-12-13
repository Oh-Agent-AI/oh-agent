import type { EntityIdV1 } from "../protocol/ids";
import type { Solid } from "../surface/collisionIndex";

export type UnsubscribeV1 = () => void;
export type Vec3V1 = readonly [number, number, number];
export type GameOutcomeV1 = "success" | "failure";

/** Read-only identity of the City a run is bound to. A game never selects a
 * different City: the host freezes this at prepare() time. */
export type CitySnapshotV1 = Readonly<{
  cityId: string;
  seed: number;
  worldRevision: string;
  layoutId: string | null;
}>;

export type RouteV1 = Readonly<{
  id: string;
  /** Ordered centerline points in world metres, y-up, matching City units. */
  points: readonly Vec3V1[];
}>;

export type TerrainSampleV1 = Readonly<{
  height: number;
  normal: Vec3V1;
  walkable: boolean;
}>;

export type WorldAnchorV1 = Readonly<{
  id: string;
  kind: "spawn" | "route" | "zone" | "object";
  position: Vec3V1;
  radiusMeters?: number;
}>;

/** Closed box in world metres. Queries are bounded by construction so a game
 * cannot ask the host to scan the whole City every frame. */
export type WorldBoundsV1 = Readonly<{ min: Vec3V1; max: Vec3V1 }>;

export type WorldObjectV1 = Readonly<{
  id: string;
  kind: string;
  position: Vec3V1;
  bounds: WorldBoundsV1;
}>;

export interface WorldAPIV1 {
  city(): CitySnapshotV1;
  listRoutes(): readonly RouteV1[];
  /** Throws `game_world_object_missing` when the route is unknown — a missing
   * route is a game bug, not an empty world. */
  getRoute(routeId: string): RouteV1;
  sampleTerrain(x: number, z: number): TerrainSampleV1;
  listAnchors(): readonly WorldAnchorV1[];
  queryObjects(bounds: WorldBoundsV1): readonly WorldObjectV1[];
}

export type EntityTransformV1 = Readonly<{
  position: Vec3V1;
  rotation?: Vec3V1;
  scale?: Vec3V1;
}>;

export type EntitySnapshotV1 = Readonly<{
  id: EntityIdV1;
  prefabId: string;
  transform: EntityTransformV1;
  props: Readonly<Record<string, unknown>>;
}>;

export type EntityPatchV1 = Readonly<{
  position?: Vec3V1;
  rotation?: Vec3V1;
  scale?: Vec3V1;
  props?: Readonly<Record<string, unknown>>;
}>;

/** 追加给 `EntityAPIV1.query` 的过滤器(RUN-04 W4-P4,SPEC §5.2/§6.4)。
 * 只做范围过滤,不引入格子语义(I4-03):棋盘坐标与邻接仍是玩法层概念。
 * `withinMeters` 以**米**表达,与 physics 面同一单位边界;宿主做有界过滤,
 * 返回上限仍受 manifest `limits.maxEntities` 约束。 */
export type EntityQueryV1 = Readonly<{
  prefabId?: string;
  withinMeters?: Readonly<{ center: Vec3V1; radius: number }>;
}>;

export interface EntityAPIV1 {
  /** Creates a run-owned temporary entity. The prefab must be declared in the
   * manifest as a `model/glb` asset; budgets are enforced by the host. */
  spawn(
    prefabId: string,
    transform: EntityTransformV1,
    props?: Readonly<Record<string, unknown>>,
  ): EntityIdV1;
  update(entityId: EntityIdV1, patch: EntityPatchV1): EntitySnapshotV1;
  get(entityId: EntityIdV1): EntitySnapshotV1;
  query(filter?: EntityQueryV1): readonly EntitySnapshotV1[];
  /** Idempotent. Returns false for an unknown or already-destroyed id so a
   * cleanup loop can run twice without inventing a second failure mode. */
  destroy(entityId: EntityIdV1): boolean;
}

/** 一次指针拾取的结果(RUN-04 W4-P1,SPEC §5.2/§6.1)。宿主在指针释放时对
 * 场景做 raycast,经 `pick` 事件把结果**推**给游戏(D4-05:投递为准)——游戏
 * 不读 DOM(I4-04),屏幕坐标只存在于宿主侧。射线未命中任何场景内容(指到
 * 天空)时宿主不投递事件,因此本结果总是携带一个具体的世界坐标。 */
export type PickResultKindV1 = "entity" | "ground" | "obstacle";

export type PickResultV1 = Readonly<{
  /** 命中的 run 实体身份;未命中已登记实体时缺省。 */
  entityId?: EntityIdV1;
  /** 命中点的世界坐标(米)。 */
  worldPosition: Vec3V1;
  /** 命中点所在支撑面/区域 ID;宿主无支撑面时缺省。 */
  surfaceId?: string;
  /** 命中类别,供游戏决定行为(实体/地面/障碍)。 */
  kind: PickResultKindV1;
}>;

/** 候选批次绑定的冻结世界身份(RUN-04 H3 / I4-08):候选必须派生自本 Run 冻结
 *  的那一座城。宿主在 prepare() 阶段把它与交给游戏的世界头(world.header() 的
 *  cityId / cityRevision / snapshotDigest)逐字段比对,不一致即显式拒绝——绝不
 *  把「别的城派生的候选」当成这一座城的战场。 */
export type BattleWorldIdentityV1 = Readonly<{ cityId: string; cityRevision: number; snapshotDigest: string }>;

/** 宿主注入的已派生战场候选(RUN-04 W4-A,D4-03 候选 C):宿主在启动时把
 *  「这块区域能不能当战场」的判断做掉,游戏只做选择。payload 形状由宿主与
 *  游戏约定,SDK 不解释——与 D4-06 动作 id 同一纪律:SDK 只限形状与预算
 *  (候选 ≤ 5 份,每份 ≤ 32 KB)。玩法形状(如 CityMechaSite)留在游戏包内,
 *  不进 SDK(I4-03)。 */
export type BattleSiteCandidateV1 = Readonly<{
  /** 候选身份(游戏据此选择/引用)。 */
  id: string;
  /** 候选类别(如战场形状:flat / shore / ridge / alley)。 */
  kind: string;
  /** 宿主派生的候选数据(不透明 JSON;游戏侧自行校验关键字段)。 */
  payload: Readonly<Record<string, unknown>>;
}>;

export type GameEventMapV1 = Readonly<{
  "entity.clicked": Readonly<{ entityId: EntityIdV1 }>;
  "zone.entered": Readonly<{ zoneId: string; entityId: EntityIdV1 }>;
  "ui.action": Readonly<{ action: string; value?: number | string | boolean }>;
  /** 宿主指针拾取(RUN-04 W4-P1/D4-05):指针释放且射线命中场景时投递。 */
  "pick": PickResultV1;
}>;

export type GameEventTypeV1 = keyof GameEventMapV1;

export interface EventAPIV1 {
  on<K extends GameEventTypeV1>(type: K, handler: (payload: GameEventMapV1[K]) => void): UnsubscribeV1;
}

export interface InputAPIV1 {
  /** Latest normalized input. Run-scoped: the host clears it on dispose and
   * never lets a game read another lease's keys. */
  actions(): Readonly<Record<string, number | boolean>>;
  /** Semantic action value (RUN-02 W-F, SPEC §5.3 / D-8). The host maps
   * physical keys, gamepad axes and touch controls onto gameplay action
   * names; the raw key codes stay reachable through `actions()`, so the
   * existing `flightInputFrom` behaviour is unchanged. Reuses the
   * `input.read` permission — the semantic layer adds no new one. An action
   * the host did not map reads as "no input" (0 / false), never as a
   * fabricated value. */
  action(name: string): number | boolean;
  /** Whether the host's action map has a binding for this action (RUN-02 最终审核
   * P1-05). `action(name)` reads 0 both for "the host did not map this action"
   * and for "mapped, and the player is holding it at neutral" — a game that
   * falls back to raw keys on 0 cannot tell those apart and will fight a
   * deliberately neutral stick. `actionMapped` answers only the mapping
   * question; it reuses the `input.read` permission and adds no new one. */
  actionMapped(name: string): boolean;
  /** Press/release edges relative to the previous fixed step: the handler runs
   * with `pressed === true` on the rising edge and `pressed === false` on
   * the falling edge, together with the value at that edge. */
  onAction(name: string, handler: (pressed: boolean, value: number) => void): UnsubscribeV1;
}

/** 一个可点击的 HUD 动作(RUN-04 W4-P3,SPEC §5.2/§6.3)。**动作 id 由游戏
 * 自定义**(D4-06 裁定:玩法专属 id 宿主无法预置);宿主只约束形状、数量与
 * 长度,渲染为按钮,点击经 `ui.action` 事件把 `id` 回投给游戏。不开放任意
 * DOM / HTML / 脚本。 */
export type UiActionV1 = Readonly<{
  /** 游戏自定义的动作 id;点击时原样经 `ui.action` 事件回投。 */
  id: string;
  /** 按钮文案。 */
  label: string;
  /** 缺省 true。禁用按钮仍渲染,但不可点击、不投递事件。 */
  enabled?: boolean;
}>;

export interface UiAPIV1 {
  /** Host-rendered HUD state. P0 deliberately does not allow DOM access; the
   * host diffs and throttles this snapshot before rendering. */
  setHud(snapshot: Readonly<Record<string, unknown>>): void;
  /** 声明可点击动作(RUN-04 W4-P3/D4-06)。整表替换:每次调用覆盖上一张
   * 动作表;传入空表即清空。宿主把点击经 `ui.action` 事件回投(携带动作
   * `id`),复用 `ui.hud` 权限面,不新增权限。 */
  setActions(actions: readonly UiActionV1[]): void;
}

export interface AudioAPIV1 {
  play(assetId: string, options?: Readonly<{ volume?: number; loop?: boolean }>): void;
  stop(assetId: string): void;
}

export interface ClockAPIV1 {
  /** The single authoritative fixed step. Presentation may interpolate; gameplay
   * decisions must not use frame time. */
  readonly fixedDtSeconds: number;
  /** Diagnostics only. Never use this for win/lose decisions. */
  nowMs(): number;
  /** Host-owned monotonic run clock (RUN-02 W-F, SPEC §5.3 / I-6). It
   * advances with the **real wall interval**: a slow frame advances it once by
   * the elapsed wall time, never once per fixed step, and it keeps advancing
   * while the run is paused or the window is suspended (D-4). Mission timing
   * uses this clock; `nowMs()` stays diagnostics-only. */
  activeRunMs(): number;
}

export interface RandomAPIV1 {
  next(): number;
  int(minInclusive: number, maxExclusive: number): number;
}

/**
 * Query against the host's frozen static solid set. Every length is in
 * **metres**, like the rest of the public world surface. The collision index
 * itself keeps the engine's native layout units; exactly one thin adapter
 * converts between the two spaces (RUN-02 SPEC §6.1.1 C-1…C-4).
 */
export interface PhysicsQueryV1 {
  readonly from: Vec3V1;
  readonly to: Vec3V1;
  /** Radians; heading 0 points +X, right-handed, y-up. */
  readonly heading: number;
  readonly pitch: number;
  readonly roll: number;
  readonly halfLength: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
}

/**
 * Outcome of a physics query. It mirrors the surface collision result field for
 * field; only `contact.point` carries a length, so it is the only member that
 * is converted between the index's layout units and the public metres.
 */
export interface CollisionResultV1 {
  readonly status: "clear" | "contact" | "unresolved";
  readonly reason: "none" | "solid" | "initial-overlap" | "budget" | "invalid-input" | "precision";
  /** Revision of the frozen solid set the query ran against. */
  readonly revision: string;
  /** Certified collision-free prefix of the swept path (a fraction, not a length). */
  readonly lastSafeFraction: number;
  readonly contact: Readonly<{
    readonly obstacleId: string;
    /** Time of impact along the sweep (a sweep parameter, not a length). */
    readonly toi: number;
    /** Contact normal (a direction, not a length). */
    readonly normal: Vec3V1;
    /** Contact point in metres. */
    readonly point: Vec3V1;
  }> | null;
  readonly tests: number;
}

/** Why the frozen solid set could not be compiled into a collision index. */
export type PhysicsUnavailableReasonV1 = Extract<
  CollisionResultV1["reason"],
  "budget" | "invalid-input"
>;

/**
 * Read-only collision surface over the host's frozen static solid set. A game
 * can neither build an index nor read host-private geometry; it can only ask
 * whether its own body collides. `unresolved` is never `clear` — a game must
 * fail closed on it.
 */
export interface PhysicsAPIV1 {
  /** Sweeps the body from `from` to `to`. The result carries the certified
   * collision-free prefix of the path, so an endpoint-only check can never
   * masquerade as a safe flight. */
  sweep(query: PhysicsQueryV1): CollisionResultV1;
  /** Single-pose overlap test against the same solid set. */
  overlap(query: PhysicsQueryV1): CollisionResultV1;
}

/**
 * Trusted kernel collision face (RUN-03 W3-A, D3-12 route B, 2026-12-11).
 *
 * Layout units — the engine's native collision space — over the SAME frozen
 * versioned solid set the public metres `physics` face serves. One host
 * compilation backs both faces: this port is a second view of one frozen set,
 * never a second compilation. It exists for first-party kernels that need the
 * solid set and mountable-policy semantics the public face deliberately does
 * not expose. Absent when the host injected no kernel provider: a game must
 * feature-detect it and fail closed, never assume an obstacle-free world.
 */
export interface KernelCollisionPortV1 {
  /** Revision of the frozen solid set (the versioned index identity). */
  readonly revision: string;
  /** False once the scene lease behind this set is no longer current. */
  isCurrent(): boolean;
  /** The frozen solid set in layout units. A read-only view: do not mutate it
   * and do not retain it past the run. */
  solids(): readonly Solid[];
}

/**
 * Camera follow modes. The host owns the chase camera kernel; a game only
 * picks how the host should follow the entity it named.
 */
export type CameraFollowModeV1 = "chase" | "orbit" | "first-person";

export type CameraFollowOptionsV1 = Readonly<{
  mode?: CameraFollowModeV1;
  distanceMeters?: number;
  heightMeters?: number;
  damping?: number;
  collisionAvoidance?: boolean;
}>;

/** Look-at target: either a run-owned entity or a fixed world offset.
 * Deliberately limited — a game cannot take the camera over freely. */
export type CameraLookAtTargetV1 = Readonly<{
  entityId?: EntityIdV1;
  offset?: Vec3V1;
}>;

/**
 * Controlled camera surface (RUN-02 W-D, SPEC §5.2 / D-5 / I-5).
 *
 * The **host owns the camera**: a game receives control rights, never the
 * camera object. Every call passes the `camera.control` permission gate, and
 * the host returns the camera when the run ends. The surface is absent when
 * the host injected no camera port, so a game must feature-detect it.
 */
export interface CameraAPIV1 {
  /** Make the camera follow a run-owned entity. Replaces any previous
   * follow; the host certifies the first position through a clearance sweep
   * instead of trusting an unchecked anchor. */
  follow(entityId: EntityIdV1, options?: CameraFollowOptionsV1): void;
  /** Give the camera back; the host restores its default view. */
  release(): void;
  /** Point the camera at an entity or a fixed offset. Limited on purpose:
   * this is not a free-camera takeover. */
  lookAt(target: CameraLookAtTargetV1): void;
  /** 战术俯视(RUN-04 W4-P2/D4-04):把相机摆到「中心 + 可视半径」的固定
   * 俯视位,不做 pan/zoom/rotate,不是自由接管(I4-05)。每次调用过
   * `camera.control` 权限门;后续 `follow()` 会把相机拿回跟随。 */
  setTactical(view: Readonly<{
    centerMeters: Vec3V1;
    radiusMeters: number;
    pitchRadians?: number;
  }>): void;
}

/**
 * The only object a game receives. Every member is host-implemented and
 * permission-checked; there is deliberately no `scene`, `engine`, `invoke` or
 * DOM surface here, and the boundary test pins that.
 */
export interface GameContextV1 {
  readonly world: WorldAPIV1;
  readonly entities: EntityAPIV1;
  readonly events: EventAPIV1;
  readonly input: InputAPIV1;
  readonly ui: UiAPIV1;
  readonly audio: AudioAPIV1;
  readonly clock: ClockAPIV1;
  readonly random: RandomAPIV1;
  onFixedUpdate(fn: (dtSeconds: number) => void): UnsubscribeV1;
  onDispose(fn: () => void): UnsubscribeV1;
  finish(outcome: GameOutcomeV1, reason?: string): void;
}
