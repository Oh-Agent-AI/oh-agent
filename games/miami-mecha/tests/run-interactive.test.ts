/**
 * RUN-04.3 交互切片的入口合同测试(T1–T10 + R1 高度闸附加项),假 context 同
 * run-entry.test.ts,但补齐 V2 合同面:onStart/signal/setHud 记录、pick 投递、
 * 预算注入。钉住:
 *  - metersToCell 与 cellToMeters 精确互逆(T1);
 *  - 多候选先选后建局、单候选直接开局、缺席/无效显式失败且推迟到 onStart(T2/T10);
 *  - 点选 → 选中 → 移动/攻击指令,经内核权威校验,默认语义 = doctrine 预填(T3/T4/T5);
 *  - 规划相位之外的 pick 与动作全部忽略(R4/T6);
 *  - 演出逐 tick 插值、终点精确、预算有界(T7);
 *  - finish 恰一次、规则层 outcome、stages 缺失时预算仍恒定(T8);
 *  - 实体预算超限显式失败不挂起(T9);
 *  - dispose 销毁全部实体,含终局之后(T10);
 *  - ground 拾取的 Y 高出格面预期太多 → 拒绝;路面格放宽路网面厚度(R1 附加项)。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mechaRun, metersToCell, cellToMeters, pickHeightToleranceMetres, turnPresentationCues } from "../src/run.ts";
import { matchFromSite } from "../src/matchFromSite";
import { planForDoctrine } from "../src/ai";
import { prepareEnemy, playTurn, BOARD } from "../src/rules";
import { presentationSnapshot } from "../src/board";
import { draftFromPlan, settledDraftBoard } from "../src/planning";
import { bindActionTarget } from "../src/combat";
import type { CityMechaSite } from "../src/site";
import type { Cell, PresentationSnapshot, TurnEvent } from "../src/board";

type Vec3 = readonly [number, number, number];
type PickPayload = { entityId?: string; worldPosition: Vec3; surfaceId?: string; kind: "entity" | "ground" | "obstacle" };

const MATCH_CONFIG = { ruleset: "mecha-v1.5", preset: "covers_sparse_mid", script: "siege", difficulty: "normal" } as const;
const METRES_PER_UNIT = 2;

function makeSite(overrides: Partial<CityMechaSite> = {}): CityMechaSite {
  const size = BOARD;
  const heights: number[][] = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => 2 + (x + y) * 0.5));
  const terrain: string[][] = Array.from({ length: size }, () => Array.from({ length: size }, () => "flat"));
  return {
    originX: 200, originZ: 300, yaw: 0, cellW: 8, cellD: 8,
    heights, terrain,
    buildings: [], blocked: [],
    mechs: [{ id: "Assault", pos: { x: 1, y: 1 } }, { id: "Gunner", pos: { x: 2, y: 2 } }],
    boss: { x: 8, y: 8 },
    raiders: [{ id: "raider-1", pos: { x: 7, y: 2 } }],
    spawnSpread: 0,
    ...overrides,
  };
}

type SpawnRecord = { prefab: string; id: string; position: Vec3 };

/** 假 context:记录 spawn/update/destroy/finish/hud/actions/camera,转发事件;
 *  预算注入 budgetAt:live 实体达到 N 时 spawn 抛 game_entity_budget_exceeded。 */
