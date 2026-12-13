// builtin-games 注册表共享库（迁移 SPEC §8.2/§8.3，PR-08 主体第一刀）。
//
// 两个入口脚本共用：
//   scripts/seal-builtin-games.mjs            逐包 build → 校验 → 写注册表（digest 锁定）
//   scripts/build-builtin-games-registry.mjs  只聚合既有 sealed build → 写注册表
//
// digest 惯例复用 city-game-sdk/scripts/buildArtifact.ts 的 canonical 语义：
//   - canonicalJson：键排序、无空白、有限数、拒绝 undefined；
//   - digest = "sha256:<64hex>"；
//   - buildId = sha256(canonicalJson(identity))，identity 与 buildArtifact.ts
//     逐字段一致（domain/gameId/gameVersion/manifestDigest/contentDigest/
//     sourceRevision/sdkVersion/toolchainVersion）。
// 这里是工具层的等价再实现；SDK 侧仍是权威（loadCodeGameBuildArtifact）。
// 校验不做 manifest 全 schema 验证（build 阶段已做），只做字节级锁定。

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const GAMES_DIR = join(ROOT, "games");
export const SDK_BUILD_GAME = join(ROOT, "packages", "city-game-sdk", "scripts", "buildGame.ts");
export const TS_RESOLVE_REGISTER = join(ROOT, "scripts", "mecha-ts-register.mjs");

export const REGISTRY_JSON_PATH = join(ROOT, "apps", "agent-city", "ui", "src", "game", "runtime", "builtin-games.json");
export const REGISTRY_TS_PATH = join(ROOT, "apps", "agent-city", "ui", "src", "game", "runtime", "builtinGamesRegistry.generated.ts");

export const REGISTRY_SCHEMA_VERSION = 1;
export const REGISTRY_KIND = "builtin-games-registry";
export const REGISTRY_GENERATED_BY = "scripts/build-builtin-games-registry.mjs";
export const REGISTRY_DIGEST_FORMAT =
  "city-sdk canonical sha256 (packages/city-game-sdk/scripts/buildArtifact.ts: canonicalJson + sha256:<hex>)";

const BUILD_ID_PATTERN = /^[0-9a-f]{64}$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** 活动入口绑定表（SPEC §8.3）：注册表里唯一允许出现四个游戏运行时绑定的地方。
 * templateId 与 packages/agent-vitals-city-game-runtime 的
 * BUILTIN_ACTIVITY_TEMPLATE_IDS 必须一致——ui 测试（builtin-games-registry.test.ts）
 * 把两者钉成 lockstep，漂移即红。community 两包（hello/tower）没有活动绑定。 */
export const BUILTIN_ACTIVITY_BINDINGS_V1 = Object.freeze([
  { descriptorId: "miami.flight-v1", gameId: "miami.flight", templateId: "miami-flight", runtimeId: "miami.flight", runtimeContractVersion: 1 },
  { descriptorId: "miami.driving-v1", gameId: "miami.driving", templateId: "miami-driving", runtimeId: "miami.driving", runtimeContractVersion: 1 },
  { descriptorId: "miami.mecha-v1", gameId: "miami.mecha", templateId: "miami-mecha", runtimeId: "miami.mecha", runtimeContractVersion: 1 },
  { descriptorId: "miami.cinema-v1", gameId: "miami.cinema", templateId: "miami-cinema", runtimeId: "miami.cinema", runtimeContractVersion: 1 },
]);

const BINDING_BY_GAME_ID = new Map(BUILTIN_ACTIVITY_BINDINGS_V1.map((binding) => [binding.gameId, binding]));

/** I4-12 双入口闸门（2026-12-13 裁定）：注册表里唯一允许出现「City 侧内建入口是否
 * 让位给包入口」这条 per-game 策略的地方——UI 不得硬编码 gameId 自己判。
 *
 * - mode "hide-when-formal-launchable"：该游戏的**正式**包入口在本 City 里确实可
 *   启动（安装行 launchable 且存在非 preview 的 exclusive 入口）时，City 侧同游戏
 *   的既有内建入口不得同时可见。
 * - 条目上**没有**这个字段 = 默认保留 City 侧内建入口（今天的可见行为不变）；
 *   「已安装」不等于「可启动」，数据读不到时一律 fail-open 保留内建入口。
 * - 动的是 City 侧封存注册表（kind "builtin-games-registry"）的**条目形状**；宿主
 *   预置注册表（kind "builtin-games"，apps/desktop/src-tauri/src/preset_games.rs 的
 *   load_registry 用 exact_payload 逐条校验 {gameId,pinnedRef,buildId,contentDigest,
 *   bundleDir}）**不动**——它的 schema 是冻结的。
 */
