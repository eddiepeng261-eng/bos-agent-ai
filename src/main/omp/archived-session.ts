import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { SdkConversations } from "../bos-sdk/conversations";
import type { UsageSession } from "../../shared/usage";
import type { OmpSessionIndexStore } from "./session-index";
import type { OmpDataPaths } from "./data-paths";
import type { DesktopState } from "./desktop-state";

/** Validate local resources first, delete through SDK, then clean local execution state. */
export async function deleteStoredSession(
  sessionId: string,
  {
    index,
    paths,
    lifecycle,
    conversations,
    deleteSdkFeed = false,
    chat = false,
    work = false,
    preserveAttachments = false,
    preserveWorktree = false,
    updateState,
  }: {
    index: OmpSessionIndexStore;
    paths: OmpDataPaths;
    lifecycle: {
      stopSession(id: string, idleReserved?: boolean): Promise<void>;
      purgeBrowser?(id: string): Promise<void>;
      prepareUsageDeletion?(session: UsageSession): Promise<() => Promise<void>>;
    } | null;
    conversations?: SdkConversations;
    deleteSdkFeed?: boolean;
    chat?: boolean;
    work?: boolean;
    preserveAttachments?: boolean;
    preserveWorktree?: boolean;
    updateState: (
      update: (state: DesktopState) => DesktopState,
    ) => Promise<void>;
  },
): Promise<void> {
  const record = await index.get(sessionId);
  if (
    !record ||
    (!chat && !work && !record.archivedAt && !(deleteSdkFeed && record.sdkConversation))
  )
    throw new Error("Only an archived session can be permanently deleted");
  if (work && record.kind !== "work")
    throw new Error("Only Work conversations can be deleted here");
  if (chat && record.kind !== "chat")
    throw new Error("Only Chat conversations can be deleted here");
  if (chat && record.sdkConversation && !conversations)
    throw new Error("SDK conversations unavailable");
  if (deleteSdkFeed && !chat && !work && record.sdkConversation) {
    if (!conversations) throw new Error("SDK conversations unavailable");
    const snapshot = await conversations.snapshot(await index.list());
    if (!snapshot.archived.some((feed) => feed.runtimeSessionId === sessionId))
      throw new Error("Only an archived SDK Feed can be permanently deleted");
  }
  if (record.worktree && !preserveWorktree)
    throw new Error(
      "Resolve the managed worktree before permanently deleting this session",
    );
  if (!lifecycle) throw new Error("OMP session lifecycle is unavailable");
  await lifecycle.stopSession(sessionId, preserveAttachments);
  await lifecycle?.purgeBrowser?.(sessionId);
  const retireUsage = await lifecycle.prepareUsageDeletion?.(record);
  if (deleteSdkFeed && record.sdkConversation) {
    if (!conversations) throw new Error("SDK conversations unavailable");
    if (chat || work) await conversations.deleteConversation(record.sdkConversation.feedId, true, work ? "work" : "chat");
    else await conversations.deleteArchived(record.sdkConversation.feedId);
  }
  await retireUsage?.();
  await Promise.all([
    rm(join(paths.sessionRoot, sessionId), {
      recursive: true,
      force: true,
    }),
    ...(!preserveAttachments ? [rm(join(paths.hostAttachmentDirectory, sessionId), {
      recursive: true,
      force: true,
    })] : []),
  ]);
  await updateState((state) => {
    const sessionMeta = { ...state.sessionMeta };
    const sessionPermissions = { ...state.sessionPermissions };
    delete sessionPermissions[sessionId];
    const sessionThinking = { ...state.sessionThinking };
    delete sessionThinking[sessionId];
    const chatGroupBySession = { ...state.chatGroupBySession };
    delete chatGroupBySession[sessionId];
    delete sessionMeta[sessionId];
    const expertSelections = { ...state.expertSelections },
      expertSnapshots = { ...state.expertSnapshots },
      expertLocked = { ...state.expertLocked };
    delete expertSelections[sessionId];
    delete expertSnapshots[sessionId];
    delete expertLocked[sessionId];
    return {
      ...state,
      pins: state.pins.filter(
        (item) => item.kind !== "session" || item.sessionId !== sessionId,
      ),
      sessionMeta,
      sessionPermissions,
      sessionThinking,
      chatGroupBySession,
      expertSelections,
      expertSnapshots,
      expertLocked,
      currentSessionId:
        state.currentSessionId === sessionId ? null : state.currentSessionId,
    };
  });
  await index.delete(sessionId);
}
