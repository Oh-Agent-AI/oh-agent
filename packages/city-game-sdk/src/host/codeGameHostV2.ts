import type {
  PlayerScopeV1,
  RoadEdgeDtoV2,
} from "@oh-agent/city-sdk/contracts";
import { defineGameV2, type DialogueAPIV1, type GameAbortSignalV1, type GameContextV2, type GameDefinitionV2, type GameStorageAPIV1, type StoryEventAPIV1, type WorldAPIV2 } from "../api/v2";
import type { BattleWorldIdentityV1, GameContextV1, GameEventMapV1, GameEventTypeV1, WorldAnchorV1, WorldBoundsV1 } from "../api/types";
import { evaluateGameInvocation, type GameAccessV1, type HostGrantV1 } from "../protocol/access";
import { GameSdkError } from "../protocol/errors";
import type { GamePermissionV2 } from "../protocol/permissions";
import { validateCodeGameManifestV2, type CodeGameManifestV2 } from "../protocol/manifestV2";
import { assertJsonSafe, cloneJson, utf8Length } from "./json";
import { CodeGameHostV1, createCodeGameHostV1 } from "./codeGameHost";
import type { CameraPortV1, CodeGameHostOptionsV1, GameTelemetryV1, KernelCollisionProviderV1, PhysicsProviderV1, RunClockV1, SupportProviderV1 } from "./types";
import { MAX_BATTLE_SITE_BYTES, MAX_BATTLE_SITES, type BattleAPIV2, type BattleSiteBatchV1 } from "../api/v2";
import type { SemanticActionMapV1 } from "../api/actions";

export type CodeGameHostStatusV2 =
  | "created" | "preparing" | "ready" | "running" | "paused"
  | "stopping" | "stopped" | "finished" | "failed" | "cancelled" | "disposed";

export type CodeGameHostOptionsV2 = Readonly<{
  manifest: CodeGameManifestV2;
  world: WorldAPIV2;
  seed: number;
  runId: string;
  access: GameAccessV1;
  grant: HostGrantV1<PlayerScopeV1>;
  playerScope?: PlayerScopeV1;
  fixedDtSeconds?: number;
  nowMs?: () => number;
  /** 已派生的战场候选批次(RUN-04 W4-A/D4-03 候选 C):候选连同其派生自的冻结
   *  世界身份一起交给宿主;宿主在 prepare() 里把 world 与本 Run 冻结世界头
   *  逐字段比对(H3/I4-08),不一致即在游戏 setup 之前显式拒绝。缺省/空表 →
   *  ctx.battle 缺席,游戏必须 feature-detect(I4-06:不可用即显式)。 */
  battleSites?: BattleSiteBatchV1;
  render?: CodeGameHostOptionsV1["render"];
  hudByteLimit?: number;
  cleanupTimeoutMs?: number;
  story?: StoryEventAPIV1;
  dialogue?: DialogueAPIV1;
  storage?: GameStorageAPIV1;
  /** Frozen static solid set behind the public `physics` surface. Omit it and
   * `context.physics` is absent; the game must feature-detect it. */
  physics?: PhysicsProviderV1;
  /** Trusted layout-unit kernel face over the SAME frozen index (RUN-03 W3-A,
   * D3-12 route B). Omit it and `context.kernelCollision` is absent: the game
   * must feature-detect it and fail closed. */
  kernelCollision?: KernelCollisionProviderV1;
  /** Host-owned camera port behind the public `camera` surface. Omit it and
   * `context.camera` is absent; the game must feature-detect it. */
  camera?: CameraPortV1;
  /** Frozen support surface behind the public `support` face (RUN-03
   * W3-B). Omit it and `context.support` is absent; the game must
   * feature-detect it and fail closed. */
  support?: SupportProviderV1;
  /** Host-owned semantic action map (RUN-02 W-F). Defaults to
   * `DEFAULT_SEMANTIC_ACTION_MAP_V1`. */
  actionMap?: SemanticActionMapV1;
  /** Host-owned monotonic run clock (RUN-02 W-F). */
  runClock?: RunClockV1;
}>;

