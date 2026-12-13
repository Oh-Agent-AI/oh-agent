import test from "node:test";
import assert from "node:assert/strict";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { defineGameV2 } from "@oh-agent/city-game-sdk";
import { createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { createGameAccessV1, type HostGrantV1 } from "@oh-agent/city-game-sdk/protocol";
import { validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { CodeGameRunV2 } from "../src/game/codeGameHost/codeGameSessionV2";
import type { GamePickHitV1 } from "../src/engine/gamePort";
import type { CodeGameActivityCoordinatorV1, CodeGameRenderFactoryV1, CodeGameSceneLeaseV1, CodeGameScenePortV1 } from "../src/game/codeGameHost/codeGameSession";

type Visual = Readonly<{ kind: string }>;
const playerScope = { playerId: "player-v2", kind: "local-profile" } as const;

function manifest() {
  const result = validateCodeGameManifestV2({
    schemaVersion: 2,
    kind: "code-game",
    gameId: "test.session-v2",
    displayName: "Session V2",
    version: "0.1.0",
    entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
    citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: ["world.snapshot"], binding: "capability-based" },
    render: { compatibleProfiles: [] },
    presentation: { supported: ["exclusive"], default: "exclusive" },
    permissions: ["world.read", "entities.write.owned", "input.read", "ui.hud"],
    entries: [{ id: "default", export: "default", presentation: ["exclusive"] }],
    limits: { maxEntities: 4, maxProjectiles: 0 },
    assets: [],
  });
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.diagnostics));
  if (!result.ok) throw new Error("unreachable");
  return result.value;
}

function scene() {
  const state = { acquired: 0, released: 0, attached: 0, detached: 0 };
  let current = true;
  let hook: ((seconds: number) => void) | null = null;
  let pickSink: ((hit: GamePickHitV1) => void) | null = null;
  const lease: CodeGameSceneLeaseV1<Visual> = {
    token: Symbol("scene-v2"),
    isCurrent: () => current,
    setFrameHook: (next) => { hook = next; },
    setPickSink: (sink) => { pickSink = sink; },
    attach: (objects) => { state.attached += objects.length; },
    detach: (objects) => { state.detached += objects.length; },
    release: () => { state.released += 1; },
  };
  return {
    state,
    port: {
      acquireResult: async () => {
        state.acquired += 1;
        return { status: "ready" as const, lease };
      },
    } satisfies CodeGameScenePortV1<Visual>,
    frame: (seconds: number) => hook?.(seconds),
    pick: (hit: GamePickHitV1) => pickSink?.(hit),
    invalidate: () => { current = false; },
  };
}

function coordinator(busy = false) {
  const state = { activated: 0, released: 0 };
  return {
    state,
    coordinator: {
      tryAcquire: () => busy
        ? { ok: false as const, active: { activityId: "driving", phase: "running", runId: 3 } }
        : { ok: true as const, lease: {
          runId: 7,
          activate: () => { state.activated += 1; return true; },
          release: () => { state.released += 1; },
        } },
    } satisfies CodeGameActivityCoordinatorV1,
  };
}

function renderer() {
  const state = { disposed: 0 };
  const factory: CodeGameRenderFactoryV1<Visual> = (lease) => {
    const group: Visual = { kind: "group" };
    lease.attach([group]);
    return {
      port: { spawn: () => undefined, update: () => undefined, destroy: () => undefined },
      dispose: () => {
        state.disposed += 1;
        lease.detach([group]);
      },
    };
  };
  return { state, factory };
}

function options() {
  const game = manifest();
  const grant: HostGrantV1<typeof playerScope> = {
    installationId: "installation-v2",
    runId: "launch-v2",
    playerScope,
    grantedPermissions: game.permissions,
    status: "active",
  };
  return {
    launchId: "launch-v2",
    definition: defineGameV2({
      id: "test.session-v2",
      setup: () => undefined,
    }),
    manifest: game,
    world: createSnapshotWorldAPIV2(compileWorldFixtureV1()),
    seed: 42,
    access: createGameAccessV1(game, ["world.snapshot"], grant),
    grant,
    playerScope,
  };
}

