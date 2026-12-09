import { parseUserFacingError } from "../../shared/user-error";
import type { OmpSessionIndexStore } from "./session-index";
import { isPrivateDataDirectory } from "./workspace-path-policy";

/** Browser commands need one owned directory, not the workspace/history projection. */
export async function resolveOwnedBrowserSession(
  index: Pick<OmpSessionIndexStore, "get">,
  userDataRoot: string,
  sessionId: string,
  host?: {
    isActive(sessionId: string): boolean;
    workspaceDirectory(sessionId: string): Promise<string>;
  } | null,
  resolveExecutionCwd = true,
): Promise<{ sourceCwd: string | null; executionCwd: string | null }> {
  const record = await index.get(sessionId);
  if (!record || record.archivedAt)
    throw new Error("浏览器会话不存在或已归档。");
  // Keep this policy aligned with SessionSummary.hasWorkspace. Private runtime
  // data and Chat sessions never become browser file roots.
  if (record.kind === "chat" || isPrivateDataDirectory(userDataRoot, record.cwd))
    return { sourceCwd: null, executionCwd: null };
  try {
    return {
      sourceCwd: record.cwd,
      executionCwd: !resolveExecutionCwd ? null
        : host?.isActive(sessionId) ? await host.workspaceDirectory(sessionId)
        : (record.worktree?.executionCwd ?? record.cwd),
    };
  } catch (error) {
    if (parseUserFacingError(error)?.code === "workspace_missing")
      return { sourceCwd: null, executionCwd: null };
    throw error;
  }
}
