// PROC-02 邮轮样例 golden 测试（RFC §12 E01/E02/E03 的数据层验收 + 几何合法性门）。
// golden 文件在本包 tests/golden/（与城市整城 golden scripts/golden/ 无关）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canonicalJson, createGeneratorRegistryV1, registerGeneratorV1, validateBuiltAssetManifestV1,
  type BuiltAssetManifestV1, type GeneratorRegistryV1 } from "@oh-agent/city-sdk";
import {
  buildCruiseShipV2, buildProceduralAssetV1, cruiseShipRecipeV2,
  CRUISE_SHIP_GENERATOR_V2, geometryDigestV1,
} from "../src/procedural/index.ts";

const firstCode = (result: { ok: boolean; diagnostics?: readonly { code: string; path: string }[] }): string =>
  result.ok ? "<ok>" : result.diagnostics?.[0]?.code ?? "<none>";

const registry: GeneratorRegistryV1 = (() => {
  const registered = registerGeneratorV1(createGeneratorRegistryV1(), CRUISE_SHIP_GENERATOR_V2);
  if (!registered.ok) throw new Error("fixture generator registration failed");
  return registered.value;
})();

function buildCruise(parameters: Record<string, string | number | boolean>) {
  const recipe = cruiseShipRecipeV2(parameters, registry);
  if (!recipe.ok) throw new Error(`fixture recipe failed: ${firstCode(recipe)}`);
  const built = buildProceduralAssetV1(recipe.value, CRUISE_SHIP_GENERATOR_V2, buildCruiseShipV2);
  if (!built.ok) throw new Error(`fixture build failed: ${firstCode(built)}`);
  return built.value;
}

const goldenPath = (name: string): string => new URL(`./golden/${name}`, import.meta.url).pathname;

/** golden 摘要的 canonical 字节：manifest + buildDigest（RFC E01「稳定部件数与输出哈希」
 * 的锚点）。golden 文件 = 本函数输出 + 换行。 */
type GoldenSummary = { buildDigest: string; manifest: BuiltAssetManifestV1 };
const goldenBytes = (build: ReturnType<typeof buildCruise>): string =>
  canonicalJson({ buildDigest: build.buildDigest, manifest: build.manifest });

test("PROC-E01: the same parameters and seed rebuild byte-identical parts and hashes", () => {
  const first = buildCruise({});
  const second = buildCruise({});
  // 重复构建：部件集与 digest 逐字节一致（partKey / geometryDigest / bounds / 依赖键 / 哈希）。
  assert.deepEqual(goldenBytes(second), goldenBytes(first));
  assert.equal(first.buildDigest, second.buildDigest);
  assert.deepEqual(second.manifest.parts, first.manifest.parts);
  // 默认参数（decks=6）部件集：hull + deck×6 + window×6 + railing×6 = 19。
  assert.equal(first.manifest.parts.length, 19);
});

