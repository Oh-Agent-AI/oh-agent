/**
 * RUN-04 W4-P1 游戏拾取分类的缺口修复钉子（gamePick.ts，纯逻辑无 WebGL）。
 *
 * 修复前的缺陷（CityEngine.dispatchGamePick）：整场景 raycast 后第一个「对象自身
 * 可见」的命中，不是 run 实体就一律报 ground——
 *  1. 楼面/道具/树/车挡在相机与地面板之间时，命中带着遮挡物表面的 XZ 冒充
 *     ground，游戏把它误映射进棋盘格（契约上它们是 obstacle）；
 *  2. 实体判定靠 `getObjectByName("code-game")` 组名，两处字符串漂移一下，
 *     全部实体命中静默变成 ground；
 *  3. 只查命中对象自身 visible，Raycaster 不跳过不可见对象，隐藏分支也能赢下拾取；
 *  4. 雨幕（RainOverlay 的 Points）在相机前方，threshold 缺省 1 时射线常先「命中」
 *     雨点，点击被吞成 bogus ground/obstacle。
 *
 * 本钉子按新契约逐条钉住：
 *  - entity：命中对象（或其祖先）是**当前租约 attach 的游戏根**的直接子节点，
 *    entityId = 该子节点的 name（渲染口用实体 id 命名），与组名无关；
 *  - ground：只有建城现场打标（markGroundSurface）的 mesh——地形高度场
 *    （terrainSystem.buildTerrain）与贴地路面（roadSurfaceSystem.buildRoadSurface，
 *    棋盘路面格先命中路面 mesh，必须同样算地面）；水面不打标；
 *  - obstacle：其余一切（楼/道具/桥面/水面/天穹/从未 attach 的同名假组）；
 *  - 资格：命中对象必须是 mesh 类，且命中对象与全部祖先可见；不合格（含
 *    Points/雨幕）则取下一个合格命中；全无合格命中则不分类、不投递。
 *
 * 覆盖说明：roadSurfaceSystem.buildRoadSurface 是纯 CPU 几何（无贴图），测试里
 * 用一手搓单三角形编译面端到端跑真函数，钉住**创建现场打标**；buildTerrain 依赖
 * makeCityTexture → createRenderCanvas（需要 document/OffscreenCanvas，纯 Node 无），
 * 无法无头执行——地形一侧的创建现场打标没有直接单测，只能靠 gamePick 与路面
 * 侧共享同一个 markGroundSurface 常量间接钉住。
 * Raycast 用例走与 dispatchGamePick 相同的管线（intersectObject → find(isGamePickHitEligible)
 * → classifyGamePickHit），只用普通 Object3D/几何体，不起渲染器。
 */
import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import {
  classifyGamePickHit,
  isGamePickHitEligible,
  isGroundSurface,
  markGroundSurface,
} from "../src/engine/gamePick";
import { buildRoadSurface, type RoadSurfaceHost } from "../src/engine/systems/roadSurfaceSystem";
import type { CompiledGroundRoadSurface } from "../src/engine/surface/groundRoadCompiler";
import type { CityLayout } from "../src/engine/cityLayout";

/** 一块普通网格（BoxGeometry 纯数学，无需渲染器）。 */
function mesh(name: string, position: [number, number, number] = [0, 0, 0]): THREE.Mesh {
  const object = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial());
  object.name = name;
  object.position.set(...position);
  return object;
}

/** 与 dispatchGamePick 相同的管线：射线 → 第一个合格命中 → 分类。null = 不投递。 */
function pickThroughCamera(scene: THREE.Scene, camera: THREE.PerspectiveCamera, gameRoots: ReadonlySet<THREE.Object3D>,
  ndc: [number, number] = [0, 0]): { kind: "entity" | "ground" | "obstacle"; entityId?: string } | null {
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(ndc[0], ndc[1]), camera);
  const intersections = ray.intersectObject(scene, true);
  const hit = intersections.find((candidate) => isGamePickHitEligible(candidate.object, scene));
  if (!hit) return null;
  return classifyGamePickHit(hit.object, gameRoots, isGroundSurface);
}

/** 俯视原点附近的标准相机。 */
function cameraLookingAtOrigin(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1000);
  camera.position.set(0, 4, 14);
  camera.lookAt(0, 0.5, 0);
  return camera;
}

test("a direct child of an attached game root classifies as entity with the child's name", () => {
  const scene = new THREE.Scene();
  const gameRoot = new THREE.Group();
  const camera = cameraLookingAtOrigin();
  const unit = mesh("unit-7", [3, 0.5, 0]);
  gameRoot.add(unit);
  scene.add(gameRoot);
  const roots = new Set<THREE.Object3D>([gameRoot]);
  assert.deepEqual(classifyGamePickHit(unit, roots), { kind: "entity", entityId: "unit-7" });
  // 射线打到实体网格本身（不在任何遮挡物之后）：NDC 从网格的投影算，避免手算漂移。
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld();
  const ndc = unit.getWorldPosition(new THREE.Vector3()).project(camera);
  assert.deepEqual(pickThroughCamera(scene, camera, roots, [ndc.x, ndc.y]), { kind: "entity", entityId: "unit-7" });
});

