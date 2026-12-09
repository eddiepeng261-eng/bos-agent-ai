import type { AgentStateView } from "../../shared/agent";
import type { HistoryEntry } from "../../shared/workspace";

export type DeliveredUser = AgentStateView["deliveredUsers"][number];
type VisibleDeliveredUser = {
  afterGroup: number;
  entry: HistoryEntry;
};

/** Keep delivered queue messages visible until the authoritative branch has
 * caught up. Correlate with native history keys or submission IDs so identical text stays
 * distinct and a history refresh replaces, rather than duplicates, the row. */
export function visibleDeliveredUsers(
  messages: HistoryEntry[],
  deliveredUsers: readonly DeliveredUser[],
  includePersisted = false,
): VisibleDeliveredUser[] {
  if (!deliveredUsers.length) return [];
  const historyByKey = new Map<string, HistoryEntry[]>();
  const historyBySubmission = new Map<string, HistoryEntry>();
  for (const entry of messages) {
    if (entry.kind !== "user") continue;
    if (entry.submissionId) historyBySubmission.set(entry.submissionId, entry);
    if (entry.messageKey)
      historyByKey.set(entry.messageKey, [...historyByKey.get(entry.messageKey) ?? [], entry]);
  }
  const visible: VisibleDeliveredUser[] = [];
  const matched = new Set<string>();
  for (const delivered of deliveredUsers) {
    const { queueId, messageKey } = delivered;
    const bySubmission = queueId ? historyBySubmission.get(queueId) : undefined;
    const persisted = bySubmission && !matched.has(bySubmission.id) ? bySubmission :
      messageKey ? historyByKey.get(messageKey)?.find(entry => !matched.has(entry.id)) : undefined;
    if (persisted) {
      matched.add(persisted.id);
      if (includePersisted) visible.push({ afterGroup: delivered.afterGroup, entry: persisted });
      continue;
    }
    visible.push({
      afterGroup: delivered.afterGroup,
      entry: {
        id: `delivered-user-${delivered.messageId}`,
        ...(delivered.messageKey ? { messageKey: delivered.messageKey } : {}),
        parentId: null,
        kind: "user",
        label: delivered.text.slice(0, 70) || "user",
        text: delivered.text,
        ...(delivered.attachments.length
          ? {
              attachments: delivered.attachments.map((attachment) => ({
                ...attachment,
              })),
            }
          : {}),
        ...(delivered.folders?.length
          ? { folders: delivered.folders.map((folder) => ({ ...folder })) }
          : {}),
        canContinue: true,
        timestamp: "",
        depth: 0,
      },
    });
  }
  return visible;
}

/** Hide non-withdrawable dispatching/steering queue items once the authoritative
 * session history already renders that exact submission as a user bubble. */
export function visibleQueuedMessages(
  messages: readonly Pick<HistoryEntry, "kind" | "submissionId">[] | undefined,
  queuedMessages: AgentStateView["queuedMessages"],
): AgentStateView["queuedMessages"] {
  if (!queuedMessages.length || !messages?.length) return queuedMessages;
  let persistedIds: Set<string> | undefined;
  for (const item of queuedMessages) {
    if (item.withdrawable) continue;
    if (!persistedIds) {
      persistedIds = new Set<string>();
      for (const entry of messages)
        if (entry.kind === "user" && entry.submissionId) persistedIds.add(entry.submissionId);
    }
    if (persistedIds.has(item.id))
      return queuedMessages.filter((entry) => entry.withdrawable || !persistedIds!.has(entry.id));
  }
  return queuedMessages;
}
