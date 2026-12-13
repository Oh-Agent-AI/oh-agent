import type {
  AudioAPIV1,
  CameraAPIV1,
  CameraFollowOptionsV1,
  CameraLookAtTargetV1,
  CitySnapshotV1,
  EntityAPIV1,
  EntityQueryV1,
  EntityPatchV1,
  EntitySnapshotV1,
  EntityTransformV1,
  EventAPIV1,
  GameContextV1,
  GameEventMapV1,
  GameEventTypeV1,
  GameOutcomeV1,
  InputAPIV1,
  PhysicsAPIV1,
  RouteV1,
  UiAPIV1,
  UiActionV1,
  UnsubscribeV1,
  Vec3V1,
  WorldAnchorV1,
  WorldAPIV1,
  WorldBoundsV1,
  WorldObjectV1,
} from "../api/types";
import { isGameDefinitionV1, type GameDefinitionV1 } from "../api/defineGame";
import { DEFAULT_SEMANTIC_ACTION_MAP_V1 } from "../api/actions";
import type { GameDiagnosticV1 } from "../protocol/diagnostics";
import { GameSdkError, asGameSdkError } from "../protocol/errors";
import type { GamePermissionV1 } from "../protocol/permissions";
import {
  validateCodeGameManifestV1,
  type CodeGameAssetV1,
  type CodeGameManifestV1,
} from "../protocol/manifest";
import { EntityStoreV1 } from "./entities";
import { SemanticActionTrackerV1 } from "./inputActions";
import { cloneJson, isPlainRecord, readBounds } from "./json";
import { SeededRandomV1, normalizeSeed } from "./random";
import { createMetersPhysicsApi, createUnavailablePhysicsApi } from "../surface/metersAdapter";
import { createSupportSurfaceApi, createUnavailableSupportSurfaceApi } from "../surface/supportSurface";
import type { Solid } from "../surface/collisionIndex";
import { m } from "@oh-agent/city-sdk/scale";
import type {
  CameraPortV1,
  CodeGameHostOptionsV1,
  CodeGameHostStatusV1,
  GameTelemetryV1,
  KernelCollisionProviderV1,
  PhysicsProviderV1,
  RenderPortV1,
  RunClockV1,
  SupportProviderV1,
  WorldSourceV1,
} from "./types";
import type { KernelCollisionPortV1 } from "../api/types";
import type { KernelSupportPortV1, SupportSurfaceV1 } from "../api/support";

type EventHandlerV1 = (payload: unknown) => void;

const EVENT_TYPES: readonly GameEventTypeV1[] = ["entity.clicked", "zone.entered", "ui.action", "pick"];
const isEventType = (value: unknown): value is GameEventTypeV1 =>
  typeof value === "string" && (EVENT_TYPES as readonly string[]).includes(value);

const OBJECT_QUERY_LIMIT = 64;
const MAX_INPUT_KEYS = 32;
/** HUD 动作表上限与字段长度(W4-P3/D4-06):宿主只限形状,不解释 id。 */
const MAX_UI_ACTIONS = 8;
const MAX_UI_ACTION_ID_LENGTH = 64;
const MAX_UI_ACTION_LABEL_LENGTH = 64;
const MAX_AUDIO_KEYS = 16;

/**
 * The V1 game context plus the optional metre-space physics surface and the
 * optional controlled camera surface.
 * `GameContextV1` itself stays unchanged: both are V2-era surfaces, but the
 * V1 host already owns the frozen solid set and the camera port, so it can
 * offer them to the trusted preview path.
 */
export type CodeGameHostContextV1 = GameContextV1 & {
  readonly physics?: PhysicsAPIV1;
  readonly camera?: CameraAPIV1;
  readonly support?: SupportSurfaceV1;
  /** Trusted layout-unit support face over the SAME compiled region set the
   * metre `support` face serves (RUN-03 W3-G). */
  readonly kernelSupport?: KernelSupportPortV1;
};

/**
 * One host owns exactly one run. The public game context is a facade over a
 * permission-checked world source, a run-scoped entity table and a seeded
 * random stream; nothing here knows about Three.js, React, Tauri or the City
 * engine, which is what lets the same host run headless in tests.
 *
 * The lifecycle is deliberately explicit rather than promise-shaped:
 *
 *   created → preparing → ready → running ⇄ paused → finished
 *                                ↘ failed
 *
 * Every terminal transition funnels through `disposeInternal`, which runs game
 * cleanups (LIFO, then the setup-returned disposer), destroys every entity
 * through the render port and clears listeners/input/audio exactly once. That
 * single path is the only defense against AC-05 ghost entities.
 */
export class CodeGameHostV1 {
  readonly manifest: CodeGameManifestV1;
  readonly runId: string;
  readonly seed: number;
  readonly fixedDtSeconds: number;

  private readonly worldSource: WorldSourceV1;
  private readonly now: () => number;
  private readonly render: RenderPortV1 | null;
  private readonly hudByteLimit: number;
  private readonly permissions: ReadonlySet<GamePermissionV1>;
  private readonly authorizePermission: CodeGameHostOptionsV1["authorizePermission"];
  private readonly assets: ReadonlyMap<string, CodeGameAssetV1>;
  private readonly entities: EntityStoreV1;
  private readonly rng: SeededRandomV1;
  private readonly physicsApi: PhysicsAPIV1 | undefined;
  private readonly kernelCollisionApi: KernelCollisionPortV1 | undefined;
  private readonly supportApi: SupportSurfaceV1 | undefined;
  private readonly kernelSupportApi: KernelSupportPortV1 | undefined;
  private readonly cameraPort: CameraPortV1 | null;
  private readonly cameraApi: CameraAPIV1 | undefined;
  private readonly runClock: RunClockV1 | null;
  private readonly actionTracker: SemanticActionTrackerV1;
  private readonly context: CodeGameHostContextV1;

