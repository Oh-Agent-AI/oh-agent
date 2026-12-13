/**
 * 游戏侧指针拾取的纯分类逻辑（RUN-04 W4-P1 缺口修复）。从 CityEngine.dispatchGamePick
 * 拆出：只吃普通 THREE.Object3D 图，不碰渲染器/WebGL，可无头单测（tests/game-pick-*.test.ts）。
 *
 * 分类契约与 SDK 的 PickResultV1 对齐（@oh-agent/city-game-sdk api/types.ts）：
 *  - entity：命中对象（或其某级祖先）是「当前场景租约 attach 进场景的游戏根」的
 *    **直接子节点**，entityId = 该子节点的 name（threeRenderPort 用实体 id 命名）。
 *    游戏根由引擎在 attach/detach 时按**对象簿记**登记（CityEngine.gameSceneRoots，
 *    release 清空），不再按 "code-game" 组名查场景——组改名不再把实体命中静默
 *    降级成地面。
 *  - ground：命中对象挂在带地面标记（userData，见 markGroundSurface）的 mesh 之下。
 *    标记打在**建城现场**：地形高度场（terrainSystem.buildTerrain）、贴地路面
 *    （roadSurfaceSystem.buildRoadSurface 的 city-road-surface* 两个 mesh），以及
 *    同样贴地的路口喇叭/分流岛与回车圆盘（roadSystem 的 buildChannelizedJunctions /
 *    buildCulDeSacBulbs）创建即 markGroundSurface——路面画在高度场之上，棋盘路面格
 *    先命中路面 mesh，必须同样算地面（引擎自身的地面语义同口径：assaultCityGround
 *    取 max(terrain, road.y)）。
 *    水面是独立平面（CityParts.water，不可行走），不打标 → obstacle；高架/匝道/桁架桥
 *    面是抬高的结构，同样不打标 → obstacle。
 *  - obstacle：其余一切（楼面/道具/桥面/高架/水面/天穹/叠加层……游戏按契约忽略）。
 *    曾经把「相机与地面板之间」的楼面/道具命中误报成 ground，游戏把遮挡面上的
 *    XZ 误映射进棋盘格——现在只有真正贴地的命中才是 ground。
 */
import type * as THREE from "three";

/** 地面命中面（地形高度场 + 贴地路面/路口贴面）的 userData 标记键：建城现场打
 *  （markGroundSurface），拾取分类认（isGroundSurface / classifyGamePickHit）。 */
export const GROUND_SURFACE_USER_DATA = "cityGroundSurface";

/** 地面标记（建城现场调用：terrainSystem.buildTerrain / roadSurfaceSystem.buildRoadSurface /
 *  roadSystem.buildChannelizedJunctions・buildCulDeSacBulbs）。 */
export function markGroundSurface(object: THREE.Object3D): void {
  object.userData[GROUND_SURFACE_USER_DATA] = true;
}

/** 该对象是否带地面标记（祖先级由 classifyGamePickHit 沿父链逐级询问）。 */
export function isGroundSurface(object: THREE.Object3D): boolean {
  return object.userData[GROUND_SURFACE_USER_DATA] === true;
}

/** 一次命中的游戏侧分类（对应 SDK PickResultV1 的 kind + entityId）。 */
export type GamePickClassification = Readonly<{ kind: "entity" | "ground" | "obstacle"; entityId?: string }>;

/**
 * 沿父链分类一次命中：先认游戏根的直接子节点（实体），再认地面标记（地面），
 * 都不认领就是障碍。两个标记不同层叠布（游戏根直接挂在场景、地面在 CityParts
 * 组下），逐级同时问两者不会互相遮蔽。游戏根集合为空（无游戏 attach）时第一
 * 条永假，不会误报实体。
 */
export function classifyGamePickHit(
  hitObject: THREE.Object3D,
  gameRoots: ReadonlySet<THREE.Object3D>,
  isGround: (object: THREE.Object3D) => boolean = isGroundSurface,
): GamePickClassification {
  for (let node: THREE.Object3D | null = hitObject; node; node = node.parent) {
    // 命中 run 实体：父链上找到「游戏根的直接子节点」，其 name 即实体 id。
    if (node.parent && gameRoots.has(node.parent)) return { kind: "entity", entityId: node.name };
    // 地面（高度场或路面）：命中对象挂在带标记的地面 mesh 之下。
    if (isGround(node)) return { kind: "ground" };
  }
  return { kind: "obstacle" };
}

/**
 * 命中资格：命中对象必须是 mesh 类（isMesh：Mesh/SkinnedMesh/InstancedMesh），且
 * 它与到场景根的全部祖先都可见。Raycaster 也会命中 Points/Line/Sprite（params
 * threshold 缺省 1——雨幕粒子会先于真网格中弹，点击被吞），它们不是拾取目标；
 * Raycaster 又不跳过不可见对象，隐藏分支也可能赢下最近命中——两道都在这里补查。
 */
export function isGamePickHitEligible(object: THREE.Object3D, scene: THREE.Object3D): boolean {
  const mesh = object as THREE.Mesh;
  if (!mesh.isMesh) return false;
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if (!node.visible) return false;
    if (node === scene) return true;
  }
  return true;
}
