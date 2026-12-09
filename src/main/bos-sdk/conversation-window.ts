import type { SdkMessageRead, SdkReadWindow } from "../../shared/sdk-message-read";
import { inputHistory } from "./input-history";
import { compareSdkMessages, type SdkMessageHistory, type SdkMessageView } from "./message-history";

export class SdkHistoryWindowExpiredError extends Error {
  constructor() {
    super("SDK history window expired");
    this.name = "SdkHistoryWindowExpiredError";
  }
}

type ConversationWindow = {
  rows: SdkMessageView[];
  hasMoreBefore: boolean;
  bytes: number;
};

type Reader = Pick<SdkMessageHistory, "page">;

function firstUser(rows: readonly SdkMessageView[]): string | undefined {
  return inputHistory(rows).rows.find(row =>
    // Child Thread entries have their own sender, but do not start a user turn.
    row.thread_begin !== 1 &&
    (row.sender_id !== "10000" || row.is_me === 1) &&
    (![1, 4, 5].includes(row.message_type_id ?? -1) ||
      !row.reply_msg_id || row.reply_msg_id === "0"),
  )?.id;
}

/** Retain the leading partial turn for the next prepend, but only expose complete turns. */
function visibleConversationWindow(window: ConversationWindow): SdkMessageView[] {
  if (!window.hasMoreBefore) return window.rows;
  const start = window.rows.findIndex(row => row.id === firstUser(window.rows));
  return start > 0 ? window.rows.slice(start) : window.rows;
}

async function readConversationWindow(
  reader: Reader, feedId: string, assertActive: () => void, previous: ConversationWindow, earlier = false, resetFloor = false,
): Promise<ConversationWindow> {
  const previousStart = resetFloor ? undefined : previous.rows[0]?.position;
  const floor = earlier ? undefined : previousStart;
  const rows = new Map(earlier ? previous.rows.map(row => [row.id, row]) : []);
  let bytes = earlier ? previous.bytes : 0;
  let droppedOlder = false;
  const measure = (row: SdkMessageView) => Buffer.byteLength(JSON.stringify(row));
  const add = (page: readonly SdkMessageView[]) => {
    for (const row of page) {
      if (floor !== undefined && row.position < floor) {
        // Refreshes can return a page straddling the established reading range.
        droppedOlder = true;
        continue;
      }
      const replaced = rows.get(row.id);
      bytes += measure(row) - (replaced ? measure(replaced) : 0);
      rows.set(row.id, row);
    }
    if (rows.size > 50_000 || bytes > 64 * 1024 * 1024)
      throw new Error("SDK history exceeds the supported conversation size");
  };
  const initial = earlier ? previous : await reader.page(feedId, null, "latest");
  if (!earlier) add(initial.rows);
  let oldest = initial.rows[0];
  let hasMoreBefore = initial.hasMoreBefore;
  let sorted = [...rows.values()].sort(compareSdkMessages);
  const previousUser = earlier ? firstUser(previous.rows) : undefined;
  while (hasMoreBefore) {
    const first = firstUser(sorted);
    const needsRefresh = floor !== undefined && oldest && oldest.position > floor;
    const needsContext = floor === undefined && (!first || (earlier && first === previousUser));
    if (!needsRefresh && !needsContext && !(earlier && oldest === previous.rows[0])) break;
    if (!oldest) throw new Error("SDK history has no earlier-page anchor");
    assertActive();
    const page = await reader.page(feedId, oldest, "before");
    add(page.rows);
    sorted = [...rows.values()].sort(compareSdkMessages);
    hasMoreBefore = page.hasMoreBefore;
    oldest = page.rows[0];
  }
  return {rows: sorted, bytes, hasMoreBefore: hasMoreBefore || droppedOlder};
}

type Current = ConversationWindow & {
  feedId: string;
  scope: string;
  timelineRevision: number;
  readVersion: number;
  pending: Promise<void>;
  ready: boolean;
  error: boolean;
  invalidated: boolean;
  resetFloor: boolean;
  cursor?: string;
};

/** Owns the one selected Feed's loaded rows and orders reads with push patches. */
export class SdkConversationWindow {
  private current?: Current;
  private nextCursor = 0;
  private nextScope = 0;

  constructor(
    private readonly history: Pick<SdkMessageHistory, "page" | "one">,
    private readonly resolveFeed: (feed: string) => string,
    private readonly changed: () => void,
  ) {}

  get pending() { return this.current?.pending; }
  reset(): void { this.current = undefined; }

  assertScope(feedId: string, scope: string, version: number): void {
    if (!this.matches(feedId) || this.current?.scope !== scope ||
        this.current.timelineRevision !== version)
      throw new SdkHistoryWindowExpiredError();
  }

  invalidateTimeline(): void {
    if (this.current) this.current.timelineRevision++;
  }

  matches(feedId: string): boolean {
    return !!this.current && this.resolveFeed(feedId) === this.resolveFeed(this.current.feedId);
  }

  invalidate(feedId?: string): void {
    const current = this.current;
    if (!current || (feedId && !this.matches(feedId))) return;
    current.ready = false;
    current.readVersion++;
    if (current.invalidated) return;
    current.invalidated = true;
    this.changed();
  }

  /** Migrate the active window in place when a local Feed ID is replaced with its canonical ID. */
  replaced(payload: Readonly<Record<string, unknown>>): boolean {
    const current = this.current;
    if (!current) return false;
    const local = typeof payload.local_feed_id === "string" ? payload.local_feed_id : undefined;
    const remote = typeof payload.feed_id === "string" ? this.resolveFeed(payload.feed_id) : undefined;
    const resolved = this.resolveFeed(current.feedId);
    const matched =
      (local !== undefined && (current.feedId === local || resolved === this.resolveFeed(local))) ||
      (remote !== undefined && (current.feedId === remote || resolved === remote));
    if (!matched) return false;
    this.migrateFeed(current, remote ?? resolved);
    return true;
  }

