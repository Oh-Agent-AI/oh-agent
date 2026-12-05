// Build the Host's preset catalog from the sealed registry and an explicit
// release selection. A sealed artifact is not by itself proof of playability.
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { digestCanonical, verifySealedBuild } from "./builtin-games-lib.mjs";

const ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const ID = /^[a-z0-9][a-z0-9._-]{2,127}$/;
const BUILD = /^[a-f0-9]{64}$/;
const VERSION = /^[A-Za-z0-9._+-]{1,60}$/;
const PACKAGE = /^games\/[a-z0-9][a-z0-9-]*$/;
const FIXED = ["manifest.json", "build.json", "game.js", "game.js.map"];
const OWNER = "prepare-builtin-game-resources-v1\n";

function assertRegularPath(base, relative, maxBytes = 2_000_000) {
  if (typeof relative !== "string" || relative.includes("\\") || relative.startsWith("/")
      || relative.split("/").some(part => !part || part === "." || part === "..")) throw new Error("preset_unsafe_path");
  let current = base;
  const parts = relative.split("/");
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.size > maxBytes)) {
      throw new Error("preset_unsafe_file");
    }
  }
  return current;
}

/** Resolve only explicitly selected immutable builds. This never executes a bundle. */
export function resolvePresetSelection(root, registry, selection) {
  if (registry?.schemaVersion !== 1 || registry.kind !== "builtin-games-registry" || !Array.isArray(registry.entries)
      || registry.registryDigest !== digestCanonical({ entries: registry.entries })) throw new Error("preset_registry_invalid");
  if (selection?.schemaVersion !== 1 || !Array.isArray(selection.games) || selection.games.length > 16
      || Object.keys(selection).sort().join(",") !== "games,schemaVersion") throw new Error("preset_selection_invalid");
  const seen = new Set();
  return selection.games.map(item => {
    if (!item || Object.keys(item).sort().join(",") !== "buildId,gameId" || !ID.test(item.gameId ?? "")
        || !BUILD.test(item.buildId ?? "") || seen.has(item.gameId)) throw new Error("preset_selection_invalid");
    seen.add(item.gameId);
    const matches = registry.entries.filter(entry => entry.gameId === item.gameId);
    if (matches.length !== 1) throw new Error("preset_registry_game_missing_or_duplicate");
    const entry = matches[0];
    if (entry.sealed !== true || entry.buildId !== item.buildId || !PACKAGE.test(entry.packageDir ?? "")) {
      throw new Error("preset_registry_identity_mismatch");
    }
    const sourceRelative = `${entry.packageDir}/dist/${item.buildId}`;
    // Reject symlinks even in source directory components before reading.
    const source = join(root, sourceRelative);
    assertRegularPath(root, `${sourceRelative}/manifest.json`, 1_000_000);
    assertRegularPath(root, `${sourceRelative}/build.json`, 1_000_000);
    for (const name of FIXED.slice(2)) assertRegularPath(root, `${sourceRelative}/${name}`);
    const manifest = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"));
    // 预置安装只接受 V2：SPEC §7.1 每个预置包使用 manifest V2，V1 封存构建
    // （如社区样例）没有可启动入口语义，绝不静默放行——PR-09 演练发现的
    // fail-closed 缺口（V1 曾绕过 entries/preview 检查被接受）。
    if (manifest.schemaVersion !== 2) throw new Error("preset_manifest_invalid");
    if (manifest.kind !== "code-game" || manifest.gameId !== item.gameId
        || typeof manifest.version !== "string" || !VERSION.test(manifest.version)
        || !Array.isArray(manifest.assets)) throw new Error("preset_manifest_invalid");
    if (!Array.isArray(manifest.entries) || !manifest.entries.length
        || manifest.entries.some(e => !e || typeof e.id !== "string" || !e.id)) throw new Error("preset_manifest_invalid");
    if (manifest.entries.every(e => /(^|[-_.])preview$/i.test(e.id))) throw new Error("preset_preview_only");
    const assets = (manifest.assets ?? []).map(asset => asset.path);
    if (new Set([...FIXED, ...assets]).size !== FIXED.length + assets.length) throw new Error("preset_duplicate_file");
    let total = 0;
    for (const name of [...FIXED, ...assets]) {
      const file = assertRegularPath(root, `${sourceRelative}/${name}`, name === "manifest.json" || name === "build.json" ? 1_000_000 : 2_000_000);
      total += lstatSync(file).size;
    }
    if (total > 5_000_000) throw new Error("preset_bundle_too_large");
    const verified = verifySealedBuild(source);
    if (!verified.ok || verified.record.buildId !== entry.buildId || verified.digest.contentDigest !== entry.contentDigest
        || verified.digest.manifestDigest !== entry.manifestDigest || verified.digest.bundleDigest !== entry.bundleDigest
        || verified.digest.sourceMapDigest !== entry.sourceMapDigest || verified.record.gameVersion !== verified.manifest.version
        || !verified.record.assetDigests || digestCanonical(verified.record.assetDigests) !== digestCanonical(verified.digest.assetDigests)
        || digestCanonical(verified.manifest) !== digestCanonical(entry.manifest)) {
      throw new Error("preset_sealed_build_mismatch");
    }
    const bundleDir = `games/${item.gameId}/${item.buildId}`;
    return { source, files: [...FIXED, ...assets], hostEntry: { gameId: item.gameId, pinnedRef: `${item.gameId}@${manifest.version}`,
      buildId: item.buildId, contentDigest: verified.digest.contentDigest, bundleDir } };
  }).sort((a, b) => a.hostEntry.gameId.localeCompare(b.hostEntry.gameId));
}

