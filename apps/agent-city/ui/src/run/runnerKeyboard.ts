/** Physical key codes are the stable, locale-independent input names exposed to
 * a formal Code Game. Only currently pressed keys are sent, bounded to the
 * Host's 32-key input limit. W/Up also expose `thrust`; Space/Enter expose
 * `confirm`. These aliases are stable across keyboard layouts and releases. */
const KEY_CODE = /^(?:Key[A-Z]|Digit[0-9]|Arrow(?:Up|Down|Left|Right)|Space|Enter|Escape|ShiftLeft|ShiftRight|ControlLeft|ControlRight|AltLeft|AltRight|Backspace)$/;
const MAX_KEYS = 32;

export function createRunnerKeyboard(send: (actions: Readonly<Record<string, boolean>>) => void) {
  const pressed = new Set<string>();
  const snapshot = () => {
    const actions: Record<string, boolean> = Object.fromEntries([...pressed].map(code => [code, true]));
    if (pressed.has("KeyW") || pressed.has("ArrowUp")) actions.thrust = true;
    if (pressed.has("Space") || pressed.has("Enter")) actions.confirm = true;
    return actions;
  };
  const publish = () => send(snapshot());
  return {
    update(code: string, down: boolean): boolean {
      if (!KEY_CODE.test(code)) return false;
      if (down) {
        if (pressed.has(code)) return true;
        pressed.add(code);
        if (Object.keys(snapshot()).length > MAX_KEYS) { pressed.delete(code); return false; }
      } else if (!pressed.delete(code)) return false;
      publish();
      return true;
    },
    clear(): void {
      if (!pressed.size) return;
      pressed.clear();
      publish();
    },
  };
}
