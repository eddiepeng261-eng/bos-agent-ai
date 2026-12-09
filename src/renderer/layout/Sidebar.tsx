import { SIDEBAR_COMPACT_QUERY } from "./sidebar-policy";
import { useMemo, useState, type ReactNode } from "react";
import { ProjectFolderEditor } from "../projects/ProjectFolderEditor";
import { ChatSessionList } from "../sessions/ChatSessionList";
import { navigate } from "../router";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { useTranslation } from "react-i18next";
import {
  ChatDeleteDialog,
  type ChatDeleteTarget,
} from "../sessions/ChatDeleteDialog";
import { SessionList } from "../sessions/SessionList";
import { scheduledTaskCounts } from "../scheduled/scheduled-view";
import type { DesktopController } from "../useDesktop";
import type { AgentStateView } from "../../shared/agent";
import { WorkspaceModeTransition } from "./WorkspaceModeTransition";
import { WorkspaceModeSwitch } from "./WorkspaceModeSwitch";

export function Sidebar({
  desktop,
  onSearch,
  pendingSessionTitles,
  width,
  onCollapse,
  onNavigate,
  openWorkspace,
  footer,
  openScheduled,
  mode = "work",
  onMode,
}: {
  desktop: DesktopController;
  onSearch: () => void;
  pendingSessionTitles: Record<string, string>;
  /** 由拖动分割线控制的侧栏宽度（px）。 */
  width: number;
  onCollapse?: () => void;
  onNavigate?: () => void;
  openWorkspace: () => void;
  footer: ReactNode;
  openScheduled: () => void;
  mode?: "work" | "chat";
  onMode: (mode: "work" | "chat") => void;
}) {
  const { t } = useTranslation();
  const { workspace } = desktop;
  const [deleting, setDeleting] = useState<ChatDeleteTarget | null>(null);
  const [editingProject, setEditingProject] = useState<{
    projectId: string | null;
    cwd: string | null;
  } | null>(null);
  const activity = useStore(
    desktop.agentStore,
    useShallow((state) => {
      const result: Record<string, AgentStateView["status"]> = {};
      for (const [sessionId, agent] of Object.entries(state.agents))
        if (agent.sessionId && (agent.status !== "idle" || agent.admission))
          result[sessionId] = agent.status;
      return result;
    }),
  );
  const { current } = workspace;
  const scheduledCounts = useMemo(
    () =>
      scheduledTaskCounts(
        desktop.scheduledTasks.tasks,
        desktop.scheduledTasks.runs,
      ),
    [desktop.scheduledTasks],
  );
  const finishNavigation = () => {
    if (onNavigate) onNavigate();
    else if (window.matchMedia(SIDEBAR_COMPACT_QUERY).matches) onCollapse?.();
  };
  return (
    <>
      <aside
        aria-label="BosAgent"
        className="workspace-sidebar flex max-w-[32vw] shrink-0 flex-col overflow-hidden"
        style={{ width }}
        data-testid="workspace-sidebar"
      >
        <div className="workspace-titlebar drag-region">
          <div className="workspace-window-tools no-drag">
            {onCollapse && (
              <button
                type="button"
                className="workspace-icon-button"
                onClick={onCollapse}
                aria-label={t("app.collapseSidebar")}
              >
                <WorkspaceIcon name="collapse" />
              </button>
            )}
            <button
              type="button"
              className="workspace-icon-button"
              aria-label={t("sidebar.search")}
              data-testid="sidebar-search"
              onClick={onSearch}
            >
              <WorkspaceIcon name="search" />
            </button>
          </div>
        </div>
        <WorkspaceModeSwitch mode={mode} onMode={onMode} />
        <WorkspaceModeTransition mode={mode} className="workspace-mode-sidebar">
          {mode === "chat" ? (
            <ChatSessionList
              desktop={desktop}
              query=""
              pendingSessionTitles={pendingSessionTitles}
              onOpen={(id) => {
                navigate("/");
                void desktop
                  .workspaceAction({ action: "open", sessionId: id })
                  .then((saved) => {
                    if (saved) finishNavigation();
                  })
                  .catch(desktop.failure);
              }}
              onOpenSdkFeed={(feedId) => {
                navigate("/");
                void desktop
                  .workspaceAction({ action: "openSdkFeed", feedId })
                  .then((saved) => {
                    if (saved) finishNavigation();
                  })
                  .catch(desktop.failure);
              }}
              onNewChat={(groupId) => {
                navigate("/");
                desktop.startChatDraft(groupId);
                finishNavigation();
              }}
            />
          ) : (
            <SessionList
              scheduledCounts={scheduledCounts}
              query=""
              sessions={workspace.sessions.filter((s) => s.kind === "work")}
              pins={workspace.pins}
              onPin={(target, pinned) =>
                void desktop
                  .workspaceAction({ action: "setPinned", target, pinned })
                  .catch(desktop.failure)
              }
              onScheduled={openScheduled}
              pendingSessionTitles={pendingSessionTitles}
              selectedId={desktop.draft ? undefined : current?.summary.id}
              activity={activity}
              defaultCwd={workspace.defaultCwd}
              hiddenProjects={workspace.hiddenProjects}
              addedProjects={workspace.projects}
              projectOrder={workspace.projectOrder}
              onMoveProject={(source, target, position) =>
                void desktop.workspaceAction({
                  action: "moveWorkProject",
                  source,
                  target,
                  position,
                })
              }
              onReorderSdkProjects={desktop.workspaceAction}
              projectStore={desktop.projectStore}
              onOpenSdkFeed={(feedId) => {
                openWorkspace();
                void desktop
                  .workspaceAction({ action: "openSdkFeed", feedId })
                  .then((saved) => {
                    if (saved) finishNavigation();
                  })
                  .catch(desktop.failure);
              }}
              onDeleteSession={(id) =>
                setDeleting({
                  kind: "work",
                  id,
                  name:
                    pendingSessionTitles[id] ||
                    workspace.sessions.find((item) => item.id === id)?.name ||
                    t("sessionLabels.unnamed"),
                })
              }
              onDeleteSdkFeed={(item) =>
                setDeleting({ kind: "sdkWork", id: item.id, name: item.name })
              }
              onChangeSdkFeed={async (feedId, change) => {
                if (
                  !(await desktop.workspaceAction({
                    action: "updateSdkFeed",
                    feedId,
                    change,
                  }))
                )
                  throw new Error("SDK Feed update failed");
              }}
              onRefreshProjects={async () => {
                if (
                  !(await desktop.workspaceAction({
                    action: "refreshProjects",
                  }))
                )
                  throw new Error("Project refresh failed");
              }}
              onCreate={() => {
                openWorkspace();
                void desktop
                  .startDraft()
                  .then(finishNavigation)
                  .catch(desktop.failure);
              }}
              onCreateRecent={() => {
                openWorkspace();
                void desktop
                  .startDraft(null)
                  .then(finishNavigation)
                  .catch(desktop.failure);
              }}
              onCreateIn={(cwd) => {
                openWorkspace();
                void desktop
                  .startDraft(cwd)
                  .then(finishNavigation)
                  .catch(desktop.failure);
              }}
              onCreateInProject={(projectId) => {
                openWorkspace();
                void desktop
                  .startDraftProject(projectId)
                  .then(finishNavigation)
                  .catch(desktop.failure);
              }}
              onCreateProject={async (name, cwd) => {
                return (await desktop.createProject(name, cwd))?.id;
              }}
              chooseDirectory={() => desktop.chooseDirectory()}
              onOpen={(sessionId) => {
                openWorkspace();
                desktop.exitDraft();
                void desktop
                  .workspaceAction({ action: "open", sessionId })
                  .then((saved) => {
                    if (saved) finishNavigation();
                  })
                  .catch(desktop.failure);
              }}
              onRenameSession={async (sessionId, name) => {
                const saved = await desktop.workspaceAction({
                  action: "rename",
                  sessionId,
                  name,
                });
                if (!saved) throw new Error("Rename failed");
              }}
              onRenameProject={(projectId, name) =>
                void desktop
                  .workspaceAction({ action: "renameProject", projectId, name })
                  .catch(desktop.failure)
              }
              onChangeFolder={(projectId, cwd) =>
                setEditingProject({ projectId, cwd })
              }
              onReveal={(cwd) => {
                // 打不开就算了，不向界面提示错误。
                void desktop.revealInFolder(cwd).catch(() => {});
              }}
              onRemove={(cwd) => {
                void desktop.workspaceAction({ action: "removeProject", cwd });
              }}
              onRemoveProject={async (projectId) => {
                const result = await desktop.workspaceAction({
                  action: "removeNamedProject",
                  projectId,
                });
                if (!result)
                  throw new Error(t("sessionList.projectActionFailed"));
              }}
              onArchive={(sessionId) =>
                void desktop.workspaceAction({ action: "archive", sessionId })
              }
            />
          )}
        </WorkspaceModeTransition>
        {deleting && (
          <ChatDeleteDialog
            target={deleting}
            execute={desktop.workspaceAction}
            onClose={() => setDeleting(null)}
          />
        )}
        {editingProject && (
          <ProjectFolderEditor
            target={editingProject}
            desktop={desktop}
            onClose={() => setEditingProject(null)}
          />
        )}
        {footer}
      </aside>
    </>
  );
}
