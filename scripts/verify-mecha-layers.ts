/** 依赖方向守卫（规格 §3.0）：只做 import 语句的文本检查，无依赖。 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/agent-city/ui/src");
/** 迁移 SPEC PR-05 后规则内核的真实实现（同 core 名单，同相对结构）。 */
const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "../games/miami-mecha/src");
/** 包根与其 tests 目录（SPEC RUN04 H4/I4-09 的守卫范围：src 与 tests）。 */
const PKG_ROOT = dirname(PKG);
const PKG_TESTS = join(PKG_ROOT, "tests");

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : /\.(ts|tsx|mts)$/.test(name) ? [path] : [];
  });
}

type Import = { file: string; line: number; spec: string; resolved: string | null };

/** import/export-from/动态 import 的说明符；相对路径解析成 src 内的绝对路径，裸包名 resolved 为 null。 */
function importsOf(file: string): Import[] {
  const text = readFileSync(file, "utf8");
  const found: Import[] = [];
  const re = /(?:\bimport\s+(?:type\s+)?(?:[^"';]*?\sfrom\s+)?|\bexport\s+(?:type\s+)?[^"';]*?\sfrom\s+|\bimport\s*\(\s*)["']([^"']+)["']/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const spec = m[1]!;
    const line = text.slice(0, m.index).split("\n").length;
    found.push({ file, line, spec, resolved: spec.startsWith(".") ? resolve(dirname(file), spec) : null });
  }
  return found;
}

const where = (i: Import) => `${relative(resolve(SRC, "../../../.."), i.file)}:${i.line} imports "${i.spec}"`;
// win32 的 resolve/join/relative 产出反斜杠路径；前缀比较前统一成正斜杠，
// 否则 inside 在 Windows 上永远 false（守卫要么误报要么形同虚设）。POSIX 上零变化。
const norm = (path: string) => path.replace(/\\/g, "/");
const inside = (path: string | null, dir: string) =>
  path !== null && (norm(path) === norm(dir) || norm(path).startsWith(norm(dir) + "/"));
const stem = (path: string) => path.replace(/\.(ts|tsx|mts)$/, "");

function check(files: string[], forbidden: (i: Import) => boolean): string[] {
  return files.flatMap(importsOf).filter(forbidden).map(where);
}
function expectNone(offenders: string[]) {
  assert.deepEqual(offenders, [], `dependency direction violated:\n${offenders.join("\n")}`);
}

// 引擎对 game/** 的存量反向依赖（驾驶/飞行/场景端口，与机甲无关）。这是棘轮：
// 只许减少，不许新增；机甲相关（game/mecha/**、MechaBoard 等）一律零容忍。
// 清理这些存量不在本次范围内，清掉一条就从这里删一条。
const LEGACY_ENGINE_GAME_IMPORTS = new Set([
  "engine/CityEngine.ts -> ../game/DrivingSimulation",
  "engine/CityEngine.ts -> ../game/carDimensions",
  "engine/CityEngine.ts -> ../game/CarCamera",
  "engine/CityEngine.ts -> ../game/FlightCameraControls",
  "engine/CityEngine.ts -> ../game/types",
  "engine/CityEngine.ts -> ../game/runtime/HostGameScenePort",
  "engine/CityEngine.ts -> ../game/runtime/GameScenePort",
  "engine/CityEngine.ts -> ../game/runtime/GameSceneSnapshot",
  // ST-11 ground diagnostics (fd26342c) added this pure footprint query. It is
  // pre-existing engine→game debt on dev, not a mecha dependency; extract it to
  // engine/surface in a dedicated cleanup instead of growing the ratchet.
  "engine/CityEngine.ts -> ../game/driving/surfaceFootprint",
  "engine/CityEngine.ts -> ../game/VehicleChaseCamera",
  "engine/cityParts.ts -> ../game/driving/CollisionIndex",
  "engine/render/playableVehicles.ts -> ../../game/CarVisuals",
  "engine/render/playableVehicles.ts -> ../../game/FlightVisuals",
  "engine/render/playableVehicles.ts -> ../../game/FlightSimulation",
  "engine/surface/cityStaticWorldPort.ts -> ../../game/driving/CollisionIndex",
  "engine/surface/cityStaticWorldPort.ts -> ../../game/driving/staticSolidContracts",
  "engine/surface/citySurfacePort.ts -> ../../game/driving/CollisionIndex",
  "engine/surface/citySurfacePort.ts -> ../../game/driving/staticSolidContracts",
  "engine/surface/compileCitySolidInputs.ts -> ../../game/driving/CollisionIndex",
  "engine/surface/compileCitySolidInputs.ts -> ../../game/driving/staticSolidContracts",
  "engine/surface/renderedSolidObstacles.ts -> ../../game/driving/CollisionIndex",
  "engine/surface/sceneSolids.ts -> ../../game/driving/CollisionIndex",
]);
// 棘轮键与 LEGACY 名单（正斜杠）在同一形态下比较；win32 relative 产出需归一。
const legacyKey = (i: Import) => `${norm(relative(SRC, i.file))} -> ${i.spec}`;

test("engine/** never imports game/mecha/** or any new game/** module", () => {
  const imports = walk(join(SRC, "engine")).flatMap(importsOf).filter((i) => inside(i.resolved, join(SRC, "game")));
  expectNone(imports.filter((i) => inside(i.resolved, join(SRC, "game/mecha")) || !LEGACY_ENGINE_GAME_IMPORTS.has(legacyKey(i))).map(where));
});

test("rules core (including pure skill primitives) imports only itself", () => {
  // SPEC PR-05 后内核实现在 games/miami-mecha/src（PR-05 前为 app game/mecha 原文件，
  // 现为 re-export shim）。等价的不变量拆成两半，强度不降：
  //   1) 包内核：只准相对 import 且解析后落在包内（禁裸包名/宿主/引擎）；
  //   2) app 侧 core 文件：只准 re-export shim——裸 @oh-agent/miami-mecha/<core>，
  //      不许任何其他东西借壳。
  const coreNames = ["rules", "board", "combat", "enemy", "enemy/contracts", "enemy/planner", "execution/enemyPhase", "enemyPhasePreview", "mode", "decision", "deployment", "monsters/catalog", "monsters/contracts", "skillEffects", "statusEffects", "statusEncounter", "statusTurn", "statusBattle", "sequentialTurn", "skillSwarmLink", "sporeUnitProjection", "ringUnit", "corrodeUnit", "prismUnit", "swarmUnit", "neuralUnit", "displacementUnit", "unitRegistry"];
  const pkgCore = new Set(coreNames.map((n) => join(PKG, n)));
  const pkgFiles = [...pkgCore].map((p) => `${p}.ts`).filter(existsSync);
  assert.ok(pkgFiles.some((f) => f.endsWith("rules.ts")), "rules.ts must live in the package");
  expectNone(check(pkgFiles, (i) => i.resolved === null || !inside(i.resolved, PKG)));

  const dir = join(SRC, "game/mecha");
  const appCore = new Set(coreNames.map((n) => join(dir, n)));
  const shimFiles = [...appCore].map((p) => `${p}.ts`).filter(existsSync);
  assert.ok(shimFiles.some((f) => f.endsWith("rules.ts")), "the app must keep its rules.ts re-export surface");
  const SPEC = "@oh-agent/miami-mecha/";
  // app 侧 core 文件允许两种形态：shim（裸 @oh-agent/miami-mecha/<pkgCore>），
  // 或仍留 app 的 core 成员（mode/enemyPhasePreview）相对 import 其它 core 成员。
  expectNone(check(shimFiles, (i) =>
    !(i.resolved === null && i.spec.startsWith(SPEC) && pkgCore.has(join(PKG, i.spec.slice(SPEC.length))))
    && !(i.resolved !== null && appCore.has(stem(i.resolved)))));
});

// SPEC RUN04 §9 H4 / §10 I4-09：包不反向依赖宿主。games/miami-mecha 的任何
// .ts（src 与 tests）都适用：
//   - 相对 import 必须解析回包根内。逃出包根即违规——不管落在 apps/**（H4 的字面禁令）、
//     packages/**（宿主私有包目录）还是仓库其它目录；SDK 也必须走声明的裸包名，
//     不许相对路径绕进 packages/city-game-sdk。
//   - 裸说明符（无 paths 别名：ui tsconfig 没有 paths，mecha-ts-hook.mjs 只补 .ts
//     后缀，所以"alias 式宿主 import"的现实形态就是裸包名）只放行两类：
//       @oh-agent/city-game-sdk 及其子路径——package.json dependencies 里唯一的声明依赖
//         （src/index.ts、src/run.ts 合法使用；tests 还用 ./host、./protocol 子路径）；
//       node: 内建（tests 的 node:test/assert/fs/crypto；内建不触宿主）。
//     其余裸名一律违规：宿主包 @oh-agent/city-sdk、@agent-vitals/*、@oh-agent/narrative-sdk，
//     以及 three / three.js（包依赖边界禁 three；现有 test 3 只覆盖 app 侧四个文件）。
const GAME_SDK = "@oh-agent/city-game-sdk";
function pkgBoundaryViolation(i: Import): boolean {
  if (i.resolved !== null) return !inside(i.resolved, PKG_ROOT);
  return !(i.spec === GAME_SDK || i.spec.startsWith(`${GAME_SDK}/`) || i.spec.startsWith("node:"));
}

test("games/miami-mecha (src + tests) imports neither apps/**, host modules nor three", () => {
  // fail closed：枚举不出包源码（目录缺失/为空/哨兵丢失）必须红，不允许零文件静默通过。
  const srcFiles = walk(PKG);
  const testFiles = walk(PKG_TESTS);
  assert.ok(srcFiles.some((f) => f.endsWith("index.ts")), "package entry index.ts must be enumerable");
  assert.ok(srcFiles.some((f) => f.endsWith("rules.ts")), "rules kernel must be enumerable");
  assert.ok(testFiles.length >= 1, "package tests directory must be enumerable");
  expectNone(check([...srcFiles, ...testFiles], pkgBoundaryViolation));
});

test("the package boundary matcher itself catches host imports", () => {
  // 自测：合成 import 走真守卫用的同一个 matcher（pkgBoundaryViolation），
  // 与上面 test 2 的 core 纯度、以及真实枚举互不替代。
  const sample = join(PKG, "__virtual__.ts");
  const rel = (spec: string): Import => ({ file: sample, line: 1, spec, resolved: resolve(dirname(sample), spec) });
  const bare = (spec: string): Import => ({ file: sample, line: 1, spec, resolved: null });
  // (a) 相对路径逃出包根、落进 apps/**；逃进 packages/** 的宿主包目录同样违规
  assert.equal(pkgBoundaryViolation(rel("../../../apps/agent-city/ui/src/game/mecha/rules")), true);
  assert.equal(pkgBoundaryViolation(rel("../../../packages/city-sdk/index.ts")), true);
  // (b) 裸包名 = 无别名仓库里的 alias 式宿主 import
  assert.equal(pkgBoundaryViolation(bare("@oh-agent/city-sdk")), true);
  assert.equal(pkgBoundaryViolation(bare("@agent-vitals/city-game-runtime")), true);
  // (c) three / three.js 及其子路径
  assert.equal(pkgBoundaryViolation(bare("three")), true);
  assert.equal(pkgBoundaryViolation(bare("three/examples/jsm/controls/OrbitControls.js")), true);
  // (d) 包内相对 import、唯一声明依赖 SDK（含子路径）与 node: 内建不违规
  assert.equal(pkgBoundaryViolation(rel("./board")), false);
  assert.equal(pkgBoundaryViolation(rel("../tests/run-entry.test.ts")), false);
  assert.equal(pkgBoundaryViolation(bare("@oh-agent/city-game-sdk")), false);
  assert.equal(pkgBoundaryViolation(bare("@oh-agent/city-game-sdk/host")), false);
  assert.equal(pkgBoundaryViolation(bare("node:test")), false);
});

test("controllers, AI and match adapters import no react, three or engine", () => {
  const dir = join(SRC, "game/mecha");
  const files = ["controller", "sequentialController", "sequentialDurable", "ai", "matchFromSite"].map((n) => join(dir, `${n}.ts`)).filter(existsSync);
  assert.equal(files.length >= 1, true);
  expectNone(check(files, (i) =>
    /^(react|react-dom)(\/|$)/.test(i.spec) || /^three(\/|$)/.test(i.spec) || inside(i.resolved, join(SRC, "engine"))));
});

test("the shared HUD boundary and model stay outside runtime rules", () => {
  const hud = join(SRC, "game/MechaHudLayout.tsx");
  const model = join(SRC, "game/mecha/hud/model.ts");
  const adapters = join(SRC, "game/mecha/hud/adapters.ts");
  expectNone(check([hud], (i) => inside(i.resolved, join(SRC, "game/mecha/combat")) ||
    inside(i.resolved, join(SRC, "game/mecha/rules")) || inside(i.resolved, join(SRC, "game/mecha/enemy"))));
  expectNone(check([model, adapters], (i) => /^(react|react-dom)(\/|$)/.test(i.spec) ||
    inside(i.resolved, join(SRC, "game/mecha/combat")) || inside(i.resolved, join(SRC, "game/mecha/rules")) ||
    inside(i.resolved, join(SRC, "game/mecha/enemy"))));
});

test("sequential HUD composes shared classic panels without a parallel wrapper", () => {
  const page = join(SRC, "game/SequentialMechaMatch.tsx");
  const source = readFileSync(page, "utf8");
  assert.equal(existsSync(join(SRC, "game/SequentialMechaHud.tsx")), false, "legacy sequential HUD wrapper must stay deleted");
  assert.equal(existsSync(join(SRC, "game/sequentialMecha.css")), false, "sequential HUD must not own a second stylesheet");
  assert.match(source, /<MechaCommandPanel\b/);
  assert.match(source, /<MechaCommandDeck\b/);
  assert.match(source, /<MechaActionCard\b/);
  assert.match(source, /<MechaMoveList\b/);
  assert.doesNotMatch(source, /SequentialMechaCommandPanel/);
});

test("v1.5 view and HUD adapters do not import the v1.4 controller", () => {
  const files = [join(SRC, "game/MechaBoard.tsx"), join(SRC, "game/SequentialMechaMatch.tsx"), join(SRC, "game/mecha/hud/adapters.ts")];
  expectNone(check(files, (i) => i.resolved === join(SRC, "game/mecha/controller.ts")));
  assert.match(readFileSync(join(SRC, "game/SequentialMechaMatch.tsx"), "utf8"), /presentation\/cues/);
});

test("mode routing stays in the pure resolver instead of the page component", () => {
  const pages = [join(SRC, "game/MechaBoard.tsx"), join(SRC, "game/SequentialMechaMatch.tsx")].map((path) => readFileSync(path, "utf8"));
  const mode = join(SRC, "game/mecha/mode.ts");
  const runtime = readFileSync(join(SRC, "game/MechaModeRuntime.ts"), "utf8");
  assert.doesNotMatch(pages.join("\n"), /import\.meta\.env|new URLSearchParams\(location\.search\)/);
  assert.match(pages[0]!, /switch \(runtime\.mode\.kind\)/);
  assert.match(runtime, /resolveMechaMode\(/);
  expectNone(check([mode], (i) => i.resolved === null));
});

test("render/mecha imports nothing from game/** or engine/**", () => {
  const files = walk(join(SRC, "render/mecha"));
  assert.ok(files.length >= 2, "models.ts and animation.ts live here");
  expectNone(check(files, (i) => inside(i.resolved, join(SRC, "game")) || inside(i.resolved, join(SRC, "engine"))));
});

test("the checker itself catches a violation", () => {
  const sample = join(SRC, "engine/__virtual__.ts");
  const fake: Import = { file: sample, line: 1, spec: "../game/mecha/rules", resolved: resolve(dirname(sample), "../game/mecha/rules") };
  assert.equal(inside(fake.resolved, join(SRC, "game")), true);
});
