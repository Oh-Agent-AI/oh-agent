import test from "node:test";
import assert from "node:assert/strict";
import { sha256Bytes } from "@oh-agent/city-sdk";
import {
  ENTRY_MODEL_ASSET_TYPE, INSTALL_ASSET_CHUNK_BYTES, entryModelAsset, installAssetUrl,
  installAssetsOf, readInstallAssets, readInstalledAssetBytes,
  type InstallAssetRangeReaderV1,
} from "../src/game/codeGameHost/installedGameAssets";
import { loadInstalledEntryModel, parseEntryModelGlb } from "../src/game/codeGameHost/entryModelLoader";

/**
 * RUN-05 W5-B：City 侧读取与解析（清单 + 字节 + GLB + 预算）。
 * 三条失败各一条：无清单 / 坏字节 / 坏 GLB。宿主侧（W5-A）已经保证
 * 「篡改就拿不到字节」，这里钉的是 City 侧复核不过时同样**不发模型**（I5-03 / I5-08）。
 */

const BUILD_ID = "b".repeat(64);
const hex = (bytes: Uint8Array): string =>
  Array.from(sha256Bytes(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
const digestOf = (bytes: Uint8Array): string => `sha256:${hex(bytes)}`;

/** 一个结构合法的最小 GLB v2（与 tests/world-scene-models.test.ts 的 fixture 同形）。 */
function minimalGlb(): Uint8Array {
  const document = {
    asset: { version: "2.0" }, buffers: [{ byteLength: 12 }], bufferViews: [{ buffer: 0, byteLength: 12 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: "VEC3", min: [0, 0, 0], max: [0, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0,
  };
  const json = Buffer.from(JSON.stringify(document));
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 0x20);
  json.copy(padded);
  const bytes = Buffer.alloc(12 + 8 + padded.length + 8 + 12);
  bytes.writeUInt32LE(0x46546c67, 0); bytes.writeUInt32LE(2, 4); bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(padded.length, 12); bytes.writeUInt32LE(0x4e4f534a, 16); padded.copy(bytes, 20);
  bytes.writeUInt32LE(12, 20 + padded.length); bytes.writeUInt32LE(0x004e4942, 24 + padded.length);
  return new Uint8Array(bytes);
}

function assetFor(assetId: string, bytes: Uint8Array) {
  return { assetId, path: `assets/${assetId}.glb`, type: ENTRY_MODEL_ASSET_TYPE,
    sha256: digestOf(bytes), byteLength: bytes.length };
}

/** 模拟宿主：单区间 Range 回 206，按 chunk 裁块；forceFull 模拟「忽略 Range 回 200 整份」。 */
function fakeHost(bytes: Uint8Array, options: Readonly<{ chunk?: number; forceFull?: boolean }> = {}) {
  const requests: Array<{ url: string; start: number; end: number }> = [];
  const read: InstallAssetRangeReaderV1 = async (url, start, endExclusive) => {
    requests.push({ url, start, end: endExclusive });
    if (options.forceFull) return { status: 200, body: bytes.slice() };
    const end = Math.min(endExclusive, start + (options.chunk ?? INSTALL_ASSET_CHUNK_BYTES), bytes.length);
    return { status: 206, body: bytes.slice(start, end) };
  };
  return { read, requests };
}

test("install row asset list drops malformed entries instead of inventing digests or lengths", () => {
  const good = { assetId: "car", path: "assets/car.glb", type: ENTRY_MODEL_ASSET_TYPE,
    sha256: `sha256:${"a".repeat(64)}`, byteLength: 2804 };
  const assets = readInstallAssets([
    good,
    { ...good, assetId: "" },
    { ...good, assetId: "../escape" },
    { ...good, sha256: "sha256:zz" },
    { ...good, sha256: `sha256:${"A".repeat(64)}` },
    { ...good, byteLength: 0 },
    { ...good, byteLength: 1.5 },
    { ...good, assetId: null },
    null,
    "nope",
  ]);
  assert.deepEqual(assets.map(asset => asset.assetId), ["car"]);
  assert.deepEqual(readInstallAssets(undefined), []);
  assert.deepEqual(installAssetsOf({}), []);
});

test("missing manifest fails closed with entry_model_asset_missing and sends no request", async () => {
  const bytes = minimalGlb();
  const host = fakeHost(bytes);
  const scope = { installationId: "installation-1", buildId: BUILD_ID };
  // 无清单（老宿主没有 assets 字段）
  assert.throws(() => entryModelAsset(readInstallAssets(undefined), "car"), /entry_model_asset_missing/);
  assert.throws(() => entryModelAsset([], "car"), /entry_model_asset_missing/);
  // 清单里有同名资产但不是 model/glb：不静默挑别的，也不借通道传音频
  const audioOnly = readInstallAssets([{ ...assetFor("car", bytes), type: "audio" }]);
  assert.throws(() => entryModelAsset(audioOnly, "car"), /entry_model_asset_missing/);
  // 端到端：行里没有清单 → 在取字节之前就失败
  await assert.rejects(loadInstalledEntryModel({
    row: { installationId: "installation-1", buildId: BUILD_ID },
    assetId: "car", readRange: host.read,
  }), /entry_model_asset_missing/);
  assert.equal(host.requests.length, 0, "no bytes may be requested when the manifest entry is absent");
});

test("install asset url carries installationId, buildId, assetId and digest in the W5-A shape", () => {
  const bytes = minimalGlb();
  const asset = assetFor("kaiju", bytes);
  const scope = { installationId: "installation-1", buildId: BUILD_ID };
  assert.equal(installAssetUrl(scope, asset),
    `ohcityasset://localhost/v1/install/installation-1/${BUILD_ID}/kaiju/${hex(bytes)}.glb`);
  // 拼不出宿主认得的段就不拼：宁可报错，也不让错误退化成 404
  assert.throws(() => installAssetUrl({ ...scope, installationId: ".." }, asset), /entry_model_asset_ref_invalid/);
  assert.throws(() => installAssetUrl({ ...scope, buildId: BUILD_ID.toUpperCase() }, asset), /entry_model_asset_ref_invalid/);
  assert.throws(() => installAssetUrl(scope, { ...asset, assetId: "a/b" }), /entry_model_asset_ref_invalid/);
  assert.throws(() => installAssetUrl(scope, { ...asset, sha256: `sha256:${"A".repeat(64)}` }), /entry_model_asset_ref_invalid/);
});

test("byte channel reads in 512 KiB chunks and verifies the digest of the assembled bytes", async () => {
  const payload = new Uint8Array(600 * 1024);
  for (let index = 0; index < payload.length; index += 1) payload[index] = index % 251;
  const asset = assetFor("car", payload);
  const host = fakeHost(payload);
  const bytes = await readInstalledAssetBytes({
    scope: { installationId: "installation-1", buildId: BUILD_ID }, asset, readRange: host.read,
  });
  assert.equal(bytes.length, payload.length);
  assert.deepEqual(bytes, payload);
  assert.equal(host.requests.length, 2, "600 KiB must arrive in two chunks");
  for (const request of host.requests) {
    assert.ok(request.end - request.start <= INSTALL_ASSET_CHUNK_BYTES, "single read must stay within 512 KiB");
    assert.equal(request.url, installAssetUrl({ installationId: "installation-1", buildId: BUILD_ID }, asset));
  }
  assert.equal(host.requests[0]!.start, 0);
  assert.equal(host.requests[1]!.start, INSTALL_ASSET_CHUNK_BYTES);
});

test("bad bytes fail closed: a tampered body of the right length never becomes a model", async () => {
  const bytes = minimalGlb();
  const asset = assetFor("car", bytes);
  const tampered = Uint8Array.from(bytes);
  tampered[tampered.length - 1] = 1;
  const host = fakeHost(tampered);
  await assert.rejects(readInstalledAssetBytes({
    scope: { installationId: "installation-1", buildId: BUILD_ID }, asset, readRange: host.read,
  }), /entry_model_asset_integrity_failed/);
  // 截断（宿主回的块加起来不够清单长度）同样不许拼出一个「短模型」
  const short: InstallAssetRangeReaderV1 = async () => ({ status: 206, body: bytes.slice(0, 8) });
  await assert.rejects(readInstalledAssetBytes({
    scope: { installationId: "installation-1", buildId: BUILD_ID }, asset, readRange: short,
  }), /entry_model_asset_integrity_failed/);
});

test("host failures map to their own codes so callers can tell install/build/integrity apart", async () => {
  const bytes = minimalGlb();
  const asset = assetFor("car", bytes);
  const scope = { installationId: "installation-1", buildId: BUILD_ID };
  const text = (value: string): Uint8Array => new TextEncoder().encode(value);
  const cases: Array<[number, Uint8Array, RegExp]> = [
    [404, text("city_game_installation_not_found"), /city_game_installation_not_found/],
    [409, text("city_game_installation_changed"), /city_game_installation_changed/],
    [403, text("game_asset_invalid"), /game_asset_invalid/],
    [403, text("game_package_integrity_failed"), /game_package_integrity_failed/],
    [403, text("permission_denied"), /permission_denied/],
    [403, new Uint8Array(0), /permission_denied/],
    [413, text("game_asset_too_large"), /game_asset_too_large/],
    [400, text("game_argument_invalid"), /game_argument_invalid/],
    [416, text("range_not_satisfiable"), /entry_model_asset_integrity_failed/],
    [503, text(""), /entry_model_asset_transport_failed/],
    [0, new Uint8Array(0), /entry_model_asset_transport_failed/],
  ];
  for (const [status, body, expected] of cases) {
    const read: InstallAssetRangeReaderV1 = async () => ({ status, body });
    await assert.rejects(readInstalledAssetBytes({ scope, asset, readRange: read }), expected,
      `status ${status} must map to ${expected}`);
  }
});

test("budget is enforced before and during the read (512 KiB per chunk, 8 MiB per asset)", async () => {
  const oversized = { assetId: "huge", path: "assets/huge.glb", type: ENTRY_MODEL_ASSET_TYPE,
    sha256: `sha256:${"a".repeat(64)}`, byteLength: 9 * 1024 * 1024 };
  const unused = fakeHost(minimalGlb());
  await assert.rejects(readInstalledAssetBytes({
    scope: { installationId: "installation-1", buildId: BUILD_ID }, asset: oversized, readRange: unused.read,
  }), /entry_model_asset_budget_exceeded/);
  assert.equal(unused.requests.length, 0, "an asset above the per-asset cap must not be requested at all");

  // 宿主忽略 Range 回 200 整份：≤ 1 块时接受（等价于一次合法读取），超过 1 块就超预算
  const payload = new Uint8Array(600 * 1024);
  const full = fakeHost(payload, { forceFull: true });
  await assert.rejects(readInstalledAssetBytes({
    scope: { installationId: "installation-1", buildId: BUILD_ID },
    asset: assetFor("car", payload), readRange: full.read,
  }), /entry_model_asset_budget_exceeded/);

  const small = minimalGlb();
  const whole = fakeHost(small, { forceFull: true });
  const bytes = await readInstalledAssetBytes({
    scope: { installationId: "installation-1", buildId: BUILD_ID },
    asset: assetFor("car", small), readRange: whole.read,
  });
  assert.deepEqual(bytes, small);
});

test("bad GLB fails closed: bytes that pass length+digest but are not a GLB container", async () => {
  const garbage = new TextEncoder().encode("this is definitely not a glb container, it is text");
  const asset = assetFor("car", garbage);
  const host = fakeHost(garbage);
  const bytes = await readInstalledAssetBytes({
    scope: { installationId: "installation-1", buildId: BUILD_ID }, asset, readRange: host.read,
  });
  assert.deepEqual(bytes, garbage, "the byte channel itself is satisfied: length and digest match");
  await assert.rejects(parseEntryModelGlb(bytes), /entry_model_glb_invalid/);
});

test("structurally valid GLB that the parser cannot build is entry_model_parse_failed", async () => {
  const bytes = minimalGlb();
  await assert.rejects(parseEntryModelGlb(bytes, async () => { throw new Error("missing extension"); }),
    /entry_model_parse_failed/);
});

test("a valid installed entry model parses into a disposable group end to end", async () => {
  const bytes = minimalGlb();
  const row = { installationId: "installation-1", buildId: BUILD_ID,
    assets: [{ ...assetFor("mecha", bytes), type: ENTRY_MODEL_ASSET_TYPE }] };
  const host = fakeHost(bytes);
  const model = await loadInstalledEntryModel({ row, assetId: "mecha", readRange: host.read });
  assert.ok(model.root.children.length >= 1, "parsed scene is mounted under the entry root");
  assert.equal(model.root.name, "", "the pickup name (city-playable-*) belongs to the engine, not the parser");
  model.dispose();
  assert.equal(model.root.children.length, 0);
});
