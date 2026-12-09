import type { SdkConversationList } from "../../../shared/sdk-conversations";
import { z } from "zod";

export type FirstTaskState = "pending" | "active" | "skipped" | "started";
export type FirstTaskCategory =
  | "testing"
  | "product"
  | "design"
  | "development"
  | "operations"
  | "office";
export const firstTaskCategorySchema = z
  .enum(["testing", "product", "design", "development", "operations", "office"])
  .nullable();

export const FIRST_TASK_CATEGORIES = [
  { id: "testing", prompts: [0, 1] },
  { id: "product", prompts: [0, 1] },
  { id: "design", prompts: [0, 1] },
  { id: "development", prompts: [0, 1] },
  { id: "operations", prompts: [0, 1] },
  { id: "office", prompts: [0, 1] },
] as const satisfies readonly {
  id: FirstTaskCategory;
  prompts: readonly number[];
}[];

export function firstTaskPrompt(category: FirstTaskCategory, index: number) {
  return `firstTask.examples.${category}.${index}`;
}

export function firstTaskCanBeShown({
  firstTask,
  replay = false,
  status,
  source,
  sessions,
  archivedSessions,
  projects,
  namedProjects,
  sdkConversations,
}: {
  firstTask: FirstTaskState | undefined;
  replay?: boolean;
  status: "loading" | "ready" | "error";
  source: "local" | "sdk";
  sessions: readonly { kind: "work" | "chat" }[];
  archivedSessions: readonly { kind: "work" | "chat" }[];
  projects: readonly unknown[];
  namedProjects: readonly unknown[];
  sdkConversations?: SdkConversationList;
}): boolean {
  if (replay || firstTask === "active") return true;
  if (
    firstTask !== "pending" ||
    status !== "ready" ||
    projects.length > 0 ||
    namedProjects.length > 0 ||
    sessions.some(({ kind }) => kind === "work") ||
    archivedSessions.some(({ kind }) => kind === "work")
  )
    return false;

  if (source === "local") return true;
  // An SDK snapshot marked ready may still omit feeds; only a complete,
  // fully paged snapshot can prove that this workspace has no prior Work.
  if (
    sdkConversations?.status !== "ready" ||
    sdkConversations.complete !== true ||
    (sdkConversations.unavailableFeedIds?.length ?? 0) > 0 ||
    sdkConversations.archive.status !== "ready" ||
    sdkConversations.archive.hasMore ||
    sdkConversations.items.some(({ kind }) => kind === "work") ||
    sdkConversations.archived.some(({ kind }) => kind === "work")
  )
    return false;

  return true;
}