  private readonly fixedHandlers: Array<(dtSeconds: number) => void> = [];
  private readonly disposers: Array<() => void> = [];
  private readonly listeners = new Map<GameEventTypeV1, Set<EventHandlerV1>>();
  private readonly audioState = new Map<string, Readonly<{ volume: number; loop: boolean }>>();
  private readonly diagnosticsList: GameDiagnosticV1[] = [];
  private readonly counters = {
    spawns: 0,
    destroys: 0,
    fixedUpdates: 0,
    hudUpdates: 0,
    audioPlays: 0,
    events: 0,
    errors: 0,
  };

  private cityCache: CitySnapshotV1 | null = null;
  private routesCache: readonly RouteV1[] | null = null;
  private anchorsCache: readonly WorldAnchorV1[] | null = null;

  private statusValue: CodeGameHostStatusV1 = "created";
  private tickCount = 0;
  /** Wall reading at run start; the run clock is measured against it when the
   * host injected no dedicated run clock. */
  private runStartedAtMs: number | null = null;
  /** Last reported run-clock value; the clock never goes backwards. */
  private lastActiveRunMs = 0;
  private outcomeValue: GameOutcomeV1 | null = null;
  private reasonValue: string | null = null;
  private hudValue: Readonly<Record<string, unknown>> | null = null;
  /** 当前声明的 HUD 动作表(W4-P3/D4-06);null = 游戏从未声明。整表替换语义。 */
  private actionsValue: readonly UiActionV1[] | null = null;
  private inputValue: Readonly<Record<string, number | boolean>> = Object.freeze({});
  private finalDisposer: (() => void) | null = null;
  private disposed = false;
  private disposing = false;

  constructor(options: CodeGameHostOptionsV1) {
    this.manifest = options.manifest;
    this.worldSource = options.world;
    this.seed = normalizeSeed(options.seed);
    this.fixedDtSeconds = validateFixedDt(options.fixedDtSeconds ?? 1 / 60);
    this.runId = validateRunId(options.runId, this.seed);
    this.now = options.nowMs ?? (() => 0);
    if (typeof this.now !== "function") {
      throw new GameSdkError("game_argument_invalid", "nowMs must be a function.");
    }
    this.render = options.render ?? null;
    this.hudByteLimit = validateHudLimit(options.hudByteLimit ?? 8192);
    this.permissions = new Set(this.manifest.permissions);
    this.authorizePermission = options.authorizePermission;
    this.assets = new Map(this.manifest.assets.map((asset) => [asset.id, asset]));
    this.entities = new EntityStoreV1(this.manifest.limits.maxEntities);
    this.rng = new SeededRandomV1(this.seed);
    this.physicsApi = options.physics ? this.createPhysicsApi(options.physics) : undefined;
    this.kernelCollisionApi = options.kernelCollision ? this.createKernelCollisionApi(options.kernelCollision) : undefined;
    this.supportApi = options.support ? this.createSupportApi(options.support) : undefined;
    this.kernelSupportApi = options.support ? this.createKernelSupportApi(options.support) : undefined;
    this.cameraPort = options.camera ?? null;
    this.cameraApi = this.cameraPort ? this.createCameraApi(this.cameraPort) : undefined;
    this.runClock = options.runClock ?? null;
    this.actionTracker = new SemanticActionTrackerV1(
      options.actionMap ?? DEFAULT_SEMANTIC_ACTION_MAP_V1,
      () => this.inputValue,
    );
    this.context = this.createContext();
  }

  get status(): CodeGameHostStatusV1 {
    return this.statusValue;
  }

  get tick(): number {
    return this.tickCount;
  }

  get api(): CodeGameHostContextV1 {
    return this.context;
  }

  /** Metre-space physics surface over the host's frozen static solid set, or
   * undefined when the host injected no physics provider at all. */
  get physics(): PhysicsAPIV1 | undefined {
    return this.physicsApi;
  }

  /** Controlled camera surface, or undefined when the host injected no
   * camera port. The game must feature-detect it: an absent camera is not
   * the same thing as a camera that does nothing. */
  get camera(): CameraAPIV1 | undefined {
    return this.cameraApi;
  }

  /** Metre-space support surface over the host's frozen support regions, or
   * undefined when the host injected no support provider. The game must
   * feature-detect it: an absent support surface is not the same thing as a
   * world without support. */
  get support(): SupportSurfaceV1 | undefined {
    return this.supportApi;
  }

  get entityCount(): number {
    return this.entities.size;
  }

  async prepare(definition: GameDefinitionV1): Promise<void> {
    if (this.statusValue !== "created") {
      throw new GameSdkError(
        "game_argument_invalid",
        `prepare() requires a freshly created host (status ${this.statusValue}).`,
      );
    }
    if (!isGameDefinitionV1(definition)) {
      throw new GameSdkError(
        "game_entry_invalid",
        "The bundle must export a GameDefinitionV1 with an id and setup().",
        "prepare",
      );
    }
    if (definition.id !== this.manifest.gameId) {
      throw new GameSdkError(
        "game_entry_invalid",
        `Bundle exports "${definition.id}" but the manifest declares "${this.manifest.gameId}".`,
        "prepare",
      );
    }
    this.statusValue = "preparing";
    try {
      const returned = await definition.setup(this.context);
      if (this.disposed || this.disposing) return;
      if (typeof returned === "function") this.finalDisposer = returned;
      this.statusValue = "ready";
    } catch (error) {
      if (this.disposed || this.disposing) return;
      throw this.fail(error, "prepare");
    }
  }

  start(): void {
    this.requireStatus("start", ["ready"]);
    this.statusValue = "running";
    this.runStartedAtMs = this.now();
  }

  pause(): void {
    this.requireStatus("pause", ["running"]);
    this.statusValue = "paused";
  }

  resume(): void {
    this.requireStatus("resume", ["paused"]);
    this.statusValue = "running";
  }

  /** Exactly one authoritative fixed step. Paused, finished and disposed hosts
   * ignore it so a City frame hook can call step() unconditionally. */
  step(): void {
    if (this.statusValue !== "running") return;
    this.tickCount += 1;
    this.counters.fixedUpdates += 1;
    // Action edges first: they describe the interval since the previous fixed
    // step, so the fixed update that follows already sees the new state.
    try {
      this.actionTracker.step();
    } catch (error) {
      throw this.fail(error);
    }
    for (const handler of [...this.fixedHandlers]) {
      if (this.statusValue !== "running") break;
      try {
        handler(this.fixedDtSeconds);
      } catch (error) {
        throw this.fail(error);
      }
    }
  }

