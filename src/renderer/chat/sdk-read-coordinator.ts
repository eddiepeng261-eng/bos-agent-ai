import type {
  ReadSdkMessages,
  SdkMessageRead,
} from "../../shared/sdk-message-read";

type ReadSnapshot = Pick<SdkMessageRead, "sessionId" | "window">;

function sameScope(a: ReadSnapshot, b: ReadSnapshot): boolean {
  return a.sessionId === b.sessionId && a.window.scope === b.window.scope;
}

/** One mounted conversation owns one bounded read batch; no durable UI state. */
export class SdkReadCoordinator {
  private timer?: ReturnType<typeof setTimeout>;
  private inFlight = false;
  private stopped = false;
  private readonly succeeded = new Set<number>();
  private bottomKey = "";
  private expired?: ReadSnapshot;

  constructor(
    private readonly observe: () => SdkMessageRead | null,
    private readonly send: ReadSdkMessages,
    private readonly failed: () => void,
    private readonly delay = 120,
  ) {}
  schedule(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.delay);
  }
  pause(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
  dispose(): void {
    this.stopped = true;
    this.pause();
  }

  private async flush(): Promise<void> {
    if (this.stopped || this.inFlight) return;
    const view = this.observe();
    if (!view) return;
    if (
      this.expired && sameScope(view, this.expired) &&
      view.window.version <= this.expired.window.version
    ) return;
    const positions = [...new Set(view.positions)]
      .filter((position) => !this.succeeded.has(position))
      .slice(0, 256);
    const bottomKey = `${view.window.scope}:${view.window.version}:${view.window.tailPosition}`;
    const bottom = view.bottom && this.bottomKey !== bottomKey;
    if (!positions.length && !bottom) return;
    this.inFlight = true;
    let scheduleNext = false;
    try {
      const result = await this.send({ ...view, positions, bottom });
      if (this.stopped) return;
      if (result !== "stale") {
        for (const position of positions) this.succeeded.add(position);
        // Keep memory bounded even in a very long mounted transcript.
        while (this.succeeded.size > 8192)
          this.succeeded.delete(this.succeeded.values().next().value!);
      }
      if (result === "read") {
        if (bottom) this.bottomKey = bottomKey;
        scheduleNext = true;
      } else {
        this.expired = { sessionId: view.sessionId, window: view.window };
        // The newer snapshot may have arrived while IPC was still in flight.
        const latest = this.observe();
        scheduleNext = !!latest && sameScope(latest, view) &&
          latest.window.version > view.window.version;
      }
    } catch {
      if (!this.stopped) this.failed();
      // Retry only after a fresh visibility/scroll/data observation.
    } finally {
      this.inFlight = false;
      if (scheduleNext && !this.stopped) this.schedule();
    }
  }
}
