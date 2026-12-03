import test from "node:test";
import assert from "node:assert/strict";
import {
  ASSET_RECIPE_V1_LIMITS, buildDigestV1, createGeneratorRegistryV1, factoryRefToRecipeV1,
  findGeneratorV1, listGeneratorsV1, recipeDigestV1, recipeToFactoryAssetRefV1,
  registerGeneratorV1, validateBuiltAssetManifestV1, validateGeneratorDescriptorV1,
  validateProceduralAssetRecipeV1,
  type BuiltAssetManifestV1, type GeneratorDescriptorV1, type GeneratorRegistryV1,
  type ProceduralAssetRecipeV1, type SceneFactoryAssetRefV2,
} from "../src/assetRecipe";
import { OFFICIAL_ASSET_FACTORIES_V1 } from "../src/creatorAssetFactories";
import { sha256Text } from "../src/digest";

const firstCode = (result: { ok: boolean; diagnostics?: readonly { code: string }[] }): string =>
  result.ok ? "<ok>" : result.diagnostics?.[0]?.code ?? "<none>";
const firstPath = (result: { ok: boolean; diagnostics?: readonly { path: string }[] }): string =>
  result.ok ? "<ok>" : result.diagnostics?.[0]?.path ?? "<none>";

/** RFC §4/§3.3 的邮轮最小官方风格生成器样本（参数与 affects 沿用 RFC 原例）。 */
const cruiseDescriptor: GeneratorDescriptorV1 = {
  id: "official.ship.cruise",
  version: "1.0.0",
  sourceDigest: sha256Text("official.ship.cruise@1.0.0"),
  apiVersion: "1",
  name: "Cruise ship",
  parameterSchema: {
    length: { type: "number", unit: "m", min: 20, max: 400, default: 180, affects: ["hull", "decks", "windows"] },
    decks: { type: "integer", min: 1, max: 12, default: 6, affects: ["decks", "windows", "railings"] },
    bowSharpness: { type: "number", min: 0, max: 1, default: 0.6 },
    hullColor: { type: "color", default: "#ffffff", affects: ["appearance:hull"] },
    helipad: { type: "boolean", default: false, affects: ["helipad"] },
  },
  parts: [
    { partKey: "hull", materialSlot: "hullPaint" },
    { partKey: "decks", materialSlot: "deckWhite" },
    { partKey: "windows", materialSlot: "glass" },
    { partKey: "railings", materialSlot: "deckWhite" },
    { partKey: "helipad", materialSlot: "helipadPaint" },
  ],
};

/** RFC §8 的数学生命体样本生成器（仅用于注册表排序/冲突用例）。 */
const organismDescriptor: GeneratorDescriptorV1 = {
  id: "official.procedural-organism",
  version: "0.1.0",
  sourceDigest: sha256Text("official.procedural-organism@0.1.0"),
  apiVersion: "1",
  name: "Procedural organism",
  parameterSchema: {
    evolutionLevel: { type: "number", min: 0, max: 1, default: 0.85 },
    symmetry: { type: "integer", min: 0, max: 8, default: 5 },
    coreGlow: { type: "number", min: 0, max: 4, default: 1.5 },
  },
  parts: [{ partKey: "core", materialSlot: "glow" }],
};

/** 无 default 参数的变体（覆盖 asset_recipe_parameter_missing）。 */
const strictDescriptor: GeneratorDescriptorV1 = {
  id: "official.ship.cruise.strict",
  version: "1.0.0",
  sourceDigest: sha256Text("official.ship.cruise.strict@1.0.0"),
  apiVersion: "1",
  name: "Strict cruise ship",
  parameterSchema: { length: { type: "number", unit: "m", min: 20, max: 400 } },
  parts: [{ partKey: "hull", materialSlot: "hullPaint" }],
};

function registerAll(registry: GeneratorRegistryV1, ...descriptors: GeneratorDescriptorV1[]): GeneratorRegistryV1 {
  let current = registry;
  for (const descriptor of descriptors) {
    const registered = registerGeneratorV1(current, descriptor);
    if (!registered.ok) throw new Error(`fixture registration failed: ${firstCode(registered)}`);
    current = registered.value;
  }
  return current;
}

const cruiseRegistry = (): GeneratorRegistryV1 => registerAll(createGeneratorRegistryV1(), cruiseDescriptor, organismDescriptor, strictDescriptor);

function cruiseRecipe(parameters: Record<string, string | number | boolean>): ProceduralAssetRecipeV1 {
  return {
    schemaVersion: 1,
    assetId: "asset:cruise-1",
    generator: { id: cruiseDescriptor.id, version: cruiseDescriptor.version, sourceDigest: cruiseDescriptor.sourceDigest, apiVersion: "1" },
    parameters,
    seed: 314159,
    units: "meters",
    coordinateSystem: "y-up",
    dependencies: [],
  };
}

