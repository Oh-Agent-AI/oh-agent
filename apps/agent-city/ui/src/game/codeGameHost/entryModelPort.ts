/**
 * RUN-05 W5-C（C5-05）：入口模型端口。
 *
 * 这个口回答的是「谁提供那个 Object3D」——引擎不再自己造车/飞机/机甲的停靠造型。
 * 它**不是** `ParkedVehiclePort`（`gamePort.ts:374-381`）：那个口的语义是「游戏注入自己的
 * 停靠视觉」，机甲明确不走它；而入口模型的来源是**已安装游戏包的 GLB**，生命周期（异步、
 * 共享字节、引用计数释放）与停靠造型完全不同，塞进同一个口会让两边语义都失真。
 *
 * 形态按 C5-05 定稿：
 * - `load()` 返回「可命名、可摆位、可替换」的根（不带名字——名字由引擎的插槽提供，
 *   F5-07 的拾取契约只认插槽名字）；
 * - 失败**不返回半个模型**：取字节/解析/fit 任一不成立就抛 `entry_model_*` 错误，
 *   由调用方按注入的失败策略处置（D5-C 未裁定，理由见 `entryModelMount.ts`）；
 * - `release()` 是释放权的唯一出口（`scene.remove()` 不等于释放，C5-05 第 6 条）。
 *
 * 怪兽不走这个口：`addEncounterTarget()` 本来就接受任意 Object3D（F5-26），
 * 换模型来源不需要新端口，地面采样与 `scale = 2` 语义也不动。
 */
import type * as THREE from "three";
import { PLAYABLE_CAR_PREFIX, PLAYABLE_MECHA_NAME, PLAYABLE_PLANE_NAME } from "../../engine/render/entryModelSlot";

export type EntryModelKind = "car" | "plane" | "mecha" | "monster";

/** 需要插槽名字的那几类（怪兽由遭遇点的 `city-monster:<shape>` 契约负责）。 */
export type EntryModelSlotKind = Exclude<EntryModelKind, "monster">;

/**
 * 失败回退策略。**D5-C 尚未裁定**：本包只把策略做成注入参数，默认保占位，
 * 不在代码里把任一种写成唯一行为（追认后改默认值 + 删掉这条注释即接线，见 W5-D）。
 */
export type EntryModelFailurePolicy = "keep-placeholder" | "hide";
export const DEFAULT_ENTRY_MODEL_FAILURE_POLICY: EntryModelFailurePolicy = "keep-placeholder";

export type EntryModelLoadInput = Readonly<{
  kind: EntryModelKind;
  /** 城区对角线（世界单位）：飞机的既有配额按它换算（`flightParamsFor`）。 */
  diagonal?: number;
  /** 车：每个地标城区一台，同一份字节。 */
  districtId?: string;
  /**
   * 宿主给的目标包围盒（世界单位，最长边）。C5-05 第 2 条「目标包围盒由宿主给」：
   * 传了就以它为准；不传按 kind 的既有配额（见 `ENTRY_MODEL_FIT_TARGETS`）。
   */
  targetMaxUnits?: number;
}>;

export interface EntryModelPort {
  /** 拿一个可挂载的入口模型根；没有可用模型返回 null（不是错误）。 */
  load(input: EntryModelLoadInput): Promise<THREE.Group | null>;
  /** 释放 `load` 返回的根。共享池只在最后一个实例释放时回收几何/贴图（C5-05 第 6 条）。 */
  release(root: THREE.Group): void;
}

/** F5-07 的插槽名字（唯一耦合点）。车逐城区一台，飞机/机甲各一个。 */
export function entryModelSlotName(kind: EntryModelSlotKind, districtId?: string): string {
  if (kind === "car") {
    if (!districtId) throw new Error("entry_model_district_missing");
    return `${PLAYABLE_CAR_PREFIX}${districtId}`;
  }
  return kind === "plane" ? PLAYABLE_PLANE_NAME : PLAYABLE_MECHA_NAME;
}
