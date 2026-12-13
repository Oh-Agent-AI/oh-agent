import type {
  ActorIntentV1,
  CityAppearanceRefV1,
  CityEnvironmentV1,
  CityPageV1,
  CityPlaceV1,
  CityResidentV1,
  CityTargetRefV1,
  CityTemporalSnapshotV1,
  CityWorldSnapshotV4,
  PlayerScopeV1,
  RoadEdgeDtoV2,
  SiteDtoV2,
  WorldAssetV1,
  WorldCapabilityV2,
  WorldQueryV1,
} from "@oh-agent/city-sdk/contracts";
import type { BattleSiteCandidateV1, BattleWorldIdentityV1, CameraAPIV1, GameContextV1, GameOutcomeV1, KernelCollisionPortV1, PhysicsAPIV1, UnsubscribeV1 } from "./types";
import type { KernelSupportPortV1, SupportSurfaceV1 } from "./support";

export type GameLaunchContextV1 = Readonly<{
  launchId: string;
  cityId: string;
  worldRevision: string;
  interactionRevision: string;
  cityRevision: number;
  worldSnapshotDigest: string;
  environmentRevision?: string;
  weatherRevision?: string;
  placeRevision?: string;
  residentRevision?: string;
  playerScope: PlayerScopeV1;
  source: CityTargetRefV1;
  interactionId: string;
  entry?: string;
  presentation: "overlay" | "exclusive";
}>;

export interface WorldAPIV2 extends WorldQueryV1, WorldAssetV1 {
  capabilities(): readonly WorldCapabilityV2[];
  supports(capability: WorldCapabilityV2): boolean;
  getRoute(routeId: string): RoadEdgeDtoV2;
  listSites(query?: { kind?: string; limit?: number; cursor?: string }): CityPageV1<SiteDtoV2>;
  listResidents(query?: { limit?: number; cursor?: string }): CityPageV1<CityResidentV1>;
  getResident(id: string): CityResidentV1;
  listPlaces(query?: { kind?: string; limit?: number; cursor?: string }): CityPageV1<CityPlaceV1>;
  environment(): CityEnvironmentV1;
  appearance(): CityAppearanceRefV1;
}

export interface DialogueAPIV1 {
  open(input: {
    speaker: { residentId?: string; displayName: string; portraitAssetId?: string };
    text: string;
    choices: readonly { id: string; label: string; enabled?: boolean }[];
  }): Promise<{ choiceId: string }>;
  close(): void;
}

export interface GameStorageRecordV1<T> {
  readonly value: T | null;
  readonly revision: string;
}

export interface GameStorageAPIV1 {
  get<T>(key: string): Promise<GameStorageRecordV1<T>>;
  compareAndSet<T>(input: {
    key: string;
    expectedRevision: string;
    value: T;
    operationId: string;
  }): Promise<{ revision: string }>;
  delete(input: { key: string; expectedRevision: string; operationId: string }): Promise<void>;
}

export type StoryTriggerV1 =
  | { kind: "calendar"; recurrence: "once"; atUtcMs: number }
  | { kind: "calendar"; recurrence: "weekly"; timeZone: "city"; dayOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6; localTime: string }
  | { kind: "city-event"; eventType: string; targetId?: string }
  | { kind: "relationship"; residentId: string; threshold: number };

export interface StoryEventRuleV1 {
  readonly ruleId: string;
  readonly version: number;
  readonly trigger: StoryTriggerV1;
  readonly target?: CityTargetRefV1;
  readonly requirePlayerAtTarget?: boolean;
  readonly conditions: readonly { key: string; op: "eq" | "gte"; value: string | number | boolean }[];
  readonly action: { kind: "offer-dialogue" | "update-quest" | "emit-game-event"; eventId: string };
  readonly cooldownMs?: number;
  readonly missedPolicy: "skip" | "reschedule" | "expire" | "persist";
  readonly rescheduleDelayMs?: number;
  readonly maxRescheduleCount?: number;
}

export interface StoryEventAPIV1 {
  resolveLocalTime(input: { localDate: string; localTime: string }): Promise<{ atUtcMs: number; clockRevision: string }>;
  schedule(rule: StoryEventRuleV1, options: {
    expectedStoryRevision: string;
    expectedClockRevision: string;
    operationId: string;
  }): Promise<{ ruleId: string; storyRevision: string }>;
  cancel(ruleId: string, options: { expectedStoryRevision: string; operationId: string }): Promise<void>;
  list(): Promise<readonly { ruleId: string; nextDueUtcMs?: number }[]>;
}

export interface CityTimeReadAPIV1 {
  now(): Readonly<CityTemporalSnapshotV1>;
  subscribe(listener: (snapshot: Readonly<CityTemporalSnapshotV1>) => void): () => void;
}

export interface AgentActorTurnRequestV1 {
  readonly residentId: string;
  readonly interactionId: string;
  readonly playerMessage?: string;
  readonly storyRevision: string;
  readonly idempotencyKey: string;
}

export interface AgentActorTurnResponseV1 {
  readonly utterance: string;
  readonly proposedIntents: readonly ActorIntentV1[];
  readonly canonDigest: string;
  readonly baseStoryRevision: string;
  readonly auditTraceId: string;
}

export interface AgentActorAPIV1 {
  requestTurn(input: AgentActorTurnRequestV1): Promise<AgentActorTurnResponseV1>;
}