function cruiseBuild(recipeDigest: string): BuiltAssetManifestV1 {
  return {
    recipeDigest,
    builderVersion: "proc-kernel-0.1.0",
    artifactDigest: sha256Text("canonical-mesh-bytes"),
    modelFormat: "internal-mesh-package",
    sourcePreserved: true,
    parts: [
      { partKey: "hull", geometryDigest: sha256Text("hull"), materialSlot: "hullPaint", bounds: [0, 0, 0, 180, 24, 12], dependencyKeys: ["length", "bowSharpness"] },
      { partKey: "decks", geometryDigest: sha256Text("decks"), materialSlot: "deckWhite", bounds: [4, 8, 2, 150, 22, 10], dependencyKeys: ["length", "decks"] },
    ],
    triangles: 12_345,
    drawCallsEstimated: 4,
    validationReportDigest: sha256Text("{}"),
  };
}

test("a minimal official-style cruise generator registers with a byte-stable registry digest", () => {
  const checked = validateGeneratorDescriptorV1(cruiseDescriptor);
  assert.equal(checked.ok, true);
  const first = registerGeneratorV1(createGeneratorRegistryV1(), cruiseDescriptor);
  const second = registerGeneratorV1(createGeneratorRegistryV1(), cruiseDescriptor);
  assert.equal(first.ok && second.ok, true);
  if (first.ok && second.ok) {
    // 同一组生成器，无论注册顺序如何，registry digest 逐字节一致。
    const forward = registerAll(createGeneratorRegistryV1(), cruiseDescriptor, organismDescriptor);
    const backward = registerAll(createGeneratorRegistryV1(), organismDescriptor, cruiseDescriptor);
    assert.equal(forward.digest, backward.digest);
    assert.notEqual(forward.digest, createGeneratorRegistryV1().digest);
    // 逐字节一致的重复注册幂等通过；发布后的源不可被就地覆盖。
    const repeated = registerGeneratorV1(first.value, cruiseDescriptor);
    assert.equal(repeated.ok, true);
    if (repeated.ok) {
      assert.equal(repeated.value, first.value);
      assert.equal(repeated.value.entries.length, 1);
      assert.equal(repeated.value.digest, first.value.digest);
    }
    const conflict = registerGeneratorV1(first.value, { ...cruiseDescriptor, sourceDigest: sha256Text("mutated") });
    assert.equal(firstCode(conflict), "asset_recipe_generator_conflict");
  }
  const registry = cruiseRegistry();
  // 枚举按 (id, version) 稳定排序；查找要求精确 id+version，不做 latest 模糊解析。
  assert.deepEqual(listGeneratorsV1(registry).map(entry => entry.id),
    ["official.procedural-organism", "official.ship.cruise", "official.ship.cruise.strict"]);
  assert.equal(findGeneratorV1(registry, cruiseDescriptor.id, cruiseDescriptor.version)?.name, "Cruise ship");
  assert.equal(findGeneratorV1(registry, cruiseDescriptor.id, "9.9.9"), undefined);
  const invalidPattern = registerGeneratorV1(createGeneratorRegistryV1(), {
    ...cruiseDescriptor,
    parameterSchema: { broken: { type: "string", pattern: "([" } },
  } as unknown as GeneratorDescriptorV1);
  assert.equal(firstCode(invalidPattern), "asset_recipe_generator_invalid");
  assert.equal(registerGeneratorV1(createGeneratorRegistryV1(), {
    ...cruiseDescriptor, parameterSchema: { length: { type: "number", min: 400, max: 20, default: 180 } },
  } as unknown as GeneratorDescriptorV1).ok, false);
});

test("valid recipes canonicalize and digest byte-stable across key order", () => {
  const registry = cruiseRegistry();
  const full = cruiseRecipe({ length: 220, decks: 8, bowSharpness: 0.4, hullColor: "#0af1c2", helipad: true });
  // 逆序构造 + 省略带默认值的参数：校验后必须规范化到同一份值、同一个 digest。
  const sparse = {
    dependencies: [], coordinateSystem: "y-up", units: "meters", seed: 314159,
    parameters: { decks: 8, length: 220, bowSharpness: 0.4, hullColor: "#0af1c2", helipad: true },
    generator: { apiVersion: "1", sourceDigest: cruiseDescriptor.sourceDigest, version: cruiseDescriptor.version, id: cruiseDescriptor.id },
    assetId: "asset:cruise-1", schemaVersion: 1,
  };
  const checkedFull = validateProceduralAssetRecipeV1(full, registry);
  const checkedSparse = validateProceduralAssetRecipeV1(sparse, registry);
  assert.equal(checkedFull.ok && checkedSparse.ok, true);
  if (checkedFull.ok && checkedSparse.ok) {
    assert.deepEqual(checkedSparse.value, checkedFull.value);
    assert.equal(recipeDigestV1(checkedFull.value), recipeDigestV1(checkedSparse.value));
    assert.equal(recipeDigestV1(checkedFull.value), recipeDigestV1(checkedFull.value));
    assert.match(recipeDigestV1(checkedFull.value), /^sha256:[a-f0-9]{64}$/);
    assert.equal(Object.isFrozen(checkedFull.value), true);
    assert.equal(Object.isFrozen(checkedFull.value.parameters), true);
  }
});

