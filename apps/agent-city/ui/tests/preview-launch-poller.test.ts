import test from "node:test";
import assert from "node:assert/strict";
import { createPreviewLaunchPoller } from "../src/preview/previewLaunchPoller.ts";

// 独立 Preview 的启动轮询回归（真机验收 2026-12-05）：排队构建被消费后抛出的
// 原始启动错误必须在后续轮询里保留；空队列提示只允许在从未受理任何构建时
// 出现，否则原始错误会被覆盖成「没有可启动的已排队 Code Game 构建」。

test("a consumed build keeps its original launch error on later polls", async () => {
  let polls = 0;
  const errors: string[] = [];
  const emptyQueuePolls: number[] = [];
  const poller = createPreviewLaunchPoller({
    startNextPreview: async () => {
      polls += 1;
      if (polls === 1) throw new Error("finish() requires a running game (status preparing).");
      return false;
    },
    onEmptyQueue: () => emptyQueuePolls.push(polls),
    onError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
  });

  await poller.poll();
  await poller.poll();
  await poller.poll();

  assert.deepEqual(errors, ["finish() requires a running game (status preparing)."]);
  assert.deepEqual(emptyQueuePolls, []);
});

test("an accepted build suppresses the empty-queue hint on later polls", async () => {
  let polls = 0;
  const emptyQueuePolls: number[] = [];
  const poller = createPreviewLaunchPoller({
    startNextPreview: async () => {
      polls += 1;
      return polls === 1;
    },
    onEmptyQueue: () => emptyQueuePolls.push(polls),
    onError: () => assert.fail("a started run must not surface launch errors"),
  });

  await poller.poll();
  await poller.poll();
  await poller.poll();

  assert.deepEqual(emptyQueuePolls, []);
});

test("a never-accepted queue reports the empty-queue hint once per idle poll", async () => {
  const emptyQueuePolls: number[] = [];
  const poller = createPreviewLaunchPoller({
    startNextPreview: async () => false,
    onEmptyQueue: () => emptyQueuePolls.push(1),
    onError: () => assert.fail("an idle queue must not surface launch errors"),
  });

  await poller.poll();
  await poller.poll();

  assert.equal(emptyQueuePolls.length, 2);
});

test("a successful retry clears the preceding launch error", async () => {
  let polls = 0;
  let error: unknown = null;
  const launchError = new Error("launch failed");
  const poller = createPreviewLaunchPoller({
    startNextPreview: async () => {
      if (++polls === 1) throw launchError;
      return polls === 3;
    },
    onAccepted: () => { error = null; },
    onEmptyQueue: () => assert.fail("the prior launch already consumed a build"),
    onError: (nextError) => { error = nextError; },
  });
  await poller.poll();
  await poller.poll();
  assert.equal(error, launchError);
  await poller.poll();
  await poller.poll();
  assert.equal(error, null);
});
