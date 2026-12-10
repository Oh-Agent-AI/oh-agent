/**
 * W-C：Overlay 的**显式 collider** 进正式 Run 的冻结碰撞实体集（RUN-02 SPEC T-U13；
 * §6.1.1 C-5 / C-6 / C-7 / C-12；裁定 D-15）。
 *
 * 本测试钉住五件事：
 *  1. **显式 collider 能被碰撞查询命中**：`contact.obstacleId` 带 `overlay-collider:` 前缀，
 *     且米制查询与索引空间查询命中**同一个** obstacleId（C-10）。
 *  2. **只放模型不得产生任何额外 solid**：模型对象绝不派生碰撞体（D-15），
 *     实体集 revision 也不该带 overlay 后缀。
 *  3. **米 → 单位换算与 `compileCreatorSceneColliders` 同式**（逐位对拍）。
 *  4. **非法 collider fail-closed**：`physics` 面显式不可用（`unresolved`），
 *     绝不退化成「没有障碍」（C-7 / I-3）。
 *  5. **运行期 overlay 变更守卫**（C-14）：内容身份变了即判过期。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { OFFICIAL_ASSET_FACTORIES_V1, type SceneDraftV2 } from "@oh-agent/city-sdk";
import { defineGameV2, type PhysicsAPIV1 } from "@oh-agent/city-game-sdk";
import { createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { createGameAccessV1, type HostGrantV1 } from "@oh-agent/city-game-sdk/protocol";
import { validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { createMetersPhysicsApi } from "@oh-agent/city-game-sdk/surface";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import {
  compileOverlaySceneSolids, overlayEntitySetIsCurrent, overlayPhysicsSolids, OVERLAY_INVALID_SOLID,
} from "../src/game/codeGameHost/compileOverlaySceneSolids";
import { compileRunPhysics, RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX, type RunPhysicsWorld } from "../src/game/codeGameHost/runPhysics";
import { compileCreatorSceneColliders } from "../src/game/activity/creatorSceneColliders";
import type { CreatorPublishedMiniGameV1 } from "../src/game/activity/creatorMiniGame";
import { CodeGameRunV2 } from "../src/game/codeGameHost/codeGameSessionV2";
import type {
  CodeGameActivityCoordinatorV1,
  CodeGameRenderFactoryV1,
  CodeGameSceneLeaseV1,
  CodeGameScenePortV1,
} from "../src/game/codeGameHost/codeGameSession";
import type { StructureObstacle } from "../src/engine/surface/compileSurface";
import type { SolidInput } from "../src/engine/surface/collisionIndex";

type Visual = Readonly<{ kind: string }>;
const playerScope = { playerId: "player-overlay-collider", kind: "local-profile" } as const;

/** 结构通道的一个岛（棱柱）：布局单位 x 8…12、z −2…2、y 0…4。 */
const ISLAND: StructureObstacle = {
  id: "island:test", role: "island", shape: "prism",
  ring: [{ x: 8, z: -2 }, { x: 12, z: -2 }, { x: 12, z: 2 }, { x: 8, z: 2 }], yMin: 0, yMax: 4,
};
/** 代理通道的一个场景包围盒：布局单位 x 28…32、z −2…2、y −2…6。 */
const SCENE_BOX: SolidInput = {
  id: "scene:city-massing:0:0", role: "city-massing", kind: "box",
  center: { x: 30, y: 2, z: 0 },
  halfAxes: [{ x: 2, y: 0, z: 0 }, { x: 0, y: 4, z: 0 }, { x: 0, y: 0, z: 2 }],
};
const FROZEN_WORLD: RunPhysicsWorld = {
  revision: "city-static-v4:sha256:fixture", obstacles: [ISLAND], sceneSolids: [SCENE_BOX], renderedSolids: [],
};

const factory = OFFICIAL_ASSET_FACTORIES_V1.find(item => item.id === "official.aircraft.biplane")!;

/** 一个显式 collider：米制位置 (100, 20, 0)，尺寸 4 m 见方，无旋转无缩放。 */
const COLLIDER = {
  id: "wall", kind: "collider" as const, shape: "box" as const,
  sizeMeters: { x: 4, y: 4, z: 4 },
  transform: {
    positionMeters: { x: 100, y: 20, z: 0 },
    rotationRadians: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
  },
};

function sceneWith(objects: readonly unknown[]): SceneDraftV2 {
  return { schemaVersion: 2, paths: [], objects } as unknown as SceneDraftV2;
}

const MODEL_OBJECT = {
  id: "scenic-plane", kind: "model",
  asset: { kind: "factory", id: factory.id, version: factory.version, digest: factory.digest, params: {} },
  transform: {
    positionMeters: { x: 100, y: 20, z: 0 },
    rotationRadians: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
  },
};

