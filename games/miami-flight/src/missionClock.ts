/**
 * Mission clock for the formal run (F23): advances by max(wall elapsed, game
 * elapsed) since the first fixed step, credited once. A slow frame that runs
 * several fixed steps back-to-back therefore credits its wall gap once (not
 * once per step), and a fast/simulated host never falls behind the fixed step.
 */
export type MissionClock = Readonly<{ advance: (dtSeconds: number) => number }>;

export function createMissionClock(nowMs: () => number): MissionClock {
  let startMs: number | null = null;
  let gameSeconds = 0;
  let creditedSeconds = 0;
  return {
    advance(dtSeconds: number): number {
      const step = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
      const now = nowMs();
      if (startMs === null) startMs = now - step * 1000;
      gameSeconds += step;
      const wallSeconds = Number.isFinite(now) ? Math.max(0, (now - startMs) / 1000) : 0;
      const target = Math.max(gameSeconds, wallSeconds);
      const delta = Math.max(0, target - creditedSeconds);
      creditedSeconds = Math.max(creditedSeconds, target);
      return delta;
    },
  };
}