  finish(outcome: GameOutcomeV1, reason?: string): void {
    if (this.statusValue !== "running" && this.statusValue !== "ready") {
      throw new GameSdkError(
        "game_argument_invalid",
        `finish() requires a running game (status ${this.statusValue}).`,
      );
    }
    if (outcome !== "success" && outcome !== "failure") {
      throw new GameSdkError("game_argument_invalid", 'finish() outcome must be "success" or "failure".');
    }
    this.outcomeValue = outcome;
    this.reasonValue = reason === undefined ? null : boundReason(reason);
    this.statusValue = "finished";
    this.disposeInternal("finished");
  }

  stop(reason = "stopped"): void {
    if (this.disposed || this.disposing) return;
    if (this.statusValue === "finished" || this.statusValue === "failed") return;
    this.statusValue = "finished";
    this.reasonValue = boundReason(reason);
    this.disposeInternal("stopped");
  }

  dispose(): void {
    if (this.disposed || this.disposing) return;
    if (this.statusValue !== "finished" && this.statusValue !== "failed") {
      this.statusValue = "disposed";
    }
    this.disposeInternal("disposed");
  }

  telemetry(): GameTelemetryV1 {
    return Object.freeze({
      runId: this.runId,
      status: this.statusValue,
      disposed: this.disposed,
      tick: this.tickCount,
      outcome: this.outcomeValue,
      reason: this.reasonValue,
      entities: this.entities.size,
      hud: this.hudValue,
      actions: this.actionsValue ?? [],
      counters: Object.freeze({ ...this.counters }),
      diagnostics: this.diagnosticsList.length,
    });
  }

  hud(): Readonly<Record<string, unknown>> | null {
    return this.hudValue;
  }

  /** 当前声明的 HUD 动作表(W4-P3);宿主渲染层据此绘制按钮,点击经
   * `ui.action` 事件回投。未声明时为空表。 */
  actions(): readonly UiActionV1[] {
    return this.actionsValue ?? [];
  }

  diagnostics(): readonly GameDiagnosticV1[] {
    return Object.freeze([...this.diagnosticsList]);
  }

  /** Host-side input push. Normalized scalars only; a game can never mutate the
   * snapshot it reads back. */
  setInput(next: Readonly<Record<string, number | boolean>>): void {
    if (!isPlainRecord(next)) {
      throw new GameSdkError("game_argument_invalid", "setInput() expects a plain object.");
    }
    const normalized: Record<string, number | boolean> = {};
    let count = 0;
    for (const [key, value] of Object.entries(next)) {
      if (count >= MAX_INPUT_KEYS) {
        throw new GameSdkError("game_argument_invalid", `setInput() accepts at most ${MAX_INPUT_KEYS} keys.`);
      }
      if (key.length === 0 || key.length > 64) {
        throw new GameSdkError("game_argument_invalid", "Input keys must be 1..64 characters.");
      }
      if (typeof value === "boolean") normalized[key] = value;
      else if (typeof value === "number" && Number.isFinite(value)) normalized[key] = value;
      else throw new GameSdkError("game_argument_invalid", `Input "${key}" must be a boolean or a finite number.`);
      count += 1;
    }
    this.inputValue = Object.freeze(normalized);
  }

  /** Host-side event delivery (pointer picking, zones, HUD buttons). */
  emit<K extends GameEventTypeV1>(type: K, payload: GameEventMapV1[K]): void {
    if (this.disposed || this.disposing) return;
    if (!isEventType(type)) {
      throw new GameSdkError("game_argument_invalid", `Unknown event "${String(type)}".`);
    }
    const handlers = this.listeners.get(type);
    if (!handlers || handlers.size === 0) return;
    const cloned = cloneJson(payload, `event "${type}"`, 4096, "game_argument_invalid");
    this.counters.events += 1;
    for (const handler of [...handlers]) {
      try {
        handler(cloned);
      } catch (error) {
        throw this.fail(error);
      }
    }
  }

  /**
   * Builds the public metre-space physics surface over the host's frozen
   * solid set. The unit conversion lives in the surface adapter; this method
   * only adds the permission gate, so every query re-checks `world.read`
   * exactly like the other delegated capabilities (SPEC C-9).
   */
  private createPhysicsApi(provider: PhysicsProviderV1): PhysicsAPIV1 {
    const source =
      provider.status === "ready"
        ? createMetersPhysicsApi(provider.index)
        : createUnavailablePhysicsApi(provider.revision, provider.reason);
    return Object.freeze({
      sweep: (query: Parameters<PhysicsAPIV1["sweep"]>[0]) => {
        this.require("world.read", "physics");
        return source.sweep(query);
      },
      overlap: (query: Parameters<PhysicsAPIV1["overlap"]>[0]) => {
        this.require("world.read", "physics");
        return source.overlap(query);
      },
    });
  }

  /**
   * Trusted layout-unit collision face over the SAME frozen index the metres
   * physics face serves (RUN-03 W3-A, D3-12 route B). First-party kernels
   * read the frozen solid set through it; every read re-checks `world.read`
   * exactly like the metres face. An `unavailable` provider leaves the face
   * absent — the game feature-detects it and fails closed.
   */
  private createKernelCollisionApi(provider: KernelCollisionProviderV1): KernelCollisionPortV1 | undefined {
    if (provider.status !== "ready") return undefined;
    return Object.freeze({
      revision: provider.revision,
      isCurrent: provider.isCurrent ?? (() => true),
      solids: (): readonly Solid[] => {
        this.require("world.read", "kernel-collision");
        return provider.index.solids();
      },
    });
  }

