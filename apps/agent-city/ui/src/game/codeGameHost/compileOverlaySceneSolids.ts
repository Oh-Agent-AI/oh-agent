/**
 * Scene Overlay 的**显式 collider** → 正式 Run 的冻结碰撞实体集（RUN-02 SPEC
 * §6.1.1 C-5 / C-12；裁定 D-15）。
 *
 * 四条纪律（本模块的全部职责）：
 *
 *  - **只认显式 collider**：Scene V2 的 `kind:"model"` 对象**绝不派生碰撞体**——SDK 合同
 *    「Visual models never become colliders implicitly」
 *    （`packages/agent-vitals-city-sdk/src/types.ts:170`），D-15 已裁定。
 *    同理**不能**用 `collectSceneSolids`：它按**名字白名单**过滤（`engine/surface/sceneSolids.ts:11-16`），
 *    Overlay 组名 `world-scene-candidate` 不命中 → 直接复用会采出**空数组**（同文件 `:40`）。
 *  - **米 → 布局单位**：位置与尺寸经 `m()` 换算（`engine/worldScale` → `@oh-agent/city-sdk/scale`，
 *    比例的唯一来源，禁止硬编码 2）；rotation 原样、scale 乘尺寸；半轴用 `halfAxes` **直接表达**
 *    （不绕角点往返，避免薄盒精度损失——`city-game-sdk/surface/collisionIndex.ts:116-124, :363-366`）。
 *    与 `compileCreatorSceneColliders`（`game/activity/creatorSceneColliders.ts:16-33`）**同式**。
 *  - **只编译、不改几何**：输出的 `SolidInput` 是索引空间的普通盒体，交给
 *    `runPhysics.compileRunPhysics` 并入 **sceneSolids 代理通道**（C-12），绝不进结构通道。
 *  - **非法即 fail-closed**：collider 数据非法时**不静默丢弃**（丢掉等于让物理面装作
 *    「没有障碍」），而是交出一份让 `physics` 面**显式不可用**的实体集（C-7 / I-3）。
 */
import * as THREE from "three";
import type { SceneBoxColliderObjectV1, SceneDraftV2 } from "@oh-agent/city-sdk";
import { m } from "../../engine/worldScale";
import type { SolidInput } from "../../engine/surface/collisionIndex";

/** Overlay 实体的 role：与城市族 role 分开，碰撞面按 role 统计时一眼可辨。 */
export const OVERLAY_COLLIDER_ROLE = "overlay-collider";

/**
 * 编译结果。
 *
 * `ready`：`solids` 是**索引空间**（布局单位）的盒体；`colliderCount` 是被采用的
 * 显式 collider 数量（模型对象不计入）。
 * `invalid`：collider 数据非法——调用方必须让 `physics` 面显式不可用，绝不当作「无障碍」。
 */
export type OverlaySceneSolidsResult =
  | Readonly<{ status: "ready"; solids: readonly SolidInput[]; colliderCount: number }>
  | Readonly<{ status: "invalid"; reason: string }>;

/**
 * 让 `physics` 面**显式不可用**的载体。
 *
 * `runPhysics.prepareExtraSolids` 对**空白 id** 的额外 solid 返回 `invalid-overlay-solid-id`，
 * `compileRunPhysics` 因此把整个实体集标成 `unavailable`（公开 reason `invalid-input`），
 * SDK 的米制适配层对每次查询回答 `unresolved`——绝不退化成「没有障碍」（C-7 / I-3）。
 *
 * 为什么不直接丢弃非法 collider：丢掉它等于让玩家的造物凭空消失，物理面却还显示
 * 「可判定」。宁可整面不可用（游戏读到 `unresolved` 后必须保守失败），也不能装作没事。
 */
export const OVERLAY_INVALID_SOLID: SolidInput = Object.freeze({
  id: "",
  role: OVERLAY_COLLIDER_ROLE,
  kind: "box",
  center: Object.freeze({ x: 0, y: 0, z: 0 }),
  halfAxes: Object.freeze([
    Object.freeze({ x: 0, y: 0, z: 0 }),
    Object.freeze({ x: 0, y: 0, z: 0 }),
    Object.freeze({ x: 0, y: 0, z: 0 }),
  ]) as unknown as readonly [
    Readonly<{ x: number; y: number; z: number }>,
    Readonly<{ x: number; y: number; z: number }>,
    Readonly<{ x: number; y: number; z: number }>,
  ],
});

/**
 * 编译一份 Scene V2 里的**显式 collider** 成索引空间的 `SolidInput[]`。
 *
 * id 用对象自身的 id（`runPhysics` 会统一加 `overlay-collider:` 前缀，见
 * `runPhysics.ts:RUN_PHYSICS_EXTRA_SOLID_ID_PREFIX`）。
 */
