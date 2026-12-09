import type { PinnedProjectRows } from "./directory-rows";

export type Range = {
  readonly scope: string;
  readonly start: number;
  readonly end: number;
};
export type List = {
  count: number | null;
  loading: boolean;
  error: boolean;
  generation: number;
};
export type Cell = {
  scope: string;
  position: number;
  id: string;
  generation: number;
};

/** Select a bounded page batch and touch the retained viewport cells' LRU. */
export function missingDirectoryCells(
  ranges: readonly Range[],
  lists: ReadonlyMap<string, List>,
  loaded: Map<string, Cell>,
  pinnedProjects: PinnedProjectRows,
): Cell[] {
  const cells: Cell[] = [];
  for (const range of ranges) {
    const state = lists.get(range.scope);
    if (!state || state.error || state.loading || state.count === null)
      continue;
    const start = Math.floor(range.start / 20) * 20,
      end = Math.min(state.count, range.end, start + 120);
    for (let position = start; position < end && cells.length < 4; position++) {
      const key = `${range.scope}/${position}`,
        cell = loaded.get(key);
      if (
        range.scope === "pin-project" &&
        pinnedProjects.has(position, state.generation)
      )
        continue;
      if (cell && cell.generation === state.generation) {
        loaded.delete(key);
        loaded.set(key, cell);
      } else if (
        !cells.some(
          (cell) => cell.scope === range.scope && cell.position === position,
        )
      )
        cells.push({
          scope: range.scope,
          position,
          id: "",
          generation: state.generation,
        });
    }
    if (cells.length === 4) break;
  }
  return cells;
}