export class CodeGameHostV2 {
  readonly manifest: CodeGameManifestV2;
  readonly runId: string;

  private readonly options: CodeGameHostOptionsV2;
  private readonly inner: CodeGameHostV1;
  private readonly controller = new RunAbortController();
  private readonly disposers: Array<() => void | Promise<void>> = [];
  private startHandler: ((context: { signal: GameAbortSignalV1 }) => Promise<void>) | null = null;
  private startPromise: Promise<void> | null = null;
  private cleanupPromise: Promise<void> | null = null;
  private dialogueOpen = false;
  private statusValue: CodeGameHostStatusV2 = "created";

  constructor(options: CodeGameHostOptionsV2) {
    const parsed = validateCodeGameManifestV2(options.manifest);
    if (!parsed.ok) throw new GameSdkError("game_manifest_invalid", parsed.diagnostics[0]?.message ?? "Invalid V2 manifest.", "static");
    const declared = [...parsed.value.permissions].sort();
    const requested = [...options.access.requestedPermissions].sort();
    if (declared.length !== requested.length || declared.some((permission, index) => permission !== requested[index])) {
      throw new GameSdkError("game_permission_denied", "Access permissions do not match the game manifest.", "prepare");
    }
    this.options = { ...options, manifest: parsed.value };
    this.manifest = parsed.value;
    this.runId = options.runId;
    this.inner = createCodeGameHostV1(v1Manifest(this.manifest), {
      world: createV1WorldFromV2(options.world),
      seed: options.seed,
      runId: options.runId,
      fixedDtSeconds: options.fixedDtSeconds,
      nowMs: options.nowMs,
      render: options.render,
      hudByteLimit: options.hudByteLimit,
      physics: options.physics,
      kernelCollision: options.kernelCollision,
      camera: options.camera,
      support: options.support,
      actionMap: options.actionMap,
      runClock: options.runClock,
      authorizePermission: (permission, surface, navigationMode) =>
        this.checkPermission(permission, surface, navigationMode),
    });
  }

  get status(): CodeGameHostStatusV2 {
    return this.statusValue;
  }

  async prepare(definition: GameDefinitionV2): Promise<void> {
    if (this.statusValue !== "created") throw new GameSdkError("game_argument_invalid", "prepare() requires a new V2 host.", "prepare");
    const checked = defineGameV2(definition);
    if (checked.id !== this.manifest.gameId) throw new GameSdkError("game_entry_invalid", "The V2 bundle id does not match the manifest.", "prepare");
    // H3 / I4-08:候选批次的身份与预算核验先于游戏 setup——不一致的候选绝不
    // 能进到游戏面前才被发现。与其余前置检查同一位置:拒绝时宿主仍停在 created。
    this.assertBattleSiteBatch();
    this.statusValue = "preparing";
    const context = this.createContext();
    await this.inner.prepare({
      id: checked.id,
      setup: (_legacyContext: GameContextV1) => {
        checked.setup(context);
      },
    });
    if (this.controller.signal.aborted) throw new GameSdkError("game_run_cancelled", "The V2 run was cancelled during prepare.", "prepare");
    this.statusValue = "ready";
  }

  async start(): Promise<void> {
    if (this.statusValue !== "ready") throw new GameSdkError("game_argument_invalid", "start() requires a prepared V2 host.", "prepare");
    this.statusValue = "running";
    this.inner.start();
    const handler = this.startHandler;
    if (!handler) return;
    this.startPromise = handler({ signal: this.controller.signal });
    try {
      await this.startPromise;
      if (this.statusValue === "running" || this.statusValue === "paused") this.statusValue = "finished";
    } catch (error) {
      this.statusValue = this.controller.signal.aborted ? "cancelled" : "failed";
      await this.cleanup();
      throw error;
    }
    await this.cleanup();
  }

