import test from "node:test";
import assert from "node:assert/strict";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { sha256Bytes } from "@oh-agent/city-sdk";
import { CodeGameHostV2 } from "../src/host/codeGameHostV2";
import { createSnapshotWorldAPIV2 } from "../src/host/snapshotWorld";
import { createGameAccessV1, type HostGrantV1 } from "../src/protocol/access";
import { validateCodeGameManifestV2, type CodeGameManifestV2 } from "../src/protocol/manifestV2";
import { buildVersionedCollisionIndex } from "../src/surface/collisionIndex";
import type { SolidInput } from "../src/surface/staticSolidContracts";
import type { PhysicsProviderV1 } from "../src/host/types";
import type { PhysicsQueryV1 } from "../src/api/types";

function manifest(permissions: readonly string[]): CodeGameManifestV2 {
  const result = validateCodeGameManifestV2({
    schemaVersion: 2,
    kind: "code-game",
    gameId: "test.host-v2",
    displayName: "Host V2",
    version: "0.1.0",
    entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
    citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: permissions.includes("world.read") ? ["world.snapshot"] : [], binding: "capability-based" },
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
}

function host(permissions = ["world.read", "ui.hud", "entities.write.owned", "input.read"]): CodeGameHostV2 {
  const game = manifest(permissions);
  const grant: HostGrantV1 = Object.freeze({
    installationId: "installation-v2",
    runId: "run-v2",
    grantedPermissions: permissions,
    status: "active",
  });
  return new CodeGameHostV2({
    manifest: game,
    world: createSnapshotWorldAPIV2(compileWorldFixtureV1()),
    seed: 42,
    runId: "run-v2",
    access: createGameAccessV1(game, ["world.snapshot"], grant),
    grant,
    cleanupTimeoutMs: 2,
  });
}

test("V2 refuses access built for a broader manifest and retains its own declaration", async () => {
  const restricted = manifest(["ui.hud"]);
  const broader = manifest(["ui.hud", "world.read"]);
  const grant: HostGrantV1 = { installationId: "installation-v2", runId: "run-v2",
    grantedPermissions: ["ui.hud", "world.read"], status: "active" };
  const base = { manifest: restricted, world: createSnapshotWorldAPIV2(compileWorldFixtureV1()), seed: 42, runId: grant.runId, grant };
  assert.throws(() => new CodeGameHostV2({ ...base, access: createGameAccessV1(broader, ["world.snapshot"], grant) }),
    { code: "game_permission_denied" });

  const mutableAccess = { ...createGameAccessV1(restricted, ["world.snapshot"], grant), requestedPermissions: ["ui.hud"] as ("ui.hud" | "world.read")[] };
  const runtime = new CodeGameHostV2({ ...base, access: mutableAccess });
  mutableAccess.requestedPermissions.push("world.read");
  await runtime.prepare({ id: restricted.gameId, setup(ctx) {
    assert.throws(() => ctx.world.header(), { code: "game_permission_denied" });
  } });
  await runtime.dispose();
});

test("V2 enforces the current grant on delegated input, HUD, entity and audio APIs", async () => {
  const declared = ["world.read", "input.read", "ui.hud", "entities.write.owned", "audio.play.assets"] as const;
  const game = manifest(declared);
  const grant: HostGrantV1 = {
    installationId: "installation-v2", runId: "run-v2", grantedPermissions: ["world.read"], status: "active",
  };
  const runtime = new CodeGameHostV2({
    manifest: game, world: createSnapshotWorldAPIV2(compileWorldFixtureV1()), seed: 42,
    runId: grant.runId, access: createGameAccessV1(game, ["world.snapshot"], grant), grant,
  });
  await runtime.prepare({ id: game.gameId, setup(ctx) {
    const permissionDenied = { code: "game_permission_denied" };
    assert.equal(ctx.world.header().cityId, "city-fixture");
    assert.throws(() => ctx.input.actions(), permissionDenied);
    assert.throws(() => ctx.ui.setHud({ score: 0 }), permissionDenied);
    assert.throws(() => ctx.entities.spawn("cube", { position: [0, 0, 0] }), permissionDenied);
    assert.throws(() => ctx.audio.play("local-sound"), permissionDenied);
  } });
  await runtime.dispose();
});

test("V2 runs a synchronous setup and one async onStart to completion", async () => {
  const events: string[] = [];
  const game = host();
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      events.push("setup");
      ctx.onStart(async () => {
        events.push("start");
        assert.equal(ctx.world.header().cityId, "city-fixture");
      });
      ctx.onDispose(() => {
        events.push("dispose-sync");
      });
      ctx.onDispose(async () => {
        events.push("dispose-async");
      });
    },
  });
  await game.start();
  assert.deepEqual(events, ["setup", "start", "dispose-async", "dispose-sync"]);
  assert.equal(game.status, "finished");
  assert.equal(game.telemetry().disposed, true);
});

