import test from "node:test";
import assert from "node:assert/strict";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { defineGameV2 } from "@oh-agent/city-game-sdk";
import { createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { createGameAccessV1, validateCodeGameManifestV2, type HostGrantV1 } from "@oh-agent/city-game-sdk/protocol";
import { prepareCodeGameScene } from "../src/game/codeGameHost/runPreparation";
import { supportSurfaceCapabilities } from "../src/game/codeGameHost/citySnapshot";
import { needsSupportSurface, supportSurfaceFailureReason } from "../src/game/codeGameHost/runSupport";
import { CodeGameRunV2 } from "../src/game/codeGameHost/codeGameSessionV2";
import type {
  CodeGameActivityCoordinatorV1,
  CodeGameRenderFactoryV1,
  CodeGameSceneLeaseV1,
  CodeGameScenePortV1,
} from "../src/game/codeGameHost/codeGameSession";

/**
 * RUN-03 W3-C 收口守卫：能力声明绑定**编译结果**（SPEC §5.2 / C3-07 / I3-15）。
 *
 * 三条断言：
 *  1) 声明只看编译结果：编译成功才声明 navigation.surface，失败 / 未编译一律不声明；
 *  2) 编译失败给出**启动前**的可读原因（A3-16），且失败不声明能力；
 *  3) 准备阶段只取一次场景（同一次捕获），会话接管已备好的场景时不再二次 acquire。
 */

type Visual = Readonly<{ kind: string }>;
const playerScope = { playerId: "player-capability", kind: "local-profile" } as const;

const ring = (x0: number, z0: number, x1: number, z1: number) => [
  { x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 },
];

const carriageway = {
  id: "road", kind: "carriageway", layerId: "ground", source: { kind: "road-edge", id: "road" },
  vertices: new Float32Array([-40, 0, -40, 120, 0, -40, 120, 0, 40, -40, 0, 40]),
  indices: new Uint32Array([0, 2, 1, 0, 3, 2]),
  boundaryLoops: [{ hole: false, vertices: ring(-40, -40, 120, 40) }],
};

const roadSurface = Object.freeze({
  revision: "cap-road", geometryVersion: 5,
  patches: [carriageway], portals: [], renderBatches: [],
  report: { candidateLength: 200, geometricallyEligibleLength: 0, issues: [] },
});

function drivingWorld(revision: string, surface: unknown) {
  return {
    revision, worldRevision: "w-1",
    isLeaseCurrent: () => true,
    readWorld: () => ({
      revision, surface, obstacles: [], renderedSolids: [], sceneSolids: [],
      obstacleCoverage: "structures-only", counts: {},
    }),
  };
}

function leaseWith(drivingWorldValue: unknown) {
  const state = { released: 0 };
  const lease = {
    token: Symbol("capability-lease"),
    snapshot: {
      staticWorld: { readWorld: () => null },
      ...(drivingWorldValue === undefined ? {} : { drivingWorld: drivingWorldValue }),
    },
    isCurrent: () => true,
    setFrameHook: () => undefined,
    attach: () => undefined,
    detach: () => undefined,
    release: () => { state.released += 1; },
  } as unknown as CodeGameSceneLeaseV1<Visual>;
  return { lease, state };
}

function scene(lease: CodeGameSceneLeaseV1<Visual>) {
  const state = { selections: [] as ReadonlyArray<Readonly<{ vehicle: string; activity: string; supportSurface?: boolean }>>, acquired: 0 };
  const port = {
    acquireResult: async (selection: Readonly<{ vehicle: "game"; activity: "code"; supportSurface?: boolean }>) => {
      state.selections.push(selection);
      state.acquired += 1;
      return { status: "ready" as const, lease };
    },
  } satisfies CodeGameScenePortV1<Visual>;
  return { state, port };
}

function coordinator(busy = false) {
  const state = { activated: 0, released: 0, acquired: 0 };
  const coordinator = {
    tryAcquire: () => {
      state.acquired += 1;
      if (busy) return { ok: false as const, active: { activityId: "driving" as const, phase: "running" as const, runId: 3 } };
      return {
        ok: true as const,
        lease: {
          runId: 7,
          activate: () => { state.activated += 1; return true; },
          release: () => { state.released += 1; },
        },
      };
    },
  } satisfies CodeGameActivityCoordinatorV1;
  return { state, coordinator };
}

const manifestOf = (requiredCapabilities: readonly string[], permissions: readonly string[]) => {
  const result = validateCodeGameManifestV2({
    schemaVersion: 2,
    kind: "code-game",
    gameId: "test.capability-binding",
    displayName: "Capability Binding",
    version: "0.1.0",
    entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
    citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities, binding: "capability-based" },
    render: { compatibleProfiles: [] },
    presentation: { supported: ["exclusive"], default: "exclusive" },
    permissions,
    entries: [{ id: "default", export: "default", presentation: ["exclusive"] }],
    limits: { maxEntities: 4, maxProjectiles: 0 },
    assets: [],
  });
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.diagnostics));
  if (!result.ok) throw new Error("unreachable");
  return result.value;
};

const surfaceManifest = manifestOf(["world.snapshot", "navigation.surface"], ["world.read", "navigation.query"]);
const plainManifest = manifestOf(["world.snapshot"], ["world.read"]);

