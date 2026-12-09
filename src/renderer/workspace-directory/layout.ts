export type Segment = Readonly<{
  key: string;
  label: string;
  count: number;
  scope?: string;
  projectId?: string;
}>;
/** Prefixes contain sections/projects, never one entry per Feed. */
export class DirectoryLayout {
  readonly starts: number[] = [];
  readonly count: number;
  constructor(readonly segments: readonly Segment[]) {
    let count = 0;
    for (const segment of segments) {
      this.starts.push(count);
      count += segment.count;
    }
    this.count = count;
  }
  at(position: number): { segment: Segment; position: number } | undefined {
    if (position < 0 || position >= this.count) return;
    let low = 0,
      high = this.starts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.starts[mid] <= position) low = mid + 1;
      else high = mid;
    }
    return {
      segment: this.segments[low - 1],
      position: position - this.starts[low - 1],
    };
  }
  ranges(
    start: number,
    end: number,
  ): { scope: string; start: number; end: number }[] {
    const ranges = [];
    for (let index = Math.max(0, start); index < Math.min(end, this.count); ) {
      const row = this.at(index)!;
      const count = Math.min(end - index, row.segment.count - row.position);
      if (row.segment.scope)
        ranges.push({
          scope: row.segment.scope,
          start: row.position,
          end: row.position + count,
        });
      index += count;
    }
    return ranges;
  }
}
export const DIRECTORY_ROW_HEIGHT = 36;
export const DIRECTORY_SCROLL_ROWS = 10_000;
/** Browser scroll height stays below 360,000px, regardless of logical length. */
export function scrollWindow(logical: number, count: number) {
  const base = Math.max(
    0,
    Math.min(
      count - DIRECTORY_SCROLL_ROWS,
      Math.floor(logical - DIRECTORY_SCROLL_ROWS / 2),
    ),
  );
  return {
    base,
    offset: (logical - base) * DIRECTORY_ROW_HEIGHT,
    rows: Math.min(count - base, DIRECTORY_SCROLL_ROWS),
  };
}