  step(): void {
    if (this.statusValue !== "running") return;
    this.inner.step();
    if (this.inner.status === "finished") this.statusValue = "finished";
    else if (this.inner.status === "failed") this.statusValue = "failed";
  }

  pause(): void {
    if (this.statusValue !== "running") return;
    this.statusValue = "paused";
    this.inner.pause();
  }

  resume(): void {
    if (this.statusValue !== "paused") return;
    this.statusValue = "running";
    this.inner.resume();
  }

  async stop(): Promise<void> {
    if (this.statusValue === "stopped" || this.statusValue === "disposed") return;
    this.controller.abort();
    this.statusValue = "stopping";
    if (this.startPromise) await settleWithTimeout(this.startPromise, this.options.cleanupTimeoutMs ?? 1_000);
    await this.cleanup();
    this.statusValue = "stopped";
  }

  async dispose(): Promise<void> {
    if (this.statusValue === "disposed") return;
    this.controller.abort();
    if (this.startPromise) await settleWithTimeout(this.startPromise, this.options.cleanupTimeoutMs ?? 1_000);
    await this.cleanup();
    this.statusValue = "disposed";
  }

  telemetry(): Omit<GameTelemetryV1, "status"> & { status: CodeGameHostStatusV2 } {
    return Object.freeze({ ...this.inner.telemetry(), status: this.statusValue });
  }

  /** Host-side input push (PR08 automated playtest). Delegates to the V1 host's
   * bounded normalization (≤32 scalar keys, run-scoped, cleared on dispose) —
   * only the preview host that owns this run may call it; games still read the
   * snapshot through ctx.input.actions() and can never mutate it. */
  setInput(next: Readonly<Record<string, number | boolean>>): void {
    this.inner.setInput(next);
  }

  /** Host-side event injection (RUN-04 W4-P1/D4-05): the engine's pointer
   * picks and the runner-rendered HUD action clicks enter the game through
   * this gate. Only the session that owns this run may call it; the game
   * reads the payloads through ctx.events.on() and can never emit into
   * itself. */
  emit<K extends GameEventTypeV1>(type: K, payload: GameEventMapV1[K]): void {
    this.inner.emit(type, payload);
  }

  private checkPermission(
    permission: GamePermissionV2,
    surface = "capability",
    navigationMode?: "surface" | "volume",
  ): void {
    if (this.controller.signal.aborted) throw new GameSdkError("game_run_cancelled", "The V2 run is cancelled.", "runtime");
    if (!this.manifest.permissions.includes(permission)) {
      throw new GameSdkError("game_permission_denied", `V2 ${surface} access denied: permission-not-requested.`, "runtime");
    }
    const decision = evaluateGameInvocation(permission, {
      runId: this.runId,
      ...(this.options.playerScope ? { playerScope: this.options.playerScope } : {}),
      ...(navigationMode ? { navigationMode } : {}),
    }, this.options.access, this.options.grant);
    if (!decision.ok) throw new GameSdkError("game_permission_denied", `V2 ${surface} access denied: ${decision.reason}.`, "runtime");
  }

  private async cleanup(): Promise<void> {
    if (this.cleanupPromise) return this.cleanupPromise;
    this.cleanupPromise = (async () => {
      for (const disposer of this.disposers.splice(0).reverse()) {
        try {
          await settleWithTimeout(Promise.resolve().then(disposer), this.options.cleanupTimeoutMs ?? 1_000);
        } catch {
          // Cleanup is best effort after cancellation; the inner host still releases its resources.
        }
      }
      if (this.dialogueOpen) {
        this.dialogueOpen = false;
        try { this.options.dialogue?.close(); } catch { /* dialogue cleanup remains best effort */ }
      }
      this.inner.dispose();
    })();
    return this.cleanupPromise;
  }

