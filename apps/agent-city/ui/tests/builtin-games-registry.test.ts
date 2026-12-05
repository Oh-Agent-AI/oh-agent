import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateTemplateLink } from "@agent-vitals/city-game-runtime";
import {
  BUILTIN_GAME_BINDING_DESCRIPTOR_IDS_V1,
  BUILTIN_GAME_REGISTRY_V1,
  builtinGameBindingV1,
  builtinGameEntryV1,
} from "../src/game/runtime/builtinGamesRegistry.ts";
import { BUILTIN_GAME_REGISTRY_JSON } from "../src/game/runtime/builtinGamesRegistry.generated";
import {
  MIAMI_ACTIVITY_BINDING_SOURCES_V1,
  MIAMI_ACTIVITY_CATALOG_V1,
  MIAMI_ACTIVITY_REGISTRY_DEGRADED_V1,
  miamiActivityDescriptorV1,
  BUILTIN_ACTIVITY_TEMPLATE_IDS,
} from "../src/game/runtime/builtinActivityCatalog.ts";

const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const artifactRoot = process.env.BUILTIN_GAME_ARTIFACT_ROOT;
const registryJsonPath = path.join(repoRoot, "apps/agent-city/ui/src/game/runtime/builtin-games.json");

// 与 city-game-sdk/scripts/buildArtifact.ts 等价的 canonical JSON（仅测试钉值用；
// 权威实现仍在 SDK，封存流水线 scripts/builtin-games-lib.mjs 用的是同一算法）。
function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical JSON refuses non-finite numbers");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const fields = Object.keys(value as Record<string, unknown>).sort()
      .map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
    return `{${fields.join(",")}}`;
  }
  throw new Error("canonical JSON supports JSON values only");
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

test("the registry registers all six builtin game packages, sorted and complete", () => {
  assert.equal(BUILTIN_GAME_REGISTRY_V1.schemaVersion, 1);
  assert.equal(BUILTIN_GAME_REGISTRY_V1.kind, "builtin-games-registry");
  const gameIds = BUILTIN_GAME_REGISTRY_V1.entries.map(item => item.gameId);
  assert.deepEqual(gameIds, [
    "community.hello-city",
    "community.tower-defense",
    "miami.cinema",
    "miami.driving",
    "miami.flight",
    "miami.mecha",
  ]);
  const packageDirs = new Map(BUILTIN_GAME_REGISTRY_V1.entries.map(item => [item.gameId, item.packageDir]));
  assert.deepEqual([...packageDirs.values()].sort(), [
    "games/hello-city", "games/miami-cinema", "games/miami-driving", "games/miami-flight", "games/miami-mecha", "games/tower-defense",
  ].sort());
  for (const entry of BUILTIN_GAME_REGISTRY_V1.entries) {
    assert.equal((entry.manifest as Record<string, unknown>).gameId, entry.gameId, "entry manifest must belong to the entry");
    assert.equal(entry.sealed, true, "every registry entry is a sealed build");
  }
});

