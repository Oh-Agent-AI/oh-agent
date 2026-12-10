/** 米制地形采样器：公开世界面是米，引擎 `layout.terrain` 是布局单位（1 单位 = 2 米）。
 *
 * RUN-02 SPEC F-44 / C-11：`terrainSample` 是公开世界面里唯一的单位泄露——宿主此前把
 * `layout.terrain.height(x, z)` 原样返回（布局单位），而同一次快照的 objects / anchors /
 * volumes / routes 都经 `toMeters`。本模块是宿主侧**唯一**的换算点：入参米、返回米。
 *
 * 比例只取自比例尺单源（`engine/worldScale` → `@oh-agent/city-sdk/scale`），
 * 禁止在此硬编码 2 或 0.5（SPEC C-3）。
 *
 * 采样失败是**显式**的：坐标非法、地形面抛错或返回非有限高度，统统抛
 * `TerrainSampleError`，绝不返回一个 0 高度让调用方把「采不到」当成「真实平地」。
 * 游戏侧的 terrain probe 把异常读成 null，trial 再据此 fail-closed。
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

/** 地形采样失败的明确原因。 */
export type TerrainSampleErrorCode =
  | "terrain_coordinates_invalid"
  | "terrain_sample_failed"
  | "terrain_height_invalid";

/** 地形采样失败：调用方必须把它读成「未知」，不能读成「平地」。 */
export class TerrainSampleError extends Error {
  readonly code: TerrainSampleErrorCode;

  constructor(code: TerrainSampleErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TerrainSampleError";
    this.code = code;
  }
}

/** 构造 `createSnapshotWorldAPIV2` 的 `terrain` 选项：入参米、返回米。 */
export function createMetreTerrainSampler(
  terrain: LayoutTerrainSurface,
): (xMeters: number, zMeters: number) => MetreTerrainSample {
  return (xMeters, zMeters) => {
    if (!Number.isFinite(xMeters) || !Number.isFinite(zMeters)) {
      throw new TerrainSampleError(
        "terrain_coordinates_invalid",
        `Terrain coordinates must be finite metres, got (${xMeters}, ${zMeters}).`,
      );
    }
    const x = m(xMeters);
    const z = m(zMeters);
    let height: number;
    try {
      height = terrain.height(x, z);
    } catch (error) {
      throw new TerrainSampleError(
        "terrain_sample_failed",
        `The layout terrain surface failed to sample (${x}, ${z}).`,
        { cause: error },
      );
    }
    if (typeof height !== "number" || !Number.isFinite(height)) {
      throw new TerrainSampleError(
        "terrain_height_invalid",
        `The layout terrain surface returned a non-finite height at (${x}, ${z}).`,
      );
    }
    // 可走性是提示字段：采样失败时保守地读成「不可走」，不冒充分可行。
    let walkable = false;
    try {
      walkable = terrain.buildable(x, z) === true;
    } catch {
      walkable = false;
    }
    return Object.freeze({
      height: toMeters(height),
      normal: [0, 1, 0] as const,
      walkable,
    });
  };
}
