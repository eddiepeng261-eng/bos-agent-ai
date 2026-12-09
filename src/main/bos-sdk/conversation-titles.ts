import { sdkFeedTitle, type SdkCreatedFeed, type SdkFeeds } from "./feeds";
import type { OmpSessionIndexStore } from "../omp/session-index";

/** The SDK owns the title. Receipts only authorize one background rename. */
export class SdkConversationTitles {
  private readonly eligible = new Map<string, { name: string; generation: number }>();
  private readonly writes = new Map<string, Promise<void>>();

  constructor(
    private readonly index: OmpSessionIndexStore,
    private readonly feeds: SdkFeeds,
    private readonly resolve: (id: string) => string,
    private readonly generation: () => number,
    private readonly refresh: (id: string) => Promise<void>,
  ) {}

  created(feed: SdkCreatedFeed): void {
    if (this.eligible.has(feed.id)) return;
    this.eligible.set(feed.id, { name: feed.name, generation: this.generation() });
    if (this.eligible.size > 32)
      this.eligible.delete(this.eligible.keys().next().value!);
  }

  clear(): void {
    this.eligible.clear();
  }

  private target(id: string): string | undefined {
    return [...this.eligible.keys()].find(key => this.resolve(key) === id);
  }

  forget(feedId: string): void {
    const target = this.target(this.resolve(feedId));
    if (target) this.eligible.delete(target);
  }

  private write(id: string, operation: () => Promise<void>): Promise<void> {
    const key = [...this.writes.keys()].find(key => this.resolve(key) === id) ?? id;
    const pending = this.writes.get(key)?.catch(() => undefined) ?? Promise.resolve();
    const next = pending.then(operation).finally(() => {
      if (this.writes.get(key) === next) this.writes.delete(key);
    });
    this.writes.set(key, next);
    return next;
  }

  rename(feedId: string, name: string): Promise<void> {
    const id = this.resolve(feedId);
    const generation = this.generation();
    this.forget(id);
    return this.write(id, async () => {
      const current = () => generation === this.generation();
      if (!current()) throw new Error("SDK conversation identity expired");
      const currentId = this.resolve(feedId);
      if (!await this.feeds.update(currentId, { name }, current))
        throw new Error("SDK conversation identity expired");
      if (current()) await this.refresh(currentId);
    });
  }

  async automatic(sessionId: string, value: string, processCurrent: () => boolean): Promise<void> {
    const name = sdkFeedTitle(value.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " "))
      .slice(0, 50).replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
    if (!name || !processCurrent()) return;
    const record = await this.index.get(sessionId);
    if (!record?.sdkConversation || record.archivedAt || record.titleSource === "user") return;
    const id = this.resolve(record.sdkConversation.feedId);
    const key = this.target(id);
    const target = key && this.eligible.get(key);
    if (!key || !target || target.generation !== this.generation()) return;

    await this.write(id, async () => {
      const isCurrent = () => processCurrent() && target.generation === this.generation()
        && this.eligible.get(key) === target && this.resolve(key) === id;
      if (!isCurrent()) return;
      try {
        if (name === target.name) return;
        // Check against the actual SDK name immediately before updating it.
        const committed = await this.feeds.update(id, { name },
          feed => isCurrent() && feed.is_archive !== 1 && feed.name === target.name);
        if (committed && isCurrent()) await this.refresh(id);
      } finally {
        if (this.eligible.get(key) === target) this.eligible.delete(key);
      }
    });
  }
}
