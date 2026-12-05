import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, digestArtifactBytes, digestCanonical, verifySealedBuild } from "../builtin-games-lib.mjs";
import { preparePresetResources, resolvePresetSelection } from "../prepare-builtin-game-resources.mjs";

function fixture(entryId = "play") {
  const root = mkdtempSync(join(tmpdir(), "oh-preset-packaging-"));
  const manifest = { schemaVersion: 2, kind: "code-game", gameId: "sample.flight", version: "1.0.0", entries: [{ id: entryId }], assets: [] };
  const bundle = Buffer.from("export default {};\n");
  const sourceMap = Buffer.from("{}\n");
  const manifestDigest = digestCanonical(manifest);
  const bundleDigest = digestArtifactBytes(bundle);
  const sourceMapDigest = digestArtifactBytes(sourceMap);
  const contentDigest = digestCanonical({ manifestDigest, bundleDigest, sourceMapDigest, assetDigests: {} });
  const identity = { domain: "oh-agent-code-game-build-v2", gameId: manifest.gameId, gameVersion: manifest.version,
    manifestDigest, contentDigest, sourceRevision: "rev-1", sdkVersion: "1", toolchainVersion: "test" };
  const buildId = createHash("sha256").update(canonicalJson(identity)).digest("hex");
  const record = { schemaVersion: 2, kind: "code-game-build", ...identity, buildId, entry: "src/index.ts", bundleDigest,
    sourceMapDigest, assetDigests: {}, byteLength: bundle.length, bundler: "test" };
  const source = join(root, "games/sample-flight/dist", buildId);
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "manifest.json"), `${canonicalJson(manifest)}\n`);
  writeFileSync(join(source, "build.json"), `${JSON.stringify(record, null, 2)}\n`);
  writeFileSync(join(source, "game.js"), bundle);
  writeFileSync(join(source, "game.js.map"), sourceMap);
  const entry = { gameId: manifest.gameId, packageDir: "games/sample-flight", manifest, sealed: true, buildId,
    contentDigest, manifestDigest, bundleDigest, sourceMapDigest };
  const registry = { schemaVersion: 1, kind: "builtin-games-registry", entries: [entry], registryDigest: digestCanonical({ entries: [entry] }) };
  const selection = { schemaVersion: 1, games: [{ gameId: entry.gameId, buildId }] };
  return { root, source, entry, registry, selection, target: join(root, "output") };
}

