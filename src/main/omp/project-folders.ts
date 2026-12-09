import { randomUUID } from "node:crypto";
import { parseUserFacingError } from "../../shared/user-error";
import type { HostDiagnosticsAdapter } from "../diagnostics/host-adapter";
import { pinTargetKey } from "../../shared/workspace";
import type { WorkspaceCommand } from "../../shared/workspace";
import type { DesktopState } from "./desktop-state";
import type { OmpSessionIndexStore, OmpSessionRecord } from "./session-index";
import type { FolderTrust } from "./folder-trust";

type FolderCommand = Extract<
  WorkspaceCommand,
  {
    action: "bindProjectFolder" | "replaceProjectFolder" | "editProjectSources";
  }
>;

/** Main owns both folder bindings and indexed session directories. */
export type FolderOptions = {
  diagnostics?: Pick<HostDiagnosticsAdapter, "recordFailure">;
  sessionProjectId: (record: OmpSessionRecord) => string | null;
  command: FolderCommand;
  state: DesktopState;
  index: OmpSessionIndexStore;
  trust: FolderTrust;
  syncEdit?: (next: DesktopState, previousName?: string) => Promise<void>;
  requireDirectory: (cwd: string) => Promise<string>;
  stopSession: (id: string) => Promise<void>;
  isSessionBusy: (id: string) => boolean;
  runIdleSession: (id: string, task: () => Promise<void>) => Promise<void>;
  updateState: (
    update: (state: DesktopState) => DesktopState | Promise<DesktopState>,
  ) => Promise<unknown>;
};

export async function replaceProjectFolder(
  options: FolderOptions,
): Promise<string | undefined> {
  const operationId = options.diagnostics ? randomUUID() : undefined;
  try {
    return await commitProjectFolder(options);
  } catch (error) {
    if (operationId) {
      try {
        options.diagnostics?.recordFailure(
          { hostOperationId: operationId },
          {
            operationId,
            boundary: "projection",
            outcome: "failed",
            reasonCode: "unknown",
          },
        );
      } catch {
        /* Diagnostics must preserve the original operation result. */
      }
    }
    throw error;
  }
}