/** Prepare a complete resource tree before swapping it into the bundle input. */
export function preparePresetResources(root, registry, selection, target) {
  root = resolve(root); target = resolve(target);
  const resolved = resolvePresetSelection(root, registry, selection);
  const parent = resolve(target, "..");
  const lock = `${target}.lock`;
  mkdirSync(lock); // Another build owns it: fail rather than race.
  let staging;
  const backup = `${target}.previous`;
  try {
    if (existsSync(backup)) throw new Error("preset_previous_build_requires_recovery");
    if (existsSync(target) && (lstatSync(target).isSymbolicLink() || !lstatSync(target).isDirectory()
        || readFileSync(assertRegularPath(target, ".generated-by-oh-agent", 100), "utf8") !== OWNER)) throw new Error("preset_target_invalid");
    staging = mkdtempSync(join(parent, ".builtin-games-stage-"));
    mkdirSync(join(staging, "games"));
    writeFileSync(join(staging, ".generated-by-oh-agent"), OWNER);
    writeFileSync(join(staging, "games", ".gitkeep"), "\n");
    for (const item of resolved) {
      const destination = join(staging, ...item.hostEntry.bundleDir.split("/"));
      mkdirSync(destination, { recursive: true });
      for (const file of item.files) {
        const path = join(destination, ...file.split("/"));
        mkdirSync(resolve(path, ".."), { recursive: true });
        copyFileSync(join(item.source, ...file.split("/")), path);
      }
      const copy = verifySealedBuild(destination);
      if (!copy.ok || copy.record.buildId !== item.hostEntry.buildId || copy.digest.contentDigest !== item.hostEntry.contentDigest) {
        throw new Error("preset_staged_build_mismatch");
      }
    }
    const host = { schemaVersion: 1, kind: "builtin-games", games: resolved.map(item => item.hostEntry) };
    writeFileSync(join(staging, "builtin-games.json"), `${JSON.stringify(host, null, 2)}\n`);
    const hadTarget = existsSync(target);
    if (hadTarget) renameSync(target, backup);
    try { renameSync(staging, target); staging = undefined; }
    catch (error) { if (hadTarget) renameSync(backup, target); throw error; }
    if (hadTarget) rmSync(backup, { recursive: true, force: true });
    return host;
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
    rmSync(lock, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const registry = JSON.parse(readFileSync(join(ROOT, "apps/agent-city/ui/src/game/runtime/builtin-games.json"), "utf8"));
  const selection = JSON.parse(readFileSync(join(ROOT, "apps/desktop/preset-games.selection.json"), "utf8"));
  const host = preparePresetResources(ROOT, registry, selection, join(ROOT, "apps/desktop/src-tauri/builtin-game-resources"));
  console.log(`Prepared ${host.games.length} explicitly selected preset game(s).`);
}