function fakeContext(options: { sites: unknown[] | null; budgetAt?: number } ) {
  const calls: SpawnRecord[] = [];
  const updates: Array<{ id: string; position: Vec3 | undefined }> = [];
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const entities = new Map<string, Vec3>();
  const disposers: Array<() => void> = [];
  const startHandlers: Array<(context: { signal: { aborted: boolean; addEventListener: () => void } }) => Promise<void>> = [];
  const abortListeners: Array<() => void> = [];
  const huds: Array<Record<string, unknown>> = [];
  let actions: unknown = null;
  let finished: { outcome: string; reason: string } | null = null;
  let finishCalls = 0;
  const liveCount = () => entities.size;
  const context = {
    get disposed() { return finished !== null; },
    signal: { aborted: false, addEventListener: (_type: string, listener: () => void) => { abortListeners.push(listener); } },
    battle: options.sites === null ? undefined : { sites: () => options.sites },
    camera: {
      follow: () => undefined,
      release: () => undefined,
      lookAt: () => undefined,
      setTactical: (view: unknown) => { context.tacticalViews.push(view); },
    },
    tacticalViews: [] as unknown[],
    ui: {
      setHud: (snapshot: Record<string, unknown>) => { huds.push(snapshot); },
      setActions: (next: unknown) => { actions = next; },
    },
    entities: {
      spawn: (prefabId: string, transform: { position: Vec3 }) => {
        if (options.budgetAt !== undefined && liveCount() >= options.budgetAt) {
          throw Object.assign(new Error("Entity budget exhausted"), { code: "game_entity_budget_exceeded" });
        }
        const id = `e${calls.length + 1}`;
        entities.set(id, transform.position);
        calls.push({ prefab: prefabId, id, position: transform.position });
        return id;
      },
      update: (entityId: string, patch: { position?: Vec3 }) => {
        if (entities.has(entityId) && patch.position) entities.set(entityId, patch.position);
        updates.push({ id: entityId, position: patch.position });
      },
      destroy: (entityId: string) => { entities.delete(entityId); },
      get: () => { throw new Error("unused"); },
      query: () => [] as unknown[],
    },
    events: {
      on(type: string, handler: (payload: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(handler);
        listeners.set(type, list);
        return () => undefined;
      },
    },
    emit(type: string, payload: unknown) {
      for (const handler of listeners.get(type) ?? []) handler(payload);
    },
    pickGround(at: Vec3, kind: "ground" | "obstacle" = "ground") { this.emit("pick", { worldPosition: at, kind } satisfies PickPayload); },
    pickEntity(entityId: string, at: Vec3) { this.emit("pick", { entityId, worldPosition: at, kind: "entity" } satisfies PickPayload); },
    uiAction(action: string) { this.emit("ui.action", { action }); },
    fixedHandlers: [] as Array<(dt: number) => void>,
    onFixedUpdate(handler: (dt: number) => void) { this.fixedHandlers.push(handler); },
    fixed(dt = 1 / 60) { for (const handler of [...this.fixedHandlers]) handler(dt); },
    pump(ticks: number) { for (let tick = 0; tick < ticks; tick += 1) this.fixed(); },
    finish(outcome: string, reason: string) {
      finishCalls += 1;
      if (finished) return;
      finished = { outcome, reason };
    },
    onStart(handler: (context: { signal: { aborted: boolean; addEventListener: () => void } }) => Promise<void>) {
      startHandlers.push(handler);
    },
    start() {
      for (const handler of startHandlers.splice(0)) {
        void handler({ signal: { aborted: false, addEventListener: () => undefined } });
      }
    },
    onDispose(handler: () => void) { disposers.push(handler); },
    get updates() { return updates; },
    get spawns() { return calls; },
    get entitiesLive() { return entities; },
    get positionOf() { return (id: string) => entities.get(id); },
    get entitiesLeft() { return entities.size; },
    get finished() { return finished; },
    get finishCalls() { return finishCalls; },
    get actions() { return actions; },
    get lastHud() { return huds[huds.length - 1] ?? null; },
    get huds() { return huds; },
    get calls() { return calls; },
    disposeAll() {
      for (const listener of abortListeners.splice(0)) listener();
      for (const handler of disposers.splice(0)) handler();
    },
  } as never;
  return context;
}

/** 测试侧格心换算(与 cellToMeters 同式,交叉验证用)。 */
const metersOf = (site: CityMechaSite, cell: Cell): Vec3 => cellToMeters(site, cell);

/** 开局后泵到规划相位开启(开场 enemy_prepare 演出放完)。 */
function pumpToPlanning(context: ReturnType<typeof fakeContext>): void {
  for (let tick = 0; tick < 200; tick += 1) {
    context.fixed();
    if ((context.lastHud as { phase?: string } | null)?.phase === "player_plan") return;
  }
  throw new Error(`开局演出未收束:phase=${(context.lastHud as { phase?: string } | null)?.phase}`);
}

const SITE = makeSite();
const candidate = (kind: string, site: CityMechaSite) => ({ id: `battle-site:${kind}`, kind, payload: site });

// ── T1:metersToCell ↔ cellToMeters 精确互逆 ────────────────────────────────

test("metersToCell inverts cellToMeters for every cell (yaw 0 and non-zero yaw)", () => {
  for (const site of [
    makeSite(),
    makeSite({ yaw: 0.3, cellW: 9, cellD: 7, originX: -120, originZ: 40 }),
    makeSite({ yaw: -1.25, cellW: 6, cellD: 11, originX: 500, originZ: -15 }),
  ]) {
    for (let y = 0; y < BOARD; y += 1) {
      for (let x = 0; x < BOARD; x += 1) {
        const cell = { x, y };
        assert.deepEqual(metersToCell(site, cellToMeters(site, cell)), cell, `${JSON.stringify(site.yaw)} (${x},${y})`);
      }
    }
  }
});

test("metersToCell maps off-centre points inside the cell and rejects out-of-board points", () => {
  const site = makeSite({ yaw: 0.7, cellW: 9, cellD: 7 });
  // 格内偏心点:局部 (0.2*W, 0.8*D) 处仍在同一格。
  for (const cell of [{ x: 0, y: 0 }, { x: 3, y: 7 }, { x: 9, y: 4 }]) {
    const c = Math.cos(site.yaw);
    const s = Math.sin(site.yaw);
    const lx = (cell.x + 0.2) * site.cellW;
    const lz = (cell.y + 0.8) * site.cellD;
    const at: Vec3 = [
      (site.originX + lx * c + lz * s) * METRES_PER_UNIT,
      0,
      (site.originZ - lx * s + lz * c) * METRES_PER_UNIT,
    ];
    assert.deepEqual(metersToCell(site, at), cell);
  }
  // 棋盘外:西边界外、北边界外、东边界外 → null。
  const west = cellToMeters(site, { x: 0, y: 5 });
  const north = cellToMeters(site, { x: 5, y: 0 });
  const east = cellToMeters(site, { x: 9, y: 5 });
  assert.equal(metersToCell(site, [west[0] - site.cellW * METRES_PER_UNIT, west[1], west[2]]), null);
  assert.equal(metersToCell(site, [north[0], north[1], north[2] - site.cellD * METRES_PER_UNIT]), null);
  assert.equal(metersToCell(site, [east[0] + site.cellW * METRES_PER_UNIT, east[1], east[2]]), null);
});

// ── R1 高度闸(附加项):立面命中拒绝、路面格放宽 ──────────────────────────

test("a ground pick at cell height is accepted; a pick far above is rejected with feedback", () => {
  const context = fakeContext({ sites: [candidate("flat", SITE)] });
  mechaRun.setup(context);
  context.start();
  pumpToPlanning(context);
  context.uiAction("deselect");
  context.uiAction("deselect");
  // 选中 Assault(spawn 顺序 = snapshot.mechs 顺序,第一台)。
  const assault = context.spawns.filter((spawn) => spawn.prefab === "mecha")[0]!.id;
  context.pickEntity(assault, metersOf(SITE, { x: 1, y: 1 }));
  assert.equal((context.lastHud as { selected?: string }).selected, "Assault");
  // 格面高度的命中 → 移动指令入草稿。
  const target = { x: 2, y: 1 };
  context.pickGround(metersOf(SITE, target));
  assert.match((context.lastHud as { feedback?: string }).feedback ?? "", /Assault → 2,1/);
  // 同一格上方 25 米的命中(楼体立面挡在相机与棋盘之间)→ 拒绝,草稿不动。
  const high = { x: 4, y: 1 };
  const expected = (SITE.heights[high.y]![high.x]!) * METRES_PER_UNIT;
  context.pickGround([metersOf(SITE, high)[0], expected + 25, metersOf(SITE, high)[2]]);
  assert.match((context.lastHud as { feedback?: string }).feedback ?? "", /命中非地面物/);
  assert.deepEqual((context.lastHud as { orders: Array<{ id: string; move: string | null }> }).orders
    .find((order) => order.id === "Assault")!.move, "2,1", "被拒的指令不得改动草稿");
  context.disposeAll();
});

test("road cells tolerate the road-surface offset that non-road cells reject", () => {
  const roadSite = makeSite();
  roadSite.terrain[1]![2] = "road"; // 格 (2,1) 铺路。
  const context = fakeContext({ sites: [candidate("flat", roadSite)] });
  mechaRun.setup(context);
  context.start();
  pumpToPlanning(context);
  const assault = context.spawns.filter((spawn) => spawn.prefab === "mecha")[0]!.id;
  context.pickEntity(assault, metersOf(roadSite, { x: 1, y: 1 }));
  // 路面格:比高度场预期高 3 米(容差 = 最大邻差 1 + 网格余量 1 + 路面 1.5 → 放行)。
  const roadCell = { x: 2, y: 1 };
  const roadExpected = roadSite.heights[1]![2]! * METRES_PER_UNIT;
  assert.equal(pickHeightToleranceMetres(roadSite, roadCell) > 3, true, "路面格容差必须盖过路网面厚度");
  context.pickGround([metersOf(roadSite, roadCell)[0], roadExpected + 3, metersOf(roadSite, roadCell)[2]]);
  assert.match((context.lastHud as { feedback?: string }).feedback ?? "", /Assault → 2,1/);
  // 非路面格:同样高 3 米 → 超过容差(2)→ 拒绝。
  const plainCell = { x: 3, y: 1 };
  const plainExpected = roadSite.heights[1]![3]! * METRES_PER_UNIT;
  context.pickGround([metersOf(roadSite, plainCell)[0], plainExpected + 3, metersOf(roadSite, plainCell)[2]]);
  assert.match((context.lastHud as { feedback?: string }).feedback ?? "", /命中非地面物/);
  context.disposeAll();
});

// ── T2:候选选择(R0) ─────────────────────────────────────────────────────

test("multiple candidates show one action each and only build the match after a choice", () => {
  const ridge = makeSite({ originZ: 900 });
  const context = fakeContext({ sites: [candidate("flat", SITE), candidate("ridge", ridge)] });
  mechaRun.setup(context);
  assert.equal(context.finished, null);
  assert.equal(context.spawns.length, 0, "选择前不 spawn(MVP-1)");
  assert.equal(context.tacticalViews.length, 0, "选择前不摆相机");
  assert.deepEqual(context.actions, [
    { id: "site:flat", label: "战场:平地" },
    { id: "site:ridge", label: "战场:山脊" },
  ]);
  assert.equal((context.lastHud as { phase?: string }).phase, "choosing_site");
  // 选择相位的 pick 一律忽略(R4)。
  context.pickGround(metersOf(SITE, { x: 5, y: 5 }));
  assert.equal(context.spawns.length, 0);
  // 点选 ridge → 以该候选开局,相机中心落在 ridge 站点上。
  context.start();
  context.uiAction("site:ridge");
  assert.ok(context.spawns.length >= 4, "选中后生成代理单位");
  assert.equal(context.tacticalViews.length, 1);
  const view = context.tacticalViews[0] as { centerMeters: Vec3 };
  const expectedCentre = cellToMeters(ridge, { x: 4, y: 4 });
  assert.deepEqual(view.centerMeters, expectedCentre, "棋盘必须是点选的那块候选");
  assert.deepEqual(context.actions[0], { id: "end-turn", label: "结束回合" }, "开局后动作表切到玩法动作");
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0);
});

