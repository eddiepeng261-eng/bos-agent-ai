import type { AgentStateView } from "../../shared/agent";
import type { NotificationProjection } from "./model";

export type NotificationListSnapshot = Pick<NotificationProjection, "unread" | "waiting">;
export function selectSessionNotice(
  sessionId: string,
  state: Pick<AgentStateView, "busy"> | undefined,
  snapshot: NotificationListSnapshot,
) {
  const entries = snapshot.unread.filter(
    (entry) =>
      entry.target.kind === "session" && entry.target.sessionId === sessionId,
  );
  const kind = snapshot.waiting.some(
    (entry) => entry.target.sessionId === sessionId,
  )
    ? "waiting"
    : state?.busy
      ? "running"
      : entries.some((entry) => entry.kind !== "completed")
        ? "unreadFailed"
        : entries.length
          ? "unreadCompleted"
          : "none";
  return { kind, unreadCount: entries.length } as {
    kind: "waiting" | "running" | "unreadFailed" | "unreadCompleted" | "none";
    unreadCount: number;
  };
}
export function selectScheduledUnread(snapshot: Pick<NotificationProjection, "unread">) {
  const byTask: Record<string, number> = {};
  let total = 0;
  for (const entry of snapshot.unread)
    if (entry.target.kind === "scheduledRun") {
      total++;
      byTask[entry.target.taskId] = (byTask[entry.target.taskId] ?? 0) + 1;
    }
  return { total, byTask };
}

export function displayedNotificationSession(
  page: string,
  mode: "work" | "chat",
  session: { id: string; kind: "work" | "chat" } | null | undefined,
  workDraft: boolean,
  chatDraft: boolean,
): string | null {
  const activeDraft = mode === "work" ? workDraft : chatDraft;
  return page === "workspace" && !activeDraft && session?.kind === mode
    ? session.id
    : null;
}