test("only explicitly selected verified builds become bundled Host presets", () => {
  const f = fixture();
  try {
    const empty = preparePresetResources(f.root, f.registry, { schemaVersion: 1, games: [] }, f.target);
    assert.deepEqual(empty.games, []);
    const result = preparePresetResources(f.root, f.registry, f.selection, f.target);
    assert.deepEqual(result.games, [{ gameId: f.entry.gameId, pinnedRef: "sample.flight@1.0.0", buildId: f.entry.buildId,
      contentDigest: f.entry.contentDigest, bundleDir: `games/${f.entry.gameId}/${f.entry.buildId}` }]);
    assert.deepEqual(JSON.parse(readFileSync(join(f.target, "builtin-games.json"), "utf8")), result);
    assert.equal(verifySealedBuild(join(f.target, ...result.games[0].bundleDir.split("/"))).ok, true);
    assert.deepEqual(preparePresetResources(f.root, f.registry, f.selection, f.target), result);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test("preview-only, stale, duplicate and tampered builds fail without replacing prior resources", () => {
  const f = fixture();
  try {
    preparePresetResources(f.root, f.registry, f.selection, f.target);
    const previous = readFileSync(join(f.target, "builtin-games.json"), "utf8");
    assert.throws(() => resolvePresetSelection(f.root, { ...f.registry, registryDigest: "sha256:" + "0".repeat(64) }, f.selection), /preset_registry_invalid/);
    assert.throws(() => resolvePresetSelection(f.root, f.registry, { schemaVersion: 1, games: [f.selection.games[0], f.selection.games[0]] }), /preset_selection_invalid/);
    assert.throws(() => resolvePresetSelection(f.root, f.registry, { schemaVersion: 1, games: [{ ...f.selection.games[0], buildId: "0".repeat(64) }] }), /preset_registry_identity_mismatch/);
    // V1 封存构建没有可启动入口语义（PR-09 演练发现的缺口），预置门必须拒绝。
    // 版本门在 sealed 摘要校验之前触发，磁盘文件只需存在且可解析。
    const v1Manifest = { schemaVersion: 1, kind: "code-game", gameId: "sample.legacy", version: "0.9.0", entries: [], assets: [] };
    const v1Dir = join(f.root, "games/sample-legacy/dist", "0".repeat(64));
    mkdirSync(v1Dir, { recursive: true });
    writeFileSync(join(v1Dir, "manifest.json"), `${canonicalJson(v1Manifest)}\n`);
    writeFileSync(join(v1Dir, "build.json"), `${JSON.stringify({ schemaVersion: 2, kind: "code-game-build" }, null, 2)}\n`);
    writeFileSync(join(v1Dir, "game.js"), "export default {};\n");
    writeFileSync(join(v1Dir, "game.js.map"), "{}\n");
    const v1Entry = { gameId: v1Manifest.gameId, packageDir: "games/sample-legacy", manifest: v1Manifest,
      sealed: true, buildId: "0".repeat(64), contentDigest: f.entry.contentDigest, manifestDigest: f.entry.manifestDigest,
      bundleDigest: f.entry.bundleDigest, sourceMapDigest: f.entry.sourceMapDigest };
    const v1Registry = { ...f.registry, entries: [v1Entry], registryDigest: digestCanonical({ entries: [v1Entry] }) };
    assert.throws(() => resolvePresetSelection(f.root, v1Registry, { schemaVersion: 1, games: [{ gameId: v1Manifest.gameId, buildId: "0".repeat(64) }] }), /preset_manifest_invalid/);
    writeFileSync(join(f.source, "game.js"), "tampered");
    assert.throws(() => preparePresetResources(f.root, f.registry, f.selection, f.target), /preset_sealed_build_mismatch/);
    assert.equal(readFileSync(join(f.target, "builtin-games.json"), "utf8"), previous);
    const p = fixture("flight-preview");
    try { assert.throws(() => resolvePresetSelection(p.root, p.registry, p.selection), /preset_preview_only/); }
    finally { rmSync(p.root, { recursive: true, force: true }); }
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test("sealed input cannot escape through a symlink", () => {
  const f = fixture();
  try {
    rmSync(join(f.source, "game.js"));
    symlinkSync(join(f.source, "game.js.map"), join(f.source, "game.js"));
    assert.throws(() => resolvePresetSelection(f.root, f.registry, f.selection), /preset_unsafe_file/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test("a valid digest does not hide a Host-incompatible build record", () => {
  const f = fixture();
  try {
    const recordPath = join(f.source, "build.json");
    const record = JSON.parse(readFileSync(recordPath, "utf8"));
    record.assetDigests = { "phantom.glb": "sha256:" + "0".repeat(64) };
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
    assert.equal(verifySealedBuild(f.source).ok, false, "shared verification must reject a record that Host would reject");
    assert.throws(() => resolvePresetSelection(f.root, f.registry, f.selection), /preset_sealed_build_mismatch/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test("concurrent builds and unowned output are not overwritten", () => {
  const f = fixture();
  try {
    mkdirSync(f.target);
    writeFileSync(join(f.target, "user-file"), "keep");
    assert.throws(() => preparePresetResources(f.root, f.registry, f.selection, f.target));
    assert.equal(readFileSync(join(f.target, "user-file"), "utf8"), "keep");
    rmSync(f.target, { recursive: true });
    mkdirSync(`${f.target}.lock`);
    assert.throws(() => preparePresetResources(f.root, f.registry, f.selection, f.target));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