export const CITY_ENTRY_GATES_V1 = Object.freeze([
  { gameId: "miami.mecha", mode: "hide-when-formal-launchable" },
]);

const CITY_ENTRY_GATE_BY_GAME_ID = new Map(CITY_ENTRY_GATES_V1.map((gate) => [gate.gameId, gate]));

// ---------------------------------------------------------------------------
// canonical 惯例（与 city-game-sdk/scripts/buildArtifact.ts 等价）
// ---------------------------------------------------------------------------

export function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Canonical JSON does not support non-finite numbers.");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value;
    const fields = Object.keys(record)
      .sort()
      .map((key) => {
        if (record[key] === undefined) throw new Error("Canonical JSON does not support undefined fields.");
        return `${JSON.stringify(key)}:${canonicalJson(record[key])}`;
      });
    return `{${fields.join(",")}}`;
  }
  throw new Error("Canonical JSON supports JSON values only.");
}

export function digestArtifactBytes(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function digestCanonical(value) {
  return digestArtifactBytes(new TextEncoder().encode(canonicalJson(value)));
}

// ---------------------------------------------------------------------------
// 包发现
// ---------------------------------------------------------------------------

export function discoverGamePackages() {
  const packages = [];
  for (const name of readdirSync(GAMES_DIR, { withFileTypes: true })) {
    if (!name.isDirectory()) continue;
    const dir = join(GAMES_DIR, name.name);
    const manifestPath = join(dir, "game.manifest.json");
    if (!existsSync(manifestPath)) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch (error) {
      throw new Error(`games/${name.name}/game.manifest.json is not valid JSON: ${error.message}`);
    }
    if (typeof manifest.gameId !== "string" || manifest.gameId.length === 0) {
      throw new Error(`games/${name.name}/game.manifest.json has no gameId.`);
    }
    packages.push({
      name: name.name,
      dir,
      packageDir: `games/${name.name}`,
      manifestPath,
      manifest,
      gameId: manifest.gameId,
      distDir: join(dir, "dist"),
    });
  }
  // 注册表条目按 gameId 排序：确定性输出，重跑字节相同。
  return packages.sort((left, right) => left.gameId.localeCompare(right.gameId));
}

// ---------------------------------------------------------------------------
// sealed build 校验（等价再实现 buildArtifact.loadCodeGameBuildArtifact 的字节锁定）
// ---------------------------------------------------------------------------

function readSealedFile(buildDir, relativePath) {
  const segments = relativePath.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new Error(`Sealed artifact contains an unsafe relative path: ${relativePath}`);
  }
  const file = join(buildDir, ...segments);
  if (!statSync(file).isFile()) throw new Error(`Sealed artifact file "${relativePath}" is not a regular file.`);
  return readFileSync(file);
}