  /**
   * H3 / I4-08 世界身份绑定 + 候选预算(RUN-04 W4-A/D4-03 候选 C)。宿主在
   * prepare() 里、游戏 setup 之前核验候选批次:
   *  - 预算不变:候选 ≤ MAX_BATTLE_SITES 份,每份 JSON ≤ MAX_BATTLE_SITE_BYTES;
   *  - 批次声明的 world 身份逐字段比对**交给本 Run 的那座冻结世界**
   *    (`world.header()` 的 cityId / cityRevision / snapshotDigest)。任何可比对
   *    字段不一致都显式拒绝(`game_world_revision_conflict`,P0 §9.2 的稳定码),
   *    绝不把别的城派生的候选当成这一座城的战场。批次自己缺身份字段 = 形状不
   *    合格,显式拒绝;冻结头供不出某个身份字段时不臆造:该字段不比对,其余
   *    字段照常核验,一个字段都比不了同样拒绝(核验不了就不算绑定)。
   */
  private assertBattleSiteBatch(): void {
    const batch = this.options.battleSites;
    if (!batch) return;
    if (batch.sites.length > MAX_BATTLE_SITES) {
      throw new GameSdkError("game_ui_budget_exceeded",
        `Battle site batch carries ${batch.sites.length} candidates; at most ${MAX_BATTLE_SITES} are allowed.`, "prepare");
    }
    for (const candidate of batch.sites) {
      const label = `battle site "${candidate.id}"`;
      assertJsonSafe(candidate, label);
      let text: string;
      try { text = JSON.stringify(candidate); } catch {
        throw new GameSdkError("game_argument_invalid", `${label} is not serializable.`, "prepare");
      }
      if (utf8Length(text) > MAX_BATTLE_SITE_BYTES) {
        throw new GameSdkError("game_runtime_fault", `${label} exceeds the ${MAX_BATTLE_SITE_BYTES} byte budget.`, "prepare");
      }
    }
    // 同一个 WorldAPIV2 实例就是经权限包装交给游戏的那个世界:宿主从这里读
    // 冻结头,与批次身份比对。
    const header = this.options.world.header();
    const skipped: string[] = [];
    let compared = 0;
    const mismatch = (field: string, declared: unknown, frozen: unknown, reason: string): GameSdkError =>
      new GameSdkError("game_world_revision_conflict",
        `Battle site batch was not derived from the frozen world: ${field} ${JSON.stringify(declared)} != frozen ${JSON.stringify(frozen)}${reason ? ` (${reason})` : ""}.`,
        "prepare");
    for (const [field, declared, frozen] of [
      ["cityId", batch.world.cityId, header.cityId],
      ["cityRevision", batch.world.cityRevision, header.cityRevision],
      ["snapshotDigest", batch.world.snapshotDigest, header.snapshotDigest],
    ] as const) {
      if (declared === undefined) {
        throw new GameSdkError("game_argument_invalid",
          `Battle site batch world identity is missing "${field}"; candidates must be bound to the frozen world.`, "prepare");
      }
      if (frozen === undefined) {
        // 冻结头供不出这个字段就不比对、不臆造;如实留痕,其余字段照常核验。
        skipped.push(field);
        continue;
      }
      compared += 1;
      if (declared !== frozen) throw mismatch(field, declared, frozen, skipped.length ? `also unverifiable here: ${skipped.join(", ")}` : "");
    }
    if (compared === 0) {
      throw new GameSdkError("game_world_revision_conflict",
        `Battle site batch world identity could not be verified against the frozen world (unavailable: ${skipped.join(", ")}).`, "prepare");
    }
  }

