/**
 * 飞行世界 port（PR-03 注入面的数据单源化）：内核（FlightSimulation/FlightCollision/
 * RaceCourse）只依赖这里的结构化形状；真实 FlightWorld 类在应用侧实现它
 * （apps/agent-city/ui/src/game/FlightWorld.ts，逐成员等值）。
 */
export type ObstacleBox = { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };

export type FlightBounds = {
  centerX: number;
  centerZ: number;
  /** 软边界：越过即提示返航。 */
  softRadius: number;
  /** 硬边界：触发安全重置。 */
  hardRadius: number;
  minY: number;
  maxY: number;
};

export type FlightWorldPortV1 = {
  readonly boxes: readonly ObstacleBox[];
  readonly bounds: FlightBounds;
  readonly islandRadius: number;
  terrainHeight(x: number, z: number): number;
  boxesInWindow(minX: number, minZ: number, maxX: number, maxZ: number): ObstacleBox[];
  isPointClear(x: number, y: number, z: number, margin: number): boolean;
};
