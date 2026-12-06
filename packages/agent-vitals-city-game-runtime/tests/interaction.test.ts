import test from "node:test";
import assert from "node:assert/strict";
import { InstalledGameRegistryV1, InteractionRouter } from "../src/interaction";
import type { InstalledGameV1 } from "@oh-agent/city-game-sdk/protocol";
import { createGameAccessV1, type HostGrantV1 } from "@oh-agent/city-game-sdk/protocol";
import { validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import type { GameLaunchAdapterV1, GameLaunchRequestV1 } from "../src/interaction";

const playerScope = { playerId: "player-1", kind: "local-profile" } as const;
const request: GameLaunchRequestV1 = {
  launchId: "launch-1",
  cityId: "city-1",
  cityRevision: 7,
  worldRevision: "world-1",
  snapshotDigest: "sha256:snapshot",
  interactionRevision: "interaction-1",
  target: { kind: "resident", id: "resident:linxia" },
  gameId: "community.romance",
  entry: "default",
  presentation: "overlay",
  playerScope,
};

function installation(overrides: Partial<InstalledGameV1> = {}): InstalledGameV1 {
  return Object.freeze({
    installationId: "installation-1",
    gameId: "community.romance",
    gameVersion: "1.0.0",
    kind: "code",
    contentDigest: "sha256:content",
    trustLevel: "local-trusted",
    status: "installed",
    entries: [{ id: "default", presentations: ["overlay"] }],
    ...overrides,
  });
}

function access(
  grant: HostGrantV1<typeof playerScope>,
  permissions: readonly string[] = ["world.read"],
  capabilities: readonly string[] = ["world.snapshot"],
  worldRequired: readonly string[] = ["world.snapshot"],
) {
  const manifest = validateCodeGameManifestV2({
    schemaVersion: 2,
    kind: "code-game",
    gameId: "community.romance",
    displayName: "Romance",
    version: "1.0.0",
    entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
    citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: [...worldRequired], binding: "capability-based" },
    render: { compatibleProfiles: [] },
    presentation: { supported: ["overlay"], default: "overlay" },
    permissions: [...permissions],
    entries: [{ id: "default", export: "default", presentation: ["overlay"] }],
    limits: { maxEntities: 1, maxProjectiles: 0 },
    assets: [],
  });
  assert.equal(manifest.ok, true);
  if (!manifest.ok) throw new Error("unreachable");
  return createGameAccessV1(manifest.value, capabilities, grant);
}

function setup(status: InstalledGameV1["status"] = "installed") {
  const registry = new InstalledGameRegistryV1();
  registry.register(installation({ status }));
  const grant: HostGrantV1<typeof playerScope> = {
    installationId: "installation-1",
    runId: "launch-1",
    playerScope,
    grantedPermissions: ["world.read"],
    status: "active",
  };
  let launches = 0;
  const adapter: GameLaunchAdapterV1 = {
    launch: async (input) => {
      launches += 1;
      return {
        launchId: input.launchId,
        runId: "run-1",
        installationId: "installation-1",
        gameId: input.gameId,
        entry: input.entry,
        presentation: input.presentation,
      };
    },
  };
  const router = new InteractionRouter(registry, {
    declarative: adapter,
    "legacy-runtime": adapter,
    code: adapter,
    revisions: () => ({ worldRevision: "world-1", interactionRevision: "interaction-1" }),
  });
  return { registry, router, grant, access: access(grant), adapter, launches: () => launches };
}

test("InstalledGameRegistry preserves immutable identity and rejects a swapped package", () => {
  const registry = new InstalledGameRegistryV1();
  const original = installation();
  registry.register(original);
  registry.register(original);
  assert.equal(registry.list().length, 1);
  assert.throws(() => registry.register(installation({ contentDigest: "sha256:other" })), /different content/);
  assert.throws(() => registry.findGame("missing"), /not installed/);
});

