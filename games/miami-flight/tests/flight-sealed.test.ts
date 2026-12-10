import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { CodeGameHostV2, createSnapshotWorldAPIV2 } from "@oh-agent/city-game-sdk/host";
import { buildCollisionIndex } from "@oh-agent/city-game-sdk/surface";
import { createGameAccessV1, validateCodeGameManifestV2 } from "@oh-agent/city-game-sdk/protocol";
import { createFlightTrial } from "../src/trial.ts";
import { flightAnchorsInKernelUnits } from "../src/units.ts";
import type { FlightInputState } from "../src/types.ts";

const DT = 1 / 60;

function sealedBuild(): { dir: URL; manifest: Extract<ReturnType<typeof validateCodeGameManifestV2>, { ok: true }>["value"] } {
  const root = new URL("../dist/", import.meta.url);
  const builds = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => new URL(`${entry.name}/`, root))
    .filter(dir => {
      try { readFileSync(new URL("build.json", dir)); return true; } catch { return false; }
    });
  assert.equal(builds.length, 1, "the package must ship exactly one verified sealed build");
  const dir = builds[0];
  const parsed = validateCodeGameManifestV2(JSON.parse(readFileSync(new URL("manifest.json", dir), "utf8")));
  assert.equal(parsed.ok, true, JSON.stringify(parsed.ok ? [] : parsed.diagnostics));
  if (!parsed.ok) throw new Error("unreachable");
  const record = JSON.parse(readFileSync(new URL("build.json", dir), "utf8")) as { bundleDigest: string; assetDigests: Record<string, string> };
  const bundle = readFileSync(new URL("game.js", dir));
  assert.equal(`sha256:${createHash("sha256").update(bundle).digest("hex")}`, record.bundleDigest);
  for (const [asset, digest] of Object.entries(record.assetDigests)) {
    assert.equal(`sha256:${createHash("sha256").update(readFileSync(new URL(asset, dir))).digest("hex")}`, digest, asset);
  }
  return { dir, manifest: parsed.value };
}

function pilot(trial: ReturnType<typeof createFlightTrial>): FlightInputState {
  const state = trial.state;
  const target = trial.target();
  if (!target) return { throttleUp: false, throttleDown: false, turnLeft: false, turnRight: false, pitchUp: false, pitchDown: false };
  const desired = Math.atan2(target.z - state.z, target.x - state.x);
  let delta = desired - state.heading;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return {
    throttleUp: state.speed < trial.params.cruiseSpeed,
    throttleDown: state.speed > trial.params.cruiseSpeed * 1.12,
    turnLeft: delta < -0.06,
    turnRight: delta > 0.06,
    pitchUp: target.y - state.y > 1.5,
    pitchDown: target.y - state.y < -1.5,
  };
}

function keys(input: FlightInputState): Record<string, boolean> {
  return {
    ...(input.throttleUp ? { KeyW: true } : {}),
    ...(input.throttleDown ? { KeyS: true } : {}),
    ...(input.turnLeft ? { KeyA: true } : {}),
    ...(input.turnRight ? { KeyD: true } : {}),
    ...(input.pitchUp ? { ArrowUp: true } : {}),
    ...(input.pitchDown ? { ArrowDown: true } : {}),
  };
}

test("the sealed artifact exposes flightRun and completes a real fixed-step game", async () => {
  const sealed = sealedBuild();
  // fileURLToPath first: a Windows URL pathname already carries the drive
  // letter ("/C:/…"), and pathToFileURL would prepend a second one.
  const module = await import(pathToFileURL(fileURLToPath(new URL("game.js", sealed.dir))).href) as {
    flightRun?: unknown;
    default?: unknown;
  };
  assert.equal(typeof module.flightRun, "object");
  assert.equal(typeof module.default, "object", "the preview shell stays exported for Studio previews");
  const parsed = sealed.manifest;
  const grant = {
    installationId: "installation-sealed",
    runId: "run-sealed",
    grantedPermissions: [...parsed.permissions],
    status: "active" as const,
  };
  // The sealed bundle is judged under the same conditions as the formal Run:
  // a metre terrain face, the frozen collision surface and a monotonic clock.
  const world = createSnapshotWorldAPIV2(compileWorldFixtureV1(), {
    terrain: () => ({ height: 0, normal: [0, 1, 0] as const, walkable: true }),
  });
  let clockMs = 0;
  const host = new CodeGameHostV2({
    manifest: parsed,
    world,
    seed: 42,
    runId: grant.runId,
    access: createGameAccessV1(parsed, ["world.snapshot", "terrain.heightfield"], grant),
    grant,
    fixedDtSeconds: DT,
    cleanupTimeoutMs: 50,
    physics: { status: "ready", index: buildCollisionIndex([]) },
    nowMs: () => (clockMs += 1000 / 60),
  });
  await host.prepare(module.flightRun as never);
  await host.start();
  assert.equal(host.status, "running");
  assert.equal(host.telemetry().counters.spawns, 9);
  // The entry converts the world API's metre anchors into kernel units; the
  // pilot has to fly the very same course.
  const anchors = flightAnchorsInKernelUnits(world.anchors({ limit: 64 }).items.map(anchor => ({ position: anchor.position })));
  const trial = createFlightTrial({ cityId: world.header().cityId, seed: world.header().seed, anchors });
  let steps = 0;
  while (host.status === "running" && steps < 20_000) {
    const input = pilot(trial);
    trial.step(input, DT);
    host.setInput(keys(input));
    host.step();
    steps += 1;
  }
  assert.equal(host.status, "finished", `steps=${steps}`);
  assert.equal(host.telemetry().outcome, "success");
  // A trusted success, not the "unverified" variant: the collision surface
  // answered every sweep.
  assert.equal(host.telemetry().reason, "flight_trial_complete");
});
