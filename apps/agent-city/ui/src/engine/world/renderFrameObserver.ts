/** Per-viewport bridge between a completed renderer call and scene receipts.
 * The engine must call presented() only after its canvas render succeeds.
 */
export class RenderFrameObserver {
  private frame = 0;
  private failure: string | null = null;
  private disposed = false;
  private readonly pending = new Set<{ resolve: (frame: number) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly timeoutMs = 10_000, private readonly onFrameRequested?: () => void) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error("scene_frame_timeout_invalid");
  }

  readonly requestFrame = (): Promise<number> => {
    if (this.disposed) return Promise.reject(new Error("scene_frame_observer_disposed"));
    if (this.failure) return Promise.reject(new Error(this.failure));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: setTimeout(() => {
        this.pending.delete(waiter);
        reject(new Error("scene_frame_timeout"));
      }, this.timeoutMs) };
      this.pending.add(waiter);
      this.onFrameRequested?.();
    });
  };

  /** Called after the actual render, never for animation scheduling or offscreen passes. */
  presented(): void {
    if (this.disposed || this.failure) return;
    if (this.frame === Number.MAX_SAFE_INTEGER) { this.suspend("scene_frame_counter_exhausted"); return; }
    this.frame += 1;
    for (const waiter of this.pending) {
      clearTimeout(waiter.timer);
      waiter.resolve(this.frame);
    }
    this.pending.clear();
  }

  /** Context loss, paused rendering or a render exception invalidates waiting observations. */
  suspend(reason = "scene_frame_unavailable"): void {
    if (this.disposed) return;
    this.failure = reason || "scene_frame_unavailable";
    this.rejectPending(this.failure);
  }

  /** Resume only after the owning renderer has recovered. */
  resume(): void { if (!this.disposed && this.frame < Number.MAX_SAFE_INTEGER) this.failure = null; }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rejectPending("scene_frame_observer_disposed");
  }

  private rejectPending(reason: string): void {
    for (const waiter of this.pending) { clearTimeout(waiter.timer); waiter.reject(new Error(reason)); }
    this.pending.clear();
  }
}
