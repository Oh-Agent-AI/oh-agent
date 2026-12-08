/**
 * P0（#73 审查）：货架轮询的「只认最新」加载器。
 *
 * - 每次发起请求取一个递增的 generation；响应回来时只有 generation 仍是最新、
 *   且没被 invalidate 过才落到 state。晚到的旧响应（例如停止之前发出的轮询，
 *   在停止之后才返回 activeRunId）直接丢弃，不会把「停止」按钮翻回「启动」。
 * - 定时轮询不重叠：已有请求在飞时，非强制的 refresh 直接跳过。
 * - 用户操作（启动/停止/停用/安装）开始时 invalidate()，完成后 refresh({force:true})：
 *   操作前发出的所有轮询都作废，操作后的强制刷新一定是最终状态。
 */
export interface LatestOnlyLoader {
  /** 发起一次加载；force=false 时若已有请求在飞则跳过。 */
  refresh(options?: { force?: boolean }): Promise<void>;
  /** 作废所有在飞请求（它们的结果与错误都不会再被应用）。 */
  invalidate(): void;
  /** 组件卸载：之后的任何响应都不再应用。 */
  dispose(): void;
  readonly inFlight: boolean;
}

export function createLatestOnlyLoader<T>(
  load: () => Promise<T>,
  apply: (value: T) => void,
  onError: (reason: unknown) => void,
): LatestOnlyLoader {
  let generation = 0;
  let pending: number | null = null;
  let disposed = false;
  const current = (mine: number): boolean => !disposed && mine === generation;
  return {
    get inFlight() { return pending !== null; },
    async refresh(options) {
      if (disposed) return;
      if (!options?.force && pending !== null) return;
      const mine = ++generation;
      pending = mine;
      try {
        const value = await load();
        if (current(mine)) apply(value);
      } catch (reason) {
        if (current(mine)) onError(reason);
      } finally {
        if (pending === mine) pending = null;
      }
    },
    invalidate() {
      generation += 1;
      pending = null;
    },
    dispose() {
      disposed = true;
      generation += 1;
      pending = null;
    },
  };
}
