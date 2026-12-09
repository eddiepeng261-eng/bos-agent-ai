import type {
  ScheduledChatDraft,
  ScheduledTaskView,
} from "../../shared/scheduled";

/** The fields a receipt card reads from a completed tool call. */
export type ScheduledReceiptTool = {
  id: string;
  name: string;
  status: string;
};

/**
 * Tasks created by a completed `create_scheduled_task` call in this turn. The
 * task records the call that created it, so the card shows the saved object
 * instead of the model's arguments (optimization spec 5.4).
 */
export function scheduledReceiptTasks(
  tools: readonly ScheduledReceiptTool[],
  tasks: readonly ScheduledTaskView[],
): ScheduledTaskView[] {
  const found: ScheduledTaskView[] = [];
  for (const tool of tools) {
    if (tool.name !== "create_scheduled_task" || tool.status !== "done")
      continue;
    const task = tasks.find(
      (item) => item.createdByTool?.toolCallId === tool.id,
    );
    if (task && !found.some((item) => item.id === task.id)) found.push(task);
  }
  return found;
}

/** A copy of a finished task starts as a new draft with the same settings. */
export function chatDraftFromTask(task: ScheduledTaskView): ScheduledChatDraft {
  return {
    name: task.name,
    prompt: task.prompt,
    schedule: task.schedule,
    enabled: true,
    notificationPolicy: task.notificationPolicy,
  };
}
