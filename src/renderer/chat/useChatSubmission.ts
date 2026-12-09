import { useUpdateDraftIssue } from "../updates/useUpdateDraft";
import { useEffect, useRef, useState } from "react";
import { toast } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { reportAttachmentSelectionError } from "./attachment-feedback";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { DesktopController } from "../useDesktop";
import { chatDraftKey, type ChatAttachmentOwner } from "../../shared/chat";
import {
  appendChatPendingSubmission,
  chatPromptText,
  createdChatSessionId,
  remainingChatPendingSubmissions,
  removeChatPendingSubmission,
  type ChatPendingSubmission,
} from "./chat-state";
import { MAX_ATTACHMENTS, type FileAttachment } from "../../shared/attachments";
import { parseUserFacingError } from "../../shared/user-error";
import { restoreUnsentItems, restoreUnsentText } from "./draft-recovery";
export function useChatSubmission(desktop: DesktopController) {
  const { t } = useTranslation();
  const current =
    !desktop.chatDraft && desktop.workspace.current?.summary.kind === "chat"
      ? desktop.workspace.current
      : null;
  const activeKey = desktop.chatDraft
    ? chatDraftKey(desktop.chatDraft.id)
    : (current?.summary.id ?? "");
  const [attachmentDrafts, setAttachments] = useState<
    Record<string, FileAttachment[]>
  >({});
  const [pending, setPending] = useState<
    Record<string, ChatPendingSubmission[]>
  >({});
  const [locks, setLocks] = useState<Record<string, boolean>>({});
  const lockRef = useRef(new Set<string>()),
    ref = useRef(desktop);
  ref.current = desktop;
  const selecting = useRef(0);
  useUpdateDraftIssue("chat", {
    selecting,
    attachments: attachmentDrafts,
    submission: () =>
      lockRef.current.values().next().value ??
      Object.keys(pending).find((key) => pending[key]?.length) ??
      Object.keys(locks).find((key) => locks[key]),
  });
  const attachments = attachmentDrafts[activeKey] ?? [],
    optimistic = pending[activeKey];
  const sessionId = current?.summary.id;
  const agent = useStore(
    desktop.agentStore,
    useShallow((state) => {
      const value = sessionId ? state.agents[sessionId] : undefined;
      return {
        busy: value?.busy,
        status: value?.status,
        admission: value?.admission,
        queuedMessages: value?.queuedMessages,
        queuePaused: value?.queuePaused,
        queueRevision: value?.queueRevision,
      };
    }),
  );
  const busy = Boolean(locks[activeKey] || agent?.busy);
  const sending = Boolean(locks[activeKey]);
  const [queueConfirmation, setQueueConfirmation] = useState<{
    sessionId: string;
    revision: number;
  } | null>(null);
  useEffect(() => {
    if (
      queueConfirmation &&
      (queueConfirmation.sessionId !== sessionId ||
        agent.busy ||
        queueConfirmation.revision !== agent.queueRevision)
    )
      setQueueConfirmation(null);
  }, [queueConfirmation, sessionId, agent.busy, agent.queueRevision]);
  useEffect(() => {
    if (!current || !optimistic?.length) return;
    const remaining = remainingChatPendingSubmissions(
      optimistic,
      current.branch,
    );
    if (remaining.length !== optimistic.length)
      setPending((values) => {
        if (remaining.length === 0) {
          const next = { ...values };
          delete next[activeKey];
          return next;
        }
        return { ...values, [activeKey]: remaining };
      });
  }, [current?.branch, optimistic, activeKey]);
  async function add(
    operation: (
      owner: ChatAttachmentOwner,
      limit: number,
    ) => Promise<FileAttachment[]>,
    selectionCount?: number,
  ) {
    const key = activeKey;
    if (!key || sending) return;
    const room = MAX_ATTACHMENTS - attachments.length;
    if (selectionCount !== undefined && selectionCount > room) {
      toast.info(t("main.maxFilesPerPick", {count: MAX_ATTACHMENTS}));
      return;
    }
    if (room <= 0) return;
    const owner: ChatAttachmentOwner = desktop.chatDraft
      ? { kind: "chat-draft", draftId: desktop.chatDraft.id }
      : { kind: "chat-session", sessionId: current!.summary.id };
    selecting.current++;
    try {
      const added = await operation(owner, room);
      setAttachments((v) => ({
        ...v,
        [key]: [...(v[key] ?? []), ...added].slice(0, MAX_ATTACHMENTS),
      }));
    } catch (e) {
      if (ref.current.getChatActiveKey() === key) {
        reportAttachmentSelectionError(e, t, toast.info, ref.current.failure);
      }
    } finally { selecting.current--; }
  }
  async function sendQueued(queueId: string) {
    if (!sessionId || sending || agent.busy || agent.admission) return;
    try {
      await desktop.agentAction({
        action: "sendQueued",
        sessionId,
        queueId,
        expectedQueueRevision: agent.queueRevision ?? 0,
      });
    } catch (error) {
      desktop.failure(error);
    }
  }
  async function send(
    queueChoice?: "clear" | "keep",
    expectedQueueRevision?: number,
  ) {
    const sourceKey = activeKey,
      sourceDraft = desktop.chatDraft,
      draftText = desktop.getDraft(sourceKey).trim(),
      files = [...attachments];
    const text = chatPromptText(draftText);
    const queueState = current
      ? desktop.agentStore.getState().agents[current.summary.id]
      : undefined;
    if (
      !sourceKey ||
      sending ||
      desktop.crashed ||
      lockRef.current.has(sourceKey)
    )
      return;
    if (queueState?.status === "stopping") return;
    if (!text && !files.length) {
      const head = queueState?.queuedMessages.find((item) => item.withdrawable);
      if (head && queueState?.queuePaused && !queueState.busy)
        await sendQueued(head.id);
      return;
    }
    if (
      !queueChoice &&
      queueState?.queuePaused &&
      !queueState.busy &&
      queueState.queuedMessages.length
    ) {
      setQueueConfirmation({
        sessionId: current!.summary.id,
        revision: queueState.queueRevision,
      });
      return;
    }
    lockRef.current.add(sourceKey);
    setLocks((v) => ({ ...v, [sourceKey]: true }));
    let id = current?.summary.id,
      accepted = false;
    let promptAttempted = false;
    const submissionId = crypto.randomUUID();
    const enqueue = Boolean(
      queueState &&
        (queueState.busy ||
          queueState.admission ||
          queueState.status === "starting"),
    );
    const pendingSubmission = {
      id: submissionId,
      text,
      attachments: files,
      fromLength: sourceDraft ? 0 : current!.branch.length,
      afterEntryId: !sourceDraft && current?.summary.sdkFeedId ? current.branch.at(-1)?.id : undefined,
    };
    if (!enqueue) {
      desktop.updateDraft(sourceKey, "", { sync: true });
      setAttachments((v) => ({ ...v, [sourceKey]: [] }));
      setPending((values) => appendChatPendingSubmission(values, sourceKey, pendingSubmission));
    }
    try {
      if (sourceDraft) {
        const snapshot = await desktop.materializeChat(
          sourceDraft.groupId,
          sourceDraft.id,
          (createdId) => {
            setPending((values) => appendChatPendingSubmission(values, createdId, pendingSubmission));
          },
        );
        // `current` is shared last-writer-wins state. The create response's
        // explicit id is the only safe target for this submission.
        id = createdChatSessionId(snapshot);
        lockRef.current.add(id);
        setLocks((v) => ({ ...v, [id!]: true }));
        await desktop.bindChatAttachments(
          sourceDraft.id,
          id,
          files.map((f) => f.id),
        );
      }
      if (!id) throw new Error("Chat not available");
      lockRef.current.add(id);
      setLocks((v) => ({ ...v, [id!]: true }));
      promptAttempted = true;
      const result = await desktop.agentAction({
        action: enqueue ? "followUp" : "prompt",
        ...(enqueue ? { queueId: submissionId } : { requestId: submissionId }),
        sessionId: id,
        text,
        attachmentIds: files.map((f) => f.id),
        mode: "ask",
        ...(!enqueue && queueChoice
          ? { queueDisposition: queueChoice, expectedQueueRevision }
          : {}),
      });
      accepted = true;
      if (!enqueue && result.state.modelUnavailableRequestId === submissionId) {
        setPending((values) => removeChatPendingSubmission(values, id!, submissionId));
      } else if (!enqueue && result.state.status === "stopped" && result.state.editorText !== null) {
        const stoppedSession = id;
        restoreUnsentText(desktop, stoppedSession, result.state.editorText);
        setAttachments((values) => ({ ...values, [stoppedSession]: restoreUnsentItems(files, values[stoppedSession] ?? []) }));
        setPending((values) => removeChatPendingSubmission(values, stoppedSession, submissionId));
      }
      if (enqueue) {
        desktop.updateDraft(sourceKey, "", { sync: true });
        setAttachments((v) => ({ ...v, [sourceKey]: [] }));
      }
      await desktop.syncWorkspace();
    } catch (e) {
      let empty = Boolean(sourceDraft);
      if (sourceDraft && id) {
        // An uncertain IPC result may already have reached OMP. Only delete
        // the new session when sending never began or Main confirms it did not.
        if (
          !promptAttempted ||
          parseUserFacingError(e)?.outcome === "not_started"
        ) {
          try {
            await desktop.discardSession(id);
          } catch {
            empty = false;
            await desktop.syncWorkspace();
          }
        } else {
          empty = false;
        }
      }
      if (!accepted && (empty || !sourceDraft)) {
        desktop.updateDraft(sourceKey, text, { sync: true });
        setAttachments((v) => ({ ...v, [sourceKey]: files }));
      } else if (!accepted && id) {
        desktop.updateDraft(id, text, { sync: true });
        if (promptAttempted) setAttachments((v) => ({ ...v, [id!]: files }));
      }
      if (sourceDraft && empty) ref.current.restoreChatDraft(sourceDraft, id);
      if (id)
        setPending((values) =>
          removeChatPendingSubmission(values, id!, submissionId),
        );
      if (
        ref.current.getChatActiveKey() === sourceKey ||
        ref.current.getChatActiveKey() === id
      )
        ref.current.failure(e);
    } finally {
      if (sourceDraft)
        setPending((values) => removeChatPendingSubmission(values, sourceKey, submissionId));
      lockRef.current.delete(sourceKey);
      if (id) lockRef.current.delete(id);
      setLocks((v) => ({
        ...v,
        [sourceKey]: false,
        ...(id ? { [id]: false } : {}),
      }));
      if (!accepted && id) await desktop.syncWorkspace();
    }
  }
  return {
    activeKey,
    text: desktop.getDraft(activeKey),
    attachments,
    optimistic,
    pendingSessionTitles: Object.fromEntries(
      Object.entries(pending)
        .filter(([, entries]) => entries.length > 0)
        .map(([id, entries]) => [id, entries[0]!.text]),
    ),
    busy,
    sending,
    agentBusy: Boolean(agent?.busy),
    queuedMessages: agent?.queuedMessages ?? [],
    queuePaused: Boolean(agent?.queuePaused),
    queueRevision: agent?.queueRevision ?? 0,
    agentStatus: agent.status,
    queueConfirmation,
    cancelQueueSend: () => setQueueConfirmation(null),
    confirmQueueSend: async (choice: "clear" | "keep") => {
      const confirmation = queueConfirmation;
      setQueueConfirmation(null);
      if (confirmation && confirmation.sessionId === sessionId)
        await send(choice, confirmation.revision);
    },
    sendQueued,
    withdrawQueued: async (queueId: string) => {
      if (!sessionId || sending) return;
      try {
        const item = desktop.agentStore
          .getState()
          .agents[
            sessionId
          ]?.queuedMessages.find((entry) => entry.id === queueId && entry.withdrawable);
        if (!item) return;
        await desktop.agentAction({
          action: "withdrawQueued",
          sessionId,
          queueId,
        });
        const previous = desktop.getDraft(sessionId);
        desktop.updateDraft(
          sessionId,
          [previous, item.text].filter(Boolean).join("\n"),
          { sync: true },
        );
        setAttachments((values) => ({
          ...values,
          [sessionId]: [...(values[sessionId] ?? []), ...item.attachments],
        }));
      } catch (error) {
        desktop.failure(error);
      }
    },
    send,
    updateText: (text: string) =>
      desktop.updateDraft(activeKey, text, { sync: true }),
    stop: () =>
      current
        ? desktop
            .agentAction({
              action: "stop",
              sessionId: current.summary.id,
              runId:
                desktop.agentStore.getState().agents[current.summary.id]
                  ?.runId ?? null,
            })
            .catch(desktop.failure)
        : Promise.resolve(),
    chooseAttachments: () =>
      add((owner, limit) => desktop.chooseAttachments(limit, owner)),
    pasteAttachments: (files: File[]) =>
      add((owner, limit) => desktop.pasteAttachments(files, limit, owner), files.length),
    removeAttachment: (id: string) => {
      if (!activeKey) return;
      setAttachments((v) => ({
        ...v,
        [activeKey]: (v[activeKey] ?? []).filter((f) => f.id !== id),
      }));
    },
    dropAttachments: (files: File[]) =>
      add((owner, limit) => desktop.dropAttachments(files, limit, owner), files.length),
  };
}
