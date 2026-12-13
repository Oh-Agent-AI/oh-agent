import test from "node:test";
import assert from "node:assert/strict";
import { createCityShape } from "../src/engine/cityPlan.ts";
import { ARID_DUNES_CITY_WORLD_V1, cityWorldBuildConfig } from "../src/engine/cityWorldProfile.ts";
import { runPlanningJob, type PlanningWorkerPort } from "../src/engine/planningWorker/planningJob.ts";
import { createPlanningWatchdog, PLANNING_HEARTBEAT_TIMEOUT_MS, PLANNING_WATCHDOG_TICK_MS,
  type PlanningTicker } from "../src/engine/planningWorker/planningWatchdog.ts";
import { PLANNING_PROTOCOL_VERSION, type PlanningParameters, type PlanningRequest } from "../src/engine/planningWorker/planningProtocol.ts";
import { createPlanningWorkLedger, PLANNING_WORK_UNITS, type PlanningWorkCounts } from "../src/engine/planner/operationBudget.ts";

/** 首启规划心跳饿死（RUN-04 §16.2-2，2026-12-12 真机）：宿主首启同步的 CPU 抢占
 * 饿死了 City 网页里规划 worker 的 30 秒心跳，健康的规划被判成 hung。宿主同场
 * 记录 plugin_unresponsive（pulseAgeMs 最高 15233，页面可见）——被饿的是页面主
 * 线程，不是 worker：worker 的进度消息只是排在队列里没人取。 */

const unlimitedLimits = (): PlanningWorkCounts =>
  Object.fromEntries(PLANNING_WORK_UNITS.map(unit => [unit, Number.MAX_SAFE_INTEGER])) as PlanningWorkCounts;

const planningParameters = (): PlanningParameters => {
  const seed = 20261117;
  const config = cityWorldBuildConfig(ARID_DUNES_CITY_WORLD_V1, createCityShape(seed));
  return { seed, tier: 1, coastal: null, biome: config.biome, geographyGenerator: config.geographyGenerator,
    geographyOptions: config.geographyOptions, limits: unlimitedLimits() } as PlanningParameters;
};

type FakeWorker = { port: PlanningWorkerPort; request: () => PlanningRequest | undefined; deliver: (message: unknown) => void };

function fakeWorker(): FakeWorker {
  let request: PlanningRequest | undefined;
  const port: PlanningWorkerPort = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage: (message) => { request = message; },
    terminate: () => {},
  };
  return { port, request: () => request, deliver: (message) => { port.onmessage?.({ data: message }); } };
}

/** A watchdog tick source the test drives itself — no assertion sleeps. */
function manualTicker(): { ticker: PlanningTicker; tick: () => void } {
  let handler: (() => void) | undefined;
  return {
    ticker: { setInterval: (next) => { handler = next; return 1; }, clearInterval: () => { handler = undefined; } },
    tick: () => { if (!handler) throw new Error("watchdog-tick-not-scheduled"); handler(); },
  };
}

const progressMessage = (request: PlanningRequest) => ({
  version: PLANNING_PROTOCOL_VERSION, requestId: request.requestId, status: "progress",
  workBudget: { limits: request.parameters.limits,
    consumed: Object.fromEntries(PLANNING_WORK_UNITS.map(unit => [unit, 0])) as Record<string, number> },
});

/** Replaces the monotonic clock so a test can move wall clock without waiting. */
async function withFakeClock(run: (advance: (ms: number) => void) => Promise<void>): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(globalThis.performance, "now");
  let nowMs = 0;
  Object.defineProperty(globalThis.performance, "now", { configurable: true, value: () => nowMs });
  try { await run(ms => { nowMs += ms; }); }
  finally {
    if (original) Object.defineProperty(globalThis.performance, "now", original);
    else delete (globalThis.performance as { now?: unknown }).now;
  }
}

