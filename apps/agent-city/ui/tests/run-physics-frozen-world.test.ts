/**
 * W-C：正式 Run 的冻结实体集 → 公开 `physics` 面（RUN-02 SPEC §6.1.1 C-1…C-14）。
 *
 * 本测试钉住四件事：
 *  1. 索引以**布局单位**构建并原样交给 SDK：City 侧不做任何米↔单位换算，换算只发生在
 *     SDK 的薄适配层（米制查询命中同一个 obstacleId —— C-2 / C-10）。
 *  2. 额外 solids（Overlay 接缝）并入 **sceneSolids 代理通道**，id 前缀不与城市实体相撞
 *     （C-12）。
 *  3. 编译失败 → `physics` **显式不可用**（budget / invalid-input），绝不退化成「没有障碍」
 *     （C-7 / I-3）。
 *  4. 正式 Run 的会话在 prepare 阶段用**同一次场景捕获**的冻结世界注入 physics（场景只取一次，
 *     C-13）；不打开该开关的路径行为不变：`context.physics` 缺席。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { defineGameV2, type PhysicsAPIV1 } from "@oh-agent/city-game-sdk";
import { createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { createGameAccessV1, type HostGrantV1 } from "@oh-agent/city-game-sdk/protocol";
import { validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { createMetersPhysicsApi } from "@oh-agent/city-game-sdk/surface";
import { CodeGameRunV2 } from "../src/game/codeGameHost/codeGameSessionV2";
import type {
  CodeGameActivityCoordinatorV1,
  CodeGameRenderFactoryV1,
  CodeGameSceneLeaseV1,
  CodeGameScenePortV1,
} from "../src/game/codeGameHost/codeGameSession";
import {
  compileRunPhysics,
  mapRunPhysicsReason,
  readFrozenStaticWorld,
  RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX,
  type RunPhysicsWorld,
} from "../src/game/codeGameHost/runPhysics";
import type { SolidInput } from "../src/engine/surface/collisionIndex";
import type { StructureObstacle } from "../src/engine/surface/compileSurface";

type Visual = Readonly<{ kind: string }>;
const playerScope = { playerId: "player-run-physics", kind: "local-profile" } as const;

/** 结构通道的一个岛（棱柱）：布局单位 x 8…12、z −2…2、y 0…4。 */
const ISLAND: StructureObstacle = {
  id: "island:test",
  role: "island",
  shape: "prism",
  ring: [{ x: 8, z: -2 }, { x: 12, z: -2 }, { x: 12, z: 2 }, { x: 8, z: 2 }],
  yMin: 0,
  yMax: 4,
};

/** 代理通道的一个场景包围盒：布局单位 x 28…32、z −2…2、y −2…6。 */
const SCENE_BOX: SolidInput = {
  id: "scene:city-massing:0:0",
  role: "city-massing",
  kind: "box",
  center: { x: 30, y: 2, z: 0 },
  halfAxes: [{ x: 2, y: 0, z: 0 }, { x: 0, y: 4, z: 0 }, { x: 0, y: 0, z: 2 }],
};

const FROZEN_WORLD: RunPhysicsWorld = {
  revision: "city-static-v4:sha256:fixture",
  obstacles: [ISLAND],
  sceneSolids: [SCENE_BOX],
  renderedSolids: [],
};

const OVERLAY_BOX: SolidInput = {
  id: "collider-1",
  role: "overlay-collider",
  kind: "box",
  center: { x: 50, y: 3, z: 0 },
  halfAxes: [{ x: 1, y: 3, z: 0 }, { x: 0, y: 3, z: 0 }, { x: 0, y: 0, z: 1 }],
};

test("frozen city solids compile into a ready provider whose index stays in layout units", () => {
  const report = compileRunPhysics({ world: FROZEN_WORLD });
  assert.equal(report.status, "ready");
  assert.equal(report.reason, null);
  assert.equal(report.unavailableReason, null);
  assert.equal(report.revision, FROZEN_WORLD.revision);
  assert.equal(report.provider.status, "ready");
  if (report.provider.status !== "ready") throw new Error("unreachable");
  const ids = report.provider.index.solids().map((solid) => solid.id).sort();
  assert.deepEqual(ids, ["island:test", "scene:city-massing:0:0"]);
  assert.equal(report.provider.index.revision, FROZEN_WORLD.revision);

  // 索引空间 = 布局单位：直接用布局单位位姿查询即可命中。
  const indexHit = report.provider.index.overlap(
    { x: 10, y: 1, z: 0, heading: 0, pitch: 0, roll: 0 },
    { halfLength: 0.5, halfWidth: 0.5, halfHeight: 0.5 },
  );
  assert.equal(indexHit.status, "contact");
  assert.equal(indexHit.contact?.obstacleId, "island:test");
});

