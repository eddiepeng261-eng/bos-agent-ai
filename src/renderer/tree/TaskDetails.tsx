import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SessionView } from "../../shared/workspace";
import type { AgentStateView as AgentState, AppConfig } from "../../shared/agent";
import { ChangesPanel } from "../review/ChangesPanel";
import { BrowserPanel } from "../computer-use/BrowserPanel";
import { FilePreviewPanel } from "./FilePreviewPanel";
import { Workbench } from "../files/Workbench";
import { useFileWorkbench } from "../files/owner";
import { fileContextKey } from "../files/store";
import { SdkSubagentHistoryContent } from "./SdkSubagentHistory";
import { AgentDetailsPanel } from "./AgentDetailsPanel";
import { TranscriptReadingModel } from "../chat/models/transcript-reading";
import type {
  ReviewResource,
  ReviewReads,
} from "../review/queries";
import {
  emptyComputerUseSnapshot,
  type ComputerUseBrowserProjection as ComputerUseSnapshot,
  type ComputerUseUiCommand,
  type ComputerUseUiResult,
} from "../../shared/computer-use";
import {
  sessionExecutionCwd,
  type ReviewCommand,
  type ReviewFile,
  type ReviewResult,
} from "../../shared/review";
import type { RootAgentActivityTask } from "../../shared/orchestration";
import type { AttachmentPreview } from "../../shared/attachments";
import type { AttachmentPreviewTarget } from "../chat/attachment-preview";
import { attachmentTargetKey } from "../chat/attachment-preview";
import { conversationFileTargets } from "../files/conversation-files";
import { AttachmentPreviewPanel } from "./AttachmentPreviewPanel";
import { RightPanelTabBar, type PanelTab } from "./RightPanelTabBar";
import { useFilePanelTabs } from "./useFilePanelTabs";
import { useBrowserPanelTabs } from "./useBrowserPanelTabs";
import { RightPanelHome } from "./RightPanelHome";

type PanelKind = PanelTab["kind"];

