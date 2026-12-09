import { DirectoryPresentation } from "../workspace-directory/PagedDirectory";
import { useSessionHandoff } from "../workspace-directory/use-session-handoff";
import { SIDEBAR_PAGE_SIZE } from "../../shared/sdk-directory";
import {
  resolveSidebarSelection,
  useSidebarSelectionVisibility,
  type SidebarSelection,
} from "./sidebar-selection";
import { PinnedProjectRows } from "../workspace-directory/PinnedProjectRows";
import { WorkspaceRoutes } from "../layout/WorkspaceRoutes";
import {
  SidebarLocalRows,
  SidebarMore,
  SidebarSection,
} from "./SidebarSection";
import { useSidebarDisclosure } from "./sidebar-disclosure";
import { useSidebarProjects } from "../workspace-directory/use-sidebar-projects";
import { usePagedDirectory } from "../workspace-directory/PagedDirectory";
import { SdkScopeRows } from "../workspace-directory/PagedFeedRows";
import { ProjectMenu } from "./ProjectMenu";
import { ProjectDragRow } from "./ProjectDragRow";
import { useWorkProjectMove } from "./use-work-project-move";
import { SdkConversationFeedback } from "./SdkConversationRows";
import type {
  SdkFeedChange,
  SdkConversationItem,
} from "../../shared/sdk-conversations";
import { useStore } from "zustand";
import type { ProjectStateStore } from "../projects/model";
import { ProjectLoadStatus, ProjectSource } from "../../shared/enums/main";
import { useCallback, useEffect, useRef, useState } from "react";
import { RemoveProjectDialog } from "./RemoveProjectDialog";
import { CubeIcon } from "../ui/CubeIcon";
import { btnIcon } from "../ui";
import { useTranslation } from "react-i18next";
import {
  sessionDisplayTitle,
  splitSessionsByProject,
  pinTargetKey,
  type PinTarget,
  type SessionProject,
  type SessionSummary,
  type WorkspaceCommand,
} from "../../shared/workspace";
import type { AgentState } from "../../shared/agent";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { CreateProjectDialog } from "./CreateProjectDialog";
import { SidebarGroupContent } from "./SidebarGroupContent";
import { useSessionDisplayLabels } from "../i18n";
import { SessionRow } from "./SessionRow";

export { RowMenuButton } from "./RowMenuButton";

import type { ScheduledTaskCounts } from "../scheduled/scheduled-view";

