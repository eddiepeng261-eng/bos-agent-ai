import { submissionBranchStart } from "./submission-boundary";
import { composerInput } from "../../shared/composer-shortcuts";
import {
  chatDraftKey,
  chatRecentSessions,
  type ChatDraft,
} from "../../shared/chat";
import type { SessionSummary } from "../../shared/workspace";
import type { Workspace } from "../../shared/workspace";
import type { SdkConversationItem } from "../../shared/sdk-conversations";
import type { FileAttachment } from "../../shared/attachments";
import type { AppConfig } from "../../shared/model-config";
import {
  idleForSession,
  type AgentStateView as AgentState,
} from "../../shared/agent";

export type ChatPendingSubmission = {
  id: string;
  text: string;
  attachments: FileAttachment[];
  fromLength: number;
  afterEntryId?: string;
};

export function appendChatPendingSubmission(
  pending: Record<string, ChatPendingSubmission[]>,
  sessionId: string,
  submission: ChatPendingSubmission,
): Record<string, ChatPendingSubmission[]> {
  return {
    ...pending,
    [sessionId]: [...(pending[sessionId] ?? []), submission],
  };
}

export function removeChatPendingSubmission(
  pending: Record<string, ChatPendingSubmission[]>,
  sessionId: string,
  submissionId: string,
): Record<string, ChatPendingSubmission[]> {
  const current = pending[sessionId];
  if (!current) return { ...pending };
  const next = current.filter((item) => item.id !== submissionId);
  if (next.length === current.length) return { ...pending };
  if (next.length === 0) {
    const result = { ...pending };
    delete result[sessionId];
    return result;
  }
  return { ...pending, [sessionId]: next };
}

/** Remove only optimistic users that have appeared in the session branch. */
export function remainingChatPendingSubmissions(
  pending: readonly ChatPendingSubmission[] | undefined,
  branch: readonly { id?: string; kind: string; text: string; submissionId?: string }[] | undefined,
): ChatPendingSubmission[] {
  if (!pending?.length) return [];
  const entries = branch ?? [];
  const persistedIds = new Set(entries.filter(entry => entry.kind === "user").map(entry => entry.submissionId));
  const remaining = pending.filter(item => !persistedIds.has(item.id)).map(item => ({
    item, start: submissionBranchStart(entries, item), displayText: composerInput(item.text).text,
  }));
  for (const [entryIndex, entry] of entries.entries()) {
    if (!remaining.length) break;
    if (entry.kind !== "user" || entry.submissionId) continue;
    const index = remaining.findIndex(({ item, start, displayText }) =>
      entryIndex >= start && (entry.text === item.text || entry.text === displayText));
    if (index >= 0) remaining.splice(index, 1);
  }
  return remaining.map(({item}) => item);
}

/** Keep received partial output visible after Stop until history owns it. */
export function shouldRenderChatAgentOverlay(state: AgentState): boolean {
  return (
    state.status !== "stopped" ||
    Boolean(
      state.text ||
        state.thinkingText ||
        state.turnParts.length ||
        state.deliveredUsers.length,
    )
  );
}

export const createChatDraft = (
  groupId: string | null,
  id: string,
): ChatDraft => ({ id, groupId });

/** The workspace `current` field is shared last-writer-wins state. */
export function createdChatSessionId(snapshot: Workspace): string {
  if (snapshot.createdSessionId) return snapshot.createdSessionId;
  throw new Error("Chat creation did not identify its session");
}

export function chatPromptText(text: string): string {
  return text.trim();
}

export function workComposerConfigured(
  config: Pick<AppConfig, "provider" | "model" | "credentials"> | undefined,
  sessionProvider?: string,
): boolean {
  return Boolean(config?.model && config.credentials.includes(sessionProvider ?? config.provider));
}

export const canActivateMaterializedChat = (
  activeKey: string,
  sourceDraftId: string,
): boolean => activeKey === chatDraftKey(sourceDraftId);
export const canRestoreChatDraft = (
  activeKey: string,
  sourceDraftId: string,
  sessionId?: string,
): boolean =>
  canActivateMaterializedChat(activeKey, sourceDraftId) ||
  activeKey === sessionId;

/**
 * Live agent state is delivered independently from workspace navigation. A
 * stale or mismatched entry must never be used to render the selected Chat;
 * otherwise a reply from the previous conversation can appear in the new one
 * until its history refreshes.
 */
export function sessionAgentState(
  state: AgentState | undefined,
  sessionId: string | null,
): AgentState {
  return state?.sessionId === sessionId ? state : idleForSession(sessionId);
}

const listedChat = (session: SessionSummary) =>
  session.kind === "chat" && !session.archivedAt;

/**
 * SDK membership is the directory authority. A nonselected session has an
 * unloaded (zero-count) history summary, which must not hide a persisted Feed.
 * Main projects SDK group membership onto execution records. Unopened Feeds
 * retain their Project ID and are adopted only when selected through openSdkFeed.
 */
export function chatDirectory(
  sessions: readonly SessionSummary[],
  sdkItems?: readonly SdkConversationItem[],
  pendingTitles: Readonly<Record<string, string>> = {},
) {
  const feeds = new Map<string, SdkConversationItem>();
  const pending = (session: SessionSummary) =>
    listedChat(session) && Boolean(pendingTitles[session.id]);
  if (!sdkItems)
    return {
      recent: sessions
        .filter((session) => listedChat(session) &&
          (session.messageCount > 0 || pending(session)))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      unopened: [],
      feeds,
    };
  const chats = new Map(
    sessions
      .filter((session) => session.kind === "chat")
      .map((session) => [session.id, session]),
  );
  const unopened: SdkConversationItem[] = [];
  for (const item of sdkItems) {
    if (item.kind !== "chat") continue;
    if (item.runtimeSessionId && chats.has(item.runtimeSessionId))
      feeds.set(item.runtimeSessionId, item);
    else unopened.push(item);
  }
  return {
    recent: sessions
      .filter((session) => listedChat(session) && (feeds.has(session.id) || pending(session)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    unopened,
    feeds,
  };
}

export function partitionChatRecents(
  sessions: readonly SessionSummary[],
  now: Date,
) {
  return partitionChatSessions(chatRecentSessions(sessions), now);
}

/** Partition already-authorized directory members without reading history. */
export function partitionChatSessions(
  sessions: readonly SessionSummary[],
  now: Date,
) {
  const start = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    ).getTime(),
    end = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
    ).getTime();
  return {
    today: sessions.filter(
      (s) => +new Date(s.updatedAt) >= start && +new Date(s.updatedAt) < end,
    ),
    earlier: sessions.filter(
      (s) => +new Date(s.updatedAt) < start || +new Date(s.updatedAt) >= end,
    ),
  };
}