export function TaskDetails({
  onClose,
  session,
  projectCwd,
  agent,
  showThinking,
  workerTasks = [],
  openWorkerTaskId,
  sdkAgentRequest,
  onWorkerTaskClosed,
  openFileRequest,
  onFileRequestHandled,
  reviewOpenRequest,
  onReviewOpenHandled,
  openAttachmentRequest,
  onAttachmentRequestHandled,
  loadAttachmentPreview,
  workerLastTools,
  workerAgentStates,
  onStopWorker,
  width,
  availableFiles,
  reviewResource,
  reviewReads,
  review,
  onFailure,
  onReviewTurn,
  detailsTab,
  onDetailsTab,
  computerUse,
  onComputerUse,
  computerUseOverlay,
  config,
  filesReadOnly = false,
}: {
  onClose: () => void;
  session: SessionView | null;
  projectCwd: string | null;
  agent: AgentState;
  showThinking: boolean;
  workerTasks?: RootAgentActivityTask[];
  openWorkerTaskId?: string | null;
  sdkAgentRequest?: {id: number; sessionId: string; entry: import("../../shared/subagent-sdk-history").SdkSubagentEntryLocator} | null;
  onWorkerTaskClosed?: () => void;
  openFileRequest?: { id: number; sessionId: string; path: string; source?: boolean } | null;
  onFileRequestHandled?: (id: number) => void;
  /** The file-changes card requests the review page; consumed once per id. */
  reviewOpenRequest?: { id: number; sessionId: string } | null;
  onReviewOpenHandled?: (id: number) => void;
  openAttachmentRequest?: { id: number; target: AttachmentPreviewTarget } | null;
  onAttachmentRequestHandled?: (id: number) => void;
  loadAttachmentPreview: (target: AttachmentPreviewTarget) => Promise<AttachmentPreview>;
  workerLastTools?: Record<string, string>;
  workerAgentStates?: Record<string, AgentState>;
  onStopWorker?: (taskId: string, workflowId: string) => void | Promise<void>;
  config?: AppConfig;
  filesReadOnly?: boolean;
  availableFiles: ReviewFile[];
  width?: number;
  reviewResource: ReviewResource | null;
  reviewReads: ReviewReads;
  review?: (command: ReviewCommand) => Promise<ReviewResult>;
  onFailure?: (error: unknown) => void;
  onReviewTurn?: (prompt: string) => void;
  detailsTab?: "changes" | "browser";
  onDetailsTab?: (tab: "changes" | "browser") => void;
  computerUse?: ComputerUseSnapshot;
  onComputerUse?: (
    command: ComputerUseUiCommand,
  ) => Promise<ComputerUseUiResult>;
  computerUseOverlay?: boolean;
}) {
  const { t } = useTranslation();
  const filesCwd = session ? sessionExecutionCwd(session.summary) : projectCwd;
  const projectFilesResource = filesCwd
    ? {
        sessionId: session?.summary.id ?? null,
        cwd: filesCwd,
        hasWorkspace: session?.summary.hasWorkspace ?? true,
      }
    : null;
  const fileOwner = useFileWorkbench();
  // The root File owner survives this keyed panel's unmount. Restore only its
  // surface here; file paths, active file and drafts stay owned by that store.
  const [panelTabs, setPanelTabs] = useState<PanelTab[]>(() =>
    projectFilesResource &&
    fileOwner.store.getState().contexts[fileContextKey(projectFilesResource)]?.tabs.length
      ? [{ id: "file", kind: "file" }]
      : [],
  );
  const [activePanelTabId, setActivePanelTabId] = useState<string | null>(
    () => panelTabs[0]?.id ?? null,
  );
  const [transcriptReading] = useState(() => new TranscriptReadingModel());
  const lastSdkAgentRequestId = useRef<number | null>(null);
  const lastFileRequestId = useRef<number | null>(null);
  const lastReviewOpenRequestId = useRef<number | null>(null);
  const lastAttachmentRequestId = useRef<number | null>(null);
  const lastDetailsTab = useRef<typeof detailsTab>(undefined);
  const files = availableFiles;
  const openFiles = useMemo(
    () =>
      files.filter((file) =>
        panelTabs.some(
          (tab) => tab.kind === "open-file" && tab.path === file.path,
        ),
      ),
    [files, panelTabs],
  );
  const requestedWorkerTaskId = workerTasks.find(
    (item) => item.task.id === openWorkerTaskId,
  )?.task.id;
  useEffect(() => {
    if (!openWorkerTaskId || !requestedWorkerTaskId) return;
    const id = `worker-${requestedWorkerTaskId}`;
    setPanelTabs((current) =>
      current.some((item) => item.id === id)
        ? current
        : [...current, { id, kind: "worker", taskId: requestedWorkerTaskId }],
    );
    setActivePanelTabId(id);
    onDetailsTab?.("changes");
  }, [onDetailsTab, openWorkerTaskId, requestedWorkerTaskId]);

  useEffect(() => {
    if (!sdkAgentRequest || sdkAgentRequest.sessionId !== session?.summary.id || lastSdkAgentRequestId.current === sdkAgentRequest.id) return;
    lastSdkAgentRequestId.current = sdkAgentRequest.id;
    const id = `sdk-worker-${sdkAgentRequest.entry.recordId}`;
    setPanelTabs(current => current.some(tab => tab.id === id) ? current : [...current, {id, kind: "worker", sdkEntry: sdkAgentRequest.entry}]);
    setActivePanelTabId(id);
    onDetailsTab?.("changes");
  }, [sdkAgentRequest, session?.summary.id, onDetailsTab]);

  // Keep only the SDK message locator when a live worker tab becomes history.
  useEffect(() => {
    if (!session) return;
    const entries = session.branch.flatMap(item => item.sdkSubagent?.liveTaskId ? [item.sdkSubagent] : []);
    setPanelTabs(current => {
      let changed = false;
      const next = current.map(tab => {
        if (tab.kind !== "worker" || !tab.taskId) return tab;
        const entry = entries.find(item => item.liveTaskId === tab.taskId);
        if (!entry || (tab.sdkEntry?.recordId === entry.recordId && tab.sdkEntry.threadId === entry.threadId)) return tab;
        changed = true;
        return {...tab, sdkEntry: entry};
      });
      return changed ? next : current;
    });
  }, [session]);

  const activatePanelTab = useCallback(
    (entry: PanelTab) => {
      setActivePanelTabId(entry.id);
      onDetailsTab?.(entry.kind === "browser" ? "browser" : "changes");
    },
    [onDetailsTab],
  );
  const addPanelTab = useCallback(
    (kind: PanelKind, path?: string) => {
      const existing = path
        ? panelTabs.find(
            (entry) => entry.kind === kind && entry.path === path,
          )
        : kind === "review"
          ? panelTabs.find((entry) => entry.kind === "review")
          : kind === "file"
            ? panelTabs.find((entry) => entry.kind === "file")
          : kind === "browser"
            ? panelTabs.find(
                (entry) => entry.kind === "browser" && !entry.targetId,
              )
            : kind === "worker"
              ? panelTabs.find(
                  (entry) =>
                    entry.kind === "worker" && entry.taskId === openWorkerTaskId,
                )
              : undefined;
      if (existing) {
        activatePanelTab(existing);
        return;
      }
      const entry: PanelTab = {
        id:
          kind === "browser"
            ? "browser"
            : kind === "review"
            ? "review"
            : `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind,
        path,
      };
      setPanelTabs((current) =>
        current.some((item) => item.id === entry.id)
          ? current
          : [...current, entry],
      );
      setActivePanelTabId(entry.id);
      onDetailsTab?.(kind === "browser" ? "browser" : "changes");
    },
    [activatePanelTab, onDetailsTab, openWorkerTaskId, panelTabs],
  );
  useEffect(() => {
    if (lastDetailsTab.current === detailsTab) return;
    lastDetailsTab.current = detailsTab;
    if (detailsTab === "browser") addPanelTab("browser");
  }, [addPanelTab, detailsTab]);
  const closePanelTab = useCallback(
    (id: string) => {
      const index = panelTabs.findIndex((entry) => entry.id === id);
      const closing = panelTabs[index];
      if (!closing) return;
      const next = panelTabs.filter((entry) => entry.id !== id);
      if (next.length === 0 && closing.kind !== "browser" && computerUse &&
        computerUse.sessionId === session?.summary.id && computerUse.targets.length) {
        next.push({ id: "browser", kind: "browser" });
      }
      const wasActive = activePanelTabId === id;
      const nextActive = wasActive
        ? (next[Math.min(index, next.length - 1)] ?? null)
        : null;
      setPanelTabs(next);
      if (closing.kind === "worker") onWorkerTaskClosed?.();
      if (next.length === 0) onClose();
      if (wasActive && nextActive) {
        setActivePanelTabId(nextActive.id);
        onDetailsTab?.(nextActive.kind === "browser" ? "browser" : "changes");
      } else if (wasActive) {
        setActivePanelTabId(null);
        onDetailsTab?.("changes");
      }
    },
    [
      activePanelTabId,
      computerUse,
      onClose,
      onDetailsTab,
      onWorkerTaskClosed,
      panelTabs,
      session?.summary.id,
    ],
  );
  const fileTabs = useFilePanelTabs({
    resource: projectFilesResource, tabs: panelTabs, activeId: activePanelTabId,
    onActivate: activatePanelTab, onClose: closePanelTab,
  });
  const browserTabs = useBrowserPanelTabs({
    sessionId: session?.summary.id ?? null, snapshot: computerUse,
    tabs: fileTabs.tabs, activeId: fileTabs.activeId,
    onComputerUse, onFailure, onOpen: () => addPanelTab("browser"),
    onActivate: fileTabs.activate, onClose: fileTabs.close,
  });
  const openConversationFile = useCallback(
    (path: string, source?: boolean) => {
      if (!filesCwd) return;
      const resource = { sessionId: session?.summary.id ?? null, cwd: filesCwd, hasWorkspace: session?.summary.hasWorkspace ?? true };
      fileOwner.open(resource, path);
      if (source !== undefined) fileOwner.showHtmlSource(resource, path, source);
      addPanelTab("file");
    },
    [addPanelTab, fileOwner, filesCwd, session?.summary.id, session?.summary.hasWorkspace],
  );
  useEffect(() => {
    if (!openFileRequest || lastFileRequestId.current === openFileRequest.id)
      return;
    lastFileRequestId.current = openFileRequest.id;
    onFileRequestHandled?.(openFileRequest.id);
    if (openFileRequest.sessionId !== session?.summary.id) return;
    openConversationFile(openFileRequest.path, openFileRequest.source);
  }, [onFileRequestHandled, openConversationFile, openFileRequest, session?.summary.id]);
  useEffect(() => {
    if (!reviewOpenRequest || lastReviewOpenRequestId.current === reviewOpenRequest.id)
      return;
    lastReviewOpenRequestId.current = reviewOpenRequest.id;
    onReviewOpenHandled?.(reviewOpenRequest.id);
    if (reviewOpenRequest.sessionId !== session?.summary.id) return;
    // addPanelTab dedupes by kind and only sets the home tab, so this never
    // loops back through onDetailsTab.
    addPanelTab("review");
  }, [addPanelTab, onReviewOpenHandled, reviewOpenRequest, session?.summary.id]);
  const openAttachment = useCallback(
    (target: AttachmentPreviewTarget) => {
      const existing = panelTabs.find(
        (entry) =>
          entry.kind === "attachment" &&
          entry.attachmentTarget && attachmentTargetKey(entry.attachmentTarget) === attachmentTargetKey(target),
      );
      if (existing) {
        activatePanelTab(existing);
        return;
      }
      const entry: PanelTab = {
        id: `attachment-${attachmentTargetKey(target)}`,
        kind: "attachment",
        attachmentTarget: target,
      };
      setPanelTabs((current) => [...current, entry]);
      setActivePanelTabId(entry.id);
      onDetailsTab?.("changes");
    },
    [activatePanelTab, onDetailsTab, panelTabs],
  );
  useEffect(() => {
    if (
      !openAttachmentRequest ||
      lastAttachmentRequestId.current === openAttachmentRequest.id
    )
      return;
    lastAttachmentRequestId.current = openAttachmentRequest.id;
    onAttachmentRequestHandled?.(openAttachmentRequest.id);
    if (openAttachmentRequest.target.sessionId !== session?.summary.id) return;
    openAttachment(openAttachmentRequest.target);
  }, [onAttachmentRequestHandled, openAttachment, openAttachmentRequest, session?.summary.id]);
  const select = (
    next: Exclude<PanelKind, "open-file"> | "home",
  ) => {
    if (next === "home") {
      setActivePanelTabId(null);
      onDetailsTab?.("changes");
      return;
    }
    addPanelTab(next);
  };
  const activePanelTab = panelTabs.find(
    (entry) => entry.id === activePanelTabId,
  );
  const activePath = activePanelTab?.path ?? null;
  // A selected workspace tab owns the visible content. The external browser
  // reveal state is only a fallback when no panel tab is selected; otherwise
  // a newly opened Worker tab can appear selected while Browser stays shown.
  const activeTab =
    activePanelTab?.kind ?? (detailsTab === "browser" ? "browser" : undefined);
  const showHome = !activePanelTab && detailsTab !== "browser";
  const activeWorkerTask =
    activePanelTab?.kind === "worker"
      ? workerTasks.find((item) => item.task.id === activePanelTab.taskId)
      : undefined;
  const activeAttachmentTarget =
    activePanelTab?.kind === "attachment"
      ? activePanelTab.attachmentTarget
      : undefined;
  return (
    <aside
      className={activeTab === "worker" ? "right-panel is-agent" : "right-panel"}
      data-testid="right-panel"
      style={{ width: width ?? 359 }}
      aria-labelledby="review-panel-heading"
    >
      <h2 id="review-panel-heading" className="sr-only">
        {t("task.rightPanelAria")}
      </h2>
      <>
          <RightPanelTabBar
            tabs={browserTabs.tabs}
            activeId={browserTabs.activeId}
            browserTargets={computerUse?.targets ?? []}
            workerTasks={workerTasks}
            onActivate={browserTabs.activate}
            onClose={browserTabs.close}
            onClosePanel={onClose}
            onNew={() => select("home")}
          />
          {fileTabs.confirmation}
          {showHome && <RightPanelHome onBrowser={browserTabs.createBrowserPanelTab} onReview={() => select("review")} onFiles={() => select("file")} />}
          {onComputerUse ? (
            <div
              className={`${!showHome && activeTab === "browser" ? "flex" : "hidden"} min-h-0 flex-1 flex-col overflow-hidden`}
            >
              <BrowserPanel
                session={session}
                snapshot={
                  computerUse ??
                  emptyComputerUseSnapshot(session?.summary.id ?? null)
                }
                overlay={!!computerUseOverlay || !!fileTabs.confirmation}
                visible={!showHome && activeTab === "browser"}
                busy={agent.busy}
                onCommand={onComputerUse}
              />
            </div>
          ) : (
            !showHome &&
            activeTab === "browser" && (
              <p className="right-panel-empty">
                {t("computerUse.unavailable")}
              </p>
            )
          )}
          {!showHome && activeTab === "open-file" && (
            <FilePreviewPanel files={openFiles} activePath={activePath} />
          )}
          {!showHome && activeTab === "attachment" && activeAttachmentTarget && (
            <AttachmentPreviewPanel
              target={activeAttachmentTarget}
              targets={conversationFileTargets(session)}
              onOpen={openAttachment}
              onOpenWorkspaceFile={file => {
                if (file.resource.sessionId !== projectFilesResource?.sessionId || file.resource.cwd !== projectFilesResource.cwd) return;
                openConversationFile(file.path);
                setPanelTabs(tabs => tabs.filter(tab => tab.attachmentTarget !== activeAttachmentTarget));
              }}
              load={loadAttachmentPreview}
            />
          )}
          {((!showHome && activeTab === "file") || fileTabs.tabs.some((tab) => tab.kind === "file" && tab.path && /\.html?$/i.test(tab.path))) && (
            <div className={!showHome && activeTab === "file" ? "contents" : "hidden"}>
              <Workbench readOnly={filesReadOnly} resource={projectFilesResource} permissionKey={config?.revision ?? "unknown"} visible={!showHome && activeTab === "file"} />
            </div>
          )}
          {!showHome && activePanelTab?.kind === "review" && review && onFailure && onReviewTurn && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <ChangesPanel
                resource={reviewResource}
                reads={reviewReads}
                review={review}
                onFailure={onFailure}
                onReviewTurn={onReviewTurn}
                headerEnd={null}
              />
            </div>
          )}
          {!showHome && activePanelTab?.kind === "worker" && activePanelTab.sdkEntry && !activeWorkerTask && session && (
            <SdkSubagentHistoryContent panel resource={{rootSessionId: session.summary.id, entry: activePanelTab.sdkEntry}} transcriptReading={transcriptReading} showThinking={showThinking} />
          )}
          {!showHome && activeTab === "worker" && activeWorkerTask && (
            <AgentDetailsPanel
              entry={activeWorkerTask}
              sdkHistoryOwned={!!session?.summary.sdkFeedId}
              sdkEntry={activePanelTab?.sdkEntry}
              agentState={activeWorkerTask.task.sessionId ? workerAgentStates?.[activeWorkerTask.task.sessionId] : undefined}
              transcriptReading={transcriptReading}
              showThinking={showThinking}
              lastTool={
                activeWorkerTask.task.sessionId
                  ? workerLastTools?.[activeWorkerTask.task.sessionId]
                  : undefined
              }
              onStop={
                onStopWorker
                  ? () =>
                      onStopWorker(
                        activeWorkerTask.task.id,
                        activeWorkerTask.task.workflowId,
                      )
                  : undefined
              }
            />
          )}
      </>
    </aside>
  );
}
