/**
 * 独立 Preview 的启动轮询核心：消费一次排队构建后，其原始启动错误必须保留。
 * 空队列提示只允许在从未成功受理任何构建时出现，否则下一次轮询会把真实错误
 * 覆盖成误导性的「没有可启动的已排队 Code Game 构建」（回归见
 * tests/preview-launch-poller.test.ts，真机验收 2026-12-05）。
 */
export function createPreviewLaunchPoller(input: Readonly<{
  startNextPreview: () => Promise<boolean>;
  onAccepted?: () => void;
  onEmptyQueue: () => void;
  onError: (error: unknown) => void;
}>): { poll: () => Promise<void> } {
  let busy = false;
  let started = false;
  return {
    async poll() {
      if (busy) return;
      busy = true;
      try {
        const accepted = await input.startNextPreview();
        if (accepted) {
          started = true;
          input.onAccepted?.();
        } else if (!started) input.onEmptyQueue();
      } catch (error) {
        // The queued build has already been consumed. Keep its original error
        // instead of replacing it with an empty-queue message on the next poll.
        started = true;
        input.onError(error);
      } finally {
        busy = false;
      }
    },
  };
}