test("an explicit overlay collider joins the frozen collision entity set and is hit by a collision query", () => {
  const compiled = compileOverlaySceneSolids(sceneWith([COLLIDER]));
  assert.equal(compiled.status, "ready");
  if (compiled.status !== "ready") throw new Error("unreachable");
  assert.equal(compiled.colliderCount, 1);
  assert.equal(compiled.solids.length, 1);
  assert.equal(compiled.solids[0]?.id, "wall", "the object id is used as-is; runPhysics adds the prefix");

  const report = compileRunPhysics({ world: FROZEN_WORLD, solids: overlayPhysicsSolids(compiled) });
  assert.equal(report.status, "ready");
  if (report.provider.status !== "ready") throw new Error("unreachable");
  const ids = report.provider.index.solids().map(solid => solid.id).sort();
  assert.deepEqual(ids, [
    "island:test",
    `${RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX}wall`,
    "scene:city-massing:0:0",
  ]);

  // 米制查询（公开面单位是米）命中 overlay collider，obstacleId 带前缀可辨（T-U13）。
  const physics = createMetersPhysicsApi(report.provider.index);
  const hit = physics.overlap({
    from: [100, 20, 0], to: [100, 20, 0], heading: 0, pitch: 0, roll: 0,
    halfLength: 1, halfWidth: 1, halfHeight: 1,
  });
  assert.equal(hit.status, "contact");
  assert.equal(hit.contact?.obstacleId, `${RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX}wall`);
  // 索引空间（布局单位）查询命中同一个 obstacleId：米 ↔ 单位只差一个比例（C-10）。
  const indexHit = report.provider.index.overlap(
    { x: 50, y: 10, z: 0, heading: 0, pitch: 0, roll: 0 },
    { halfLength: 0.5, halfWidth: 0.5, halfHeight: 0.5 },
  );
  assert.equal(indexHit.status, "contact");
  assert.equal(indexHit.contact?.obstacleId, `${RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX}wall`);
  // 远离 collider 的查询不误命中。
  const miss = physics.overlap({
    from: [200, 20, 0], to: [200, 20, 0], heading: 0, pitch: 0, roll: 0,
    halfLength: 1, halfWidth: 1, halfHeight: 1,
  });
  assert.equal(miss.status, "clear");
});

test("a model-only overlay produces no extra solid at all", () => {
  const compiled = compileOverlaySceneSolids(sceneWith([MODEL_OBJECT]));
  assert.equal(compiled.status, "ready");
  if (compiled.status !== "ready") throw new Error("unreachable");
  assert.equal(compiled.colliderCount, 0);
  assert.deepEqual(compiled.solids, [], "visual models never become colliders implicitly (D-15)");

  const report = compileRunPhysics({ world: FROZEN_WORLD, solids: overlayPhysicsSolids(compiled) });
  assert.equal(report.status, "ready");
  if (report.provider.status !== "ready") throw new Error("unreachable");
  assert.deepEqual(report.provider.index.solids().map(solid => solid.id).sort(), [
    "island:test", "scene:city-massing:0:0",
  ]);
  // 没有额外实体 → 实体集身份仍是城市那一份（不挂 overlay 后缀）。
  assert.equal(report.revision, FROZEN_WORLD.revision);
});

test("the metre to layout-unit conversion matches compileCreatorSceneColliders exactly", () => {
  const collider = {
    id: "wall", kind: "collider", shape: "box",
    sizeMeters: { x: 4, y: 2, z: 6 },
    transform: {
      positionMeters: { x: 10, y: 1, z: -2 },
      rotationRadians: { x: 0.3, y: 0.7, z: -0.2 },
      scale: { x: 2, y: 1, z: 0.5 },
    },
  };
  const overlay = compileOverlaySceneSolids(sceneWith([collider]));
  if (overlay.status !== "ready") throw new Error("unreachable");
  const experience: CreatorPublishedMiniGameV1 = {
    releaseId: "release-0123456789abcdef0123456789abcdef",
    title: "Collider fixture",
    game: { schemaVersion: 1, id: "fixture", rulesVersion: 1, slots: {}, rules: { counters: {}, nodes: [] } },
    mount: {
      schemaVersion: 1, mountId: "mount",
      layout: { kind: "city-layout", id: "fixture", version: "1", digest: "world" },
      game: { kind: "city-minigame", id: "fixture", version: "1", digest: "game" },
      entryAnchorId: "spawn", bindings: {}, parameterOverrides: {},
    },
    scenePackage: {
      scene: { schemaVersion: 1, objects: [collider] } as never,
      assets: { schemaVersion: 1, entries: [] }, assetRefs: [],
    },
  };
  const creator = compileCreatorSceneColliders(experience);
  const mine = overlay.solids[0]!;
  const theirs = creator.solids[0]!;
  assert.deepEqual(mine.center, theirs.center, "position metres → layout units");
  assert.deepEqual(mine.halfAxes, theirs.halfAxes, "half axes: rotation × scale × size → layout units");
  // 具体数字也钉住：10 m → 5 单位（1 单位 = 2 m）。
  assert.deepEqual(mine.center, { x: 5, y: 0.5, z: -1 });
  // 半轴长度 = m(size × scale ÷ 2)：4 m × 2 → 2 单位；2 m × 1 → 0.5 单位；6 m × 0.5 → 0.75 单位。
  const length = (axis: Readonly<{ x: number; y: number; z: number }>): number =>
    Math.hypot(axis.x, axis.y, axis.z);
  assert.equal(length(mine.halfAxes[0]).toFixed(6), "2.000000");
  assert.equal(length(mine.halfAxes[1]).toFixed(6), "0.500000");
  assert.equal(length(mine.halfAxes[2]).toFixed(6), "0.750000");
  // 旋转只改方向，不改半轴长度。
  const creatorLength = (axis: Readonly<{ x: number; y: number; z: number }>): number =>
    Math.hypot(axis.x, axis.y, axis.z);
  assert.equal(length(mine.halfAxes[0]).toFixed(6), creatorLength(theirs.halfAxes[0]).toFixed(6));
});