test("a single candidate starts immediately and duplicate kinds still get one action each", () => {
  const context = fakeContext({ sites: [candidate("flat", SITE)] });
  mechaRun.setup(context);
  assert.ok(context.spawns.length >= 4, "单候选直接开局");
  assert.equal(context.tacticalViews.length, 1);
  assert.deepEqual((context.actions as Array<{ id: string }>)[0]!.id, "end-turn");
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0);

  const twin = fakeContext({ sites: [candidate("flat", SITE), candidate("flat", makeSite({ originX: 10 }))] });
  mechaRun.setup(twin);
  assert.deepEqual(twin.actions, [
    { id: "site:flat", label: "战场:平地" },
    { id: "site:flat#2", label: "战场:平地" },
  ], "kind 重复时动作 id 加 #序号,一一对应");
  twin.disposeAll();

  // 未知 kind(宿主新增的形状)原样显示,不猜译。
  const exotic = fakeContext({ sites: [candidate("flat", SITE), candidate("lagoon", makeSite({ originX: 10 }))] });
  mechaRun.setup(exotic);
  assert.deepEqual((exotic.actions as Array<{ id: string; label: string }>)[1], { id: "site:lagoon", label: "lagoon" });
  exotic.disposeAll();
});

test("absent battle face and empty candidates fail explicitly, deferred to onStart", () => {
  const missing = fakeContext({ sites: null });
  mechaRun.setup(missing);
  assert.equal(missing.finished, null, "setup 期不得 finish(宿主 preparing 拒)");
  missing.start();
  assert.deepEqual(missing.finished, { outcome: "failure", reason: "mecha_battle_site_missing" });
  assert.equal(missing.spawns.length, 0);

  const empty = fakeContext({ sites: [] });
  mechaRun.setup(empty);
  assert.equal(empty.finished, null);
  empty.start();
  assert.deepEqual(empty.finished, { outcome: "failure", reason: "mecha_battle_site_unavailable" });
});

