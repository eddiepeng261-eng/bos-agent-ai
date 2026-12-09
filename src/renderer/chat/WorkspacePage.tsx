import { WorkWebOpenTarget } from "./work-file-opening";
import { useWorkFileOpening } from "./useWorkFileOpening";
import { WorkOutputPermission } from "./WorkOutputScope";
import { WorkspaceConversationHeader } from "./WorkspaceConversationHeader";
import { QueueSendConfirmation } from "./QueueSendConfirmation";
import { useWorkspacePermissions } from "./useWorkspacePermissions";
import { useWorkspaceReview } from "./useWorkspaceReview";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useTranslation } from "react-i18next";
import { toast } from "@heroui/react";
import { ChatWindow } from "./ChatWindow";
import { workTurnPresentation } from "./work-turn-presentation";
import { WorkTurnChanges } from "./WorkTurnChanges";
import { useReviewOpenRequest } from "./useReviewOpenRequest";
import { ScheduledReceiptCard } from "../scheduled/ScheduledReceiptCard";
import { requestScheduledFocus } from "../scheduled/scheduled-focus";
import { scheduledReceiptTasks } from "../scheduled/scheduled-receipt";
import { navigate } from "../router";
import type { ScheduledTaskView } from "../../shared/scheduled";
import { TaskDetails } from "../tree/TaskDetails";
import { ConversationFilesProvider } from "../files/ConversationFiles";
import { conversationFileTargets } from "../files/conversation-files";
import { CreateProjectDialog } from "../sessions/CreateProjectDialog";
import { WorkspaceInspector } from "./WorkspaceInspector";
import { useSubmission } from "./useSubmission";
import type { DesktopController } from "../useDesktop";
import type { FileAttachment } from "../../shared/attachments";
import {
  loadAttachmentPreview,
  type AttachmentPreviewScope,
  type AttachmentPreviewTarget,
} from "./attachment-preview";
import { sessionAgentState, workComposerConfigured } from "./chat-state";
import {
  draftKey,
  resolveLinkOpenTarget,
  sessionDisplayTitle,
  splitSessionsByProject,
} from "../../shared/workspace";
import { useSessionDisplayLabels } from "../i18n";
import { CuaPreviewWindow } from "../computer-use/CuaPreviewWindow";
import { useCuaPreviewWindow } from "../computer-use/useCuaPreviewWindow";
import { useFirstTaskOnboarding } from "../onboarding/first-task/useFirstTaskOnboarding";
import { scheduleUpdateDraftSave } from "../updates/recovery";

