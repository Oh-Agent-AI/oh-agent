import test from "node:test";
import assert from "node:assert/strict";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { CodeGameHostV2, createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { createGameAccessV1, validateCodeGameManifestV2, type HostGrantV1 } from "@oh-agent/city-game-sdk/protocol";
import { createRunnerKeyboard } from "../src/run/runnerKeyboard.ts";

test("runner keyboard drives a granted host game and its HUD through finish", async () => {
  const checked = validateCodeGameManifestV2({ schemaVersion: 2, kind: "code-game", gameId: "test.runner-input", displayName: "Runner input", version: "1.0.0", entry: "src/index.ts",
    sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 }, citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: ["world.snapshot"], binding: "capability-based" }, render: { compatibleProfiles: [] },
    presentation: { supported: ["exclusive"], default: "exclusive" }, permissions: ["world.read", "input.read", "ui.hud"],
    entries: [{ id: "main", export: "default", presentation: ["exclusive"] }], limits: { maxEntities: 1, maxProjectiles: 0 }, assets: [] });
  assert.ok(checked.ok, checked.ok ? "" : JSON.stringify(checked.diagnostics));
  const manifest = checked.value;
  const grant: HostGrantV1 = { installationId: "installation-runner", runId: "run-runner", grantedPermissions: manifest.permissions, status: "active" };
  const host = new CodeGameHostV2({ manifest, world: createSnapshotWorldAPIV2(compileWorldFixtureV1()), seed: 42, runId: grant.runId,
    access: createGameAccessV1(manifest, ["world.snapshot"], grant), grant });
  await host.prepare({ id: manifest.gameId, setup(ctx) {
    const cityId = ctx.world.header().cityId;
    ctx.onFixedUpdate(() => {
      const actions = ctx.input.actions();
      ctx.ui.setHud({ cityId, thrust: Number(actions.thrust ?? 0) });
      if (actions.confirm === true) ctx.finish("success", "user_exit");
    });
  } });
  await host.start();
  const keyboard = createRunnerKeyboard(actions => host.setInput(actions));
  keyboard.update("KeyW", true);
  host.step();
  assert.deepEqual(host.telemetry().hud, { cityId: "city-fixture", thrust: 1 });
  keyboard.clear();
  host.step();
  assert.equal(host.telemetry().hud?.thrust, 0);
  keyboard.update("Space", true);
  host.step();
  assert.equal(host.telemetry().outcome, "success");
  assert.equal(host.telemetry().reason, "user_exit");
  await host.dispose();
});