// ── T3:选中 → 移动 → 结束回合(默认语义 = doctrine 预填) ─────────────────

test("select, move, end-turn: the picked cell is the post-presentation position and other mechs follow doctrine", () => {
  const context = fakeContext({ sites: [candidate("flat", SITE)] });
  mechaRun.setup(context);
  context.start();
  pumpToPlanning(context);
  const assault = context.spawns.filter((spawn) => spawn.prefab === "mecha")[0]!.id;
  context.pickEntity(assault, metersOf(SITE, { x: 1, y: 1 }));
  assert.equal((context.lastHud as { selected?: string }).selected, "Assault");

  // 默认语义:未点选的 Gunner 的草稿 = doctrine(tunnel)整包计划的对应项。
  const reference = matchFromSite(SITE, { ...MATCH_CONFIG });
  prepareEnemy(reference);
  const doctrineItem = planForDoctrine(reference, "tunnel").items.find((item) => item.mechId === "Gunner")!;
  const hudBefore = context.lastHud as { orders: Array<{ id: string; move: string | null; action: string }> };
  const gunnerOrder = hudBefore.orders.find((order) => order.id === "Gunner")!;
  assert.equal(gunnerOrder.move, doctrineItem.moveTo ? `${doctrineItem.moveTo.x},${doctrineItem.moveTo.y}` : null);
  const doctrineTarget = (doctrineItem.action as { target?: string }).target;
  assert.equal(gunnerOrder.action, doctrineTarget ? `${doctrineItem.action.kind} ${doctrineTarget}` : doctrineItem.action.kind);

  // 点选地面格 → 移动指令;结束回合 → 演出放完后 Assault 实体精确落在该格。
  context.pickGround(metersOf(SITE, { x: 2, y: 1 }));
  assert.match((context.lastHud as { feedback?: string }).feedback ?? "", /Assault → 2,1/);
  context.uiAction("end-turn");
  context.pump(200);
  assert.equal((context.lastHud as { turn?: number }).turn, 2, "回合推进一次");
  assert.deepEqual(context.positionOf(assault), metersOf(SITE, { x: 2, y: 1 }), "演出终点 = 移动后的格心");
  assert.equal((context.lastHud as { selected?: string }).selected, "", "相位切换后选中失效");
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0);
});

