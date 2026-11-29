import test from "node:test";
import assert from "node:assert/strict";
import { RenderFrameObserver } from "../src/engine/world/renderFrameObserver";

test("observers resolve only for their own completed frames", async () => {
  const a = new RenderFrameObserver();
  const b = new RenderFrameObserver();
  const first = a.requestFrame();
  const alsoFirst = a.requestFrame();
  const other = b.requestFrame();
  a.presented();
  assert.equal(await first, 1);
  assert.equal(await alsoFirst, 1);
  b.presented();
  assert.equal(await other, 1);
  const second = a.requestFrame();
  a.presented();
  assert.equal(await second, 2);
  a.dispose(); b.dispose();
});

test("context loss, recovery, timeout and dispose never invent frames", async () => {
  const observer = new RenderFrameObserver(10);
  const failed = observer.requestFrame();
  observer.suspend("context_lost");
  await assert.rejects(failed, /context_lost/);
  await assert.rejects(observer.requestFrame(), /context_lost/);
  observer.presented();
  observer.resume();
  await assert.rejects(observer.requestFrame(), /scene_frame_timeout/);
  const recovered = observer.requestFrame();
  observer.presented();
  assert.equal(await recovered, 1);
  const closed = observer.requestFrame();
  observer.dispose();
  await assert.rejects(closed, /scene_frame_observer_disposed/);
  observer.resume();
  await assert.rejects(observer.requestFrame(), /scene_frame_observer_disposed/);
});
