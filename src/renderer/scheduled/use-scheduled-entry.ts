import { useEffect, useRef } from "react";
import type {
  ScheduledDraftSeed,
  ScheduledTaskView,
} from "../../shared/scheduled";
import { consumeScheduledFocus, useScheduledFocus } from "./scheduled-focus";
import { chatDraftFromTask } from "./scheduled-receipt";

/**
 * Applies one-shot entry requests: a Chat draft opens the create editor, a
 * created card opens its saved task, and a Work receipt asks for the task it just
 * created. Each request is consumed once so a rerender does not reopen a dialog.
 */
export function useScheduledEntry({
  initialDraft,
  onInitialDraftConsumed,
  initialTaskId,
  onInitialTaskConsumed,
  tasks,
  openDraft,
  openTask,
  openEditor,
}: {
  initialDraft?: ScheduledDraftSeed | null;
  onInitialDraftConsumed?: () => void;
  initialTaskId?: string | null;
  onInitialTaskConsumed?: () => void;
  tasks: ScheduledTaskView[];
  openDraft: (seed: ScheduledDraftSeed) => void;
  openTask: (taskId: string) => void;
  openEditor: (task: ScheduledTaskView) => void;
}) {
  const consumeDraft = useRef(onInitialDraftConsumed),
    consumeTask = useRef(onInitialTaskConsumed),
    open = useRef({ openDraft, openTask, openEditor }),
    focus = useScheduledFocus();
  consumeDraft.current = onInitialDraftConsumed;
  consumeTask.current = onInitialTaskConsumed;
  open.current = { openDraft, openTask, openEditor };
  useEffect(() => {
    if (!initialDraft) return;
    open.current.openDraft(initialDraft);
    consumeDraft.current?.();
  }, [initialDraft]);
  useEffect(() => {
    if (!initialTaskId) return;
    if (!tasks.some((task) => task.id === initialTaskId)) return;
    open.current.openTask(initialTaskId);
    consumeTask.current?.();
  }, [initialTaskId, tasks]);
  useEffect(() => {
    if (!focus) return;
    const task = tasks.find((item) => item.id === focus.taskId);
    if (!task) return;
    if (focus.intent === "details") open.current.openTask(task.id);
    else if (focus.intent === "edit") open.current.openEditor(task);
    else
      open.current.openDraft({ draft: chatDraftFromTask(task), origin: null });
    consumeScheduledFocus(focus);
  }, [focus, tasks]);
}
