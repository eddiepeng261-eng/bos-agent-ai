import { markSettledProcessIncomplete } from "./process-history-completeness";
import { readProcessThreadHistory } from "./process-thread-history";
import type { BosSdk } from "./service";
import { sdkRuntimeResult } from "../../shared/sdk-runtime-result";
import type { TurnPart } from "../../shared/agent";
import type { HistoryEntry } from "../../shared/workspace";
import type { SdkMessageView } from "./message-history";
import { sdkHistoryEntries } from "./message-history";
import { restoreLocalShortcutMetadata } from "./input-presentation";
import type { OmpSessionRecord } from "../omp/session-index";
import type { SdkReadWindow } from "../../shared/sdk-message-read";
import type { SdkConversations } from "./conversations";
import { SdkRuntimeHistory, SdkNativeReplyLinks } from "./runtime-history";
import { enrichGeneratedImageHistory } from "./generated-image-history";
import { historyReadPositions } from "./history-read-positions";
import { historyResult } from "./conversation-history-result";

export type ConversationHistorySdk = Pick<BosSdk, "feeds" | "history" | "pushes" | "feedIds">
  & Partial<Pick<BosSdk, "sdkCall" | "reads" | "subagentThreads" | "getPinnedProjectCount" | "getPinnedProject">>;

/** Timeline and transcript reads share attachment and shortcut enrichment. */
export async function projectSdkHistory(
  sessionId: string,
  feed: string,
  rows: readonly SdkMessageView[],
  localResources: SdkConversations["localResources"],
  attachmentRoot?: string,
  sdk?: ConversationHistorySdk,
  scope?: () => number,
) {
  if (sdk) {
    const generation = scope?.();
    const assertActive = () => {
      if (generation !== scope?.()) throw new Error("SDK process history identity changed");
    };
    rows = await readProcessThreadHistory(feed, rows, {
      resolve: thread => {
        if (!sdk.sdkCall) throw new Error("SDK process Thread history is unavailable");
        return sdk.sdkCall("getFeedByThreadId", thread);
      },
      scan: (detail, check) => sdk.history.scan(detail, check), assertActive,
    });
    assertActive();
  }
  const entries = (await localResources?.history(sessionId, feed, rows)) ?? sdkHistoryEntries(rows);
  return attachmentRoot ? restoreLocalShortcutMetadata(attachmentRoot, sessionId, entries) : entries;
}

export async function projectConversationHistory({
  runtimeExt,
  record,
  feed,
  rows,
  parent,
  liveRunId,
  turnParts,
  currentParent,
  project,
  nativeReplies,
  runtimeHistory,
  sessionRoot,
  localResources,
  readWindow,
  sdkHistoryBefore,
  sdkHistoryScope,
  sdkTimelineRevision,
}: {
  runtimeExt?: unknown;
  record: OmpSessionRecord;
  feed: string;
  rows: readonly SdkMessageView[];
  parent?: { runId: string; messageId: string; deliveryId?: string };
  liveRunId?: string | null;
  turnParts: readonly TurnPart[];
  currentParent(): { runId: string; messageId: string } | undefined;
  project(rows: readonly SdkMessageView[]): Promise<HistoryEntry[]>;
  nativeReplies: SdkNativeReplyLinks;
  runtimeHistory: SdkRuntimeHistory;
  sessionRoot: string;
  localResources: SdkConversations["localResources"];
  readWindow(): SdkReadWindow | undefined;
  sdkHistoryBefore?: string;
  sdkHistoryScope: string;
  sdkTimelineRevision: number;
}) {
  const inputId = parent?.messageId, deliveryId = parent?.deliveryId;
  // The current PC reply is already shown by the live runtime projection, including tools.
  // Once that projection is gone, all persisted SDK message rows become visible.
  const visible =
    parent && parent.runId === liveRunId
      ? rows.filter(
          (row) =>
            row.sender_id !== "10000" ||
            [1, 4, 5].includes(row.message_type_id ?? -1) ||
            (row.reply_msg_id ?? row.reply_message?.id) !== parent.messageId,
        )
      : rows;
  let tree = await project(visible);
  nativeReplies.link(
    record.sessionId,
    tree,
    currentParent() === parent ? parent : undefined,
    liveRunId,
    turnParts,
  );
  tree = runtimeHistory.enrich(record.sessionId, tree);
  const images = await enrichGeneratedImageHistory(
    sessionRoot,
    record.sessionId,
    tree,
    {
      deliveries: localResources,
      feed,
      live:
        parent && parent.runId === liveRunId
          ? {
              parent: parent.messageId,
              callIds: runtimeHistory.imageCalls(record.sessionId, liveRunId),
            }
          : undefined,
    },
  );
  const sdkReadWindow = readWindow();
  tree = historyReadPositions(markSettledProcessIncomplete(images.tree, sdkRuntimeResult(runtimeExt), liveRunId), visible);
  if (parent && (!liveRunId || parent.runId === liveRunId))
    tree = tree.map((entry) =>
      entry.kind === "user" && entry.id === parent.messageId
        ? { ...entry, sdkActiveReplyParent: true as const }
        : entry,
    );
  return {
    ...historyResult(tree, images.unavailable),
    sdkRunResult: sdkRuntimeResult(runtimeExt),
    sdkHistoryBefore,
    sdkHistoryScope,
    sdkTimelineRevision,
    sdkReadWindow,
    phoneInput(requestId: string) {
      if (inputId && deliveryId === requestId)
        return { id: inputId, present: rows.some(row => row.id === inputId) };
    },
  };
}