test("V2 session supports fixed-step gameplay and cleans all leases on finish", async () => {
  const sceneFake = scene();
  const activity = coordinator();
  const render = renderer();
  let ticks = 0;
  const run = await CodeGameRunV2.start({
    ...options(),
    definition: defineGameV2({
      id: "test.session-v2",
      setup: (ctx) => {
        ctx.onFixedUpdate(() => {
          ticks += 1;
          if (ticks === 3) ctx.finish("success");
        });
      },
    }),
    scenePort: sceneFake.port,
    coordinator: activity.coordinator,
    createRender: render.factory,
  });
  for (let index = 0; index < 10; index += 1) sceneFake.frame(1 / 60);
  assert.equal(ticks, 3);
  assert.equal(run.host.status, "finished");
  await run.stop("game_finished");
  assert.equal(sceneFake.state.released, 1);
  assert.equal(activity.state.released, 1);
  assert.equal(render.state.disposed, 1);
});

test("RUN-04.1: engine pick hits and HUD action clicks reach the game as events", async () => {
  const sceneFake = scene();
  const activity = coordinator();
  const render = renderer();
  const picked: Array<Record<string, unknown>> = [];
  const actions: string[] = [];
  const run = await CodeGameRunV2.start({
    ...options(),
    definition: defineGameV2({
      id: "test.session-v2",
      setup: (ctx) => {
        ctx.events.on("pick", (payload) => picked.push({ ...payload }));
        ctx.events.on("ui.action", (payload) => actions.push(payload.action));
      },
    }),
    scenePort: sceneFake.port,
    coordinator: activity.coordinator,
    createRender: render.factory,
  });
  // 引擎拾取(D4-05 投递为准)与 Runner 按钮点击(D4-06)都以事件到达游戏:
  // 命中带米制世界坐标;动作 id 由游戏定义、原样回传(宿主不解释)。
  sceneFake.pick({ worldPosition: [2, 0, 4], kind: "ground" });
  run.dispatchUiAction("end-turn");
  run.dispatchUiAction("end-turn");
  assert.deepEqual(picked, [{ worldPosition: [2, 0, 4], kind: "ground" }]);
  assert.deepEqual(actions, ["end-turn", "end-turn"]);
  // run 停止后:拾取出口随租约拆除,点击静默忽略——绝不再投递。
  await run.stop("game_finished");
  sceneFake.pick({ worldPosition: [9, 9, 9], kind: "entity", entityId: "e1" });
  run.dispatchUiAction("end-turn");
  assert.equal(picked.length, 1);
  assert.equal(actions.length, 2);
});