  /**
   * Builds the public metre-space support surface over the host's frozen
   * support region set (RUN-03 W3-B, SPEC §5.6). The unit conversion lives in
   * the surface adapter; this method only adds the permission gate, so every
   * query re-checks `navigation.query` exactly like the other delegated
   * capabilities. The gate runs in the `surface` navigation mode: the
   * support surface is the surface-navigator of the navigation capability.
   */
  private createSupportApi(provider: SupportProviderV1): SupportSurfaceV1 {
    const source =
      provider.status === "ready"
        ? createSupportSurfaceApi(provider.compiled)
        : createUnavailableSupportSurfaceApi(provider.revision, provider.reason);
    return Object.freeze({
      // D3-11 (drafted, pending review): the provider revision is the composed
      // support identity (road capture revision + solid-set revision); the
      // face publishes it verbatim so a game can bind queries to the frozen
      // world identity instead of the bare region-set revision.
      revision: provider.status === "ready" ? provider.revision : source.revision,
      resolve: (query: Parameters<SupportSurfaceV1["resolve"]>[0]) => {
        this.require("navigation.query", "navigation", "surface");
        return source.resolve(query);
      },
      regions: (query: Parameters<SupportSurfaceV1["regions"]>[0]) => {
        this.require("navigation.query", "navigation", "surface");
        return source.regions(query);
      },
      footprint: (query: Parameters<SupportSurfaceV1["footprint"]>[0]) => {
        this.require("navigation.query", "navigation", "surface");
        return source.footprint(query);
      },
      supports: (query: Parameters<SupportSurfaceV1["supports"]>[0]) => {
        this.require("navigation.query", "navigation", "surface");
        return source.supports(query);
      },
    });
  }

  /**
   * Builds the trusted layout-unit support face over the SAME compiled
   * region set the metre support face serves (RUN-03 W3-G, D3-13). One host
   * compilation backs both faces — this is a second view of one frozen
   * world, never a second compilation.
   *
   * It exists for first-party driving kernels, whose support and
   * out-of-bounds judgement is region-scoped: routing them through the
   * bounded public face would collapse the island / sidewalk distinction
   * their curb rules depend on (SPEC §5.1 rule 4, C3-06, I3-17). The
   * JUDGEMENT stays in the kernel; this face only carries the DATA.
   *
   * Every read re-checks `navigation.query` in the `surface` navigation
   * mode, exactly like the public face. An `unavailable` provider leaves
   * the face absent — the game feature-detects it and fails closed.
   */
  private createKernelSupportApi(provider: SupportProviderV1): KernelSupportPortV1 | undefined {
    if (provider.status !== "ready" || provider.compiled.status !== "ready") return undefined;
    const compiled = provider.compiled;
    return Object.freeze({
      revision: provider.revision,
      isCurrent: provider.isCurrent ?? (() => true),
      regions: () => {
        this.require("navigation.query", "navigation", "surface");
        return compiled.regions;
      },
      index: () => {
        this.require("navigation.query", "navigation", "surface");
        return compiled.index;
      },
    });
  }

  /**
   * Builds the public camera surface over the host-owned camera port. The
   * host keeps the camera — the game only gets control rights — so every
   * call re-checks the `camera.control` permission exactly like the other
   * delegated capabilities (SPEC §5.6, D-5).
   */
  private createCameraApi(port: CameraPortV1): CameraAPIV1 {
    return Object.freeze({
      follow: (entityId: string, options?: CameraFollowOptionsV1) => {
        this.require("camera.control", "camera");
        const checked = validateCameraFollow(entityId, options);
        port.follow(checked.entityId, checked.options);
      },
      release: () => {
        this.require("camera.control", "camera");
        port.release();
      },
      lookAt: (target: CameraLookAtTargetV1) => {
        this.require("camera.control", "camera");
        port.lookAt(validateCameraLookAt(target));
      },
      /** 战术俯视(RUN-04 W4-P2/D4-04):只表达「看这块区域」,不做自由接管
       * (I4-05)。视图以**米**表达,端口换算到自己的场景空间;后续 follow()
       * 会把相机从战术视图拿回去。 */
      setTactical: (view: Readonly<{ centerMeters: Vec3V1; radiusMeters: number; pitchRadians?: number }>) => {
        this.require("camera.control", "camera");
        if (!isPlainRecord(view)) {
          throw new GameSdkError("game_argument_invalid", "setTactical() expects a view object.");
        }
        const { centerMeters, radiusMeters, pitchRadians } = view as Record<string, unknown>;
        if (!Array.isArray(centerMeters) || centerMeters.length !== 3 || !centerMeters.every((v) => typeof v === "number" && Number.isFinite(v))) {
          throw new GameSdkError("game_argument_invalid", "setTactical() centerMeters must be a finite [x, y, z].");
        }
        if (typeof radiusMeters !== "number" || !Number.isFinite(radiusMeters) || radiusMeters <= 0) {
          throw new GameSdkError("game_argument_invalid", "setTactical() radiusMeters must be a positive finite number.");
        }
        if (pitchRadians !== undefined && (typeof pitchRadians !== "number" || !Number.isFinite(pitchRadians) || pitchRadians <= 0 || pitchRadians >= Math.PI / 2)) {
          throw new GameSdkError("game_argument_invalid", "setTactical() pitchRadians must be a finite number in (0, π/2).");
        }
        port.setTactical({
          centerMeters: Object.freeze([centerMeters[0], centerMeters[1], centerMeters[2]]) as unknown as Vec3V1,
          radiusMeters,
          ...(pitchRadians !== undefined ? { pitchRadians } : {}),
        });
      },
    });
  }

  /**
   * The monotonic run clock (RUN-02 W-F). The host owns it: an injected run
   * clock is authoritative, otherwise the run clock is derived from the
   * injected wall clock, run-relative and monotonic. It advances with the
   * real wall interval — a slow frame advances it once, not once per fixed
   * step — and it keeps advancing while the run is paused (D-4).
   */
  private activeRunMs(): number {
    const raw = this.runClock !== null ? this.runClock.elapsedMs() : this.wallElapsedMs();
    const value = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
    if (value > this.lastActiveRunMs) this.lastActiveRunMs = value;
    return this.lastActiveRunMs;
  }

  private wallElapsedMs(): number {
    if (this.runStartedAtMs === null) return 0;
    const elapsed = this.now() - this.runStartedAtMs;
    return elapsed > 0 ? elapsed : 0;
  }

