import test from "node:test";
import assert from "node:assert/strict";
import { defineGame } from "../src/api/defineGame";
import type { GameContextV1 } from "../src/api/types";
import type { RunClockV1 } from "../src/host/types";
import { createGameTestWorld } from "../src/testing/headless";

/**
 * T-U5 (RUN-02 W-F / SPEC §5.3, I-6, D-4): the run clock belongs to the host.
 *
 * It advances with the **real wall interval** — a slow frame advances it
 * once, not once per fixed step — it never goes backwards, it keeps running
 * while the run is paused, and `nowMs()` keeps its diagnostics-only meaning
 * (an absolute reading, unusable for win/lose decisions).
 */

const READ_PERMISSIONS = ["world.read"] as const;

test("T-U5: activeRunMs advances with the wall interval, not with the fixed step", async () => {
  let wall = 1_000;
  const nowMs = (): number => wall;
  const world = createGameTestWorld();
  let context: GameContextV1 | undefined;
  const run = await world.launch(
    defineGame({
      id: "test.clock.active",
      setup(value) {
        context = value;
      },
    }),
    {
      nowMs,
      manifestOverrides: { permissions: [...READ_PERMISSIONS], world: { requiredCapabilities: [] } },
    },
  );
  assert.ok(context);
  assert.equal(context.clock.activeRunMs(), 0, "the run clock starts at the run start");

  // A slow frame: 250 ms of wall time, exactly one fixed step.
  wall = 1_250;
  run.step();
  assert.equal(context.clock.activeRunMs(), 250);

  // Ten more fixed steps without wall time passing must not move the clock.
  run.step(10);
  assert.equal(context.clock.activeRunMs(), 250);
  assert.notEqual(
    context.clock.activeRunMs(),
    250 + 10 * (1 / 60) * 1_000,
    "the run clock must not jump with the fixed step",
  );

  // A wall clock that jumps backwards never drags the run clock back.
  wall = 1_100;
  assert.equal(context.clock.activeRunMs(), 250);
});

test("T-U5: nowMs() keeps its diagnostics meaning", async () => {
  let wall = 5_000;
  const nowMs = (): number => wall;
  const world = createGameTestWorld();
  let context: GameContextV1 | undefined;
  await world.launch(
    defineGame({
      id: "test.clock.now",
      setup(value) {
        context = value;
      },
    }),
    {
      nowMs,
      manifestOverrides: { permissions: [...READ_PERMISSIONS], world: { requiredCapabilities: [] } },
    },
  );
  assert.ok(context);

  wall = 5_400;
  assert.equal(context.clock.nowMs(), 5_400, "nowMs() stays the absolute wall reading");
  assert.equal(context.clock.activeRunMs(), 400, "activeRunMs() is run-relative");
  assert.notEqual(context.clock.nowMs(), context.clock.activeRunMs());
});

test("T-U5: a paused run keeps following the wall clock (D-4)", async () => {
  let wall = 1_000;
  const nowMs = (): number => wall;
  const world = createGameTestWorld();
  let context: GameContextV1 | undefined;
  const run = await world.launch(
    defineGame({
      id: "test.clock.pause",
      setup(value) {
        context = value;
      },
    }),
    {
      nowMs,
      manifestOverrides: { permissions: [...READ_PERMISSIONS], world: { requiredCapabilities: [] } },
    },
  );
  assert.ok(context);

  run.host.pause();
  wall = 2_000;
  assert.equal(context.clock.activeRunMs(), 1_000, "a suspended window still burns run time");
});

test("T-U5: the host-injected run clock is authoritative", async () => {
  const runClock: RunClockV1 = { elapsedMs: () => 4_321 };
  const world = createGameTestWorld();
  let context: GameContextV1 | undefined;
  await world.launch(
    defineGame({
      id: "test.clock.injected",
      setup(value) {
        context = value;
      },
    }),
    {
      runClock,
      nowMs: () => 999_999,
      manifestOverrides: { permissions: [...READ_PERMISSIONS], world: { requiredCapabilities: [] } },
    },
  );
  assert.ok(context);
  assert.equal(context.clock.activeRunMs(), 4_321);
});
