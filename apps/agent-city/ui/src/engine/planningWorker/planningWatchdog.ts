/** The planning watchdog measures OBSERVED silence, never elapsed wall clock.
 *
 * The watchdog lives on the page's main thread, and the worker reports its
 * progress through that same thread. When the host's own background work
 * starves the main thread — the first-boot sync tick runs in the host process
 * while the City plans its first island — the worker's progress messages are
 * *queued*, not lost. A wall-clock deadline cannot tell "the worker stopped"
 * apart from "we were not able to look": on 2026-12-12 the host logged
 * `plugin_unresponsive` with `pulseAgeMs` up to 15233 for a visible City, and
 * the City then killed a healthy planner with `planning-worker-timeout`
 * (docs/CITY_GAME_FORMAL_RUNNER_RUN04_SPEC_2026-12-11.md §16.2-2).
 *
 * So the budget is spent by watchdog *ticks* — each tick is one second of a
 * main thread that was actually running — and never by elapsed time. A blocked
 * main thread costs the worker nothing; a worker that really stopped still
 * runs out of budget after the same number of observed seconds and still fails
 * with `planning-worker-timeout`. */
export const PLANNING_HEARTBEAT_TIMEOUT_MS = 30_000;
/** One watchdog tick per second of observed main-thread time. */
export const PLANNING_WATCHDOG_TICK_MS = 1_000;

/** Timer seam. Production uses the platform interval; a test drives the ticks
 * itself so no assertion depends on wall-clock sleeping. */
export type PlanningTicker = {
  setInterval: (handler: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
};

export const defaultPlanningTicker: PlanningTicker = {
  setInterval: (handler, ms) => setInterval(handler, ms),
  clearInterval: (handle) => { clearInterval(handle as number); },
};

export type PlanningWatchdog = {
  /** A progress message was observed: the observed-silence budget resets. */
  pulse: () => void;
  /** One watchdog tick. Returns true once the observed silence is spent. */
  tick: () => boolean;
  /** Observed silence so far, in ticks. */
  readonly silentTicks: number;
};

/** A watchdog budget is a number of observed ticks, not a number of seconds of
 * wall clock: `timeoutMs / tickMs` ticks must pass without a progress message
 * before the worker is declared hung. */
export function createPlanningWatchdog(options: { timeoutMs: number; tickMs?: number }): PlanningWatchdog {
  const tickMs = options.tickMs ?? PLANNING_WATCHDOG_TICK_MS;
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) throw new Error("invalid-planning-timeout");
  if (!Number.isFinite(tickMs) || tickMs <= 0) throw new Error("invalid-planning-watchdog-tick");
  let silentTicks = 0;
  return Object.freeze({
    pulse: () => { silentTicks = 0; },
    tick: () => {
      silentTicks += 1;
      return silentTicks * tickMs >= options.timeoutMs;
    },
    get silentTicks() { return silentTicks; },
  });
}
