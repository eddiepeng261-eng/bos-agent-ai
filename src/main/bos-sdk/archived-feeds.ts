import { randomUUID } from "node:crypto";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import type { BosSdk } from "./service";
import type { SdkFeed } from "./feeds";
import type { SdkArchiveState } from "../../shared/sdk-conversations";

const PAGE_SIZE = 20;
/** Main owns the loaded SDK prefix; workspace snapshots/events publish its read-only projection. */
export class SdkArchivedFeeds {
  diagnostics?: Pick<HostDiagnosticsAdapter, "recordFailure">;
  private rows: readonly SdkFeed[] = [];
  private total = 0;
  private wanted = PAGE_SIZE;
  private active = false;
  private dirty = true;
  private version = 0;
  private generation = 0;
  private stopped = false;
  private pending?: Promise<void>;
  private readonly operations = new Set<Promise<void>>();
  private readonly updates = new Map<string, Promise<void>>();
  private status: SdkArchiveState["status"] = "loading";
  get feeds(): readonly SdkFeed[] {
    return this.rows;
  }
  get state(): SdkArchiveState {
    return {
      generation: this.generation,
      status: this.status,
      total: this.total,
      hasMore: this.rows.length < this.total,
      loadingMore: !!this.pending && this.rows.length > 0,
    };
  }
  constructor(
    private readonly sdk: Pick<BosSdk, "feeds" | "feedIds">,
    private readonly changed: () => void,
  ) {}
  invalidate(): void {
    this.version++;
    this.dirty = true;
  }
  /** An update to an already loaded archive row does not change its position. */
  replace(feed: SdkFeed): boolean {
    const previous = this.rows.find(row => row.id === feed.id);
    if (!previous) return false;
    if (feed.is_archive !== 1) {
      this.rows = this.rows.filter(row => row !== previous);
      this.total = Math.max(0, this.total - 1);
      this.invalidate();
      return false;
    }
    this.rows = this.rows.map(row => row === previous
      ? { ...feed, mark_unread: feed.mark_unread ?? row.mark_unread }
      : row);
    if (this.pending) this.invalidate();
    return true;
  }
  reset(): void {
    this.generation++;
    this.pending = undefined;
    this.invalidate();
    this.rows = [];
    this.updates.clear();
    this.total = 0;
    this.wanted = PAGE_SIZE;
    this.active = false;
    this.status = "loading";
  }
  async refresh(): Promise<void> {
    if (this.updates.size) await Promise.all(this.updates.values());
    // A snapshot taken while a command is loading publishes progress, rather than blocking on it.
    if (this.active && this.dirty && !this.pending) await this.load();
  }
  trackUpdate(id: string, read: Promise<void>, settleDirectory: () => Promise<void>): void {
    if (!this.rows.some(row => row.id === id)) {
      void read.catch(() => {});
      return;
    }
    const generation = this.generation;
    const operation: Promise<void> = read.then(() => {
      if (!this.stopped && generation === this.generation) return settleDirectory();
    }).catch(() => {}).finally(() => {
      if (this.updates.get(id) === operation) this.updates.delete(id);
    });
    this.updates.set(id, operation);
  }
  load(mode: "initial" | "more" | "refresh" = "initial"): Promise<void> {
    if (this.stopped) return Promise.reject(new Error("SDK archives stopped"));
    if (this.pending) return this.pending;
    let append = false;
    if (mode === "more") {
      if (this.status !== "ready" || this.rows.length >= this.total)
        return Promise.resolve();
      append = !this.dirty;
      this.wanted += PAGE_SIZE;
    } else if (mode === "refresh") this.invalidate();
    this.active = true;
    if (!this.dirty && mode !== "more") return Promise.resolve();
    if (!this.rows.length) this.status = "loading";
    const operation = this.read(append);
    this.pending = operation;
    this.operations.add(operation);
    this.changed();
    void operation
      .finally(() => {
        this.operations.delete(operation);
        if (this.pending === operation) this.pending = undefined;
        this.changed();
      })
      .catch(() => {});
    return operation;
  }
  private async read(append: boolean): Promise<void> {
    const generation = this.generation;
    const operationId = this.diagnostics ? randomUUID() : undefined;
    while (!this.stopped && this.active && generation === this.generation) {
      const version = this.version;
      this.dirty = false;
      const valid = () =>
        !this.stopped &&
        generation === this.generation &&
        version === this.version;
      try {
        const total = await this.sdk.feeds.archivedCount(0);
        if (!valid()) {
          append = false;
          continue;
        }
        const offset = append && total === this.total ? this.rows.length : 0;
        const rows = offset ? [...this.rows] : [];
        const end = Math.min(total, this.wanted);
        for (let start = offset; start < end; start += PAGE_SIZE) {
          const batch = await Promise.all(
            Array.from({ length: Math.min(PAGE_SIZE, end - start) }, (_, i) =>
              this.sdk.feeds.archivedAt(0, start + i),
            ),
          );
          if (!valid()) break;
          rows.push(...batch);
        }
        if (!valid()) {
          append = false;
          continue;
        }
        if (new Set(rows.map((row) => row.id)).size !== rows.length)
          throw new Error("SDK archive positions changed during pagination");
        this.rows = rows;
        this.total = total;
        this.status = "ready";
        return;
      } catch (error) {
        if (!valid()) {
          append = false;
          continue;
        }
        this.status = "error";
        if (operationId) {
          try {
            this.diagnostics?.recordFailure(
              {},
              {
                operationId,
                boundary: "projection",
                outcome: "failed",
                reasonCode: "unknown",
              },
            );
          } catch {
            /* Observation cannot replace the original SDK read failure. */
          }
        }
        throw error;
      }
    }
  }
  async remove(feedId: string): Promise<void> {
    const generation = this.generation;
    const id = this.sdk.feedIds.resolve(feedId);
    const feed = await this.sdk.feeds.details(id);
    if (this.stopped || generation !== this.generation)
      throw new Error("SDK archive identity changed");
    if (feed?.is_archive !== 1)
      throw new Error("SDK archived Feed is unavailable");
    await this.sdk.feeds.remove(id);
    if (this.stopped || generation !== this.generation) return;
    this.rows = this.rows.filter((row) => row.id !== id);
    this.total = Math.max(0, this.total - 1);
    this.invalidate();
  }
  async dispose(): Promise<void> {
    this.stopped = true;
    this.generation++;
    await Promise.allSettled([...this.operations]);
  }
}
