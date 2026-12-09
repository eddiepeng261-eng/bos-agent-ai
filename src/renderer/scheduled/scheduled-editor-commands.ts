import type {
  ScheduledDraftSeed,
  ScheduledPreview,
  ScheduledTaskCommand,
  ScheduledTaskDraft,
  ScheduledTaskView,
} from "../../shared/scheduled";
import type { DesktopController } from "../useDesktop";
import { chatDraftFromTask } from "./scheduled-receipt";

export function repairDraftFromTask(task: ScheduledTaskView): ScheduledDraftSeed {
  return {
    origin: null,
    draft: {
      ...chatDraftFromTask(task),
      enabled: false,
      endsAt: task.endsAt,
      stopCondition: task.stopCondition,
    },
  };
}

/** Server-side schedule preview; an unknown result never promises a run time. */
export async function previewScheduledTask(
  desktop: DesktopController,
  draft: ScheduledTaskDraft,
): Promise<ScheduledPreview> {
  const result = await desktop.scheduledTaskAction({
    action: "preview",
    ...draft,
  });
  return (
    result.operation?.preview ?? {
      nextRunAt: null,
      error: { code: "operation_failed", fields: {} },
    }
  );
}

/** Creates a new task or updates the edited one, keeping Chat draft origin. */
export function saveScheduledTask(
  execute: (command: ScheduledTaskCommand) => Promise<void>,
  editor: ScheduledTaskView | null,
  seed: ScheduledDraftSeed | null,
  draft: ScheduledTaskDraft,
) {
  return execute(
    editor
      ? {
          action: "update",
          taskId: editor.id,
          expectedVersion: editor.version,
          ...draft,
        }
      : {
          action: "create",
          ...draft,
          ...(seed?.origin ? { origin: seed.origin } : {}),
        },
  );
}
