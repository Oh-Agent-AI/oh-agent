import test from "node:test";
import assert from "node:assert/strict";
import { defineGame } from "../src/api/defineGame";
import type { SemanticActionMapV1 } from "../src/api/actions";
import type { GameContextV1 } from "../src/api/types";
import { createGameTestWorld } from "../src/testing/headless";

/**
 * T-U6 (RUN-02 W-F / SPEC §5.3, D-8, I-8): the host owns the semantic
 * action map. A keyboard key and a gamepad control resolve to the **same**
 * action name, and the raw key codes stay readable through
 * `input.actions()` — so the existing `flightInputFrom` behaviour and its
 * tests are untouched.
 */

const INPUT_PERMISSIONS = ["input.read"] as const;

test("T-U6: keyboard and gamepad drive the same action name; raw key codes stay available", async () => {
  const world = createGameTestWorld();
  let context: GameContextV1 | undefined;
  const run = await world.launch(
    defineGame({
      id: "test.input.actions",
      setup(value) {
        context = value;
      },
    }),
    {
      manifestOverrides: { permissions: [...INPUT_PERMISSIONS], world: { requiredCapabilities: [] } },
    },
  );
  assert.ok(context);

  // Keyboard.
  run.host.setInput({ KeyW: 1 });
  assert.equal(context.input.action("throttle"), 1);
  assert.deepEqual(context.input.actions(), { KeyW: 1 }, "raw key codes stay readable");

  // Gamepad: the same action name, the same value.
  run.host.setInput({ GamepadTriggerRight: 1 });
  assert.equal(context.input.action("throttle"), 1);
  assert.deepEqual(context.input.actions(), { GamepadTriggerRight: 1 });

  // Directions and axes.
  run.host.setInput({ KeyS: 1 });
  assert.equal(context.input.action("throttle"), -1);
  run.host.setInput({ GamepadAxisX: -1 });
  assert.equal(context.input.action("steer"), -1);
  run.host.setInput({ GamepadAxisX: 0.5 });
  assert.equal(context.input.action("steer"), 0.5);
  run.host.setInput({ ArrowUp: 1 });
  assert.equal(context.input.action("pitch"), 1);

  // Digital actions read as booleans.
  run.host.setInput({ Space: 1 });
  assert.equal(context.input.action("brake"), true);
  run.host.setInput({ KeyR: 1 });
  assert.equal(context.input.action("reset"), true);
  run.host.setInput({});
  assert.equal(context.input.action("brake"), false);

  // An action the host never mapped reads as "no input", never as a guess.
  run.host.setInput({ KeyW: 1 });
  assert.equal(context.input.action("warp"), 0);
});

test("T-U6: onAction reports press and release edges relative to the previous fixed step", async () => {
  const world = createGameTestWorld();
  let context: GameContextV1 | undefined;
  const run = await world.launch(
    defineGame({
      id: "test.input.edges",
      setup(value) {
        context = value;
      },
    }),
    {
      manifestOverrides: { permissions: [...INPUT_PERMISSIONS], world: { requiredCapabilities: [] } },
    },
  );
  assert.ok(context);

  const events: Array<[boolean, number]> = [];
  const unsubscribe = context.input.onAction("throttle", (pressed, value) => {
    events.push([pressed, value]);
  });

  run.host.setInput({ KeyW: 1 });
  run.step();
  assert.deepEqual(events, [[true, 1]], "the rising edge fires once");

  run.step();
  assert.deepEqual(events, [[true, 1]], "a held action has no edge");

  run.host.setInput({});
  run.step();
  assert.deepEqual(events, [[true, 1], [false, 0]], "the falling edge fires once");

  unsubscribe();
  run.host.setInput({ KeyW: 1 });
  run.step();
  assert.deepEqual(events, [[true, 1], [false, 0]], "an unsubscribed handler stops hearing edges");
});

test("T-U6: the host configures the action map; the game only knows action names", async () => {
  const actionMap: SemanticActionMapV1 = Object.freeze({
    throttle: Object.freeze({ sources: Object.freeze([Object.freeze({ key: "KeyZ" })]) }),
  });
  const world = createGameTestWorld();
  let context: GameContextV1 | undefined;
  const run = await world.launch(
    defineGame({
      id: "test.input.map",
      setup(value) {
        context = value;
      },
    }),
    {
      actionMap,
      manifestOverrides: { permissions: [...INPUT_PERMISSIONS], world: { requiredCapabilities: [] } },
    },
  );
  assert.ok(context);

  run.host.setInput({ KeyW: 1 });
  assert.equal(context.input.action("throttle"), 0, "the default binding is gone");
  run.host.setInput({ KeyZ: 1 });
  assert.equal(context.input.action("throttle"), 1);
});

test("T-U6: the semantic layer reuses input.read and adds no permission of its own", async () => {
  const world = createGameTestWorld();
  let context: GameContextV1 | undefined;
  await world.launch(
    defineGame({
      id: "test.input.denied",
      setup(value) {
        context = value;
      },
    }),
    {
      manifestOverrides: { permissions: ["world.read"], world: { requiredCapabilities: [] } },
    },
  );
  assert.ok(context);

  const denied = { code: "game_permission_denied" };
  assert.throws(() => context.input.action("throttle"), denied);
  assert.throws(() => context.input.onAction("throttle", () => {}), denied);
});
