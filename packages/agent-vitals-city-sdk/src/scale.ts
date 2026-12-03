/**
 * 城市共享比例尺：1 世界单位 = 2 米。这里只放跨规划/渲染/宿主的通用换算，
 * 视觉放大与具体玩法尺寸政策仍归引擎，不进入中立 SDK。
 */

/** 1 世界单位对应的米数。 */
export const METERS_PER_UNIT = 2;

/** 米 → 世界单位。 */
export const m = (meters: number): number => meters / METERS_PER_UNIT;

/** 世界单位 → 米（标注、调试、测量报告用）。 */
export const toMeters = (units: number): number => units * METERS_PER_UNIT;

/** 按 1 单位 = 1 米建模的几何（老模型、外部素材）整体乘这个系数即可换算到当前比例尺。 */
export const METER_MODEL_SCALE = 1 / METERS_PER_UNIT;