test("PROC-E02: decks 6 to 8 keeps the hull cache-stable and rebuilds only dependent parts", () => {
  const six = buildCruise({});
  const eight = buildCruise({ decks: 8 });
  const sixByKey = new Map(six.manifest.parts.map(part => [part.partKey, part] as const));
  const eightByKey = new Map(eight.manifest.parts.map(part => [part.partKey, part] as const));

  // hull partKey 不变、几何字节不变（hull 依赖键不含 decks ⇒ 数据层可判「缓存命中」）。
  const hullSix = sixByKey.get("official.ship.cruise.hull")!;
  const hullEight = eightByKey.get("official.ship.cruise.hull")!;
  assert.deepEqual(hullEight, hullSix);
  assert.ok(!hullSix.dependencyKeys.includes("decks"));

  // deck 依赖 hull；window 依赖 deck（依赖链可在数据层断言）。
  const deckSample = sixByKey.get("official.ship.cruise.deck.0")!;
  const windowSample = sixByKey.get("official.ship.cruise.window.0")!;
  assert.ok(deckSample.dependencyKeys.includes("hull"));
  assert.ok(deckSample.dependencyKeys.includes("decks"));
  assert.ok(windowSample.dependencyKeys.includes("deck"));

  // decks 影响面 = 依赖键含 decks 的部件（deck/window/railing 全量，hull 不在内）。
  for (const part of six.manifest.parts) {
    const deckFamily = /\.deck\.|\.window\.|\.railing\./.test(part.partKey);
    assert.equal(part.dependencyKeys.includes("decks"), deckFamily, part.partKey);
  }

  // 低索引部件（0..5）partKey 与几何字节全部不变（甲板自甲板线向上堆叠）。
  for (const [key, part] of sixByKey) {
    const kept = eightByKey.get(key);
    assert.ok(kept, `part ${key} should survive the decks 6→8 change`);
    assert.equal(kept!.geometryDigest, part.geometryDigest, key);
    assert.deepEqual(kept!.bounds, part.bounds, key);
  }
  // 新增的只有高索引依赖部件：deck/window/railing 的 6、7 两层。
  const added = [...eightByKey.keys()].filter(key => !sixByKey.has(key));
  assert.deepEqual(added.sort(), [
    "official.ship.cruise.deck.6", "official.ship.cruise.deck.7",
    "official.ship.cruise.railing.6", "official.ship.cruise.railing.7",
    "official.ship.cruise.window.6", "official.ship.cruise.window.7",
  ]);
  assert.equal(eightByKey.size, 25);
});

test("PROC-E03: changing only hullColor leaves every geometry digest untouched", () => {
  const white = buildCruise({ hullColor: "#ffffff" });
  const red = buildCruise({ hullColor: "#c8102e" });
  // 同 partKey 序列、同 geometryDigest 序列（外观参数不进几何身份）。
  assert.deepEqual(red.manifest.parts.map(part => part.partKey), white.manifest.parts.map(part => part.partKey));
  assert.deepEqual(red.manifest.parts.map(part => part.geometryDigest), white.manifest.parts.map(part => part.geometryDigest));
  assert.deepEqual(red.manifest.parts.map(part => part.materialSlot), white.manifest.parts.map(part => part.materialSlot));
  // 配方身份确实变了（E03 的前提：唯一变化就是 hullColor）。
  assert.notEqual(red.recipeDigest, white.recipeDigest);
  // 没有任何部件把 hullColor 声明为几何依赖（几何依赖与外观线索分离）。
  for (const part of red.manifest.parts) assert.ok(!part.dependencyKeys.includes("hullColor"));
  // 几何载荷身份（artifactDigest = 部件键 + 几何摘要 + 三角形数）不变——几何级缓存命中。
  assert.equal(red.manifest.artifactDigest, white.manifest.artifactDigest);
  assert.equal(red.manifest.triangles, white.manifest.triangles);
  // buildDigest 钉住 recipeDigest（RFC §3.2 cache key 含参数摘要），外观-only 变更
  // 换配方 ⇒ 换 build 身份；几何去重发生在 artifactDigest / geometryDigest 层。
  assert.notEqual(red.buildDigest, white.buildDigest);
});

