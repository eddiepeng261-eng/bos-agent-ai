import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { WorkspaceCommand } from "../../shared/workspace";
import type { OmpDataPaths } from "./data-paths";
import { newSessionPermissions, type DesktopState } from "./desktop-state";
import type { OmpSessionIndexStore } from "./session-index";
import { createSessionWorkspaceDirectory } from "./session-workspace";
import { availableWorkspaceDirectory } from "./workspace-directory";

/** Main owns creation, project validation and persisted metadata as one flow. */
export async function createWorkspaceSession(options: {
  command: Extract<WorkspaceCommand, { action: "create" }>;
  state: DesktopState;
  paths: OmpDataPaths;
  index: OmpSessionIndexStore;
  requireDirectory(path: string): Promise<string>;
  updateState(update: (state: DesktopState) => DesktopState): Promise<void>;
}): Promise<string> {
  const { command, state, paths, index } = options;
  if (command.purpose && (command.cwd !== null || command.projectId || command.unbound === false))
    throw new Error("Computer Use 配置必须使用独立工作目录，不能绑定业务项目。");
  const project = command.projectId
    ? state.namedProjects.find(item => item.id === command.projectId)
    : undefined;
  if (command.projectId && !project) throw new Error("Project was not found");
  if (project?.cwd && command.cwd !== null && command.cwd !== project.cwd &&
      (await options.requireDirectory(command.cwd)) !== project.cwd)
    throw new Error("Session folder does not match the bound project folder");
  if (project && !project.cwd && command.cwd !== null)
    throw new Error("An unbound named project cannot use a session folder");
  const directory = command.cwd ?? project?.cwd ?? join(paths.userDataRoot, "workspace");
  if (!command.cwd && !project?.cwd)
    await mkdir(directory, { recursive: true, mode: 0o700 });
  const knownBinding = project?.cwd === directory || state.projects.includes(directory) ||
    (await index.list()).some(record => record.kind === "work" && record.cwd === directory);
  const boundDirectory = knownBinding
    ? (await availableWorkspaceDirectory(directory, paths.userDataRoot)) ?? directory
    : await options.requireDirectory(directory);
  // Unbound Work gets an actual output root without modifying a business folder.
  const cwd = !command.cwd && !project?.cwd
    ? await createSessionWorkspaceDirectory(boundDirectory)
    : boundDirectory;
  const unbound = Boolean((command.unbound && !project) || (command.cwd === null && !project?.cwd));
  const id = randomUUID();
  await index.create({
    sessionId: id,
    cwd,
    title: command.purpose ? "Computer Use 配置" : unbound ? "新会话" : basename(cwd) || "新会话",
    permissionProfile: "default",
  });
  await options.updateState(current => ({
    ...current,
    sessionPermissions: { ...current.sessionPermissions, [id]: newSessionPermissions(current) },
    sessionThinking: { ...current.sessionThinking, [id]: current.runtimeSettings.thinking },
    currentSessionId: id,
    sessionMeta: {
      ...current.sessionMeta,
      [id]: {
        projectId: project?.id ?? null,
        unbound,
        systemWorkspace: !command.cwd && !project?.cwd,
        renamed: Boolean(command.purpose),
        ...(command.purpose ? { purpose: command.purpose } : {}),
      },
    },
  }));
  return id;
}