test("digests follow the city-sdk canonical sha256 convention and lock the sealed artifacts", () => {
  for (const entry of BUILTIN_GAME_REGISTRY_V1.entries) {
    assert.match(entry.buildId, /^[0-9a-f]{64}$/);
    for (const digest of [entry.bundleDigest, entry.sourceMapDigest, entry.manifestDigest, entry.contentDigest]) {
      assert.match(digest, /^sha256:[0-9a-f]{64}$/);
    }
    for (const digest of Object.values(entry.assetDigests)) assert.match(digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(entry.bundlePath, `${entry.packageDir}/dist/${entry.buildId}/game.js`);
    // digest 锁定：注册表里的 bundleDigest 必须等于 sealed 产物逐字节摘要。
    const buildRoot = artifactRoot
      ? path.join(artifactRoot, entry.gameId, entry.buildId)
      : path.join(repoRoot, entry.packageDir, "dist", entry.buildId);
    const bundleBytes = readFileSync(path.join(buildRoot, "game.js"));
    assert.equal(`sha256:${sha256Hex(bundleBytes)}`, entry.bundleDigest, `sealed bundle digest must match for ${entry.gameId}`);
    assert.equal(entry.byteLength, bundleBytes.byteLength);
    const manifest = JSON.parse(readFileSync(path.join(buildRoot, "manifest.json"), "utf8"));
    assert.equal(`sha256:${sha256Hex(Buffer.from(canonicalJson(manifest)))}`, entry.manifestDigest);
  }
});

test("the registry digest locks the exact entry set (canonical sha256 of all entries)", () => {
  const expected = `sha256:${sha256Hex(Buffer.from(canonicalJson({ entries: JSON.parse(readFileSync(registryJsonPath, "utf8")).entries })))}`;
  assert.equal(BUILTIN_GAME_REGISTRY_V1.registryDigest, expected);
});

test("regenerating the registry is byte-idempotent", () => {
  const before = readFileSync(registryJsonPath);
  // 不带 build：只聚合既有 sealed 产物；sealed 产物缺失会显式失败而不是静默跳过。
  execFileSync(process.execPath, ["scripts/build-builtin-games-registry.mjs"], { cwd: repoRoot, stdio: "pipe" });
  const after = readFileSync(registryJsonPath);
  assert.equal(Buffer.compare(before, after), 0, "registry regeneration must produce identical bytes");
});

test("the generated TS module stays byte-twinned with the registry JSON artifact", () => {
  assert.deepEqual(BUILTIN_GAME_REGISTRY_JSON, JSON.parse(readFileSync(registryJsonPath, "utf8")));
});

test("the registry binds exactly the four builtin activities and no community games", () => {
  assert.deepEqual(BUILTIN_GAME_BINDING_DESCRIPTOR_IDS_V1, [
    "miami.cinema-v1", "miami.driving-v1", "miami.flight-v1", "miami.mecha-v1",
  ]);
  for (const gameId of ["community.hello-city", "community.tower-defense"]) {
    const entry = builtinGameEntryV1(gameId);
    assert.ok(entry, "community games are registered");
    assert.equal(entry.binding, undefined, "community sample games carry no activity binding");
  }
});

test("registry bindings stay in lockstep with the app-owned fallback constants", () => {
  for (const source of MIAMI_ACTIVITY_BINDING_SOURCES_V1) {
    const binding = builtinGameBindingV1(source.descriptorId);
    assert.ok(binding, `registry must bind ${source.descriptorId}`);
    // 双轨等价：注册表绑定与旧硬编码字面量逐字段相等（旧硬编码删除留下一刀）。
    assert.equal(binding.gameId, source.gameId);
    assert.equal(binding.templateId, BUILTIN_ACTIVITY_TEMPLATE_IDS[source.key]);
    assert.equal(binding.templateId, source.fallbackTemplateId);
    assert.equal(binding.runtimeId, source.fallbackRuntimeId);
    assert.equal(binding.runtimeContractVersion, source.fallbackContractVersion);
  }
});

test("a complete registry keeps every Miami activity discoverable without runtime registry registration", () => {
  assert.deepEqual([...MIAMI_ACTIVITY_REGISTRY_DEGRADED_V1], [], "CI fails loudly when the registry misses an activity");
  for (const descriptor of MIAMI_ACTIVITY_CATALOG_V1) {
    assert.equal(descriptor.templateCatalog, "builtin");
    // PR-08 closure: builtin activities are sealed bundles, not runtime registry entries.
    assert.notEqual(validateTemplateLink(descriptor), null, `builtin catalog must fail closed for ${descriptor.id}`);
  }
  assert.equal(MIAMI_ACTIVITY_CATALOG_V1.length, 4);
});

test("a missing registry entry degrades the activity to planned explicitly, never silently", () => {
  const source = MIAMI_ACTIVITY_BINDING_SOURCES_V1[0];
  const degraded = miamiActivityDescriptorV1(source, null);
  assert.equal(degraded.registryBound, false, "degradation must be explicit on the descriptor");
  assert.equal(degraded.descriptor.templateCatalog, "planned");
  // planned 不可注册：validateTemplateLink 拒绝，运行时注册路径进不来。
  assert.notEqual(validateTemplateLink(degraded.descriptor), null);
  // 展示面保持稳定：label/hud 不因降级改变。
  assert.equal(degraded.descriptor.label, source.label);
  assert.equal(degraded.descriptor.hud, source.hud);
  // 注册表在位时同一 seed 得到 builtin 描述符——降级只由注册表缺失触发。
  const bound = miamiActivityDescriptorV1(source, builtinGameBindingV1(source.descriptorId));
  assert.equal(bound.registryBound, true);
  assert.equal(bound.descriptor.templateCatalog, "builtin");
});

test("lookup of unknown game ids returns null instead of guessing", () => {
  assert.equal(builtinGameEntryV1("miami.does-not-exist"), null);
  assert.equal(builtinGameBindingV1("creator.flight-checkpoint-v1"), null);
});