test("an invalid overlay collider makes the physics surface explicitly unavailable, never empty", async () => {
  const broken = compileOverlaySceneSolids(sceneWith([
    { ...COLLIDER, id: "broken", transform: { ...COLLIDER.transform, scale: { x: 0, y: 1, z: 1 } } },
  ]));
  assert.equal(broken.status, "invalid");
  if (broken.status !== "invalid") throw new Error("unreachable");
  assert.equal(broken.reason, "overlay-collider-invalid");

  // 非法 collider 绝不静默丢弃：载体让整个实体集显式不可用（C-7 / I-3）。
  const solids = overlayPhysicsSolids(broken);
  assert.equal(solids.length, 1);
  assert.equal(solids[0], OVERLAY_INVALID_SOLID);
  const report = compileRunPhysics({ world: FROZEN_WORLD, solids });
  assert.equal(report.status, "unavailable");
  assert.equal(report.reason, "invalid-overlay-solid-id");
  assert.equal(report.unavailableReason, "invalid-input");
  assert.equal(report.provider.status, "unavailable");

  // 端到端：游戏拿到的是「不可判定」，不是「没有障碍」。
  let surface: PhysicsAPIV1 | undefined;
  const run = await CodeGameRunV2.start({
    ...sessionOptions(),
    definition: defineGameV2({ id: "test.overlay-collider", setup: (context) => { surface = context.physics; } }),
    scenePort: scenePort(FROZEN_WORLD).port,
    coordinator: coordinator(),
    createRender: renderer(),
    frozenPhysics: { solids },
  });
  assert.ok(surface, "the physics surface exists but cannot decide");
  const hit = surface!.overlap({
    from: [100, 20, 0], to: [100, 20, 0], heading: 0, pitch: 0, roll: 0,
    halfLength: 1, halfWidth: 1, halfHeight: 1,
  });
  assert.equal(hit.status, "unresolved");
  assert.equal(hit.reason, "invalid-input");
  assert.equal(hit.contact, null);
  await run.stop();
});

test("the run-time overlay guard treats a different scene digest as a stale entity set", () => {
  const compiled = { sceneDigest: "sha256:aaa" };
  assert.equal(overlayEntitySetIsCurrent(compiled, { sceneDigest: "sha256:aaa" }), true);
  assert.equal(overlayEntitySetIsCurrent(compiled, { sceneDigest: "sha256:bbb" }), false);
  // 没有 overlay（null）与有 overlay 互为变更。
  assert.equal(overlayEntitySetIsCurrent(null, null), true);
  assert.equal(overlayEntitySetIsCurrent(null, compiled), false);
  assert.equal(overlayEntitySetIsCurrent(compiled, null), false);
});

function manifest() {
  const result = validateCodeGameManifestV2({
    schemaVersion: 2, kind: "code-game", gameId: "test.overlay-collider", displayName: "Overlay collider",
    version: "0.1.0", entry: "src/index.ts",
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
    tryAcquire: () => ({ ok: true as const, lease: { runId: 9, activate: () => true, release: () => undefined } }),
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
  const lease = {
    token: Symbol("overlay-collider"),
    isCurrent: () => true,
    setFrameHook: () => undefined,
    attach: () => undefined,
    detach: () => undefined,
    release: () => undefined,
    snapshot: { staticWorld: { readWorld: () => world } },
  } satisfies CodeGameSceneLeaseV1<Visual> & Readonly<{ snapshot: { staticWorld: { readWorld(): RunPhysicsWorld | null } } }>;
  const port: CodeGameScenePortV1<Visual> = {
    acquireResult: async () => ({ status: "ready" as const, lease }),
  };
  return { port };
}

function sessionOptions() {
  const game = manifest();
  const grant: HostGrantV1<typeof playerScope> = {
    installationId: "installation-overlay-collider",
    runId: "launch-overlay-collider",
    playerScope,
    grantedPermissions: game.permissions,
    status: "active",
  };
  return {
    launchId: "launch-overlay-collider",
    definition: defineGameV2({ id: "test.overlay-collider", setup: () => undefined }),
    manifest: game,
    world: createSnapshotWorldAPIV2(compileWorldFixtureV1()),
    seed: 7,
    access: createGameAccessV1(game, ["world.snapshot"], grant),
    grant,
    playerScope,
  };
}