test("the watchdog budget is spent by observed ticks, not by elapsed wall clock", () => {
  const watchdog = createPlanningWatchdog({ timeoutMs: PLANNING_HEARTBEAT_TIMEOUT_MS });
  const ticks = PLANNING_HEARTBEAT_TIMEOUT_MS / PLANNING_WATCHDOG_TICK_MS;
  for (let observed = 1; observed < ticks; observed += 1) {
    assert.equal(watchdog.tick(), false, "observed tick " + observed + " must not exhaust the budget");
  }
  assert.equal(watchdog.tick(), true, "the last observed second exhausts the budget");
});

test("an observed progress message resets the watchdog budget", () => {
  const watchdog = createPlanningWatchdog({ timeoutMs: 3000, tickMs: 1000 });
  assert.equal(watchdog.tick(), false);
  assert.equal(watchdog.tick(), false);
  watchdog.pulse();
  assert.equal(watchdog.silentTicks, 0);
  assert.equal(watchdog.tick(), false);
  assert.equal(watchdog.tick(), false);
  assert.equal(watchdog.tick(), true);
});

test("a main thread blocked past the deadline does not kill a healthy planning worker", async () => {
  await withFakeClock(async (advance) => {
    const worker = fakeWorker();
    const { ticker, tick } = manualTicker();
    const job = runPlanningJob(planningParameters(), { signal: new AbortController().signal,
      workerFactory: () => worker.port, ticker });
    const request = worker.request()!;
    // The host first-boot sync tick starves the page main thread for 40s. The one
    // watchdog tick that finally runs sees a 40s old heartbeat — under a wall-clock
    // deadline that killed a healthy planner as "hung".
    advance(40_000);
    tick();
    // The worker kept reporting all along; the page observes it after the stall.
    worker.deliver(progressMessage(request));
    worker.deliver({ version: PLANNING_PROTOCOL_VERSION, requestId: request.requestId,
      status: "failed", reason: "planning-outcome-failed" });
    const result = await job;
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "planning-outcome-failed", "a stalled page must not kill a healthy worker");
  });
});

test("a planner that never reports progress still fails as planning-worker-timeout", async () => {
  const worker = fakeWorker();
  const { ticker, tick } = manualTicker();
  const job = runPlanningJob(planningParameters(), { signal: new AbortController().signal,
    workerFactory: () => worker.port, ticker });
  const ticks = PLANNING_HEARTBEAT_TIMEOUT_MS / PLANNING_WATCHDOG_TICK_MS;
  for (let observed = 0; observed < ticks; observed += 1) tick();
  const result = await job;
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "planning-worker-timeout", "a hung planner must still fail as a timeout");
});

test("the work ledger checkpoints on a wall-clock heartbeat, not only on the work count", () => {
  let clock = 0;
  const checkpoints: number[] = [];
  const ledger = createPlanningWorkLedger(unlimitedLimits(), () => false,
    snapshot => { checkpoints.push(snapshot.consumed.candidate); }, { heartbeatMs: 1000, now: () => clock });
  ledger.spend("stage", { candidate: 1 });
  assert.equal(checkpoints.length, 1, "the first charge checkpoints");
  clock = 500;
  ledger.spend("stage", { candidate: 1 });
  assert.equal(checkpoints.length, 1, "no heartbeat before the interval elapsed");
  clock = 1500;
  ledger.spend("stage", { candidate: 1 });
  assert.equal(checkpoints.length, 2, "the heartbeat fires once the interval elapsed");
});

test("without a heartbeat policy the ledger keeps its work-count cadence", () => {
  let checkpoints = 0;
  const ledger = createPlanningWorkLedger(unlimitedLimits(), () => false, () => { checkpoints += 1; });
  ledger.spend("stage", { candidate: 1 });
  assert.equal(checkpoints, 1);
  for (let charge = 1; charge < 50000; charge += 1) ledger.spend("stage", { candidate: 1 });
  assert.equal(checkpoints, 1, "no checkpoint before 50k work units");
  ledger.spend("stage", { candidate: 1 });
  assert.equal(checkpoints, 2, "the 50001st charge checkpoints");
});
