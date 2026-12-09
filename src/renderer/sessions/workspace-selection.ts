import type { Workspace, WorkspaceCommand } from "../../shared/workspace";
import type { AgentResult } from "../../shared/agent";

/** Navigation and metadata commands do not lock the composer. */
export function isLightWorkspaceCommand(command: WorkspaceCommand): boolean {
  return isSessionOpenCommand(command) || command.action === "list" ||
    command.action === "preview" || command.action === "sdkHistoryBefore" ||
    command.action === "rename" || command.action === "setExpert" ||
    command.action === "moveWorkProject" || command.action === "reorderSdkWorkProjects";
}

/** Merge a committed model reply into the existing workspace projection. */
export function workspaceWithSessionModelSelection(
  previous: Pick<Workspace, "sessions" | "current">,
  saved: NonNullable<AgentResult["sessionModelSelection"]>,
): Pick<Workspace, "sessions" | "current"> {
  const update = (summary: Workspace["sessions"][number]) =>
    summary.id === saved.sessionId
      ? {
          ...summary,
          modelSelection: saved.modelSelection,
          updatedAt: saved.updatedAt,
        }
      : summary;
  return {
    sessions: previous.sessions.map(update),
    current: previous.current?.summary.id === saved.sessionId
      ? { ...previous.current, summary: update(previous.current.summary) }
      : previous.current,
  };
}

export function createdSessionView(
  snapshot: Workspace,
  createdId: string,
): Workspace["current"] {
  if (snapshot.current?.summary.id === createdId) return snapshot.current;
  const summary = snapshot.sessions.find((session) => session.id === createdId);
  return summary
    ? {
        summary,
        leafId: null,
        previewId: null,
        branch: [],
        tree: [],
      }
    : null;
}

export function reconcileSelectedSessionId(
  snapshot: Workspace,
  selectedId: string | null,
): string | null {
  if (!selectedId) return null;
  return snapshot.sessions.some((session) => session.id === selectedId)
    ? selectedId
    : null;
}

export function workspaceCurrentForSelection(
  snapshot: Workspace,
  previousCurrent: Workspace["current"],
  selectedId: string | null,
): Workspace["current"] {
  if (!selectedId) return null;
  if (snapshot.current?.summary.id === selectedId) return snapshot.current;
  if (
    previousCurrent?.summary.id === selectedId &&
    snapshot.sessions.some((session) => session.id === selectedId)
  )
    return previousCurrent;
  return null;
}

/** Draft exit and selection apply together when the navigation response arrives. */
export function isSessionOpenCommand(command: WorkspaceCommand): boolean {
  return command.action === "open" || command.action === "openSdkFeed";
}
