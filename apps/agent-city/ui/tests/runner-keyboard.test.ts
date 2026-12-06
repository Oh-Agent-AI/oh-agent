import test from "node:test";
import assert from "node:assert/strict";
import { createRunnerKeyboard } from "../src/run/runnerKeyboard.ts";

test("formal runner delivers physical key states and clears held keys", () => {
  const updates: Readonly<Record<string, boolean>>[] = [];
  const keyboard = createRunnerKeyboard(actions => updates.push(actions));
  assert.equal(keyboard.update("KeyW", true), true);
  assert.equal(keyboard.update("ArrowUp", true), true);
  assert.deepEqual(updates.at(-1), { KeyW: true, ArrowUp: true, thrust: true });
  keyboard.update("KeyW", true);
  assert.equal(updates.length, 2, "repeat does not flood updates");
  keyboard.update("KeyW", false);
  assert.deepEqual(updates.at(-1), { ArrowUp: true, thrust: true });
  keyboard.clear();
  assert.deepEqual(updates.at(-1), {});
  keyboard.clear();
  assert.equal(updates.length, 4);
  assert.equal(keyboard.update("Tab", true), false, "Tab remains available for focus navigation");
  assert.equal(keyboard.update("arbitrary-input", true), false);
});

test("formal runner never exceeds host input key budget", () => {
  let latest: Readonly<Record<string, boolean>> = {};
  const keyboard = createRunnerKeyboard(actions => { latest = actions; });
  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") keyboard.update(`Key${letter}`, true);
  for (let digit = 0; digit < 10; digit++) keyboard.update(`Digit${digit}`, true);
  assert.equal(Object.keys(latest).length, 32);
  assert.equal(keyboard.update("ArrowLeft", true), false);
  keyboard.update("KeyA", false);
  assert.equal(keyboard.update("ArrowLeft", true), true);
  assert.equal(Object.keys(latest).length, 32);
});

test("aliases stay active while either bound key remains held", () => {
  let latest: Readonly<Record<string, boolean>> = {};
  const keyboard = createRunnerKeyboard(actions => { latest = actions; });
  keyboard.update("Enter", true);
  keyboard.update("Space", true);
  keyboard.update("Enter", false);
  assert.equal(latest.confirm, true);
  keyboard.update("Space", false);
  assert.deepEqual(latest, {});
});
