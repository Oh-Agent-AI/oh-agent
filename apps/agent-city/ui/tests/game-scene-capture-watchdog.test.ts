import assert from "node:assert/strict";
import test from "node:test";
import { HostGameScenePort } from "../src/game/runtime/HostGameScenePort.ts";
import type { HostGameScenePortOptions } from "../src/engine/gamePort.ts";
import type { GameSelection } from "../src/game/runtime/GameScenePort.ts";

/** 桌面「穿环入口未完成场地准备」的代码侧防护（审计 §10）：host.capture 永不
 *  就绪时，acquireResult 必须以 unavailable/capture-timeout 显式失败并归还预留，
 *  而不是让 preparing 永久停留。迟到的 ready capture 按已释放路径归还资源。 */

const selection: GameSelection = { vehicle: "plane", activity: "practice" };

type CaptureRecord = { status: "ready"; capture: { release: () => void } };

function makeHost(overrides: Partial<HostGameScenePortOptions<Record<string, never>, object>> = {}) {
  const calls = { capture: 0, captureReleased: 0, ownership: 0, releasedCallbacks: 0 };
  const host: HostGameScenePortOptions<Record<string, never>, object> = {
    epoch: () => 1,
    isAlive: () => true,
    canAcquire: () => true,
    capture: async () => {
      calls.capture += 1;
      return { status: "ready", capture: { release: () => { calls.captureReleased += 1; }, isCurrent: () => true } };
    },
    captureReturnState: () => null,
    takeOwnership: () => { calls.ownership += 1; return true; },
    restoreReturnState: () => {},
    setFrameHook: () => {},
    attach: () => {},
    detach: () => {},
    setCamera: () => {},
    setAmbientCarsVisible: () => {},
    onReleased: () => { calls.releasedCallbacks += 1; },
    ...overrides,
  };
  return { calls, host };
}

test("a capture that never settles fails as capture-timeout and frees the reservation", async () => {
  let captures = 0;
  const { calls, host } = makeHost({
    capture: () => {
      captures += 1;
      // 只让第一次 capture 挂起；第二次立即就绪，验证预留确已归还。
      return captures === 1 ? new Promise<CaptureRecord>(() => {}) : Promise.resolve({ status: "ready" as const, capture: { release: () => { calls.captureReleased += 1; }, isCurrent: () => true } });
    },
    captureTimeoutMs: 25,
  });
  const port = new HostGameScenePort(host);
  const result = await port.acquireResult(selection, 1, new AbortController().signal);
  assert.equal(result.status, "unavailable");
  assert.equal(result.status === "unavailable" ? result.reason : "", "capture-timeout");
  // 预留已归还：紧随其后的 acquire 不应报 busy，而是正常走到 capture。
  const second = await port.acquireResult(selection, 2, new AbortController().signal);
  assert.equal(second.status, "ready");
  assert.equal(captures, 2);
});

test("a late ready capture after a timeout releases its resources", async () => {
  let finishCapture!: (value: CaptureRecord) => void;
  const { calls, host } = makeHost({
    capture: () => new Promise<CaptureRecord>((resolve) => { finishCapture = resolve; }),
    captureTimeoutMs: 20,
  });
  const port = new HostGameScenePort(host);
  const result = await port.acquireResult(selection, 1, new AbortController().signal);
  assert.equal(result.status, "unavailable");
  finishCapture({ status: "ready", capture: { release: () => { calls.captureReleased += 1; }, isCurrent: () => true } });
  // 让迟到的 continuation 跑完。
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.captureReleased, 1, "late capture must be released via the released-state path");
});

test("a normal capture completes well inside the watchdog and stays ready", async () => {
  const { calls, host } = makeHost({ captureTimeoutMs: 500 });
  const port = new HostGameScenePort(host);
  const result = await port.acquireResult(selection, 1, new AbortController().signal);
  assert.equal(result.status, "ready");
  assert.equal(calls.ownership, 1);
  if (result.status === "ready") result.lease.release();
});
