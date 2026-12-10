import test from "node:test";
import assert from "node:assert/strict";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { defineGame } from "../src/api/defineGame";
import type { CameraFollowOptionsV1, CameraLookAtTargetV1 } from "../src/api/types";
import type { CodeGameHostContextV1 } from "../src/host/codeGameHost";
import { CodeGameHostV2 } from "../src/host/codeGameHostV2";
import { createSnapshotWorldAPIV2 } from "../src/host/snapshotWorld";
import type { CameraPortV1 } from "../src/host/types";
import { createGameAccessV1, type HostGrantV1 } from "../src/protocol/access";
import { validateCodeGameManifestV2, type CodeGameManifestV2 } from "../src/protocol/manifestV2";
import { createGameTestWorld } from "../src/testing/headless";

/**
 * T-U4 (RUN-02 W-D / SPEC §5.2, D-5, I-5): the camera belongs to the host.
 *
 * A game asks the host to follow a **named** entity — never "the first one
 * that was spawned" — and the host takes the camera back when the run ends.
 * The surface is absent when the host injected no camera port (the game must
 * feature-detect it), and every call passes the `camera.control` permission
 * gate.
 */

type CameraCall =
  | { kind: "follow"; entityId: string; options: CameraFollowOptionsV1 }
  | { kind: "release" }
  | { kind: "lookAt"; target: CameraLookAtTargetV1 };

type FollowCall = Extract<CameraCall, { kind: "follow" }>;

function recordingCamera(): { port: CameraPortV1; calls: CameraCall[] } {
  const calls: CameraCall[] = [];
  const port: CameraPortV1 = {
    follow: (entityId, options) => {
      calls.push({ kind: "follow", entityId, options });
    },
    release: () => {
      calls.push({ kind: "release" });
    },
    lookAt: (target) => {
      calls.push({ kind: "lookAt", target });
    },
  };
  return { port, calls };
}

const followCalls = (calls: readonly CameraCall[]): FollowCall[] =>
  calls.filter((call): call is FollowCall => call.kind === "follow");

const releaseCalls = (calls: readonly CameraCall[]): CameraCall[] =>
  calls.filter((call) => call.kind === "release");

const CAMERA_PERMISSIONS = ["camera.control", "entities.write.owned"] as const;

function v2Manifest(permissions: readonly string[]): CodeGameManifestV2 {
  const result = validateCodeGameManifestV2({
    schemaVersion: 2,
    kind: "code-game",
    gameId: "test.camera.v2",
    displayName: "Camera V2",
    version: "0.1.0",
    entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
    citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: [], binding: "capability-based" },
    render: { compatibleProfiles: [] },
    presentation: { supported: ["exclusive"], default: "exclusive" },
    permissions,
    entries: [{ id: "default", export: "default", presentation: ["exclusive"] }],
    limits: { maxEntities: 4, maxProjectiles: 0 },
    assets: [{ id: "cube", path: "assets/cube.glb", type: "model/glb" }],
  });
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.diagnostics));
  if (!result.ok) throw new Error("unreachable");
  return result.value;
}

function v2Host(permissions: readonly string[], camera: CameraPortV1): CodeGameHostV2 {
  const game = v2Manifest(permissions);
  const grant: HostGrantV1 = Object.freeze({
    installationId: "installation-camera",
    runId: "run-camera",
    grantedPermissions: [...permissions],
    status: "active",
  });
  return new CodeGameHostV2({
    manifest: game,
    world: createSnapshotWorldAPIV2(compileWorldFixtureV1()),
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(game, [], grant),
    grant,
    camera,
  });
}

test("T-U4: camera.follow binds the named entity, not the first spawned one", async () => {
  const { port, calls } = recordingCamera();
  const world = createGameTestWorld();
  let context: CodeGameHostContextV1 | undefined;
  await world.launch(
    defineGame({
      id: "test.camera.follow",
      setup(value) {
        context = value as CodeGameHostContextV1;
      },
    }),
    {
      camera: port,
      manifestOverrides: {
        permissions: [...CAMERA_PERMISSIONS],
        world: { requiredCapabilities: [] },
      },
    },
  );
  assert.ok(context);
  const camera = context.camera;
  assert.ok(camera, "the camera surface exists when the host injected a port");

  const first = context.entities.spawn("test-cube", { position: [0, 0, 0] });
  const second = context.entities.spawn("test-cube", { position: [10, 0, 0] });

  camera.follow(second, { mode: "chase", distanceMeters: 12 });

  const follows = followCalls(calls);
  assert.equal(follows.length, 1);
  assert.equal(follows[0].entityId, second);
  assert.notEqual(follows[0].entityId, first);
  assert.equal(follows[0].options.mode, "chase");
  assert.equal(follows[0].options.distanceMeters, 12);
});

