import { WorkspaceRoutes } from "../layout/WorkspaceRoutes";
import { ChatGroupActions } from "./ChatGroupActions";
import {
  SidebarLocalRows,
  SidebarMore,
  SidebarSection,
} from "./SidebarSection";
import { useSidebarDisclosure } from "./sidebar-disclosure";
import { PinnedProjectRows } from "../workspace-directory/PinnedProjectRows";
import type { ChatGroup } from "../../shared/chat";
import { useSidebarProjects } from "../workspace-directory/use-sidebar-projects";
import {
  DirectoryPresentation,
  usePagedDirectory,
} from "../workspace-directory/PagedDirectory";
import { SdkScopeRows } from "../workspace-directory/PagedFeedRows";
import { useSessionHandoff } from "../workspace-directory/use-session-handoff";
import type { SdkConversationItem } from "../../shared/sdk-conversations";
import { useSessionDisplayLabels } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import type { DesktopController } from "../useDesktop";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { chatDirectory } from "../chat/chat-state";
import { ProjectSource } from "../../shared/enums/main";
import { SdkConversationFeedback } from "./SdkConversationRows";
import {
  sessionDisplayTitle,
  type SessionSummary,
} from "../../shared/workspace";
import { ChatEditDialog, type ChatEditTarget } from "./ChatEditDialog";
import { ChatMoveGroupDialog } from "./ChatMoveGroupDialog";
import { ChatDeleteDialog, type ChatDeleteTarget } from "./ChatDeleteDialog";
import { ChatSidebarGroup } from "./ChatSidebarGroup";
import { ChatSessionRow } from "./ChatSessionRow";
export function ChatSessionList({
  desktop,
  query,
  pendingSessionTitles,
  onOpen,
  onOpenSdkFeed,
  onNewChat,
}: {
  desktop: DesktopController;
  query: string;
  pendingSessionTitles: Record<string, string>;
  onOpen: (id: string) => void;
  onOpenSdkFeed: (feedId: string) => void;
  onNewChat: (groupId?: string) => void;
}) {
  const { t } = useTranslation();
  const paged = usePagedDirectory();
  const disclosure = useSidebarDisclosure("chat");
  const setExpanded = disclosure.setExpanded;
  const groupsExpanded = disclosure.expanded("groups");
  const [revealedGroup, setRevealedGroup] = useState<string>();
  const current = desktop.workspace.current?.summary;
  const pendingId =
    current?.kind === "chat" && pendingSessionTitles[current.id]
      ? current.id
      : undefined;
  const pendingGroup = current?.chatGroupId;
  const groups = desktop.workspace.chatGroups;
  const pinnedGroups = paged?.snapshot?.lists.find(
    (list) => list.scope === "pin-project",
  );
  const pinnedGroupIds = new Set(
    (paged?.snapshot?.pinnedProjects ?? []).map((row) => row.id),
  );
  const isPinnedGroup = (group: ChatGroup) =>
    Boolean(
      paged &&
        (group.pinned ||
          (group.sdkProjectId && pinnedGroupIds.has(group.sdkProjectId))),
    );
  const pendingGroupPinned = Boolean(
    pendingGroup &&
      groups.some((group) => group.id === pendingGroup && isPinnedGroup(group)),
  );
  const openedPending = useRef<string>(undefined);
  useEffect(() => {
    if (!pendingId || openedPending.current === pendingId) return;
    openedPending.current = pendingId;
    if (pendingGroup) {
      if (pendingGroupPinned) {
        setExpanded("pin", true);
        setExpanded(`pin-group:${pendingGroup}`, true);
      } else {
        setExpanded("groups", true);
        setExpanded(`group:${pendingGroup}`, true);
        setRevealedGroup(pendingGroup);
      }
    } else {
      setExpanded("today", true);
    }
  }, [pendingId, pendingGroup, pendingGroupPinned, setExpanded]);
  const labels = useSessionDisplayLabels();
  const projectSource = useStore(desktop.projectStore, (state) => state.source);
  const sdkConversations = useStore(
    desktop.projectStore,
    (state) => state.sdkConversations,
  );
  const sdkMode = projectSource === ProjectSource.Sdk;
  const handoff = useSessionHandoff(
    desktop.workspace,
    pendingSessionTitles,
    disclosure.expanded,
  );
  const directory = chatDirectory(
    paged
      ? desktop.workspace.sessions.filter((s) => handoff.titles[s.id])
      : desktop.workspace.sessions,
    sdkMode ? (paged ? [] : (sdkConversations?.items ?? [])) : undefined,
    handoff.titles,
  );
  const title = (s: SessionSummary) =>
    directory.feeds.get(s.id)?.name ||
    sessionDisplayTitle(s, "", labels, handoff.titles[s.id]);
  const [editing, setEditing] = useState<ChatEditTarget | null>(null);
  const [moving, setMoving] = useState<SessionSummary | null>(null);
  const [deleting, setDeleting] = useState<ChatDeleteTarget | null>(null);
  const [groupReveal, setGroupReveal] = useState<{
    groupId: string;
    request: number;
  } | null>(null);
  const groupRevealSequence = useRef(0);
  const openRecentSession = (session: SessionSummary) => {
    if (session.chatGroupId) {
      groupRevealSequence.current += 1;
      setGroupReveal({
        groupId: session.chatGroupId,
        request: groupRevealSequence.current,
      });
    }
    const feed = directory.feeds.get(session.id);
    if (feed) onOpenSdkFeed(feed.id);
    else onOpen(session.id);
  };
  const startCreatingGroup = () => {
    setEditing({ kind: "create", name: "" });
  };
  const recent = directory.recent.filter((s) =>
    title(s).toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  const pinned = (s: SessionSummary) =>
    directory.feeds.get(s.id)?.pinned ??
    desktop.workspace.pins.some(
      (p) => p.kind === "session" && p.sessionId === s.id,
    );
  const visibleGroups = groups.filter((group) => !isPinnedGroup(group));
  const groupPage = useSidebarProjects(
    groupsExpanded,
    groups,
    visibleGroups,
    (group) => group.sdkProjectId,
  );
  const revealed = visibleGroups.find((group) => group.id === revealedGroup);
  const extraGroups = paged
    ? visibleGroups.filter((group) => !group.sdkProjectId)
    : [];
  const pageGroups = [...groupPage.items, ...extraGroups];
  const renderedGroups =
    revealed && !pageGroups.includes(revealed)
      ? [revealed, ...pageGroups]
      : pageGroups;
  const dates = handoff.dates(recent);
  const unopened = directory.unopened.filter((item) =>
    item.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  const ungrouped = unopened.filter(
    (item) =>
      !desktop.workspace.chatGroups.some(
        (g) => g.sdkProjectId === item.projectId,
      ),
  );
  const selected = (s: SessionSummary) =>
    !desktop.chatDraft && desktop.workspace.current?.summary.id === s.id;
  const row = (session: SessionSummary, slot: string) => (
    <ChatSessionRow
      key={`${slot}:${session.id}`}
      session={session}
      title={title(session)}
      selected={selected(session)}
      pinned={pinned(session)}
      feedId={directory.feeds.get(session.id)?.id}
      desktop={desktop}
      status={directory.feeds.get(session.id)?.displayStatus}
      unread={directory.feeds.get(session.id)?.unread}
      onOpen={openRecentSession}
      onEdit={setEditing}
      onDelete={setDeleting}
      onMove={setMoving}
    />
  );
  const sdkRows = (
    items: readonly SdkConversationItem[],
    scope?: string,
    temporary?: readonly SessionSummary[],
  ) => (
    <SdkScopeRows
      scope={scope}
      pageSessions={!!scope && scope !== "pin"}
      temporaryRows={temporary?.map((s) => ({
        id: s.id,
        content: row(s, scope!),
      }))}
      temporaryScopes={handoff.scopes}
      takeOver={handoff.takeOver}
      items={items}
      contextMenu
      onDelete={(item) =>
        setDeleting({ kind: "sdk", id: item.id, name: item.name })
      }
      selectedId={
        desktop.chatDraft ? undefined : desktop.workspace.current?.summary.id
      }
      activity={{}}
      onOpen={onOpenSdkFeed}
      onChange={async (feedId, change) => {
        if (
          !(await desktop.workspaceAction({
            action: "updateSdkFeed",
            feedId,
            change,
          }))
        )
          throw new Error("SDK Feed update failed");
      }}
    />
  );
  const renderGroup = (g: ChatGroup, pinnedCopy = false) => {
    const key = `${pinnedCopy ? "pin-group" : "group"}:${g.id}`;
    return (
      <ChatSidebarGroup
        key={key}
        group={g}
        expanded={disclosure.expanded(key, !paged)}
        setExpanded={(open) => setExpanded(key, open)}
        selectedSessionId={
          paged
            ? undefined
            : recent.find(
                (session) => session.chatGroupId === g.id && selected(session),
              )?.id
        }
        revealRequest={
          groupReveal?.groupId === g.id
            ? groupReveal.request
            : undefined
        }
        rows={[
          <SidebarLocalRows
            key="local"
            rows={
              paged && g.sdkProjectId
                ? []
                : recent
                    .filter((s) => s.chatGroupId === g.id)
                    .map((s) => row(s, g.id))
            }
          />,
          <div key="sdk">
            {sdkRows(
              unopened.filter((item) => item.projectId === g.sdkProjectId),
              g.sdkProjectId ? `project:${g.sdkProjectId}` : undefined,
              paged && g.sdkProjectId
                ? recent.filter((s) => s.chatGroupId === g.id)
                : undefined,
            )}
          </div>,
        ]}
        onMove={
          sdkMode
            ? undefined
            : (groupId, position) => {
                if (groupId === g.id) return;
                void desktop.workspaceAction({
                  action: "moveChatGroup",
                  groupId,
                  targetId: g.id,
                  position,
                });
              }
        }
        onStep={
          sdkMode
            ? undefined
            : (direction) => {
                const target =
                  groups[
                    groups.findIndex((item) => item.id === g.id) +
                      (direction === "up" ? -1 : 1)
                  ];
                if (target)
                  void desktop.workspaceAction({
                    action: "moveChatGroup",
                    groupId: g.id,
                    targetId: target.id,
                    position: direction === "up" ? "before" : "after",
                  });
              }
        }
        menu={
          <ChatGroupActions
            pinned={pinnedCopy || g.pinned}
            onRename={() =>
              setEditing({ kind: "group", id: g.id, name: g.name })
            }
            onPin={
              g.sdkProjectId
                ? () =>
                    void desktop.workspaceAction({
                      action: "setChatGroupPinned",
                      groupId: g.id,
                      pinned: !pinnedCopy && !g.pinned,
                    })
                : undefined
            }
            onDelete={() =>
              setDeleting({ kind: "group", id: g.id, name: g.name })
            }
            onCreate={() => onNewChat(g.id)}
          />
        }
      />
    );
  };
  return (
    <DirectoryPresentation snapshot={handoff.snapshot}>
      <section
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        aria-label={t("chatMode.recents")}
      >
        <WorkspaceRoutes mode="chat" onCreate={() => onNewChat()}>
          {desktop.workspace.chatGroups.length === 0 && (
            <button
              type="button"
              onClick={startCreatingGroup}
              data-testid="add-chat-group"
              className="enabled:cursor-pointer disabled:cursor-not-allowed!"
            >
              <WorkspaceIcon name="plus" chat />
              {t("chatMode.addGroup")}
            </button>
          )}
        </WorkspaceRoutes>
        <div
          className="workspace-sections min-h-0 flex-1 overflow-y-auto"
          data-testid="chat-recents"
        >
          {(recent.some(pinned) ||
            unopened.some((item) => item.pinned) ||
            (pinnedGroups &&
              (pinnedGroups.count !== 0 || pinnedGroups.error)) ||
            (paged &&
              paged.snapshot?.lists.find((list) => list.scope === "pin")
                ?.count !== 0)) && (
            <SidebarSection
              testId="chat-pinned-section"
              title={t("sessionList.pinnedHeading")}
              expanded={disclosure.expanded("pin")}
              toggle={() => setExpanded("pin", !disclosure.expanded("pin"))}
            >
              {recent.filter(pinned).map((s) => row(s, "pinned"))}
              {sdkRows(
                unopened.filter((item) => item.pinned),
                "pin",
              )}
              {paged && (
                <PinnedProjectRows
                  render={(row) => {
                    const group = groups.find(
                      (item) => item.sdkProjectId === row.id,
                    );
                    return (
                      group && renderGroup({ ...group, name: row.name }, true)
                    );
                  }}
                />
              )}
            </SidebarSection>
          )}
          {(groups.length > 0 || groupPage.more) && (
            <SidebarSection
              title={t("chatMode.groups")}
              collapsible={visibleGroups.length > 0 || !!groupPage.more}
              expanded={groupsExpanded}
              toggle={() => {
                setRevealedGroup(undefined);
                setExpanded("groups", !groupsExpanded);
              }}
              actions={
                <button
                  type="button"
                  className="workspace-icon-button enabled:cursor-pointer disabled:cursor-not-allowed!"
                  onClick={startCreatingGroup}
                  data-testid="add-chat-group"
                  title={t("chatMode.addGroup")}
                  aria-label={t("chatMode.addGroup")}
                >
                  <CubeIcon name="plus" size={16} />
                </button>
              }
            >
              <div data-chat-groups-list>
                {renderedGroups.map((group) => renderGroup(group))}
              </div>
              {groupPage.more && (
                <SidebarMore align="section" {...groupPage.more} />
              )}
            </SidebarSection>
          )}
          {(
            [
              ["today", dates.today],
              ["earlier", dates.earlier],
            ] as const
          ).map(
            ([label, sessions]) =>
              (sessions.length > 0 ||
                (paged &&
                  handoff.snapshot?.lists.find((list) => list.scope === label)
                    ?.count !== 0)) && (
                <SidebarSection
                  key={label}
                  title={t(`chatMode.${label}`)}
                  fitViewport
                  expanded={disclosure.expanded(label)}
                  toggle={() => setExpanded(label, !disclosure.expanded(label))}
                >
                  {paged ? (
                    sdkRows([], label, sessions)
                  ) : (
                    <SidebarLocalRows
                      rows={sessions.map((s) => row(s, label))}
                    />
                  )}
                </SidebarSection>
              ),
          )}
          {sdkMode && (
            <>
              {ungrouped.length > 0 && <section>{sdkRows(ungrouped)}</section>}
              <SdkConversationFeedback
                list={sdkConversations}
                retry={async () => {
                  await desktop.workspaceAction({ action: "refreshProjects" });
                }}
              />
            </>
          )}
        </div>
        {deleting && (
          <ChatDeleteDialog
            target={deleting}
            execute={desktop.workspaceAction}
            onClose={() => setDeleting(null)}
          />
        )}
        {editing && (
          <ChatEditDialog
            target={editing}
            execute={async (command) => {
              const result = await desktop.workspaceAction(command);
              if (result && command.action === "createChatGroup") {
                const group = result.chatGroups?.find(
                  (candidate) =>
                    !groups.some((previous) => previous.id === candidate.id),
                );
                if (group) {
                  setExpanded("groups", true);
                  setExpanded(`group:${group.id}`, true);
                  setRevealedGroup(group.id);
                }
              }
              return result;
            }}
            onClose={() => setEditing(null)}
          />
        )}
        {moving && (
          <ChatMoveGroupDialog
            session={moving}
            groups={groups}
            execute={desktop.workspaceAction}
            onClose={() => setMoving(null)}
          />
        )}
      </section>
    </DirectoryPresentation>
  );
}