// ── T4 / T4b:选中 → 攻击(点谁打谁)────────────────────────────────────────
//
// 攻击的合法/非法目标**由内核核定**,不在测试里重算规则:开局规划相位、doctrine
// 草稿落定的盘面上,Gunner 恰好只有一个对齐可打的目标——内核 legalActions 此时
// 给的是**无目标**版本。无目标动作恒合法并绑定到那个唯一目标,所以入口绝不能
// 「带目标被拒 → 回退无目标」:点了打不到的敌人却打中另一个,是错目标指令。

interface GunnerBoard {
  attackSite: CityMechaSite;
  /** 开局准备后的活敌人(顺序 = 实体对账的生成顺序:boss → raiders)。 */
  enemies: Array<{ id: string; pos: Cell }>;
  onlyTarget: string;
  others: Array<{ id: string; pos: Cell }>;
}

function gunnerBoard(): GunnerBoard {
  const attackSite = makeSite({ raiders: [{ id: "raider-1", pos: { x: 3, y: 2 } }, { id: "raider-2", pos: { x: 8, y: 1 } }] });
  const opening = matchFromSite(attackSite, { ...MATCH_CONFIG });
  prepareEnemy(opening);
  assert.equal(opening.phase, "player_plan");
  const settled = settledDraftBoard(opening, draftFromPlan(opening, planForDoctrine(opening, "tunnel")));
  const bound = bindActionTarget(settled, "Gunner", { kind: "shoot" });
  assert.ok(bound.kind === "shoot" && bound.target !== undefined, `前置:Gunner 恰有一个合法射击目标,实际 ${JSON.stringify(bound)}`);
  const enemies = [
    ...(opening.boss.hp > 0 ? [{ id: "boss", pos: { ...opening.boss.anchor } }] : []),
    ...opening.raiders.filter((raider) => raider.hp > 0).map((raider) => ({ id: raider.id, pos: { ...raider.pos } })),
  ];
  const others = enemies.filter((enemy) => enemy.id !== bound.target);
  assert.ok(others.length > 0, "前置:另有一只活着的敌人不是合法目标");
  return { attackSite, enemies, onlyTarget: bound.target, others };
}

