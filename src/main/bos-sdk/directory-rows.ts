import { sdkConversationStatus, sdkConversationUnread } from "../../shared/sdk-conversation-status";
import type { SdkDirectorySnapshot } from "../../shared/sdk-directory";
import type { SdkFeed } from "./feeds";
import { sdkProjectSchema } from "./projects";

/** A page owns position and membership. Its status may predate a single-row read. */
export function feedFromPage(row: SdkFeed, previous: SdkFeed | undefined): SdkFeed {
  return {
    ...row,
    name: previous?.name ?? row.name,
    ext: previous?.ext,
    mark_unread: previous?.mark_unread ?? row.mark_unread,
  };
}

export function storeFeedDetails(feeds: Map<string, SdkFeed>, feed: SdkFeed) {
  const previous = feeds.get(feed.id);
  if (previous) feeds.set(feed.id, {
    ...feed,
    mark_unread: feed.mark_unread ?? previous.mark_unread,
  });
}

export function feedDirectoryRows(
  cells: Iterable<{ id: string; scope: string; position: number; generation: number }>,
  feeds: ReadonlyMap<string, SdkFeed>,
  lists: ReadonlyMap<string, { generation: number }>,
): SdkDirectorySnapshot["rows"] {
  const rows = [];
  for (const cell of cells) {
    if ((cell.scope === "today" || cell.scope === "earlier") &&
        cell.generation !== lists.get(cell.scope)?.generation) continue;
    const feed = feeds.get(cell.id);
    if (!feed) continue;
    rows.push({
      scope: cell.scope,
      position: cell.position,
      feed: {
        id: feed.id,
        projectId: feed.project_id,
        name: feed.name,
        displayStatus: sdkConversationStatus(feed.ext),
        unread: sdkConversationUnread(feed),
        pinned: cell.scope === "pin" || (feed.pin ?? 0) > 0,
        kind: feed.chat_work === 1 ? "chat" as const : "work" as const,
        runtimeSessionId: null,
      },
    });
  }
  return rows;
}

type ProjectRow = NonNullable<SdkDirectorySnapshot["pinnedProjects"]>[number];

export class PinnedProjectRows {
  private readonly rows = new Map<number, { generation: number; row: ProjectRow }>();

  has(position: number, generation: number): boolean {
    const entry = this.rows.get(position);
    if (!entry || entry.generation !== generation) return false;
    this.rows.delete(position);
    this.rows.set(position, entry);
    return true;
  }

  set(position: number, generation: number, raw: string, mode: 1 | 2): void {
    const project = sdkProjectSchema.parse(JSON.parse(raw));
    if (project.pin !== 1 || project.chat_work !== mode)
      throw new Error("Invalid SDK pinned project");
    for (const [key, entry] of this.rows) {
      if (key !== position && entry.row.id === project.id && entry.generation === generation)
        throw new Error("Duplicate SDK pinned project position");
      if (key === position || entry.row.id === project.id) this.rows.delete(key);
    }
    this.rows.set(position, { generation, row: { position, id: project.id, name: project.name } });
    if (this.rows.size > 120) this.rows.delete(this.rows.keys().next().value!);
  }

  snapshot(): readonly ProjectRow[] {
    return [...this.rows.values()].map(({ row }) => row);
  }

  trim(count: number): void {
    for (const position of this.rows.keys())
      if (position >= count) this.rows.delete(position);
  }

  clear(): void {
    this.rows.clear();
  }
}