  private createContext(): CodeGameHostContextV1 {
    const world: WorldAPIV1 = Object.freeze({
      city: () => this.readCity(),
      listRoutes: () => this.readRoutes(),
      getRoute: (routeId: string) => this.readRoute(routeId),
      sampleTerrain: (x: number, z: number) => this.readTerrain(x, z),
      listAnchors: () => this.readAnchors(),
      queryObjects: (bounds: WorldBoundsV1) => this.readObjects(bounds),
    });

    const entities: EntityAPIV1 = Object.freeze({
      spawn: (prefabId: string, transform: EntityTransformV1, props?: Readonly<Record<string, unknown>>) =>
        this.spawnEntity(prefabId, transform, props),
      update: (entityId: string, patch: EntityPatchV1) => this.updateEntity(entityId, patch),
      get: (entityId: string) => this.getEntity(entityId),
      query: (filter?: Readonly<{ prefabId?: string }>) => this.queryEntities(filter),
      destroy: (entityId: string) => this.destroyEntity(entityId),
    });

    const events: EventAPIV1 = Object.freeze({
      on: <K extends GameEventTypeV1>(type: K, handler: (payload: GameEventMapV1[K]) => void) =>
        this.subscribe(type, handler),
    });

    const input: InputAPIV1 = Object.freeze({
      actions: () => {
        this.require("input.read");
        return this.inputValue;
      },
      action: (name: string) => {
        this.require("input.read");
        return this.actionTracker.action(name);
      },
      actionMapped: (name: string) => {
        this.require("input.read");
        return this.actionTracker.actionMapped(name);
      },
      onAction: (name: string, handler: (pressed: boolean, value: number) => void) => {
        this.require("input.read");
        if (this.disposed || this.disposing) return () => {};
        return this.actionTracker.onAction(name, handler);
      },
    });

    const ui: UiAPIV1 = Object.freeze({
      setHud: (snapshot: Readonly<Record<string, unknown>>) => this.setHud(snapshot),
      setActions: (actions: readonly UiActionV1[]) => this.setActions(actions),
    });

    const audio: AudioAPIV1 = Object.freeze({
      play: (assetId: string, options?: Readonly<{ volume?: number; loop?: boolean }>) =>
        this.playAudio(assetId, options),
      stop: (assetId: string) => this.stopAudio(assetId),
    });

    const clock = Object.freeze({
      fixedDtSeconds: this.fixedDtSeconds,
      nowMs: () => this.now(),
      activeRunMs: () => this.activeRunMs(),
    });

    const random = Object.freeze({
      next: () => this.rng.next(),
      int: (minInclusive: number, maxExclusive: number) => this.rng.int(minInclusive, maxExclusive),
    });

    return Object.freeze({
      world,
      entities,
      events,
      input,
      ui,
      audio,
      clock,
      random,
      onFixedUpdate: (fn: (dtSeconds: number) => void) => this.addFixedHandler(fn),
      onDispose: (fn: () => void) => this.addDisposer(fn),
      finish: (outcome: GameOutcomeV1, reason?: string) => this.finish(outcome, reason),
      ...(this.physicsApi ? { physics: this.physicsApi } : {}),
      ...(this.kernelCollisionApi ? { kernelCollision: this.kernelCollisionApi } : {}),
      ...(this.cameraApi ? { camera: this.cameraApi } : {}),
      ...(this.supportApi ? { support: this.supportApi } : {}),
      ...(this.kernelSupportApi ? { kernelSupport: this.kernelSupportApi } : {}),
    });
  }

  private addFixedHandler(fn: (dtSeconds: number) => void): UnsubscribeV1 {
    if (typeof fn !== "function") {
      throw new GameSdkError("game_argument_invalid", "onFixedUpdate() expects a function.");
    }
    if (this.disposed || this.disposing) return () => {};
    this.fixedHandlers.push(fn);
    return () => {
      const index = this.fixedHandlers.indexOf(fn);
      if (index >= 0) this.fixedHandlers.splice(index, 1);
    };
  }

  private addDisposer(fn: () => void): UnsubscribeV1 {
    if (typeof fn !== "function") {
      throw new GameSdkError("game_argument_invalid", "onDispose() expects a function.");
    }
    if (this.disposed || this.disposing) return () => {};
    this.disposers.push(fn);
    return () => {
      const index = this.disposers.indexOf(fn);
      if (index >= 0) this.disposers.splice(index, 1);
    };
  }

  private subscribe<K extends GameEventTypeV1>(
    type: K,
    handler: (payload: GameEventMapV1[K]) => void,
  ): UnsubscribeV1 {
    if (!isEventType(type)) {
      throw new GameSdkError("game_argument_invalid", `Unknown event "${String(type)}".`);
    }
    if (typeof handler !== "function") {
      throw new GameSdkError("game_argument_invalid", "events.on() expects a handler function.");
    }
    if (this.disposed || this.disposing) return () => {};
    let handlers = this.listeners.get(type);
    if (!handlers) {
      handlers = new Set<EventHandlerV1>();
      this.listeners.set(type, handlers);
    }
    const wrapped: EventHandlerV1 = (payload) => handler(payload as GameEventMapV1[K]);
    handlers.add(wrapped);
    return () => {
      handlers.delete(wrapped);
    };
  }

  private require(
    permission: GamePermissionV1,
    surface = "capability",
    navigationMode?: "surface" | "volume",
  ): void {
    if (this.disposed) {
      throw new GameSdkError("game_runtime_fault", "The run is already disposed.");
    }
    if (!this.permissions.has(permission)) {
      throw new GameSdkError(
        "game_permission_denied",
        `The manifest does not grant "${permission}".`,
        "runtime",
        "Declare the permission in game.manifest.json, rebuild, and re-run.",
      );
    }
    this.authorizePermission?.(permission, surface, navigationMode);
  }

  private readCity(): CitySnapshotV1 {
    this.require("world.read");
    if (this.cityCache === null) this.cityCache = cloneJson(this.worldSource.city(), "city", 8192, "game_runtime_fault");
    return this.cityCache;
  }

  private readRoutes(): readonly RouteV1[] {
    this.require("roads.read");
    if (this.routesCache === null) this.routesCache = cloneJson(this.worldSource.listRoutes(), "routes", 65536, "game_runtime_fault");
    return this.routesCache;
  }

