/**
 * `mecha-run` 正式入口(RUN-04.3 交互切片,D4-02 = A′ / D4-05 / D4-06)。
 *
 * 战场候选由宿主注入(ctx.battle.sites(),D4-03 候选 C)。入口状态机:
 *   choosing(多候选:HUD 一候选一动作 site:<kind>,点选后才建局)→ playing → 终局。
 *   单候选直接开局;候选缺席/为空/面不可用/形状不对 → 显式失败,绝不默认开局
 *   (I4-06)。失败码沿用既有 mecha_battle_site_missing / _unavailable / _invalid。
 *   Host 合同:setup 期是 preparing,finish 只接受 running/ready(见 index.ts
 *   预览壳注释),所以 setup 期的显式失败先记账,经唯一注册的 onStart 兑现;
 *   onStart 保持挂起直到终局——V2 Host 在 handler 返回且未 finish 时会把 run
 *   收束成 finished,正式玩法必须以挂起的 onStart 接管整个会话。
 *
 * 交互(W4-C 余量):pick 经 metersToCell(cellToMeters 的精确逆变换)落格,
 *   出界或命中的 Y 高出格面预期太多(楼体立面挡在相机与棋盘之间)→ 反馈并忽略;
 *   路面格(host 在高度场上方铺路网面)放宽一层路面厚度容差。点己方机甲 = 选中
 *   (再点同一台 = 取消),选中后点地面 = 移动、点敌人 = 攻击。指令合法性只问
 *   内核(checkDraftPlan / checkDraftAction,权威 = previewPlan 整包预检,
 *   I4-03:射程/行动点/占位不在此重算);被拒 → HUD 反馈、草稿不动、回合不消费。
 *   pick 与动作只在 player_plan 且无演出时受理(R4);演出期间输入全部忽略。
 *
 * 回合(W4-B/D4-06):end-turn 用 draftPlan 组整包。默认语义 = 每个规划相位先以
 *   planForDoctrine 预填草稿(doctrine 即默认,与 City 侧 openingDraft 同款),
 *   点选逐台覆盖;换 doctrine 整盘重填(City 侧同款);order-clear 把选中机甲
 *   撤回 doctrine 默认。提交前先过同一内核权威(拒 → 反馈,不烧回合),真正
 *   playTurn 拒绝时按 R6 保留 mecha_plan_fault:<reason>。
 *
 * 演出(MVP-7,D4-02 = A′):playTurn 的 presentationStages + log 生成有界提示
 *   队列——移动段逐 tick 插值 entities.update(MOVE_TICKS),行动/敌方段攻击者
 *   向目标突进并返回(LUNGE_TICKS);死亡在所属段末尾的 snap 里对账(销毁/补生,
 *   MVP-3 / MVP-10 / I4-10)。演出只消费内核确定性输出,不改对局、不参与胜负
 *   (I4-01);stages 缺失/残缺时退化为「突进 + 终局 snap」,tick 预算恒定,
 *   finish 必然到达(R6/T8)。胜负由规则层 outcome 决定,演出放完才 finish
 *   (码 = mecha_<outcome>)。
 *
 * 预算(R7):本配置(mecha-v1.5 / covers_sparse_mid / siege / normal)全场最多
 *   3 机甲 + boss + 2 袭扰者(ENEMY_STATS.normal.raiderCount 封顶,不开
 *   deployment 就没有 waves,无 monsterContent 就没有召唤)= 6 个单位,
 *   manifest maxEntities 8 足够;超限时 spawn 抛 game_entity_budget_exceeded →
 *   显式失败 mecha_entity_budget_exceeded,绝不静默丢弃(I4-10)。
 */
import { defineGameV2 } from "@oh-agent/city-game-sdk";
import type { BattleSiteCandidateV1, GameContextV2, GameEventMapV1, Vec3V1 } from "@oh-agent/city-game-sdk";
import { matchFromSite } from "./matchFromSite";
import { planForDoctrine } from "./ai";
import type { DoctrineId } from "./ai";
import { BOARD, MECH_IDS, enemyStatsOf, legalActions, playTurn, prepareEnemy, previewPlan } from "./rules";
import { STATS, presentationSnapshot } from "./board";
import type { Action, ArenaPlan, Cell, MatchState, MechId, PlanFault, PresentationSnapshot, PresentationStages, TurnEvent } from "./board";
import { blankDraft, checkDraftAction, checkDraftPlan, draftFromPlan, draftPlan, settledDraftBoard } from "./planning";
import type { DraftMap } from "./planning";
import type { CityMechaSite } from "./site";

