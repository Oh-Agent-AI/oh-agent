import test from "node:test";
import assert from "node:assert/strict";
import { KeyboardInput } from "../src/game/runtime/KeyboardInput.ts";

/**
 * F07 的 WebView 侧守卫（2026-12-02）：窗口失焦/页面隐藏时必须清空按住的键，
 * 不能把“转向还按着”带出游戏窗口。桌面验收里这一步靠 Cmd-Tab 观察，这里把
 * 状态机钉住：失焦→clear + onInterrupt("focus-lost")，隐藏→clear + "host-hidden"。
 *
 * 用最小 window/document 桩代替 DOM（本仓库测试跑在 Node，无 jsdom）。
 */
class FakeEvents {
  readonly handlers = new Map<string, Set<(event: unknown) => void>>();
  addEventListener(type: string, handler: (event: unknown) => void) {
    const set = this.handlers.get(type) ?? new Set();
    set.add(handler);
    this.handlers.set(type, set);
  }
  removeEventListener(type: string, handler: (event: unknown) => void) {
    this.handlers.get(type)?.delete(handler);
  }
  dispatch(type: string, event: unknown = {}) {
    for (const handler of [...(this.handlers.get(type) ?? [])]) handler(event);
  }
}

type Input = { forward: boolean; left: boolean };

function harness() {
  const windowStub = new FakeEvents();
  const documentStub = Object.assign(new FakeEvents(), { visibilityState: "visible" as string, activeElement: null });
  const previous = { window: (globalThis as any).window, document: (globalThis as any).document, HTMLElement: (globalThis as any).HTMLElement };
  (globalThis as any).window = windowStub;
  (globalThis as any).document = documentStub;
  (globalThis as any).HTMLElement = class HTMLElement {};
  const interrupts: string[] = [];
  const input = new KeyboardInput<Input>({
    keys: { KeyW: "forward", KeyA: "left" },
    emptyInput: () => ({ forward: false, left: false }),
    isFocused: () => true,
    onInterrupt: reason => interrupts.push(reason),
  });
  const restore = () => {
    (globalThis as any).window = previous.window;
    (globalThis as any).document = previous.document;
    (globalThis as any).HTMLElement = previous.HTMLElement;
  };
  return { windowStub, documentStub, input, interrupts, restore };
}

const keyEvent = (code: string, extra: Record<string, unknown> = {}) => ({
  code, key: code.replace("Key", "").toLowerCase(), repeat: false, metaKey: false, ctrlKey: false, altKey: false,
  isComposing: false, keyCode: 0, target: null, preventDefault() {}, stopImmediatePropagation() {}, ...extra,
});

test("窗口失焦释放按住的键，并上报 focus-lost", () => {
  const h = harness();
  try {
    h.input.attach();
    h.windowStub.dispatch("keydown", keyEvent("KeyW"));
    assert.equal(h.input.snapshot().forward, true);
    h.windowStub.dispatch("blur");
    assert.deepEqual(h.input.snapshot(), { forward: false, left: false });
    assert.deepEqual(h.interrupts, ["focus-lost"]);
    // 失焦后再按 F 键也必须能重新建立输入（状态机没有被卡死）。
    h.windowStub.dispatch("keydown", keyEvent("KeyA"));
    assert.equal(h.input.snapshot().left, true);
  } finally {
    h.restore();
  }
});

test("页面隐藏释放按键并上报 host-hidden；修饰键组合不产生持键", () => {
  const h = harness();
  try {
    h.input.attach();
    h.windowStub.dispatch("keydown", keyEvent("KeyW"));
    h.documentStub.visibilityState = "hidden";
    h.documentStub.dispatch("visibilitychange");
    assert.deepEqual(h.input.snapshot(), { forward: false, left: false });
    assert.deepEqual(h.interrupts, ["host-hidden"]);
    h.documentStub.visibilityState = "visible";
    h.windowStub.dispatch("keydown", keyEvent("KeyW", { metaKey: true }));
    assert.equal(h.input.snapshot().forward, false, "Cmd 组合键不能变成持键");
  } finally {
    h.restore();
  }
});

test("detach 清空状态并移除监听", () => {
  const h = harness();
  try {
    h.input.attach();
    h.windowStub.dispatch("keydown", keyEvent("KeyW"));
    h.input.detach();
    assert.deepEqual(h.input.snapshot(), { forward: false, left: false });
    h.windowStub.dispatch("keydown", keyEvent("KeyW"));
    assert.equal(h.input.snapshot().forward, false, "detach 后不再接收 window 事件");
  } finally {
    h.restore();
  }
});
