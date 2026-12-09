import { pinTargetKey, splitSessionsByProject, type PinTarget, type Workspace } from "../../shared/workspace";
import type { DesktopState } from "./desktop-state";

export async function setWorkspaceShortcut(
  snapshot: Workspace,
  target: PinTarget,
  pinned: boolean,
  updateState: (update: (state: DesktopState) => DesktopState) => Promise<void>,
): Promise<void> {
  // Only targets already visible in this workspace can become shortcuts.
  const { projects } = splitSessionsByProject(
    snapshot.sessions,
    [snapshot.defaultCwd],
    snapshot.hiddenProjects,
    snapshot.projects,
    snapshot.namedProjects,
    snapshot.projectSource,
  );
  const available =
    target.kind === "session"
      ? snapshot.sessions.some((item) => item.id === target.sessionId)
      : target.kind === "project"
        ? snapshot.namedProjects.some(
            (item) => item.id === target.projectId,
          )
        : projects.some(
            (item) => !item.projectId && item.cwd === target.cwd,
          );
  if (pinned && !available)
    throw new Error("Pin target is unavailable or not found");
  await updateState((state) => {
    const key = pinTargetKey(target);
    const pins = state.pins.filter((item) => pinTargetKey(item) !== key);
    return {
      ...state,
      pins: pinned
        ? state.pins.some((item) => pinTargetKey(item) === key)
          ? state.pins
          : [...pins, target]
        : pins,
    };
  });
}