test("capability declaration follows the compile result, never the manifest", () => {
  assert.deepEqual(supportSurfaceCapabilities({ status: "ready" }), ["navigation.surface"]);
  assert.deepEqual(supportSurfaceCapabilities({ status: "unavailable" }), []);
  assert.deepEqual(supportSurfaceCapabilities(null), []);
  // 请求与声明是两件事：manifest 要求支撑面，但没编译就不声明。
  assert.equal(needsSupportSurface(surfaceManifest), true);
  assert.equal(needsSupportSurface(plainManifest), false);
  assert.deepEqual(supportSurfaceCapabilities(null), []);
});

test("a ready compile declares the capability and the scene carries the road", async () => {
  const { lease } = leaseWith(drivingWorld("cap-1", roadSurface));
  const sceneFake = scene(lease);
  const activity = coordinator();
  const prepared = await prepareCodeGameScene({
    manifest: surfaceManifest, scenePort: sceneFake.port, coordinator: activity.coordinator,
  });
  assert.equal(prepared.supportReport?.status, "ready");
  assert.deepEqual(supportSurfaceCapabilities(prepared.supportReport), ["navigation.surface"]);
  assert.equal(supportSurfaceFailureReason(surfaceManifest, prepared.supportReport), null);
  assert.deepEqual(sceneFake.state.selections, [{ vehicle: "game", activity: "code", supportSurface: true }]);
  prepared.release();
  assert.equal(activity.state.released, 1);
});

test("a failed compile declares nothing and fails the launch with a readable reason", async () => {
  const { lease } = leaseWith(undefined);
  const sceneFake = scene(lease);
  const activity = coordinator();
  const prepared = await prepareCodeGameScene({
    manifest: surfaceManifest, scenePort: sceneFake.port, coordinator: activity.coordinator,
  });
  assert.equal(prepared.supportReport?.status, "unavailable");
  assert.deepEqual(supportSurfaceCapabilities(prepared.supportReport), [], "编译失败不得声明能力");
  const reason = supportSurfaceFailureReason(surfaceManifest, prepared.supportReport);
  assert.ok(reason && reason.includes("支撑面不可用"), `可读原因：${reason}`);
  assert.ok(reason.includes("support-road-world-unavailable"));
  // 不要求支撑面的 Run 不受支撑面编译结果影响。
  assert.equal(supportSurfaceFailureReason(plainManifest, prepared.supportReport), null);
  prepared.release();
});

test("a manifest that does not ask for the support surface never captures the road", async () => {
  const { lease } = leaseWith(drivingWorld("cap-1", roadSurface));
  const sceneFake = scene(lease);
  const activity = coordinator();
  const prepared = await prepareCodeGameScene({
    manifest: plainManifest, scenePort: sceneFake.port, coordinator: activity.coordinator,
  });
  assert.equal(prepared.supportReport, null);
  assert.deepEqual(supportSurfaceCapabilities(prepared.supportReport), []);
  assert.deepEqual(sceneFake.state.selections, [{ vehicle: "game", activity: "code" }]);
  prepared.release();
});

test("a busy activity fails the preparation without taking the scene", async () => {
  const { lease, state } = leaseWith(drivingWorld("cap-1", roadSurface));
  const sceneFake = scene(lease);
  const activity = coordinator(true);
  await assert.rejects(
    prepareCodeGameScene({ manifest: surfaceManifest, scenePort: sceneFake.port, coordinator: activity.coordinator }),
    { code: "game_activity_busy" },
  );
  assert.equal(sceneFake.state.acquired, 0, "活动忙时根本不捕获场景");
  assert.equal(state.released, 0);
});

test("the session adopts the prepared scene instead of capturing it twice", async () => {
  const { lease, state } = leaseWith(drivingWorld("cap-1", roadSurface));
  const sceneFake = scene(lease);
  const activity = coordinator();
  const prepared = await prepareCodeGameScene({
    manifest: plainManifest, scenePort: sceneFake.port, coordinator: activity.coordinator,
  });
  const grant: HostGrantV1<typeof playerScope> = {
    installationId: "installation-capability",
    runId: "launch-capability",
    playerScope,
    grantedPermissions: plainManifest.permissions,
    status: "active",
  };
  const renderer: CodeGameRenderFactoryV1<Visual> = (renderLease) => ({
    port: { spawn: () => undefined, update: () => undefined, destroy: () => undefined },
    dispose: () => { renderLease.detach([]); },
  });
  const run = await CodeGameRunV2.start({
    launchId: grant.runId,
    definition: defineGameV2({ id: plainManifest.gameId, setup: () => undefined }),
    manifest: plainManifest,
    world: createSnapshotWorldAPIV2(compileWorldFixtureV1()),
    seed: 7,
    access: createGameAccessV1(plainManifest, ["world.snapshot"], grant),
    grant,
    playerScope,
    scenePort: sceneFake.port,
    coordinator: activity.coordinator,
    createRender: renderer,
    preparation: prepared,
  });
  assert.equal(sceneFake.state.acquired, 1, "同一次捕获：会话接管已备好的场景，绝不二次 acquire");
  await run.stop("stopped");
  assert.equal(state.released, 1, "运行结束归还租约");
  assert.equal(activity.state.released, 1, "运行结束归还活动");
});