export function WorkspacePage({
  desktop,
  externalBrowserReveals,
  treeVisible,
  setTreeVisible,
  sidebarOpen,
  onToggleSidebar,
  narrow,
  configure,
  submission,
  pendingSessionTitle,
}: {
  desktop: DesktopController;
  externalBrowserReveals: RefObject<Map<string, string>>;
  treeVisible: boolean;
  setTreeVisible: (visible: boolean) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  narrow: boolean;
  configure: () => void;
  submission: ReturnType<typeof useSubmission>;
  /** The first prompt can be visible before the worker has persisted history. */
  pendingSessionTitle?: string;
}) {
  const { t } = useTranslation();
  const closeTree = useCallback(() => setTreeVisible(false), [setTreeVisible]);
  const openTree = useCallback(() => setTreeVisible(true), [setTreeVisible]);
  const {
    workspace: { current, defaultCwd },
    config,
    busy,
    crashed,
  } = desktop;
  const draft = desktop.draft;
  // The draft composer previews an empty conversation for its target; the
  // previously open session stays untouched in the background. 未绑定草稿
  // 的 cwd 为 null，同样是可发送的普通会话。
  const session = !draft && current?.summary.kind === "work" ? current : null;
  const sessionId = session?.summary.id;
  const selectedAgent = useStore(desktop.agentStore, (state) =>
    sessionId ? state.agents[sessionId] : undefined,
  );
  const agent = useMemo(
    () => sessionAgentState(selectedAgent, sessionId ?? null),
    [selectedAgent, sessionId],
  );
  const hasUiRequests = useStore(
    desktop.agentStore,
    (state) =>
      state.globalAgent.ui.length > 0 ||
      Object.values(state.agents).some((item) => item.ui.length > 0),
  );
  const composerKey = draft
    ? draftKey(draft.cwd, draft.projectId, draft.unbound)
    : (sessionId ?? "");
  const composerCwd = draft ? draft.cwd : (session?.summary.cwd ?? null);
  const text = composerKey ? desktop.getDraft(composerKey) : "";
  const {
    send,
    sendDraft,
    draftPermissionTier,
    setDraftPermissionTier,
    editAndResend,
    sending,
    pendingUser,
    queuedMessages,
    queueError,
    dismissQueueError,
    admission,
    cancelAdmission,
    withdrawQueued,
    interjectQueued,
    sendQueued,
    queueConfirmation,
    confirmQueueSend,
    cancelQueueSend,
    historyCutoff,
    editingResend,
    attachments,
    folders,
    addAttachments,
    addDroppedAttachments,
    addPastedAttachments,
    removeAttachment,
    interactionMode,
    setInteractionMode,
  } = submission;
  const [showCreateProject, setShowCreateProject] = useState(false);
  const onCreateProject = useCallback(() => setShowCreateProject(true), []);
  const firstTask = useFirstTaskOnboarding(desktop, {
    draftActive: Boolean(draft),
    sessionId,
    projectBound: Boolean(draft && (draft.cwd || draft.projectId)),
    hasResources: attachments.length > 0 || folders.length > 0,
    runStartedAt: agent.runStartedAt,
    status: agent.status,
    onCreateProject,
  });
  const [conversationAttachmentRequest, setConversationAttachmentRequest] =
    useState<{ id: number; target: AttachmentPreviewTarget } | null>(null);
  const conversationAttachmentRequestId = useRef(0);
  const [detailsTab, setDetailsTab] = useState<"changes" | "browser">(
    "changes",
  );
  // Keep the selected worker detail with its conversation while TaskDetails is
  // remounted for another session. This is UI navigation state, not task data.
  const [openWorkerTaskIds, setOpenWorkerTaskIds] = useState<
    Record<string, string>
  >({});
  const openWorkerTaskId = sessionId
    ? (openWorkerTaskIds[sessionId] ?? null)
    : null;
  const [sdkAgentRequest, setSdkAgentRequest] = useState<{
    id: number;
    sessionId: string;
    entry: import("../../shared/subagent-sdk-history").SdkSubagentEntryLocator;
  } | null>(null);
  const sdkAgentRequestId = useRef(0);
  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;
  const onComputerUse = useCallback(
    (command: Parameters<DesktopController["computerUse"]>[0]) =>
      desktopRef.current.computerUse(command),
    [],
  );
  const openTreeRef = useRef(openTree);
  openTreeRef.current = openTree;
  // The file-changes card opens review via a request; TaskDetails consumes each id once (openFileRequest pattern).
  const { reviewOpenRequest, openReview, onReviewOpenHandled } = useReviewOpenRequest(sessionId, openTree);
  const [cuaPreviewDocked, setCuaPreviewDocked] = useState(false);
  const computerUse = useStore(
    desktop.computerUseStore,
    useShallow(({ permissions: _permissions, revision: _revision, ...browser }) => browser),
  );
  const cuaPreview = computerUse.cuaPreview;
  // The preview is a corner window in this conversation, so it no longer opens
  // or selects anything in the details panel.
  const previewWindow = useCuaPreviewWindow({
    sessionId: sessionId ?? null,
    preview: cuaPreview,
    onCommand: onComputerUse,
    onFailure: desktop.failure,
  });
  const browserRevealKeyRef = useRef<string | null>(null);
  const composerKeyRef = useRef(composerKey);
  composerKeyRef.current = composerKey;
  // 右栏宽度由拖动分割线控制；窄屏时自动收起，手动打开仍按普通分栏显示。
  // 渲染时始终安全化，窗口缩小后旧宽度不能把中间聊天区挤扁。
  const wasNarrow = useRef(narrow);
  useEffect(() => {
    if (narrow && !wasNarrow.current) setTreeVisible(false);
    wasNarrow.current = narrow;
  }, [narrow, setTreeVisible]);
  useEffect(() => {
    browserRevealKeyRef.current = null;
    setDetailsTab("changes");
    setConversationAttachmentRequest(null);
    setCuaPreviewDocked(false);
  }, [sessionId]);
  const browserRevealKey = sessionId && computerUse.sessionId === sessionId && computerUse.activeTargetId
    ? `${sessionId}:${computerUse.activeTargetId}`
    : null;
  useEffect(() => {
    if (!sessionId || !browserRevealKey) return;
    const target = desktop.workspace.linkOpenTarget ?? "browser";
    const externalUrl = computerUse.url.trim();
    const activeTargetId = computerUse.activeTargetId?.trim();
    const openInSystemBrowser =
      target === "external" && /^https?:\/\//i.test(externalUrl);
    if (target === "external" && (!openInSystemBrowser || !activeTargetId || computerUse.isLoading))
      return;
    const revealKey = openInSystemBrowser
      ? `external:${sessionId}:${activeTargetId}:${externalUrl}`
      : `browser:${browserRevealKey}`;
    if (revealKey === browserRevealKeyRef.current) return;
    if (openInSystemBrowser) {
      if (externalBrowserReveals.current.get(sessionId) === revealKey) {
        browserRevealKeyRef.current = revealKey;
        return;
      }
      // Coalesce redirect chains so each completed navigation opens once.
      const timer = window.setTimeout(() => {
        browserRevealKeyRef.current = revealKey;
        externalBrowserReveals.current.set(sessionId, revealKey);
        void desktopRef.current
          .openExternal(externalUrl)
          .catch(desktopRef.current.failure);
      }, 350);
      return () => window.clearTimeout(timer);
    }
    browserRevealKeyRef.current = revealKey;
    openTreeRef.current();
    setDetailsTab("browser");
  }, [
    browserRevealKey,
    computerUse.activeTargetId,
    computerUse.isLoading,
    computerUse.url,
    desktop.workspace.linkOpenTarget,
    externalBrowserReveals,
    sessionId,
  ]);
  const onPreviewAttachment = useCallback(
    (attachment: FileAttachment, source: AttachmentPreviewScope["source"]) => {
      if (!sessionId) return;
      const target: AttachmentPreviewTarget = {
        source,
        sessionId,
        attachment,
      };
      setConversationAttachmentRequest({
        id: ++conversationAttachmentRequestId.current,
        target,
      });
      openTreeRef.current();
    },
    [sessionId],
  );
  const onRespond = useCallback(
    (id: string, generation: number, value: string | boolean | null) => {
      if (!sessionId) return;
      return desktopRef.current
        .agentAction({
          action: "respond",
          sessionId,
          id,
          generation,
          value,
        })
        .then(() => {
          if (value === "allow-session" || value === "allow-workspace")
            toast.success(
              t(
                value === "allow-session"
                  ? "approval.saved.session"
                  : "approval.saved.workspace",
              ),
            );
        });
    },
    [sessionId, t],
  );
  const {
    sessionWorkflows,
    workerTasks,
    workerLastTools,
    workerAgentStates,
    fileReferenceResource,
    reviewResource,
    gitStatus,
    reviewFiles,
  } = useWorkspaceReview({ desktop, session, agent });
  const openWorkerTask = useCallback(
    (taskId: string) => {
      if (!sessionId) return;
      setOpenWorkerTaskIds((current) => ({ ...current, [sessionId]: taskId }));
      openTreeRef.current();
    },
    [sessionId],
  );
  const { openFile: onOpenConversationFile, request: conversationFileRequest, handled: onFileRequestHandled } =
    useWorkFileOpening(fileReferenceResource, desktop.workspace.linkOpenTarget, agent, openTree);
  const onAddReplyToCurrent = useCallback((text: string) => {
    const key = composerKeyRef.current;
    if (!key) return;
    desktopRef.current.updateDraft(key, text, { sync: true });
  }, []);
  const onAddReplyToNew = useCallback(async (text: string) => {
    const current = desktopRef.current;
    const summary = current.draft ? null : current.workspace.current?.summary;
    if (summary?.projectId)
      await current.startDraftProject(
        summary.projectId,
        summary.unbound ? null : summary.cwd,
      );
    else if (summary && !summary.unbound) await current.startDraft(summary.cwd);
    // 明确要未绑定草稿：不能用无参调用，否则会继承上个会话的文件夹。
    else await current.startDraft(null);
    current.updateDraft(
      draftKey(
        summary && !summary.unbound ? summary.cwd : null,
        summary?.projectId ?? null,
        Boolean(summary?.unbound) || !summary,
      ),
      text,
      { sync: true },
    );
  }, []);
  // 顶部标题栏的会话标题：与侧栏行同源（重命名 > 首条消息 > 名称）。
  const labels = useSessionDisplayLabels();
  const sessionTitle = session
    ? sessionDisplayTitle(session.summary, "", labels, pendingSessionTitle)
    : "";
  // 输入框上方项目选择器的数据：文件夹项目（cwd 项）+ 命名项目。
  const namedProjects = useStore(desktop.projectStore, (state) => state.items);
  const projectSource = useStore(desktop.projectStore, (state) => state.source);
  const folderProjects = useMemo(() => {
    const folderItems = splitSessionsByProject(
      desktop.workspace.sessions,
      [defaultCwd],
      desktop.workspace.hiddenProjects,
      desktop.workspace.projects,
      namedProjects,
      projectSource,
    ).projects;
    return folderItems.map((project) => ({
      key: project.projectId ?? project.cwd!,
      name: project.name,
      cwd: project.cwd,
      projectId: project.projectId,
    }));
  }, [
    desktop.workspace.sessions,
    desktop.workspace.hiddenProjects,
    desktop.workspace.projects,
    namedProjects,
    projectSource,
    defaultCwd,
  ]);
  // 会话标题取会话归属；输入框仍优先使用自己的草稿归属。
  const { sessionProject, composerProject } = useMemo(() => {
    const findProject = (target: { cwd?: string | null; projectId?: string | null } | undefined) =>
      target ? folderProjects.find((project) =>
        target.projectId ? project.projectId === target.projectId : Boolean(target.cwd && project.cwd === target.cwd),
      ) ?? null : null;
    const sessionProject = findProject(session?.summary);
    return { sessionProject, composerProject: draft ? findProject(draft) : sessionProject };
  }, [draft, session, folderProjects]);
  // 可切换绑定的范围：草稿（含项目草稿换绑）、未绑定会话，以及既无草稿
  // 也无会话的冷启动空态；已物化的项目会话绑定是会话属性，这里不提供换绑。
  const canSwitchFolder = Boolean(
    draft ||
      !session ||
      (session.summary.unbound &&
        (session.summary.systemWorkspace || !session.summary.hasWorkspace)),
  );
  const onSwitchFolder = useCallback(
    (target: { cwd: string | null; projectId: string | null }) => {
      if (draft) {
        desktop.switchDraftBinding(target.cwd, target.projectId);
        scheduleUpdateDraftSave();
        return;
      }
      if (!session) {
        // 冷启动空态选择：直接落到对应草稿，选了文件夹就绑定该目录，
        // 选「最近」就保持未绑定草稿。
        if (target.projectId) {
          void desktop.startDraftProject(target.projectId, target.cwd);
        } else {
          void desktop.startDraft(target.cwd ?? null);
        }
        scheduleUpdateDraftSave();
        return;
      }
      if (target.projectId) {
        void desktop
          .workspaceAction({
            action: "grantProjectFolder",
            sessionId: session.summary.id,
            projectId: target.projectId,
          })
          .catch(desktop.failure);
      } else if (target.cwd) {
        void desktop.grantSessionFolder(session.summary.id, target.cwd);
      } else {
        // 已打开的未绑定会话没有“撤掉目录”命令。清除选择后回到
        // 未绑定草稿，原会话留在列表里。
        void desktop.startDraft(null);
      }
    },
    [draft, session, desktop],
  );
  // 输入框上方项目选择器的新建项目弹窗（codex 式：名称 + 源文件夹）；
  // 创建成功后把当前草稿切换到该项目。
  const createProjectDialog = showCreateProject && (
    <CreateProjectDialog
      defaultCwd={defaultCwd}
      initialName={firstTask.guide?.suggestedProjectName}
      chooseDirectory={() => desktop.chooseDirectory()}
      onCreate={async (name, cwd) => {
        const created = await desktop.createProject(name, cwd);
        if (!created) throw new Error(t("firstTask.projectCreateFailed"));
        if (draft)
          desktop.switchDraftBinding(
            created.cwd ?? cwd,
            created.id,
          );
        scheduleUpdateDraftSave();
      }}
      onClose={() => setShowCreateProject(false)}
    />
  );
  const onCreateProjectFromFolder = useCallback(() => {
    void (async () => {
      try {
        const cwd = await desktop.chooseDirectory();
        if (!cwd) return;
        const created = await desktop.createProject("", cwd);
        if (draft && created)
          desktop.switchDraftBinding(created.cwd ?? cwd, created.id);
        scheduleUpdateDraftSave();
      } catch (error) {
        desktop.failure(error);
      }
    })();
  }, [desktop, draft]);
  const {
    pendingTier,
    setPendingTier,
    setSavingDraftPermission,
    savePermissionForSession,
    changePermission,
    permissionDialog,
  } = useWorkspacePermissions({
    desktop,
    session,
    draft: Boolean(draft),
    interactionMode,
    setInteractionMode,
    draftPermissionTier,
    setDraftPermissionTier,
  });
  const showSessionHeader = Boolean(
    session && (session.summary.messageCount > 0 || pendingSessionTitle),
  );
  const conversationFiles = useMemo(
    () => ({
      targets: conversationFileTargets(session),
      open: (target: AttachmentPreviewTarget) => {
        setConversationAttachmentRequest({
          id: ++conversationAttachmentRequestId.current,
          target,
        });
        openTreeRef.current();
      },
    }),
    [session],
  );
  return (
    <WorkWebOpenTarget.Provider value={desktop.workspace.linkOpenTarget}>
    <WorkOutputPermission.Provider value={config?.revision ?? null}>
      <ConversationFilesProvider value={conversationFiles}>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div
            className="workspace-page-layout flex flex-row"
            data-testid="workspace-page-layout"
            style={{
              display: "flex",
              flexDirection: "row",
              alignItems: "stretch",
            }}
          >
            <div
              className="workspace-primary relative"
              style={{ flex: "1 1 0%", minWidth: 0, minHeight: 0 }}
            >
              <WorkspaceConversationHeader
                key={sessionId ?? "draft"}
                title={
                  showSessionHeader
                    ? sessionTitle || pendingSessionTitle || ""
                    : ""
                }
                projectName={showSessionHeader && !session?.summary.unbound
                  ? sessionProject?.name : undefined}
                status={showSessionHeader ? agent.status : undefined}
                sidebarOpen={sidebarOpen}
                onToggleSidebar={onToggleSidebar}
                onOpenPanel={sessionId && !treeVisible ? openTree : undefined}
                renameMaxLength={session?.summary.sdkFeedId ? 50 : 120}
                onRename={
                  sessionId && showSessionHeader
                    ? async (name) => {
                        const saved = await desktop.workspaceAction({
                          action: "rename",
                          sessionId,
                          name,
                        });
                        if (!saved) throw new Error("Rename failed");
                      }
                    : undefined
                }
                onArchive={
                  sessionId && showSessionHeader
                    ? () => {
                        void desktop
                          .workspaceAction({ action: "archive", sessionId })
                          .catch(desktop.failure);
                      }
                    : undefined
                }
                archiveDisabled={agent.busy || Boolean(agent.admission)}
              />
              <div className="workspace-chat-stage">
                {/* The file-changes card yields to a docked CUA preview. */}
                {session && !session.previewId && !(previewWindow.visible && cuaPreviewDocked) && (
                  <WorkTurnChanges
                    resource={reviewResource}
                    reads={desktop}
                    runId={agent.runId}
                    busy={agent.busy}
                    gitStatus={gitStatus}
                    onOpenReview={openReview}
                  />
                )}
                <ChatWindow
                  firstTaskGuide={firstTask.guide}
                  computerDesktopEnabled={computerUse.desktop.enabled}
                  showThinking={desktop.workspace.preferences.showThinking}
                  transcriptReading={desktop.transcriptReading}
                  session={session}
                  draftActive={!!draft}
                  draftCwd={composerCwd}
                  agent={agent}
                  pendingUser={pendingUser}
                  queuedMessages={queuedMessages}
                  queueError={queueError}
                  onDismissQueueError={dismissQueueError}
                  admission={admission}
                  onCancelAdmission={cancelAdmission}
                  onWithdrawQueued={withdrawQueued}
                  onInterjectQueued={interjectQueued}
                  onQueueInteraction={(
                    queueId,
                    interaction,
                    availability,
                    reasonCode,
                  ) => {
                    if (!session) return;
                    desktop.diagnosticsQueueInteraction?.({
                      sessionId: session.summary.id,
                      queueId,
                      queueRevision: agent.queueRevision,
                      runId: agent.runId,
                      generation: agent.generation,
                      interaction,
                      ...(availability ? { availability } : {}),
                      ...(reasonCode ? { reasonCode } : {}),
                    });
                  }}
                  onSendQueued={sendQueued}
                  historyCutoff={historyCutoff}
                  editingResend={editingResend}
                  sending={sending}
                  sendingHere={submission.sendingKey === composerKey}
                  configured={workComposerConfigured(config, session?.summary.modelSelection?.provider)}
                  models={config?.models ?? []}
                  selectedProvider={
                    session?.summary.modelSelection?.provider ??
                    config?.provider ??
                    ""
                  }
                  selectedModel={
                    session?.summary.modelSelection?.modelId ??
                    config?.model ??
                    ""
                  }
                  modelCatalogReady={(config?.models.length ?? 0) > 0}
                  busy={busy || crashed}
                  draft={text}
                  draftEpoch={desktop.draftEpoch}
                  attachments={attachments}
                  folders={folders}
                  canCreateSession={Boolean(defaultCwd)}
                  interactionMode={interactionMode}
                  onDraft={(value) =>
                    composerKey &&
                    desktop.updateDraft(composerKey, value, {
                      persist: firstTask.visible,
                    })
                  }
                  onQuickStart={(text, options) => {
                    // 同草稿通道，但 sync 让 Composer 立即同步文本框内容。
                    if (options?.mode) setInteractionMode(options.mode);
                    if (composerKey)
                      desktop.updateDraft(composerKey, text, {
                        sync: true,
                        persist: firstTask.visible,
                      });
                  }}
                  onReturn={() =>
                    session &&
                    void desktop.workspaceAction({
                      action: "preview",
                      sessionId: session.summary.id,
                      entryId: null,
                    })
                  }
                  onSend={(mode) => {
                    if (!draft) {
                      void send(mode);
                      return;
                    }
                    const selectedTier = draftPermissionTier;
                    if (selectedTier) {
                      setPendingTier(selectedTier);
                      setSavingDraftPermission(true);
                    }
                    void sendDraft(
                      selectedTier
                        ? async (targetSessionId) => {
                            try {
                              await savePermissionForSession(
                                targetSessionId,
                                selectedTier,
                              );
                            } catch (error) {
                              setPendingTier(null);
                              throw error;
                            }
                          }
                        : undefined,
                    ).finally(() => {
                      setSavingDraftPermission(false);
                      scheduleUpdateDraftSave();
                    });
                  }}
                  draftUnbound={draft?.unbound}
                  folderProjects={folderProjects}
                  composerProject={composerProject}
                  canSwitchFolder={canSwitchFolder}
                  onSwitchFolder={onSwitchFolder}
                  onCreateProject={onCreateProject}
                  onCreateProjectFromFolder={onCreateProjectFromFolder}
                  gitStatus={gitStatus}
                  config={config}
                  authStore={desktop.authStore}
                  onOpenShortcutConversation={(feedId) =>
                    void desktop.workspaceAction({ action: "openSdkFeed", feedId }).catch(desktop.failure)
                  }
                  onCompact={async () => {
                    if (!session || agent.busy) return;
                    await desktop
                      .agentAction({
                        action: "compact",
                        sessionId: session.summary.id,
                      })
                      .catch(desktop.failure);
                  }}
                  onRevokeApprovals={
                    session
                      ? async (scope) => {
                          try {
                            const result = await desktop.workspaceAction({
                              action: "revokeToolApprovals",
                              sessionId: session.summary.id,
                              scope,
                            });
                            if (result) toast.success(t("approval.revoked"));
                          } catch (error) {
                            desktop.failure(error);
                          }
                        }
                      : undefined
                  }
                  onPermission={changePermission}
                  optimisticTier={draft ? draftPermissionTier : pendingTier}
                  onOpenHttpUrl={(href) => {
                    const wantsBrowser =
                      resolveLinkOpenTarget(
                        desktop.workspace.linkOpenTarget,
                        href,
                      ) === "browser";
                    if (wantsBrowser && session) {
                      openTree();
                      setDetailsTab("browser");
                      void desktop
                        .computerUse({
                          action: "createTarget",
                          sessionId: session.summary.id,
                          url: href,
                        })
                        .catch(desktop.failure);
                      return;
                    }
                    void desktop.openExternal(href).catch(desktop.failure);
                  }}
                  onOpenConversationFile={onOpenConversationFile}
                  {...workTurnPresentation({
                    sessionId: session?.summary.id,
                    agent,
                    resource: reviewResource,
                    reads: desktop,
                  })}
                  fileReferenceResource={fileReferenceResource}
                  onAttach={() => {
                    void addAttachments().finally(scheduleUpdateDraftSave);
                  }}
                  onDropAttachments={(files) => {
                    void addDroppedAttachments(files).finally(
                      scheduleUpdateDraftSave,
                    );
                  }}
                  onAttachmentsUnavailable={(message) =>
                    desktop.failure(new Error(message))
                  }
                  onPasteAttachments={(files) => {
                    void addPastedAttachments(files).finally(
                      scheduleUpdateDraftSave,
                    );
                  }}
                  onRemoveAttachment={(id) => {
                    removeAttachment(id);
                    scheduleUpdateDraftSave();
                  }}
                  onInteractionMode={setInteractionMode}
                  onStop={() => {
                    if (!session) return;
                    void desktop
                      .agentAction({
                        action: "stop",
                        sessionId: session.summary.id,
                        runId: agent.runId,
                      })
                      .catch(desktop.failure);
                  }}
                  thinkingDisabled={
                    crashed || sending || Boolean(session?.previewId)
                  }
                  onSelectThinking={async (thinking) => {
                    if (!config) return;
                    const choice = session?.summary.modelSelection;
                    try {
                      await desktop.agentAction({
                        action: "setThinking",
                        sessionId: session?.summary.id,
                        provider: choice?.provider ?? config.provider,
                        model: choice?.modelId ?? config.model,
                        thinking,
                        revision: config.revision,
                      });
                    } catch (error) {
                      desktop.failure(error);
                      throw error;
                    }
                  }}
                  onSelectModel={async (provider, model) => {
                    if (!config) return;
                    try {
                      if (session)
                        await desktop.agentAction({
                          action: "selectModel",
                          sessionId: session.summary.id,
                          provider,
                          model,
                          revision: config.revision,
                        });
                      else
                        await desktop.agentAction({
                          action: "setDefaultModel",
                          provider,
                          model,
                          revision: config.revision,
                        });
                    } catch (error) {
                      desktop.failure(error);
                      throw error;
                    }
                  }}
                  onRefreshModels={async () => {
                    if (!config?.provider) return;
                    try {
                      await desktop.authAction({
                        action: "refreshProviderModels",
                        providerId: config.provider,
                      });
                    } catch (error) {
                      desktop.failure(error);
                      throw error;
                    }
                  }}
                  onConfigure={() => configure()}
                  onFailure={desktop.failure}
                  onPreviewAttachment={onPreviewAttachment}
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
                          const id = session.summary.id;
                          if (busy || crashed || sending || agent.busy) return;
                          const previous = desktop.getDraft(id);
                          const prompt = t("message.generatedImageRetryPrompt");
                          desktop.updateDraft(id, prompt, { sync: true });
                          void send("prompt").finally(() => {
                            desktop.updateDraft(id, previous, { sync: true });
                          });
                        }
                      : undefined
                  }
                  onLoadAttachmentPreview={(attachment, source) => {
                    if (!session)
                      return Promise.reject(new Error("会话附件预览不可用。"));
                    return loadAttachmentPreview(desktop, {
                      source,
                      sessionId: session.summary.id,
                      attachment,
                    });
                  }}
                  onLoadPendingAttachmentPreview={(attachment) =>
                    desktop.previewPendingAttachment({ attachment })
                  }
                  onRespond={onRespond}
                  onAddReplyToCurrent={onAddReplyToCurrent}
                  onAddReplyToNew={onAddReplyToNew}
                  onEditMessage={editAndResend}
                  workflows={sessionWorkflows}
                  workerLastTools={workerLastTools}
                  onOpenWorkerTask={openWorkerTask}
                  onOpenSdkSubagent={(entry) => {
                    if (!sessionId) return;
                    setSdkAgentRequest({
                      id: ++sdkAgentRequestId.current,
                      sessionId,
                      entry,
                    });
                    openTreeRef.current();
                  }}
                  onStopWorker={async (taskId, workflowId) => {
                    await desktop
                      .orchestrationAction({
                        action: "stopTask",
                        workflowId,
                        taskId,
                      })
                      .catch(desktop.failure);
                  }}
                  onStopAllWorkers={async () => {
                    if (!sessionId) return;
                    await desktop
                      .orchestrationAction({
                        action: "stopRoot",
                        rootSessionId: sessionId,
                      })
                      .catch(desktop.failure);
                  }}
                  renderScheduledReceipt={(tools) => {
                    const created = scheduledReceiptTasks(
                      tools,
                      desktop.scheduledTasks.tasks,
                    );
                    if (!created.length) return null;
                    const open = (
                      task: ScheduledTaskView,
                      intent: "details" | "edit" | "duplicate",
                    ) => {
                      requestScheduledFocus({ taskId: task.id, intent });
                      navigate("/scheduled");
                    };
                    return created.map((task) => (
                      <ScheduledReceiptCard
                        key={task.id}
                        task={task}
                        onOpen={() => open(task, "details")}
                        onEdit={() => open(task, "edit")}
                        onDuplicate={() => open(task, "duplicate")}
                        onToggle={() => {
                          void desktop
                            .scheduledTaskAction({
                              action: "setEnabled",
                              taskId: task.id,
                              enabled: !task.enabled,
                              expectedVersion: task.version,
                              requestId: crypto.randomUUID(),
                            })
                            .catch(desktop.failure);
                        }}
                      />
                    ));
                  }}
                />
                {/* The preview is a corner window inside the conversation stage,
                not a panel surface: it never widens, selects or closes the
                details panel, and the stage clips it away from that panel. */}
                {previewWindow.visible && (
                  <CuaPreviewWindow
                    sessionId={sessionId ?? null}
                    preview={cuaPreview}
                    agent={agent}
                    visible={previewWindow.visible}
                    onCommand={onComputerUse}
                    onClose={previewWindow.close}
                    onDockedChange={setCuaPreviewDocked}
                  />
                )}
              </div>
            </div>
            <WorkspaceInspector open={treeVisible} onClose={closeTree}>
              {(panelWidth) => (
                <TaskDetails
                  key={composerKey}
                  session={session}
                  projectCwd={composerCwd}
                  agent={agent}
                  showThinking={desktop.workspace.preferences.showThinking}
                  workerTasks={workerTasks}
                  openWorkerTaskId={openWorkerTaskId}
                  sdkAgentRequest={sdkAgentRequest}
                  onWorkerTaskClosed={() => {
                    if (!sessionId) return;
                    setOpenWorkerTaskIds((current) => {
                      if (!(sessionId in current)) return current;
                      const next = { ...current };
                      delete next[sessionId];
                      return next;
                    });
                  }}
                  workerLastTools={workerLastTools}
                  workerAgentStates={workerAgentStates}
                  onStopWorker={async (taskId, workflowId) => {
                    await desktop
                      .orchestrationAction({
                        action: "stopTask",
                        workflowId,
                        taskId,
                      })
                      .catch(desktop.failure);
                  }}
                  config={config}
                  filesReadOnly={interactionMode !== "agent"}
                  availableFiles={reviewFiles}
                  width={panelWidth}
                  onClose={closeTree}
                  openFileRequest={conversationFileRequest}
                  onFileRequestHandled={onFileRequestHandled}
                  reviewOpenRequest={reviewOpenRequest}
                  onReviewOpenHandled={onReviewOpenHandled}
                  openAttachmentRequest={conversationAttachmentRequest}
                  onAttachmentRequestHandled={(id) =>
                    setConversationAttachmentRequest((current) =>
                      current?.id === id ? null : current,
                    )
                  }
                  loadAttachmentPreview={(target) =>
                    loadAttachmentPreview(desktop, target)
                  }
                  reviewResource={reviewResource}
                  reviewReads={desktop}
                  review={(command) => desktop.review(command)}
                  onFailure={desktop.failure}
                  onReviewTurn={(prompt) => {
                    setInteractionMode("ask");
                    if (composerKey)
                      desktop.updateDraft(composerKey, prompt, { sync: true });
                  }}
                  detailsTab={detailsTab}
                  // 切到浏览器标签不放大右栏，保持当前宽度（可手动拖动分割线调整）。
                  onDetailsTab={setDetailsTab}
                  computerUse={computerUse}
                  onComputerUse={onComputerUse}
                  computerUseOverlay={hasUiRequests}
                />
              )}
            </WorkspaceInspector>
          </div>
          {createProjectDialog}
          <QueueSendConfirmation
            open={queueConfirmation !== null}
            onCancel={cancelQueueSend}
            onConfirm={confirmQueueSend}
          />
          {permissionDialog}
        </div>
      </ConversationFilesProvider>
    </WorkOutputPermission.Provider>
    </WorkWebOpenTarget.Provider>
  );
}
