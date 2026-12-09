import { chatGroupSchema, type ChatGroup } from "../../shared/chat";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import {
  captureDiagnosticErrorChain,
  classifyDiagnosticFailure,
} from "../../shared/diagnostics-failure";
import { parseUserFacingError } from "../../shared/user-error";
import { isPrivateDataDirectory } from "../omp/workspace-path-policy";
import { ProjectLoadStatus } from "../../shared/enums/main";
import type { DesktopState } from "../omp/desktop-state";
import type { SdkProject } from "./projects";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";

import { SdkCallbackType } from "../../shared/enums/sdk";
import type { BosSdk } from "./service";

/** Status changes resample Project facts; only Project-changing pushes request Feed lists. */
export function subscribeSdkProjectRefreshes(
  sdk: Pick<BosSdk, "pushes">,
  synchronize: (refreshFeeds: boolean, restoreUiMode: boolean) => Promise<void>,
  stopped: () => boolean,
): () => void {
  let pending: Promise<void> | undefined;
  let dirty = false;
  let refreshFeeds = false;
  let restoreUiMode = false;
  return sdk.pushes.subscribe(
    [
      SdkCallbackType.RefreshProjects,
      SdkCallbackType.UserLoginSuccess,
      SdkCallbackType.ImDataSyncStatus,
      SdkCallbackType.SessionExpired,
      SdkCallbackType.PcUnbound,
    ],
    (event) => {
      dirty = true;
      if (
        [SdkCallbackType.UserLoginSuccess, SdkCallbackType.PcUnbound].some(
          (type) => type === event.type,
        )
      )
        restoreUiMode = true;
      if (event.type !== SdkCallbackType.ImDataSyncStatus) refreshFeeds = true;
      if (pending) return;
      pending = (async () => {
        while (dirty && !stopped()) {
          dirty = false;
          const readFeeds = refreshFeeds;
          const restoreMode = restoreUiMode;
          refreshFeeds = false;
          restoreUiMode = false;
          await synchronize(readFeeds, restoreMode).catch(() => {});
        }
      })().finally(() => {
        pending = undefined;
      });
    },
  );
}

export async function synchronizeSdkProjectFacts(options: {
  list(): Promise<{ projects: readonly SdkProject[] }>;
  feeds(ids: readonly string[]): Promise<void>;
  updateState(update: (state: DesktopState) => DesktopState): Promise<void>;
  row(
    project: SdkProject,
    previous?: DesktopState["namedProjects"][number],
  ): DesktopState["namedProjects"][number];
  diagnostics?: Pick<HostDiagnosticsAdapter, "recordFailure">;
  changed(): void;
}): Promise<void> {
  const operationId = options.diagnostics ? randomUUID() : undefined;
  try {
    const { projects } = await options.list();
    // Feed failures have their own projection; they cannot invalidate valid Project facts.
    await options.feeds(projects.map((project) => project.id)).catch(() => {});
    await options.updateState((state) => {
      // SDK membership is authoritative; Main retains explicit local bindings.
      const namedProjects = projects.map((project) => {
        const previous = state.namedProjects.find(
          (row) => row.id === project.id,
        );
        return options.row(project, previous);
      });
      const ids = new Set(namedProjects.map((row) => row.id));
      return {
        ...state,
        namedProjects,
        ...synchronizeChatGroups(state, projects),
        projectStatus: ProjectLoadStatus.Ready,
        // Session membership is deliberately not rewritten here. A project that
        // is only temporarily absent (empty list while loading, an offline
        // account, a failed refresh) used to null `projectId` and set
        // `unbound: true`, which was one-way: the session fell out of its
        // project and no later refresh could put it back. Keeping the id leaves
        // the session in Recent until the project reappears, then it regroups.
        preferences: {
          ...state.preferences,
          defaultProject:
            state.preferences.defaultProject.kind === "named" &&
            ids.has(state.preferences.defaultProject.projectId)
              ? state.preferences.defaultProject
              : { kind: "recent" as const },
        },
      };
    });
  } catch (error) {
    if (operationId) {
      try {
        const errorChain = captureDiagnosticErrorChain(error);
        options.diagnostics?.recordFailure(
          { hostOperationId: operationId },
          {
            operationId,
            boundary: "sdk_projects",
            outcome: "failed",
            ...classifyDiagnosticFailure(error),
            ...(errorChain.length > 0 ? { errorChain } : {}),
          },
        );
      } catch {
        /* Diagnostic observers cannot replace the project failure. */
      }
    }
    await options.updateState((state) => ({
      ...state,
      projectStatus: ProjectLoadStatus.Error,
    }));
    throw error;
  } finally {
    options.changed();
  }
}

export function sdkProjectRow(
  project: SdkProject,
  previous?: DesktopState["namedProjects"][number],
  restoredFolders?: readonly string[],
) {
  return {
    id: project.id,
    name: project.name,
    cwd: previous ? previous.cwd : (restoredFolders?.[0] ?? null),
    sourceFolders: previous ? previous.sourceFolders : restoredFolders?.slice(),
    createdAt:
      previous?.createdAt ??
      (project.created_at && Number.isFinite(Date.parse(project.created_at))
        ? new Date(project.created_at).toISOString()
        : new Date().toISOString()),
    sdkManaged: true,
    pinned: project.pin === 1,
    sortOrder: project.sort_order,
    chatWork: project.chat_work,
  };
}

