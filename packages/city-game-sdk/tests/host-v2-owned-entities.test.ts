// PR #71 review (Bear): the formal Runner grants entities.write.owned, which must only
// touch entities this run spawned and never City data. These tests pin that scope on
// the V2 host the Runner uses (startCodeGameRunV2 → CodeGameRunV2 → CodeGameHostV2).
import test from "node:test";
import assert from "node:assert/strict";
import { compileWorldFixtureV1 } from "@oh-agent/city-sdk/testing";
import { CodeGameHostV2 } from "../src/host/codeGameHostV2";
import { createSnapshotWorldAPIV2 } from "../src/host/snapshotWorld";
import { createGameAccessV1, type HostGrantV1 } from "../src/protocol/access";
import { validateCodeGameManifestV2 } from "../src/protocol/manifestV2";

const PERMISSIONS = ["world.read", "entities.write.owned"] as const;

function codeOf(operation: () => unknown): string {
  try { const value = operation(); if (typeof value === "boolean") return `returned:${value}`; } catch (error) { return String((error as { code?: unknown }).code ?? (error as Error).message); }
  return "no-error";
}

function runHost(runId: string): CodeGameHostV2 {
  const parsed = validateCodeGameManifestV2({
    schemaVersion: 2, kind: "code-game", gameId: "test.owned-entities", displayName: "Owned", version: "0.1.0",
    entry: "src/index.ts", sdk: { name: "@oh-agent/city-game-sdk", apiMajor: 2 },
    citySdk: { name: "@oh-agent/city-sdk", schemaMajor: 2 },
    world: { requiredCapabilities: ["world.snapshot"], binding: "capability-based" }, render: { compatibleProfiles: [] },
    presentation: { supported: ["exclusive"], default: "exclusive" }, permissions: [...PERMISSIONS],
    entries: [{ id: "default", export: "default", presentation: ["exclusive"] }],
    limits: { maxEntities: 2, maxProjectiles: 0 },
    assets: [{ id: "plane", path: "assets/plane.glb", type: "model/glb" }],
  });
  assert.ok(parsed.ok, parsed.ok ? "" : JSON.stringify(parsed.diagnostics));
  if (!parsed.ok) throw new Error("unreachable");
  const grant: HostGrantV1 = Object.freeze({ installationId: "installation-owned", runId, grantedPermissions: [...PERMISSIONS], status: "active" });
  return new CodeGameHostV2({
    manifest: parsed.value, world: createSnapshotWorldAPIV2(compileWorldFixtureV1()), seed: 7, runId,
    access: createGameAccessV1(parsed.value, ["world.snapshot"], grant), grant, cleanupTimeoutMs: 2,
  });
}

test("entities.write.owned only reaches entities this run spawned and leaves the City snapshot untouched", async () => {
  const first = runHost("run-owned-a");
  const second = runHost("run-owned-b");
  let firstId = "";
  let worldWriters: string[] = [];
  const foreign: string[] = [];
  let prefab = "";
  let overLimit = "";
  let crossRun: string[] = [];
  await first.prepare({ id: "test.owned-entities", setup(ctx) {
    const before = ctx.world.header();
    const anchors = ctx.world.anchors({ limit: 8 }).items;
    worldWriters = Object.keys(ctx.world).filter((key) => /write|set|save|patch|update|delete|remove|spawn|create|put/i.test(key));
    firstId = ctx.entities.spawn("plane", { position: [0, 10, 0] });
    ctx.entities.update(firstId, { position: [1, 11, 1] });
    // City objects, anchors and made-up ids are not entities of this run.
    for (const id of ["object:run", "building-1", "anchor-0", "city:any"]) {
      foreign.push(codeOf(() => ctx.entities.update(id, { position: [0, 0, 0] })), codeOf(() => ctx.entities.destroy(id)));
    }
    // Only manifest-declared model prefabs, bounded by limits.maxEntities.
    prefab = codeOf(() => ctx.entities.spawn("building", { position: [0, 0, 0] }));
    ctx.entities.spawn("plane", { position: [0, 0, 0] });
    overLimit = codeOf(() => ctx.entities.spawn("plane", { position: [0, 0, 0] }));
    const after = ctx.world.header();
    assert.deepEqual(after, before, "owned entity writes never change the City snapshot header/digest");
    assert.deepEqual(ctx.world.anchors({ limit: 8 }).items, anchors, "owned entity writes never change City anchors");
  } });
  assert.deepEqual(worldWriters, [], "the world port the Runner hands to games has no write surface");
  // update of a foreign id throws; destroy is a no-op that returns false (and never reaches the render port).
  assert.deepEqual(foreign, Array(4).fill(["game_entity_unknown", "returned:false"]).flat(), "City ids are never entities of this run");
  assert.equal(prefab, "game_asset_invalid");
  assert.notEqual(overLimit, "no-error", "limits.maxEntities bounds owned entities");
  // Another run cannot address this run's entity even with the same permission.
  await second.prepare({ id: "test.owned-entities", setup(ctx) {
    crossRun = [codeOf(() => ctx.entities.update(firstId, { position: [0, 0, 0] })), codeOf(() => ctx.entities.destroy(firstId))];
  } });
  assert.deepEqual(crossRun, ["game_entity_unknown", "returned:false"], "another run cannot address this run's entity");
  await first.dispose();
  await second.dispose();
});