export function compileOverlaySceneSolids(definition: SceneDraftV2): OverlaySceneSolidsResult {
  const objects = Array.isArray(definition?.objects)
    ? definition.objects.filter((object): object is SceneBoxColliderObjectV1 => object?.kind === "collider")
    : null;
  if (!objects) return Object.freeze({ status: "invalid", reason: "overlay-scene-invalid" });
  const solids: SolidInput[] = [];
  for (const object of objects) {
    const { positionMeters, rotationRadians, scale } = object.transform;
    const { x, y, z } = object.sizeMeters;
    // 数值域与形状域都要站得住：非有限值、零/负尺寸、零/负缩放都做不出有效盒体
    // （索引会拒收零体积盒体——见 collisionIndex 的 volume 判定）。
    if (![positionMeters.x, positionMeters.y, positionMeters.z,
      rotationRadians.x, rotationRadians.y, rotationRadians.z,
      scale.x, scale.y, scale.z, x, y, z].every(Number.isFinite)
      || [scale.x, scale.y, scale.z, x, y, z].some(value => value <= 0)) {
      return Object.freeze({ status: "invalid", reason: "overlay-collider-invalid" });
    }
    const rotation = new THREE.Euler(rotationRadians.x, rotationRadians.y, rotationRadians.z, "XYZ");
    const axis = (direction: THREE.Vector3, extent: number): Readonly<{ x: number; y: number; z: number }> => {
      const value = direction.applyEuler(rotation).multiplyScalar(m(extent));
      return Object.freeze({ x: value.x, y: value.y, z: value.z });
    };
    solids.push(Object.freeze({
      id: object.id,
      role: OVERLAY_COLLIDER_ROLE,
      kind: "box",
      center: Object.freeze({ x: m(positionMeters.x), y: m(positionMeters.y), z: m(positionMeters.z) }),
      halfAxes: Object.freeze([
        axis(new THREE.Vector3(1, 0, 0), x * scale.x / 2),
        axis(new THREE.Vector3(0, 1, 0), y * scale.y / 2),
        axis(new THREE.Vector3(0, 0, 1), z * scale.z / 2),
      ]) as unknown as readonly [
        Readonly<{ x: number; y: number; z: number }>,
        Readonly<{ x: number; y: number; z: number }>,
        Readonly<{ x: number; y: number; z: number }>,
      ],
    }));
  }
  return Object.freeze({ status: "ready", solids: Object.freeze(solids), colliderCount: solids.length });
}

/**
 * 编译结果 → 交给 `startCodeGameRunV2` 的 `physicsSolids`。
 *
 * `ready` → 编译出的盒体（没有 collider 时是空数组：**不制造任何额外实体**，城市实体集
 * 原样生效）。`invalid` → 载体 `OVERLAY_INVALID_SOLID`，让 `physics` 面显式不可用。
 */
export function overlayPhysicsSolids(result: OverlaySceneSolidsResult): readonly SolidInput[] {
  return result.status === "ready" ? result.solids : Object.freeze([OVERLAY_INVALID_SOLID]);
}

/**
 * Overlay candidate 的**内容身份**：`sceneDigest` 是场景内容的摘要
 * （`runnerFrozenWorld.ts:88-91` 把它绑在 candidate 上）。
 */
export type OverlayCandidateIdentityV1 = Readonly<{ sceneDigest: string }>;

/**
 * 运行期 overlay 变更守卫（C-14）。
 *
 * 碰撞实体集与屏幕上的 overlay 是**同一份冻结定义**的两个投影：overlay 由 W05 层渲染
 * candidate 的 `definition`，实体集由 `compileOverlaySceneSolids` 编译**同一个**
 * `definition`。两者要分叉只有一种可能——运行期换了另一份 candidate（换了内容摘要）。
 *
 * 守卫因此只判一件事：**candidate 的内容身份是否还是编译实体集时的那一个**。
 * 不是 → 实体集已过期 → 调用方必须 fail-closed（`physics` 显式不可用 / 停 Run），
 * 绝不静默使用过期实体集。
 *
 * 同一份内容（同摘要）的重复 reconcile **不算变更**：实体集与屏幕内容仍然一致。
 */
export function overlayEntitySetIsCurrent(
  compiled: OverlayCandidateIdentityV1 | null,
  current: OverlayCandidateIdentityV1 | null,
): boolean {
  if (!compiled || !current) return compiled === current;
  return compiled.sceneDigest === current.sceneDigest;
}