/** 返回 { ok, record?, manifest?, diagnostics[] }；ok=false 时 diagnostics 说明原因。 */
export function verifySealedBuild(buildDir) {
  const diagnostics = [];
  const read = (relativePath) => {
    try {
      return readSealedFile(buildDir, relativePath);
    } catch (error) {
      diagnostics.push(`sealed file "${relativePath}" unreadable: ${error.message}`);
      return null;
    }
  };
  const manifestBytes = read("manifest.json");
  const buildRecordBytes = read("build.json");
  const bundle = read("game.js");
  const sourceMap = read("game.js.map");
  if (diagnostics.length > 0) return { ok: false, diagnostics };

  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    return { ok: false, diagnostics: ["sealed manifest.json is not valid JSON"] };
  }
  let record;
  try {
    record = JSON.parse(new TextDecoder().decode(buildRecordBytes));
  } catch {
    return { ok: false, diagnostics: ["sealed build.json is not valid JSON"] };
  }
  if (new TextDecoder().decode(manifestBytes) !== `${canonicalJson(manifest)}\n`) {
    diagnostics.push("sealed manifest.json is not the canonical frozen manifest bytes");
  }
  for (const field of [
    "buildId", "gameId", "gameVersion", "entry", "bundleDigest", "sourceMapDigest",
    "manifestDigest", "contentDigest", "sourceRevision", "sdkVersion", "toolchainVersion", "bundler",
  ]) {
    if (typeof record[field] !== "string" || record[field].length === 0) diagnostics.push(`build record field "${field}" is invalid`);
  }
  if (record.schemaVersion !== 2 || record.kind !== "code-game-build") diagnostics.push("build record identity is invalid");
  if (typeof record.buildId === "string" && !BUILD_ID_PATTERN.test(record.buildId)) diagnostics.push("buildId is not 64 lower-case hex");
  for (const field of ["bundleDigest", "sourceMapDigest", "manifestDigest", "contentDigest"]) {
    if (typeof record[field] === "string" && !DIGEST_PATTERN.test(record[field])) diagnostics.push(`digest "${field}" is not sha256:<hex>`);
  }
  if (diagnostics.length > 0) return { ok: false, diagnostics, manifest, record };

  const manifestDigest = digestCanonical(manifest);
  const bundleDigest = digestArtifactBytes(bundle);
  const sourceMapDigest = digestArtifactBytes(sourceMap);
  const assetPaths = (Array.isArray(manifest.assets) ? manifest.assets : []).map((asset) => asset.path).sort((a, b) => a.localeCompare(b));
  const assetDigests = {};
  for (const assetPath of assetPaths) {
    const bytes = read(assetPath);
    if (!bytes) return { ok: false, diagnostics, manifest, record };
    assetDigests[assetPath] = digestArtifactBytes(bytes);
  }
  const contentDigest = digestCanonical({ manifestDigest, bundleDigest, sourceMapDigest, assetDigests });
  const identity = {
    domain: "oh-agent-code-game-build-v2",
    gameId: manifest.gameId,
    gameVersion: manifest.version,
    manifestDigest,
    contentDigest,
    sourceRevision: record.sourceRevision,
    sdkVersion: record.sdkVersion,
    toolchainVersion: record.toolchainVersion,
  };
  const buildId = createHash("sha256").update(canonicalJson(identity)).digest("hex");

  if (manifest.gameId !== record.gameId) diagnostics.push("sealed manifest and build record disagree on gameId");
  if (manifest.version !== record.gameVersion) diagnostics.push("sealed manifest and build record disagree on gameVersion");
  if (!record.assetDigests || typeof record.assetDigests !== "object" || Array.isArray(record.assetDigests)
      || canonicalJson(record.assetDigests) !== canonicalJson(assetDigests)) diagnostics.push("assetDigests mismatch");
  if (record.manifestDigest !== manifestDigest) diagnostics.push("manifestDigest mismatch");
  if (record.bundleDigest !== bundleDigest) diagnostics.push("bundleDigest mismatch");
  if (record.sourceMapDigest !== sourceMapDigest) diagnostics.push("sourceMapDigest mismatch");
  if (record.contentDigest !== contentDigest) diagnostics.push("contentDigest mismatch");
  if (record.buildId !== buildId) diagnostics.push("buildId mismatch");
  if (record.byteLength !== bundle.byteLength || !Number.isSafeInteger(record.byteLength) || record.byteLength < 1) {
    diagnostics.push("byteLength mismatch");
  }
  if (JSON.stringify(record, null, 2) !== new TextDecoder().decode(buildRecordBytes).replace(/\n$/, "")) {
    diagnostics.push("sealed build.json is not the canonical frozen record bytes");
  }
  return { ok: diagnostics.length === 0, diagnostics, manifest, record, digest: { manifestDigest, bundleDigest, sourceMapDigest, assetDigests, contentDigest, buildId } };
}

/** dist/ 内恰好一个可校验的 sealed build：0 个 → 显式缺失；多个 → 列出陈旧目录。 */
export function findVerifiedSealedBuild(pkg) {
  if (!existsSync(pkg.distDir)) {
    return { ok: false, diagnostics: [`missing sealed build for ${pkg.gameId}: ${pkg.packageDir}/dist does not exist; run node scripts/seal-builtin-games.mjs`] };
  }
  const verified = [];
  const stale = [];
  for (const name of readdirSync(pkg.distDir, { withFileTypes: true })) {
    if (!name.isDirectory()) continue;
    if (!BUILD_ID_PATTERN.test(name.name)) continue;
    const result = verifySealedBuild(join(pkg.distDir, name.name));
    if (result.ok) verified.push(result);
    else stale.push({ dir: name.name, diagnostics: result.diagnostics });
  }
  if (verified.length === 0) {
    const detail = stale.length > 0
      ? `; invalid sealed dirs: ${stale.map((item) => `${item.dir} (${item.diagnostics.join("; ")})`).join(", ")}`
      : "";
    return { ok: false, diagnostics: [`missing verified sealed build for ${pkg.gameId} in ${pkg.packageDir}/dist${detail}; run node scripts/seal-builtin-games.mjs`] };
  }
  if (verified.length > 1) {
    return {
      ok: false,
      diagnostics: [`ambiguous sealed builds for ${pkg.gameId} in ${pkg.packageDir}/dist: ${verified.map((item) => item.record.buildId).join(", ")}; run node scripts/seal-builtin-games.mjs to prune stale builds`],
    };
  }
  return { ok: true, verified: verified[0] };
}

