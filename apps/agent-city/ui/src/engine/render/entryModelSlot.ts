/**
 * RUN-05 W5-C（C5-05）：引擎侧的「入口模型插槽」——占位同步建，内容异步换。
 *
 * 入口模型来自已安装游戏包的 GLB，取字节与解析都是异步的；引擎构建时序与首帧预算不能
 * 因此变成一个 await。所以契约是「占位 → 替换」：
 * - 构建期同步建一个空组：名字符合 F5-07（`city-playable-car:<districtId>` /
 *   `city-playable-plane` / `city-playable-mecha`）、位姿已定、`userData.entryModelPending = true`；
 * - 模型到了以后把内容节点的 children 收进这个组——组名与位姿不随内容变，因为拾取契约
 *   （`uiOverlays.decorAt` / `CityEngine.playableAt` / `mechaPick`）只认名字；
 * - 收完要让拾取缓存失效（`CityParts.invalidateDecorTargets`），否则新来的 mesh 不在
 *   `decorTargets` 里，模型看得见却点不着。
 *
 * 为什么是「收 children」而不是「把模型组整个塞进去」：机甲拾取逐台读 `squad.children`
 * 的包围盒；塞一个整 mesh 或一个中间组，就退化成「一只盒子管整排机坪」。收 children 让
 * N 台各自成为一个 child（间距 22 不变）——这是 C5-05 写死的形态，实测见
 * tests/code-game-entry-model-port.test.ts。
 *
 * 名字与间距是引擎与入口模型之间唯一的耦合点，所以放在这里做单一来源；
 * `render/playableVehicles.ts` 只做 re-export，既有 import 路径不变。
 */
import * as THREE from "three";

export const PLAYABLE_CAR_PREFIX = "city-playable-car:";
export const PLAYABLE_PLANE_NAME = "city-playable-plane";
export const PLAYABLE_MECHA_NAME = "city-playable-mecha";

/** 机坪上并排的玩家机甲台数与间距（世界单位）。拾取盒按 child 逐台算，间距不能小于机身宽度。 */
export const ENTRY_MODEL_MECHA_COUNT = 3;
export const ENTRY_MODEL_MECHA_SPACING = 22;

/** 占位尚未拿到模型：接线方据此决定要不要显示「加载中」或被 D5-C 的回退策略接管。 */
export const ENTRY_MODEL_PENDING_FLAG = "entryModelPending";
/** 被收进来的内容根（children 已搬走）；只作诊断/接线方取回处置权的把手。 */
export const ENTRY_MODEL_SOURCE_KEY = "entryModelSource";

export type EntryModelSlotPoseV1 = Readonly<{
  position: readonly [number, number, number];
  rotationY?: number;
}>;

export type EntryModelSlotOptionsV1 = Readonly<{
  /** 诊断用：这个插槽属于哪类入口/哪个城区。不参与拾取。 */
  kind?: "car" | "plane" | "mecha" | "monster";
  districtId?: string;
}>;

/**
 * 同步建一个空插槽。**只有这个函数产生的组带 pending 标记**；接线方在构建期调用它，
 * 而不是等模型（那是 W5-D 的事，本包只提供插座）。
 */
export function createEntryModelSlot(
  name: string, pose: EntryModelSlotPoseV1, options: EntryModelSlotOptionsV1 = {},
): THREE.Group {
  const slot = new THREE.Group();
  slot.name = name;
  slot.position.set(pose.position[0], pose.position[1], pose.position[2]);
  if (pose.rotationY !== undefined) slot.rotation.y = pose.rotationY;
  slot.userData[ENTRY_MODEL_PENDING_FLAG] = true;
  if (options.kind !== undefined) slot.userData.entryModelKind = options.kind;
  if (options.districtId !== undefined) slot.userData.entryModelDistrictId = options.districtId;
  return slot;
}

/**
 * 插槽操作器：RootOf 给出「引擎当前的组根」（`parts.group`），换城/重建时根会变，
 * 所以每次操作现取，不缓存。onChanged 负责让拾取缓存失效。
 */
export class EntryModelSlots {
  // 显式字段而不是构造函数参数属性：node 的 strip-only 类型擦除不支持参数属性
  // （测试命令用 --experimental-strip-types 跑这份代码）。
  private readonly rootOf: () => THREE.Object3D | null;
  private readonly onChanged: () => void;

  constructor(rootOf: () => THREE.Object3D | null, onChanged: () => void = () => {}) {
    this.rootOf = rootOf;
    this.onChanged = onChanged;
  }

  slot(name: string): THREE.Group | null {
    const root = this.rootOf();
    if (!root) return null;
    const found = root.getObjectByName(name);
    return found instanceof THREE.Group ? found : null;
  }

  /** 插槽还没换过内容。名字不存在时为 false（没有插槽不是 pending）。 */
  pending(name: string): boolean {
    return this.slot(name)?.userData[ENTRY_MODEL_PENDING_FLAG] === true;
  }

  /**
   * 把 content 的 children 收进插槽。返回 false 的三种情况都不抛错、不猜：
   * 没有这个插槽（接线方还没建）、插槽已经有内容（替换有内容的入口要先用原处置权释放，
   * 属接线方责任，见 C5-05 第 6 条）、content 是空的。
   */
  replace(name: string, content: THREE.Object3D): boolean {
    const slot = this.slot(name);
    if (!slot) return false;
    if (slot.children.length > 0) return false;
    if (content.children.length === 0) return false;
    const adopted = [...content.children];
    for (const child of adopted) slot.add(child);
    slot.userData[ENTRY_MODEL_PENDING_FLAG] = false;
    slot.userData[ENTRY_MODEL_SOURCE_KEY] = content;
    this.onChanged();
    return true;
  }

  /**
   * 同帧撤掉入口（失败回退的 hide 分支 / 卸载）。返回 false = 本来就没有这个插槽。
   *
   * 只摘除、不 dispose：模型资源的所有权在入口模型端口（共享池按实例引用计数兑现，
   * C5-05 第 6 条）。引擎在这里 dispose 会把还在别处复用的字节一起弄坏。
   */
  remove(name: string): boolean {
    const slot = this.slot(name);
    if (!slot) return false;
    slot.removeFromParent();
    this.onChanged();
    return true;
  }
}
