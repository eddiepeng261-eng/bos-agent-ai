import { submissionHistoryCutoff } from "./submission-boundary";
import { useQueueFeedback } from "./useQueueFeedback";
import { useUpdateDraftIssue } from "../updates/useUpdateDraft";
import { useComposerOptions } from "./useComposerOptions";
import { recoverDraftRun, restoreUnsentItems, restoreUnsentText, type DraftRun } from "./draft-recovery";
import { useRecoveredPrompt } from "./useRecoveredPrompt";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useSubmissionAttachments } from "./useSubmissionAttachments";
import { useTranslation } from "react-i18next";
import type { DesktopController } from "../useDesktop";
import {
  DEFAULT_INTERACTION_MODE,
  resolveInteractionMode,
  type InteractionMode,
} from "../../shared/agent";
import type { ExecutionStrategy } from "../../shared/orchestration";
import type { PermissionTier } from "../../shared/permissions";
import type { FileAttachment } from "../../shared/attachments";
import { draftKey, moveKeyedEntry } from "../../shared/workspace";
import { extractMentionPaths } from "../../shared/mentions";
import { optimisticUserLanded } from "./tool-groups";
import { parseUserFacingError } from "../../shared/user-error";
import {
  sendOptimisticPrompt,
  promptHistoryLength,
  type TrackedSubmission as Submission,
} from "./submission-prompt";
export { promptHistoryLength } from "./submission-prompt";