async function commitProjectFolder(
  options: FolderOptions,
): Promise<string | undefined> {
  const { command, state, index } = options;
  const editing = command.action === "editProjectSources" ? command : null;
  const projectId =
    command.action === "replaceProjectFolder" ? null : command.projectId;
  const project = projectId
    ? state.namedProjects.find((item) => item.id === projectId)
    : undefined;
  if (projectId && !project) throw new Error("Project was not found");
  const previous = project
    ? project.cwd
    : command.action === "replaceProjectFolder" || editing
      ? (command as { previousCwd: string | null }).previousCwd
      : null;
  if (
    editing &&
    (editing.previousCwd !== previous ||
      (project && editing.expectedName !== undefined && editing.expectedName !== project.name) ||
      (editing.expectedFolders &&
        JSON.stringify(editing.expectedFolders) !==
          JSON.stringify(
            project?.sourceFolders ?? (previous ? [previous] : []),
          )))
  )
    throw new Error("项目已在其他位置更新，请关闭后重新编辑。");
  const records = await index.list();
  if (
    !project &&
    (!previous ||
      (!state.projects.includes(previous) &&
        !records.some(
          (record) => record.kind === "work" && record.cwd === previous,
        )))
  )
    throw new Error("Project was not found");
  const rawCwd = editing
    ? editing.primaryCwd
    : (command as { cwd: string | null }).cwd;
  const savedFolders = project?.sourceFolders ?? (previous ? [previous] : []);
  const missing = new Set<string>();
  const folders = editing
    ? [
        ...new Set(
          await Promise.all(
            editing.folders.map(async (path) => {
              try {
                return await options.requireDirectory(path);
              } catch (error) {
                // A retained source is a binding fact, even while temporarily missing.
                if (
                  !savedFolders.includes(path) ||
                  parseUserFacingError(error)?.code !== "workspace_missing"
                )
                  throw error;
                missing.add(path);
                return path;
              }
            }),
          ),
        ),
      ]
    : undefined;
  let cwd: string | null;
  if (editing && rawCwd && rawCwd === previous && missing.has(rawCwd)) {
    // Only explicit newly added sources can repair an unavailable primary.
    const replacement = folders?.find(
      (path) => !missing.has(path) && !savedFolders.includes(path),
    );
    cwd = replacement ?? (await options.requireDirectory(rawCwd));
  } else {
    cwd = rawCwd === null ? null : await options.requireDirectory(rawCwd);
  }
  if (
    folders &&
    ((cwd === null) !== (folders.length === 0) ||
      (cwd && !folders.includes(cwd)))
  )
    throw new Error("请选择来源列表中的主文件夹。");
  const promotedId = editing && !project ? randomUUID() : null;
  const sourcesChanged =
    folders !== undefined &&
    JSON.stringify(folders) !==
      JSON.stringify(project?.sourceFolders ?? (previous ? [previous] : []));
  const unbindingSources =
    command.action === "bindProjectFolder" &&
    cwd === null &&
    !!project?.sourceFolders?.length;
  const requiredTrust = new Set(folders?.filter(path => !savedFolders.includes(path)));
  if (cwd && cwd !== previous) requiredTrust.add(cwd);
  const confirmations = editing?.folderConfirmations ?? [];
  const affected = records.filter(
    (record) =>
      record.kind === "work" &&
      (project
        ? options.sessionProjectId(record) === project.id
        : record.cwd === previous &&
          [null, "0"].includes(options.sessionProjectId(record))) &&
      (sourcesChanged ||
        unbindingSources ||
        !!promotedId ||
        (cwd !== null && record.cwd !== cwd)),
  );
  for (const record of affected) {
    if (record.worktree && cwd !== record.cwd)
      throw new Error("请先处理项目会话中的隔离工作区，再修改文件夹。");
  }
  const verifyTrust = (state: DesktopState) => options.trust.projectGrants(
    [...requiredTrust], confirmations, state.trustedFolders,
  );
  await withStoppedProjectSessions(affected, options, async () => {
    const moved = cwd ? affected.filter((item) => item.cwd !== cwd) : [];
    if (cwd && moved.length)
      await index.setCwds(
        moved.map((item) => item.sessionId),
        cwd,
      );
    try {
      const nextState = async (current: DesktopState): Promise<DesktopState> => ({
        ...current,
        trustedFolders: await verifyTrust(current),
        namedProjects: [
          ...(promotedId
            ? [
                {
                  id: promotedId,
                  name: editing!.name,
                  cwd,
                  sourceFolders: folders,
                  createdAt: new Date().toISOString(),
                },
              ]
            : []),
          ...current.namedProjects.map((item) =>
            item.id === project?.id
              ? {
                  ...item,
                  ...(editing ? { name: editing.name } : {}),
                  cwd,
                  ...(folders
                    ? { sourceFolders: folders }
                    : item.sourceFolders
                      ? {
                          sourceFolders: cwd
                            ? [
                                cwd,
                                ...item.sourceFolders.filter(
                                  (path) => path !== previous && path !== cwd,
                                ),
                              ]
                            : [],
                        }
                      : {}),
                }
              : item,
          ),
        ],
        ...(promotedId
          ? {
              projects: current.projects.filter((path) => path !== previous),
              sessionMeta: Object.fromEntries(
                Object.entries(current.sessionMeta).map(([id, meta]) => [
                  id,
                  affected.some((record) => record.sessionId === id)
                    ? { ...meta, projectId: promotedId, unbound: false }
                    : meta,
                ]),
              ),
              preferences:
                current.preferences.defaultProject.kind === "directory" &&
                current.preferences.defaultProject.cwd === previous
                  ? {
                      ...current.preferences,
                      defaultProject: {
                        kind: "named" as const,
                        projectId: promotedId,
                      },
                    }
                  : current.preferences,
            }
          : project
            ? {}
            : {
                projects: [
                  ...new Set(
                    current.projects
                      .map((item) => (item === previous ? cwd! : item))
                      .concat(cwd!),
                  ),
                ],
                hiddenProjects: current.hiddenProjects.filter(
                  (item) => item !== previous && item !== cwd,
                ),
                defaultCwd:
                  current.defaultCwd === previous ? cwd : current.defaultCwd,
                preferences:
                  current.preferences.defaultProject.kind === "directory" &&
                  current.preferences.defaultProject.cwd === previous
                    ? {
                        ...current.preferences,
                        defaultProject: {
                          kind: "directory" as const,
                          cwd: cwd!,
                        },
                      }
                    : current.preferences,
              }),
        pins: [
          ...new Map(
            current.pins
              .map((pin) =>
                pin.kind === "folder" && pin.cwd === (project ? cwd : previous)
                  ? project || promotedId
                    ? {
                        kind: "project" as const,
                        projectId: project?.id ?? promotedId!,
                      }
                    : { ...pin, cwd: cwd! }
                  : pin,
              )
              .map((pin) => [pinTargetKey(pin), pin]),
          ).values(),
        ],
      });
      await options.updateState(async current => {
        const next = await nextState(current);
        if (editing && options.syncEdit) {
          await options.syncEdit(next, project?.name);
          next.trustedFolders = await verifyTrust(current);
        }
        return next;
      });
    } catch (error) {
      try {
        for (const previousCwd of new Set(moved.map((item) => item.cwd)))
          await index.setCwds(
            moved
              .filter((item) => item.cwd === previousCwd)
              .map((item) => item.sessionId),
            previousCwd,
          );
      } catch {
        throw new Error(
          "项目配置保存失败，部分会话目录未能回退。请重新打开编辑窗口核对目录。",
          { cause: error },
        );
      }
      throw error;
    }
    options.trust.projectGrantsCommitted(confirmations);
  }, () => verifyTrust(state));
  return promotedId ?? undefined;
}

/** Retire the old policy while reserving all affected sessions through the commit. */
export async function withStoppedProjectSessions(
  records: readonly OmpSessionRecord[],
  lifecycle: Pick<FolderOptions, "isSessionBusy" | "runIdleSession" | "stopSession">,
  commit: () => Promise<void>,
  validate?: () => Promise<unknown>,
): Promise<void> {
  if (records.some(record => lifecycle.isSessionBusy(record.sessionId)))
    throw new Error("请先停止项目中正在运行的会话，再修改项目。");
  const reserve = async (offset: number): Promise<void> => {
    const record = records[offset];
    if (record)
      return lifecycle.runIdleSession(record.sessionId, () => reserve(offset + 1));
    await validate?.();
    for (const item of records) await lifecycle.stopSession(item.sessionId);
    await commit();
  };
  await reserve(0);
}
