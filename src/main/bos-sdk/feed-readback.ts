import type { SdkFeed, SdkFeeds } from "./feeds";

type FeedReader = Pick<SdkFeeds, "read"> &
  Partial<Pick<SdkFeeds, "runtimeTrace" | "commonIndex" | "at" | "archivedAt">>;

export async function readConversationFeed(
  id: string,
  feeds: FeedReader,
  archivePosition = -1,
): Promise<SdkFeed | undefined> {
  const feed = await feeds.read(id);
  if (!feed || feed.thread_id !== "0" || feed.mark_unread !== undefined) return feed;
  // Some native builds omit mark_unread from get_feed_object, but include
  // it in the positional payload. An index can move before the row is read.
  try {
    if (feed.is_archive === 1) {
      if (archivePosition < 0 || !feeds.archivedAt) return feed;
      const row = await feeds.archivedAt(0, archivePosition);
      return row.id === id ? { ...feed, mark_unread: row.mark_unread } : feed;
    }
    if (!feeds.commonIndex || !feeds.at) return feed;
    const mode = feed.chat_work ?? 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const { is_archive, position } = await feeds.commonIndex("", id, mode);
      if (position < 0 || is_archive) break;
      const row = await feeds.at(position, "", mode);
      if (row?.id === id) return { ...feed, mark_unread: row.mark_unread };
    }
  } catch {
    // The detail still supplies valid runtime fields. Keep the flag unknown.
  }
  return feed;
}

/** A late SDK read cannot replace a newer completed refresh of the same Feed. */
export class SdkFeedReadback {
  private readonly pending = new Map<string, object>();
  invalidate(id: string): void {
    this.pending.delete(id);
  }
  async read(id: string, feeds: FeedReader, archivePosition?: number) {
    const token = {};
    this.pending.set(id, token);
    try {
      const feed = await readConversationFeed(id, feeds, archivePosition);
      if (this.pending.get(id) !== token) {
        feeds.runtimeTrace?.event("projection_discard", id, {reason: "superseded"});
        return undefined;
      }
      return feed;
    } finally {
      if (this.pending.get(id) === token) this.pending.delete(id);
    }
  }
}
