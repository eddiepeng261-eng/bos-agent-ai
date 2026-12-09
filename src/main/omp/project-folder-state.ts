import { pinTargetKey } from "../../shared/workspace";
import type { DesktopState } from "./desktop-state";

export function removedProjectState(state: DesktopState, projectId: string): DesktopState {
  return {
    ...state,
    namedProjects: state.namedProjects.filter(project => project.id !== projectId),
    pins: state.pins.filter(pin => pin.kind !== "project" || pin.projectId !== projectId),
    sessionMeta: Object.fromEntries(
      Object.entries(state.sessionMeta).map(([id, meta]) => [
        id, meta.projectId === projectId ? { ...meta, projectId: null, unbound: true } : meta,
      ]),
    ),
    preferences: state.preferences.defaultProject.kind === "named" &&
      state.preferences.defaultProject.projectId === projectId
      ? { ...state.preferences, defaultProject: { kind: "recent" } }
      : state.preferences,
  };
}

export function pinsForProject(
  pins: DesktopState["pins"],
  projectId: string,
  cwd: string | null,
): DesktopState["pins"] {
  // A folder's shortcut follows its named container instead of disappearing.
  const targets = pins.map((item) =>
    item.kind === "folder" && item.cwd === cwd
      ? { kind: "project" as const, projectId }
      : item,
  );
  return [
    ...new Map(targets.map((item) => [pinTargetKey(item), item])).values(),
  ];
}

/** Preserve project and conversation identities while moving their directory references. */
export function relocatedProjectState(
  state: DesktopState,
  previous: string,
  cwd: string,
): DesktopState {
  return {
    ...state,
    namedProjects: state.namedProjects.map((item) => ({
      ...item,
      cwd: item.cwd === previous ? cwd : item.cwd,
      ...(item.sourceFolders
        ? {
            sourceFolders: [
              ...new Set(
                item.sourceFolders.map((folder) =>
                  folder === previous ? cwd : folder,
                ),
              ),
            ],
          }
        : {}),
    })),
    projects: [
      ...new Set(
        state.projects.map((item) => (item === previous ? cwd : item)),
      ),
    ],
    hiddenProjects: state.hiddenProjects.map((item) =>
      item === previous ? cwd : item,
    ),
    defaultCwd: state.defaultCwd === previous ? cwd : state.defaultCwd,
    preferences:
      state.preferences.defaultProject.kind === "directory" &&
      state.preferences.defaultProject.cwd === previous
        ? { ...state.preferences, defaultProject: { kind: "directory", cwd } }
        : state.preferences,
    pins: [
      ...new Map(
        state.pins
          .map((pin) =>
            pin.kind === "folder" && pin.cwd === previous
              ? { ...pin, cwd }
              : pin,
          )
          .map((pin) => [pinTargetKey(pin), pin]),
      ).values(),
    ],
  };
}
