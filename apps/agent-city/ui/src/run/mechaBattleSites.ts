/**
 * RUN-04 W4-A(D4-03 候选 C):宿主侧的战场候选派生。
 *
 * City 的选址管线(citySite:anchorsFromCity → siteFightShapesAsync)依赖引擎
 * 私有的地块/道路/地形数据,只在本 Runner 里可用;游戏包(miami-mecha)按
 * 依赖边界不得 import apps/*(I4-09)。所以由宿主在这里把「这块区域能不能当
 * 战场」做掉,派生成战场候选注入给游戏;游戏(mecha-run 入口)只做选择。
 *
 * 派生与冻结世界同源(同一次 currentLayout/terrain 采样),H3/I4-08 的世界
 * 身份绑定由此成立。
 */
import type { BattleSiteCandidateV1 } from "@oh-agent/city-game-sdk";
import type { CityEngine } from "../engine/CityEngine";
import { anchorsFromCity, siteFightShapesAsync, type CityMechaSite, type FightShape } from "../game/mecha/citySite";

const SHAPES: readonly FightShape[] = ["flat", "shore", "ridge", "alley"];
const MAX_CANDIDATES = 5;

export async function deriveMechaBattleSites(engine: CityEngine): Promise<BattleSiteCandidateV1[]> {
  const layout = engine.currentLayout;
  const model = engine.currentModel;
  if (!layout || !model) return [];
  const shapes = await siteFightShapesAsync(layout.terrain, anchorsFromCity(layout, model), {});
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