  private createContext(): GameContextV2 {
    const legacy = this.inner.api;
    const world = grantCheckedWorld(this.options.world, (permission) => this.checkPermission(permission, "world"));
    const story = this.options.story;
    const dialogue = this.options.dialogue;
    const storage = this.options.storage;
    const checkedStorage: GameStorageAPIV1 | undefined = storage ? {
      get: async <T>(key: string) => {
        this.checkPermission("storage.game");
        const result = await storage.get<T>(key);
        this.checkPermission("storage.game");
        return result;
      },
      compareAndSet: async <T>(input: Parameters<GameStorageAPIV1["compareAndSet"]>[0] & { value: T }) => {
        this.checkPermission("storage.game");
        const result = await storage.compareAndSet(input);
        this.checkPermission("storage.game");
        return result;
      },
      delete: async (input) => {
        this.checkPermission("storage.game");
        await storage.delete(input);
        this.checkPermission("storage.game");
      },
    } : undefined;
    const checkedDialogue: DialogueAPIV1 | undefined = dialogue ? {
      open: async (input) => {
        this.checkPermission("ui.dialogue");
        validateDialogueInput(input);
        if (this.dialogueOpen) throw new GameSdkError("game_dialogue_busy", "Only one dialogue may be open per run.", "runtime");
        this.dialogueOpen = true;
        try { return await dialogue.open(input); } finally { this.dialogueOpen = false; }
      },
      close: () => {
        this.checkPermission("ui.dialogue");
        this.dialogueOpen = false;
        dialogue.close();
      },
    } : undefined;
    const checkedStory: StoryEventAPIV1 | undefined = story ? {
      resolveLocalTime: (input) => {
        this.checkPermission("time.read");
        return story.resolveLocalTime(input);
      },
      schedule: (rule, options) => {
        this.checkPermission("story.schedule");
        return story.schedule(rule, options);
      },
      cancel: (ruleId, options) => {
        this.checkPermission("story.schedule");
        return story.cancel(ruleId, options);
      },
      list: () => {
        this.checkPermission("story.schedule");
        return story.list();
      },
    } : undefined;
    // 已派生的战场候选(RUN-04 W4-A/D4-03 候选 C)。身份已在 prepare() 核验;
    // 每次 sites() 调用返回深拷贝:游戏不得原地改宿主数据(与 setHud 同一纪律)。
    const batch = this.options.battleSites;
    const battle: BattleAPIV2 | undefined = batch && batch.sites.length > 0
      ? {
          sites: () => {
            this.checkPermission("world.read", "battle");
            return Object.freeze(batch.sites.map((candidate) => cloneJson(
              candidate,
              `battle site "${candidate.id}"`,
              MAX_BATTLE_SITE_BYTES,
              "game_runtime_fault",
            )));
          },
          worldIdentity: (): BattleWorldIdentityV1 => ({
            cityId: batch.world.cityId,
            cityRevision: batch.world.cityRevision,
            snapshotDigest: batch.world.snapshotDigest,
          }),
        }
      : undefined;
    return Object.freeze({
      ...legacy,
      ...(this.inner.physics ? { physics: this.inner.physics } : {}),
      world,
      ...(battle ? { battle } : {}),
      signal: this.controller.signal,
      onStart: (handler: (context: { signal: GameAbortSignalV1 }) => Promise<void>) => {
        if (this.startHandler) throw new GameSdkError("game_argument_invalid", "A V2 game can register only one onStart handler.", "prepare");
        this.startHandler = handler;
      },
      onDispose: (handler: () => void | Promise<void>) => {
        this.disposers.push(handler);
        return () => {
          const index = this.disposers.indexOf(handler);
          if (index >= 0) this.disposers.splice(index, 1);
        };
      },
      ...(checkedDialogue ? { dialogue: checkedDialogue } : {}),
      ...(checkedStorage ? { storage: checkedStorage } : {}),
      ...(checkedStory ? { story: checkedStory } : {}),
    }) as GameContextV2;
  }
}

export function createCodeGameHostV2(
  manifestInput: unknown,
  options: Omit<CodeGameHostOptionsV2, "manifest">,
): CodeGameHostV2 {
  const parsed = validateCodeGameManifestV2(manifestInput);
  if (!parsed.ok) {
    throw new GameSdkError("game_manifest_invalid", parsed.diagnostics[0]?.message ?? "Invalid V2 manifest.", "static");
  }
  return new CodeGameHostV2({ ...options, manifest: parsed.value });
}