test("the metre-space adapter and the index space hit the same obstacle id", () => {
  const report = compileRunPhysics({ world: FROZEN_WORLD });
  if (report.provider.status !== "ready") throw new Error("unreachable");
  const physics = createMetersPhysicsApi(report.provider.index);
  // 20 m = 10 布局单位：米制查询落在同一座岛上，命中同一个 obstacleId。
  const metreHit = physics.overlap({
    from: [20, 2, 0],
    to: [20, 2, 0],
    heading: 0,
    pitch: 0,
    roll: 0,
    halfLength: 1,
    halfWidth: 1,
    halfHeight: 1,
  });
  assert.equal(metreHit.status, "contact");
  assert.equal(metreHit.contact?.obstacleId, "island:test");
  // 折算回索引空间：接触点逐位一致（米 → 单位 → 米，×2 精确无损）。
  const indexHit = report.provider.index.overlap(
    { x: 10, y: 1, z: 0, heading: 0, pitch: 0, roll: 0 },
    { halfLength: 0.5, halfWidth: 0.5, halfHeight: 0.5 },
  );
  assert.deepEqual(metreHit.contact?.point, [
    indexHit.contact!.point.x * 2,
    indexHit.contact!.point.y * 2,
    indexHit.contact!.point.z * 2,
  ]);
});

test("extra solids join the scene-proxy channel under their own id prefix", () => {
  const report = compileRunPhysics({ world: FROZEN_WORLD, solids: [OVERLAY_BOX] });
  assert.equal(report.status, "ready");
  if (report.provider.status !== "ready") throw new Error("unreachable");
  const ids = report.provider.index.solids().map((solid) => solid.id).sort();
  assert.deepEqual(ids, [
    "island:test",
    `${RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX}collider-1`,
    "scene:city-massing:0:0",
  ]);
  // 代理通道，不是结构通道：并入后的实体集 revision 必须与「只有城市」的那份不同。
  assert.notEqual(report.revision, FROZEN_WORLD.revision);
  assert.equal(report.coverage, "structures-and-scene-proxies");
});

test("an extra solid may reuse a city solid id without tripping duplicate-static-solid-id", () => {
  const report = compileRunPhysics({
    world: FROZEN_WORLD,
    solids: [{ ...SCENE_BOX }],
  });
  assert.equal(report.status, "ready");
  if (report.provider.status !== "ready") throw new Error("unreachable");
  const ids = report.provider.index.solids().map((solid) => solid.id).sort();
  assert.deepEqual(ids, [
    "island:test",
    `${RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX}scene:city-massing:0:0`,
    "scene:city-massing:0:0",
  ]);
});

test("a broken extra solid set fails closed instead of shrinking the entity set", () => {
  const duplicated = compileRunPhysics({ world: FROZEN_WORLD, solids: [OVERLAY_BOX, { ...OVERLAY_BOX }] });
  assert.equal(duplicated.status, "unavailable");
  assert.equal(duplicated.reason, "duplicate-static-solid-id");
  assert.equal(duplicated.unavailableReason, "invalid-input");
  assert.equal(duplicated.provider.status, "unavailable");

  const unnamed = compileRunPhysics({ world: FROZEN_WORLD, solids: [{ ...OVERLAY_BOX, id: "  " }] });
  assert.equal(unnamed.status, "unavailable");
  assert.equal(unnamed.reason, "invalid-overlay-solid-id");
  assert.equal(unnamed.unavailableReason, "invalid-input");
});

test("an over-budget entity set is explicitly unavailable, never an empty obstacle set", () => {
  const overBudget = compileRunPhysics({
    world: { ...FROZEN_WORLD, sceneSolids: new Array(60_001).fill(SCENE_BOX) },
  });
  assert.equal(overBudget.status, "unavailable");
  assert.equal(overBudget.reason, "scene-solids-over-budget");
  assert.equal(overBudget.unavailableReason, "budget");
  if (overBudget.provider.status !== "unavailable") throw new Error("unreachable");
  assert.equal(overBudget.provider.revision, FROZEN_WORLD.revision);
});

test("a missing frozen world is explicitly unavailable, never a clear world", () => {
  const missing = compileRunPhysics({ world: null });
  assert.equal(missing.status, "unavailable");
  assert.equal(missing.unavailableReason, "invalid-input");
  if (missing.provider.status !== "unavailable") throw new Error("unreachable");
  assert.equal(missing.provider.reason, "invalid-input");
});