  private readRoute(routeId: string): RouteV1 {
    this.require("roads.read");
    if (typeof routeId !== "string" || routeId.length === 0) {
      throw new GameSdkError("game_argument_invalid", "getRoute() expects a route id.");
    }
    const route = this.worldSource.getRoute(routeId);
    if (!route) {
      throw new GameSdkError(
        "game_world_object_missing",
        `Route "${routeId}" does not exist in this City revision.`,
        "runtime",
        "List routes with world.listRoutes() instead of assuming an id.",
      );
    }
    return cloneJson(route, `route "${routeId}"`, 65536, "game_runtime_fault");
  }

  private readTerrain(x: number, z: number): { height: number; normal: readonly [number, number, number]; walkable: boolean } {
    this.require("terrain.sample");
    for (const [label, value] of [
      ["x", x],
      ["z", z],
    ] as const) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new GameSdkError("game_argument_invalid", `sampleTerrain() expects a finite ${label}.`);
      }
    }
    const sample = this.worldSource.sampleTerrain(x, z);
    if (!sample) {
      throw new GameSdkError("game_world_object_missing", "Terrain is unavailable at this position.");
    }
    return cloneJson(sample, "terrain sample", 1024, "game_runtime_fault");
  }

  private readAnchors(): readonly WorldAnchorV1[] {
    this.require("world.read");
    if (this.anchorsCache === null) this.anchorsCache = cloneJson(this.worldSource.listAnchors(), "anchors", 65536, "game_runtime_fault");
    return this.anchorsCache;
  }

  private readObjects(bounds: WorldBoundsV1): readonly WorldObjectV1[] {
    this.require("world.read");
    const checked = readBounds(bounds, "bounds");
    const objects = this.worldSource.queryObjects(checked);
    if (!Array.isArray(objects)) {
      throw new GameSdkError("game_runtime_fault", "World source returned a non-array object query.");
    }
    return cloneJson(objects.slice(0, OBJECT_QUERY_LIMIT), "world objects", 65536, "game_runtime_fault");
  }

  private spawnEntity(
    prefabId: string,
    transform: EntityTransformV1,
    props?: Readonly<Record<string, unknown>>,
  ): string {
    this.require("entities.write.owned");
    if (typeof prefabId !== "string" || prefabId.length === 0) {
      throw new GameSdkError("game_argument_invalid", "spawn() expects a prefab id.");
    }
    const asset = this.assets.get(prefabId);
    if (!asset || asset.type !== "model/glb") {
      throw new GameSdkError(
        "game_asset_invalid",
        `Prefab "${prefabId}" is not a model/glb asset declared by the manifest.`,
        "runtime",
        "Declare the prefab under assets[] with type model/glb.",
      );
    }
    const snapshot = this.entities.spawn(prefabId, transform, props);
    this.counters.spawns += 1;
    this.render?.spawn(snapshot);
    return snapshot.id;
  }

  private updateEntity(entityId: string, patch: EntityPatchV1): EntitySnapshotV1 {
    this.require("entities.write.owned");
    const snapshot = this.entities.update(entityId, patch);
    this.render?.update(snapshot);
    return snapshot;
  }

  private getEntity(entityId: string): EntitySnapshotV1 {
    this.require("entities.write.owned");
    return this.entities.get(entityId);
  }

  private queryEntities(filter?: EntityQueryV1): readonly EntitySnapshotV1[] {
    this.require("entities.write.owned");
    let prefabId: string | undefined;
    let within: { center: Vec3V1; radiusUnits: number } | undefined;
    if (filter !== undefined) {
      if (!isPlainRecord(filter)) {
        throw new GameSdkError("game_argument_invalid", "query() filter must be an object.");
      }
      if (filter.prefabId !== undefined && typeof filter.prefabId !== "string") {
        throw new GameSdkError("game_argument_invalid", "query() prefabId must be a string.");
      }
      prefabId = filter.prefabId;
      // 范围过滤(RUN-04 W4-P4):withinMeters 以**米**表达(公共边界单位),
      // 实体表存的是场景布局单位,换算只在宿主这一处发生——与 physics 面同一
      // 单位纪律。只做有界距离过滤,不引入格子语义(I4-03)。
      const range = (filter as EntityQueryV1).withinMeters;
      if (range !== undefined) {
        if (!isPlainRecord(range)) {
          throw new GameSdkError("game_argument_invalid", "query() withinMeters must be an object.");
        }
        const { center, radius } = range as Record<string, unknown>;
        if (!Array.isArray(center) || center.length !== 3 || !center.every((v) => typeof v === "number" && Number.isFinite(v))) {
          throw new GameSdkError("game_argument_invalid", "query() withinMeters.center must be a finite [x, y, z] in meters.");
        }
        if (typeof radius !== "number" || !Number.isFinite(radius) || radius < 0) {
          throw new GameSdkError("game_argument_invalid", "query() withinMeters.radius must be a finite non-negative number in meters.");
        }
        within = { center: [m(center[0] as number), m(center[1] as number), m(center[2] as number)], radiusUnits: m(radius) };
      }
    }
    const found = this.entities.query(prefabId);
    if (within === undefined) return found;
    const maxDistanceSq = within.radiusUnits * within.radiusUnits;
    return found.filter((entity) => {
      const [x, y, z] = entity.transform.position;
      const dx = x - within.center[0];
      const dy = y - within.center[1];
      const dz = z - within.center[2];
      return dx * dx + dy * dy + dz * dz <= maxDistanceSq;
    });
  }

  private destroyEntity(entityId: string): boolean {
    this.require("entities.write.owned");
    if (typeof entityId !== "string" || entityId.length === 0) {
      throw new GameSdkError("game_argument_invalid", "destroy() expects an entity id.");
    }
    const destroyed = this.entities.destroy(entityId);
    if (destroyed) {
      this.counters.destroys += 1;
      this.render?.destroy(entityId);
    }
    return destroyed;
  }

  private setHud(snapshot: Readonly<Record<string, unknown>>): void {
    this.require("ui.hud");
    if (!isPlainRecord(snapshot)) {
      throw new GameSdkError("game_argument_invalid", "setHud() expects a plain object.");
    }
    const next = cloneJson(snapshot, "hud", this.hudByteLimit);
    const previous = this.hudValue === null ? "" : JSON.stringify(this.hudValue);
    if (previous === JSON.stringify(next)) return;
    this.hudValue = next;
    this.counters.hudUpdates += 1;
  }

  /**
   * Declares the clickable HUD actions (RUN-04 W4-P3, D4-06). Whole-table
   * replacement: every call overwrites the previous table, an empty table
   * clears it. The **ids are game-defined** — the host cannot predefine
   * gameplay verbs — so the host constrains only the shape: at most eight
   * actions, ids and labels of 1..64 characters, `enabled` a boolean when
   * present. Clicks come back as `ui.action` events carrying the id
   * verbatim; the host never interprets them. Reuses the `ui.hud` gate —
   * no new permission.
   */
  private setActions(actions: readonly UiActionV1[]): void {
    this.require("ui.hud");
    if (!Array.isArray(actions)) {
      throw new GameSdkError("game_argument_invalid", "setActions() expects an array.");
    }
    if (actions.length > MAX_UI_ACTIONS) {
      throw new GameSdkError("game_argument_invalid", `setActions() accepts at most ${MAX_UI_ACTIONS} actions.`);
    }
    const next: UiActionV1[] = [];
    for (const action of actions) {
      if (!isPlainRecord(action)) {
        throw new GameSdkError("game_argument_invalid", "setActions() expects plain action objects.");
      }
      const { id, label, enabled } = action as Record<string, unknown>;
      if (typeof id !== "string" || id.length === 0 || id.length > MAX_UI_ACTION_ID_LENGTH) {
        throw new GameSdkError("game_argument_invalid", `setActions() ids must be strings of 1..${MAX_UI_ACTION_ID_LENGTH} characters.`);
      }
      if (typeof label !== "string" || label.length === 0 || label.length > MAX_UI_ACTION_LABEL_LENGTH) {
        throw new GameSdkError("game_argument_invalid", `setActions() labels must be strings of 1..${MAX_UI_ACTION_LABEL_LENGTH} characters.`);
      }
      if (enabled !== undefined && typeof enabled !== "boolean") {
        throw new GameSdkError("game_argument_invalid", "setActions() enabled must be a boolean when present.");
      }
      next.push(Object.freeze({ id, label, ...(enabled !== undefined ? { enabled } : {}) }));
    }
    const previous = this.actionsValue === null ? "" : JSON.stringify(this.actionsValue);
    const nextValue = Object.freeze(next);
    if (previous === JSON.stringify(nextValue)) return;
    this.actionsValue = nextValue;
    this.counters.hudUpdates += 1;
  }

  private playAudio(assetId: string, options?: Readonly<{ volume?: number; loop?: boolean }>): void {
    this.require("audio.play.assets");
    const asset = this.assets.get(assetId);
    if (!asset || asset.type !== "audio") {
      throw new GameSdkError(
        "game_asset_invalid",
        `Audio "${assetId}" is not an audio asset declared by the manifest.`,
      );
    }
    const volume = options?.volume ?? 1;
    if (typeof volume !== "number" || !Number.isFinite(volume) || volume < 0 || volume > 1) {
      throw new GameSdkError("game_argument_invalid", "audio.play() volume must be between 0 and 1.");
    }
    const loop = options?.loop ?? false;
    if (typeof loop !== "boolean") {
      throw new GameSdkError("game_argument_invalid", "audio.play() loop must be a boolean.");
    }
    if (!this.audioState.has(assetId) && this.audioState.size >= MAX_AUDIO_KEYS) {
      throw new GameSdkError("game_argument_invalid", `At most ${MAX_AUDIO_KEYS} audio assets may play at once.`);
    }
    this.audioState.set(assetId, Object.freeze({ volume, loop }));
    this.counters.audioPlays += 1;
  }

  private stopAudio(assetId: string): void {
    this.require("audio.play.assets");
    this.audioState.delete(assetId);
  }

  private requireStatus(action: string, allowed: readonly CodeGameHostStatusV1[]): void {
    if (!allowed.includes(this.statusValue)) {
      throw new GameSdkError(
        "game_argument_invalid",
        `${action}() requires status ${allowed.join(" or ")} (current: ${this.statusValue}).`,
      );
    }
  }

  private fail(error: unknown, stage: "prepare" | "runtime" = "runtime"): GameSdkError {
    const sdkError = asGameSdkError(error, "game_runtime_fault", stage);
    this.counters.errors += 1;
    this.diagnosticsList.push(sdkError.toDiagnostic(this.runId));
    if (this.statusValue !== "failed" && this.statusValue !== "disposed") this.statusValue = "failed";
    this.disposeInternal("failed");
    return sdkError;
  }

  /**
   * Single cleanup path. Game cleanups run before the host destroys entities so
   * a disposer can still read its own entities; the setup-returned disposer runs
   * last, after every individual onDispose handler.
   */
  private disposeInternal(reason: string): void {
    if (this.disposed || this.disposing) return;
    this.disposing = true;
    this.reasonValue = this.reasonValue ?? reason;

    for (const disposer of this.disposers.splice(0).reverse()) {
      this.runCleanup(disposer);
    }
    this.disposers.length = 0;
    if (this.finalDisposer !== null) {
      const final = this.finalDisposer;
      this.finalDisposer = null;
      this.runCleanup(final);
    }

    // The camera goes back to the host before the entities it may follow
    // are destroyed: a run never leaves the camera attached (SPEC I-5).
    if (this.cameraPort !== null) {
      try {
        this.cameraPort.release();
      } catch (error) {
        this.counters.errors += 1;
        this.diagnosticsList.push(
          asGameSdkError(error, "game_runtime_fault").toDiagnostic(this.runId),
        );
      }
    }

    for (const snapshot of this.entities.drain()) {
      try {
        this.render?.destroy(snapshot.id);
      } catch (error) {
        this.counters.errors += 1;
        this.diagnosticsList.push(
          asGameSdkError(error, "game_runtime_fault").toDiagnostic(this.runId),
        );
      }
    }

    this.fixedHandlers.length = 0;
    this.listeners.clear();
    this.audioState.clear();
    this.actionTracker.clear();
    this.inputValue = Object.freeze({});
    this.disposing = false;
    this.disposed = true;
  }

  private runCleanup(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.counters.errors += 1;
      this.diagnosticsList.push(asGameSdkError(error, "game_runtime_fault").toDiagnostic(this.runId));
    }
  }
}