export function SessionList({
  scheduledCounts,
  sessions,
  pendingSessionTitles,
  selectedId,
  activity,
  defaultCwd,
  hiddenProjects,
  addedProjects,
  projectOrder = [],
  onMoveProject,
  onReorderSdkProjects,
  projectStore,
  onRefreshProjects,
  onOpenSdkFeed,
  onChangeSdkFeed,
  onCreate,
  onCreateRecent = onCreate,
  onCreateIn,
  onCreateInProject,
  onCreateProject,
  chooseDirectory,
  onOpen,
  onReveal,
  onRemove,
  onRemoveProject,
  onRenameSession,
  onRenameProject,
  onChangeFolder,
  onArchive,
  onDeleteSession,
  onDeleteSdkFeed,
  pins,
  onPin,
  onScheduled,
  query = "",
}: {
  scheduledCounts: ScheduledTaskCounts;
  sessions: SessionSummary[];
  query?: string;
  pins: PinTarget[];
  onPin: (target: PinTarget, pinned: boolean) => void;
  onScheduled: () => void;
  pendingSessionTitles: Record<string, string>;
  selectedId?: string;
  activity: Record<string, AgentState["status"]>;
  defaultCwd: string | null;
  hiddenProjects: string[];
  /** 用户显式登记、尚未创建会话的项目目录。 */
  addedProjects: string[];
  projectOrder?: readonly string[];
  onMoveProject?: (
    source: string,
    target: string,
    position: "before" | "after",
  ) => void;
  onReorderSdkProjects?: (command: Extract<WorkspaceCommand, { action: "reorderSdkWorkProjects" }>) => Promise<unknown>;
  /** 命名项目（只起名、不选文件夹）；空项目也展示。 */
  projectStore: ProjectStateStore;
  onRefreshProjects: () => Promise<void>;
  onOpenSdkFeed?: (feedId: string) => void;
  onChangeSdkFeed?: (feedId: string, change: SdkFeedChange) => Promise<void>;
  onCreate: () => void;
  onCreateRecent?: () => void;
  onCreateIn: (cwd: string) => void;
  onCreateInProject: (projectId: string) => void;
  onCreateProject: (name: string, cwd: string | null) => Promise<string | void>;
  chooseDirectory: () => Promise<string | null>;
  onOpen: (id: string) => void;
  onReveal: (cwd: string) => void;
  onRemove: (cwd: string) => void;
  onRemoveProject: (projectId: string) => Promise<void>;
  onRenameSession: (id: string, name: string) => void | Promise<void>;
  onRenameProject: (projectId: string, name: string) => void;
  onChangeFolder?: (projectId: string | null, cwd: string | null) => void;
  onArchive: (id: string) => void;
  onDeleteSession?: (id: string) => void;
  onDeleteSdkFeed?: (item: SdkConversationItem) => void;
}) {
  const { t } = useTranslation();
  const paged = usePagedDirectory();
  const namedProjects = useStore(projectStore, (state) => state.items);
  const projectSource = useStore(projectStore, (state) => state.source);
  const projectStatus = useStore(projectStore, (state) => state.status);
  const sdkConversations = useStore(
    projectStore,
    (state) => state.sdkConversations,
  );
  const sdkProjects = projectSource === ProjectSource.Sdk;
  const projectMove = useWorkProjectMove(sdkProjects, onMoveProject, onReorderSdkProjects);
  const sdkMode = sdkProjects && !!sdkConversations;
  const sdkWork =
    sdkConversations?.items.filter((item) => item.kind === "work") ?? [];

  const disclosure = useSidebarDisclosure("work");
  const selected = sessions.find((item) => item.id === selectedId);
  const handoff = useSessionHandoff(
    {
      sessions,
      chatGroups: [],
      current: selected ? { summary: selected } : null,
    },
    pendingSessionTitles,
    disclosure.expanded,
    "work",
  );
  const pendingSdkWork = sdkMode
    ? sessions.filter(
        (item) =>
          item.kind === "work" &&
          Boolean(handoff.titles[item.id]) &&
          (paged || !sdkWork.some((feed) => feed.runtimeSessionId === item.id)),
      )
    : [];
  const [selectionEntrance, setSelectionEntrance] =
    useState<SidebarSelection>();
  const visibility = useSidebarSelectionVisibility();
  // Recent includes project Work even while the project row is handing off.
  const sdkRows = (
    items: typeof sdkWork,
    scope = "recent",
    location = scope,
    temporary: readonly SessionSummary[] = [],
  ) => (
    <SdkScopeRows
      scope={scope}
      temporaryRows={temporary.map((item) => ({
        id: item.id,
        content: pendingRow(item, scope.startsWith("project:"), location),
      }))}
      temporaryScopes={scope === "recent" ? undefined : handoff.scopes}
      takeOver={handoff.takeOver}
      onDelete={onDeleteSdkFeed}
      onVisibleIds={(ids) =>
        visibility.report(
          location,
          ids.map((id) => `sdk:${id}`),
        )
      }
      pageSessions={scope.startsWith("project:")}
      items={items}
      query={query}
      selectedId={selectedLocation === location ? selectedId : undefined}
      activity={activity}
      onOpen={
        onOpenSdkFeed
          ? (id) => {
              setSelectionEntrance({ id: `sdk:${id}`, location });
              onOpenSdkFeed(id);
            }
          : undefined
      }
      onChange={onChangeSdkFeed}
    />
  );
  const labels = useSessionDisplayLabels();
  const sessionActions = useRef({
    onOpen,
    onArchive,
    onRenameSession,
    onPin,
    onDeleteSession,
  });
  sessionActions.current = {
    onOpen,
    onArchive,
    onRenameSession,
    onPin,
    onDeleteSession,
  };
  const openSession = useCallback(
    (id: string) => sessionActions.current.onOpen(id),
    [],
  );
  const openAt = (location: string) => (id: string) => {
    setSelectionEntrance({ id: `local:${id}`, location });
    openSession(id);
  };
  const deleteSession = useCallback(
    (id: string) => sessionActions.current.onDeleteSession?.(id),
    [],
  );
  const archiveSession = useCallback(
    (id: string) => sessionActions.current.onArchive(id),
    [],
  );
  const renameSession = useCallback(
    (id: string, name: string) =>
      sessionActions.current.onRenameSession(id, name),
    [],
  );
  const pinSession = useCallback(
    (target: PinTarget, pinned: boolean) =>
      sessionActions.current.onPin(target, pinned),
    [],
  );
  // 「最近」会话的 cwd 是公共目录或事后授权的用户文件夹，不能作为项目补位列表。
  const selectedCwd = selected && !selected.unbound ? selected.cwd : undefined;
  const { loose, projects } = splitSessionsByProject(
    sdkMode ? pendingSdkWork : sessions,
    [defaultCwd, selectedCwd],
    hiddenProjects,
    addedProjects,
    namedProjects,
    projectSource,
  );
  if (projectSource !== ProjectSource.Sdk && projectOrder.length)
    projects.sort((a, b) => {
      const key = (p: SessionProject) =>
        p.projectId ? `project:${p.projectId}` : `folder:${p.cwd}`;
      const ai = projectOrder.indexOf(key(a)),
        bi = projectOrder.indexOf(key(b));
      return (
        (ai < 0 ? Number.MAX_SAFE_INTEGER : ai) -
        (bi < 0 ? Number.MAX_SAFE_INTEGER : bi)
      );
    });

  const projectsExpanded = disclosure.expanded("projects");
  const [revealedProject, setRevealedProject] = useState<string>();
  const pinExpanded = disclosure.expanded("pin");
  const recentExpanded = disclosure.expanded("recent");
  // Counts describe the directory, not the visible rows.
  const recentDirectory = paged?.snapshot?.lists.find(
    (list) => list.scope === "recent",
  );
  const recentKnownEmpty =
    loose.length === 0 &&
    (sdkMode
      ? paged
        ? !paged.error &&
          recentDirectory?.count === 0 &&
          !recentDirectory.loading &&
          !recentDirectory.error
        : sdkConversations?.status === "ready" &&
          !sdkWork.some((item) => !item.pinned)
      : true);
  // 移除项目的二次确认：菜单点击只打开确认框，真正移除需要再次点击。
  const [confirmRemove, setConfirmRemove] = useState<{
    key: string;
    name: string;
    named: boolean;
  } | null>(null);
  // 新建项目弹窗（codex 式：名称 + 源文件夹）。
  const [creating, setCreating] = useState(false);
  // 正在重命名的项目分组键（projectId ?? cwd），避免空值别名。
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [projectDraftName, setProjectDraftName] = useState("");
  const openedPending = useRef<string>(undefined);
  const setExpanded = disclosure.setExpanded;
  useEffect(() => {
    if (
      !selected?.id ||
      !pendingSessionTitles[selected.id] ||
      openedPending.current === selected.id
    )
      return;
    openedPending.current = selected.id;
    if (selected.projectId) {
      setExpanded("projects", true);
      setExpanded(`project:${selected.projectId}`, true);
      setRevealedProject(selected.projectId);
    } else {
      setExpanded("recent", true);
    }
  }, [selected?.id, selected?.projectId, pendingSessionTitles, setExpanded]);
  const needle = query.trim().toLocaleLowerCase();
  const matchesTitle = (item: SessionSummary) =>
    !needle ||
    sessionDisplayTitle(item, "", labels, handoff.titles[item.id])
      .toLocaleLowerCase()
      .includes(needle);
  const pendingRow = (
    item: SessionSummary,
    nested = false,
    location = "recent",
  ) => (
    <SessionRow
      key={`pending:${item.id}`}
      item={item}
      nested={nested}
      showFolderIcon={false}
      pending
      pinned={false}
      onPin={pinSession}
      selected={selectedId === item.id && selectedLocation === location}
      status={activity[item.id]}
      title={sessionDisplayTitle(item, "", labels, handoff.titles[item.id])}
      onOpen={openAt(location)}
      onRename={renameSession}
      onArchive={archiveSession}
      onDelete={onDeleteSession ? deleteSession : undefined}
    />
  );
  const startCreating = () => setCreating(true);
  const createDialog = creating && (
    <CreateProjectDialog
      defaultCwd={defaultCwd}
      chooseDirectory={chooseDirectory}
      onCreate={async (name, cwd) => {
        const id = await onCreateProject(name, cwd);
        if (id) {
          disclosure.setExpanded("projects", true);
          disclosure.setExpanded(`project:${id}`, true);
          if (!sdkProjects) setRevealedProject(id);
        }
      }}
      onClose={() => setCreating(false)}
    />
  );
  const pinnedKeys = new Set(pins.map(pinTargetKey));
  if (sdkProjects) for (const { id, pinned } of namedProjects)
    if (pinned) pinnedKeys.add(`project:${id}`);
  const projectTarget = (project: SessionProject): PinTarget =>
    project.projectId
      ? { kind: "project", projectId: project.projectId }
      : { kind: "folder", cwd: project.cwd! };
  const renderProject = (project: SessionProject, pinnedCopy = false) => {
    const sdkProjectRow = sdkMode || (pinnedCopy && sdkProjects);
    const sdkItems = sdkMode
      ? sdkWork.filter(
          (item) => item.projectId === project.projectId && !item.pinned,
        )
      : [];
    if (
      needle &&
      !project.name.toLocaleLowerCase().includes(needle) &&
      !project.sessions.some(matchesTitle) &&
      !sdkItems.some((item) => item.name.toLowerCase().includes(needle))
    )
      return null;
    const key = project.projectId ?? project.cwd!;
    const location = `${pinnedCopy ? "pin-project" : "project"}:${key}`;
    const editingKey = `${pinnedCopy ? "pin" : "project"}:${key}`;
    const dragId = sdkProjects ? key : pinTargetKey(projectTarget(project));
    const disclosureKey =
      pinnedCopy && sdkProjects ? editingKey : `project:${key}`;
    const expanded = disclosure.expanded(disclosureKey, !paged);
    // 标题到会话的间距随列表一起收放，避免退场后的外边距折叠跳位。
    return (
      <div key={key} className="workspace-project min-w-0">
        <ProjectDragRow
          id={dragId}
          enabled={!pinnedCopy && !needle && renamingKey !== editingKey && projectMove.canMove(dragId)}
          onMove={projectMove.move}
        >
          <div
            className="workspace-project-row group flex w-full min-w-0 items-center gap-0.5 rounded-md pr-0.5 hover:bg-default-hover"
            style={{ marginBottom: 0 }}
          >
            {renamingKey === editingKey ? (
              <input
                className="my-0.5 ml-2 mr-2 min-w-0 flex-1 rounded-md border border-accent/40 bg-surface px-2 py-1 text-[14px] font-normal text-foreground outline-none focus-visible:border-focus"
                value={projectDraftName}
                autoFocus
                aria-label={t("sessionList.renameProjectAria")}
                onChange={(event) => setProjectDraftName(event.target.value)}
                onFocus={(event) => event.currentTarget.select()}
                onBlur={() => setRenamingKey(null)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    const name = projectDraftName.trim();
                    if (name) onRenameProject(project.projectId!, name);
                    setRenamingKey(null);
                  }
                  if (event.key === "Escape") setRenamingKey(null);
                }}
              />
            ) : (
              <button
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md border border-transparent bg-transparent px-2 py-1.5 text-left text-[14px] font-normal text-foreground shadow-none transition-colors duration-150 group-hover:text-foreground hover:border-transparent hover:bg-transparent hover:text-foreground hover:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:border-transparent active:bg-transparent active:text-foreground active:shadow-none enabled:cursor-pointer disabled:cursor-not-allowed!"
                onClick={() => {
                  if (sdkProjectRow || project.sessions.length)
                    disclosure.setExpanded(disclosureKey, !expanded);
                  else if (project.projectId)
                    onCreateInProject(project.projectId);
                  else onCreateIn(project.cwd!);
                }}
                aria-expanded={expanded}
                title={project.cwd ?? project.name}
              >
                {expanded && (sdkProjectRow || project.sessions.length > 0) ? (
                  <WorkspaceIcon name="folderOpen" />
                ) : (
                  <WorkspaceIcon name="folder" />
                )}
                <strong className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-normal">
                  {project.name}
                </strong>
              </button>
            )}
            {renamingKey !== editingKey && (
              <div className="workspace-project-actions">
                <ProjectMenu
                  project={project}
                  onChangeFolder={onChangeFolder}
                  pinned={pinnedCopy || pinnedKeys.has(pinTargetKey(projectTarget(project)))}
                  onPin={pinSession}
                  onReveal={onReveal}
                  onRename={() => {
                    setProjectDraftName(project.name);
                    setRenamingKey(editingKey);
                  }}
                  onRemove={(target) => {
                    const found = projects.find(
                      (item) => (item.projectId ?? item.cwd) === target,
                    );
                    setConfirmRemove({
                      key: target,
                      name: found?.name ?? project.name,
                      named: Boolean(found?.projectId ?? project.projectId),
                    });
                  }}
                />
                <button
                  type="button"
                  className={`${btnIcon} workspace-project-create enabled:cursor-pointer`}
                  title={t("sessionList.newSession")}
                  aria-label={t("sessionList.newSession")}
                  onClick={() =>
                    project.projectId
                      ? onCreateInProject(project.projectId)
                      : onCreateIn(project.cwd!)
                  }
                >
                  <CubeIcon name="plus" size={16} />
                </button>
              </div>
            )}
          </div>
        </ProjectDragRow>
        <SidebarGroupContent
          expanded={expanded && (sdkProjectRow || project.sessions.length > 0)}
          className={pinnedCopy ? "pt-2" : "pt-1"}
        >
          <SidebarLocalRows
            onVisibleKeys={(ids) => visibility.report(`local:${location}`, ids)}
            rows={((pinnedCopy && sdkProjects) || (paged && sdkMode)
              ? []
              : project.sessions
            )
              .filter(
                (item) =>
                  !needle ||
                  project.name.toLocaleLowerCase().includes(needle) ||
                  matchesTitle(item),
              )
              .map((item) => (
                <SessionRow
                  key={item.id}
                  item={item}
                  pending={sdkMode}
                  pinned={pinnedKeys.has(
                    pinTargetKey({ kind: "session", sessionId: item.id }),
                  )}
                  onPin={pinSession}
                  selected={
                    selectedId === item.id && selectedLocation === location
                  }
                  status={activity[item.id]}
                  title={sessionDisplayTitle(
                    item,
                    project.name,
                    labels,
                    pendingSessionTitles[item.id],
                  )}
                  onOpen={openAt(location)}
                  onRename={renameSession}
                  onArchive={archiveSession}
                  onDelete={onDeleteSession ? deleteSession : undefined}
                />
              ))}
          />
          {sdkRows(
            sdkItems,
            `project:${project.projectId}`,
            location,
            project.sessions.filter(matchesTitle),
          )}
        </SidebarGroupContent>
      </div>
    );
  };
  const renderPin = (target: PinTarget) => {
    if (target.kind === "session") {
      const item = sessions.find((item) => item.id === target.sessionId);
      if (!item || !matchesTitle(item)) return null;
      return (
        <SessionRow
          key={pinTargetKey(target)}
          item={item}
          nested={false}
          showFolderIcon={false}
          selected={selectedId === item.id && selectedLocation === "pin"}
          status={activity[item.id]}
          title={sessionDisplayTitle(
            item,
            "",
            labels,
            pendingSessionTitles[item.id],
          )}
          onOpen={openAt("pin")}
          onRename={renameSession}
          onArchive={archiveSession}
          onDelete={onDeleteSession ? deleteSession : undefined}
          pinned
          onPin={pinSession}
        />
      );
    }
    const project = projects.find((item) =>
      target.kind === "project"
        ? item.projectId === target.projectId
        : !item.projectId && item.cwd === target.cwd,
    );
    return project ? renderProject(project, true) : null;
  };
  const sdkPinnedList = paged?.snapshot?.lists.find(
    (list) => list.scope === "pin-project",
  );
  const visibleProjects = projects.filter(
    (project) => !pinnedKeys.has(pinTargetKey(projectTarget(project))),
  );
  const projectPage = useSidebarProjects(
    projectsExpanded,
    projects,
    visibleProjects,
    (project) => project.projectId ?? project.cwd ?? undefined,
  );
  const revealed = visibleProjects.find(
    (project) => project.projectId === revealedProject,
  );
  const pageProjects = projectPage.items;
  const renderedProjects =
    revealed && !pageProjects.includes(revealed)
      ? [revealed, ...pageProjects]
      : pageProjects;
  const entrances: SidebarSelection[] = [];
  const addSdk = (scope: string, items: typeof sdkWork, location = scope) => {
    const feeds = paged
      ? (paged.snapshot?.rows
          .filter((row) => row.scope === scope)
          .map((row) => row.feed) ?? [])
      : items;
    for (const feed of feeds)
      if (
        (!needle || feed.name.toLocaleLowerCase().includes(needle)) &&
        !paged?.unavailableFeeds.has(feed.id) &&
        (!paged || visibility.includes(location, `sdk:${feed.id}`, false))
      )
        entrances.push({ id: `sdk:${feed.id}`, location });
  };
  const addLocal = (
    items: SessionSummary[],
    location: string,
    projectName = "",
  ) => {
    const filtered = items.filter(
      (item) =>
        (needle && projectName.toLocaleLowerCase().includes(needle)) ||
        matchesTitle(item),
    );
    for (const [index, item] of filtered.entries())
      if (
        !location.includes("project:") ||
        visibility.includes(
          `local:${location}`,
          item.id,
          index < SIDEBAR_PAGE_SIZE,
        )
      )
        entrances.push({ id: `local:${item.id}`, location });
  };
  if (pinExpanded) {
    if (sdkMode)
      addSdk(
        "pin",
        sdkWork.filter((item) => item.pinned),
      );
    else
      addLocal(
        sessions.filter((item) =>
          pinnedKeys.has(pinTargetKey({ kind: "session", sessionId: item.id })),
        ),
        "pin",
      );
  }
  if (recentExpanded) {
    if (sdkMode)
      addSdk(
        "recent",
        sdkWork.filter((item) => !item.pinned),
      );
    addLocal(loose, "recent");
  }
  const addProject = (project: SessionProject, pinnedCopy = false) => {
    const key = project.projectId ?? project.cwd!;
    const location = `${pinnedCopy ? "pin-project" : "project"}:${key}`;
    const disclosureKey = `${pinnedCopy && sdkProjects ? "pin" : "project"}:${key}`;
    if (!disclosure.expanded(disclosureKey, !paged)) return;
    if (!(pinnedCopy && sdkProjects))
      addLocal(project.sessions, location, project.name);
    if (sdkMode)
      addSdk(
        `project:${project.projectId}`,
        sdkWork.filter(
          (item) => item.projectId === project.projectId && !item.pinned,
        ),
        location,
      );
  };
  if (projectsExpanded)
    renderedProjects.forEach((project) => addProject(project));
  if (pinExpanded) {
    if (sdkProjects) {
      for (const row of paged?.snapshot?.pinnedProjects ?? [])
        addProject(
          { projectId: row.id, name: row.name, cwd: null, sessions: [] },
          true,
        );
    } else {
      for (const project of projects)
        if (pinnedKeys.has(pinTargetKey(projectTarget(project))))
          addProject(project, true);
    }
  }
  const selectedFeed =
    sdkWork.find((item) => item.runtimeSessionId === selectedId) ??
    paged?.snapshot?.rows.find(
      ({ feed }) =>
        (paged.runtimeByFeed.get(feed.id) ?? feed.runtimeSessionId) ===
        selectedId,
    )?.feed;
  const selectedLocation = resolveSidebarSelection(
    selectedId
      ? selectedFeed
        ? `sdk:${selectedFeed.id}`
        : `local:${selectedId}`
      : undefined,
    entrances,
    selectionEntrance,
  );
  const pinnedSessions = sdkProjects
    ? []
    : pins
        .filter((pin) => pin.kind === "session")
        .map(renderPin)
        .filter(Boolean);
  const pinnedProjects = sdkProjects
    ? []
    : pins
        .filter((pin) => pin.kind !== "session")
        .map(renderPin)
        .filter(Boolean);
  return (
    <DirectoryPresentation snapshot={handoff.snapshot}>
      <section
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        aria-label={t("sessionList.sessionsProjectsAria")}
      >
        <WorkspaceRoutes
          onCreate={onCreate}
          onScheduled={onScheduled}
          scheduledCounts={scheduledCounts}
        >
          <button
            type="button"
            onClick={startCreating}
            className="enabled:cursor-pointer disabled:cursor-not-allowed!"
          >
            <WorkspaceIcon name="plus" />
            {t("sessionList.newProject")}
          </button>
        </WorkspaceRoutes>
        <div className="workspace-sections min-h-0 flex-1 overflow-y-auto">
          {(pinnedSessions.length > 0 ||
            pinnedProjects.length > 0 ||
            (sdkPinnedList !== undefined &&
              (sdkPinnedList.count !== 0 || sdkPinnedList.error)) ||
            (sdkMode &&
              (paged
                ? paged.snapshot?.lists.find((list) => list.scope === "pin")
                    ?.count !== 0
                : sdkWork.some((item) => item.pinned)))) && (
            <SidebarSection
              testId="pinned-section"
              title={t("sessionList.pinnedHeading")}
              expanded={pinExpanded}
              toggle={() => disclosure.setExpanded("pin", !pinExpanded)}
            >
              {sdkMode &&
                sdkRows(
                  sdkWork.filter((item) => item.pinned),
                  "pin",
                )}
              {pinnedSessions}
              {pinnedProjects}
              {sdkProjects && (
                <PinnedProjectRows
                  render={(row) => {
                    const local = projects.find(
                      (project) => project.projectId === row.id,
                    );
                    return renderProject(
                      {
                        projectId: row.id,
                        name: row.name,
                        cwd: local?.cwd ?? null,
                        sessions: sdkMode ? (local?.sessions ?? []) : [],
                      },
                      true,
                    );
                  }}
                />
              )}
            </SidebarSection>
          )}
          <SidebarSection
            testId="projects-section"
            collapsible={
              visibleProjects.length > 0 ||
              !!projectPage.more ||
              projectStatus !== ProjectLoadStatus.Ready ||
              (!!sdkConversations && sdkConversations.status !== "ready")
            }
            title={t("sessionList.projectsHeading")}
            expanded={projectsExpanded}
            toggle={() => {
              setRevealedProject(undefined);
              disclosure.setExpanded("projects", !projectsExpanded);
            }}
            actions={
              <button
                type="button"
                className="workspace-icon-button enabled:cursor-pointer disabled:cursor-not-allowed!"
                onClick={startCreating}
                title={t("sessionList.newProject")}
                aria-label={t("sessionList.newProject")}
              >
                <CubeIcon name="plus" size={16} />
              </button>
            }
          >
            {projectStatus !== ProjectLoadStatus.Ready && (
              <p
                className="workspace-empty-hint"
                role="status"
                data-testid="project-load-status"
              >
                {t(
                  projectStatus === ProjectLoadStatus.Loading
                    ? "sessionList.projectsLoading"
                    : "sessionList.projectsLoadFailed",
                )}
                {projectStatus === ProjectLoadStatus.Error && (
                  <button
                    type="button"
                    onClick={() => void onRefreshProjects().catch(() => {})}
                  >
                    {t("sessionList.retryProjects")}
                  </button>
                )}
              </p>
            )}
            <SdkConversationFeedback
              list={sdkConversations}
              retry={onRefreshProjects}
            />
            {renderedProjects.map((project) => renderProject(project))}
            {projectPage.more && (
              <SidebarMore align="section" {...projectPage.more} />
            )}
          </SidebarSection>
          {!recentKnownEmpty && (
            <SidebarSection
              testId="recent-sessions-section"
              title={t("sessionList.sessionsHeading")}
              fitViewport
              expanded={recentExpanded}
              toggle={() => disclosure.setExpanded("recent", !recentExpanded)}
              actions={
                <button
                  type="button"
                  className="workspace-icon-button"
                  onClick={onCreateRecent}
                  aria-label={t("sessionList.newSession")}
                >
                  <CubeIcon name="plus" size={16} />
                </button>
              }
            >
              {sdkMode ? (
                <>
                  {!paged &&
                    loose
                      .filter(matchesTitle)
                      .map((item) => (
                        <SessionRow
                          key={`pending:${item.id}`}
                          item={item}
                          nested={false}
                          showFolderIcon={false}
                          pending
                          pinned={false}
                          onPin={pinSession}
                          selected={
                            selectedId === item.id &&
                            selectedLocation === "recent"
                          }
                          status={activity[item.id]}
                          title={sessionDisplayTitle(
                            item,
                            "",
                            labels,
                            pendingSessionTitles[item.id],
                          )}
                          onOpen={openAt("recent")}
                          onRename={renameSession}
                          onArchive={archiveSession}
                          onDelete={onDeleteSession ? deleteSession : undefined}
                        />
                      ))}
                  {sdkRows(
                    sdkWork.filter((item) => !item.pinned),
                    "recent",
                    "recent",
                    loose.filter(matchesTitle),
                  )}
                </>
              ) : loose.length ? (
                loose
                  .filter(matchesTitle)
                  .map((item) => (
                    <SessionRow
                      key={item.id}
                      item={item}
                      nested={false}
                      showFolderIcon={false}
                      pinned={pinnedKeys.has(
                        pinTargetKey({ kind: "session", sessionId: item.id }),
                      )}
                      onPin={pinSession}
                      selected={
                        selectedId === item.id && selectedLocation === "recent"
                      }
                      status={activity[item.id]}
                      title={sessionDisplayTitle(
                        item,
                        "",
                        labels,
                        pendingSessionTitles[item.id],
                      )}
                      onOpen={openAt("recent")}
                      onRename={renameSession}
                      onArchive={archiveSession}
                      onDelete={onDeleteSession ? deleteSession : undefined}
                    />
                  ))
              ) : null}
            </SidebarSection>
          )}
        </div>
        {confirmRemove && (
          <RemoveProjectDialog
            target={confirmRemove}
            onClose={() => setConfirmRemove(null)}
            onRemoveProject={onRemoveProject}
            onRemove={onRemove}
          />
        )}
        {createDialog}
      </section>
    </DirectoryPresentation>
  );
}
