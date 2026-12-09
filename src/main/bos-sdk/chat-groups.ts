import { randomUUID } from "node:crypto";
import { chatGroupSchema, type ChatGroup } from "../../shared/chat";
import type { WorkspaceCommand } from "../../shared/workspace";
import type { DesktopState } from "../omp/desktop-state";
import type { OmpSessionRecord } from "../omp/session-index";
import type { SdkProjects, SdkProject } from "./projects";
import type { SdkConversations } from "./conversations";
import type { SdkFeed } from "./feeds";
import { sdkProjectRow, synchronizeChatGroups } from "./project-sync";

type Options = {
  projects?: SdkProjects;
  conversations?: SdkConversations;
  readState(): Promise<DesktopState>;
  updateState(update: (state: DesktopState) => DesktopState): Promise<void>;
  record(id: string): Promise<OmpSessionRecord | undefined>;
};
type GroupCommand = Extract<
  WorkspaceCommand,
  {
    action:
      | "createChatGroup"
      | "renameChatGroup"
      | "deleteChatGroup"
      | "moveChatGroup"
      | "setChatGroup"
      | "setChatGroupPinned";
  }
>;

export function chatGroupForRecord(
  state: DesktopState,
  record: OmpSessionRecord,
  feed?: SdkFeed,
): ChatGroup | undefined {
  const local = state.chatGroups.find(
    (g) => g.id === state.chatGroupBySession[record.sessionId],
  );
  // Legacy local groups remain usable until explicitly backed by a Project.
  if (local && !local.sdkProjectId) return local;
  return feed
    ? state.chatGroups.find((g) => g.sdkProjectId === feed.project_id)
    : local;
}

function findGroup(state: DesktopState, id: string): ChatGroup {
  const group = state.chatGroups.find((g) => g.id === id);
  if (!group) throw new Error("Chat group was not found");
  return group;
}

async function createProject(
  group: ChatGroup,
  options: Options,
  name = group.name,
): Promise<ChatGroup> {
  if (!options.projects || group.sdkProjectId) return group;
  const state = await options.readState();
  const project = await options.projects.createAtTop(name, 1);
  const linked = { ...group, name: project.name, sdkProjectId: project.id, pinned: project.pin === 1 };
  await options.updateState((state) => ({
    ...state,
    chatGroups: state.chatGroups.some((g) => g.id === group.id)
      ? state.chatGroups.map((g) => (g.id === group.id ? linked : g))
      : [linked, ...state.chatGroups],
    namedProjects: [
      sdkProjectRow(project),
      ...state.namedProjects.filter((p) => p.id !== project.id),
    ],
  }));
  // Existing local members must follow the newly linked group. Persist the
  // Project ID first so a later Feed failure cannot create duplicate Projects.
  if (options.conversations)
    for (const [sessionId, groupId] of Object.entries(
      state.chatGroupBySession,
    )) {
      if (groupId !== group.id) continue;
      const record = await options.record(sessionId);
      if (record?.kind === "chat" && record.sdkConversation)
        await options.conversations.setProject(
          record.sdkConversation.feedId,
          project.id,
        );
    }
  return linked;
}

/** Promote an existing local group only when used; never correlate by name. */
export async function ensureSdkChatGroup(
  id: string,
  options: Options,
): Promise<ChatGroup> {
  return createProject(findGroup(await options.readState(), id), options);
}

