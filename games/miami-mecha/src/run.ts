/**
 * `mecha-run` 正式入口(RUN-04 W4-B,D4-03 候选 C / D4-02 = A′)。
 *
 * 战场候选由宿主注入(ctx.battle.sites(),D4-03 候选 C):宿主用 City 选址管线
 * 把「这块区域能不能当战场」做掉,入口只做选择与开局。流程(SPEC §3.2):
 * 选候选 → matchFromSite 生成对局 → spawn 代理单位(A′:manifest GLB)→
 * 战术相机(W4-P2)→ 逐回合驱动规则内核(planForDoctrine + playTurn,敌人由
 * 内置 planner 规划)→ presentationStages 驱动位置插值(MVP-7 最简形态)→
 * 胜负由规则层判定(I4-01,动画不参与)。退出时销毁全部临时实体(MVP-10)。
 *
 * 交互(RUN-04.3/W4-C 余量):点选格子与移动/攻击指令经 pick + ui.action
 * 事件接入;本入口先以「选择 doctrine + 结束回合」的最简动作面开工。
 */
import { defineGameV2 } from "@oh-agent/city-game-sdk";
import type { BattleSiteCandidateV1, GameContextV2, Vec3V1 } from "@oh-agent/city-game-sdk";
import { matchFromSite } from "./matchFromSite";
import { planForDoctrine } from "./ai";
import { playTurn } from "./rules";
import { presentationSnapshot } from "./board";
import type { ArenaPlan, Cell, MatchState, PresentationSnapshot, PresentationStages } from "./board";
import type { CityMechaSite } from "./site";

/** 城市比例:1 布局单位 = 2 米(与宿主 world/physics 面同一换算)。 */
const METRES_PER_UNIT = 2;
/** 出手后保留的插值帧数(60fps 约 0.4s):movement 落地 → 敌方结算落地。 */
const INTERPOLATION_TICKS = 24;
const BOSS_ENTITY_ID = "boss";

function isMechaSite(value: unknown): value is CityMechaSite {
  if (typeof value !== "object" || value === null) return false;
  const site = value as Record<string, unknown>;
  return typeof site.originX === "number" && typeof site.originZ === "number" && typeof site.yaw === "number"
    && typeof site.cellW === "number" && typeof site.cellD === "number"
    && Array.isArray(site.heights) && Array.isArray(site.terrain)
    && Array.isArray(site.mechs) && typeof site.boss === "object" && site.boss !== null;
}

/** 格心 → 米(公共边界单位):与 City 侧 cellWorld 同一几何,单位换到米。 */
function cellToMeters(site: CityMechaSite, cell: Cell): Vec3V1 {
  const c = Math.cos(site.yaw);
  const s = Math.sin(site.yaw);
  const lx = (cell.x + 0.5) * site.cellW;
  const lz = (cell.y + 0.5) * site.cellD;
  const height = site.heights[cell.y]?.[cell.x] ?? 0;
  return [
    (site.originX + lx * c + lz * s) * METRES_PER_UNIT,
    height * METRES_PER_UNIT,
    (site.originZ - lx * s + lz * c) * METRES_PER_UNIT,
  ];
}

/** 战术相机参数:棋盘中心 + 覆盖半径(米),宿主据此摆俯视位。 */
function tacticalView(site: CityMechaSite): { centerMeters: Vec3V1; radiusMeters: number; pitchRadians: number } {
  const centre = cellToMeters(site, { x: 4, y: 4 });
  const far = cellToMeters(site, { x: 9, y: 9 });
  const span = Math.hypot(far[0] - centre[0], far[2] - centre[2]);
  return { centerMeters: centre, radiusMeters: Math.max(span, 30), pitchRadians: 0.9 };
}