test("T-U4: the camera goes back to the host when the run ends", async () => {
  const { port, calls } = recordingCamera();
  const world = createGameTestWorld();
  let context: CodeGameHostContextV1 | undefined;
  await world.launch(
    defineGame({
      id: "test.camera.release",
      setup(value) {
        context = value as CodeGameHostContextV1;
      },
    }),
    {
      camera: port,
      manifestOverrides: {
        permissions: [...CAMERA_PERMISSIONS],
        world: { requiredCapabilities: [] },
      },
    },
  );
  assert.ok(context);
  const camera = context.camera;
  assert.ok(camera);

  const plane = context.entities.spawn("test-cube", { position: [0, 0, 0] });
  camera.follow(plane);
  assert.equal(releaseCalls(calls).length, 0, "the camera is still attached while the run lives");

  context.finish("success", "done");

  assert.equal(releaseCalls(calls).length, 1, "the run must hand the camera back exactly once");
  assert.equal(calls[calls.length - 1].kind, "release");
});

test("T-U4: every camera call passes the camera.control permission gate", async () => {
  const { port, calls } = recordingCamera();
  const world = createGameTestWorld();
  let context: CodeGameHostContextV1 | undefined;
  await world.launch(
    defineGame({
      id: "test.camera.denied",
      setup(value) {
        context = value as CodeGameHostContextV1;
      },
    }),
    {
      camera: port,
      manifestOverrides: {
        permissions: ["entities.write.owned"],
        world: { requiredCapabilities: [] },
      },
    },
  );
  assert.ok(context);
  const camera = context.camera;
  assert.ok(camera);

  const denied = { code: "game_permission_denied" };
  assert.throws(() => camera.follow("entity-1"), denied);
  assert.throws(() => camera.release(), denied);
  assert.throws(() => camera.lookAt({ entityId: "entity-1" }), denied);
  assert.equal(calls.length, 0, "a denied call must not reach the host");
});

test("T-U4: without a camera port the surface is absent, not a dead camera", async () => {
  const world = createGameTestWorld();
  let context: CodeGameHostContextV1 | undefined;
  await world.launch(
    defineGame({
      id: "test.camera.absent",
      setup(value) {
        context = value as CodeGameHostContextV1;
      },
    }),
    {
      manifestOverrides: {
        permissions: [...CAMERA_PERMISSIONS],
        world: { requiredCapabilities: [] },
      },
    },
  );
  assert.ok(context);
  assert.equal(context.camera, undefined);
  assert.equal("camera" in context, false);
});

test("T-U4: lookAt and release reach the port, and bad arguments are rejected", async () => {
  const { port, calls } = recordingCamera();
  const world = createGameTestWorld();
  let context: CodeGameHostContextV1 | undefined;
  await world.launch(
    defineGame({
      id: "test.camera.args",
      setup(value) {
        context = value as CodeGameHostContextV1;
      },
    }),
    {
      camera: port,
      manifestOverrides: {
        permissions: [...CAMERA_PERMISSIONS],
        world: { requiredCapabilities: [] },
      },
    },
  );
  assert.ok(context);
  const camera = context.camera;
  assert.ok(camera);

  const plane = context.entities.spawn("test-cube", { position: [0, 0, 0] });
  camera.lookAt({ entityId: plane, offset: [1, 2, 3] });
  camera.release();

  const lookAt = calls.filter((call) => call.kind === "lookAt");
  assert.equal(lookAt.length, 1);
  assert.equal(releaseCalls(calls).length, 1);

  const invalid = { code: "game_argument_invalid" };
  assert.throws(() => camera.lookAt({}), invalid);
  assert.throws(() => camera.follow(""), invalid);
  assert.throws(() => camera.follow(plane, { mode: "free" as never }), invalid);
  assert.throws(() => camera.follow(plane, { damping: 4 }), invalid);
});

test("T-U4: the V2 host — the Runner path — carries camera.control to the camera surface", async () => {
  const { port, calls } = recordingCamera();
  const runtime = v2Host(["camera.control", "entities.write.owned"], port);
  const game = runtime.manifest;

  await runtime.prepare({
    id: game.gameId,
    setup(ctx) {
      assert.ok(ctx.camera, "the V2 context carries the camera surface");
      const plane = ctx.entities.spawn("cube", { position: [0, 0, 0] });
      ctx.camera?.follow(plane, { mode: "chase" });
    },
  });
  await runtime.start();
  await runtime.dispose();

  assert.equal(followCalls(calls).length, 1);
  assert.equal(releaseCalls(calls).length, 1, "the ended run hands the camera back");
});

test("T-U4: the V2 host refuses the camera without the permission", async () => {
  const { port, calls } = recordingCamera();
  const runtime = v2Host(["entities.write.owned"], port);
  const game = runtime.manifest;

  await runtime.prepare({
    id: game.gameId,
    setup(ctx) {
      assert.ok(ctx.camera);
      assert.throws(() => ctx.camera?.follow("entity-1"), { code: "game_permission_denied" });
    },
  });
  await runtime.start();
  await runtime.dispose();

  assert.equal(followCalls(calls).length, 0, "a denied call must not reach the host");
});
