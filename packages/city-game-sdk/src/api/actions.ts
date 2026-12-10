/**
 * Semantic input actions (RUN-02 W-F, SPEC §5.3 / D-8 / I-8).
 *
 * The **host owns the mapping** from physical controls to gameplay actions: a
 * keyboard code, a gamepad axis and a touch control all resolve to the same
 * action name, so a game never reads a device and never hard-codes a key.
 * The raw key codes stay available through `input.actions()` — the semantic
 * layer is an addition, never a replacement, so the existing
 * `flightInputFrom` behaviour and its tests stay untouched.
 *
 * This module is pure: no clock, no filesystem, no device access. The raw
 * input namespace is host-defined; the SDK never interprets a device name.
 */

/** One raw input source bound to a semantic action. */
export type SemanticActionSourceV1 = Readonly<{
  /** Raw input key as the host publishes it (keyboard code, gamepad axis,
   * gamepad button). */
  readonly key: string;
  /** Sign of the contribution. `+1` (the default) maps a positive raw value
   * to a positive contribution, `-1` mirrors it — that is how a stick pulled
   * left and a "left" key resolve to the same action value. */
  readonly sign?: 1 | -1;
}>;

/** How one action name is derived from the raw snapshot. */
export type SemanticActionBindingV1 = Readonly<{
  /** Analog sources: keyboard keys, gamepad axes. Their signed values add up
   * and the sum is clamped to [-1, 1]. */
  readonly sources?: readonly SemanticActionSourceV1[];
  /** Digital sources: buttons. A pressed button contributes +1 to an analog
   * action; an action with only buttons reads as a boolean. */
  readonly buttons?: readonly string[];
}>;

/** Host-owned action map: action name → binding. */
export type SemanticActionMapV1 = Readonly<Record<string, SemanticActionBindingV1>>;

/** The default action names (SPEC §5.3). The host may configure its own map. */
export const DEFAULT_SEMANTIC_ACTION_NAMES_V1 = [
  "throttle",
  "steer",
  "pitch",
  "roll",
  "brake",
  "reset",
] as const;
export type SemanticActionNameV1 = (typeof DEFAULT_SEMANTIC_ACTION_NAMES_V1)[number];

/**
 * The default map: a keyboard binding and a gamepad binding for every
 * action, so both devices drive the same action name. The gamepad keys are
 * the host's raw namespace — the City adapter decides which keys it
 * publishes, and may replace the whole map.
 */
export const DEFAULT_SEMANTIC_ACTION_MAP_V1: SemanticActionMapV1 = Object.freeze({
  throttle: Object.freeze({
    sources: Object.freeze([
      Object.freeze({ key: "KeyW" }),
      Object.freeze({ key: "KeyS", sign: -1 }),
      Object.freeze({ key: "GamepadTriggerRight" }),
      Object.freeze({ key: "GamepadTriggerLeft", sign: -1 }),
    ]),
  }),
  steer: Object.freeze({
    sources: Object.freeze([
      Object.freeze({ key: "KeyD" }),
      Object.freeze({ key: "KeyA", sign: -1 }),
      Object.freeze({ key: "GamepadAxisX" }),
    ]),
  }),
  pitch: Object.freeze({
    sources: Object.freeze([
      Object.freeze({ key: "ArrowUp" }),
      Object.freeze({ key: "ArrowDown", sign: -1 }),
      Object.freeze({ key: "GamepadAxisY" }),
    ]),
  }),
  roll: Object.freeze({
    sources: Object.freeze([
      Object.freeze({ key: "KeyE" }),
      Object.freeze({ key: "KeyQ", sign: -1 }),
      Object.freeze({ key: "GamepadAxisRoll" }),
    ]),
  }),
  brake: Object.freeze({ buttons: Object.freeze(["Space", "GamepadButtonA"]) }),
  reset: Object.freeze({ buttons: Object.freeze(["KeyR", "GamepadButtonB"]) }),
});

/**
 * Resolves one action against the current raw snapshot.
 *
 * - An action with only buttons is digital and reads as a boolean.
 * - An action with sources is analog and reads as a number in [-1, 1]: the
 *   signed contributions add up and the sum is clamped.
 * - An action the host did not map reads as "no input" (0) — never as a
 *   fabricated value.
 */
export function resolveSemanticAction(
  map: SemanticActionMapV1,
  snapshot: Readonly<Record<string, number | boolean>>,
  name: string,
): number | boolean {
  const binding = map[name];
  if (!binding) return 0;
  const sources = binding.sources ?? [];
  const buttons = binding.buttons ?? [];
  if (sources.length === 0) {
    return buttons.some((key) => isRawPressed(snapshot[key]));
  }
  let total = 0;
  for (const source of sources) {
    total += clampUnit(signedContribution(snapshot[source.key], source.sign ?? 1));
  }
  for (const key of buttons) {
    if (isRawPressed(snapshot[key])) total += 1;
  }
  return clampUnit(total);
}

/** True when a raw value counts as "pressed". */
export function isRawPressed(value: number | boolean | undefined): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return false;
}

/** The numeric value of a raw input, normalized to [-1, 1]. */
export function rawActionValue(value: number | boolean): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  return clampUnit(value);
}

function signedContribution(raw: number | boolean | undefined, sign: 1 | -1): number {
  if (raw === undefined) return 0;
  const magnitude = rawActionValue(raw);
  return sign === -1 ? -magnitude : magnitude;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value > 1) return 1;
  if (value < -1) return -1;
  return value;
}
