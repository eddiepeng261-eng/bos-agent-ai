import { WorkspaceConversationHeader } from "./WorkspaceConversationHeader";
import { useChatWorkTask } from "./useChatWorkTask";
import { useChatRowOffset } from "./useChatRowOffset";
import { useChatScroll } from "./useChatScroll";
import { useCallback, useMemo } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { ClipboardList } from "lucide-react";
import { CubeIcon } from "../ui/CubeIcon";
import type { DesktopController } from "../useDesktop";
import type { useChatSubmission } from "./useChatSubmission";
import { ChatComposer } from "./ChatComposer";
import { SessionRunError } from "./SessionRunError";
import { MessageView, AssistantTurn } from "./MessageView";
import {
  assembleChatSources,
  buildChatBlocks,
  groupAssistantTurns,
  expectingAssistantReply,
  resolveStream,
  reconcileCarryover,
  isLiveTurnVisible,
  isRenderableConversationEntry,
} from "./tool-groups";
import { chatRowKeys } from "./assistant-turns";
import { remainingChatPendingSubmissions, sessionAgentState, shouldRenderChatAgentOverlay } from "./chat-state";
import {
  loadAttachmentPreview,
  type AttachmentPreviewScope,
} from "./attachment-preview";
import { sessionDisplayTitle } from "../../shared/workspace";
import { composerInput } from "../../shared/composer-shortcuts";
import { ConversationFilesProvider, useChatFilePanel } from "../files/ConversationFiles";
import { AttachmentPreviewSurface } from "../tree/AttachmentPreviewSurface";
import { useSessionDisplayLabels } from "../i18n";
import { btnPrimary } from "../ui";
import type {
  ScheduledChatDraft,
  ScheduledTaskOrigin,
} from "../../shared/scheduled";
import { ScheduledDraftCard } from "./ScheduledDraftCard";
import {
  parseScheduledDraft,
  scheduledDraftTask,
} from "./scheduled-draft";
import { workTaskDraft } from "./work-task";
import { sessionPendingPrompt, usePhoneTurnReceipt } from "./sdk-pending-prompt";

