import type { WorkspaceDirectoryModel } from "./model";
export type DirectoryRange = { scope: string; start: number; end: number };
export type FeedWindow = { base: number; start: number; end: number };
/** One animation-frame measurement and one demand message for the whole sidebar. */
export class DirectoryViewport {
  private readers = new Set<() => DirectoryRange | undefined>();
  private frame?: number;
  private demand = "";
  private readonly windows = new Map<string, FeedWindow>();
  constructor(private readonly model: WorkspaceDirectoryModel) {}
  windowFor(key: string): FeedWindow | undefined {
    const window = this.windows.get(key);
    // A remounted sidebar can start at the top even if its old scroller was
    // deep in the list. Do not briefly render that old position as the top.
    return window?.base === 0 && window.start === 0 ? window : undefined;
  }
  remember(key: string, window: FeedWindow): void {
    this.windows.delete(key);
    this.windows.set(key, window);
    if (this.windows.size > 64)
      this.windows.delete(this.windows.keys().next().value!);
  }
  clearWindows(): void {
    this.windows.clear();
  }
  register(read: () => DirectoryRange | undefined, priority = false) {
    if (priority) this.readers = new Set([read, ...this.readers]);
    else this.readers.add(read);
    this.queue();
    return () => {
      this.readers.delete(read);
      this.queue();
    };
  }
  queue = () => {
    if (this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      const ranges = [...this.readers].flatMap((read) => {
        const range = read();
        return range ? [range] : [];
      });
      const key = JSON.stringify([
        this.model.stateStore.getState().snapshot?.token,
        ranges,
      ]);
      if (key !== this.demand) {
        this.demand = key;
        this.model.viewport(ranges);
      }
    });
  };
  dispose() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.readers.clear();
  }
}
export const FEED_ROW_HEIGHT = 36;
export const FEED_SCROLL_ROWS = 10000;
export function feedWindow(
  count: number,
  base: number,
  offset: number,
  height: number,
) {
  const visible = Math.max(1, Math.ceil(height / FEED_ROW_HEIGHT));
  const first = Math.max(base, base + Math.floor(offset / FEED_ROW_HEIGHT));
  return {
    start: Math.max(base, first - 4),
    end: Math.min(count, base + FEED_SCROLL_ROWS, first + visible + 4),
    demandStart: Math.max(0, first - Math.ceil(visible / 2)),
    demandEnd: Math.min(count, first + visible + Math.ceil(visible / 2)),
  };
}
