/**
 * W-B：地形采样的单位契约与失败语义（RUN-02 SPEC F-44 / C-11 / I-3）。
 *
 * 公开世界面是米，引擎 `layout.terrain` 是布局单位；`createMetreTerrainSampler` 是宿主侧
 * 唯一的换算点。本测试钉住四件事：
 *
 *  1. **入参米**：采样器把米交给引擎前换算成布局单位，比例只取自比例尺单源。
 *  2. **返回米**：引擎给回布局高度，采样器换算成米。
 *  3. **往返无损**：`toMeters(m(v)) === v` 精确成立（米进米出，误差不得渗进玩法）。
 *  4. **失败显式**：坐标非法、地形面抛错、高度非有限，一律抛 `TerrainSampleError`；
 *     绝不能返回 0 高度让调用方把「采不到」读成「真实平地」。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { m, toMeters } from "@oh-agent/city-sdk/scale";
import {
  createMetreTerrainSampler,
  TerrainSampleError,
  type LayoutTerrainSurface,
} from "../src/game/codeGameHost/terrainSampler";

/** 记录引擎收到的坐标与返回固定高度的地形面（布局单位）。 */
function fakeTerrain(options: {
  height?: number;
  calls?: { x: number; z: number }[];
  buildable?: boolean;
  throwsOnHeight?: boolean;
  throwsOnBuildable?: boolean;
} = {}): LayoutTerrainSurface {
  return {
    height(x, z) {
      options.calls?.push({ x, z });
      if (options.throwsOnHeight) throw new Error("terrain surface offline");
      return options.height ?? 0;
    },
    buildable() {
      if (options.throwsOnBuildable) throw new Error("buildable offline");
      return options.buildable ?? true;
    },
  };
}

test("the sampler speaks metres in and metres out (unit boundary, C-3 / C-11)", () => {
  const calls: { x: number; z: number }[] = [];
  const sampler = createMetreTerrainSampler(fakeTerrain({ height: 30, calls }));

  const sample = sampler(100, -50);

  // 入参米 → 引擎布局单位（比例来自比例尺单源，不是硬编码 2）。
  assert.deepEqual(calls, [{ x: m(100), z: m(-50) }]);
  assert.equal(calls[0].x, 50);
  assert.equal(calls[0].z, -25);
  // 返回米：引擎给的是布局高度（1 单位 = 2 米，30 单位 = 60 米）。
  assert.equal(sample.height, toMeters(30));
  assert.equal(sample.height, 60);
  assert.deepEqual(sample.normal, [0, 1, 0]);
  assert.equal(sample.walkable, true);
});

test("the metre round trip is lossless for every sampled metre value", () => {
  const calls: { x: number; z: number }[] = [];
  const sampler = createMetreTerrainSampler(fakeTerrain({ calls }));
  for (const metres of [0, 1, -1, 12.5, -37.25, 1234.5]) {
    sampler(metres, -metres);
  }
  // 采样器交给引擎的布局单位再换回米，必须逐位相等。
  calls.forEach((call, index) => {
    const metres = [0, 1, -1, 12.5, -37.25, 1234.5][index];
    assert.equal(toMeters(call.x), metres);
    assert.equal(toMeters(call.z), -metres);
  });
});

test("the sampled height is the engine height in metres, never the raw layout height", () => {
  const sampler = createMetreTerrainSampler(fakeTerrain({ height: 7 }));
  const sample = sampler(0, 0);
  // 布局单位 7 = 14 米；原样返回 7 会被读成 7 米的地面。
  assert.notEqual(sample.height, 7);
  assert.equal(sample.height, 14);
});

test("invalid coordinates are rejected instead of sampled", () => {
  const sampler = createMetreTerrainSampler(fakeTerrain());
  for (const [x, z] of [[Number.NaN, 0], [0, Number.NaN], [Number.POSITIVE_INFINITY, 0], [0, Number.NEGATIVE_INFINITY]]) {
    assert.throws(
      () => sampler(x, z),
      (error: unknown) => error instanceof TerrainSampleError && error.code === "terrain_coordinates_invalid",
      `(${x}, ${z}) must be rejected`,
    );
  }
});

test("a failing terrain surface surfaces as an explicit error, never as height 0", () => {
  const sampler = createMetreTerrainSampler(fakeTerrain({ throwsOnHeight: true }));
  assert.throws(
    () => sampler(10, 10),
    (error: unknown) => error instanceof TerrainSampleError && error.code === "terrain_sample_failed",
  );
});

test("a non-finite engine height is rejected instead of becoming a metre height", () => {
  for (const height of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const sampler = createMetreTerrainSampler(fakeTerrain({ height }));
    assert.throws(
      () => sampler(0, 0),
      (error: unknown) => error instanceof TerrainSampleError && error.code === "terrain_height_invalid",
      `height ${height} must be rejected`,
    );
  }
});

test("walkability is passed through and never optimistic when it cannot be read", () => {
  const buildable = createMetreTerrainSampler(fakeTerrain({ buildable: false }));
  assert.equal(buildable(0, 0).walkable, false);

  const failing = createMetreTerrainSampler(fakeTerrain({ throwsOnBuildable: true }));
  assert.equal(failing(0, 0).walkable, false);
});