test("a mesh nested two levels under the entity child still reports the entity id", () => {
  const scene = new THREE.Scene();
  const gameRoot = new THREE.Group();
  const unit = mesh("unit-9");
  const inner = new THREE.Group();
  const limb = mesh("limb-visual");
  inner.add(limb);
  unit.add(inner);
  gameRoot.add(unit);
  scene.add(gameRoot);
  // 命中的是更深处的 limb：entityId 取游戏根**直接子节点**的 name，不是命中对象的。
  assert.deepEqual(classifyGamePickHit(limb, new Set([gameRoot])), { kind: "entity", entityId: "unit-9" });
  void scene;
});

test("a ground-tagged mesh (terrain or road surface) classifies as ground, even nested inside plain groups", () => {
  const scene = new THREE.Scene();
  const city = new THREE.Group();
  const shells = new THREE.Group();
  const terrain = mesh("city-terrain");
  markGroundSurface(terrain);
  shells.add(terrain);
  city.add(shells);
  scene.add(city);
  // 沿父链任一级问到标记都算：命中深嵌的高度场仍是 ground。
  assert.deepEqual(classifyGamePickHit(terrain, new Set()), { kind: "ground" });
  // 路面网格同标记：棋盘路面格先命中路面 mesh，同样算 ground。
  const road = mesh("city-road-surface");
  markGroundSurface(road);
  assert.deepEqual(classifyGamePickHit(road, new Set()), { kind: "ground" });
  const deep = mesh("terrain-paint-layer");
  markGroundSurface(deep);
  assert.deepEqual(classifyGamePickHit(deep, new Set()), { kind: "ground" });
});

test("buildRoadSurface tags its meshes at creation (site-level, real builder)", () => {
  // 最小贴地路面编译面：层 0（人行道）与层 2（车行道）各一个朝上三角形，其余层空。
  const emptyLayer = () => ({ positions: [] as number[], normals: [] as number[], colors: [] as number[], uv: [] as number[], run: [] as number[], ends: [] as number[], edges: [] as number[], zebra: [] as number[], index: [] as number[], count: 0 });
  const triangle = (y: number) => ({
    ...emptyLayer(),
    positions: [-4, y, -4, 4, y, -4, 0, y, 4],
    normals: [0, 1, 0, 0, 1, 0, 0, 1, 0],
    colors: [1, 1, 1, 1, 1, 1, 1, 1, 1],
    uv: [0, 0, 8, 0, 4, 8],
    run: [2, 0, 8, 0, 2, 0, 8, 0, 2, 0, 8, 0],
    ends: [0, 0, -1, -1, 0, 0, -1, -1, 0, 0, -1, -1],
    edges: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    zebra: [-1, -1, -1, -1, -1, -1],
    index: [0, 2, 1], // 俯视逆时针：朝上正面
    count: 3,
  });
  const layout = { roadEdges: [], extent: 400, terrain: { height: () => 0 } };
  const compiled = {
    input: { roadEdges: layout.roadEdges, terrain: layout.terrain, extent: layout.extent },
    layers: [triangle(0.04), emptyLayer(), triangle(0.04), emptyLayer(), emptyLayer()],
    pieces: [],
    readiness: "geometry-only",
    unresolved: [],
  } as unknown as CompiledGroundRoadSurface;
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  buildRoadSurface({ layout: layout as unknown as CityLayout, groundRoadSurface: compiled, group, disposables, terrainUniforms: null, streetLights: null } as unknown as RoadSurfaceHost);
  const roadMeshes = group.children.filter((child): child is THREE.Mesh => (child as THREE.Mesh).isMesh);
  // 层 0/1（base）与层 2（带子）各一个 mesh；打标发生在 buildRoadSurface 的创建现场。
  const names = roadMeshes.map((candidate) => candidate.name).sort();
  assert.deepEqual(names, ["city-road-surface", "city-road-surface-base"]);
  for (const road of roadMeshes) {
    assert.equal(isGroundSurface(road), true, `${road.name} carries the ground marker`);
    assert.deepEqual(classifyGamePickHit(road, new Set()), { kind: "ground" });
  }
  disposables.forEach((disposable) => disposable.dispose());
});