export function useSubmission(
  desktop: Pick<
    DesktopController,
    | "workspace"
    | "draft"
    | "exitDraft"
    | "resumeDraft"
    | "syncWorkspace"
    | "materialize"
    | "discardSession"
    | "getDraft"
    | "agentStore"
    | "workspaceAction"
    | "crashed"
    | "ready"
    | "updateDraft"
    | "agentAction"
    | "failure"
    | "create"
    | "chooseAttachments"
    | "dropAttachments"
    | "dropItems"
    | "pasteAttachments"
    | "workflow"
    | "orchestrationAction"
  >,
) {
  const { t } = useTranslation();
  const { workspace, crashed, draft, agentStore } = desktop;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // Match WorkspacePage's visible session: workspace.current may still hold
  // a background task while its replacement draft is being composed.
  const current =
    !draft && workspace.current?.summary.kind === "work"
      ? workspace.current
      : null;
  // The draft composer and real sessions share one keyed state namespace; the
  // draft key keeps unsent text/attachments out of any session's history.
  const activeKey = draft
    ? draftKey(draft.cwd, draft.projectId, draft.unbound)
    : (current?.summary.id ?? "");
  const { queueFailure, setQueueFailure, startQueueOperation, reportQueueFailure } = useQueueFeedback(activeKey);
  const [submissions, setSubmissions] = useState<Record<string, Submission>>(
    {},
  );
  const {
    attachmentDrafts, setAttachmentDrafts, folderDrafts, setFolderDrafts,
    selecting, attachments, folders, updateAttachments, updateFolders,
    addAttachments, addDroppedAttachments, addPastedAttachments, removeAttachment,
  } = useSubmissionAttachments(desktop, activeKey, current?.summary.id);
  const { interactionModes, setInteractionModes, executionStrategies, setExecutionStrategies,
    draftPermissionTiers, setDraftPermissionTiers } = useComposerOptions();
  const interactionModesRef = useRef(interactionModes);
  interactionModesRef.current = interactionModes;
  const executionStrategiesRef = useRef(executionStrategies);
  executionStrategiesRef.current = executionStrategies;
  const draftRun = useRef<DraftRun | null>(null);
  const sending = useRef(false);
  // Queue controls share the lock; only composer sends own a draft hint.
  const [sendLock, setSendLock] = useState<{ composerKey?: string } | null>(null);
  const [queueConfirmation, setQueueConfirmation] = useState<{
    sessionId: string;
    revision: number;
  } | null>(null);
  useUpdateDraftIssue("work", {
    selecting,
    attachments: attachmentDrafts,
    folders: folderDrafts,
    submission: () =>
      sendLock?.composerKey ??
      Object.keys(submissions)[0] ??
      (sending.current || sendLock !== null ? true : undefined),
  });
  // 普通聊天默认 Agent；只读权限由本次明确选择保留，不恢复历史 Plan。
  const sessionId = !draft ? current?.summary.id : undefined;
  const sessionAgent = useStore(
    agentStore,
    useShallow((state) => {
    const agent = sessionId ? state.agents[sessionId] : undefined;
    return {
      busy: agent?.busy,
      strategy: agent?.strategy,
      generation: agent?.generation,
      runId: agent?.runId,
      queuedMessages: agent?.queuedMessages,
      queuePaused: agent?.queuePaused,
      queueRevision: agent?.queueRevision,
        admission: agent?.admission,
    };
    }),
  );
  const submission = activeKey ? (submissions[activeKey] ?? null) : null;
  const recoveryStates = useStore(
    agentStore,
    useShallow((state) =>
    Object.keys(submissions).flatMap((id) => {
      const agent = state.agents[id];
        return [
          id,
          agent?.runId,
          agent?.status,
          agent?.editorText,
          agent?.lastAdmissionRequestId,
          agent?.modelUnavailableRequestId,
        ];
    }),
    ),
  );
  const interactionMode = activeKey
    ? resolveInteractionMode(interactionModes[activeKey], undefined)
    : DEFAULT_INTERACTION_MODE;
  const executionStrategy = activeKey
    ? (executionStrategies[activeKey] ??
      (sessionAgent?.strategy === "auto"
        ? undefined
        : sessionAgent?.strategy) ??
      "single")
    : "single";
  // 草稿换绑定的另一半：文本随 useDesktop.startDraft 迁移，附件/交互模式/
  // 执行策略/权限档在这里按 key 同步迁移（useLayoutEffect 保证重绘前完成，不闪
  // 空帧）。草稿与真实会话之间不迁移：这两套 key 语义不同。
  const previousDraftKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = draft
      ? draftKey(draft.cwd, draft.projectId, draft.unbound)
      : null;
    const from = previousDraftKey.current;
    previousDraftKey.current = key;
    if (!key || !from || from === key) return;
    setAttachmentDrafts((values) => moveKeyedEntry(values, from, key));
    setFolderDrafts((values) => moveKeyedEntry(values, from, key));
    setInteractionModes((values) => moveKeyedEntry(values, from, key));
    setExecutionStrategies((values) => moveKeyedEntry(values, from, key));
    setDraftPermissionTiers((values) => moveKeyedEntry(values, from, key));
  }, [draft, setInteractionModes, setExecutionStrategies, setDraftPermissionTiers]);
  const recoveredAdmission = useRecoveredPrompt({
    current,
    agentStore,
    ready: desktop.ready,
    submitting: Boolean(submission),
    restore: (sessionId, pending) => {
      setInteractionModes((values) => ({ ...values, [sessionId]: pending.mode }));
      setExecutionStrategies((values) => ({ ...values, [sessionId]: pending.strategy }));
      if (desktop.getDraft(sessionId).trim()) return;
      desktop.updateDraft(sessionId, pending.text, { sync: true });
      updateAttachments(sessionId, [...pending.attachments]);
      updateFolders(sessionId, [...(pending.folders ?? [])]);
    },
  });
  useEffect(() => {
    if (!submission || !current) return;
    if (
      current.summary.id === submission.id &&
      optimisticUserLanded(current.branch, submission)
    ) {
      setSubmissions((values) => {
        if (!(submission.id in values)) return values;
        const next = { ...values };
        delete next[submission.id];
        return next;
      });
      if (draftRun.current?.sessionId === submission.id)
        draftRun.current = null;
    }
  }, [submission, current?.summary.id, current?.branch]);
  useEffect(() => {
    if (!crashed) return;
    setSubmissions((values) => {
      for (const item of Object.values(values)) {
        desktop.updateDraft(item.id, item.text, { sync: true });
        updateAttachments(item.id, item.attachments);
        updateFolders(item.id, item.folders ?? []);
      }
      return {};
    });
  }, [crashed]);
  useEffect(() => {
    if (
      queueConfirmation &&
      (current?.summary.id !== queueConfirmation.sessionId ||
        sessionAgent.busy ||
        sessionAgent.queueRevision !== queueConfirmation.revision)
    )
      setQueueConfirmation(null);
  }, [
    current?.summary.id,
    sessionAgent.busy,
    sessionAgent.queueRevision,
    queueConfirmation,
  ]);
  // The first message has a separate rollback path below.
  useEffect(() => {
    if (sending.current) return;
    const { agents } = agentStore.getState();
    for (const item of Object.values(submissions)) {
      if (draftRun.current?.sessionId === item.id) continue;
      const state = agents[item.id];
      if (item.requestId && state?.modelUnavailableRequestId === item.requestId) {
        setSubmissions(({ [item.id]: _, ...values }) => values);
        continue;
      }
      if (!state || state.lastAdmissionRequestId !== item.requestId ||
        (state.status !== "failed" && state.status !== "stopped") || state.editorText === null) continue;
      restoreUnsentText(desktop, item.id, state.editorText);
      setAttachmentDrafts((values) => ({ ...values, [item.id]: restoreUnsentItems(item.attachments, values[item.id] ?? []) }));
      setFolderDrafts((values) => ({ ...values, [item.id]: restoreUnsentItems(item.folders ?? [], values[item.id] ?? []) }));
      setSubmissions(({ [item.id]: _, ...values }) => values);
    }
  }, [agentStore, desktop, recoveryStates, sendLock, setAttachmentDrafts, setFolderDrafts, submissions]);
  // Await prompt admission before recovery. Main must confirm an empty draft
  // before rollback; an existing SDK Feed or native message keeps the session.
  useEffect(() => {
    const run = draftRun.current;
    if (!run || sending.current) return;
    const state = agentStore.getState().agents[run.sessionId];
    if (!state) return;
    if (state.status === "failed" || state.status === "stopped") {
      draftRun.current = null;
      const requestId = submissions[run.sessionId]?.requestId;
      if (state.editorText === null && (!requestId || state.modelUnavailableRequestId !== requestId)) return;
      setSubmissions((values) => {
        const next = { ...values };
        delete next[run.sessionId];
        return next;
      });
      if (state.editorText === null) return;
      void recoverDraftRun(
        run, state.editorText, desktop, () => draftRef.current, updateAttachments, updateFolders,
      ).catch((error) => desktop.failure(error));
      return;
    }
    if (
      ["running", "waiting_input", "settled", "compacting"].includes(
        state.status,
      )
    )
      draftRun.current = null;
  }, [agentStore, recoveryStates, sendLock, submissions]);
  const send = async (
    mode: "prompt" | "steer" | "followUp",
    queueChoice?: "clear" | "keep",
    expectedQueueRevision?: number,
  ) => {
    if (!current || draft || sending.current) return;
    const sessionId = current.summary.id;
    const queueState = agentStore.getState().agents[sessionId];
    const draftText = desktop.getDraft(sessionId);
    const selectedAttachments = attachmentDrafts[sessionId] ?? [];
    const selectedFolders = folderDrafts[sessionId] ?? [];
    if (!draftText.trim() && !selectedAttachments.length && !selectedFolders.length) {
      const head = queueState?.queuedMessages.find(item => item.withdrawable);
      if (head && queueState?.queuePaused && !queueState.busy)
        await sendQueued(head.id);
      return;
    }
    if (
      !queueChoice &&
      !queueState?.busy &&
      queueState?.queuePaused &&
      queueState.queuedMessages.length
    ) {
      setQueueConfirmation({ sessionId, revision: queueState.queueRevision });
      return;
    }
    const text = draftText;
    // 无草稿时 activeKey 就是 sessionId：直接用派生值（含后端回退），
    // 协作会话的追问/插话才不会退回单 Agent。
    const currentMode = resolveInteractionMode(
      interactionModesRef.current[sessionId],
      undefined,
    );
    const currentStrategy = executionStrategy;
    const workflow = desktop.workflow;
    sending.current = true;
    setSendLock({ composerKey: sessionId });
    // 工作流占用而主 Agent 空闲时仍按后续消息排队；显式插话只用于
    // 正在运行的 Agent，不把它误送到已结束的回合。
    const deliverAs =
      mode === "prompt" &&
      (queueState?.admission ||
        (workflow &&
          ["running", "waiting_input"].includes(workflow.workflow.status) &&
          !queueState?.busy))
        ? "followUp"
        : mode;
    const queuedId = deliverAs !== "prompt" ? crypto.randomUUID() : null;
    const requestId =
      deliverAs === "prompt"
        ? crypto.randomUUID()
        : undefined;
    let promptFromLength = current.branch.length;
    try {
    if (deliverAs === "prompt") {
      // Show pending input immediately, but retain its editable draft until
      // Main acknowledges admission. Submission is not proof of execution.
      setSubmissions((values) => ({
        ...values,
        [sessionId]: {
          id: sessionId,
          ...(requestId ? { requestId } : {}),
          text,
          attachments: selectedAttachments,
          folders: selectedFolders,
          runId: null,
          fromLength: promptFromLength,
          historyReady: false,
        },
      }));
      // The previous settled reply may already be durable while the renderer
      // still has the pre-settlement workspace snapshot. Refresh before OMP
      // resets its live projection for the next run, otherwise historyCutoff
      // can hide that reply until a later refresh (or make it look missing).
      const synced =
        typeof desktop.syncWorkspace === "function"
          ? await desktop.syncWorkspace()
          : undefined;
      promptFromLength = promptHistoryLength(
        sessionId,
        current.branch.length,
        synced || undefined,
      );
      const promptView = synced?.current?.summary.id === sessionId ? synced.current : current;
      setSubmissions((values) => {
        const submission = values[sessionId];
        if (!submission || submission.text !== text || submission.id !== sessionId)
          return values;
        return {
          ...values,
          [sessionId]: {
            ...submission,
            fromLength: promptFromLength,
            afterEntryId: promptView.summary.sdkFeedId ? promptView.branch.at(-1)?.id : undefined,
            historyReady: true,
          },
        };
      });
    }
      const result = await desktop.agentAction({
        action: deliverAs,
        ...(requestId ? { requestId } : {}),
        ...(deliverAs === "prompt" && queueChoice
          ? { queueDisposition: queueChoice, expectedQueueRevision }
          : {}),
        sessionId,
        text,
        ...(deliverAs !== "prompt" && queuedId ? { queueId: queuedId } : {}),
        mode: currentMode,
        // prompt/followUp/steer 都带上当前策略：协作会话的追问和插话
        // 不回退到单 Agent；steer 不开启新运行，字段仅被忽略。
        strategy: currentStrategy,
        ...(selectedAttachments.length
          ? { attachmentIds: selectedAttachments.map((item) => item.id) }
          : {}),
        ...(selectedFolders.length
          ? { folderIds: selectedFolders.map((item) => item.id) }
          : {}),
        ...(extractMentionPaths(text).length
          ? { mentionPaths: extractMentionPaths(text) }
          : {}),
      });
      if (deliverAs !== "prompt") {
        // agentAction has applied Main's accepted queue projection. Until
        // then, the draft is the only visible copy of this pending input.
        desktop.updateDraft(sessionId, "", { sync: true });
        updateAttachments(sessionId, []);
        updateFolders(sessionId, []);
      } else {
        // A delayed acknowledgment belongs only to the submitted content.
        // Preserve a newer draft and any files added while it was pending.
        if (desktop.getDraft(sessionId) === text)
          desktop.updateDraft(sessionId, "", { sync: true });
        setAttachmentDrafts((values) => ({
          ...values,
          [sessionId]: (values[sessionId] ?? []).filter(
            (item) => !selectedAttachments.some((sent) => sent.id === item.id),
          ),
        }));
        setFolderDrafts((values) => ({
          ...values,
          [sessionId]: (values[sessionId] ?? []).filter(
            (item) => !selectedFolders.some((sent) => sent.id === item.id),
          ),
        }));
      }
      if (deliverAs === "prompt")
        setSubmissions((values) => {
          const currentSubmission = values[sessionId];
          if (
            !currentSubmission ||
            currentSubmission.text !== text ||
            currentSubmission.id !== sessionId
          )
            return values;
          return {
            ...values,
            [sessionId]: { ...currentSubmission, runId: result.state.runId },
          };
        });
    } catch (error) {
      const deliveryUncertain =
        parseUserFacingError(error)?.outcome !== "not_started";
      if (deliverAs === "prompt") {
        setSubmissions((values) => {
          const next = { ...values };
          delete next[sessionId];
          return next;
        });
      }
      // Prompt content has not been cleared; restoring it here could replace
      // a newer draft. Queue rejection keeps its existing recovery behavior.
      if (deliverAs !== "prompt" && !deliveryUncertain) {
        desktop.updateDraft(sessionId, text, { sync: true });
        updateAttachments(sessionId, selectedAttachments);
        updateFolders(sessionId, selectedFolders);
      }
      desktop.failure(error);
    } finally {
      sending.current = false;
      setSendLock(null);
    }
  };
  /** Send a programmatic prompt through the same optimistic transcript path as
   * the composer. Used when another UI creates a session and supplies its first
   * message, so live assistant output cannot appear before that user message. */
  const sendPromptToSession = async (
    sessionId: string,
    text: string,
    mode: InteractionMode = "agent",
    strategy: ExecutionStrategy = "single",
  ) => {
    await sendOptimisticPrompt({
      desktop,
      setSubmissions,
      sessionId,
      text,
      mode,
      strategy,
    });
  };
  /** Resend the edited prompt by navigating to a new native branch. */
  const editAndResend = async (
    entryId: string,
    text: string,
    originalAttachments: FileAttachment[],
  ) => {
    if (!current || draft || sending.current) return;
    const sessionId = current.summary.id;
    const fromLength = current.branch.findIndex(
      (entry) => entry.id === entryId,
    );
    if (fromLength < 0) return;
    const inlineOnly = new Set(current.branch[fromLength]?.referenceRanges?.flatMap(range =>
      range.choice?.kind === "attachment" && !range.attachedSeparately ? [range.choice.id] : [],
    ));
    const editAttachments = originalAttachments.filter(file => !inlineOnly.has(file.id));
    const requestId = crypto.randomUUID();
    sending.current = true;
    setSendLock({});
    try {
      setSubmissions((values) => ({
        ...values,
        [sessionId]: {
          id: sessionId,
          requestId,
          text,
          attachments: editAttachments,
          runId: null,
          fromLength,
          replacedEntryId: entryId,
          replacedEntryIds: current.branch.slice(fromLength).map((entry) => entry.id),
        },
      }));
      desktop.updateDraft(sessionId, "", { sync: true });
      await desktop.agentAction(
        {
          action: "navigate",
          sessionId,
          entryId,
        },
        { restoreDraft: false },
      );
      const currentMode = resolveInteractionMode(
        interactionModesRef.current[sessionId],
        undefined,
      );
      const result = await desktop.agentAction({
        action: "prompt",
        requestId,
        sessionId,
        text,
        mode: currentMode,
        strategy: executionStrategy,
        ...(editAttachments.length
          ? { attachmentIds: editAttachments.map((item) => item.id) }
          : {}),
        ...(extractMentionPaths(text).length
          ? { mentionPaths: extractMentionPaths(text) }
          : {}),
      });
      setSubmissions((values) => {
        const tracked = values[sessionId];
        if (!tracked || tracked.text !== text || tracked.id !== sessionId)
          return values;
        return {
          ...values,
          [sessionId]: { ...tracked, runId: result.state.runId },
        };
      });
    } catch (error) {
      setSubmissions((values) => {
        if (!(sessionId in values)) return values;
        const next = { ...values };
        delete next[sessionId];
        return next;
      });
      desktop.updateDraft(sessionId, text, { sync: true });
      updateAttachments(sessionId, editAttachments);
      desktop.failure(error);
    } finally {
      sending.current = false;
      setSendLock(null);
    }
  };
  /** Send the first message of a draft: create the session, then prompt it.
   * SDK-created sessions survive failures of the first text delivery. */
  const sendDraft = async (
    beforePrompt?: (sessionId: string) => Promise<void>,
  ) => {
    if (!draft || sending.current) return;
    const sourceDraft = draft;
    sending.current = true;
    setSendLock({});
    const key = draftKey(sourceDraft.cwd, sourceDraft.projectId, sourceDraft.unbound);
    const draftText = desktop.getDraft(key);
    const text = draftText;
    const selectedAttachments = attachmentDrafts[key] ?? [];
    const selectedFolders = folderDrafts[key] ?? [];
    const requestId = crypto.randomUUID();
    const usedMode =
      interactionModesRef.current[key] ?? DEFAULT_INTERACTION_MODE;
    const usedStrategy = executionStrategiesRef.current[key] ?? "single";
    let sessionId: string | null = null;
    try {
      const snapshot = await desktop.materialize(
        sourceDraft.cwd,
        sourceDraft.projectId,
        sourceDraft.unbound,
      );
      const id =
        snapshot.createdSessionId ?? snapshot.current?.summary.id ?? null;
      if (!id) throw new Error(t("chat.sessionCreateFailed"));
      sessionId = id;
      setSubmissions((values) => ({
        ...values,
        [id]: {
          id,
          requestId,
          text,
          attachments: selectedAttachments,
          folders: selectedFolders,
          runId: null,
          fromLength: 0,
        },
      }));
      // Track before prompting: a run can fail before the IPC response
      // arrives, and the rollback effect must already know about it.
      draftRun.current = {
        sessionId: id,
        key,
        cwd: sourceDraft.cwd,
        projectId: sourceDraft.projectId,
        unbound: sourceDraft.unbound,
        attachments: selectedAttachments,
        folders: selectedFolders,
        expertId: sourceDraft.expertId,
        draftIdentity: sourceDraft,
      };
      // Apply draft-scoped choices before the first prompt can start executing.
      await beforePrompt?.(id);
      const result = await desktop.agentAction({
        action: "prompt",
        requestId,
        sessionId: id,
        text,
        mode: usedMode,
        strategy: usedStrategy,
        expertId: sourceDraft.expertId,
        ...(selectedAttachments.length
          ? { attachmentIds: selectedAttachments.map((item) => item.id) }
          : {}),
        ...(selectedFolders.length
          ? { folderIds: selectedFolders.map((item) => item.id) }
          : {}),
        ...(extractMentionPaths(text).length
          ? { mentionPaths: extractMentionPaths(text) }
          : {}),
      });
      setSubmissions((values) => {
        const currentSubmission = values[id];
        if (
          !currentSubmission ||
          currentSubmission.text !== text ||
          currentSubmission.id !== id
        )
          return values;
        return {
          ...values,
          [id]: { ...currentSubmission, runId: result.state.runId },
        };
      });
      // prompt 命令已在 worker 侧把专家快照冻结进工作区偏好，但命令结果不
      // 携带工作区快照：渲染层手里的快照还停在 materialize 时刻，此刻退出
      // 草稿会让 Composer 的专家选择先闪回「默认专家」，直到运行产生第一条
      // 会话条目才恢复。先同步一次快照再退出草稿，会话一出现就显示冻结后
      // 的专家。同步失败静默：事件驱动的刷新会兜底。
      await desktop.syncWorkspace();
      // 模式/策略已随第一条消息生效，转移到物化出的会话：选择不丢，
      // 追问仍沿用当前会话策略；草稿键保持干净，
      // 下次在同一目录新建会话仍从默认值开始。
      const activeDraft = draftRef.current;
      const hasNewerSameKeyDraft = Boolean(
        activeDraft &&
          activeDraft !== sourceDraft &&
          draftKey(activeDraft.cwd, activeDraft.projectId, activeDraft.unbound) === key,
      );
      if (!hasNewerSameKeyDraft) {
        if (activeDraft === sourceDraft) desktop.exitDraft();
        desktop.updateDraft(key, "", { sync: true });
        updateAttachments(key, []);
        updateFolders(key, []);
        setDraftPermissionTiers((values) => {
          if (!(key in values)) return values;
          const next = { ...values };
          delete next[key];
          return next;
        });
      }
      setInteractionModes((values) => {
        const next = { ...values };
        if (!hasNewerSameKeyDraft) delete next[key];
        if (usedMode !== "agent") next[id] = usedMode;
        return next;
      });
      setExecutionStrategies((values) => {
        const next = { ...values };
        if (!hasNewerSameKeyDraft) delete next[key];
        if (usedStrategy !== "single") next[id] = usedStrategy;
        return next;
      });
    } catch (error) {
      if (sessionId) {
        if (draftRun.current?.sessionId === sessionId) draftRun.current = null;
        setSubmissions((values) => {
          if (!(sessionId! in values)) return values;
          const next = { ...values };
          delete next[sessionId!];
          return next;
        });
        // A transport failure after dispatch does not prove the prompt was
        // unsent. Keep that session so its eventual native history can be
        // inspected, and keep the text available without sending it again.
        let discarded = false;
        if (parseUserFacingError(error)?.outcome === "not_started") {
          try {
            await desktop.discardSession(sessionId);
            discarded = true;
          } catch {
            // A user message may have landed despite the failed response.
          }
        }
        if (discarded) {
          const activeDraft = draftRef.current;
          const hasNewerDraft = Boolean(activeDraft && activeDraft !== sourceDraft);
          if (!hasNewerDraft)
            desktop.resumeDraft(
              sourceDraft.cwd,
              sourceDraft.projectId,
              sourceDraft.expertId,
              sourceDraft.unbound,
            );
        } else {
          if (draftRef.current === sourceDraft) desktop.exitDraft();
          desktop.updateDraft(sessionId, text, { sync: true });
          updateAttachments(sessionId, selectedAttachments);
          updateFolders(sessionId, selectedFolders);
        }
      }
      desktop.failure(error);
    } finally {
      sending.current = false;
      setSendLock(null);
    }
  };
  const activeSubmission =
    submission && current?.summary.id === submission.id && !current.previewId
      ? submission
      : null;
  const historyCutoff = activeSubmission && activeSubmission.historyReady !== false
    ? submissionHistoryCutoff(current?.branch ?? [], activeSubmission, !!current?.summary.sdkFeedId)
    : null;
  const runtimeAgent = sessionAgent;
  // Recovery is editable draft content, not a second submitted user turn.
  // In particular task.start may already have persisted this text in SDK history.
  const admissionPending = sessionAgent?.admission
    ? {
        requestId: sessionAgent.admission.requestId,
        text: sessionAgent.admission.text,
        attachments: [...sessionAgent.admission.attachments],
        folders: [...sessionAgent.admission.folders],
      }
    : null;
  const visiblePendingUser = current?.previewId
    ? null
    : (activeSubmission ?? admissionPending);
  const visiblePendingUsers = visiblePendingUser ? [visiblePendingUser] : [];
  const queuedMessages = current?.previewId
    ? []
    : (runtimeAgent?.queuedMessages ?? []);

  const sendQueued = async (queueId: string) => {
    if (!current || current.previewId || draft || sending.current) return;
    const sessionId = current.summary.id;
    const state = agentStore.getState().agents[sessionId];
    if (!state?.queuePaused || state.busy || state.admission) return;
    sending.current = true;
    setSendLock({});
    const operation = startQueueOperation();
    try {
      await desktop.agentAction({ action: "sendQueued", sessionId, queueId,
        expectedQueueRevision: state.queueRevision });
    } catch (error) {
      reportQueueFailure(sessionId, operation, error);
    } finally {
      sending.current = false;
      setSendLock(null);
    }
  };
  const interjectQueued = async (queueId: string) => {
    if (
      !current ||
      current.previewId ||
      !runtimeAgent.busy ||
      !runtimeAgent.runId ||
      runtimeAgent.generation === undefined
    )
      return;
    const sessionId = current.summary.id;
    const operation = startQueueOperation();
    try {
      await desktop.agentAction({
        action: "interjectQueued",
        sessionId: current.summary.id,
        queueId,
        expectedRunId: runtimeAgent.runId,
        expectedGeneration: runtimeAgent.generation,
      });
    } catch (error) {
      reportQueueFailure(sessionId, operation, error);
    }
  };
  const confirmQueueSend = (choice: "clear" | "keep") => {
    const confirmation = queueConfirmation;
    setQueueConfirmation(null);
    if (confirmation && confirmation.sessionId === current?.summary.id)
      void send("prompt", choice, confirmation.revision);
  };

  const withdrawQueued = async (queueId: string) => {
    if (!current || current.previewId) return;
    const sessionId = current.summary.id;
    const item = (
      agentStore.getState().agents[sessionId]?.queuedMessages ?? []
    ).find((item) => item.id === queueId && item.withdrawable);
    if (!item) return;
    const operation = startQueueOperation();
    try {
      await desktop.agentAction({
        action: "withdrawQueued",
        sessionId,
        queueId,
      });
      const existing = desktop.getDraft(sessionId);
      desktop.updateDraft(
        sessionId,
        existing.trim() ? `${existing}\n${item.text}` : item.text,
        { sync: true },
      );
      if (item.attachments.length)
        updateAttachments(sessionId, [
          ...(attachmentDrafts[sessionId] ?? []).filter(
            (draft) =>
              !item.attachments.some(
                (attachment) => attachment.id === draft.id,
              ),
          ),
          ...item.attachments,
        ]);
      if (item.folders?.length)
        updateFolders(sessionId, [
          ...(folderDrafts[sessionId] ?? []).filter(
            (draft) => !item.folders.some((folder) => folder.id === draft.id),
          ),
          ...item.folders,
        ]);
    } catch (error) {
      reportQueueFailure(sessionId, operation, error);
    }
  };

  const cancelAdmission = async () => {
    const liveAdmission = sessionAgent.admission;
    const admission = liveAdmission ?? recoveredAdmission;
    if (!current || !admission) return;
    try {
      if (!liveAdmission) {
        await desktop.workspaceAction({
          action: "clearPendingPrompt",
          sessionId: current.summary.id,
          requestId: admission.requestId,
        });
        return;
      }
      const result = await desktop.agentAction({
        action: "cancelAdmission",
        sessionId: current.summary.id,
        requestId: admission.requestId,
        revision: admission.revision,
      });
      // A delayed waiting-list click can arrive after the request has begun.
      // Main leaves that run intact; do not restore its already-sent content.
      if (result.state.busy || result.state.admission ||
          result.state.lastAdmissionRequestId !== admission.requestId ||
          result.state.editorText !== admission.text ||
          !["settled", "stopped"].includes(result.state.status)) return;
      const existing = desktop.getDraft(current.summary.id);
      desktop.updateDraft(
        current.summary.id,
        existing.trim() ? `${existing}\n${admission.text}` : admission.text,
        { sync: true },
      );
      if (admission.attachments.length) {
        const currentAttachments = attachmentDrafts[current.summary.id] ?? [];
        updateAttachments(current.summary.id, [
          ...currentAttachments,
          ...admission.attachments.filter(
            (item) => !currentAttachments.some((draft) => draft.id === item.id),
          ),
        ]);
      }
      if (admission.folders.length) {
        const currentFolders = folderDrafts[current.summary.id] ?? [];
        updateFolders(current.summary.id, [
          ...currentFolders,
          ...admission.folders.filter(
            (item) => !currentFolders.some((draft) => draft.id === item.id),
          ),
        ]);
      }
      setSubmissions((values) => {
        const next = { ...values };
        delete next[current.summary.id];
        return next;
      });
      await desktop.syncWorkspace();
    } catch (error) {
      desktop.failure(error);
    }
  };

  const setInteractionMode = (mode: InteractionMode) => {
    if (!activeKey) return;
    interactionModesRef.current = {
      ...interactionModesRef.current,
      [activeKey]: mode === "plan" ? "agent" : mode,
    };
    setInteractionModes(interactionModesRef.current);
  };
  const setExecutionStrategy = (strategy: ExecutionStrategy) => {
    if (!activeKey) return;
    executionStrategiesRef.current = {
      ...executionStrategiesRef.current,
      [activeKey]: strategy,
    };
    setExecutionStrategies(executionStrategiesRef.current);
  };
  const draftPermissionTier = draft
    ? (draftPermissionTiers[activeKey] ?? null)
    : null;
  const setDraftPermissionTier = (tier: PermissionTier | null) => {
    if (!draft || !activeKey) return;
    setDraftPermissionTiers((values) => {
      if (tier === null) {
        if (!(activeKey in values)) return values;
        const next = { ...values };
        delete next[activeKey];
        return next;
      }
      return { ...values, [activeKey]: tier };
    });
  };

  return {
    send,
    sendPromptToSession,
    sendDraft,
    draftPermissionTier,
    setDraftPermissionTier,
    editAndResend,
    // A durable pending prompt can be days old (a crash before delivery), so
    // only sends this process is attempting may title a row.
    pendingSessionTitles: Object.fromEntries(
      Object.values(submissions).map(({ id, text }) => [id, text]),
    ),
    sending: sendLock !== null,
    sendingKey: sendLock?.composerKey ?? null,
    pendingUser:
      visiblePendingUsers.length === 0
        ? null
        : visiblePendingUsers.length === 1
          ? visiblePendingUsers[0]
          : visiblePendingUsers,
    historyCutoff,
    editingResend: activeSubmission?.replacedEntryId !== undefined,
    queuedMessages,
    queueError: queueFailure?.key === activeKey ? queueFailure.message : null,
    dismissQueueError: () => setQueueFailure(null),
    admission: sessionAgent?.admission ?? recoveredAdmission,
    cancelAdmission,
    withdrawQueued,
    interjectQueued,
    sendQueued,
    queueConfirmation,
    confirmQueueSend,
    cancelQueueSend: () => setQueueConfirmation(null),
    attachments,
    folders,
    addAttachments,
    addDroppedAttachments,
    addPastedAttachments,
    removeAttachment,
    interactionMode,
    setInteractionMode,
    executionStrategy,
    setExecutionStrategy,
  };
}