export function sdkChatGroup(
  project: SdkProject,
  previous?: ChatGroup,
): ChatGroup {
  return chatGroupSchema.parse({
    id: previous?.id ?? randomUUID(),
    sdkProjectId: project.id,
    name: project.name,
    createdAt: previous?.createdAt ?? sdkProjectRow(project).createdAt,
    pinned: project.pin === 1,
  });
}

/** SDK IDs own shared membership; UUIDs keep existing UI and drafts stable. */
export function synchronizeChatGroups(
  state: DesktopState,
  projects: readonly SdkProject[],
) {
  const sdkGroups = projects
    .filter((p) => p.chat_work === 1)
    .map((project) =>
      sdkChatGroup(
        project,
        state.chatGroups.find((g) => g.sdkProjectId === project.id),
      ),
    );
  // Keep legacy local slots stable while SDK ordering owns the linked slots.
  const remaining = [...sdkGroups];
  const chatGroups = state.chatGroups.flatMap((group) => {
    if (!group.sdkProjectId) return [group];
    if (!sdkGroups.some((row) => row.sdkProjectId === group.sdkProjectId))
      return [];
    const next = remaining.shift();
    return next ? [next] : [];
  });
  chatGroups.push(...remaining);
  const ids = new Set(chatGroups.map((g) => g.id));
  return {
    chatGroups,
    chatGroupBySession: Object.fromEntries(
      Object.entries(state.chatGroupBySession).filter(([, id]) => ids.has(id)),
    ),
  };
}

/** Keep directory reconciliation and restored execution folders in one metadata transaction. */
export async function synchronizeSdkWorkspace(options: {
  projects: import("./projects").SdkProjects;
  conversations?: import("./conversations").SdkConversations;
  refreshFeeds: boolean;
  restoreMode: boolean;
  read(): Promise<DesktopState>;
  update(update: (state: DesktopState) => DesktopState): Promise<void>;
  requireDirectory(path: string): Promise<string>;
  privateRoot: string;
  diagnostics?: Pick<HostDiagnosticsAdapter, "recordFailure">;
  changed(): void;
}): Promise<void> {
  const restoredFolders = new Map<string, readonly string[]>();
  await synchronizeSdkProjectFacts({
    list: async () => {
      if (options.restoreMode) await options.projects.selectUiMode();
      const result = await options.projects.list();
      const state = await options.read();
      for (const project of result.projects) {
        // Only device-scoped Work rows without a local binding can restore.
        // Existing sessions/worktrees and explicit local unbinding stay put.
        if (
          project.chat_work !== 2 ||
          state.namedProjects.some((row) => row.id === project.id)
        )
          continue;
        const folders = await Promise.all(
          (project.folder_list ?? []).map(async (path) => {
            if (!isAbsolute(path))
              throw new Error(
                "SDK Project folder must be an absolute local path",
              );
            try {
              if (isPrivateDataDirectory(options.privateRoot, path))
                throw new Error(
                  "SDK Project folder cannot be an application data directory",
                );
              return await options.requireDirectory(path);
            } catch (error) {
              // Preserve a missing binding for the existing recovery workflow.
              if (parseUserFacingError(error)?.code === "workspace_missing")
                return path;
              throw error;
            }
          }),
        );
        if (project.folder_list !== undefined)
          restoredFolders.set(project.id, [...new Set(folders)]);
      }
      return result;
    },
    feeds: (ids) =>
      options.refreshFeeds
        ? (options.conversations?.refresh(ids, true) ?? Promise.resolve())
        : Promise.resolve(options.conversations?.reconcileProjects(ids)),
    updateState: options.update,
    row: (project, previous) =>
      sdkProjectRow(project, previous, restoredFolders.get(project.id)),
    diagnostics: options.diagnostics,
    changed: options.changed,
  });
  await options.conversations?.restoreChatWorkspaces(
    (await options.read()).namedProjects,
  );
}

export async function selectSdkDirectoryProjects(
  projects: import("./projects").SdkProjects | undefined,
  read: () => Promise<DesktopState>,
  mode: 1 | 2,
): Promise<readonly string[]> {
  await projects?.selectUiMode(mode);
  return (await read()).namedProjects
    .filter((project) => project.sdkManaged && (project.chatWork ?? 2) === mode)
    .map((project) => project.id);
}


export async function syncSdkProjectFolders(
  sdk: import("./projects").SdkProjects | undefined,
  read: () => Promise<DesktopState>,
  command: import("../omp/project-folders").FolderOptions["command"],
  previousName?: string,
) {
  if (!sdk) return;
  const projects = (await read()).namedProjects;
  const project = projects.find((item) => item.sdkManaged &&
    (command.action === "replaceProjectFolder" ? item.cwd === command.cwd : item.id === command.projectId));
  if (!project) return;
  const name = command.action === "editProjectSources" && project.name !== previousName
    ? project.name : undefined;
  // Older SDK builds can keep folder bindings local, but depend on the SDK for project names.
  if (!sdk.supportsUpdate()) {
    if (name !== undefined) throw new Error("当前 SDK 不支持修改项目名称。");
    return;
  }
  const folders = project.cwd
    ? [project.cwd, ...(project.sourceFolders ?? []).filter((path) => path !== project.cwd)]
    : [];
  await sdk.update(project.id, {
    folders,
    ...(name === undefined ? {} : { name }),
  });
}