/** 开局并泵到规划相位,选中 Gunner;返回取敌人实体的函数。 */
function gunnerAiming(board: GunnerBoard) {
  const context = fakeContext({ sites: [candidate("flat", board.attackSite)] });
  mechaRun.setup(context);
  context.start();
  pumpToPlanning(context);
  context.pickEntity(context.spawns.filter((spawn) => spawn.prefab === "mecha")[1]!.id, metersOf(board.attackSite, { x: 2, y: 2 }));
  assert.equal((context.lastHud as { selected?: string }).selected, "Gunner");
  // 实体按对账顺序生成:机甲 → boss → raiders(state 顺序),与 enemies 同序。
  const kaiju = context.spawns.filter((spawn) => spawn.prefab === "kaiju");
  assert.equal(kaiju.length, board.enemies.length, "一只敌人一个实体");
  const entityOf = (unitId: string): { id: string; pos: Cell } => {
    const index = board.enemies.findIndex((enemy) => enemy.id === unitId);
    assert.ok(index >= 0, `未知敌人 ${unitId}`);
    return { id: kaiju[index]!.id, pos: board.enemies[index]!.pos };
  };
  return { context, entityOf };
}

test("select, attack, end-turn: the clicked legal target becomes the order and loses HP", () => {
  const board = gunnerBoard();
  const { context, entityOf } = gunnerAiming(board);
  const clicked = entityOf(board.onlyTarget);
  context.pickEntity(clicked.id, metersOf(board.attackSite, clicked.pos));
  assert.match((context.lastHud as { feedback?: string }).feedback ?? "", new RegExp(`Gunner ⇒ ${board.onlyTarget}`));
  // 点谁打谁:草稿里 Gunner 的行动带的就是被点的那个目标。
  const order = (context.lastHud as { orders: Array<{ id: string; action: string }> }).orders.find((entry) => entry.id === "Gunner")!;
  assert.match(order.action, new RegExp(`^(shoot|pierce) ${board.onlyTarget}$`));
  context.uiAction("end-turn");
  context.pump(400);
  const hud = context.lastHud as { units: Array<{ id: string; hp: number; max: number }> };
  const target = hud.units.find((unit) => unit.id === board.onlyTarget);
  assert.ok(target === undefined || target.hp < target.max, `${board.onlyTarget} 必须掉血或阵亡,实际 ${JSON.stringify(target)}`);
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0);
});

test("clicking an enemy that is not a legal target never retargets to the single legal one", () => {
  const board = gunnerBoard();
  const { context, entityOf } = gunnerAiming(board);
  const before = context.lastHud as { orders: unknown[]; turn: number };
  // 点每个「非唯一合法目标」的敌人:一律目标不可及,草稿不动,回合不消费。
  for (const enemy of board.others) {
    const clicked = entityOf(enemy.id);
    context.pickEntity(clicked.id, metersOf(board.attackSite, clicked.pos));
    const after = context.lastHud as { orders: unknown[]; feedback?: string; turn: number };
    assert.match(after.feedback ?? "", new RegExp(`目标不可及:${enemy.id}`));
    assert.deepEqual(after.orders, before.orders, `点 ${enemy.id} 之后草稿不变`);
    assert.equal(after.turn, before.turn, "回合未被消费");
  }
  // 对照:点那个唯一合法目标照常入令(带目标的写法对「单目标被省略」同样成立)。
  const legal = entityOf(board.onlyTarget);
  context.pickEntity(legal.id, metersOf(board.attackSite, legal.pos));
  assert.match((context.lastHud as { feedback?: string }).feedback ?? "", new RegExp(`Gunner ⇒ ${board.onlyTarget}`));
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0);
});

// ── T5:被拒指令 → 反馈、草稿不动、回合不消费 ─────────────────────────────