class RunAbortController {
  private readonly listeners = new Set<() => void>();
  readonly signal: GameAbortSignalV1 = {
    aborted: false,
    addEventListener: (_type: "abort", listener: () => void, options?: { once?: boolean }) => {
      if (!options?.once) {
        this.listeners.add(listener);
        return;
      }
      const wrapped = () => {
        this.listeners.delete(wrapped);
        listener();
      };
      this.listeners.add(wrapped);
    },
  };

  abort(): void {
    if (this.signal.aborted) return;
    (this.signal as { aborted: boolean }).aborted = true;
    for (const listener of [...this.listeners]) listener();
    this.listeners.clear();
  }
}

async function settleWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: unknown;
  try {
    await Promise.race([
      promise.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = hostTimers.setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) hostTimers.clearTimeout(timer);
  }
}

function validateDialogueInput(input: Parameters<DialogueAPIV1["open"]>[0]): void {
  const validText = (value: string, max: number) => value.trim().length > 0 && [...value].length <= max;
  if (!input || typeof input !== "object" || !input.speaker || !validText(input.speaker.displayName, 80) || !validText(input.text, 4_000)
    || (input.speaker.residentId !== undefined && !validText(input.speaker.residentId, 128))
    || (input.speaker.portraitAssetId !== undefined && !validText(input.speaker.portraitAssetId, 128))
    || !Array.isArray(input.choices) || input.choices.length < 1 || input.choices.length > 8) {
    throw new GameSdkError("game_argument_invalid", "Dialogue content is missing or exceeds its bounded contract.", "runtime");
  }
  const ids = new Set<string>();
  for (const choice of input.choices) {
    if (!choice || !validText(choice.id, 64) || !validText(choice.label, 160) || ids.has(choice.id)
      || (choice.enabled !== undefined && typeof choice.enabled !== "boolean")) {
      throw new GameSdkError("game_argument_invalid", "Dialogue choices must have unique IDs and bounded labels.", "runtime");
    }
    ids.add(choice.id);
  }
}

function grantCheckedWorld(target: WorldAPIV2, check: (permission: GamePermissionV2) => void): WorldAPIV2 {
  const call = <T>(permission: GamePermissionV2, operation: () => T): T => {
    check(permission);
    return operation();
  };
  const open = (permission: GamePermissionV2, operation: () => Promise<{ read(): Promise<Uint8Array> }>) => {
    check(permission);
    return operation().then((reader) => {
      check(permission);
      return Object.freeze({
        ...reader,
        read: async () => {
          check(permission);
          const bytes = await reader.read();
          check(permission);
          return bytes;
        },
      });
    });
  };
  return Object.freeze({
    header: () => call("world.read", target.header),
    capabilities: () => call("world.read", target.capabilities),
    supports: (capability: Parameters<WorldAPIV2["supports"]>[0]) => call("world.read", () => target.supports(capability)),
    roads: (input: Parameters<WorldAPIV2["roads"]>[0]) => call("roads.read", () => target.roads(input)),
    getRoute: (routeId: string) => call("roads.read", () => target.getRoute(routeId)),
    objects: (input: Parameters<WorldAPIV2["objects"]>[0]) => call("objects.read", () => target.objects(input)),
    anchors: (input: Parameters<WorldAPIV2["anchors"]>[0]) => call("world.read", () => target.anchors(input)),
    volumes: (input: Parameters<WorldAPIV2["volumes"]>[0]) => call("volumes.read", () => target.volumes(input)),
    listSites: (input: Parameters<WorldAPIV2["listSites"]>[0] = {}) => call("sites.read", () => target.listSites(input)),
    listResidents: (input: Parameters<WorldAPIV2["listResidents"]>[0] = {}) => call("residents.read", () => target.listResidents(input)),
    getResident: (id: string) => call("residents.read", () => target.getResident(id)),
    listPlaces: (input: Parameters<WorldAPIV2["listPlaces"]>[0] = {}) => call("places.read", () => target.listPlaces(input)),
    terrainSample: (x: number, z: number) => call("terrain.sample", () => target.terrainSample(x, z)),
    environment: () => call("environment.read", target.environment),
    appearance: () => call("appearance.read", target.appearance),
    openTerrainTile: (id: Parameters<WorldAPIV2["openTerrainTile"]>[0], digest: Parameters<WorldAPIV2["openTerrainTile"]>[1]) =>
      open("world.read", () => target.openTerrainTile(id, digest)),
    openModel: (digest: Parameters<WorldAPIV2["openModel"]>[0]) => open("world.read", () => target.openModel(digest)),
  }) as WorldAPIV2;
}

