/**
 * RUN-04 W4-A(D4-03 候选 C):宿主侧的战场候选派生。
 *
 * City 的选址管线(citySite:anchorsFromCity → siteFightShapesAsync)依赖引擎
 * 私有的地块/道路/地形数据,只在本 Runner 里可用;游戏包(miami-mecha)按
 * 依赖边界不得 import apps/*(I4-09)。所以由宿主在这里把「这块区域能不能当
 * 战场」做掉,派生成战场候选注入给游戏;游戏(mecha-run 入口)只做选择。
 *
 * 派生对象是 startCodeGameRunV2 冻结进快照的那一份 layout(H3/I4-08:派生与
 * 冻结同源,宿主再把候选批次与快照头身份绑定后交给 SDK 核验),不再是派生时
 * 再读一次 engine.currentLayout。
 */
import type { BattleSiteCandidateV1 } from "@oh-agent/city-game-sdk";
import type { CityEngine } from "../engine/CityEngine";
import type { RoadEdge } from "../engine/cityLayout";
import { anchorsFromCity, siteFightShapesAsync, type CityMechaSite, type CitySiteTerrain, type FightShape } from "../game/mecha/citySite";

const SHAPES: readonly FightShape[] = ["flat", "shore", "ridge", "alley"];
const MAX_CANDIDATES = 5;

/**
 * 宿主侧选址需要的最小布局投影(结构化类型):真实 CityLayout 与合成测试
 * 布局都满足——选址管线只读这里列出的字段。
 */
export type MechaBattleSiteLayoutV1 = {
  terrain: CitySiteTerrain;
  districts: Array<{
    slots: Map<string, { x: number; z: number; width: number; depth: number; yaw?: number }>;
    grounds: Map<string, number>;
  }>;
  contextBuildings: Array<{ id: string; x: number; z: number; y: number; yaw?: number; width: number; depth: number; height: number }>;
  roadEdges: readonly RoadEdge[];
};

export async function deriveMechaBattleSites(
  engine: Pick<CityEngine, "currentModel">,
  frozen: Readonly<{ layout: MechaBattleSiteLayoutV1 }>,
): Promise<BattleSiteCandidateV1[]> {
  const layout = frozen.layout;
  const model = engine.currentModel;
  if (!model) return [];
  // 第三参必须是布局的**真实地面车行道**(CityLayout.roadEdges):publish 时用
  // 它把窗口内落在地面道路上的格子涂成 road——巷战候选靠它数峡谷里的路面格
  // (ALLEY_ROAD_MIN),桥/高架有自己的净空规则、由 roadClearance 自行排除。
  // 旧实现把 {} 错当成 roads 形参、options 落空,siteFightShapesAsync 一跑就在
  // options.signal 上 TypeError,候选因此永远是空表(被吞成「没有战场」)。
  const shapes = await siteFightShapesAsync(layout.terrain, anchorsFromCity(layout, model), layout.roadEdges);
  const candidates: BattleSiteCandidateV1[] = [];
  for (const kind of SHAPES) {
    const site: CityMechaSite | null = shapes[kind];
    if (!site) continue;
    candidates.push({
      id: `battle-site:${kind}`,
      kind,
      // CityMechaSite 是纯数据(数字/数组/字符串),可安全作为不透明 JSON 注入;
      // 形状校验与玩法解释留在游戏包内(I4-03)。
      payload: site as unknown as Record<string, unknown>,
    });
    if (candidates.length >= MAX_CANDIDATES) break;
  }
  return candidates;
}
