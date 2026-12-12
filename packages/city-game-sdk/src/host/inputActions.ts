import { isRawPressed, resolveSemanticAction, type SemanticActionMapV1 } from "../api/actions";
import type { UnsubscribeV1 } from "../api/types";
import { GameSdkError } from "../protocol/errors";

export type SemanticActionHandlerV1 = (pressed: boolean, value: number) => void;

/**
 * Host-side semantic action state (RUN-02 W-F, SPEC §5.3).
 *
 * The tracker owns two things: the live value of an action (resolved from the
 * raw snapshot the host publishes) and the press/release edges relative to
 * the previous fixed step. It never reads a device and never reads a clock —
 * the raw snapshot and the step boundary are the host's to provide.
 *
 * "Pressed" means "not neutral": a digital action is pressed while it is
 * true, an analog action is pressed while its value is non-zero. A steer
 * that crosses from +1 to -1 therefore stays pressed — that is a direction
 * change, not a release.
 */
export class SemanticActionTrackerV1 {
  private readonly map: SemanticActionMapV1;
  private readonly snapshot: () => Readonly<Record<string, number | boolean>>;
  private readonly handlers = new Map<string, Set<SemanticActionHandlerV1>>();
  private readonly previous = new Map<string, number | boolean>();

  constructor(
    map: SemanticActionMapV1,
    snapshot: () => Readonly<Record<string, number | boolean>>,
  ) {
    this.map = map;
    this.snapshot = snapshot;
  }

  /** The current value of one action. An action the host did not map reads as
   * "no input" (0). */
  action(name: string): number | boolean {
    return resolveSemanticAction(this.map, this.snapshot(), name);
  }

  /** Whether the host's map binds this action at all (RUN-02 最终审核 P1-05).
   * `action()` cannot answer it: an unmapped action and a mapped action held at
   * neutral both read 0. */
  actionMapped(name: string): boolean {
    return typeof name === "string" && Object.prototype.hasOwnProperty.call(this.map, name);
  }

  /** Registers a press/release edge handler. */
  onAction(name: string, handler: SemanticActionHandlerV1): UnsubscribeV1 {
    if (typeof name !== "string" || name.length === 0 || name.length > 64) {
      throw new GameSdkError("game_argument_invalid", "onAction() expects an action name of 1..64 characters.");
    }
    if (typeof handler !== "function") {
      throw new GameSdkError("game_argument_invalid", "onAction() expects a handler function.");
    }
    let handlers = this.handlers.get(name);
    if (!handlers) {
      handlers = new Set<SemanticActionHandlerV1>();
      this.handlers.set(name, handlers);
    }
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
      if (handlers.size === 0) this.handlers.delete(name);
    };
  }

  /** Dispatches the edges that appeared since the previous fixed step. */
  step(): void {
    if (this.handlers.size === 0) return;
    const snapshot = this.snapshot();
    for (const [name, handlers] of [...this.handlers]) {
      const current = resolveSemanticAction(this.map, snapshot, name);
      const wasPressed = isRawPressed(this.previous.get(name));
      const isPressed = isRawPressed(current);
      if (isPressed !== wasPressed) {
        const value = typeof current === "boolean" ? (current ? 1 : 0) : current;
        for (const handler of [...handlers]) handler(isPressed, value);
      }
      this.previous.set(name, current);
    }
  }

  /** Drops every handler and every remembered edge; the run is over. */
  clear(): void {
    this.handlers.clear();
    this.previous.clear();
  }
}
