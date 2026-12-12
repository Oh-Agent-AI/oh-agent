/**
 * RUN-04 W4-B/D4-03 候选 C:`mecha-run` 入口消费宿主注入的战场候选
 * (CityMechaSite),以「选择 doctrine → 结束回合」的最简动作面驱动规则内核,
 * 胜负由规则层判定。本测试用假 context 钉住入口合同:
 *  - ctx.battle 缺席/空候选 → 显式失败(I4-06),绝不默认开局;
 *  - 候选形状不对 → 显式失败;
 *  - 合法候选 → 生成对局、spawn 代理单位(机甲/boss/袭扰者)、战术相机入画;
 *  - end-turn 动作推进回合,规则层分出胜负后以对应 outcome 结束;
 *  - dispose 销毁全部临时实体(MVP-10)。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mechaRun } from "../src/run.ts";
import type { GameEventMapV2, GameEventTypeV2 } from "@oh-agent/city-game-sdk";

type Vec3 = readonly [number, number, number];

function makeSite() {
  const size = 10;
  const heights: number[][] = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => 2 + (x + y) * 0.5));
  const terrain: string[][] = Array.from({ length: size }, () => Array.from({ length: size }, () => "flat"));
  return {
    originX: 200, originZ: 300, yaw: 0, cellW: 8, cellD: 8,
    heights, terrain,
    buildings: [], blocked: [],
    mechs: [{ id: "Assault" as const, pos: { x: 1, y: 1 } }, { id: "Gunner" as const, pos: { x: 2, y: 2 } }],
    boss: { x: 8, y: 8 },
    raiders: [{ id: "raider-1", pos: { x: 7, y: 2 } }],
    spawnSpread: 0,
  };
}

type Recorded = { type: string; args: unknown[] };

/** 最小假 context:记录 spawn/update/destroy/finish/camera/ui 调用,转发事件。 */
function fakeContext(battleSites: unknown[] | null, events?: { emitPick?: unknown }) {
  const calls: Recorded[] = [];
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const entities: Record<string, { position?: Vec3 }> = {};
  const disposers: Array<() => void> = [];
  let finished: { outcome: string; reason: string } | null = null;
  let disposed = false;
  let actions: unknown = null;
  const context = {
    get disposed() { return disposed; },
    battle: battleSites === null ? undefined : {
      sites: () => battleSites,
    },
    camera: {
      follow: () => undefined,
      release: () => undefined,
      lookAt: () => undefined,
      setTactical: (view: unknown) => calls.push({ type: "tactical", args: [view] }),
    },
    ui: {
      setHud: () => undefined,
      setActions: (next: unknown) => { actions = next; },
    },
    entities: {
      spawn: (prefabId: string, transform: { position: Vec3 }) => {
        const id = `e${Object.keys(entities).length + 1}`;
        entities[id] = { position: transform.position };
        calls.push({ type: "spawn", args: [prefabId, id, transform.position] });
        return id;
      },
      update: (entityId: string, patch: { position?: Vec3 }) => {
        if (entities[entityId] && patch.position) entities[entityId].position = patch.position;
        calls.push({ type: "update", args: [entityId, patch.position] });
      },
      destroy: (entityId: string) => { delete entities[entityId]; },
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
    uiAction(action: string) { this.emit("ui.action", { action }); },
    onFixedUpdate(handler: (dt: number) => void) { calls.push({ type: "fixed", args: [handler] }); },
    fixed(dt = 1 / 60) {
      for (const call of calls) if (call.type === "fixed") (call.args[0] as (d: number) => void)(dt);
    },
    finish(outcome: string, reason: string) {
      if (finished) return;
      finished = { outcome, reason };
      disposed = true;
    },
    onDispose(handler: () => void) { disposers.push(handler); },
    get entitiesLeft() { return Object.keys(entities).length; },
    get finished() { return finished; },
    get actions() { return actions; },
    get calls() { return calls; },
    disposeAll() { for (const handler of disposers.splice(0)) handler(); },
  } as never;
  return context;
}

const SITE = makeSite();
const CANDIDATE = { id: "battle-site:flat", kind: "flat", payload: SITE };

test("mecha-run: absent battle face fails explicitly and never opens a match", () => {
  const context = fakeContext(null);
  mechaRun.setup(context);
  assert.equal(context.finished?.outcome, "failure");
  assert.equal(context.finished?.reason, "mecha_battle_site_missing");
  assert.equal(context.calls.filter((c) => c.type === "spawn").length, 0);
});

test("mecha-run: an invalid candidate payload fails explicitly", () => {
  const context = fakeContext([{ id: "battle-site:flat", kind: "flat", payload: { originX: "not-a-number" } }]);
  mechaRun.setup(context);
  assert.equal(context.finished?.reason, "mecha_battle_site_invalid");
});

test("mecha-run: a valid candidate opens the match, spawns proxy units and frames the board", () => {
  const context = fakeContext([CANDIDATE]);
  mechaRun.setup(context);
  assert.equal(context.finished, null, "合法候选不得直接结束");
  const spawns = context.calls.filter((c) => c.type === "spawn");
  // 标准机甲小队(3)+ boss + 袭扰者:代理实体数由内核铺开,D4-07 的
  // maxEntities ≥ 该数。至少要有己方机甲与 boss。
  assert.ok(spawns.length >= 4, `spawned ${spawns.length} proxy units`);
  const tactical = context.calls.filter((c) => c.type === "tactical");
  assert.equal(tactical.length, 1, "战术相机入画一次");
  const view = tactical[0].args[0] as { centerMeters: Vec3; radiusMeters: number };
  assert.ok(view.radiusMeters > 0, "战术相机必须有可视半径");
  assert.ok(context.actions, "动作表已声明");
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0, "退出销毁全部临时实体(MVP-10)");
});

test("mecha-run: end-turn drives a full rule turn and the rules decide the outcome", () => {
  const context = fakeContext([CANDIDATE]);
  mechaRun.setup(context);
  // 单回合内直接打到终局:持续 end-turn,由规则层判定胜负(烧到超时败或胜利)。
  for (let turn = 0; turn < 400 && !context.finished; turn += 1) {
    context.uiAction("end-turn");
    context.fixed();
    // 插值窗口:再泵 24 帧消化 presentation。
    for (let tick = 0; tick < 24; tick += 1) context.fixed();
  }
  assert.ok(context.finished, "回合推进必须以规则层判定收束");
  assert.equal(context.finished?.outcome, "failure", "无输入的自动规划在正常难度下不应获胜");
  assert.match(context.finished?.reason ?? "", /^mecha_/);
  context.disposeAll();
  assert.equal(context.entitiesLeft, 0);
});