function v1Manifest(manifest: CodeGameManifestV2) {
  const worldPermissions = new Set<string>(["world.read"]);
  if (manifest.world.requiredCapabilities.includes("roads.graph")) worldPermissions.add("roads.read");
  if (manifest.world.requiredCapabilities.includes("terrain.heightfield")) worldPermissions.add("terrain.sample");
  for (const permission of manifest.permissions) {
    if (["world.read", "roads.read", "terrain.sample", "entities.write.owned", "input.read", "ui.hud", "audio.play.assets", "camera.control", "navigation.query"].includes(permission)) {
      worldPermissions.add(permission);
    }
  }
  return {
    schemaVersion: 1 as const,
    kind: "code-game" as const,
    gameId: manifest.gameId,
    displayName: manifest.displayName,
    version: manifest.version,
    entry: manifest.entry,
    sdk: { name: "@oh-agent/city-game-sdk" as const, apiMajor: 1 as const },
    world: { requiredCapabilities: [...worldPermissions].filter((value) => ["world.read", "roads.read", "terrain.sample"].includes(value)) },
    permissions: [...worldPermissions],
    limits: manifest.limits,
    assets: manifest.assets,
  };
}

export function createV1WorldFromV2(world: WorldAPIV2): CodeGameHostOptionsV1["world"] {
  return {
    city: () => {
      const header = world.header();
      return { cityId: header.cityId, seed: header.seed, worldRevision: header.revisions.worldRevision, layoutId: null };
    },
    listRoutes: () => allPages((cursor) => world.roads({ limit: 64, ...(cursor ? { cursor } : {}) })).map((road) => ({
      id: road.id,
      points: road.centerline,
    })),
    getRoute: (routeId: string) => {
      try {
        const road: RoadEdgeDtoV2 = world.getRoute(routeId);
        return { id: road.id, points: road.centerline };
      } catch {
        return null;
      }
    },
    sampleTerrain: (x: number, z: number) => {
      try {
        return world.terrainSample(x, z);
      } catch {
        return null;
      }
    },
    listAnchors: () => allPages((cursor) => world.anchors({ limit: 64, ...(cursor ? { cursor } : {}) })).map((anchor) => ({
      id: anchor.id,
      kind: anchor.kind === "checkpoint" ? "zone" : anchor.kind,
      position: anchor.position,
      ...(anchor.radiusMeters !== undefined ? { radiusMeters: anchor.radiusMeters } : {}),
    })) as readonly WorldAnchorV1[],
    queryObjects: (bounds: WorldBoundsV1) => allPages((cursor) => world.objects({ bounds, limit: 64, ...(cursor ? { cursor } : {}) })).map((object) => ({
      id: object.id,
      kind: object.kind,
      position: object.transform.position,
      bounds: object.bounds,
    })),
  };
}

function allPages<T>(read: (cursor?: string) => { items: readonly T[]; nextCursor?: string }): readonly T[] {
  const result: T[] = [];
  let cursor: string | undefined;
  do {
    const page = read(cursor);
    result.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return Object.freeze(result);
}

const hostTimers = globalThis as unknown as {
  setTimeout(handler: () => void, timeoutMs: number): unknown;
  clearTimeout(timer: unknown): void;
};