test("a rejected move keeps the draft, shows feedback and does not consume the turn", () => {
  const context = fakeContext({ sites: [candidate("flat", SITE)] });
  mechaRun.setup(context);
  context.start();
  pumpToPlanning(context);
  const assault = context.spawns.filter((spawn) => spawn.prefab === "mecha")[0]!.id;
  context.pickEntity(assault, metersOf(SITE, { x: 1, y: 1 }));
  const before = context.lastHud as { orders: Array<{ id: string; move: string | null }>; feedback?: string };
  // (8,1) 距离 7 格 > 移动力 4 → 内核拒绝。
  context.pickGround(metersOf(SITE, { x: 8, y: 1 }));
  const after = context.lastHud as { orders: Array<{ id: string; move: string | null }>; feedback?: string; turn?: number };
  assert.match(after.feedback ?? "", /移动被拒/);
  assert.deepEqual(after.orders, before.orders, "草稿不变");
  assert.equal(after.turn, 1, "回合未被消费");
  // 泵帧后仍无演出、无终局;end-turn 依旧可用。
  context.pump(30);
  assert.match((context.lastHud as { phase?: string }).phase ?? "", /^player_plan$/);
  context.uiAction("end-turn");
  context.pump(200);
  assert.equal((context.lastHud as { turn?: number }).turn, 2, "随后的 end-turn 正常推进");
  context.disposeAll();
});

// ── T6:规划相位之外的输入一律忽略(R4) ──────────────────────────────────

test("picks and actions outside the planning phase are ignored", () => {
  const context = fakeContext({ sites: [candidate("flat", SITE)] });
  mechaRun.setup(context);
  context.start();
  // 开场演出中:pick 不产生选中,也不产生指令。
  context.pickGround(metersOf(SITE, { x: 5, y: 5 }));
  context.pickEntity("e1", metersOf(SITE, { x: 1, y: 1 }));
  assert.equal((context.lastHud as { selected?: string }).selected, "");
  // 演出中发 end-turn:被忽略,演出放完后回合不自动推进。
  context.uiAction("end-turn");
  context.pump(100);
  assert.equal((context.lastHud as { turn?: number }).turn, 1, "演出期间的 end-turn 不得入队");
  assert.equal((context.lastHud as { phase?: string }).phase, "player_plan");
  // 打到终局后:更多输入不再产生任何效果。
  for (let turn = 0; turn < 400 && !context.finished; turn += 1) {
    context.uiAction("end-turn");
    context.pump(120);
  }
  assert.ok(context.finished, "对局必须收束");
  const finishCalls = context.finishCalls;
  const spawns = context.spawns.length;
  context.pickGround(metersOf(SITE, { x: 5, y: 5 }));
  context.uiAction("end-turn");
  context.pump(30);
  assert.equal(context.finishCalls, finishCalls, "终局后 finish 不重复");
  assert.equal(context.spawns.length, spawns, "终局后不再生成实体");
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0);
});

// ── T7:移动演出逐 tick 插值,终点精确,预算有界 ───────────────────────────

test("movement presentation interpolates through intermediate positions and lands exactly", () => {
  const context = fakeContext({ sites: [candidate("flat", SITE)] });
  mechaRun.setup(context);
  context.start();
  pumpToPlanning(context);
  const assault = context.spawns.filter((spawn) => spawn.prefab === "mecha")[0]!.id;
  context.pickEntity(assault, metersOf(SITE, { x: 1, y: 1 }));
  const start = metersOf(SITE, { x: 1, y: 1 });
  const end = metersOf(SITE, { x: 2, y: 4 });
  context.pickGround(end);
  assert.match((context.lastHud as { feedback?: string }).feedback ?? "", /Assault → 2,4/);
  context.uiAction("end-turn");
  const seen: Vec3[] = [];
  for (let tick = 0; tick < 40; tick += 1) {
    const before = context.updates.length;
    context.fixed();
    for (const update of context.updates.slice(before)) {
      if (update.id === assault && update.position) seen.push(update.position);
    }
  }
  assert.ok(seen.length >= 2, `必须收到多次插值,实际 ${seen.length}`);
  // 移动段:首个精确终点帧必须在 MOVE_TICKS(+snap 一帧)内到达(有界预算)。
  const firstExact = seen.findIndex((at) => at[0] === end[0] && at[1] === end[1] && at[2] === end[2]);
  assert.ok(firstExact >= 0, "必须精确落到终点");
  assert.ok(firstExact + 1 <= 13, `移动插值预算必须 ≤ MOVE_TICKS(12)+落定 1,实际第 ${firstExact + 1} 帧`);
  const middle = seen.slice(0, Math.max(1, firstExact)).some((at) =>
    Math.min(start[0], end[0]) < at[0] && at[0] < Math.max(start[0], end[0]));
  assert.ok(middle, "中间帧必须落在起点与终点之间");
  assert.deepEqual(seen[seen.length - 1], end, "演出收尾时仍停在终点格心");
  context.disposeAll();
});

