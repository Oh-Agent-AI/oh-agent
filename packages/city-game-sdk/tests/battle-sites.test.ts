import test from "node:test";
import assert from "node:assert/strict";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { CodeGameHostV2 } from "../src/host/codeGameHostV2";
import { createSnapshotWorldAPIV2 } from "../src/host/snapshotWorld";
import { createGameAccessV1, type HostGrantV1 } from "../src/protocol/access";
import { validateCodeGameManifestV2, type CodeGameManifestV2 } from "../src/protocol/manifestV2";
import type { BattleSiteBatchV1, BattleWorldIdentityV1, WorldAPIV2 } from "../src/api/v2";
import type { BattleSiteCandidateV1 } from "../src/api/types";

/**
 * RUN-04 W4-A battle channel (D4-03 candidate C, H3 / I4-08): the host only
 * hands the game candidates that were derived from the very world frozen for
 * this run, and rejects anything else explicitly before the game's setup runs.
 */

const candidate = (id = "battle-site:flat", kind = "flat"): BattleSiteCandidateV1 =>
  ({ id, kind, payload: { originX: 0, originZ: 0, yaw: 0 } });

function manifest(): CodeGameManifestV2 {
  const result = validateCodeGameManifestV2({
    schemaVersion: 2,
    kind: "code-game",
    gameId: "test.host-v2",
    displayName: "Battle Sites",
    version: "0.1.0",
    entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
    citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: ["world.snapshot"], binding: "capability-based" },
    render: { compatibleProfiles: [] },
    presentation: { supported: ["exclusive"], default: "exclusive" },
    permissions: ["world.read"],
    entries: [{ id: "default", export: "default", presentation: ["exclusive"] }],
    limits: { maxEntities: 4, maxProjectiles: 0 },
    assets: [],
  });
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.diagnostics));
  if (!result.ok) throw new Error("unreachable");
  return result.value;
}

/** Identity of the fixture world, read through the same WorldAPIV2 the game gets. */
function frozenIdentity(world: WorldAPIV2): BattleWorldIdentityV1 {
  const header = world.header();
  return { cityId: header.cityId, cityRevision: header.cityRevision, snapshotDigest: header.snapshotDigest };
}

function hostWithBatch(
  batch: ((frozen: BattleWorldIdentityV1) => BattleSiteBatchV1) | undefined,
  options: { grantedPermissions?: readonly string[] } = {},
): { game: CodeGameHostV2; world: WorldAPIV2 } {
  const game = manifest();
  const grant: HostGrantV1 = Object.freeze({
    installationId: "installation-battle",
    runId: "run-battle",
    grantedPermissions: [...(options.grantedPermissions ?? ["world.read"])],
    status: "active",
  });
  const world = createSnapshotWorldAPIV2(compileWorldFixtureV1());
  const resolved = batch ? batch(frozenIdentity(world)) : undefined;
  const runtime = new CodeGameHostV2({
    manifest: game,
    world,
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(game, ["world.snapshot"], grant),
    grant,
    cleanupTimeoutMs: 2,
    ...(resolved ? { battleSites: resolved } : {}),
  });
  return { game: runtime, world };
}

test("a batch bound to the frozen world reaches the game with its identity and deep-copied sites", async () => {
  const { game, world } = hostWithBatch((frozen) => ({
    world: frozen,
    sites: [candidate("battle-site:flat"), candidate("battle-site:ridge", "ridge")],
  }));
  await game.prepare({ id: "test.host-v2", setup: (ctx) => {
    assert.ok(ctx.battle, "candidates are present so ctx.battle must exist");
    const identity = ctx.battle.worldIdentity();
    assert.deepEqual(identity, frozenIdentity(world));
    assert.deepEqual(identity, {
      cityId: ctx.world.header().cityId,
      cityRevision: ctx.world.header().cityRevision,
      snapshotDigest: ctx.world.header().snapshotDigest,
    }, "the batch identity equals the world header the game itself sees");
    const first = ctx.battle.sites();
    assert.equal(first.length, 2);
    const second = ctx.battle.sites();
    assert.notEqual(first, second, "sites() returns a fresh deep copy per call");
    assert.deepEqual(second, [
      candidate("battle-site:flat"),
      candidate("battle-site:ridge", "ridge"),
    ]);
    assert.deepEqual(ctx.battle.worldIdentity(), identity);
  } });
  await game.start();
});

