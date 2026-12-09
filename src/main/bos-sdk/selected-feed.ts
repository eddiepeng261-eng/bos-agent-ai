import type { SdkFeed } from "./feeds";

/** A sparse list cannot prove deletion; keep one authoritative selection outside its LRU. */
export class SdkSelectedFeed {
  onUnread?: (feedId: string) => void;
  private value?: SdkFeed;
  private revision = 0;
  readonly unavailable = new Set<string>();
  constructor(private readonly resolve: (id: string) => string) {}
  get feed(): SdkFeed | undefined {
    return this.value;
  }
  set feed(value: SdkFeed | undefined) {
    this.revision++;
    const previous = this.value;
    if (value && value.is_archive !== 1)
      this.unavailable.delete(this.resolve(value.id));
    this.value = value && previous && this.resolve(previous.id) === this.resolve(value.id)
      ? { ...value, mark_unread: value.mark_unread ?? previous.mark_unread }
      : value;
  }
  replace(feed: SdkFeed): void {
    const previous = this.value;
    if (!previous || this.resolve(previous.id) !== feed.id) return;
    this.feed = feed;
    if (previous.mark_unread !== 1 && feed.mark_unread === 1)
      this.onUnread?.(feed.id);
  }
  remove(id: string): void {
    id = this.resolve(id);
    this.revision++;
    if (this.value && this.resolve(this.value.id) === id)
      this.value = undefined;
    this.unavailable.add(id);
    while (this.unavailable.size > 16)
      this.unavailable.delete(this.unavailable.values().next().value!);
  }
  /** Synchronize selection availability after an accepted archive command. */
  setArchived(id: string, archived: boolean | undefined): void {
    if (archived === undefined) return;
    if (archived) this.remove(id);
    else {
      // A read started before restoration must not hide the Feed again.
      this.revision++;
      this.unavailable.delete(this.resolve(id));
    }
  }
  /** Invalidate in-flight local-ID reads and clear stale misses after local->remote ID replacement. */
  replaced(payload: Readonly<Record<string, unknown>>): void {
    this.revision++;
    if (typeof payload.local_feed_id === "string")
      this.unavailable.delete(payload.local_feed_id);
    if (typeof payload.feed_id === "string")
      this.unavailable.delete(this.resolve(payload.feed_id));
  }
  async refresh(
    id: string,
    read: () => Promise<SdkFeed | undefined>,
    current: () => boolean,
  ): Promise<boolean> {
    const started = this.resolve(id);
    const revision = ++this.revision;
    try {
      const feed = await read();
      if (!current() || revision !== this.revision) return false;
      if (feed && feed.is_archive !== 1) {
        this.feed = feed;
        this.unavailable.delete(this.resolve(feed.id));
        this.unavailable.delete(started);
        return false;
      }
      // A local fake ID replaced mid-read cannot prove the canonical remote Feed disappeared.
      if (this.resolve(id) !== started) return false;
      this.remove(id);
      return true;
    } catch {
      return false;
    } // Read failures retain the last successful selection.
  }
}