test("invalid parameters and shapes are controlled-rejected with explicit codes", () => {
  const registry = cruiseRegistry();
  const base = cruiseRecipe({ length: 220, decks: 8 });
  const cases: Array<[unknown, string, string?]> = [
    [{ ...base, parameters: { ...base.parameters, mystery: 1 } }, "asset_recipe_parameter_unknown", "parameters.mystery"],
    [{ ...base, parameters: { ...base.parameters, length: 401 } }, "asset_recipe_parameter_invalid"],
    [{ ...base, parameters: { ...base.parameters, decks: 2.5 } }, "asset_recipe_parameter_invalid"],
    [{ ...base, parameters: { ...base.parameters, hullColor: "red" } }, "asset_recipe_parameter_invalid"],
    [{ ...base, generator: { ...base.generator, id: "official.ship.unregistered" } }, "asset_recipe_generator_unavailable"],
    [{ ...base, generator: { ...base.generator, sourceDigest: sha256Text("tampered") } }, "asset_recipe_generator_unavailable"],
    [{ ...base, seed: -1 }, "asset_recipe_seed_invalid"],
    [{ ...base, dependencies: ["latest"] }, "asset_recipe_dependency_invalid"],
    [{ ...base, dependencies: ["dep:a", "dep:a"] }, "asset_recipe_dependency_invalid"],
    [{ ...base, units: "centimeters" }, "asset_recipe_invalid_shape"],
    [{ ...base, extra: true }, "asset_recipe_invalid_shape"],
    [{ ...base, schemaVersion: 2 }, "asset_recipe_invalid_shape"],
    [{ junk: "x".repeat(ASSET_RECIPE_V1_LIMITS.maxCanonicalBytes + 1) }, "asset_recipe_budget_exceeded"],
  ];
  for (const [input, code, path] of cases) {
    const result = validateProceduralAssetRecipeV1(input, registry);
    assert.equal(result.ok, false);
    assert.equal(firstCode(result), code);
    if (path) assert.equal(firstPath(result), path);
  }
  // NaN 之类的非有限值不能进入 canonical JSON，受控拒绝而非静默修正。
  assert.equal(firstCode(validateProceduralAssetRecipeV1(
    { ...base, parameters: { length: Number.NaN } }, registry)), "asset_recipe_invalid_shape");
  // 无 default 的参数缺省 → 显式 missing，绝不静默补零。
  const missing = validateProceduralAssetRecipeV1({ ...cruiseRecipe({}), generator: {
    id: strictDescriptor.id, version: strictDescriptor.version, sourceDigest: strictDescriptor.sourceDigest, apiVersion: "1",
  } }, registry);
  assert.equal(firstCode(missing), "asset_recipe_parameter_missing");
  assert.equal(firstPath(missing), "parameters.length");
});