  private migrateFeed(current: Current, nextFeed: string): void {
    current.feedId = nextFeed;
    current.resetFloor = true;
    current.ready = false;
    current.error = false;
    current.readVersion++;
    current.invalidated = true;
  }

  patchMessage(position: number, id: string, replaced?: string, timelineChanged = false): void {
    const current = this.current;
    if (!current) return;
    current.pending = current.pending.catch(() => {}).then(async () => {
      if (this.current !== current) return;
      const first = current.rows[0];
      if (current.hasMoreBefore && first && position < first.position) {
        if (timelineChanged) this.changed();
        return;
      }
      const startedFeed = current.feedId;
      try {
        const row = await this.history.one(current.feedId, position, id);
        if (this.current !== current || current.feedId !== startedFeed) return;
        const previous = current.rows.filter(item => item.id === row.id || item.id === replaced);
        const bytes = current.bytes + Buffer.byteLength(JSON.stringify(row)) -
          previous.reduce((total, item) => total + Buffer.byteLength(JSON.stringify(item)), 0);
        this.adopt(current, {...current, bytes,
          rows: [...current.rows.filter(item => item.id !== row.id && item.id !== replaced), row].sort(compareSdkMessages),
        });
        current.error = false;
      } catch {
        if (this.current !== current || current.feedId !== startedFeed) return;
        current.ready = false;
        current.error = true;
      }
      this.changed();
    });
  }

  async read(feedId: string, before?: string, background = false) {
    feedId = this.resolveFeed(feedId);
    if (this.current && this.current.feedId !== feedId && this.resolveFeed(this.current.feedId) === feedId)
      this.migrateFeed(this.current, feedId);
    if (this.current?.feedId !== feedId) {
      if (before !== undefined) throw new SdkHistoryWindowExpiredError();
      this.current = {feedId, scope: String(++this.nextScope), timelineRevision: 0, readVersion: 0, rows: [], hasMoreBefore: false, bytes: 0, pending: Promise.resolve(),
        ready: false, error: false, invalidated: false, resetFloor: false};
    }
    const current = this.current;
    const assertActive = () => this.assertCurrent(current);
    if (!current.ready && (!background || !current.error || current.invalidated)) {
      current.ready = true;
      current.invalidated = false;
      const resetFloor = current.resetFloor;
      current.resetFloor = false;
      current.pending = current.pending.catch(() => {}).then(async () => {
        assertActive();
        const startedFeed = current.feedId;
        try {
          this.adopt(current, await readConversationWindow(this.history, startedFeed, assertActive, current, false, resetFloor));
          if (current.feedId === startedFeed) current.error = false;
        } catch (error) {
          if (this.current === current && current.feedId !== startedFeed) return;
          current.ready = false;
          current.error = true;
          throw error;
        }
      });
      if (background) {
        const changed = () => { if (this.current === current) this.changed(); };
        void current.pending.then(changed, changed);
      }
    }
    if (before === undefined) {
      if (!background) await current.pending;
    } else {
      const earlier = current.pending.then(async () => {
        assertActive();
        if (current.error) throw new Error("SDK history refresh failed");
        if (current.cursor === before)
          this.adopt(current, await readConversationWindow(this.history, feedId, assertActive, current, true));
      });
      current.pending = earlier.catch(() => {});
      await earlier;
    }
    assertActive();
    if (current.error) throw new Error("SDK history refresh failed");
    const window: SdkReadWindow = {
      scope: current.scope,
      version: current.readVersion,
      tailPosition: current.rows.at(-1)?.position ?? null,
    };
    return {
      rows: visibleConversationWindow(current),
      sdkHistoryBefore: current.cursor,
      sdkHistoryScope: current.scope,
      sdkTimelineRevision: current.timelineRevision,
      readWindow: () => {
        assertActive();
        return (!background || current.rows.length > 0) &&
          this.hasReadVersion(current, window.version) ? window : undefined;
      },
    };
  }

  canRead(feed: string, request: SdkMessageRead): boolean {
    const current = this.current;
    if (!current || !this.matches(feed) || current.scope !== request.window.scope ||
        !this.hasReadVersion(current, request.window.version)) return false;
    const positions = new Set(current.rows.map(row => row.position));
    if (request.positions.some(position => !positions.has(position)))
      throw new Error("SDK read position is outside the selected window");
    if (request.bottom && (request.window.tailPosition === null ||
        request.window.tailPosition !== current.rows.at(-1)?.position))
      throw new Error("SDK read tail expired");
    return true;
  }

  private hasReadVersion(current: Current, version: number): boolean {
    return current.ready && !current.error && !current.invalidated && current.readVersion === version;
  }

  private adopt(current: Current, window: ConversationWindow): void {
    if (this.current !== current) return;
    const first = window.rows[0];
    if (!window.hasMoreBefore || !first) current.cursor = undefined;
    else if (!current.cursor || current.rows[0]?.id !== first.id || current.rows[0]?.position !== first.position)
      current.cursor = String(++this.nextCursor);
    current.readVersion++;
    current.rows = window.rows;
    current.bytes = window.bytes;
    current.hasMoreBefore = window.hasMoreBefore;
  }

  private assertCurrent(current: Current): void {
    if (this.current !== current) throw new SdkHistoryWindowExpiredError();
  }
}
