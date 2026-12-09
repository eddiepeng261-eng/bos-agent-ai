import { defaultLocalPreferences } from "../shared/settings";
import { LOCAL_TOOL_SET } from "../shared/permissions";
import type { Workspace } from "../shared/workspace";

export function initialWorkspace(): Omit<
  Workspace,
  | "namedProjects"
  | "projectRevision"
  | "projectStatus"
  | "projectSource"
  | "sdkConversations"
> {
  return {
    newSessionPermissions: {
      tools: [...LOCAL_TOOL_SET],
      localExecutionAccepted: false,
    },
    preferences: defaultLocalPreferences(),
    chatGroups: [],
    pins: [],
    sessions: [],
    archivedSessions: [],
    createdSessionId: null,
    current: null,
    defaultCwd: null,
    hiddenProjects: [],
    projects: [],
    projectOrder: [],
    onboarding: {
      completed: false,
      step: "welcome",
    },
    theme: "system",
    locale: "system",
    linkOpenTarget: "browser",
  };
}