test("build manifests validate and bind to their recipe digest", () => {
  const registry = cruiseRegistry();
  const recipe = validateProceduralAssetRecipeV1(cruiseRecipe({ length: 220, decks: 8 }), registry);
  if (!recipe.ok) throw new Error("fixture recipe failed");
  const recipeDigest = recipeDigestV1(recipe.value);
  const build = cruiseBuild(recipeDigest);
  const checked = validateBuiltAssetManifestV1(build, recipeDigest);
  assert.equal(checked.ok, true);
  if (checked.ok) {
    // 对象键序不同、数组顺序不变的同一构建清单，buildDigest 逐字节一致。
    const reordered = {
      validationReportDigest: build.validationReportDigest, drawCallsEstimated: build.drawCallsEstimated,
      triangles: build.triangles, parts: build.parts.map(part => ({
        dependencyKeys: [...part.dependencyKeys], bounds: [...part.bounds],
        materialSlot: part.materialSlot, geometryDigest: part.geometryDigest, partKey: part.partKey,
      })),
      sourcePreserved: build.sourcePreserved, modelFormat: build.modelFormat,
      artifactDigest: build.artifactDigest, builderVersion: build.builderVersion, recipeDigest: build.recipeDigest,
    };
    const reorderedChecked = validateBuiltAssetManifestV1(reordered);
    assert.equal(reorderedChecked.ok, true);
    if (reorderedChecked.ok) {
      assert.deepEqual(reorderedChecked.value.parts, checked.value.parts);
      assert.equal(buildDigestV1(reorderedChecked.value), buildDigestV1(checked.value));
    }
    assert.equal(buildDigestV1(checked.value), buildDigestV1(checked.value));
    assert.match(buildDigestV1(checked.value), /^sha256:[a-f0-9]{64}$/);
    // 部件数组顺序是装配拓扑的一部分：换序是不同的构建声明，digest 必须不同。
    const reshuffledChecked = validateBuiltAssetManifestV1({ ...build, parts: [...build.parts].reverse() });
    assert.equal(reshuffledChecked.ok, true);
    if (reshuffledChecked.ok) assert.notEqual(buildDigestV1(reshuffledChecked.value), buildDigestV1(checked.value));
  }
  assert.equal(firstCode(validateBuiltAssetManifestV1(build, sha256Text("other-recipe"))), "asset_recipe_build_recipe_mismatch");
  assert.equal(firstCode(validateBuiltAssetManifestV1({
    ...build, parts: [{ ...build.parts[0]!, bounds: [10, 0, 0, 0, 24, 12], dependencyKeys: [] }],
  })), "asset_recipe_build_invalid");
  assert.equal(firstCode(validateBuiltAssetManifestV1({ ...build, triangles: -1 })), "asset_recipe_build_invalid");
  assert.equal(firstCode(validateBuiltAssetManifestV1({
    ...build, parts: [build.parts[0]!, { ...build.parts[0]!, geometryDigest: sha256Text("dup") }],
  })), "asset_recipe_build_invalid");
});

test("official factory refs round-trip through recipes without breaking Scene V2 compatibility", () => {
  const biplane = OFFICIAL_ASSET_FACTORIES_V1[0]!;
  const ref: SceneFactoryAssetRefV2 = {
    kind: "factory", id: biplane.id, version: biplane.version, digest: biplane.digest,
    params: { radiusMeters: 2, color: "#123456" },
  };
  const mapped = factoryRefToRecipeV1(ref, 0);
  assert.equal(mapped.ok, true);
  if (mapped.ok) {
    // generator 三元组镜像工厂引用（Scene V2 要求与官方目录逐字节一致，回写天然成立）。
    assert.deepEqual(mapped.value.generator, { id: biplane.id, version: biplane.version, sourceDigest: biplane.digest, apiVersion: "1" });
    assert.deepEqual(mapped.value.parameters, { radiusMeters: 2, color: "#123456" });
    const mappedAgain = factoryRefToRecipeV1(ref, 0);
    assert.equal(mappedAgain.ok, true);
    if (mappedAgain.ok) assert.equal(recipeDigestV1(mapped.value), recipeDigestV1(mappedAgain.value));
    const back = recipeToFactoryAssetRefV1(mapped.value);
    assert.equal(back.ok, true);
    if (back.ok) assert.deepEqual(back.value, ref);
  }
  // 省略默认值参数的引用同样映射成功，配方侧按官方 schema 填默认值。
  const defaulted = factoryRefToRecipeV1({ kind: "factory", id: biplane.id, version: biplane.version, digest: biplane.digest, params: {} }, 0);
  assert.equal(defaulted.ok, true);
  if (defaulted.ok) assert.deepEqual(defaulted.value.parameters, { radiusMeters: 1, color: "#c8452c" });
  // seed ≠ 0 的配方无法无损表示为无种子的工厂引用：受控拒绝，绝不静默丢种子。
  const seeded = factoryRefToRecipeV1(ref, 42);
  assert.equal(seeded.ok, true);
  if (seeded.ok) assert.equal(firstCode(recipeToFactoryAssetRefV1(seeded.value)), "asset_recipe_ref_seed_unrepresentable");
  // 非官方目录内的生成器（社区/配方侧新增）不能伪装成 official 工厂引用。
  // seed 取 0 以越过种子门，专门验证目录匹配这一层。
  const registry = cruiseRegistry();
  const seedlessCruise = validateProceduralAssetRecipeV1({ ...cruiseRecipe({ length: 220 }), seed: 0 }, registry);
  assert.equal(seedlessCruise.ok, true);
  if (seedlessCruise.ok) assert.equal(firstCode(recipeToFactoryAssetRefV1(seedlessCruise.value)), "asset_recipe_ref_not_factory_compatible");
  // 引用本身不过关（digest 不匹配 / 参数越界）沿用 Scene V2 的受控拒绝码。
  assert.equal(firstCode(factoryRefToRecipeV1({ ...ref, digest: sha256Text("forged") }, 0)), "scene_v2_factory_unavailable");
  assert.equal(firstCode(factoryRefToRecipeV1({ ...ref, params: { radiusMeters: 999 } }, 0)), "scene_v2_factory_params_invalid");
});