test("a V2 preview that finishes during onStart reports its outcome and releases leases", async () => {
  const sceneFake = scene();
  const activity = coordinator();
  const render = renderer();
  const results: Array<{ reason: string; outcome: string | null }> = [];
  const run = await CodeGameRunV2.start({
    ...options(),
    definition: defineGameV2({
      id: "test.session-v2",
      setup: (ctx) => {
        ctx.onStart(async () => { ctx.finish("success", "preview_complete"); });
      },
    }),
    scenePort: sceneFake.port,
    coordinator: activity.coordinator,
    createRender: render.factory,
    onStop: ({ reason, telemetry }) => results.push({ reason, outcome: telemetry.outcome }),
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(run.isDisposed, true);
  assert.deepEqual(results, [{ reason: "preview_complete", outcome: "success" }]);
  assert.equal(sceneFake.state.released, 1);
  assert.equal(activity.state.released, 1);
  assert.equal(render.state.disposed, 1);
});

test("V2 session is idempotent by launchId", async () => {
  const first = await CodeGameRunV2.start({ ...options(), scenePort: scene().port, coordinator: coordinator().coordinator, createRender: renderer().factory });
  const second = await CodeGameRunV2.start({ ...options(), scenePort: scene().port, coordinator: coordinator().coordinator, createRender: renderer().factory });
  assert.equal(first, second);
  await first.stop();
  await second.stop();
});

test("V2 duplicate launch rejects revoked or substituted identities and changed requests", async () => {
  const initial = options();
  const run = await CodeGameRunV2.start({ ...initial, scenePort: scene().port, coordinator: coordinator().coordinator, createRender: renderer().factory });
  const retry = { ...options(), scenePort: scene().port, coordinator: coordinator().coordinator, createRender: renderer().factory };
  await assert.rejects(CodeGameRunV2.start({ ...retry, grant: { ...retry.grant, status: "revoked" } }), { code: "game_permission_denied" });
  await assert.rejects(CodeGameRunV2.start({ ...retry, grant: { ...retry.grant, installationId: "other-installation" } }), { code: "game_permission_denied" });
  await assert.rejects(CodeGameRunV2.start({ ...retry, seed: retry.seed + 1 }), { code: "game_permission_denied" });
  const anotherWorld = { ...retry.world, header: () => ({ ...retry.world.header(), cityId: "other-city" }) };
  await assert.rejects(CodeGameRunV2.start({ ...retry, world: anotherWorld }), { code: "game_permission_denied" });
  (initial.grant as { status: string }).status = "revoked";
  await assert.rejects(CodeGameRunV2.start(retry), { code: "game_permission_denied" });
  await run.stop();
});

test("V2 preparation rechecks a grant revoked while the scene is acquired", async () => {
  const input = options(), sceneFake = scene(), activity = coordinator();
  let releaseAcquire: (() => void) | undefined;
  const port: CodeGameScenePortV1<Visual> = {
    async acquireResult() {
      await new Promise<void>(resolve => { releaseAcquire = resolve; });
      return sceneFake.port.acquireResult();
    },
  };
  const pending = CodeGameRunV2.start({ ...input, scenePort: port, coordinator: activity.coordinator, createRender: renderer().factory });
  (input.grant as { status: string }).status = "revoked";
  releaseAcquire?.();
  await assert.rejects(pending, { code: "game_permission_denied" });
  assert.equal(activity.state.activated, 0);
  assert.equal(activity.state.released, 1);
  assert.equal(sceneFake.state.released, 1);
});

test("V2 duplicate request rechecks its own grant after awaiting preparation", async () => {
  const first = options(), duplicate = options(), sceneFake = scene(), activity = coordinator();
  let releaseAcquire: (() => void) | undefined;
  const port: CodeGameScenePortV1<Visual> = {
    async acquireResult() {
      await new Promise<void>(resolve => { releaseAcquire = resolve; });
      return sceneFake.port.acquireResult();
    },
  };
  const firstPending = CodeGameRunV2.start({ ...first, scenePort: port, coordinator: activity.coordinator, createRender: renderer().factory });
  const duplicatePending = CodeGameRunV2.start({ ...duplicate, scenePort: port, coordinator: activity.coordinator, createRender: renderer().factory });
  (duplicate.grant as { status: string }).status = "revoked";
  releaseAcquire?.();
  const run = await firstPending;
  await assert.rejects(duplicatePending, { code: "game_permission_denied" });
  assert.equal(run.isDisposed, false);
  await run.stop();
  assert.equal(activity.state.released, 1);
});

test("V2 session refuses a busy activity before touching the scene", async () => {
  const sceneFake = scene();
  await assert.rejects(CodeGameRunV2.start({
    ...options(),
    scenePort: sceneFake.port,
    coordinator: coordinator(true).coordinator,
    createRender: renderer().factory,
  }), /already running/);
  assert.equal(sceneFake.state.acquired, 0);
});

test("V2 session stops on world lease invalidation", async () => {
  const sceneFake = scene();
  const run = await CodeGameRunV2.start({ ...options(), scenePort: sceneFake.port, coordinator: coordinator().coordinator, createRender: renderer().factory });
  sceneFake.invalidate();
  sceneFake.frame(1 / 60);
  await run.stop("world_changed");
  assert.equal(run.isDisposed, true);
  assert.equal(sceneFake.state.released, 1);
});

test("V2 session stops and releases resources when authorization is revoked during play", async () => {
  const input = options(), sceneFake = scene(), activity = coordinator(), render = renderer();
  const reasons: string[] = [];
  const run = await CodeGameRunV2.start({ ...input, scenePort: sceneFake.port, coordinator: activity.coordinator,
    createRender: render.factory, onStop: event => reasons.push(event.reason) });
  (input.grant as { status: string }).status = "revoked";
  sceneFake.frame(1 / 60);
  await run.stop();
  assert.deepEqual(reasons, ["authorization_revoked"]);
  assert.equal(sceneFake.state.released, 1);
  assert.equal(activity.state.released, 1);
  assert.equal(render.state.disposed, 1);
});


test("V2 preparation times out, releases late resources, and allows retry", async () => {
  const sceneFake = scene();
  const activity = coordinator();
  let resumeAcquire: (() => void) | undefined;
  let signal: AbortSignal | undefined;
  const port: CodeGameScenePortV1<Visual> = {
    async acquireResult(_selection, _runId, abort) {
      signal = abort;
      await new Promise<void>((resolve) => { resumeAcquire = resolve; });
      return sceneFake.port.acquireResult();
    },
  };
  const render = renderer();
  const settings = { ...options(), coordinator: activity.coordinator, createRender: render.factory };
  await assert.rejects(CodeGameRunV2.start({ ...settings, scenePort: port, preparationTimeoutMs: 10 }),
    { code: "game_execution_timeout" });
  assert.equal(signal?.aborted, true);
  assert.equal(activity.state.activated, 0);
  assert.equal(activity.state.released, 1);
  resumeAcquire?.();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(sceneFake.state.released, 1);
  const run = await CodeGameRunV2.start({ ...settings, scenePort: scene().port });
  assert.equal(activity.state.activated, 1);
  await run.stop();
});

test("V2 disposes a renderer that resolves after the preparation deadline", async () => {
  const sceneFake = scene();
  const activity = coordinator();
  const render = renderer();
  let resumeRender: (() => void) | undefined;
  await assert.rejects(CodeGameRunV2.start({
    ...options(), scenePort: sceneFake.port, coordinator: activity.coordinator, preparationTimeoutMs: 10,
    async createRender(lease) {
      const resource = await render.factory(lease);
      await new Promise<void>((resolve) => { resumeRender = resolve; });
      return resource;
    },
  }), { code: "game_execution_timeout" });
  assert.equal(sceneFake.state.released, 1);
  assert.equal(activity.state.released, 1);
  resumeRender?.();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(render.state.disposed, 1);
});

test("V2 session passes an injected storage port only through the permission gate", async () => {
  const base = options();
  const game = { ...base.manifest, permissions: [...base.manifest.permissions, "storage.game" as const] };
  const grant = { ...base.grant, runId: "storage-session", grantedPermissions: game.permissions };
  let read!: () => Promise<unknown>;
  let calls = 0;
  const sceneFake = scene(), activity = coordinator(), render = renderer();
  const run = await CodeGameRunV2.start({ ...base, launchId: grant.runId, manifest: game, grant,
    access: createGameAccessV1(game, ["world.snapshot"], grant),
    definition: defineGameV2({ id: game.gameId, setup(ctx) { read = () => ctx.storage!.get("profile:v1"); } }),
    storage: {
      get: async <T>(_key: string) => { calls++; return { value: null as T | null, revision: "0" }; },
      compareAndSet: async () => ({ revision: "1" }),
      delete: async () => undefined,
    }, scenePort: sceneFake.port, coordinator: activity.coordinator, createRender: render.factory });
  assert.deepEqual(await read(), { value: null, revision: "0" });
  assert.equal(calls, 1);
  await run.stop();
  await assert.rejects(read, /cancelled/);
  assert.equal(calls, 1);
});

test("V2 session reports bounded wall-vs-game timing samples (F23)", async () => {
  const sceneFake = scene();
  const activity = coordinator();
  const render = renderer();
  let now = 1_000;
  const samples: Array<Record<string, number>> = [];
  const run = await CodeGameRunV2.start({
    ...options(),
    definition: defineGameV2({ id: "test.session-v2", setup: (ctx) => { ctx.onFixedUpdate(() => undefined); } }),
    scenePort: sceneFake.port,
    coordinator: activity.coordinator,
    createRender: render.factory,
    nowMs: () => now,
    onTiming: (sample) => { samples.push({ ...sample }); },
  });
  // 软件渲染：墙钟 200 ms/帧，但引擎 dt 被钳到 0.1 s → 游戏时钟约 0.5×。
  for (let index = 0; index < 12; index += 1) { now += 200; sceneFake.frame(0.1); }
  assert.equal(samples.length, 1);
  const [sample] = samples;
  assert.equal(sample.frames, 11);
  assert.equal(sample.wallMs, 2_000 + 100);
  assert.ok(sample.ratio > 0.4 && sample.ratio < 0.6, JSON.stringify(sample));
  assert.equal(sample.maxFrameMs, 200);
  await run.stop("test_done");
});