/** 城市比例:1 布局单位 = 2 米(与宿主 world/physics 面同一换算)。 */
const METRES_PER_UNIT = 2;
/** 演出 tick 预算(60fps):移动/重定位插值 12 tick,突进 10 tick(去 5 回 5)。 */
const MOVE_TICKS = 12;
const LUNGE_TICKS = 10;
/** 突进幅度:朝目标冲 40% 再回位,不真的贴脸。 */
const LUNGE_FRACTION = 0.4;
/** 单回合演出突进上限(硬预算):3 台行动 + 大怪/袭扰者结算,16 已超配。 */
const MAX_LUNGES = 16;
const BOSS_UNIT_ID = "boss";
/** 候选动作表受 host 的 8 动作上限;多候选超限无法一一呈现 → 显式失败,不截断。 */
const MAX_SITE_ACTIONS = 8;
/** host 的动作 id 上限(site:<kind> 得落进 1..64)。 */
const MAX_ACTION_ID_LENGTH = 64;
/** 宿主派生的已知战场形状(候选 kind)的玩家可见名称;未知 kind 原样显示。 */
const SITE_KIND_LABELS: Readonly<Record<string, string>> = {
  flat: "战场:平地",
  shore: "战场:岸边",
  ridge: "战场:山脊",
  alley: "战场:巷道",
};
/** 地面拾取高度闸的网格离散化余量(米):地形网格在格间线性插值,命中点
 *  可以比高度场样本高一点;薄面覆盖(路缘、标线)也吸收在这里。 */
const MESH_MARGIN_METRES = 1;
/** 路面格附加余量(米):host 在高度场上方铺一层路网面,先于地形被命中,
 *  worldPosition[1] 因此比高度场样本略高(R1 附加项)。 */
const ROAD_SURFACE_MARGIN_METRES = 1.5;

/** 本入口的固定对局配置(W4-B 切片口径):v1.5 + 稀疏掩体 + 围城 + 普通难度。 */
const MATCH_CONFIG = {
  ruleset: "mecha-v1.5",
  preset: "covers_sparse_mid",
  script: "siege",
  difficulty: "normal",
} as const;

/** HUD 动作(D4-06:id 由本入口定义,宿主只限形状/数量/长度)。 */
const GAME_ACTIONS = [
  { id: "end-turn", label: "结束回合" },
  { id: "doctrine-tunnel", label: "战术:钻击" },
  { id: "doctrine-peel", label: "战术:剥离" },
  { id: "order-clear", label: "撤回改派" },
  { id: "deselect", label: "取消选中" },
] as const;

/** 攻击动作的优先序:基础攻击优先,技能(冲锋/贯穿)只在别无选择时用。 */
const ATTACK_PREFERENCE: Action["kind"][] = ["melee", "shoot", "charge", "pierce"];

/** 演出提示:插值(单位从 A 格到 B 格)/突进(向目标冲再回)/落定(应用快照并对账实体)。 */
export type PresentationCue =
  | { kind: "interp"; ticks: number; moves: Array<{ id: string; from: Vec3V1; to: Vec3V1 }> }
  | { kind: "lunge"; ticks: number; id: string; base: Vec3V1; delta: Vec3V1 }
  | { kind: "snap"; snapshot: PresentationSnapshot };

function isMechaSite(value: unknown): value is CityMechaSite {
  if (typeof value !== "object" || value === null) return false;
  const site = value as Record<string, unknown>;
  return typeof site.originX === "number" && typeof site.originZ === "number" && typeof site.yaw === "number"
    && typeof site.cellW === "number" && typeof site.cellD === "number"
    && Array.isArray(site.heights) && Array.isArray(site.terrain)
    && Array.isArray(site.mechs) && typeof site.boss === "object" && site.boss !== null;
}

