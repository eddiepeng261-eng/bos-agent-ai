import { realpath } from "node:fs/promises";
import { autoApprovesMutations } from "../../shared/permissions.js";
import type { WorkspaceFileCommand } from "../../shared/workspace-files.js";
import type { DesktopState } from "../omp/desktop-state.js";
import type { OmpSessionIndexStore } from "../omp/session-index.js";
import { FileOperationError } from "./paths.js";

export async function resolveFileAccess(
  command: WorkspaceFileCommand,
  context: {
    state: DesktopState;
    index: Pick<OmpSessionIndexStore, "get" | "list">;
    chosen: ReadonlySet<string>;
    executionCwd: (id: string) => Promise<string>;
    isPrivate: (cwd: string) => boolean;
    isDefaultWorkspaceRoot: (cwd: string) => boolean;
    isDefaultWorkspaceChild: (cwd: string) => boolean;
  },
) {
  const { resource } = command;
  const denied = () =>
    new FileOperationError(
      "denied",
      "fileWorkbench.errors.workspaceUnavailable",
    );
  if (!resource.hasWorkspace || context.isPrivate(resource.cwd)) throw denied();
  const requested = await realpath(resource.cwd);
  const { state } = context;
  if (resource.sessionId) {
    const record = await context.index.get(resource.sessionId);
    if (!record || record.kind !== "work" || record.archivedAt)
      throw denied();
    const root = await realpath(await context.executionCwd(record.sessionId));
    if (root !== requested || context.isPrivate(root)) throw denied();
    const meta = state.sessionMeta[record.sessionId];
    // Default Work sessions have a session-owned child directory under the
    // default workspace and may only touch that root; the shared root itself
    // stays outside File access. A session with its own selected working
    // directory keeps access even when an SDK membership sync removed its
    // project binding.
    if (
      meta?.unbound &&
      (context.isDefaultWorkspaceRoot(root) ||
        (meta.systemWorkspace && !context.isDefaultWorkspaceChild(root)))
    )
      throw denied();
    // Use saved permissions, not an in-flight Agent permission snapshot.
    const tools =
      state.sessionPermissions[record.sessionId]?.tools ?? state.localTools;
    const grants = state.allowedTools[root] ?? [];
    const writable =
      record.permissionProfile === "default" &&
      (autoApprovesMutations(tools) ||
        (grants.includes("write") && grants.includes("edit")));
    return { root, writable };
  }
  const candidates = new Set([
    ...context.chosen,
    ...state.projects,
    ...state.namedProjects.flatMap((p) => (p.cwd ? [p.cwd] : [])),
  ]);
  for (const record of await context.index.list()) {
    if (
      record.kind === "work" &&
      !record.archivedAt &&
      !state.sessionMeta[record.sessionId]?.unbound
    )
      candidates.add(record.cwd);
  }
  for (const candidate of candidates) {
    if (
      (await realpath(candidate).catch(() => null)) === requested &&
      !context.isPrivate(requested)
    )
      return { root: requested, writable: false };
  }
  throw denied();
}