test("sites() stays behind the world.read gate", async () => {
  const { game } = hostWithBatch((frozen) => ({ world: frozen, sites: [candidate()] }), { grantedPermissions: [] });
  await game.prepare({ id: "test.host-v2", setup: (ctx) => {
    assert.throws(() => ctx.battle?.sites(), { code: "game_permission_denied" });
  } });
  await game.dispose();
});

for (const field of ["cityId", "cityRevision", "snapshotDigest"] as const) {
  test(`prepare() rejects a batch derived from a different world (${field}) before setup runs`, async () => {
    const { game } = hostWithBatch((frozen) => ({
      world: { ...frozen, [field]: field === "cityRevision" ? 8 : "sha256:other" },
      sites: [candidate()],
    }));
    let setups = 0;
    await assert.rejects(
      game.prepare({ id: "test.host-v2", setup: () => { setups += 1; } }),
      { code: "game_world_revision_conflict" },
    );
    assert.equal(setups, 0, "the game's setup must not run for a mismatched world");
    assert.equal(game.status, "created", "a rejected pre-check must not strand the host in preparing");
    await game.dispose();
  });
}

for (const field of ["cityId", "cityRevision", "snapshotDigest"] as const) {
  test(`prepare() rejects a batch whose world identity is incomplete (${field} missing)`, async () => {
    const { game } = hostWithBatch((frozen) => ({
      world: { ...frozen, [field]: undefined } as unknown as BattleWorldIdentityV1,
      sites: [candidate()],
    }));
    let setups = 0;
    await assert.rejects(
      game.prepare({ id: "test.host-v2", setup: () => { setups += 1; } }),
      { code: "game_argument_invalid" },
    );
    assert.equal(setups, 0, "an unbound batch must never reach the game");
    await game.dispose();
  });
}

test("prepare() rejects a batch whose identity cannot be verified at all", async () => {
  const { game, world } = hostWithBatch(undefined);
  const headerless = Object.freeze({
    ...world,
    header: () => ({} as unknown as ReturnType<WorldAPIV2["header"]>),
  }) as WorldAPIV2;
  const grant: HostGrantV1 = Object.freeze({
    installationId: "installation-battle",
    runId: "run-battle",
    grantedPermissions: ["world.read"],
    status: "active",
  });
  const manifestV2 = manifest();
  const runtime = new CodeGameHostV2({
    manifest: manifestV2,
    world: headerless,
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(manifestV2, ["world.snapshot"], grant),
    grant,
    cleanupTimeoutMs: 2,
    battleSites: { world: frozenIdentity(world), sites: [candidate()] },
  });
  await assert.rejects(
    runtime.prepare({ id: "test.host-v2", setup: () => { assert.fail("setup must not run"); } }),
    { code: "game_world_revision_conflict" },
  );
  await runtime.dispose();
});

test("an empty batch keeps ctx.battle absent (a genuine no-battlefield city is an explicit result)", async () => {
  const { game } = hostWithBatch((frozen) => ({ world: frozen, sites: [] }));
  await game.prepare({ id: "test.host-v2", setup: (ctx) => {
    assert.equal(ctx.battle, undefined);
  } });
  await game.start();
});

test("an absent batch keeps ctx.battle absent", async () => {
  const { game } = hostWithBatch(undefined);
  await game.prepare({ id: "test.host-v2", setup: (ctx) => {
    assert.equal(ctx.battle, undefined);
  } });
  await game.start();
});

test("prepare() rejects a batch over the candidate count budget", async () => {
  const { game } = hostWithBatch((frozen) => ({
    world: frozen,
    sites: [0, 1, 2, 3, 4, 5].map((index) => candidate(`battle-site:${index}`)),
  }));
  let setups = 0;
  await assert.rejects(
    game.prepare({ id: "test.host-v2", setup: () => { setups += 1; } }),
    { code: "game_ui_budget_exceeded" },
  );
  assert.equal(setups, 0);
  await game.dispose();
});

test("prepare() rejects a candidate over the 32 KiB budget", async () => {
  const oversized: BattleSiteCandidateV1 = {
    id: "battle-site:flat",
    kind: "flat",
    payload: { blob: "x".repeat(32 * 1024 + 1) },
  };
  const { game } = hostWithBatch((frozen) => ({ world: frozen, sites: [oversized] }));
  let setups = 0;
  await assert.rejects(
    game.prepare({ id: "test.host-v2", setup: () => { setups += 1; } }),
    { code: "game_runtime_fault" },
  );
  assert.equal(setups, 0);
  await game.dispose();
});