function validateFixedDt(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 0.25) {
    throw new GameSdkError("game_argument_invalid", "fixedDtSeconds must be a finite number in (0, 0.25].");
  }
  return value;
}

function validateHudLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 256 || value > 65536) {
    throw new GameSdkError("game_argument_invalid", "hudByteLimit must be an integer from 256 to 65536.");
  }
  return value;
}

function validateRunId(value: string | undefined, seed: number): string {
  if (value === undefined) return `run-${seed.toString(16)}`;
  if (typeof value !== "string" || value.length === 0 || value.length > 64) {
    throw new GameSdkError("game_argument_invalid", "runId must be a non-empty string of at most 64 characters.");
  }
  return value;
}

const CAMERA_MODES: readonly CameraFollowOptionsV1["mode"][] = ["chase", "orbit", "first-person"];

/** Validates a follow request: a run-owned entity plus a bounded option set.
 * The host still owns the camera, so an out-of-range option is a game bug,
 * not something to silently clamp. */
function validateCameraFollow(
  entityId: string,
  options?: CameraFollowOptionsV1,
): Readonly<{ entityId: string; options: CameraFollowOptionsV1 }> {
  if (typeof entityId !== "string" || entityId.length === 0 || entityId.length > 64) {
    throw new GameSdkError("game_argument_invalid", "follow() expects a run-owned entity id.");
  }
  if (options === undefined) {
    return Object.freeze({ entityId, options: Object.freeze({}) });
  }
  if (!isPlainRecord(options)) {
    throw new GameSdkError("game_argument_invalid", "follow() options must be an object.");
  }
  const mode = options.mode;
  if (mode !== undefined && !CAMERA_MODES.includes(mode)) {
    throw new GameSdkError("game_argument_invalid", 'follow() mode must be "chase", "orbit" or "first-person".');
  }
  const distanceMeters = options.distanceMeters;
  if (distanceMeters !== undefined && !isBoundedNumber(distanceMeters, 0, 1_000)) {
    throw new GameSdkError("game_argument_invalid", "follow() distanceMeters must be between 0 and 1000.");
  }
  const heightMeters = options.heightMeters;
  if (heightMeters !== undefined && !isBoundedNumber(heightMeters, -1_000, 1_000)) {
    throw new GameSdkError("game_argument_invalid", "follow() heightMeters must be between -1000 and 1000.");
  }
  const damping = options.damping;
  if (damping !== undefined && !isBoundedNumber(damping, 0, 1)) {
    throw new GameSdkError("game_argument_invalid", "follow() damping must be between 0 and 1.");
  }
  const collisionAvoidance = options.collisionAvoidance;
  if (collisionAvoidance !== undefined && typeof collisionAvoidance !== "boolean") {
    throw new GameSdkError("game_argument_invalid", "follow() collisionAvoidance must be a boolean.");
  }
  return Object.freeze({
    entityId,
    options: Object.freeze({
      ...(mode !== undefined ? { mode } : {}),
      ...(distanceMeters !== undefined ? { distanceMeters } : {}),
      ...(heightMeters !== undefined ? { heightMeters } : {}),
      ...(damping !== undefined ? { damping } : {}),
      ...(collisionAvoidance !== undefined ? { collisionAvoidance } : {}),
    }),
  });
}

