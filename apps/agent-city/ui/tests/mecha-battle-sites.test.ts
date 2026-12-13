// ui-host 在模块顶层访问 window.parent；node 测试先放一个最小 stub。
const stubWindow: Record<string, unknown> = {};
stubWindow.parent = stubWindow;
(globalThis as { window?: unknown }).window = stubWindow;

import assert from "node:assert/strict";
import { test } from "node:test";
import type { CityEngine } from "../src/engine/CityEngine.ts";
import type { CityWorldHeaderV1 } from "@oh-agent/city-sdk/contracts";
import type { BattleSiteCandidateV1 } from "@oh-agent/city-game-sdk";
import {
  deriveMechaBattleSites, projectFrozenBattleSiteLayout, FROZEN_LOT_BUDGET,
  type MechaBattleSiteLayoutV1, type MechaBattleSiteSourceV1,
} from "../src/run/mechaBattleSites.ts";

/**
 * RUN-04 W4-A(D4-03 候选 C)宿主侧战场候选:
 *  - D-1 回归:派生必须把布局的真实地面车行道(layout.roadEdges)交给选址管线,
 *    并带正确的 options 形参——旧实现把 {} 错当成 roads、options 落空,搜索一跑
 *    就 TypeError,候选永远是空表(再被上游吞成「没有战场」);
 *  - 派生批次绑定冻结快照头身份(H3/I4-08),失败显式(绝不静默降级)。
 */

const SLOT_IDS = ["in-a", "in-b", "in-c"] as const;

function syntheticLayout(roadEdges: readonly unknown[]): MechaBattleSiteLayoutV1 {
  return {
    // 一马平川:高度处处 4。候选窗口必然落在种子周围,横贯 z∈[385,415] 的
    // 车行道带必然穿过窗口——路面涂色可据此判定 roads 真的进了管线。
    terrain: { height: () => 4, slope: () => 0 },
    districts: [{
      slots: new Map(SLOT_IDS.map((id, index) => [id, { x: 400 + index * 12, z: 400 + index * 12, width: 6, depth: 6 }])),
      grounds: new Map(SLOT_IDS.map((id) => [id, 4])),
    }],
    contextBuildings: [],
    roadEdges: roadEdges as MechaBattleSiteLayoutV1["roadEdges"],
  };
}

const CROSSING_ROAD = [{
  id: "band", from: "west", to: "east", width: 30, kind: "arterial" as const,
  points: [{ x: -4000, z: 400 }, { x: 4000, z: 400 }],
}];

function syntheticEngine(currentLayout: unknown = null): Pick<CityEngine, "currentModel"> {
  return {
    currentModel: {
      buildings: SLOT_IDS.map((id) => ({ id, footprint: 6, height: 8 })),
    },
    currentLayout,
  } as unknown as Pick<CityEngine, "currentModel">;
}

const roadCells = (candidates: readonly BattleSiteCandidateV1[]): number =>
  candidates.reduce((sum, site) => sum + (site.payload.terrain as string[][])
    .flat().filter((kind) => kind === "road").length, 0);

test("D-1 regression: derivation runs the real search with the layout's road edges", async () => {
  const layout = syntheticLayout(CROSSING_ROAD);
  const candidates = await deriveMechaBattleSites(syntheticEngine(), { layout });
  // 旧实现在这里以 TypeError 告终(第三参 {} 占了 roads 的位,options 落空),
  // 候选永远是空表;现在必须真实选出战场。
  assert.ok(candidates.length > 0, "a flat synthetic city must yield at least the flat candidate");
  for (const site of candidates) {
    assert.match(site.id, /^battle-site:(?:flat|shore|ridge|alley)$/);
    assert.ok(["flat", "shore", "ridge", "alley"].includes(site.kind));
  }
  assert.ok(candidates.length <= 5);
  // 车行道真的进了管线:横贯种子带的道路把窗口内的格子涂成 road。
  assert.ok(roadCells(candidates) > 0, "road cells must be painted from layout.roadEdges");
});

