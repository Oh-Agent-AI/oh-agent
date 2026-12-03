/**
 * The pure site contract: the data the City hands a tactics match (SPEC PR-05).
 * Placement/selection (which window of the city becomes a site) stays host-side;
 * this module only declares the serializable shape the rules kernel consumes.
 * The authoritative text moved from apps/agent-city/ui/src/game/mecha/citySite.ts
 * byte-for-byte so app and package share one type source.
 */
import type { AssaultTerrainSafety, Cell, MechId, TerrainKind } from "./board";

export type CityMechaBuilding = {
  id: string;
  cells: Cell[];
  /** World centroid and roof, for the HP bar. */
  x: number;
  z: number;
  yaw: number;
  ground: number;
  height: number;
};

export type CityMechaSite = {
  originX: number;
  originZ: number;
  /** Parcel yaw. Cell +x is the building's width axis. */
  yaw: number;
  /** Board-local cell step. Twice the lot pitch, along the street and inward. */
  cellW: number;
  cellD: number;
  heights: number[][];
  /** 和水、山地同一套词。选址用它挡出生，对局用它改移动和射击。 */
  terrain: TerrainKind[][];
  buildings: CityMechaBuilding[];
  /** 选址阶段标成 blocked 的陆地格（场景楼、斜放楼、超大楼、没被认领的楼）。水与山已在 terrain 里，不重复。
   *  按 y 再 x 排序；matchFromSite 把它变成规则里的 obstacles。 */
  blocked: Cell[];
  mechs: Array<{ id: MechId; pos: Cell }>;
  boss: Cell;
  raiders: Array<{ id: string; pos: Cell }>;
  spawnSpread: number;
  assaultTerrainSafety?: AssaultTerrainSafety;
};
