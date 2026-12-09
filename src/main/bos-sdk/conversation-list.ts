import { sdkConversationStatus, sdkConversationUnread } from "../../shared/sdk-conversation-status";
import type { OmpSessionRecord } from "../omp/session-index";
import type { SdkConversationList } from "../../shared/sdk-conversations";
import type { SdkFeed } from "./feeds";

/** Join SDK membership and labels with local execution identities, preserving SDK row order. */
export function sdkConversationRows(
  active: readonly SdkFeed[],
  archivedFeeds: readonly SdkFeed[],
  records: readonly OmpSessionRecord[],
  resolve: (id: string) => string,
): Pick<SdkConversationList, "items" | "archived"> {
  const byFeed = new Map(
    records
      .filter((record) => record.sdkConversation)
      .map((record) => [
        resolve(record.sdkConversation!.feedId),
        record.sessionId,
      ]),
  );
  const item = (feed: SdkFeed) => ({
    id: feed.id,
    name: feed.name,
        displayStatus: sdkConversationStatus(feed.ext),
        unread: sdkConversationUnread(feed),
    projectId: feed.project_id,
    pinned: (feed.pin ?? 0) > 0,
    kind: feed.chat_work === 1 ? ("chat" as const) : ("work" as const),
    runtimeSessionId: byFeed.get(feed.id) ?? null,
  });
  return {
    items: active.map(item),
    archived: archivedFeeds.map((feed) => ({
      ...item(feed),
      projectName: feed.project_name ?? null,
      lastMessageAt: feed.last_message_send_at ?? null,
    })),
  };
}