// ---------------------------------------------------------------------------
// 注册表装配与写出
// ---------------------------------------------------------------------------

function registryEntryFor(pkg, verified) {
  const { manifest, record, digest } = verified;
  const binding = BINDING_BY_GAME_ID.get(pkg.gameId);
  const entry = {
    gameId: manifest.gameId,
    displayName: manifest.displayName,
    packageDir: pkg.packageDir,
    manifest,
    buildId: record.buildId,
    bundlePath: `${pkg.packageDir}/dist/${record.buildId}/game.js`,
    bundleDigest: record.bundleDigest,
    sourceMapDigest: record.sourceMapDigest,
    manifestDigest: record.manifestDigest,
    contentDigest: record.contentDigest,
    assetDigests: record.assetDigests,
    byteLength: record.byteLength,
    sourceRevision: record.sourceRevision,
    sdkVersion: record.sdkVersion,
    toolchainVersion: record.toolchainVersion,
    sealed: true,
  };
  const gate = CITY_ENTRY_GATE_BY_GAME_ID.get(pkg.gameId);
  if (gate) entry.cityEntryGate = gate.mode;
  if (binding) entry.binding = { ...binding };
  return entry;
}

export function buildRegistryEntries(packages = discoverGamePackages()) {
  const entries = [];
  const games = [];
  for (const pkg of packages) {
    const found = findVerifiedSealedBuild(pkg);
    if (!found.ok) return { ok: false, diagnostics: found.diagnostics };
    const { verified } = found;
    entries.push(registryEntryFor(pkg, verified));
    games.push({
      packageDir: pkg.packageDir,
      gameId: pkg.gameId,
      buildId: verified.record.buildId,
      bundleDigest: verified.record.bundleDigest,
      byteLength: verified.record.byteLength,
      sealed: true,
      binding: BINDING_BY_GAME_ID.get(pkg.gameId) ? BINDING_BY_GAME_ID.get(pkg.gameId).descriptorId : null,
    });
  }
  const registry = {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    kind: REGISTRY_KIND,
    generatedBy: REGISTRY_GENERATED_BY,
    digestFormat: REGISTRY_DIGEST_FORMAT,
    registryDigest: digestCanonical({ entries }),
    entries,
  };
  return { ok: true, registry, games };
}

function writeAtomic(file, content) {
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, file);
}

export function writeRegistryFiles(registry) {
  mkdirSync(join(REGISTRY_JSON_PATH, ".."), { recursive: true });
  const jsonText = `${JSON.stringify(registry, null, 2)}\n`;
  writeAtomic(REGISTRY_JSON_PATH, jsonText);
  const header = [
    "// GENERATED FILE — do not edit.",
    `// Regenerated by \`node ${REGISTRY_GENERATED_BY}\` (SPEC §8.2/§8.3 builtin-games registry).`,
    "// Byte-twinned with builtin-games.json next to it; a test pins both sides equal.",
    "// Digest convention: city-game-sdk/scripts/buildArtifact.ts canonicalJson + sha256:<hex>.",
    "",
  ].join("\n");
  const tsText = `${header}export const BUILTIN_GAME_REGISTRY_JSON = ${JSON.stringify(registry, null, 2)} as const;\n`;
  writeAtomic(REGISTRY_TS_PATH, tsText);
  return { jsonPath: relative(ROOT, REGISTRY_JSON_PATH).split(sep).join("/"), tsPath: relative(ROOT, REGISTRY_TS_PATH).split(sep).join("/") };
}

/** 清掉同一包 dist/ 下的陈旧 sealed build 与临时目录，只保留当前 buildId。 */
export function pruneStaleBuilds(pkg, keepBuildId) {
  let pruned = 0;
  if (!existsSync(pkg.distDir)) return pruned;
  for (const name of readdirSync(pkg.distDir, { withFileTypes: true })) {
    if (!name.isDirectory()) continue;
    const isBuildDir = BUILD_ID_PATTERN.test(name.name);
    const isTempDir = name.name.startsWith(".code-game-");
    if (!isBuildDir && !isTempDir) continue;
    if (isBuildDir && name.name === keepBuildId) continue;
    rmSync(join(pkg.distDir, name.name), { recursive: true, force: true });
    pruned += 1;
  }
  return pruned;
}
