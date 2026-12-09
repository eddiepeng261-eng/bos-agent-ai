import type { SdkDirectorySnapshot } from "../../shared/sdk-directory";
import type { DirectoryRange } from "./viewport";

export const isDateScope = (scope: string) => scope === "today" || scope === "earlier";
const isSessionScope = (scope: string) => isDateScope(scope) || scope === "recent";
export const directoryDay = (date = new Date()) =>
  `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

export function replaceDirectoryScopes(
  next: SdkDirectorySnapshot,
  previous: SdkDirectorySnapshot | undefined,
  scopes: ReadonlySet<string>,
): SdkDirectorySnapshot {
  if (!scopes.size) return next;
  return {
    ...next,
    lists: [
      ...next.lists.filter((list) => !scopes.has(list.scope)),
      ...(previous?.lists.filter((list) => scopes.has(list.scope)) ?? []),
      ...next.lists.filter((list) => scopes.has(list.scope) &&
        !previous?.lists.some((item) => item.scope === list.scope))
        .map((list) => ({ ...list, count: 0 })),
    ],
    rows: [
      ...next.rows.filter((row) => !scopes.has(row.scope)),
      ...(previous?.rows.filter((row) => scopes.has(row.scope)) ?? []),
    ],
  };
}

/** A confirmed removal cannot remain visible in a retained session window. */
export function removeUnavailableRows(
  snapshot: SdkDirectorySnapshot | undefined,
  unavailable: ReadonlySet<string>,
): SdkDirectorySnapshot | undefined {
  if (!snapshot || !unavailable.size) return snapshot;
  const removed = snapshot.rows.filter((row) => unavailable.has(row.feed.id));
  if (!removed.length) return snapshot;
  return {
    ...snapshot,
    lists: snapshot.lists.map((list) => list.count === null ? list : {
      ...list, count: Math.max(0, list.count - removed.filter((row) => row.scope === list.scope).length),
    }),
    rows: snapshot.rows.filter((row) => !removed.includes(row)).map((row) => {
      const shift = removed.filter((item) => item.scope === row.scope && item.position < row.position).length;
      return shift ? { ...row, position: row.position - shift } : row;
    }),
  };
}

export function removedRowPositions(
  snapshot: SdkDirectorySnapshot | undefined,
  unavailable: ReadonlySet<string> | undefined,
  scope: string,
): number[] {
  if (!snapshot || !unavailable?.size) return [];
  const positions = new Set<number>();
  for (const row of snapshot.rows)
    if (row.scope === scope && unavailable.has(row.feed.id))
      positions.add(row.position);
  return [...positions].sort((a, b) => a - b);
}

/** Map a display range after removing unavailable rows back to Main's raw positions. */
export function rawDirectoryRange(
  range: DirectoryRange,
  removedPositions: readonly number[],
  rawCount?: number | null,
): DirectoryRange {
  if (!removedPositions.length || range.end <= range.start) return range;
  const map = (displayPosition: number) => {
    let position = displayPosition;
    for (const removed of removedPositions) {
      if (removed <= position) position++;
      else break;
    }
    return position;
  };
  const start = map(range.start);
  const end = map(range.end - 1) + 1;
  return {
    scope: range.scope,
    start,
    end: rawCount != null ? Math.min(rawCount, end) : end,
  };
}

/** Keep displayed session sections until the replacement window is complete. */
export function presentDateWindow(
  previous: SdkDirectorySnapshot | undefined,
  next: SdkDirectorySnapshot,
  ranges: readonly DirectoryRange[],
): SdkDirectorySnapshot {
  if (!previous || previous.token !== next.token) return next;
  const scopes = new Set(next.lists.filter((list) => isSessionScope(list.scope)).map((list) => list.scope));
  if (!previous.rows.some((row) => scopes.has(row.scope))) return next;
  const incomplete = next.lists.some((list) => {
    const demand = ranges.filter((range) => range.scope === list.scope);
    if (!scopes.has(list.scope) || !demand.length) return false;
    if (list.loading || list.error || list.count === null) return true;
    const count = list.count;
    const positions = new Set(next.rows.filter((row) => row.scope === list.scope).map((row) => row.position));
    return demand.some(({ start, end }) => {
      for (let position = start; position < Math.min(end, count); position++)
        if (!positions.has(position)) return true;
      return false;
    });
  });
  if (!incomplete) return next;
  const retained = replaceDirectoryScopes(next, previous, scopes);
  return {
    ...retained,
    lists: retained.lists.map((list) => {
      const status = next.lists.find((item) => item.scope === list.scope);
      return scopes.has(list.scope) && status ? { ...list, loading: !status.error, error: status.error } : list;
    }),
  };
}
