import {
  scheduledTaskDraftSchema,
  validateScheduledDraft,
  type ScheduledProjectOption,
  type ScheduledSnapshot,
  type ScheduledTask,
  type ScheduledTaskCommand,
  type ScheduledTaskDraft,
} from "../shared/scheduled";
import { ScheduledFault } from "./scheduled-primitives";
import type { ScheduledWorkspace } from "./scheduled-ports";

type DraftCommand = Extract<
  ScheduledTaskCommand,
  { action: "create" | "update" | "preview" }
>;

export interface ResolvedDraft {
  draft: ScheduledTaskDraft;
  option: ScheduledProjectOption | null;
  cwd: string;
}

/**
 * Validates a create, update or preview payload and resolves its project.
 * Pure with respect to the store: nothing is written here.
 */
export async function resolveScheduledDraft(
  command: DraftCommand,
  current: ScheduledTask | undefined,
  workspace: ScheduledWorkspace,
  /** Only a conversation can create a follow-up task (PRD 5.3). */
  allowFollowUp = false,
): Promise<ResolvedDraft> {
  const hasProject = Object.prototype.hasOwnProperty.call(command, "project");
  const project = hasProject
    ? (command.project ?? null)
    : (current?.project ?? null);
  let sourceSessionId =
    command.sourceSessionId === undefined
      ? (current?.sourceSessionId ?? null)
      : command.sourceSessionId;
  const mode = command.mode ?? current?.mode ?? "independent";
  if (command.action === "create" && mode === "followUp" && !allowFollowUp)
    throw new ScheduledFault("validation_failed", {
      mode: "follow_up_requires_conversation",
    });
  if (
    command.action === "update" &&
    command.mode !== undefined &&
    command.mode !== current?.mode
  )
    throw new ScheduledFault("validation_failed", { mode: "mode_locked" });
  if (
    hasProject &&
    mode !== "followUp" &&
    command.sourceSessionId === undefined &&
    (!project ||
      (current && JSON.stringify(project) !== JSON.stringify(current.project)))
  )
    sourceSessionId = null;
  if (hasProject && !project && mode !== "followUp") sourceSessionId = null;
  const input = {
    name: command.name,
    prompt: command.prompt,
    project,
    schedule: command.schedule,
    enabled: command.enabled ?? current?.enabled ?? true,
    notificationPolicy:
      command.notificationPolicy ?? current?.notificationPolicy ?? "all",
    misfirePolicy: command.misfirePolicy ?? current?.misfirePolicy,
    endsAt:
      command.endsAt === undefined ? (current?.endsAt ?? null) : command.endsAt,
    stopCondition:
      command.stopCondition === undefined
        ? (current?.stopCondition ?? null)
        : command.stopCondition,
    sourceSessionId,
    mode,
  };
  const error = validateScheduledDraft(input, Date.now());
  if (error) throw new ScheduledFault(error.code, error.fields);
  // A follow-up runs in the conversation that created it, so its source and the
  // project that follows it never move (PRD 5.3, optimization spec 7.3).
  if (
    current?.mode === "followUp" &&
    (sourceSessionId !== current.sourceSessionId ||
      JSON.stringify(project) !== JSON.stringify(current.project))
  )
    throw new ScheduledFault("validation_failed", { mode: "follow_up_locked" });
  if (command.action === "create" && mode === "followUp" && !sourceSessionId)
    throw new ScheduledFault("validation_failed", {
      mode: "follow_up_requires_source",
    });
  const draft = scheduledTaskDraftSchema.parse(input);
  let option: ScheduledProjectOption | null = null,
    cwd: string;
  if (draft.project) {
    try {
      option = await workspace.resolveScheduledProject(draft.project);
      if (!option.available) throw new Error("unavailable");
      cwd = option.cwd;
    } catch {
      throw new ScheduledFault("project_unavailable", {
        project: "unavailable",
      });
    }
  } else cwd = await workspace.scheduledWorkspaceCwd();
  // Recheck after async directory resolution, especially once dates near now.
  const finalError = validateScheduledDraft(draft, Date.now());
  if (finalError) throw new ScheduledFault(finalError.code, finalError.fields);
  return { draft, option, cwd };
}

/**
 * Confirms a task's project is still usable. An unusable project marks the task
 * for explicit repair instead of silently retargeting it.
 */
export async function requireScheduledProject(
  task: ScheduledTask,
  workspace: ScheduledWorkspace,
  change: (
    update: (snapshot: ScheduledSnapshot) => ScheduledSnapshot,
    event: string,
    taskId?: string,
  ) => Promise<void>,
): Promise<ScheduledProjectOption | null> {
  if (!task.project) {
    if ((await workspace.scheduledWorkspaceCwd()) === task.cwd) return null;
    throw new ScheduledFault("project_unavailable", { project: "unavailable" });
  }
  if (!task.projectRepairRequired) {
    try {
      const option = await workspace.resolveScheduledProject(task.project);
      if (option.available && option.cwd === task.cwd) return option;
    } catch {
      /* Surface a stable safe error. */
    }
    await change(
      (snapshot) => ({
        ...snapshot,
        tasks: snapshot.tasks.map((item) =>
          item.id === task.id
            ? { ...item, projectRepairRequired: true, nextRunAt: null }
            : item,
        ),
      }),
      "project_unavailable",
      task.id,
    );
  }
  throw new ScheduledFault("project_unavailable", { project: "unavailable" });
}

/** A follow-up run continues its source conversation (spec 7.1). */
export async function followUpScheduledSession(
  task: ScheduledTask,
  workspace: ScheduledWorkspace,
): Promise<string> {
  const sessionId = task.sourceSessionId;
  if (!sessionId)
    throw new ScheduledFault("validation_failed", {
      mode: "follow_up_requires_source",
    });
  if (!workspace.scheduledConversationState) return sessionId;
  const state = await workspace
    .scheduledConversationState(sessionId)
    .catch(() => null);
  if (!state?.available)
    throw new ScheduledFault("validation_failed", {
      mode: "follow_up_source_unavailable",
    });
  return sessionId;
}