test("InteractionRouter launches through the unified read model exactly once per launchId", async () => {
  const { router, grant, access, launches } = setup();
  const first = await router.launch(request, access, grant);
  const second = await router.launch(request, access, grant);
  assert.equal(first.runId, "run-1");
  assert.equal(second.runId, "run-1");
  assert.equal(launches(), 1);
  await assert.rejects(() => router.launch({ ...request, launchId: "bad-entry", entry: "other" }, access, grant), /no registered entry/);
  await assert.rejects(() => router.launch({ ...request, launchId: "bad-presentation", presentation: "exclusive" }, access, grant), /does not support/);
});

test("InteractionRouter fails closed on revision, permission and installation state", async () => {
  const { registry, router, grant, access } = setup();
  await assert.rejects(
    () => router.launch({ ...request, interactionRevision: "stale" }, access, grant),
    /revision changed/,
  );
  await assert.rejects(
    () => router.launch(request, access, { ...grant, status: "revoked" }),
    /permission denied/,
  );
  registry.register(installation({ installationId: "another-game", gameId: "community.other" }));
  await assert.rejects(() => router.launch(request, access, { ...grant, installationId: "another-game" }), /different game installation/);
  registry.register(installation({ installationId: "another-installation", gameVersion: "2.0.0" }));
  await router.launch(request, access, grant);
  await assert.rejects(() => router.launch(request, access, { ...grant, status: "revoked" }), /permission denied/);
  await assert.rejects(() => router.launch(request, access, { ...grant, installationId: "another-installation" }), /permission denied/);
  const revoked = setup("revoked");
  await assert.rejects(() => revoked.router.launch(request, revoked.access, revoked.grant), /is revoked/);
});

test("launch authorization accepts games that never declare world.read", async () => {
  // F4 回归（授权签发审查 2026-12-06）：启动基线不得假设 world.read——纯
  // 输入/HUD 类游戏（manifest 只声明无世界能力映射的权限）必须可启动。
  const grant: HostGrantV1<typeof playerScope> = {
    installationId: "installation-1",
    runId: "launch-1",
    playerScope,
    grantedPermissions: ["input.read"],
    status: "active",
  };
  const registry = new InstalledGameRegistryV1();
  registry.register(installation());
  const adapter: GameLaunchAdapterV1 = {
    launch: async (input) => ({
      launchId: input.launchId,
      runId: "run-1",
      installationId: "installation-1",
      gameId: input.gameId,
      entry: input.entry,
      presentation: input.presentation,
    }),
  };
  const router = new InteractionRouter(registry, {
    declarative: adapter,
    "legacy-runtime": adapter,
    code: adapter,
    revisions: () => ({ worldRevision: "world-1", interactionRevision: "interaction-1" }),
  });
  const result = await router.launch(request, access(grant, ["input.read"], [], []), grant);
  assert.equal(result.runId, "run-1");
});

test("launch authorization still requires every declared world capability", async () => {
  const { router, grant } = setup();
  await assert.rejects(
    () => router.launch(request, access(grant, ["world.read"], []), grant),
    /permission denied: world\.read: capability-unavailable/,
  );
});

test("empty permission sets still bind the player and installation", async () => {
  const { router, grant } = setup();
  const empty = { ...access(grant), requestedPermissions: [] };
  await assert.rejects(() => router.launch({ ...request, playerScope: { ...playerScope, playerId: "other" } }, empty, grant), /permission denied/);
  await assert.rejects(() => router.launch(request, { ...empty, installationId: "other" }, grant), /permission denied/);
  await router.launch(request, empty, grant);
});

test("navigation launches require an available navigation capability", async () => {
  const { router, grant } = setup();
  const navGrant = { ...grant, grantedPermissions: ["navigation.query"] as const };
  await assert.rejects(() => router.launch(request, access(navGrant, ["navigation.query"], [], []), navGrant), /capability-unavailable/);
  await router.launch(request, access(navGrant, ["navigation.query"], ["navigation.surface"], []), navGrant);
});