/** 格心 → 米(公共边界单位):与 City 侧 cellWorld 同一几何,单位换到米。 */
export function cellToMeters(site: CityMechaSite, cell: Cell): Vec3V1 {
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

/** 米 → 格(R1,W4-C 余量):cellToMeters 的精确逆变换。XZ 反旋回局部坐标,
 *  除格宽取整;出界 → null(pick 在棋盘外直接忽略)。 */
export function metersToCell(site: CityMechaSite, at: Vec3V1): Cell | null {
  const c = Math.cos(site.yaw);
  const s = Math.sin(site.yaw);
  const ux = at[0] / METRES_PER_UNIT - site.originX;
  const uz = at[2] / METRES_PER_UNIT - site.originZ;
  const lx = ux * c - uz * s;
  const lz = ux * s + uz * c;
  const x = Math.floor(lx / site.cellW);
  const y = Math.floor(lz / site.cellD);
  if (x < 0 || y < 0 || x >= BOARD || y >= BOARD) return null;
  return { x, y };
}

/** 相邻格高差的最大步(米):高度闸容差从站点数据推导,斜坡下方点击不误伤。 */
export function maxNeighbourStepMetres(site: CityMechaSite): number {
  let step = 0;
  for (let y = 0; y < site.heights.length; y += 1) {
    const row = site.heights[y] ?? [];
    for (let x = 0; x < row.length; x += 1) {
      const h = row[x];
      if (typeof h !== "number") continue;
      for (const other of [row[x + 1], site.heights[y + 1]?.[x]]) {
        if (typeof other === "number") step = Math.max(step, Math.abs(other - h));
      }
    }
  }
  return step * METRES_PER_UNIT;
}

/** 这一格的地面拾取容差(米):基础 = 最大邻格高差 + 网格余量;路面格再加
 *  路网面厚度。立面命中(高出容差以上)会被拒,略低于预期是离散化,放行。 */
export function pickHeightToleranceMetres(site: CityMechaSite, cell: Cell): number {
  const base = maxNeighbourStepMetres(site) + MESH_MARGIN_METRES;
  const road = site.terrain[cell.y]?.[cell.x] === "road" ? ROAD_SURFACE_MARGIN_METRES : 0;
  return base + road;
}

/** 战术相机参数:棋盘中心 + 覆盖半径(米),宿主据此摆俯视位。 */
function tacticalView(site: CityMechaSite): { centerMeters: Vec3V1; radiusMeters: number; pitchRadians: number } {
  const centre = cellToMeters(site, { x: 4, y: 4 });
  const far = cellToMeters(site, { x: 9, y: 9 });
  const span = Math.hypot(far[0] - centre[0], far[2] - centre[2]);
  return { centerMeters: centre, radiusMeters: Math.max(span, 30), pitchRadians: 0.9 };
}

const lerpVec = (a: Vec3V1, b: Vec3V1, t: number): Vec3V1 =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const addVec = (a: Vec3V1, d: Vec3V1): Vec3V1 => [a[0] + d[0], a[1] + d[1], a[2] + d[2]];
const scaleVec = (a: Vec3V1, k: number): Vec3V1 => [a[0] * k, a[1] * k, a[2] * k];
const subVec = (a: Vec3V1, b: Vec3V1): Vec3V1 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** 快照里某单位的格位与存活;缺席或已死 → null。 */
function unitCell(snapshot: PresentationSnapshot, id: string): Cell | null {
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const mech = snapshot.mechs?.find((m) => m.id === id);
  if (mech) return mech.hp > 0 ? { ...mech.pos } : null;
  const raider = snapshot.raiders?.find((r) => r.id === id);
  if (raider) return raider.hp > 0 ? { ...raider.pos } : null;
  if (id === BOSS_UNIT_ID) return snapshot.boss && snapshot.boss.hp > 0 ? { ...snapshot.boss.anchor } : null;
  return null;
}

/** 两份快照间「位置变了且活着」的单位(演出插值只动这些,零位移不进队)。 */
function movedUnits(site: CityMechaSite, from: PresentationSnapshot, to: PresentationSnapshot): Array<{ id: string; from: Vec3V1; to: Vec3V1 }> {
  const moves: Array<{ id: string; from: Vec3V1; to: Vec3V1 }> = [];
  const push = (id: string): void => {
    const a = unitCell(from, id);
    const b = unitCell(to, id);
    if (!a || !b || (a.x === b.x && a.y === b.y)) return;
    moves.push({ id, from: cellToMeters(site, a), to: cellToMeters(site, b) });
  };
  for (const mech of from.mechs ?? []) push(mech.id);
  push(BOSS_UNIT_ID);
  for (const raider of from.raiders ?? []) push(raider.id);
  return moves;
}

/** 攻击事件/敌方结算的突进目标格:目标单位所在格,敌方事件取预告格质心。 */
function centroidCell(cells: readonly Cell[]): Cell {
  const total = cells.reduce((acc, c) => ({ x: acc.x + c.x, y: acc.y + c.y }), { x: 0, y: 0 });
  return { x: Math.round(total.x / cells.length), y: Math.round(total.y / cells.length) };
}

/** 一回合的有界演出队列(R5/R6):stages 在 → 分段插值/突进/落定;
 *  stages 缺失(终局回合常见)→ 突进 + 终局 snap,tick 预算仍然恒定(T8)。 */
export function turnPresentationCues(
  site: CityMechaSite,
  stages: PresentationStages | null,
  log: readonly TurnEvent[],
  final: PresentationSnapshot,
): PresentationCue[] {
  const list: PresentationCue[] = [];
  const pushActLunges = (snapshot: PresentationSnapshot): void => {
    for (const event of log) {
      if (list.length >= MAX_LUNGES) return;
      if (event.type !== "act" || event.action === "skip" || !event.target) continue;
      const base = unitCell(snapshot, event.mechId);
      const goal = unitCell(snapshot, event.target);
      if (!base || !goal) continue;
      list.push({ kind: "lunge", ticks: LUNGE_TICKS, id: event.mechId, base: cellToMeters(site, base), delta: scaleVec(subVec(cellToMeters(site, goal), cellToMeters(site, base)), LUNGE_FRACTION) });
    }
  };
  const pushEnemyLunges = (snapshot: PresentationSnapshot): void => {
    for (const event of log) {
      if (list.length >= MAX_LUNGES) return;
      if (event.type !== "enemy" || event.cells.length === 0) continue;
      const base = unitCell(snapshot, event.actor);
      if (!base) continue;
      const goal = centroidCell(event.cells);
      list.push({ kind: "lunge", ticks: LUNGE_TICKS, id: event.actor, base: cellToMeters(site, base), delta: scaleVec(subVec(cellToMeters(site, goal), cellToMeters(site, base)), LUNGE_FRACTION) });
    }
  };
  if (stages) {
    list.push({ kind: "interp", ticks: MOVE_TICKS, moves: movedUnits(site, stages.before, stages.afterMovement) });
    list.push({ kind: "snap", snapshot: stages.afterMovement });
    pushActLunges(stages.afterMovement);
    list.push({ kind: "snap", snapshot: stages.afterPlayer });
    pushEnemyLunges(stages.afterPlayer);
    list.push({ kind: "interp", ticks: MOVE_TICKS, moves: movedUnits(site, stages.afterPlayer, stages.afterEnemy) });
    list.push({ kind: "snap", snapshot: stages.afterEnemy });
    list.push({ kind: "interp", ticks: MOVE_TICKS, moves: movedUnits(site, stages.afterEnemy, stages.afterPrepare) });
    list.push({ kind: "snap", snapshot: stages.afterPrepare });
  } else {
    pushActLunges(final);
    pushEnemyLunges(final);
    list.push({ kind: "snap", snapshot: final });
  }
  return list;
}

export const mechaRun = defineGameV2({
  id: "miami.mecha",
  setup(context: GameContextV2) {
    // ── 失败转发(RUN-04.3 宿主合同):setup 期 status = preparing,finish 只
    //    接受 running/ready。早失败先记账,onStart(running 之后)兑现。
    let started = false;
    let deferredFailure: string | null = null;
    let releaseRun: (() => void) | null = null;
    const runEnded = new Promise<void>((resolve) => { releaseRun = resolve; });
    context.onStart(async () => {
      started = true;
      if (deferredFailure !== null) {
        const reason = deferredFailure;
        deferredFailure = null;
        context.finish("failure", reason);
        return;
      }
      // 正式玩法:挂起的 onStart 接管整个会话;finish/abort 任一发生即放行。
      context.signal.addEventListener("abort", () => releaseRun?.());
      await runEnded;
    });

    let finished = false;
    const finishOnce = (outcome: "success" | "failure", reason: string): void => {
      if (finished) return;
      finished = true;
      if (!started) {
        // 还在 preparing:记账,由 onStart 兑现(T10)。
        deferredFailure ??= reason;
        return;
      }
      context.finish(outcome, reason);
      releaseRun?.();
    };

    // ── 候选面(D4-03 候选 C):缺席/不可用/为空 → 显式失败(I4-06)。
    const battle = context.battle;
    if (!battle) { finishOnce("failure", "mecha_battle_site_missing"); return; }
    let candidates: readonly BattleSiteCandidateV1[];
    try {
      candidates = battle.sites();
    } catch {
      finishOnce("failure", "mecha_battle_site_unavailable");
      return;
    }
    if (!Array.isArray(candidates) || candidates.length === 0) {
      finishOnce("failure", "mecha_battle_site_unavailable");
      return;
    }
    if (candidates.length > MAX_SITE_ACTIONS) {
      // 动作表上限装不下所有候选:显式失败,绝不静默截断(I4-06)。
      finishOnce("failure", "mecha_battle_site_unavailable");
      return;
    }
    // 动作 id = site:<kind>;kind 重复时加 #序号 保证动作与候选一一对应(MVP-1)。
    // 标签给玩家看:宿主的已知形状用中文,未知 kind 原样显示。
    const siteActions: Array<{ id: string; label: string }> = [];
    const candidateByAction = new Map<string, BattleSiteCandidateV1>();
    const kindSeen = new Map<string, number>();
    for (const candidate of candidates) {
      const kind = typeof candidate?.kind === "string" && candidate.kind.length > 0 ? candidate.kind : null;
      if (kind === null) { finishOnce("failure", "mecha_battle_site_invalid"); return; }
      const nth = (kindSeen.get(kind) ?? 0) + 1;
      kindSeen.set(kind, nth);
      const id = nth === 1 ? `site:${kind}` : `site:${kind}#${nth}`;
      if (id.length > MAX_ACTION_ID_LENGTH) { finishOnce("failure", "mecha_battle_site_invalid"); return; }
      siteActions.push({ id, label: SITE_KIND_LABELS[kind] ?? kind });
      candidateByAction.set(id, candidate);
    }

    // ── 对局容器(choosing 期全空;openMatch 后就位)。
    let match: MatchState | null = null;
    let site: CityMechaSite | null = null;
    let doctrine: DoctrineId = "tunnel";
    let drafts: DraftMap | null = null;
    let selected: MechId | null = null;
    let presentationActive = false;
    let endTurnQueued = false;
    let feedback = "";
    /** unitId → host 实体 id(反向表供 pick 命中实体时反查,I4-10 一单位一实体)。 */
    const unitEntity = new Map<string, string>();
    const entityUnit = new Map<string, string>();
    /** 演出队列与当前提示(有界,固定 tick 预算,R6)。 */
    let cues: PresentationCue[] = [];
    let cue: PresentationCue | null = null;
    let cueTick = 0;

    const isPlayerMech = (unitId: string): unitId is MechId =>
      (MECH_IDS as string[]).includes(unitId) && (match?.mechs.some((m) => m.id === unitId && m.hp > 0) ?? false);
    const prefabOf = (unitId: string): string => ((MECH_IDS as string[]).includes(unitId) ? "mecha" : "kaiju");
    const isBudgetError = (error: unknown): boolean => {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === "string") return code === "game_entity_budget_exceeded";
      return String((error as { message?: unknown } | null)?.message ?? error).includes("game_entity_budget_exceeded");
    };
    const describeFault = (fault: PlanFault): string => fault.reason || fault.code;
    const describeAction = (action: Action): string => ("target" in action && action.target ? `${action.kind} ${action.target}` : action.kind);

    const setFeedback = (text: string): void => {
      feedback = text;
      updateHud();
    };

    // ── 实体生命周期(R7/MVP-3/MVP-10):spawn 过预算闸,超限显式失败。
    function spawnUnit(unitId: string, pos: Cell): boolean {
      if (!site) return false;
      if (unitEntity.has(unitId)) return true;
      let id: string;
      try {
        id = context.entities.spawn(prefabOf(unitId), { position: cellToMeters(site, pos) });
      } catch (error) {
        if (isBudgetError(error)) {
          finishOnce("failure", "mecha_entity_budget_exceeded");
          return false;
        }
        throw error;
      }
      unitEntity.set(unitId, id);
      entityUnit.set(id, unitId);
      return true;
    }

    function destroyUnit(unitId: string): void {
      const id = unitEntity.get(unitId);
      if (id === undefined) return;
      unitEntity.delete(unitId);
      entityUnit.delete(id);
      context.entities.destroy(id);
    }

    /** 快照 → 实体对账:活单位补生/就位,死亡(或消失)销毁实体。 */
    function reconcileSnapshot(snapshot: PresentationSnapshot): void {
      if (!site || typeof snapshot !== "object" || snapshot === null) return;
      const seen = new Set<string>();
      for (const unit of snapshot.mechs ?? []) {
        if (unit.hp <= 0 || !spawnUnit(unit.id, unit.pos)) continue;
        seen.add(unit.id);
        context.entities.update(unitEntity.get(unit.id)!, { position: cellToMeters(site, unit.pos) });
      }
      if (snapshot.boss && snapshot.boss.hp > 0 && spawnUnit(BOSS_UNIT_ID, snapshot.boss.anchor)) {
        seen.add(BOSS_UNIT_ID);
        context.entities.update(unitEntity.get(BOSS_UNIT_ID)!, { position: cellToMeters(site, snapshot.boss.anchor) });
      }
      for (const raider of snapshot.raiders ?? []) {
        if (raider.hp <= 0 || !spawnUnit(raider.id, raider.pos)) continue;
        seen.add(raider.id);
        context.entities.update(unitEntity.get(raider.id)!, { position: cellToMeters(site, raider.pos) });
      }
      for (const unitId of [...unitEntity.keys()]) {
        if (!seen.has(unitId)) destroyUnit(unitId);
      }
    }

    // ── HUD(R8/W4-F 切片):状态变化时整片更新,不逐 tick 刷。
    function updateHud(): void {
      if (!match || !site) {
        context.ui.setHud({ phase: "choosing_site", doctrine, selected: "", units: [], orders: [], feedback });
        return;
      }
      const enemies = enemyStatsOf(match);
      const units = [
        ...match.mechs.map((m) => ({ id: m.id, hp: m.hp, max: STATS[m.id].maxHp, side: "player" as const })),
        ...(match.boss.hp > 0 ? [{ id: BOSS_UNIT_ID, hp: match.boss.hp, max: enemies.bossHp, side: "enemy" as const }] : []),
        ...match.raiders.filter((r) => r.hp > 0)
          .map((r) => ({ id: r.id, hp: r.hp, max: enemies.raiderHp, side: "enemy" as const })),
      ];
      const orders = match.mechs.filter((m) => m.hp > 0).map((m) => {
        const draft = drafts?.[m.id];
        return {
          id: m.id,
          move: draft?.moveTo ? `${draft.moveTo.x},${draft.moveTo.y}` : null,
          action: draft ? describeAction(draft.action) : "skip",
        };
      });
      context.ui.setHud({
        phase: presentationActive ? `${match.phase}:presentation` : match.phase,
        turn: match.turn,
        doctrine,
        selected: selected ?? "",
        units,
        orders,
        feedback,
      });
    }

    /** 规划相位开局:doctrine 即默认(整包预填),点选逐台覆盖(City 侧同款)。 */
    function prefillDrafts(): void {
      if (!match || match.phase !== "player_plan" || match.outcome) {
        drafts = null;
        selected = null;
        return;
      }
      selected = null; // 相位切换后选中失效,重开规划。
      try {
        drafts = draftFromPlan(match, planForDoctrine(match, doctrine));
      } catch {
        // doctrine 默认算不出来(内核不可评估):显式反馈,等手动指令,不装哑默认。
        drafts = blankDraft(match);
        feedback = "doctrine 默认不可用,等待手动指令";
      }
    }

    const planAuthority = (state: MatchState) => (plan: ArenaPlan) => previewPlan(state, plan);

    /** 草稿整包经内核权威预检;拒 → 返回故障文本,草稿不动(I4-03)。 */
    function checkTentative(state: MatchState, tentative: DraftMap): string | null {
      const plan = draftPlan(state, tentative, "explicit");
      const check = checkDraftPlan(plan, planAuthority(state));
      if (check.status === "ok") return null;
      return check.status === "rejected" ? describeFault(check.fault) : "unavailable";
    }

    function applyMoveOrder(mechId: MechId, cell: Cell): void {
      if (!match || !drafts) return;
      const tentative = { ...drafts, [mechId]: { ...drafts[mechId]!, moveTo: cell, explicit: true } } as DraftMap;
      // 局面变了:所有已排行动在新盘面上重验,作废的退回未规划(City 侧
      // setMove 同款)。作废的不是玩家这次的指令,但必须在反馈里点名——
      // 已下的指令被静默丢弃是 I4-06 禁止的静默降级。
      const invalidated: string[] = [];
      for (const unit of match.mechs) {
        if (unit.hp <= 0) continue;
        const row = tentative[unit.id];
        if (!row?.explicit || row.action.kind === "skip") continue;
        const check = checkDraftAction(match, tentative, unit.id, row.action, planAuthority(match));
        if (check.status === "unknown") {
          setFeedback("移动校验不可用,指令未入草稿");
          return;
        }
        if (check.status === "rejected") {
          tentative[unit.id] = { moveTo: row.moveTo, action: { kind: "skip" }, explicit: false };
          invalidated.push(unit.id);
        }
      }
      const fault = checkTentative(match, tentative);
      if (fault !== null) {
        setFeedback(fault === "unavailable" ? "移动校验不可用,指令未入草稿" : `移动被拒:${fault}`);
        return;
      }
      drafts = tentative;
      setFeedback(`${mechId} → ${cell.x},${cell.y}${invalidated.length > 0 ? `(作废:${invalidated.join("、")})` : ""}`);
    }

    function applyAttackOrder(mechId: MechId, targetId: string): void {
      if (!match || !drafts) return;
      // 点谁打谁:只提交**带目标**的行动。合法攻击种类从内核取(草稿落定后的
      // 乐观盘面);内核对「唯一合法目标被省略」的情况同样接受带目标的写法
      // (combat.actionIsLegal 用同源函数还原目标后比较),所以带目标已足够。
      // 绝不回退到无目标动作:无目标动作在恰好只有一个合法目标时恒合法,并
      // 绑定到那个唯一目标——点了个打不到的敌人却打中另一个,就是错目标指令。
      // 基础攻击优先,技能(冲锋/贯穿)兜底;每个候选都过 checkDraftAction
      // (I4-03:射程/视线/占位不在此重算)。
      const settled = settledDraftBoard(match, drafts);
      const legalKinds = new Set(legalActions(settled, mechId).map((action) => action.kind));
      for (const kind of ATTACK_PREFERENCE) {
        if (!legalKinds.has(kind)) continue;
        const action = { kind, target: targetId } as Action;
        const check = checkDraftAction(match, drafts, mechId, action, planAuthority(match));
        if (check.status === "unknown") {
          setFeedback("攻击校验不可用,指令未入草稿");
          return;
        }
        if (check.status === "rejected") continue;
        drafts = { ...drafts, [mechId]: { ...drafts[mechId]!, action, explicit: true } } as DraftMap;
        setFeedback(`${mechId} ⇒ ${targetId}`);
        return;
      }
      setFeedback(`目标不可及:${targetId}`);
    }

    function clearOrders(): void {
      if (!match || !drafts || !selected) {
        setFeedback("未选中机甲");
        return;
      }
      // 撤回改派 = 回到该机甲的 doctrine 默认(doctrine 是默认语义的锚点)。
      const item = planForDoctrine(match, doctrine).items.find((entry) => entry.mechId === selected);
      const anchor = selected;
      drafts = {
        ...drafts,
        [anchor]: { moveTo: item?.moveTo ?? null, action: item?.action ?? { kind: "skip" }, explicit: true },
      } as DraftMap;
      setFeedback(`${anchor} 已撤回 doctrine 默认`);
    }

    function setDoctrine(next: DoctrineId): void {
      if (!match || doctrine === next) return;
      doctrine = next;
      prefillDrafts(); // 换打法 = 整盘回到该打法的默认(City 侧同款,文档见文件头)。
      setFeedback(`战术切换:${next === "tunnel" ? "钻击" : "剥离"}`);
    }

    // ── 演出引擎(MVP-7/D4-02 = A′):只消费 playTurn 的 stages/log。
    function startPresentation(list: PresentationCue[]): void {
      cues = list;
      cue = null;
      cueTick = 0;
      presentationActive = true;
    }

    /** 演出放完(R6):终局在此收束,否则开启下一规划相位。 */
    function presentationDone(): void {
      if (!match) return;
      if (match.outcome) {
        finishOnce(match.outcome === "victory" ? "success" : "failure", `mecha_${match.outcome}`);
        return;
      }
      if (match.phase === "player_plan") prefillDrafts();
      updateHud();
    }

    function stepPresentation(): void {
      if (!cue) {
        const next = cues.shift();
        if (!next) {
          presentationActive = false;
          presentationDone();
          return;
        }
        cue = next;
        cueTick = 0;
      }
      if (cue.kind === "snap") {
        reconcileSnapshot(cue.snapshot);
        cue = null;
        return;
      }
      if (!site) {
        cue = null;
        return;
      }
      cueTick += 1;
      const total = Math.max(1, cue.ticks);
      const k = Math.min(cueTick, total);
      if (cue.kind === "interp") {
        for (const move of cue.moves) {
          const id = unitEntity.get(move.id);
          if (id !== undefined) context.entities.update(id, { position: lerpVec(move.from, move.to, k / total) });
        }
      } else {
        const id = unitEntity.get(cue.id);
        if (id !== undefined) {
          const half = total / 2;
          const rise = k <= half ? k / half : (total - k) / half;
          context.entities.update(id, { position: addVec(cue.base, scaleVec(cue.delta, rise)) });
        }
      }
      if (k >= total) cue = null;
    }

    // ── 建局(R0/MVP-1):候选载荷验证 → matchFromSite → 内核开局推进。
    function runPreparation(): void {
      if (!match) return;
      const before = presentationSnapshot(match);
      try {
        // 开局的 enemy_prepare 由内核推进(siege 大怪/袭扰者先走位,意图锁定)。
        prepareEnemy(match);
      } catch {
        finishOnce("failure", "mecha_plan_fault:open_prepare");
        return;
      }
      const prepared = presentationSnapshot(match);
      if (match.outcome) {
        reconcileSnapshot(prepared);
        finishOnce(match.outcome === "victory" ? "success" : "failure", `mecha_${match.outcome}`);
        return;
      }
      // 实体先在开局位生成,再由开场插值走到准备位——直接生成在终点的话,
      // 插值第一 tick 又把它们拉回起点,画面上先闪一帧终点。
      reconcileSnapshot(before);
      startPresentation([
        { kind: "interp", ticks: MOVE_TICKS, moves: movedUnits(site!, before, prepared) },
        { kind: "snap", snapshot: prepared },
      ]);
      updateHud();
    }

    function openMatch(candidate: BattleSiteCandidateV1): void {
      if (!isMechaSite(candidate.payload)) {
        finishOnce("failure", "mecha_battle_site_invalid");
        return;
      }
      site = candidate.payload;
      try {
        match = matchFromSite(site, { ...MATCH_CONFIG });
      } catch {
        // 载荷过不了建局(站点内容非法):显式失败,绝不静默换盘(I4-06)。
        match = null;
        site = null;
        finishOnce("failure", "mecha_battle_site_invalid");
        return;
      }
      context.camera?.setTactical(tacticalView(site)); // 相机缺面时照旧不挡局(R9)。
      context.ui.setActions(GAME_ACTIONS);
      runPreparation();
    }

    // ── 输入(D4-05/D4-06):pick 与 ui.action 是仅有的两个入口(I4-04)。
    function onPick(pick: GameEventMapV1["pick"]): void {
      // R4:选择相位/演出中/终局/非规划相位一律忽略。
      if (!match || !site || finished || deferredFailure !== null) return;
      if (match.outcome || match.phase !== "player_plan" || presentationActive || !drafts) return;
      if (pick.kind === "obstacle") {
        setFeedback("命中障碍,忽略");
        return;
      }
      if (typeof pick.entityId === "string") {
        const unitId = entityUnit.get(pick.entityId);
        if (unitId === undefined) return;
        if (isPlayerMech(unitId)) {
          selected = selected === unitId ? null : unitId; // 再点同一台 = 取消选中。
          setFeedback(selected ? `已选中 ${selected}` : "已取消选中");
          return;
        }
        if (!selected) {
          setFeedback("先选中一台机甲");
          return;
        }
        applyAttackOrder(selected, unitId);
        return;
      }
      // ground:先逆变换落格(出界忽略),再过地面高度闸(R1 + 附加项:
      // 立面命中的 Y 高出格面预期太多 → 不是这块地面;路面格放宽路网面厚度)。
      const cell = metersToCell(site, pick.worldPosition);
      if (cell === null) {
        setFeedback("目标在棋盘外,忽略");
        return;
      }
      const expectedGround = (site.heights[cell.y]?.[cell.x] ?? 0) * METRES_PER_UNIT;
      const tolerance = pickHeightToleranceMetres(site, cell);
      if (pick.worldPosition[1] > expectedGround + tolerance) {
        setFeedback("命中非地面物,忽略");
        return;
      }
      if (!selected) {
        setFeedback("先选中一台机甲");
        return;
      }
      applyMoveOrder(selected, cell);
    }

    function onUiAction(payload: GameEventMapV1["ui.action"]): void {
      if (finished || deferredFailure !== null) return;
      if (!match) {
        // 选择相位:site:<kind> 开局(MVP-1);其余动作忽略(R4)。
        const candidate = candidateByAction.get(payload.action);
        if (candidate) openMatch(candidate);
        return;
      }
      if (match.outcome || presentationActive) return;
      if (payload.action === "end-turn") endTurnQueued = true;
      else if (payload.action === "doctrine-tunnel") setDoctrine("tunnel");
      else if (payload.action === "doctrine-peel") setDoctrine("peel");
      else if (payload.action === "order-clear") clearOrders();
      else if (payload.action === "deselect") {
        selected = null;
        setFeedback("已取消选中");
      }
    }

    function submitTurn(): void {
      if (!match) return;
      if (!drafts) prefillDrafts();
      if (!drafts) return;
      // 提交前先过同一内核权威(整包预检):拒 → 反馈,回合不消费(T5)。
      const fault = checkTentative(match, drafts);
      if (fault !== null) {
        setFeedback(fault === "unavailable" ? "整包校验不可用,回合未消费" : `整包被拒:${fault}`);
        return;
      }
      const plan = draftPlan(match, drafts, "explicit");
      const result = playTurn(match, plan);
      if (!result.ok) {
        // 预检与提交同一内核路径,此处拒绝即内核不变量破坏 → 显式失败(R6)。
        finishOnce("failure", `mecha_plan_fault:${result.fault.reason ?? "unknown"}`);
        return;
      }
      match = result.state;
      startPresentation(turnPresentationCues(site!, result.presentationStages, result.log, presentationSnapshot(match)));
    }

    function onFixedUpdate(_dt: number): void {
      if (presentationActive) {
        stepPresentation();
        return;
      }
      if (!match || finished || deferredFailure !== null) return;
      if (match.outcome) return; // 终局由演出收尾路径 finish(R6),此处不再推进。
      if (match.phase !== "player_plan") {
        // 防御:enemy_prepare 残留(开局已推进,正常不可达)——内核补一步再等玩家。
        runPreparation();
        return;
      }
      if (!endTurnQueued) return;
      endTurnQueued = false;
      submitTurn();
    }

    context.events.on("pick", onPick);
    context.events.on("ui.action", onUiAction);
    context.onFixedUpdate(onFixedUpdate);

    // ── 退出清理(MVP-10):全部临时实体销毁;相机由宿主在租约释放时归还(I4-05)。
    context.onDispose(() => {
      for (const id of [...unitEntity.values()]) context.entities.destroy(id);
      unitEntity.clear();
      entityUnit.clear();
    });

    // ── 模式分派(R0):单候选直接开局;多候选先只给选择动作,点选后才建局。
    if (candidates.length === 1) {
      openMatch(candidates[0]!);
    } else {
      context.ui.setActions(siteActions);
      updateHud();
    }
  },
});