export interface GameAbortSignalV1 {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
}

/** 宿主注入的一批战场候选(RUN-04 W4-A/D4-03 候选 C):候选连同其派生自的
 *  冻结世界身份一起交给宿主。宿主在 prepare() 阶段把 `world` 与本 Run 冻结
 *  世界头逐字段比对(H3/I4-08),不一致即显式拒绝;为空/缺省时 `ctx.battle`
 *  缺席——游戏必须 feature-detect 并显式失败(I4-06),绝不把缺失当成
 *  「没有候选也能打」。 */
export type BattleSiteBatchV1 = Readonly<{ world: BattleWorldIdentityV1; sites: readonly BattleSiteCandidateV1[] }>;

/** 战场候选读取面(RUN-04 W4-A/D4-03 候选 C):宿主在启动时把「这块区域能不能
 *  当战场」的判断做掉并注入候选,游戏只做选择。payload 形状由宿主与游戏约定,
 *  SDK 不解释;候选 ≤ 5 份、每份 ≤ 32 KB。`worldIdentity` 是候选绑定的冻结
 *  世界身份(宿主已核验与本 Run 一致,H3/I4-08)。缺省/为空时 `ctx.battle`
 *  缺席——游戏必须 feature-detect 并显式失败(I4-06),绝不把缺失当成
 *  「没有候选也能打」。 */
export interface BattleAPIV2 {
  /** 只读候选列表(每次调用返回深拷贝)。 */
  sites(): readonly BattleSiteCandidateV1[];
  /** 候选绑定的冻结世界身份(宿主已在 prepare() 核验与 `world.header()` 一致)。 */
  worldIdentity(): BattleWorldIdentityV1;
}

export const MAX_BATTLE_SITE_BYTES = 32 * 1024;
export const MAX_BATTLE_SITES = 5;

export interface GameContextV2 extends Omit<GameContextV1, "world" | "onDispose"> {
  readonly world: WorldAPIV2;
  readonly signal: GameAbortSignalV1;
  /** 宿主注入的战场候选(D4-03 候选 C)。缺席 = 宿主没有派生候选:游戏必须
   *  feature-detect 并显式失败(I4-06)。 */
  readonly battle?: BattleAPIV2;
  onStart(handler: (context: { signal: GameAbortSignalV1 }) => Promise<void>): void;
  onDispose(handler: () => void | Promise<void>): UnsubscribeV1;
  readonly launch?: GameLaunchContextV1;
  readonly dialogue?: DialogueAPIV1;
  readonly storage?: GameStorageAPIV1;
  /** Collision surface over the host's frozen static solid set, in metres.
   * Absent when the host injected no physics provider: a game must
   * feature-detect it and fail closed, never assume an obstacle-free world. */
  readonly physics?: PhysicsAPIV1;
  /** Trusted kernel collision face (RUN-03 W3-A, D3-12 route B): layout-unit
   * solids over the same frozen versioned set `physics` serves. First-party
   * kernels only; absent when the host injected no kernel provider —
   * feature-detect it and fail closed, never assume an empty world. */
  readonly kernelCollision?: KernelCollisionPortV1;
  /** Controlled camera surface (RUN-02 W-D). The host owns the camera; the
   * game only asks it to follow an entity, release it or look somewhere.
   * Absent when the host injected no camera port: a game must
   * feature-detect it, never assume the camera is missing. */
  readonly camera?: CameraAPIV1;
  /** Support surface over the host's frozen world, in metres. Absent when the
   * host injected no support provider: a game must feature-detect it and fail
   * closed, never assume an obstacle-free world (RUN-03 W3-B). */
  readonly support?: SupportSurfaceV1;
  /** Trusted layout-unit support face over the SAME compiled region set the
   * metre `support` face serves (RUN-03 W3-G). A first-party driving kernel
   * reads it so its region-scoped support judgement keeps the exact
   * semantics (I3-17); the judgement itself stays in the kernel (C3-06).
   * Absent when the host injected no support provider. */
  readonly kernelSupport?: KernelSupportPortV1;
  readonly cityTime?: CityTimeReadAPIV1;
  readonly story?: StoryEventAPIV1;
  readonly actors?: AgentActorAPIV1;
  onAppearanceChanged?(handler: (appearance: CityAppearanceRefV1) => void): () => void;
}

export type GameDefinitionV2 = Readonly<{
  id: string;
  setup(context: GameContextV2): void;
}>;

export function defineGameV2(definition: GameDefinitionV2): GameDefinitionV2 {
  if (typeof definition !== "object" || definition === null) throw new TypeError("defineGameV2() expects an object.");
  if (!/^[a-z0-9][a-z0-9._-]{2,127}$/.test(definition.id)) throw new TypeError("Game id must be a lower-case stable identifier.");
  if (typeof definition.setup !== "function") throw new TypeError("Game definition must provide a synchronous setup(context).");
  return Object.freeze({ id: definition.id, setup: definition.setup });
}

export type GameHeadlessEvidenceV2 = Readonly<{
  buildId: string;
  cityId: string;
  cityRevision: number;
  worldRevision: string;
  snapshotDigest: string;
  interactionRevision: string;
  runId: string;
  evidenceId: string;
  outcome: GameOutcomeV1 | null;
}>;

export type { CityWorldSnapshotV4 };