export const mechaRun = defineGameV2({
  id: "miami.mecha",
  setup(context: GameContextV2) {
    // 1) 宿主注入的战场候选(D4-03 候选 C):缺席/为空/形状不对 → 显式失败(I4-06)。
    const battle = context.battle;
    if (!battle) { context.finish("failure", "mecha_battle_site_missing"); return; }
    let candidates: readonly BattleSiteCandidateV1[];
    try {
      candidates = battle.sites();
    } catch {
      context.finish("failure", "mecha_battle_site_unavailable");
      return;
    }
    const chosen = candidates[0];
    const site = chosen && isMechaSite(chosen.payload) ? chosen.payload : null;
    if (!site) { context.finish("failure", "mecha_battle_site_invalid"); return; }

    // 2) 棋盘生成(W4-A 游戏侧):CityMechaSite → MatchState(包内唯一入口,GR-04 钉死)。
    const match: MatchState = matchFromSite(site, {
      ruleset: "mecha-v1.5",
      preset: "covers_sparse_mid",
      script: "siege",
      difficulty: "normal",
    });

    // 3) 单位实体(A′ 代理 GLB):机甲 ×N + boss + 袭扰者。
    const entities = new Map<string, string>();
    const spawnUnit = (prefab: string, unitId: string, pos: Cell): void => {
      const id = context.entities.spawn(prefab, { position: cellToMeters(site, pos) });
      entities.set(unitId, id);
    };
    for (const mech of match.mechs) spawnUnit("mecha", mech.id, mech.pos);
    spawnUnit("kaiju", BOSS_ENTITY_ID, match.boss.anchor);
    for (const raider of match.raiders) spawnUnit("kaiju", raider.id, raider.pos);

    // 4) 战术相机(W4-P2):整块棋盘入画。
    context.camera?.setTactical(tacticalView(site));

    // 5) HUD 动作(W4-P3/D4-06):动作 id 由本入口定义,宿主只限形状。
    context.ui.setActions([
      { id: "end-turn", label: "结束回合" },
      { id: "doctrine-tunnel", label: "战术:钻击" },
      { id: "doctrine-peel", label: "战术:剥离" },
    ]);
    let doctrine: "tunnel" | "peel" = "tunnel";
    let endTurnQueued = false;
    context.events.on("ui.action", (payload) => {
      if (payload.action === "end-turn") endTurnQueued = true;
      else if (payload.action === "doctrine-tunnel") doctrine = "tunnel";
      else if (payload.action === "doctrine-peel") doctrine = "peel";
    });

    // 6) 表现同步(A′ 最简):presentationStages 的移动落地 → 敌方结算落地,
    //    中间以固定 tick 数的间隔先后呈现;胜负由规则层判定,与表现无关(I4-01)。
    let stages: PresentationStages | null = null;
    let stageTicks = 0;
    const applySnapshot = (snapshot: PresentationSnapshot): void => {
      for (const unit of [...snapshot.mechs, ...snapshot.raiders]) {
        const id = entities.get(unit.id) ?? (unit.id === BOSS_ENTITY_ID ? BOSS_ENTITY_ID : undefined);
        if (id) context.entities.update(id, { position: cellToMeters(site, unit.pos) });
      }
      const boss = entities.get(BOSS_ENTITY_ID);
      if (boss) context.entities.update(boss, { position: cellToMeters(site, snapshot.boss.anchor) });
    };

    context.onFixedUpdate((_dt) => {
      if (stages) {
        stageTicks -= 1;
        if (stageTicks <= 0) {
          applySnapshot(stages.afterEnemy ?? stages.afterPlayer ?? stages.before);
          stages = null;
        }
        return;
      }
      if (match.outcome) return;
      let plan: ArenaPlan;
      if (match.phase === "player_plan") {
        // 玩家相位:等动作(结束回合)触发;doctrine 由 HUD 选择(D4-06)。
        if (!endTurnQueued) return;
        endTurnQueued = false;
        plan = planForDoctrine(match, doctrine);
      } else {
        // enemy_prepare / resolving_boss:内核自动推进(空计划,敌方相位不消费玩家指令)。
        plan = { revision: match.revision, items: [] };
      }
      const result = playTurn(match, plan);
      if (!result.ok) { context.finish("failure", `mecha_plan_fault:${result.fault.reason ?? "unknown"}`); return; }
      match = result.state;
      stages = result.presentationStages ?? null;
      stageTicks = INTERPOLATION_TICKS;
      applySnapshot(stages ? stages.afterMovement : presentationSnapshot(match));
      if (match.outcome) {
        context.finish(match.outcome === "victory" ? "success" : "failure", `mecha_${match.outcome}`);
      }
    });

    // 7) 退出清理(MVP-10):全部临时实体销毁;相机由宿主在租约释放时归还(I4-05)。
    context.onDispose(() => {
      for (const id of entities.values()) context.entities.destroy(id);
      entities.clear();
    });
  }
});
