import type { SdkFeed } from "./feeds";
import type { OmpSessionRecord } from "../omp/session-index";
import type { SdkConversationList } from "../../shared/sdk-conversations";
import type { SdkArchivedFeeds } from "./archived-feeds";
import { sdkConversationRows } from "./conversation-list";

/** Project only the bounded directory window plus the current Feed and creation receipts. */
export function visibleConversationFeeds(
  rows: readonly SdkFeed[],
  opened: SdkFeed | undefined,
  created: Iterable<SdkFeed>,
  resolve: (id: string) => string,
): readonly SdkFeed[] {
  const feeds = new Map(rows.map((feed) => [feed.id, feed]));
  if (opened) {
    const id = resolve(opened.id);
    if (!feeds.has(id)) feeds.set(id, { ...opened, id });
  }
  for (const feed of created) {
    const id = resolve(feed.id);
    if (!feeds.has(id)) feeds.set(id, { ...feed, id });
  }
  return [...feeds.values()];
}

/** Own only snapshot ordering; Feed membership remains in its SDK directory owners. */
export class SdkConversationListProjection {
  private revision = 0;
  private publishedKey = "";
  invalidate(): void {
    this.revision++;
  }
  snapshot(
    status: SdkConversationList["status"],
    feeds: readonly SdkFeed[],
    archives: Pick<SdkArchivedFeeds, "feeds" | "state">,
    records: readonly OmpSessionRecord[],
    resolve: (id: string) => string,
    unavailableFeedIds: readonly string[],
  ): SdkConversationList {
    const { items, archived } = sdkConversationRows(
      feeds.filter((feed) => feed.is_archive !== 1),
      archives.feeds,
      records,
      resolve,
    );
    const archive = archives.state;
    const key = JSON.stringify([
      status,
      items,
      archived,
      archive,
      unavailableFeedIds,
    ]);
    if (key !== this.publishedKey) {
      this.publishedKey = key;
      this.revision++;
    }
    return {
      revision: this.revision,
      status,
      items,
      archived,
      archive,
      complete: false,
      unavailableFeedIds,
    };
  }
}