// ── T8:finish 恰一次、规则层 outcome、stages 缺失时预算仍恒定 ─────────────

test("finish fires exactly once with the rules outcome after the final presentation", () => {
  const context = fakeContext({ sites: [candidate("flat", SITE)] });
  mechaRun.setup(context);
  context.start();
  for (let turn = 0; turn < 400 && !context.finished; turn += 1) {
    context.uiAction("end-turn");
    context.pump(120);
  }
  assert.ok(context.finished, "对局必须收束");
  assert.equal(context.finishCalls, 1, "finish 恰一次");
  assert.equal(context.finished!.outcome, "success");
  assert.equal(context.finished!.reason, "mecha_victory");
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0, "终局后退出仍销毁全部实体(T10)");
});

test("missing presentation stages degrade to a bounded lunge + final snap", () => {
  const site = makeSite();
  const snapshot: PresentationSnapshot = presentationSnapshot(matchFromSite(site, { ...MATCH_CONFIG }));
  const log: TurnEvent[] = [{ type: "act", mechId: "Assault", action: "melee", target: "boss", damage: 2 }];
  const cues = turnPresentationCues(site, null, log, snapshot);
  assert.ok(cues.length > 0, "stages 缺失时仍有有界提示");
  const total = cues.reduce((sum, cue) => sum + (cue.kind === "snap" ? 1 : cue.ticks), 0);
  assert.ok(total <= 3 * 12 + 16 * 10 + 6, `提示 tick 预算必须恒定,实际 ${total}`);
  assert.equal(cues[cues.length - 1]!.kind, "snap");
  assert.equal((cues[cues.length - 1] as { snapshot: PresentationSnapshot }).snapshot, snapshot, "以终局快照收束");
  // 真实 stages 路径同样有界,且以 afterPrepare 落定收尾。
  const match = matchFromSite(site, { ...MATCH_CONFIG });
  prepareEnemy(match);
  const result = playTurn(match, planForDoctrine(match, "tunnel"));
  assert.ok(result.ok);
  const realCues = turnPresentationCues(site, result.presentationStages, result.log, presentationSnapshot(result.state));
  const realTotal = realCues.reduce((sum, cue) => sum + (cue.kind === "snap" ? 1 : cue.ticks), 0);
  assert.ok(realTotal <= 3 * 12 + 16 * 10 + 6, `真实回合提示预算有界,实际 ${realTotal}`);
  assert.equal(realCues[realCues.length - 1]!.kind, "snap");
});

// ── T9:实体预算超限显式失败,不挂起 ─────────────────────────────────────

test("entity budget overflow fails explicitly and never hangs", () => {
  const context = fakeContext({ sites: [candidate("flat", SITE)], budgetAt: 2 });
  mechaRun.setup(context);
  context.start();
  assert.deepEqual(context.finished, { outcome: "failure", reason: "mecha_entity_budget_exceeded" });
  context.pump(50); // 不挂起、不再生成。
  assert.equal(context.finishCalls, 1);
  assert.equal(context.spawns.length, 2);
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0, "已生成的实体同样由 dispose 销毁");
});

// ── T10:dispose 清场 + 早失败推迟(选择相位也覆盖) ────────────────────────

test("dispose destroys every spawned entity also in the choosing phase", () => {
  const context = fakeContext({ sites: [candidate("flat", SITE), candidate("ridge", makeSite({ originZ: 900 }))] });
  mechaRun.setup(context);
  context.start();
  assert.equal(context.entitiesLeft, 0);
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0);
  // 选择后开局再退出,同样清零。
  const context2 = fakeContext({ sites: [candidate("flat", SITE), candidate("ridge", makeSite({ originZ: 900 }))] });
  mechaRun.setup(context2);
  context2.start();
  context2.uiAction("site:flat");
  assert.ok(context2.spawns.length >= 4);
  context2.disposeAll();
  assert.equal(context2.entitiesLeft, 0);
});