test("the same layout without road edges paints no road cells", async () => {
  const layout = syntheticLayout([]);
  const candidates = await deriveMechaBattleSites(syntheticEngine(), { layout });
  assert.ok(candidates.length > 0);
  assert.equal(roadCells(candidates), 0, "no roads supplied, no road cells invented");
});

test("a city without a model derives no candidates (explicit empty result)", async () => {
  const layout = syntheticLayout(CROSSING_ROAD);
  const engine = { currentModel: null } as unknown as Pick<CityEngine, "currentModel">;
  assert.deepEqual(await deriveMechaBattleSites(engine, { layout }), []);
});

const HEADER = {
  cityId: "city:one", cityRevision: 7, snapshotDigest: "sha256:abc",
} as CityWorldHeaderV1;

test("the derivation callback gets the frozen layout and the batch binds the snapshot header identity", async () => {
  const { deriveBattleSiteBatchV1 } = await import("../src/game/codeGameHost/codeGameRunV2");
  const layout = syntheticLayout(CROSSING_ROAD);
  const view = { stub: true };
  const engine = { currentLayout: layout };
  const derived: readonly BattleSiteCandidateV1[] = [{ id: "battle-site:flat", kind: "flat", payload: { originX: 0 } }];
  const batch = await deriveBattleSiteBatchV1({
    header: HEADER, layout, view, engine,
    derive: async (frozen) => {
      assert.equal(frozen.layout, layout, "the callback must see the layout frozen into the snapshot");
      assert.equal(frozen.view, view);
      return derived;
    },
  });
  assert.ok(batch);
  assert.deepEqual(batch.world, { cityId: "city:one", cityRevision: 7, snapshotDigest: "sha256:abc" });
  assert.equal(batch.sites, derived);
});

test("an empty derivation is an explicit no-battle result, not an error", async () => {
  const { deriveBattleSiteBatchV1 } = await import("../src/game/codeGameHost/codeGameRunV2");
  const layout = syntheticLayout(CROSSING_ROAD);
  const batch = await deriveBattleSiteBatchV1({
    header: HEADER, layout, view: {}, engine: { currentLayout: layout },
    derive: async () => [],
  });
  assert.equal(batch, undefined);
});

test("a rejecting callback fails the run with mecha_battle_site_derivation_failed and the bounded cause", async () => {
  const { deriveBattleSiteBatchV1 } = await import("../src/game/codeGameHost/codeGameRunV2");
  const layout = syntheticLayout(CROSSING_ROAD);
  await assert.rejects(
    deriveBattleSiteBatchV1({
      header: HEADER, layout, view: {}, engine: { currentLayout: layout },
      derive: async () => { throw new Error("roads exploded"); },
    }),
    /mecha_battle_site_derivation_failed: roads exploded/,
  );
});

test("a layout that changed during derivation is an explicit failure, never a silent reuse", async () => {
  const { deriveBattleSiteBatchV1 } = await import("../src/game/codeGameHost/codeGameRunV2");
  const layout = syntheticLayout(CROSSING_ROAD);
  const engine = { currentLayout: layout };
  await assert.rejects(
    deriveBattleSiteBatchV1({
      header: HEADER, layout, view: {}, engine,
      derive: async () => {
        engine.currentLayout = syntheticLayout([]); // 派生期间世界换了
        return [{ id: "battle-site:flat", kind: "flat", payload: {} }];
      },
    }),
    /mecha_battle_site_world_changed_during_derivation/,
  );
});

/**
 * RUN-04.4 回归(修复方向 ①:宿主侧把冻结城市的建筑集合投影成
 * MechaBattleSiteLayoutV1):
 *  - Runner 形状(0 街区 / 0 地块 / 0 背景楼 + 骨架路)必须能派生战场;
 *  - 真的一件建筑都没有时,仍然**显式**失败(空候选表 ⇒ ctx.battle 缺席),
 *    绝不为了「能开局」凭空造楼;
 *  - CityApp 形状(模型自带街区)的老路径原样不变。
 */

/** 街区地块:计划层产物,与会话模型无关(Runner 的 isolatedDraft 底座也有)。 */
const RUNNER_LOTS = (() => {
  const parcels: Array<{ id: string; x: number; z: number; yaw: number; width: number; depth: number }> = [];
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      parcels.push({
        id: `lot:${row}:${column}`,
        x: 400 + column * 14.4,
        z: 400 + row * 16,
        yaw: 0,
        width: 7.2,
        depth: 8,
      });
    }
  }
  return parcels;
})();

