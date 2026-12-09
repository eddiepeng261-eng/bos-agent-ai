import type { SdkMessageRead, SdkMessageReadResult } from "../../shared/sdk-message-read";
import type { SdkConversationWindow } from "./conversation-window";
import type { SdkMessageReads } from "./message-reads";

/** Selected-window admission and bounded SDK unread refresh after a read command. */
export class SdkConversationReads {
  private stopped = false;
  private generation = 0;
  private task = 0;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly pending = new Set<Promise<unknown>>();
  constructor(
    private readonly window: SdkConversationWindow,
    private readonly sdk: SdkMessageReads | undefined,
    private readonly refresh: (feed: string) => Promise<void>,
  ) {}
  read(
    feed: string,
    request: SdkMessageRead,
    selected: () => Promise<void>,
  ): Promise<SdkMessageReadResult> {
    const operation = this.perform(feed, request, selected);
    this.pending.add(operation);
    void operation
      .finally(() => this.pending.delete(operation))
      .catch(() => {});
    return operation;
  }
  private async perform(
    feed: string,
    request: SdkMessageRead,
    selected: () => Promise<void>,
  ): Promise<SdkMessageReadResult> {
    if (!this.sdk) throw new Error("SDK read API unavailable");
    const generation = this.generation;
    const active = () => !this.stopped && generation === this.generation;
    const current = () => active() && this.window.canRead(feed, request);
    await selected();
    if (!current()) return "stale";
    const result = await this.sdk.read(
      feed, request.positions, request.bottom, selected, current,
    );
    if (result === "stale" || !active()) return result;
    const task = ++this.task;
    await this.refresh(feed);
    if (!active() || task !== this.task) return result;
    for (const delay of [80, 240]) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        if (!active() || task !== this.task) return;
        const sync = this.refresh(feed).catch(() => {});
        this.pending.add(sync);
        void sync.finally(() => this.pending.delete(sync));
      }, delay);
      this.timers.add(timer);
    }
    return result;
  }
  reset(): void {
    this.generation++;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
  async dispose(): Promise<void> {
    this.stopped = true;
    this.reset();
    await Promise.allSettled([...this.pending]);
  }
}