test("compiler reasons map onto the public unavailable reason vocabulary", () => {
  assert.equal(mapRunPhysicsReason("scene-solids-over-budget"), "budget");
  assert.equal(mapRunPhysicsReason("rendered-solids-budget"), "budget");
  assert.equal(mapRunPhysicsReason("invalid-static-solid-geometry:budget"), "budget");
  assert.equal(mapRunPhysicsReason("duplicate-static-solid-id"), "invalid-input");
  assert.equal(mapRunPhysicsReason("invalid-rendered-solid"), "invalid-input");
  assert.equal(mapRunPhysicsReason("invalid-static-world-revision"), "invalid-input");
  assert.equal(mapRunPhysicsReason("something-new"), "invalid-input");
});

test("the frozen world is read from the very capture the run already holds", () => {
  const lease = {
    snapshot: { staticWorld: { readWorld: () => FROZEN_WORLD } },
  };
  assert.equal(readFrozenStaticWorld(lease), FROZEN_WORLD);
  assert.equal(readFrozenStaticWorld({}), null);
  assert.equal(readFrozenStaticWorld({ snapshot: { staticWorld: { readWorld: () => null } } }), null);
  assert.equal(readFrozenStaticWorld({ snapshot: { staticWorld: { readWorld: () => { throw new Error("stale"); } } } }), null);
});

function manifest() {
  const result = validateCodeGameManifestV2({
    schemaVersion: 2,
    kind: "code-game",
    gameId: "test.run-physics",
    displayName: "Run physics",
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

function coordinator() {
  return {
    tryAcquire: () => ({
      ok: true as const,
      lease: { runId: 7, activate: () => true, release: () => undefined },
    }),
  } satisfies CodeGameActivityCoordinatorV1;
}

function renderer(): CodeGameRenderFactoryV1<Visual> {
  return (lease) => {
    const group: Visual = { kind: "group" };
    lease.attach([group]);
    return {
      port: { spawn: () => undefined, update: () => undefined, destroy: () => undefined },
      dispose: () => { lease.detach([group]); },
    };
  };
}

function scenePort(world: RunPhysicsWorld | null) {
  const state = { acquired: 0 };
  const lease = {
    token: Symbol("run-physics"),
    isCurrent: () => true,
    setFrameHook: () => undefined,
    attach: () => undefined,
    detach: () => undefined,
    release: () => undefined,
    snapshot: { staticWorld: { readWorld: () => world } },
  } satisfies CodeGameSceneLeaseV1<Visual> & Readonly<{ snapshot: { staticWorld: { readWorld(): RunPhysicsWorld | null } } }>;
  const port: CodeGameScenePortV1<Visual> = {
    acquireResult: async () => {
      state.acquired += 1;
      return { status: "ready" as const, lease };
    },
  };
  return { state, port };
}

function options() {
  const game = manifest();
  const grant: HostGrantV1<typeof playerScope> = {
    installationId: "installation-run-physics",
    runId: "launch-run-physics",
    playerScope,
    grantedPermissions: game.permissions,
    status: "active",
  };
  return {
    launchId: "launch-run-physics",
    definition: defineGameV2({ id: "test.run-physics", setup: () => undefined }),
    manifest: game,
    world: createSnapshotWorldAPIV2(compileWorldFixtureV1()),
    seed: 42,
    access: createGameAccessV1(game, ["world.snapshot"], grant),
    grant,
    playerScope,
  };
}

test("the formal run injects the frozen entity set into the game context", async () => {
  const scene = scenePort(FROZEN_WORLD);
  let surface: PhysicsAPIV1 | undefined;
  const run = await CodeGameRunV2.start({
    ...options(),
    definition: defineGameV2({
      id: "test.run-physics",
      setup: (context) => { surface = context.physics; },
    }),
    scenePort: scene.port,
    coordinator: coordinator(),
    createRender: renderer(),
    frozenPhysics: { solids: [] },
  });
  assert.equal(scene.state.acquired, 1, "the frozen source is taken exactly once (C-13)");
  assert.ok(surface, "the game context carries the physics surface");
  const hit = surface!.sweep({
    from: [20, 2, 0],
    to: [20, 2, 0],
    heading: 0,
    pitch: 0,
    roll: 0,
    halfLength: 1,
    halfWidth: 1,
    halfHeight: 1,
  });
  assert.equal(hit.status, "contact");
  assert.equal(hit.contact?.obstacleId, "island:test");
  await run.stop();
});

test("without the frozen entity set the context carries no physics surface at all", async () => {
  const scene = scenePort(FROZEN_WORLD);
  let surface: unknown = "unset";
  const run = await CodeGameRunV2.start({
    ...options(),
    definition: defineGameV2({
      id: "test.run-physics",
      setup: (context) => { surface = context.physics; },
    }),
    scenePort: scene.port,
    coordinator: coordinator(),
    createRender: renderer(),
  });
  assert.equal(surface, undefined);
  await run.stop();
});
