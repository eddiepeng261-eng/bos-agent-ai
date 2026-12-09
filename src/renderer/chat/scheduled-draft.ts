import {
  scheduledChatDraftSchema,
  type ScheduledChatDraft,
  type ScheduledTaskOrigin,
  type ScheduledTaskView,
} from "../../shared/scheduled";

/** Parses the read-only draft a Chat tool call returns; anything else is ignored. */
export function parseScheduledDraft(args: string): ScheduledChatDraft | null {
  try {
    const parsed = scheduledChatDraftSchema.safeParse(JSON.parse(args));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The saved task behind a Chat draft card, if any. Card state comes from the
 * task itself so it survives switching conversations and restarting the app.
 */
export function scheduledDraftTask(
  tasks: readonly ScheduledTaskView[],
  origin: ScheduledTaskOrigin | null | undefined,
): ScheduledTaskView | undefined {
  if (!origin) return undefined;
  return tasks.find(
    (task) =>
      task.origin?.chatSessionId === origin.chatSessionId &&
      task.origin.toolCallId === origin.toolCallId,
  );
}