export async function mutateChatGroup(
  command: GroupCommand,
  options: Options,
): Promise<void> {
  const state = await options.readState();
  if (command.action === "createChatGroup") {
    const group = chatGroupSchema.parse({
      id: randomUUID(),
      name: command.name,
      createdAt: new Date().toISOString(),
    });
    if (options.projects) await createProject(group, options);
    else
      await options.updateState((state) => ({
        ...state,
        chatGroups: [group, ...state.chatGroups],
      }));
    return;
  }
  if (command.action === "setChatGroup") {
    const record = await options.record(command.sessionId);
    if (!record || record.kind !== "chat")
      throw new Error("Only Chat conversations can enter a chat group");
    const group = command.groupId
      ? await ensureSdkChatGroup(command.groupId, options)
      : undefined;
    if (record.sdkConversation && options.conversations)
      await options.conversations.setProject(
        record.sdkConversation.feedId,
        group?.sdkProjectId ?? "0",
      );
    await options.updateState((state) => {
      const chatGroupBySession = { ...state.chatGroupBySession };
      if (group) chatGroupBySession[record.sessionId] = group.id;
      else delete chatGroupBySession[record.sessionId];
      return { ...state, chatGroupBySession };
    });
    return;
  }
  const group = findGroup(state, command.groupId);
  if (command.action === "setChatGroupPinned") {
    if (!options.projects || !group.sdkProjectId)
      throw new Error("SDK Chat Project is unavailable");
    const project = await options.projects.update(group.sdkProjectId, { pin: command.pinned ? 1 : 0 });
    if (project.chat_work !== 1) throw new Error("SDK Chat Project type mismatch");
    await options.updateState((state) => ({
      ...state,
      chatGroups: state.chatGroups.map((row) =>
        row.id === group.id ? { ...row, pinned: project.pin === 1 } : row),
      namedProjects: state.namedProjects.map((row) =>
        row.id === project.id ? sdkProjectRow(project, row) : row),
    }));
    options.conversations?.directory.invalidatePinnedProjects();
  } else if (command.action === "renameChatGroup") {
    const linked = options.projects
      ? await createProject(group, options, command.name)
      : group;
    const project =
      linked.sdkProjectId && options.projects
        ? await options.projects.rename(linked.sdkProjectId, command.name)
        : undefined;
    if (project && project.chat_work !== 1)
      throw new Error("SDK Chat Project type mismatch");
    await options.updateState((state) => ({
      ...state,
      chatGroups: state.chatGroups.map((g) =>
        g.id === group.id ? { ...g, name: project?.name ?? command.name } : g,
      ),
      namedProjects: project
        ? state.namedProjects.map((p) =>
            p.id === project.id ? sdkProjectRow(project, p) : p,
          )
        : state.namedProjects,
    }));
  } else if (command.action === "deleteChatGroup") {
    if (group.sdkProjectId && options.projects)
      await options.projects.remove(group.sdkProjectId);
    await options.updateState((state) => ({
      ...state,
      chatGroups: state.chatGroups.filter((g) => g.id !== group.id),
      namedProjects: state.namedProjects.filter(
        (p) => p.id !== group.sdkProjectId,
      ),
      chatGroupBySession: Object.fromEntries(
        Object.entries(state.chatGroupBySession).filter(
          ([, id]) => id !== group.id,
        ),
      ),
    }));
  } else {
    findGroup(state, command.targetId);
    if (group.id === command.targetId) return;
    const groups = state.chatGroups.filter((g) => g.id !== group.id);
    groups.splice(
      groups.findIndex((g) => g.id === command.targetId) +
        (command.position === "after" ? 1 : 0),
      0,
      group,
    );
    const updated: SdkProject[] = [];
    try {
      if (options.projects)
        for (const [index, row] of groups.entries()) {
          if (row.sdkProjectId)
            updated.push(
              await options.projects.update(row.sdkProjectId, { sortOrder: groups.length - index }),
            );
        }
    } catch (error) {
      // Earlier updates may already be accepted; reconcile instead of claiming rollback.
      if (options.projects) {
        const { projects } = await options.projects.list();
        await options.updateState((state) => ({
          ...state,
          ...synchronizeChatGroups(state, projects),
          namedProjects: projects.map((p) =>
            sdkProjectRow(
              p,
              state.namedProjects.find((row) => row.id === p.id),
            ),
          ),
        }));
      }
      throw error;
    }
    await options.updateState((state) => ({
      ...state,
      chatGroups: groups,
      namedProjects: state.namedProjects.map((p) => {
        const project = updated.find((row) => row.id === p.id);
        return project ? sdkProjectRow(project, p) : p;
      }),
    }));
  }
}