test("V2 rejects a second onStart registration", async () => {
  const game = host();
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      ctx.onStart(async () => undefined);
      assert.throws(() => ctx.onStart(async () => undefined), /only one onStart/);
    },
  });
  await game.start();
  assert.equal(game.status, "finished");
});

test("V2 cancellation aborts a pending onStart and still releases the inner host", async () => {
  const game = host();
  let settle: (() => void) | undefined;
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      ctx.onStart(() => new Promise<void>((resolve) => {
        settle = resolve;
      }));
    },
  });
  const starting = game.start();
  await Promise.resolve();
  await game.stop();
  assert.equal(game.status, "stopped");
  assert.equal(game.telemetry().disposed, true);
  settle?.();
  await starting;
});

test("V2 world calls fail closed when the Host Grant is missing", async () => {
  const game = host(["ui.hud"]);
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      ctx.onStart(async () => {
        assert.throws(() => ctx.world.header(), /world access denied/);
      });
    },
  });
  await game.start();
  assert.equal(game.status, "finished");
});

test("V2 supports the fixed-step V1-compatible path when no onStart is registered", async () => {
  const game = host();
  let ticks = 0;
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      ctx.onFixedUpdate(() => {
        ticks += 1;
      });
    },
  });
  await game.start();
  game.step();
  game.pause();
  game.step();
  game.resume();
  game.step();
  assert.equal(ticks, 2);
  await game.stop();
  assert.equal(game.status, "stopped");
});

