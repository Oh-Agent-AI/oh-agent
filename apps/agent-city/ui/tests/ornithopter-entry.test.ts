import test from "node:test";
import assert from "node:assert/strict";
import { ornithopterEntryMessage } from "../src/game/runtime/ornithopterEntry";

test("the prototype entry reports success only after an accepted practice", () => {
  assert.equal(ornithopterEntryMessage(true, null), "已进入扑翼飞行原型（preset 驱动）。");
  assert.equal(ornithopterEntryMessage(false, "entry_rejected"), "无法进入扑翼飞行原型：entry_rejected");
  assert.equal(ornithopterEntryMessage(false, new Error("camera_busy")), "无法进入扑翼飞行原型：camera_busy");
});

test("an unknown practice failure is not presented as entry success", () => {
  const message = ornithopterEntryMessage(false, undefined);
  assert.match(message, /无法进入扑翼飞行原型/);
  assert.doesNotMatch(message, /已进入扑翼飞行原型（preset 驱动）/);
});