/** Runner 形状:没有街区、没有地块、没有背景楼,只有骨架路与街区地块。 */
function runnerShapedLayout(overrides: Partial<MechaBattleSiteSourceV1> = {}): MechaBattleSiteSourceV1 {
  return {
    // 高度 4:选址管线把 h < 0.05 读成水面,平地必须高于它。
    terrain: { height: () => 4, slope: () => 0 },
    districts: [],
    contextBuildings: [],
    roadEdges: CROSSING_ROAD as MechaBattleSiteSourceV1["roadEdges"],
    core: { x: 407.2, z: 424 },
    blocks: [{ x: 407.2, z: 424, parcels: RUNNER_LOTS }],
    ...overrides,
  };
}

const siteBuildings = (site: BattleSiteCandidateV1): Array<{ id: string }> =>
  (site.payload.buildings as Array<{ id: string }> | undefined) ?? [];

test("RUN-04.4 regression: the Runner shape (no districts, no slots, no context buildings) derives a site", async () => {
  const layout = runnerShapedLayout();
  assert.equal(layout.districts.length, 0, "the Runner base has no districts");
  assert.equal(layout.contextBuildings.length, 0, "the Runner base has no context buildings");
  const candidates = await deriveMechaBattleSites(syntheticEngine(), { layout });
  assert.ok(candidates.length > 0, "the Runner shape must yield at least one battle site");
  const lotIds = new Set(RUNNER_LOTS.map((lot) => lot.id));
  for (const site of candidates) {
    const buildings = siteBuildings(site);
    assert.ok(buildings.length >= 2, "a battle site needs at least two buildings");
    for (const building of buildings) {
      assert.ok(lotIds.has(building.id), "the battlefield must stand on the frozen city lots");
    }
  }
});

test("RUN-04.4 regression: a city with nothing to derive still fails explicitly", async () => {
  const layout = runnerShapedLayout({ blocks: [] });
  assert.deepEqual(await deriveMechaBattleSites(syntheticEngine(), { layout }), [],
    "no building set means no candidate — never an invented battlefield");
  const { deriveBattleSiteBatchV1 } = await import("../src/game/codeGameHost/codeGameRunV2");
  const batch = await deriveBattleSiteBatchV1({
    header: HEADER, layout, view: {}, engine: { currentLayout: layout },
    derive: async () => deriveMechaBattleSites(syntheticEngine(), { layout }),
  });
  assert.equal(batch, undefined, "an empty candidate table means no ctx.battle — the game fails explicitly");
});

test("the CityApp shape (model-backed districts) keeps its own slots", async () => {
  const layout = syntheticLayout(CROSSING_ROAD);
  const projected = projectFrozenBattleSiteLayout(layout);
  assert.equal(projected.districts, layout.districts, "model-backed districts are used as-is");
  const candidates = await deriveMechaBattleSites(syntheticEngine(), { layout });
  assert.ok(candidates.length > 0);
  const slotIds = new Set<string>(SLOT_IDS);
  for (const site of candidates) {
    for (const building of siteBuildings(site)) {
      assert.ok(slotIds.has(building.id), "the CityApp battlefield still stands on the session lots");
    }
  }
});

test("the frozen lot projection is deterministic and bounded", () => {
  const lots = Array.from({ length: 120 }, (_, index) => ({
    id: `lot:${index}`, x: index, z: index, yaw: 0, width: 7.2, depth: 8,
  }));
  const layout = runnerShapedLayout({ blocks: [{ x: 0, z: 0, parcels: lots }], core: { x: 0, z: 0 } });
  const first = projectFrozenBattleSiteLayout(layout);
  const second = projectFrozenBattleSiteLayout(layout);
  assert.equal(first.districts.length, 1);
  assert.equal(first.districts[0]!.slots.size, FROZEN_LOT_BUDGET);
  assert.deepEqual([...first.districts[0]!.slots.keys()], [...second.districts[0]!.slots.keys()]);
});