/** Validates a look-at request: an entity, an offset, or both. A look-at
 * without any target is a game bug, not a no-op. */
function validateCameraLookAt(target: CameraLookAtTargetV1): CameraLookAtTargetV1 {
  if (!isPlainRecord(target)) {
    throw new GameSdkError("game_argument_invalid", "lookAt() expects an object.");
  }
  const entityId = target.entityId;
  if (entityId !== undefined && (typeof entityId !== "string" || entityId.length === 0 || entityId.length > 64)) {
    throw new GameSdkError("game_argument_invalid", "lookAt() entityId must be a non-empty string of at most 64 characters.");
  }
  const offset = target.offset;
  if (offset !== undefined) {
    if (!Array.isArray(offset) || offset.length !== 3) {
      throw new GameSdkError("game_argument_invalid", "lookAt() offset must be three numbers.");
    }
    for (const value of offset) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new GameSdkError("game_argument_invalid", "lookAt() offset must be three finite numbers.");
      }
    }
  }
  if (entityId === undefined && offset === undefined) {
    throw new GameSdkError("game_argument_invalid", "lookAt() needs an entity or an offset.");
  }
  return Object.freeze({
    ...(entityId !== undefined ? { entityId } : {}),
    ...(offset !== undefined ? { offset: Object.freeze([offset[0], offset[1], offset[2]] as Vec3V1) } : {}),
  });
}

function isBoundedNumber(value: unknown, min: number, max: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function boundReason(value: string): string {
  if (typeof value !== "string") {
    throw new GameSdkError("game_argument_invalid", "reason must be a string.");
  }
  const trimmed = value.trim();
  return trimmed.length > 120 ? `${trimmed.slice(0, 119)}…` : trimmed;
}

/** Manifest-validating factory. MCP receives JSON, so the unknown input must be
 * checked here rather than trusted through a type assertion. */
export function createCodeGameHostV1(
  manifestInput: unknown,
  options: Omit<CodeGameHostOptionsV1, "manifest">,
): CodeGameHostV1 {
  const parsed = validateCodeGameManifestV1(manifestInput);
  if (!parsed.ok) {
    const first = parsed.diagnostics[0];
    throw new GameSdkError(
      first?.code ?? "game_manifest_invalid",
      first?.message ?? "Invalid code game manifest.",
      "static",
    );
  }
  return new CodeGameHostV1({ ...options, manifest: parsed.value });
}
