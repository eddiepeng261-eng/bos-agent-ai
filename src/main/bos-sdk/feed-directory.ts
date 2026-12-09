import { SdkFeedReadback } from "./feed-readback";
import { missingDirectoryCells, type Range, type List, type Cell } from "./directory-viewport";
import { randomUUID } from "node:crypto";
import { watchLocalDate } from "./local-date-refresh";
import type { SdkFeed } from "./feeds";
import type { BosSdk } from "./service";
import type { SdkConversationList } from "../../shared/sdk-conversations";
import { feedDirectoryRows, feedFromPage, PinnedProjectRows, storeFeedDetails } from "./directory-rows";
import type { SdkDirectorySnapshot } from "../../shared/sdk-directory";

type CachedWindow = {
  lists: Map<string, List>;
  cells: Map<string, Cell>;
  entities: Map<string, SdkFeed>;
};

/** Main owns bounded entities and sparse position indexes. No whole Feed arrays. */
export class SdkFeedDirectory {
  private readonly feedReads = new SdkFeedReadback();
  private scopes = ["0"];
  private readonly lists = new Map<string, List>();
  private readonly cells = new Map<string, Cell>();
  private readonly entities = new Map<string, SdkFeed>();
  private readonly pinnedProjects = new PinnedProjectRows();
  private readonly windows = new Map<1 | 2, CachedWindow>();
  private readonly dirty = new Set<string>();
  private readonly dirtyFeeds = new Set<string>();
  // Status failures remain visible without blocking membership pagination.
  private readonly failedFeedReads = new Set<string>();
  private readonly listeners = new Set<
    (snapshot: SdkDirectorySnapshot) => void
  >();
  private ranges: readonly Range[] = [];
  private mode: 1 | 2 = 2;
  private retriedPinnedProjects = false;
  private token = randomUUID();
  private revision = 0;
  private epoch = 0;
  private intent = 0;
  private active = false;
  private stopped = false;
  private pending?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private stopDateRefresh?: () => void;
  status: SdkConversationList["status"] = "loading";
  constructor(
    private readonly sdk: Pick<BosSdk, "feeds" | "feedIds"> &
      Partial<Pick<BosSdk, "getPinnedProjectCount" | "getPinnedProject">>,
    private readonly archiveChanged: () => void = () => {},
    private readonly reloadFeed: (id: string) => Promise<void> = async id => {
      const epoch = this.epoch;
      const feed = await this.feedReads.read(id, this.sdk.feeds);
      if (this.current(epoch) && feed) this.replace(feed, false);
    },
  ) {}
  get projectIds(): readonly string[] {
    return this.scopes;
  }
  get feeds(): readonly SdkFeed[] {
    return [...this.entities.values()];
  }
  subscribe(listener: (snapshot: SdkDirectorySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  snapshot(): SdkDirectorySnapshot {
    return {
      token: this.token,
      revision: this.revision,
      mode: this.mode,
      lists: [...this.lists].map(([scope, state]) => ({
        scope,
        count: state.count,
        loading: state.loading,
        error: state.error || [...this.cells.values()].some(
          cell => cell.scope === scope && this.failedFeedReads.has(cell.id)),
      })),
      pinnedProjects: this.pinnedProjects.snapshot(),
      rows: feedDirectoryRows(this.cells.values(), this.entities, this.lists),
    };
  }
  private publish(): void {
    if (this.stopped || !this.active) return;
    this.revision++;
    const snapshot = this.snapshot();
    this.status = snapshot.lists.some((list) => list.error) ? "error" : "ready";
    for (const listener of this.listeners) listener(snapshot);
  }
  async activate(
    mode: 1 | 2,
    projectIds: readonly string[],
  ): Promise<SdkDirectorySnapshot> {
    if (this.stopped) throw new Error("SDK directory stopped");
    if (this.active) this.saveWindow();
    this.clearActive();
    this.mode = mode;
    this.active = true;
    this.token = randomUUID();
    this.scopes = ["0", ...projectIds];
    const cached = this.windows.get(mode);
    for (const scope of [
      "pin",
      ...(mode === 1 ? ["today", "earlier"] : ["recent"]),
      ...(this.sdk.getPinnedProjectCount && this.sdk.getPinnedProject ? ["pin-project"] : []),
      ...projectIds.map((id) => `project:${id}`),
    ]) {
      const previous = cached?.lists.get(scope);
      this.lists.set(scope, {
        count: previous?.count ?? null,
        loading: true,
        error: false,
        generation: (previous?.generation ?? -1) + 1,
      });
      this.dirty.add(scope);
    }
    for (const [key, cell] of cached?.cells ?? [])
      if (this.lists.has(cell.scope)) this.cells.set(key, cell);
    for (const [id, feed] of cached?.entities ?? [])
      this.entities.set(id, feed);
    this.collect();
    this.windows.delete(mode);
    const token = this.token;
    void this.run().catch(() => {});
    if (this.token !== token) throw new Error("SDK directory view expired");
    if (mode === 1)
      this.stopDateRefresh = watchLocalDate(() =>
        this.invalidate(["today", "earlier"]),
      );
    return this.snapshot();
  }
  async viewport(
    token: string,
    ranges: readonly Range[],
  ): Promise<SdkDirectorySnapshot> {
    if (!this.active || this.token !== token)
      throw new Error("SDK directory view expired");
    this.ranges = ranges.filter((range) => this.lists.has(range.scope));
    this.intent++;
    void this.run().catch(() => {});
    return this.snapshot();
  }
  deactivate(token?: string): void {
    if (!token || token === this.token) {
      if (this.active) this.saveWindow();
      this.active = false;
      this.clearActive();
    }
  }
  invalidatePinned(): void {
    this.invalidate(["pin"]);
  }
  invalidatePinnedProjects(): void {
    this.retriedPinnedProjects = false;
    this.invalidate(["pin-project"]);
  }
  invalidateProject(projectId?: string): void {
    this.invalidate(
      [...this.lists.keys()].filter(
        (scope) =>
          scope !== "pin" && scope !== "pin-project" &&
          (!scope.startsWith("project:") ||
            !projectId ||
            scope === `project:${projectId}`),
      ),
    );
  }
  private invalidate(scopes: readonly string[]): void {
    for (const scope of scopes) {
      const list = this.lists.get(scope);
      if (!list) continue;
      list.generation++;
      list.loading = true;
      list.error = false;
      this.dirty.add(scope);
    }
    // Keep the previous successful window; generation tags require rereading it.
    this.publish();
    if (!this.timer && this.active)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.run().catch(() => {});
      }, 80);
  }
  invalidateFeed(feedId: string): boolean {
    const id = this.sdk.feedIds.resolve(feedId);
    if (!this.entities.has(id)) return false;
    this.dirtyFeeds.add(id);
    if (!this.timer && this.active)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.run().catch(() => {});
      }, 80);
    return true;
  }
  async settle(): Promise<void> {
    if (this.active && !this.stopped) await this.run();
  }
  private async updateFeed(id: string, epoch: number): Promise<void> {
    try { await this.reloadFeed(id); }
    catch {
      if (this.current(epoch) && this.entities.has(id)) this.failedFeedReads.add(id);
    }
  }
  remove(feedId: string): void {
    const id = this.sdk.feedIds.resolve(feedId),
      previous = this.entities.get(id);
    for (const [key, cell] of this.cells)
      if (cell.id === id) this.cells.delete(key);
    this.entities.delete(id);
    this.failedFeedReads.delete(id);
    this.invalidateProject(previous?.project_id);
    this.invalidatePinned();
  }
  reset(): void {
    this.windows.clear();
    this.clearActive();
  }
  private saveWindow(): void {
    this.windows.set(this.mode, {
      lists: new Map(
        [...this.lists].map(([key, value]) => [key, { ...value }]),
      ),
      cells: new Map(this.cells),
      entities: new Map(this.entities),
    });
  }
  private clearActive(): void {
    this.token = randomUUID();
    this.epoch++;
    this.intent++;
    clearTimeout(this.timer);
    this.stopDateRefresh?.();
    this.stopDateRefresh = undefined;
    this.timer = undefined;
    this.cells.clear();
    this.pinnedProjects.clear();
    this.retriedPinnedProjects = false;
    this.entities.clear();
    this.lists.clear();
    this.dirty.clear();
    this.dirtyFeeds.clear();
    this.failedFeedReads.clear();
    this.ranges = [];
    this.status = "loading";
  }
  replace(feed: SdkFeed, membershipChanged = true): void {
    this.failedFeedReads.delete(feed.id);
    this.feedReads.invalidate(feed.id);
    const old = this.entities.get(feed.id);
    if (feed.is_archive === 1) {
      if (old) {
        this.remove(feed.id);
        this.archiveChanged();
      }
      return;
    }
    if (old && old.project_id !== feed.project_id) {
      this.invalidateProject(old.project_id);
      membershipChanged = true;
    }
    storeFeedDetails(this.entities, feed);
    for (const window of this.windows.values()) storeFeedDetails(window.entities, feed);
    if (!membershipChanged) { this.publish(); return; }
    this.invalidateProject(feed.project_id);
    this.invalidatePinned();
  }
  reconcileProjects(projectIds: readonly string[]): void {
    this.scopes = [...new Set(["0", ...projectIds])];
    if (this.active)
      for (const id of projectIds) {
        const scope = `project:${id}`;
        if (!this.lists.has(scope)) {
          this.lists.set(scope, {
            count: null,
            loading: true,
            error: false,
            generation: 0,
          });
          this.dirty.add(scope);
        }
      }
    for (const key of this.lists.keys())
      if (key.startsWith("project:") && !this.scopes.includes(key.slice(8))) {
        this.lists.delete(key);
        this.dirty.delete(key);
        for (const [cellKey, cell] of this.cells)
          if (cell.scope === key) this.cells.delete(cellKey);
      }
    this.collect();
    this.publish();
    if (this.active) void this.run().catch(() => {});
  }
  /** Metadata synchronization does not read collapsed projects' Feed rows. */
  async refresh(projectIds: readonly string[], force = false): Promise<void> {
    this.reconcileProjects(projectIds);
    if (force && this.active) this.invalidateProject();
  }
  private current(epoch: number): boolean {
    return !this.stopped && this.active && epoch === this.epoch;
  }
  private run(): Promise<void> {
    if (this.pending) return this.pending;
    const operation = this.drain();
    this.pending = operation;
    void operation
      .finally(() => {
        if (this.pending === operation) {
          this.pending = undefined;
          if (
            this.active &&
            !this.stopped &&
            (this.dirty.size || this.dirtyFeeds.size || this.missing().length)
          )
            void this.run().catch(() => {});
        }
      })
      .catch(() => {});
    return operation;
  }
  private missing(): Cell[] {
    return missingDirectoryCells(this.ranges, this.lists, this.cells, this.pinnedProjects);
  }
  private count(scope: string): Promise<number> {
    if (scope === "pin") return this.sdk.feeds.pinnedCount();
    if (scope === "pin-project") return this.sdk.getPinnedProjectCount!();
    if (scope === "today" || scope === "earlier")
      return this.sdk.feeds.recentCount(scope === "today" ? 1 : 2);
    return this.sdk.feeds.count(
      scope === "recent" ? "" : scope.slice(8),
      this.mode,
    );
  }
  private at(scope: string, pos: number): Promise<SdkFeed | undefined> {
    if (scope === "pin") return this.sdk.feeds.pinnedAt(pos);
    if (scope === "today" || scope === "earlier")
      return this.sdk.feeds.recentAt(pos, scope === "today" ? 1 : 2);
    return this.sdk.feeds.at(
      pos,
      scope === "recent" ? "" : scope.slice(8),
      this.mode,
    );
  }
  private async drain(): Promise<void> {
    const epoch = this.epoch;
    while (this.current(epoch)) {
      if (this.dirtyFeeds.size) {
        const ids = this.firstFour(this.dirtyFeeds);
        for (const id of ids) this.dirtyFeeds.delete(id);
        await this.sdk.feeds.scope(this.mode, () =>
          Promise.all(
            ids.map((id) => this.updateFeed(id, epoch).catch(() => {})),
          ),
        );
        if (this.current(epoch)) this.publish();
        continue;
      }

      const visibleDirty = new Set(
        this.ranges
          .map((range) => range.scope)
          .filter((scope) => this.dirty.has(scope)),
      );
      const scopes = this.firstFour(
        visibleDirty.size
          ? visibleDirty
          : this.missing().length
            ? []
            : this.dirty,
      );
      if (scopes.length) {
        const generations = scopes.map(
          (scope) => this.lists.get(scope)!.generation,
        );
        for (const scope of scopes) this.dirty.delete(scope);
        await this.sdk.feeds
          .scope(this.mode, async () => {
            await Promise.all(
              scopes.map(async (scope, index) => {
                try {
                  const count = await this.count(scope);
                  if (!Number.isSafeInteger(count) || count < 0)
                    throw new Error("Invalid Feed count");
                  if (
                    this.current(epoch) &&
                    this.lists.get(scope)?.generation === generations[index]
                  ) {
                    this.lists.set(scope, {
                      count,
                      generation: generations[index],
                      loading: false,
                      error: false,
                    });
                    if (scope === "pin-project") this.pinnedProjects.trim(count);
                    for (const [key, cell] of this.cells)
                      if (cell.scope === scope && cell.position >= count)
                        this.cells.delete(key);
                    this.collect();
                  }
                } catch {
                  if (
                    this.current(epoch) &&
                    this.lists.get(scope)?.generation === generations[index]
                  )
                    this.lists.set(scope, {
                      count: this.lists.get(scope)!.count,
                      generation: generations[index],
                      loading: false,
                      error: true,
                    });
                }
              }),
            );
          })
          .catch(() => {
            if (this.current(epoch))
              for (const scope of scopes) {
                const list = this.lists.get(scope);
                if (list) {
                  list.loading = false;
                  list.error = true;
                }
              }
          });
        if (this.current(epoch)) this.publish();
        continue;
      }
      const missing = this.missing(),
        intent = this.intent;
      if (!missing.length) return;
      const versions = missing.map(
        (cell) => this.lists.get(cell.scope)!.generation,
      );
      await this.sdk.feeds
        .scope(this.mode, async () => {
          const results = await Promise.all(
            missing.map(async (cell, index) => {
              try {
                if (cell.scope === "pin-project") {
                  const raw = await this.sdk.getPinnedProject!(cell.position);
                  if (this.current(epoch) && intent === this.intent &&
                      this.lists.get(cell.scope)?.generation === cell.generation) {
                    if (!raw && !this.retriedPinnedProjects) {
                      this.retriedPinnedProjects = true;
                      this.invalidate(["pin-project"]);
                    } else this.pinnedProjects.set(cell.position, cell.generation, raw, this.mode);
                  }
                  return;
                }
                const row = await this.at(cell.scope, cell.position);
                if (
                  !this.current(epoch) ||
                  intent !== this.intent ||
                  this.lists.get(cell.scope)?.generation !== versions[index]
                )
                  return;
                if (
                  !row ||
                  row.chat_work !== this.mode ||
                  (cell.scope.startsWith("project:") &&
                    row.project_id !== cell.scope.slice(8))
                )
                  throw new Error("Feed position or scope changed");
                return { cell, row, version: versions[index] };
              } catch {
                if (
                  this.current(epoch) &&
                  this.lists.get(cell.scope)?.generation === versions[index]
                )
                  this.lists.get(cell.scope)!.error = true;
                return;
              }
            }),
          );
          if (!this.current(epoch) || intent !== this.intent) return;
          for (const result of results)
            if (
              result &&
              this.lists.get(result.cell.scope)?.generation === result.version
            ) {
              const duplicate = [...this.cells.values()].some(
                (cell) =>
                  cell.scope === result.cell.scope &&
                  cell.position !== result.cell.position &&
                  cell.id === result.row.id &&
                  cell.generation === result.version,
              );
              if (duplicate) {
                this.lists.get(result.cell.scope)!.error = true;
                continue;
              }
              const previous = this.entities.get(result.row.id);
              if (previous && previous.project_id !== result.row.project_id) {
                for (const [key, cell] of this.cells)
                  if (
                    cell.id === result.row.id &&
                    cell.scope === `project:${previous.project_id}`
                  )
                    this.cells.delete(key);
                this.invalidateProject(previous.project_id);
              }
              for (const [key, cell] of this.cells)
                if (
                  cell.scope === result.cell.scope &&
                  cell.position !== result.cell.position &&
                  cell.id === result.row.id
                )
                  this.cells.delete(key);
              this.cells.set(`${result.cell.scope}/${result.cell.position}`, {
                ...result.cell,
                id: result.row.id,
              });
              this.entities.set(result.row.id, feedFromPage(result.row, previous));
            }
          while (this.cells.size > 240)
            this.cells.delete(this.cells.keys().next().value!);
          this.collect();
          await Promise.all([...new Set(results.flatMap(result => result ? [result.row.id] : []))]
            .map(id => this.updateFeed(id, epoch)));
        })
        .catch(() => {
          if (this.current(epoch))
            for (const cell of missing) {
              const list = this.lists.get(cell.scope);
              if (list && list.generation === versions[missing.indexOf(cell)])
                list.error = true;
            }
        });
      if (this.current(epoch)) this.publish();
    }
  }
  private firstFour(values: Iterable<string>): string[] {
    const result: string[] = [];
    for (const value of values) {
      result.push(value);
      if (result.length === 4) break;
    }
    return result;
  }
  private collect(): void {
    const retained = new Set([...this.cells.values()].map((cell) => cell.id));
    for (const id of this.entities.keys())
      if (!retained.has(id)) {
        this.entities.delete(id);
        this.failedFeedReads.delete(id);
      }
  }
  async dispose(): Promise<void> {
    this.stopped = true;
    this.deactivate();
    this.windows.clear();
    this.listeners.clear();
    await this.pending?.catch(() => {});
  }
}
