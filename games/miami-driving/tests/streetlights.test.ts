import test from "node:test";
import assert from "node:assert/strict";
import {
  CAR_LAMP_COUNT_MAX,
  CAR_LAMP_FADE_FAR,
  CAR_LAMP_FADE_NEAR,
  clearCarStreetLamps,
  createMiamiStreetLights,
  lampWarmChroma,
  lampWarmOutput,
  lampWarmth,
  updateCarStreetLamps,
} from "../src/StreetLights.ts";
import type { StreetLampBudget } from "../src/StreetLights.ts";

/** N5 解析街灯通道（PR-08 streetLights 随包）随包语义钉：warm-up 曲线性质（自引擎
 * cityLightBudget.budgetProblems 迁来）、通道注入面恒等、每帧选取/清零与交叉淡化带。 */

// N4 预算锚点与引擎 LIGHT_BUDGET.street 同值（强度单源在引擎，经 update 注入）。
const BUDGET: StreetLampBudget = { analyticCd: 900, warmStrike: [1.0, 0.3, 0.36], warmWorking: [1.0, 0.47, 0.13], warmthFloor: 0.35 };

test("warm-up curve keeps determinism, concavity and exact endpoints", () => {
  const floor = lampWarmth(3.7, BUDGET.warmthFloor);
  assert.ok(floor >= BUDGET.warmthFloor && floor <= 1, "lamp warmth hash must land in [floor, 1]");
  assert.equal(lampWarmth(3.7, BUDGET.warmthFloor), floor, "same seed must hash to the same warmth");
  assert.ok(lampWarmOutput(0.35) > 0.5 && lampWarmOutput(0.35) < 0.65, "warm-up output curve keeps its concavity");
  assert.deepEqual([...lampWarmChroma(1, BUDGET.warmStrike, BUDGET.warmWorking)], [...BUDGET.warmWorking], "full warm-up lands on the working chroma");
  assert.deepEqual([...lampWarmChroma(0, BUDGET.warmStrike, BUDGET.warmWorking)], [...BUDGET.warmStrike], "strike warm-up lands on the strike chroma");
});

test("channel exposes the shared material injection face with stable identity", () => {
  const channel = createMiamiStreetLights();
  const a = channel.litUniforms();
  const b = channel.litUniforms();
  assert.equal(a.uCarLampP.value, b.uCarLampP.value, "lamp position uniforms share one object across materials");
  assert.equal(a.uCarLampCount.value, b.uCarLampCount.value, "lamp count uniform shares one object across materials");
  assert.equal(channel.litDeclarations.includes(`#define CAR_LAMP_MAX ${CAR_LAMP_COUNT_MAX}`), true, "declarations pin the lamp budget define");
  assert.equal(channel.litDeclarations.includes("uniform vec4 uCarLampP[CAR_LAMP_MAX];"), true, "declarations declare the lamp uniform arrays");
  assert.equal(channel.litFragmentAdd("vW", "vN").includes("carStreetLight(vW, normalize(vN))"), true, "fragment add honors the caller's world varyings");
  assert.equal(channel.poolFadeUniforms().uPoolFadeOn.value, 0, "sticker pools stay unlocked before driving mode");
  assert.deepEqual([channel.poolFadeBand.near, channel.poolFadeBand.far], [CAR_LAMP_FADE_NEAR, CAR_LAMP_FADE_FAR], "fade band matches the analytic light fade constants");
});

test("per-frame update selects the nearest lamps and clear releases them", () => {
  const channel = createMiamiStreetLights();
  const positions = channel.litUniforms().uCarLampP.value as Array<{ x: number; y: number; z: number; w: number }>;
  const lamps = [
    { x: 0, z: 0, hx: 0, hy: 8, hz: 0, nx: 1, nz: 0, seed: 1, tier: 1 },
    { x: 5, z: 0, hx: 5, hy: 8, hz: 0, nx: 1, nz: 0, seed: 2, tier: 0.6 },
    { x: 500, z: 0, hx: 500, hy: 8, hz: 0, nx: 1, nz: 0, seed: 3, tier: 1 },
  ];
  updateCarStreetLamps(lamps, 0, 0, 1, BUDGET);
  assert.equal(channel.litUniforms().uCarLampCount.value, 3, "every given lamp joins the roster below the cap");
  assert.ok(positions[0].w > 0, "nearest lamp carries luminance");
  assert.ok(positions[0].w > positions[1].w, "warm-up tier scales luminance");
  assert.equal((channel.poolFadeUniforms().uPoolFadeOn as { value: number }).value, 1, "sticker pools yield inside the fade band while driving");
  clearCarStreetLamps();
  assert.equal(channel.litUniforms().uCarLampCount.value, 0, "clear zeroes the analytic lamps");
  assert.equal((channel.poolFadeUniforms().uPoolFadeOn as { value: number }).value, 0, "clear restores the sticker pools");
  updateCarStreetLamps(lamps, 0, 0, 0, BUDGET);
  assert.equal(channel.litUniforms().uCarLampCount.value, 0, "daytime keeps every analytic lamp off");
});

test("the roster caps at CAR_LAMP_COUNT_MAX nearest lamps", () => {
  const channel = createMiamiStreetLights();
  const lamps = Array.from({ length: 40 }, (_, i) => ({ x: i * 30, z: 0, hx: i * 30, hy: 8, hz: 0, nx: 1, nz: 0, seed: i, tier: 1 }));
  updateCarStreetLamps(lamps, 0, 0, 1, BUDGET);
  assert.equal(channel.litUniforms().uCarLampCount.value, CAR_LAMP_COUNT_MAX, "only the nearest CAR_LAMP_COUNT_MAX lamps participate");
});

test("selection is deterministic and stable for a fixed camera", () => {
  const channel = createMiamiStreetLights();
  const lamps = Array.from({ length: 300 }, (_, i) => ({ x: (i % 20) * 30, z: Math.floor(i / 20) * 30, hx: 0, hy: 8, hz: 0, nx: 1, nz: 0, seed: i * 1.37, tier: 1 }));
  const positions = channel.litUniforms().uCarLampP.value as Array<{ x: number; y: number; z: number; w: number }>;
  const axes = channel.litUniforms().uCarLampD.value as Array<{ x: number; y: number; z: number; w: number }>;
  const snapshot = () => JSON.stringify({ p: positions.slice(0, CAR_LAMP_COUNT_MAX), d: axes.slice(0, CAR_LAMP_COUNT_MAX) });
  updateCarStreetLamps(lamps, 42, -7, 1, BUDGET);
  const first = snapshot();
  updateCarStreetLamps(lamps, 42, -7, 1, BUDGET);
  assert.equal(snapshot(), first, "same camera and plan must write the same uniform values");
  assert.ok(CAR_LAMP_FADE_NEAR < CAR_LAMP_FADE_FAR, "fade band is an ordered annulus");
});
