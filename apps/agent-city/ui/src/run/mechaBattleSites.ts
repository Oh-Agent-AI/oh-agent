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
    /** 街区身份(真实布局有;合成街区也有)。选址管线不读它,只作可读标记。 */
    id?: string;
    label?: string;
    slots: Map<string, { x: number; z: number; width: number; depth: number; yaw?: number }>;
    grounds: Map<string, number>;
  }>;
  contextBuildings: Array<{ id: string; x: number; z: number; y: number; yaw?: number; width: number; depth: number; height: number }>;
  roadEdges: readonly RoadEdge[];
};

/**
 * 派生用的「冻结城市」读面:在最小布局投影之上再带两样东西——
 *  - core:城市核心点(用来挑市中心的地块);
 *  - blocks[].parcels:街区地块(计划层产物,与会话模型无关)。
 *
 * 两者可选:合成测试布局可以只给最小投影(老路径照旧)。
 */
export type MechaBattleSiteSourceV1 = MechaBattleSiteLayoutV1 & Readonly<{
  core?: { x: number; z: number };
  blocks?: ReadonlyArray<{
    x: number;
    z: number;
    parcels?: ReadonlyArray<{ id: string; x: number; z: number; yaw: number; width: number; depth: number }>;
  }>;
}>;

/** 合成街区的 id(只作身份标记;选址管线不读它)。 */
export const FROZEN_LOT_DISTRICT_ID = "frozen-city-lots";

/**
 * 冻结建筑集合的「预算」:地块锚点上限。
 *
 * 选址管线每个锚点都是一颗种子(anchorSeeds 最多取 80 颗),窗口评估是
 * 种子 × 100 个窗口 × 2 道门 ⇒ 锚点越多越慢。CityApp 侧的锚点来自会话楼
 * (通常几十栋),所以冻结地块的预算取同一量级:够选出 3~5 栋围成的攻城阵,
 * 又不让派生把正式 Run 的启动拖成十几秒。
 */
export const FROZEN_LOT_BUDGET = 48;

type FrozenLot = { id: string; x: number; z: number; yaw: number; width: number; depth: number };

/**
 * 冻结城市的建筑集合:街区地块(blocks[].parcels)。
 *
 * 为什么是地块而不是 scene overlay:
 *  - 冻结的 scene overlay 是 Creator 的 Scene V2(creator_city_scene_overlay.rs
 *    → runnerFrozenWorld.ts:parseRunnerFrozenWorld),对象只有 model / collider /
 *    anchor 三种,官方工厂目录里只有飞机——它不带任何城市建筑;真机验收那一局
 *    (2026-12-12)的城市文档连 sceneOverlay 都没有(只有 cityId/name/profile/
 *    revision/schemaVersion/seed)。
 *  - 街区地块来自计划层(blocks[].parcels),与会话模型无关:正式 Runner 以
 *    isolatedDraft 模式从 seed + 世界 profile 重新生成布局底座
 *    (CityViewport.tsx:356 → buildIndependentCityModel),模型里没有会话楼,
 *    于是 districts(来自 model.districts)与 contextBuildings(来自 model.buildings)
 *    恒为空,而 anchorsFromCity 只认这两处 ⇒ 锚点恒 0 ⇒ 四种战场形状全 null
 *    ⇒ mecha_battle_site_missing 必现。
 *  - 地块是玩家在 Runner 视口里看得见的那套街廓(路 + 街区 + 地块),
 *    战场落在地块上就不会脱离玩家看到的城市。
 */
function frozenLots(source: MechaBattleSiteSourceV1): FrozenLot[] {
  const lots: FrozenLot[] = [];
  for (const block of source.blocks ?? []) {
    for (const parcel of block.parcels ?? []) lots.push(parcel);
  }
  if (lots.length <= FROZEN_LOT_BUDGET) return lots;
  // 超预算时取离城市核心最近的地块:市中心是玩家看得到、也想打的地方。
  // 排序键(距离平方, id)完全确定 ⇒ 同一座城每次派生同一批地块。
  const core = source.core ?? { x: 0, z: 0 };
  return lots
    .map((lot) => ({ lot, distance: (lot.x - core.x) ** 2 + (lot.z - core.z) ** 2 }))
    .sort((left, right) => left.distance - right.distance
      || (left.lot.id < right.lot.id ? -1 : left.lot.id > right.lot.id ? 1 : 0))
    .slice(0, FROZEN_LOT_BUDGET)
    .map((entry) => entry.lot);
}

/**
 * 把冻结城市投影成选址管线要的布局:模型自带街区时原样保留(老路径不变),
 * 没有街区时用冻结城市的街区地块合成一个街区。
 *
 * 没有可投影的东西(既无街区也无地块)⇒ 合成街区为空 ⇒ 锚点为 0 ⇒ 派生返回
 * 空表 ⇒ 游戏按 I4-06 显式失败(mecha_battle_site_missing)。绝不为了「能开局」
 * 凭空造楼。
 */
export function projectFrozenBattleSiteLayout(source: MechaBattleSiteSourceV1): MechaBattleSiteLayoutV1 {
  const districts = source.districts ?? [];
  const contextBuildings = source.contextBuildings ?? [];
  const roadEdges = source.roadEdges ?? [];
  if (districts.length > 0) {
    return { terrain: source.terrain, districts, contextBuildings, roadEdges };
  }
  const slots = new Map<string, { x: number; z: number; width: number; depth: number; yaw: number }>();
  const grounds = new Map<string, number>();
  for (const lot of frozenLots(source)) {
    slots.set(lot.id, { x: lot.x, z: lot.z, width: lot.width, depth: lot.depth, yaw: lot.yaw });
    grounds.set(lot.id, source.terrain.height(lot.x, lot.z));
  }
  return {
    terrain: source.terrain,
    districts: [{ id: FROZEN_LOT_DISTRICT_ID, label: FROZEN_LOT_DISTRICT_ID, slots, grounds }],
    contextBuildings,
    roadEdges,
  };
}

export async function deriveMechaBattleSites(
  engine: Pick<CityEngine, "currentModel">,
  frozen: Readonly<{ layout: MechaBattleSiteSourceV1 }>,
): Promise<BattleSiteCandidateV1[]> {
  // RUN-04.4 修复方向 ①(宿主侧投影):冻结城市先投影成选址管线要的布局——
  // 模型自带街区时原样保留;Runner 的 isolatedDraft 底座没有街区时,用冻结城市
  // 自己的街区地块合成街区。没有可投影的建筑 ⇒ 锚点为 0 ⇒ 下面返回空表
  // ⇒ 游戏显式失败(mecha_battle_site_missing),不降级、不凭空造楼。
  const layout = projectFrozenBattleSiteLayout(frozen.layout);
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