test("an untagged building, prop, plane or water surface classifies as obstacle", () => {
  const roots = new Set<THREE.Object3D>();
  // 楼：无标记、也不在任何游戏根下。
  const building = mesh("city-shafts-0");
  assert.deepEqual(classifyGamePickHit(building, roots), { kind: "obstacle" });
  // 无标记的平面（比如铺装/ overlay 板）：mesh 但没打地面标记 → 不是 ground。
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2));
  plane.name = "city-overlay-plane";
  assert.equal(isGamePickHitEligible(plane, plane), true, "a plain mesh is eligible material");
  assert.deepEqual(classifyGamePickHit(plane, roots), { kind: "obstacle" });
  // 水面：独立平面、不可行走、不打地面标记（引擎自身拾取也从不把它当地面）。
  const water = mesh("city-water");
  assert.deepEqual(classifyGamePickHit(water, roots), { kind: "obstacle" });
  // 道具/桥/天穹同理：一切既非实体也非打标地面的命中。
  const prop = mesh("decor:bench:3");
  assert.deepEqual(classifyGamePickHit(prop, roots), { kind: "obstacle" });
});

test("a look-alike group named code-game that was never attached is not a game root", () => {
  const scene = new THREE.Scene();
  const impostor = new THREE.Group();
  impostor.name = "code-game";
  const fake = mesh("fake-unit");
  impostor.add(fake);
  scene.add(impostor);
  // 名字对不上簿记：引擎空的游戏根集合（没有 attach 过任何东西）→ 障碍。
  assert.deepEqual(classifyGamePickHit(fake, new Set<THREE.Object3D>()), { kind: "obstacle" });
  // 射线管线同样不认它。
  assert.deepEqual(pickThroughCamera(scene, cameraLookingAtOrigin(), new Set<THREE.Object3D>(), [0, -0.03]), { kind: "obstacle" });
});

test("an invisible ancestor disqualifies a hit; the next eligible hit wins", () => {
  const scene = new THREE.Scene();
  const hiddenBranch = new THREE.Group();
  hiddenBranch.visible = false; // 挡在相机前面的楼整枝隐藏
  const building = mesh("city-hidden-tower", [0, 2, 0]);
  building.scale.set(2, 4, 2);
  hiddenBranch.add(building);
  scene.add(hiddenBranch);
  const terrain = mesh("city-terrain", [0, -0.55, 0]);
  terrain.scale.set(20, 0.1, 20);
  markGroundSurface(terrain);
  scene.add(terrain);

  scene.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(0, 0), cameraLookingAtOrigin());
  const intersections = ray.intersectObject(scene, true);
  // Raycaster 确实把隐藏分支也算进相交（它不跳过 invisible）——资格判定才有意义。
  assert.ok(intersections.some((candidate) => candidate.object === building), "the raycaster still lists the invisible-branch hit");
  assert.deepEqual(pickThroughCamera(scene, cameraLookingAtOrigin(), new Set()), { kind: "ground" },
    "the eligible terrain hit behind the hidden branch wins");
});

test("rain-like THREE.Points nearer than the ground mesh are skipped; the ground mesh wins", () => {
  const scene = new THREE.Scene();
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial());
  ground.name = "city-terrain";
  markGroundSurface(ground);
  scene.add(ground);
  // 雨点悬在相机与地面之间（射线过 NDC(0,0) 时距它 ~0.55 < Points threshold 1）。
  const pointsGeometry = new THREE.BufferGeometry();
  pointsGeometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 1.2, 5], 3));
  const rain = new THREE.Points(pointsGeometry, new THREE.PointsMaterial());
  scene.add(rain);

  // 资格判定直接拒绝 Points、放行地面 mesh。
  scene.updateMatrixWorld(true);
  assert.equal(isGamePickHitEligible(rain, scene), false);
  assert.equal(isGamePickHitEligible(ground, scene), true);

  // 射线确实先「命中」雨点（Raycaster 不跳过非 mesh）——但整条管线跳过它，取后面的地面。
  const camera = cameraLookingAtOrigin();
  camera.updateMatrixWorld();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(0, 0), camera);
  const intersections = ray.intersectObject(scene, true);
  const rainHit = intersections.find((candidate) => candidate.object === rain);
  const groundHit = intersections.find((candidate) => candidate.object === ground);
  assert.ok(rainHit && groundHit && rainHit.distance < groundHit.distance, "the rain point intersects closer than the ground");
  const hit = intersections.find((candidate) => isGamePickHitEligible(candidate.object, scene));
  assert.ok(hit && hit.object === ground, "the eligible hit is the ground mesh behind the rain");
  assert.deepEqual(classifyGamePickHit(hit.object, new Set()), { kind: "ground" });
  assert.deepEqual(pickThroughCamera(scene, camera, new Set()), { kind: "ground" });
});

test("with no eligible hit nothing is classified or delivered", () => {
  const scene = new THREE.Scene();
  const hiddenBranch = new THREE.Group();
  hiddenBranch.visible = false;
  const only = mesh("city-hidden-prop", [0, 0.5, 0]);
  hiddenBranch.add(only);
  scene.add(hiddenBranch);
  // 唯一的命中不合格 → find 落空 → 不产生分类（dispatchGamePick 不投递）。
  assert.equal(pickThroughCamera(scene, cameraLookingAtOrigin(), new Set()), null);
  assert.equal(isGamePickHitEligible(only, scene), false);
});