test("a denied model open never invokes the asset source", async () => {
  let opens = 0;
  const bytes = new TextEncoder().encode("model");
  const digest = `sha256:${Array.from(sha256Bytes(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const game = manifest(["world.read"]);
  const grant: HostGrantV1 = Object.freeze({
    installationId: "installation-v2",
    runId: "run-v2",
    grantedPermissions: ["ui.hud"],
    status: "active",
  });
  const world = createSnapshotWorldAPIV2(compileWorldFixtureV1(), {
    models: { [digest]: () => {
      opens += 1;
      return bytes;
    } },
  });
  const gameHost = new CodeGameHostV2({
    manifest: game,
    world,
    seed: 42,
    runId: "run-v2",
    access: createGameAccessV1(game, ["world.snapshot"], grant),
    grant,
    cleanupTimeoutMs: 2,
  });
  await gameHost.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      ctx.onStart(async () => {
        assert.throws(() => ctx.world.openModel(digest), /world access denied/);
      });
    },
  });
  await gameHost.start();
  assert.equal(opens, 0);
});

const storyRule = {
  ruleId: "date-saturday",
  version: 1,
  trigger: { kind: "calendar", recurrence: "once", atUtcMs: 1_000 },
  conditions: [],
  action: { kind: "offer-dialogue", eventId: "date-reminder" },
  missedPolicy: "persist",
} as const;

test("V2 story scheduling is host-mediated and permission checked", async () => {
  let schedules = 0;
  const story = {
    resolveLocalTime: async () => ({ atUtcMs: 1_000, clockRevision: "clock-1" }),
    schedule: async (rule: typeof storyRule, _options: { expectedStoryRevision: string; expectedClockRevision: string; operationId: string }) => {
      schedules += 1;
      return { ruleId: rule.ruleId, storyRevision: "0" };
    },
    cancel: async () => {},
    list: async () => [],
  };
  const deniedManifest = manifest(["world.read"]);
  const deniedGrant: HostGrantV1 = Object.freeze({ installationId: "installation-v2", runId: "run-v2", grantedPermissions: ["world.read"], status: "active" });
  const denied = new CodeGameHostV2({ manifest: deniedManifest, world: createSnapshotWorldAPIV2(compileWorldFixtureV1()), seed: 42,
    runId: "run-v2", access: createGameAccessV1(deniedManifest, ["world.snapshot"], deniedGrant), grant: deniedGrant, story });
  await denied.prepare({ id: "test.host-v2", setup: (ctx) => {
    ctx.onStart(async () => {
      assert.throws(() => ctx.story?.schedule(storyRule, { expectedStoryRevision: "0", expectedClockRevision: "clock-1", operationId: "schedule-1" }), /access denied/);
    });
  } });
  await denied.start();
  assert.equal(schedules, 0);

  const allowedManifest = manifest(["world.read", "story.schedule"]);
  const allowedGrant: HostGrantV1 = Object.freeze({ installationId: "installation-v2", runId: "run-v2", grantedPermissions: ["world.read", "story.schedule"], status: "active" });
  const allowed = new CodeGameHostV2({ manifest: allowedManifest, world: createSnapshotWorldAPIV2(compileWorldFixtureV1()), seed: 42,
    runId: "run-v2", access: createGameAccessV1(allowedManifest, ["world.snapshot"], allowedGrant), grant: allowedGrant, story });
  await allowed.prepare({ id: "test.host-v2", setup: (ctx) => {
    ctx.onStart(async () => {
      const result = await ctx.story?.schedule(storyRule, { expectedStoryRevision: "0", expectedClockRevision: "clock-1", operationId: "schedule-1" });
      assert.equal(result?.ruleId, "date-saturday");
    });
  } });
  await allowed.start();
  assert.equal(schedules, 1);
});

const dialogueInput = {
  speaker: { displayName: "Xia", residentId: "resident:xia" },
  text: "Would you like to meet on Saturday?",
  choices: [{ id: "yes", label: "Yes" }, { id: "no", label: "Not now" }],
} as const;

test("V2 dialogue is permission checked and pending opens are cancelled on stop", async () => {
  let opens = 0;
  let closes = 0;
  let rejectOpen: ((reason: Error) => void) | null = null;
  const dialogue = {
    open: async (_input: typeof dialogueInput) => {
      opens += 1;
      return new Promise<{ choiceId: string }>((_resolve, reject) => { rejectOpen = reject; });
    },
    close: () => {
      closes += 1;
      rejectOpen?.(new Error("game_dialogue_closed"));
      rejectOpen = null;
    },
  };
  const deniedManifest = manifest(["world.read"]);
  const deniedGrant: HostGrantV1 = Object.freeze({ installationId: "installation-v2", runId: "run-v2", grantedPermissions: ["world.read"], status: "active" });
  const denied = new CodeGameHostV2({ manifest: deniedManifest, world: createSnapshotWorldAPIV2(compileWorldFixtureV1()), seed: 42,
    runId: "run-v2", access: createGameAccessV1(deniedManifest, ["world.snapshot"], deniedGrant), grant: deniedGrant, dialogue });
  await denied.prepare({ id: "test.host-v2", setup: (ctx) => {
    ctx.onStart(async () => { await assert.rejects(() => ctx.dialogue!.open(dialogueInput), /access denied/); });
  } });
  await denied.start();
  assert.equal(opens, 0);

  const allowedManifest = manifest(["world.read", "ui.dialogue"]);
  const allowedGrant: HostGrantV1 = Object.freeze({ installationId: "installation-v2", runId: "run-v2", grantedPermissions: ["world.read", "ui.dialogue"], status: "active" });
  const allowed = new CodeGameHostV2({ manifest: allowedManifest, world: createSnapshotWorldAPIV2(compileWorldFixtureV1()), seed: 42,
    runId: "run-v2", access: createGameAccessV1(allowedManifest, ["world.snapshot"], allowedGrant), grant: allowedGrant, dialogue });
  await allowed.prepare({ id: "test.host-v2", setup: (ctx) => {
    ctx.onStart(async () => { await ctx.dialogue?.open(dialogueInput); });
  } });
  const starting = allowed.start();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(opens, 1);
  await allowed.stop();
  await assert.rejects(starting, /game_dialogue_closed/);
  assert.equal(closes, 1);
  assert.equal(allowed.status, "cancelled");
});

test("V2 storage requires a live grant and rechecks it after asynchronous reads", async () => {
  let calls = 0;
  let completeRead!: (value: { value: unknown; revision: string }) => void;
  const pending = new Promise<{ value: unknown; revision: string }>((resolve) => { completeRead = resolve; });
  const storage = {
    get: async <T>(_key: string) => { calls++; return await pending as { value: T | null; revision: string }; },
    compareAndSet: async <T>(_input: { key: string; expectedRevision: string; value: T; operationId: string }) => { calls++; return { revision: "1" }; },
    delete: async (_input: { key: string; expectedRevision: string; operationId: string }) => { calls++; },
  };
  const game = manifest(["world.read", "storage.game"]);
  const permissions: ("world.read" | "storage.game")[] = ["world.read", "storage.game"];
  const grant: HostGrantV1 = { installationId: "installation-v2", runId: "run-v2", grantedPermissions: permissions, status: "active" };
  const runtime = new CodeGameHostV2({ manifest: game, world: createSnapshotWorldAPIV2(compileWorldFixtureV1()), seed: 42,
    runId: "run-v2", access: createGameAccessV1(game, ["world.snapshot"], grant), grant, storage });
  await runtime.prepare({ id: game.gameId, setup(ctx) {
    ctx.onStart(async () => {
      assert.equal((await ctx.storage!.compareAndSet({ key: "profile:v1", expectedRevision: "0", value: { score: 1 }, operationId: "op1" })).revision, "1");
      await ctx.storage!.delete({ key: "profile:v1", expectedRevision: "1", operationId: "op2" });
      const read = ctx.storage!.get("profile:v1");
      permissions.splice(permissions.indexOf("storage.game"), 1);
      completeRead({ value: { score: 1 }, revision: "1" });
      await assert.rejects(read, /access denied/);
      await assert.rejects(() => ctx.storage!.get("profile:v1"), /access denied/);
    });
  } });
  await runtime.start();
  assert.equal(calls, 3, "revoked request must not reach the storage adapter");
});
/** One frozen building in the index's native layout units: x ∈ [55, 65]. */
const hostBuilding = (): SolidInput => ({
  id: "host-building",
  role: "structure",
  kind: "box",
  center: { x: 60, y: 5, z: 0 },
  halfAxes: [
    { x: 5, y: 0, z: 0 },
    { x: 0, y: 5, z: 0 },
    { x: 0, y: 0, z: 5 },
  ],
});

/** A metre-space query that flies straight into the building above. */
const physicsQuery: PhysicsQueryV1 = {
  from: [100, 4, 0],
  to: [140, 4, 0],
  heading: 0,
  pitch: 0,
  roll: 0,
  halfLength: 2,
  halfWidth: 2,
  halfHeight: 1,
};

function physicsHost(options: {
  permissions?: readonly string[];
  grantedPermissions?: readonly string[];
  physics?: PhysicsProviderV1;
}): CodeGameHostV2 {
  const permissions = options.permissions ?? ["world.read"];
  const game = manifest(permissions);
  const grant: HostGrantV1 = Object.freeze({
    installationId: "installation-v2",
    runId: "run-v2",
    grantedPermissions: options.grantedPermissions ?? permissions,
    status: "active",
  });
  return new CodeGameHostV2({
    manifest: game,
    world: createSnapshotWorldAPIV2(compileWorldFixtureV1()),
    seed: 42,
    runId: "run-v2",
    access: createGameAccessV1(game, ["world.snapshot"], grant),
    grant,
    cleanupTimeoutMs: 2,
    ...(options.physics ? { physics: options.physics } : {}),
  });
}

function readyProvider(): PhysicsProviderV1 {
  const built = buildVersionedCollisionIndex("host-solids-rev-1", [hostBuilding()]);
  if (built.status !== "ready") throw new Error(`expected a ready index, got ${built.reason}`);
  return { status: "ready", index: built.index };
}

test("V2 assembles the physics surface over the host's frozen solid set", async () => {
  const game = physicsHost({ physics: readyProvider() });
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      assert.notEqual(ctx.physics, undefined);
      const result = ctx.physics!.sweep(physicsQuery);
      assert.equal(result.status, "contact");
      assert.equal(result.contact?.obstacleId, "host-building");
      assert.equal(result.revision, "host-solids-rev-1");
    },
  });
  await game.start();
  await game.stop();
  assert.equal(game.status, "stopped");
});

test("V2 leaves the physics surface absent when the host injects no solid set", async () => {
  const game = physicsHost({});
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      assert.equal(ctx.physics, undefined);
    },
  });
  await game.start();
  await game.stop();
  assert.equal(game.status, "stopped");
});

test("V2 denies physics queries without a live world.read grant", async () => {
  const game = physicsHost({ permissions: ["world.read"], grantedPermissions: [], physics: readyProvider() });
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      assert.throws(() => ctx.physics!.sweep(physicsQuery), { code: "game_permission_denied" });
      assert.throws(() => ctx.physics!.overlap(physicsQuery), { code: "game_permission_denied" });
    },
  });
  await game.start();
  await game.stop();
  assert.equal(game.status, "stopped");
});

test("V2 denies physics queries when the manifest does not request world.read", async () => {
  const game = physicsHost({ permissions: ["ui.hud"], grantedPermissions: ["ui.hud"], physics: readyProvider() });
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      assert.throws(() => ctx.physics!.sweep(physicsQuery), { code: "game_permission_denied" });
    },
  });
  await game.start();
  await game.stop();
  assert.equal(game.status, "stopped");
});

test("V2 reports an unavailable solid set as unresolved, never as clear", async () => {
  const game = physicsHost({
    physics: { status: "unavailable", revision: "host-solids-rev-broken", reason: "budget" },
  });
  await game.prepare({
    id: "test.host-v2",
    setup: (ctx) => {
      const result = ctx.physics!.sweep(physicsQuery);
      assert.equal(result.status, "unresolved");
      assert.notEqual(result.status, "clear");
      assert.equal(result.reason, "budget");
      assert.equal(result.revision, "host-solids-rev-broken");
      assert.equal(result.contact, null);
    },
  });
  await game.start();
  await game.stop();
  assert.equal(game.status, "stopped");
});