export function ChatPage({
  desktop,
  submission,
  sendWorkTask,
  onDraftScheduledTask,
  onOpenScheduledTask,
  sidebarOpen,
  onToggleSidebar,
  configure,
}: {
  desktop: DesktopController;
  submission: ReturnType<typeof useChatSubmission>;
  sendWorkTask: (sessionId: string, text: string) => Promise<void>;
  onDraftScheduledTask?: (
    draft: ScheduledChatDraft,
    origin: ScheduledTaskOrigin,
  ) => void;
  onOpenScheduledTask?: (taskId: string) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  configure: () => void;
}) {
  const { t } = useTranslation();
  const labels = useSessionDisplayLabels();
  const session =
    !desktop.chatDraft && desktop.workspace.current?.summary.kind === "chat"
      ? desktop.workspace.current
      : null;
  const sessionId = session?.summary.id ?? null;
  const optimisticText = submission.optimistic?.[0]?.text;
  const pendingTitle = optimisticText ? composerInput(optimisticText).text : undefined;
  const sessionTitle = session
    ? sessionDisplayTitle(session.summary, "", labels, pendingTitle)
    : (pendingTitle ?? "");
  const selectedAgent = useStore(desktop.agentStore, (state) =>
    sessionId ? state.agents[sessionId] : undefined,
  );
  const agent = useMemo(
    () => sessionAgentState(selectedAgent, sessionId),
    [selectedAgent, sessionId],
  );
  const matchesSession = !!session && agent.sessionId === session.summary.id;
  const branch = (session?.branch ?? []).filter(isRenderableConversationEntry);
  const remote = submission.optimistic?.length ? null : sessionPendingPrompt(agent, session);
  const pendingUser = remote ?? submission.optimistic ?? null;
  const pending = remote ? [remote] : remainingChatPendingSubmissions(submission.optimistic, session?.branch);
  if (matchesSession) reconcileCarryover(branch, agent);
  const awaitingReply = matchesSession && expectingAssistantReply({
    messages: branch,
    pendingUser,
    busy: agent.busy,
    status: agent.status === "stopped" && agent.editorText !== null ? "idle" : agent.status,
  });
  const renderAgentOverlay =
    matchesSession && (shouldRenderChatAgentOverlay(agent) || awaitingReply !== false);
  const live = isLiveTurnVisible({
    matchesSession: renderAgentOverlay && !(submission.optimistic?.length && agent.status === "settled"),
    preview: false,
    messages: branch,
    turnParts: agent.turnParts,
  });
  const deliveredUsers = renderAgentOverlay ? agent.deliveredUsers : [];
  const stream = resolveStream({
    messages: branch,
    turnParts: renderAgentOverlay ? agent.turnParts : [],
    live: renderAgentOverlay
      ? { text: agent.text, thinking: agent.thinkingText }
      : null,
  }).stream;
  const items = groupAssistantTurns(
    buildChatBlocks(
      assembleChatSources({
        messages: branch,
        pendingUser,
        pendingToDisplay: pending,
        deliveredUsers,
        turnParts: live ? agent.turnParts : [],
        turnGroups: live ? agent.turnGroups : [],
        liveTools: renderAgentOverlay ? agent.tools : [],
        inFlightToolCallIds: renderAgentOverlay ? agent.inFlightToolCallIds : [],
        runtimeGeneration: renderAgentOverlay ? agent.generation : undefined,
        stream,
        streamActive: renderAgentOverlay && agent.busy,
        awaitingReply,
        thinkingActive: renderAgentOverlay && agent.thinkingStartedAt !== null,
      }),
    ),
  );
  const viewKey = `${submission.activeKey}:${sessionId}`;
  const rowOffset = useChatRowOffset(viewKey, session?.sdkHistoryBefore, items);
  const {lastAssistantKey, liveKey, rowKeys} = chatRowKeys(items, live, !!stream, rowOffset);
  const empty = items.length === 0 && !(agent.modelUnavailableRequestId && agent.error);
  const {scroller, liveRow, rowsRef, spacer, onScroll, messageWindow} = useChatScroll({
    viewKey, empty, liveKey, lastAssistantKey, rowKeys,
    sendId: submission.optimistic?.at(-1)?.id,
    before: session?.sdkHistoryBefore,
    loadBefore: sessionId ? async cursor =>
      !!await desktop.workspaceAction({action: "sdkHistoryBefore", sessionId, cursor}) : undefined,
  });
  const filePanel = useChatFilePanel(session, submission.activeKey);
  usePhoneTurnReceipt(session, agent, items, messageWindow, pendingUser);
  const {creatingTaskId, createWorkTask} = useChatWorkTask(desktop, sendWorkTask);
  const onRespond = useCallback(
    (id: string, generation: number, value: string | boolean | null) => {
      if (!sessionId) return;
      return desktop
        .agentAction({ action: "respond", sessionId, id, generation, value })
        .then(() => undefined);
    },
    [desktop, sessionId],
  );
  return (
    <ConversationFilesProvider value={filePanel}>
    <main
      className={`chat-page ${empty ? "chat-empty" : "chat-populated"}`}
      data-testid="chat-page"
    >
      <WorkspaceConversationHeader
        key={sessionId ?? "draft"}
        chat
        title={sessionTitle}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={onToggleSidebar}
      />
      {session?.summary.historyUnavailable && (
        <p
          role="alert"
          className="mx-auto w-full max-w-[832px] rounded-lg border border-danger/15 bg-danger-soft px-3.5 py-3 text-[13px] text-danger-soft-foreground"
        >
          {t("chat.historyUnavailable")}
        </p>
      )}
      {empty ? (
        <div className="chat-home">
          <div className="chat-home-content">
            <h1 className="workspace-hero-title">{t("chatMode.title")}</h1>
            <div className="chat-home-editor">
              <ChatComposer
                desktop={desktop}
                submission={submission}
                configure={configure}
              />
            </div>
          </div>
        </div>
      ) : (
        <>
          <div
            className="chat-message-scroll"
            ref={scroller}
            onScroll={onScroll}
            onWheel={messageWindow.onWheel}
            style={{overflowAnchor: "none"}}
          >
            <div className="chat-message-content" ref={rowsRef}>
              {session?.sdkHistoryBefore && messageWindow.start === 0 && (
                <button type="button" className="mx-auto block text-xs" disabled={messageWindow.loadingBefore}
                  onClick={messageWindow.requestBefore}>{t("task.resultLoadPrevious")}</button>
              )}
              {(() => {
                // The live reply owns the space from its start to the bottom;
                // settled rows above it never change height once rendered. Its
                // streamed answer therefore grows inside this row (from the
                // bottom edge), and a block that collapses inside the live turn
                // cannot push the transcript that everyone is reading.
                return items.slice(messageWindow.start, messageWindow.end).map((item) => {
                  const previewScope: AttachmentPreviewScope | undefined = session
                    ? {source: item.key.startsWith("pending-user") ? "pending" : "session", sessionId: session.summary.id}
                    : undefined;
                  return item.type === "message" ? (
                    <MessageView
                      doctorSessionId={session?.summary.id}
                      diagnosticSource={item.diagnosticSource}
                      kind={item.kind}
                      text={item.text}
                      referenceRanges={item.referenceRanges}
                      onOpenConversation={feedId => void desktop.workspaceAction({ action: "openSdkFeed", feedId }).catch(desktop.failure)}
                      timestamp={item.timestamp}
                      attachments={item.attachments}
                      folders={item.folders}
                      unavailableFolders={item.unavailableFolders}
                      sdkMedia={item.sdkMedia}
                      attachmentPreviewScope={previewScope}
                      onPreviewAttachment={(file) => {
                        if (previewScope) filePanel.open({...previewScope, attachment: file});
                      }}
                      loadAttachmentPreview={(file) => {
                        if (!previewScope)
                          return Promise.reject(new Error("会话附件预览不可用。"));
                        return loadAttachmentPreview(desktop, {...previewScope, attachment: file});
                      }}
                      onOpenHttpUrl={(url) =>
                        void desktop.openExternal(url).catch(desktop.failure)
                      }
                    />
                  ) : (
                    <>
                    <AssistantTurn
                      doctorSessionId={session?.summary.id}
                      parts={item.parts}
                      generatedImages={item.generatedImages}
                      sdkAttachments={item.sdkAttachments}
                      loadGeneratedImage={
                        session
                          ? (image) =>
                              desktop.previewGeneratedImage({
                                sessionId: session.summary.id,
                                entryId: image.entryId,
                                index: image.index,
                              })
                          : undefined
                      }
                      saveGeneratedImage={
                        session
                          ? (image) =>
                              desktop.saveGeneratedImage({
                                sessionId: session.summary.id,
                                entryId: image.entryId,
                                index: image.index,
                              })
                          : undefined
                      }
                      onRetryGeneratedImage={
                        session
                          ? () => {
                              if (submission.busy) return;
                              const previous = submission.text;
                              submission.updateText(
                                t("message.generatedImageRetryPrompt"),
                              );
                              void submission.send().finally(() => {
                                submission.updateText(previous);
                              });
                            }
                          : undefined
                      }
                      retryGeneratedImageDisabled={submission.busy}
                      streaming={item.streaming}
                      stopped={item.stopped || (agent.status === "stopped" && agent.editorText === null && item.key === lastAssistantKey)}
                      showThinking={desktop.workspace.preferences.showThinking}
                      runStartedAt={agent.runStartedAt}
                      readingScope={sessionId ?? "chat-draft"}
                      transcriptReading={desktop.transcriptReading}
                      timestamp={item.timestamp}
                      approvals={
                        item.key === lastAssistantKey
                          ? agent.ui.filter((request) => request.toolCallId)
                          : []
                      }
                      onOpenHttpUrl={(url) =>
                        void desktop.openExternal(url).catch(desktop.failure)
                      }
                    />
                    {item.parts.flatMap((part) =>
                      part.type === "tools"
                        ? part.tools.filter(
                            (tool) => tool.name === "create_work_task" && tool.status === "done",
                          )
                        : [],
                    ).map((tool) => {
                      const task = workTaskDraft(tool.args);
                      if (!task) return null;
                      return (
                        <section
                          key={`work-task:${tool.id}`}
                          className="mt-3 rounded-xl border border-border bg-surface/70 p-4 text-[13px]"
                          aria-label={t("chatMode.workTaskCard")}
                          data-testid="chat-work-task-card"
                        >
                          <div className="flex items-center gap-2 font-medium text-foreground">
                            <ClipboardList size={16} aria-hidden="true" className="text-accent" />
                            <span>{task.title}</span>
                          </div>
                          <p className="mt-2 whitespace-pre-wrap text-muted">{task.goal}</p>
                          <details className="mt-2 text-muted">
                            <summary className="cursor-pointer select-none">{t("chatMode.workTaskDetails")}</summary>
                            <div className="mt-2 whitespace-pre-wrap">{task.instructions}</div>
                            {task.acceptanceCriteria.length > 0 && (
                              <ul className="mt-2 list-disc pl-5">
                                {task.acceptanceCriteria.map((criterion, criterionIndex) => (
                                  <li key={criterionIndex}>{criterion}</li>
                                ))}
                              </ul>
                            )}
                          </details>
                          <button
                            type="button"
                            className={`${btnPrimary} mt-3`}
                            disabled={creatingTaskId !== null}
                            onClick={() => void createWorkTask(tool.id, task)}
                          >
                            {creatingTaskId === tool.id ? (
                              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white motion-reduce:animate-none" aria-hidden="true" />
                            ) : (
                              <CubeIcon name="check" size={14} aria-hidden="true" />
                            )}
                            {creatingTaskId === tool.id
                              ? t("chatMode.creatingWorkTask")
                              : t("chatMode.createWorkTask")}
                          </button>
                        </section>
                      );
                    })}
                    {item.parts
                      .flatMap((part) =>
                        part.type === "tools"
                          ? part.tools.filter(
                              (tool) =>
                                tool.name === "draft_scheduled_task" &&
                                tool.status === "done",
                            )
                          : [],
                      )
                      .map((tool) => {
                        const draft = parseScheduledDraft(tool.args);
                        if (!draft) return null;
                        const origin = sessionId
                          ? { chatSessionId: sessionId, toolCallId: tool.id }
                          : null;
                        return (
                          <ScheduledDraftCard
                            key={`scheduled-draft:${tool.id}`}
                            draft={draft}
                            task={scheduledDraftTask(
                              desktop.scheduledTasks.tasks,
                              origin,
                            )}
                            onCreate={
                              origin && onDraftScheduledTask
                                ? (value) => onDraftScheduledTask(value, origin)
                                : undefined
                            }
                            onOpenTask={onOpenScheduledTask}
                          />
                        );
                      })}
                    </>
                  );
                }).map((item, index) => {
                  const absoluteIndex = messageWindow.start + index;
                  const isLive = absoluteIndex === items.length - 1;
                  return (
                    <div
                      key={rowKeys[absoluteIndex]}
                      data-window-key={rowKeys[absoluteIndex]}
                      data-window-index={absoluteIndex}
                      ref={isLive && liveKey ? liveRow : undefined}
                      className={isLive && liveKey ? "chat-live-row chat-transcript-row" : "chat-transcript-row"}
                    >
                      {item}
                    </div>
                  );
                });
              })()}
              <SessionRunError session={session} agent={agent} pending={!!submission.optimistic?.length} />
              <div ref={spacer} aria-hidden className="shrink-0" />
            </div>
          </div>
          <div className="chat-bottom-composer">
            <ChatComposer
              key={submission.activeKey}
              desktop={desktop}
              submission={submission}
              configure={configure}
              requestSlot={{
                requests: matchesSession ? agent.ui : [],
                tools: agent.tools,
                onRespond,
              }}
            />
            <p className="chat-ask-hint">{t("chatMode.askHint")}</p>
          </div>
        </>
      )}
      {filePanel.target && (
        <AttachmentPreviewSurface
          target={filePanel.target}
          targets={filePanel.targets}
          load={(target) => loadAttachmentPreview(desktop, target)}
          onClose={filePanel.close}
        />
      )}
    </main>
    </ConversationFilesProvider>
  );
}
