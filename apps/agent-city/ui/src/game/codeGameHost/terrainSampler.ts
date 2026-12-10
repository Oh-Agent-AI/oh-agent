/** 米制地形采样器：公开世界面是米，引擎 `layout.terrain` 是布局单位（1 单位 = 2 米）。
 *
 * RUN-02 SPEC F-44 / C-11：`terrainSample` 是公开世界面里唯一的单位泄露——宿主此前把
 * `layout.terrain.height(x, z)` 原样返回（布局单位），而同一次快照的 objects / anchors /
 * volumes / routes 都经 `toMeters`。本模块是宿主侧**唯一**的换算点：入参米、返回米。
 *
 * 比例只取自比例尺单源（`engine/worldScale` → `@oh-agent/city-sdk/scale`），
 * 禁止在此硬编码 2 或 0.5（SPEC C-3）。
 */
import { m, toMeters } from "../../engine/worldScale";

/** 引擎侧地形面（布局单位）。 */
export type LayoutTerrainSurface = Readonly<{
  height(x: number, z: number): number;
  buildable(x: number, z: number): boolean;
}>;

/** `createSnapshotWorldAPIV2` 的 `terrain` 选项返回值（米）。 */
export type MetreTerrainSample = Readonly<{
  height: number;
  normal: readonly [number, number, number];
  walkable: boolean;
}>;

/** 构造 `createSnapshotWorldAPIV2` 的 `terrain` 选项：入参米、返回米。 */
export function createMetreTerrainSampler(
  terrain: LayoutTerrainSurface,
): (xMeters: number, zMeters: number) => MetreTerrainSample {
  return (xMeters, zMeters) => {
    const x = m(xMeters);
    const z = m(zMeters);
    return Object.freeze({
      height: toMeters(terrain.height(x, z)),
      normal: [0, 1, 0] as const,
      walkable: terrain.buildable(x, z),
    });
  };
}