test("geometry validity: lattice integers, finite bounds, declared coverage, manifest re-validation", () => {
  const built = buildCruise({ decks: 4, length: 120, bowSharpness: 0.9, helipad: true });
  // 部件数与声明一致：hull + deck×4 + window×4 + railing×4 + helipad。
  assert.equal(built.manifest.parts.length, 1 + 4 * 3 + 1);
  // 每个构建部件回溯到声明路径（剥掉生成器 id 前缀与数组索引后缀），声明词汇全覆盖。
  const basePaths = new Set(built.manifest.parts.map(part => {
    const withoutId = part.partKey.slice(CRUISE_SHIP_GENERATOR_V2.id.length + 1);
    return withoutId.replace(/\.\d+$/, "");
  }));
  for (const declared of CRUISE_SHIP_GENERATOR_V2.parts) {
    assert.ok(basePaths.has(declared.partKey), `declared part path "${declared.partKey}" must appear in the build`);
  }
  // 逐部件：格点整数（隐含无 NaN/无穷）、bounds 有限且与网格逐轴一致、digest 与网格同源。
  for (const builtPart of built.parts) {
    const mesh = builtPart.mesh;
    const descriptor = builtPart.descriptor;
    assert.ok(mesh.positions.length > 0 && mesh.positions.length % 3 === 0);
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let index = 0; index < mesh.positions.length; index += 3) {
      const x = mesh.positions[index]!, y = mesh.positions[index + 1]!, z = mesh.positions[index + 2]!;
      assert.ok(Number.isSafeInteger(x) && Number.isSafeInteger(y) && Number.isSafeInteger(z));
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const bounds = descriptor.bounds;
    for (const value of bounds) assert.ok(Number.isFinite(value));
    assert.ok(bounds[0] <= bounds[3] && bounds[1] <= bounds[4] && bounds[2] <= bounds[5]);
    assert.ok(Math.abs(bounds[0] - minX / 1e4) < 1e-9 && Math.abs(bounds[3] - maxX / 1e4) < 1e-9);
    assert.ok(Math.abs(bounds[1] - minY / 1e4) < 1e-9 && Math.abs(bounds[4] - maxY / 1e4) < 1e-9);
    assert.ok(Math.abs(bounds[2] - minZ / 1e4) < 1e-9 && Math.abs(bounds[5] - maxZ / 1e4) < 1e-9);
    assert.equal(geometryDigestV1(mesh), descriptor.geometryDigest);
    // partKey 全局唯一。
    assert.equal(built.manifest.parts.filter(part => part.partKey === descriptor.partKey).length, 1);
  }
  // manifest 能再次通过 PROC-01 的独立校验（合同层与内核互为印证）。
  const revalidated = validateBuiltAssetManifestV1(built.manifest, built.recipeDigest);
  assert.equal(revalidated.ok, true);
  // 三角形总数 = 部件三角形之和；drawCalls 估计 = 去重材质槽数。
  const triangles = built.parts.reduce((sum, part) => sum + part.mesh.indices.length / 3, 0);
  assert.equal(built.manifest.triangles, triangles);
  const slots = new Set(built.manifest.parts.map(part => part.materialSlot));
  assert.equal(built.manifest.drawCallsEstimated, slots.size);
  // helipad 开启时存在且依赖链完整。
  const helipad = built.manifest.parts.find(part => part.partKey === "official.ship.cruise.helipad");
  assert.ok(helipad);
  assert.ok(helipad!.dependencyKeys.includes("deck") && helipad!.dependencyKeys.includes("helipad"));
});

test("golden: default, eight-deck and helipad builds match the committed bytes", () => {
  // 三个 golden 分别锚定：默认参数（E01 基线）、decks=8（E02 后状态）、非默认参数 +
  // helipad 开启（可选部件路径）。canonicalJson 字节级比对。
  const cases: Array<[string, Record<string, string | number | boolean>]> = [
    ["cruise-ship-default.json", {}],
    ["cruise-ship-eight-decks.json", { decks: 8 }],
    ["cruise-ship-helipad.json", { helipad: true, hullColor: "#0f2440", length: 220 }],
  ];
  for (const [file, parameters] of cases) {
    const built = buildCruise(parameters);
    const expected = readFileSync(goldenPath(file), "utf8");
    // golden 文件带结尾换行存储；canonical JSON 无空白，文件内容 = canonical 行 + \n。
    assert.equal(expected.trimEnd(), goldenBytes(built), file);
    assert.equal((JSON.parse(expected) as GoldenSummary).buildDigest, built.buildDigest, file);
  }
  // golden 与当前构建的 recipeDigest 绑定（生成器身份漂移会直接打破 golden，符合预期）。
  const golden = JSON.parse(readFileSync(goldenPath("cruise-ship-default.json"), "utf8")) as GoldenSummary;
  assert.equal(golden.manifest.builderVersion, "proc-kernel-0.1.0");
  assert.equal(golden.manifest.parts[0]!.partKey, "official.ship.cruise.hull");
});
