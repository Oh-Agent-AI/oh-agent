import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { flightParamsFor, initialSimState, stepFlight, PHYSICS_VERSION, VEHICLE_PHYSICS_VERSION } from "../src/FlightSimulation";
import { EMPTY_INPUT, type FlightInputState } from "../src/types";

// GR-04 行为等价基线（迁移 SPEC §11）：digest 基线取自
// `git show cd1e954a:apps/agent-city/ui/src/game/FlightSimulation.ts`（迁移前引擎内核原件，
// 由 tests/flight-baseline/FlightSimulation.baseline.ts 逐字节副本实测：固定参数
// flightParamsFor(300) + 固定出生点 + 6 相位输入脚本循环 + dt=1/60 × 900 tick，
// 每 30 tick 对九字段状态做 canonical JSON 采样，30 个采样行的 sha256）。
// 数值或机制单侧漂移会在这里失败；不许以「视觉一致」替代本对比。
const GR04_BASELINE_DIGEST = "cd12142d54860bf58d81c44fac9ffff7a5626918b1fae89715e1498f720175b2";

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  if (typeof value === "number") return Number(value.toPrecision(12)).toString();
  return JSON.stringify(value);
}

const DT = 1 / 60;
const STEPS = 900;
const SAMPLE_EVERY = 30;

/** 输入脚本：6 种操纵状态循环（加速/减速/左右转/爬升/俯冲组合），覆盖全部输入通道。 */
function scriptedInput(step: number): FlightInputState {
  const phase = Math.floor(step / 60) % 6;
  const base = { ...EMPTY_INPUT };
  if (phase === 0) return { ...base, throttleUp: true, turnRight: true };
  if (phase === 1) return { ...base, throttleUp: true };
  if (phase === 2) return { ...base, turnLeft: true, pitchUp: true };
  if (phase === 3) return { ...base, pitchDown: true };
  if (phase === 4) return { ...base, throttleDown: true, turnRight: true };
  return base;
}

function runKernel(): { digest: string; samples: number } {
  const params = flightParamsFor(300);
  let state = initialSimState({ x: 0, y: 40, z: 0, heading: 0.3 }, params);
  const hasher = createHash("sha256");
  let samples = 0;
  for (let step = 0; step < STEPS; step++) {
    state = stepFlight(state, scriptedInput(step), DT, params);
    if (step % SAMPLE_EVERY === 0) {
      hasher.update(canonicalJson([state.x, state.y, state.z, state.heading, state.speed, state.turnRate, state.verticalSpeed, state.bank, state.simTime]));
      samples++;
    }
  }
  return { digest: hasher.digest("hex"), samples };
}

test("GR-04: the package flight kernel reproduces the pre-migration engine trajectory digest", () => {
  assert.equal(PHYSICS_VERSION, 1, "physics version must not drift in a pure migration");
  assert.equal(VEHICLE_PHYSICS_VERSION, 2);
  const { digest, samples } = runKernel();
  assert.equal(samples, 30);
  assert.equal(digest, GR04_BASELINE_DIGEST, "fixed-step trajectory digest must equal the pre-migration engine kernel");
});
