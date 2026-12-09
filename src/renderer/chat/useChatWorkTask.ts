import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DesktopController } from "../useDesktop";
import { workTaskPrompt, type WorkTaskDraft } from "./work-task";

/** Keep task creation's in-flight guard shared by every card in this Chat. */
export function useChatWorkTask(
  desktop: DesktopController,
  sendWorkTask: (sessionId: string, text: string) => Promise<void>,
) {
  const { t } = useTranslation();
  const [creatingTaskId, setCreatingTaskId] = useState<string | null>(null);
  const creatingTask = useRef(false);

  const createWorkTask = async (toolId: string, task: WorkTaskDraft) => {
    if (creatingTask.current) return;
    creatingTask.current = true;
    setCreatingTaskId(toolId);
    try {
      const snapshot = await desktop.materialize(null, null, true);
      const sessionId = snapshot.createdSessionId;
      if (!sessionId) throw new Error(t("chatMode.workTaskCreateFailed"));
      await sendWorkTask(
        sessionId,
        workTaskPrompt(task, {
          goal: t("chatMode.workTaskGoal"),
          instructions: t("chatMode.workTaskInstructions"),
          acceptance: t("chatMode.workTaskAcceptance"),
        }),
      );
      // Start the first Work prompt before the rename's workspace refresh so
      // the newly opened session does not sit on its blank state while waiting.
      await desktop.workspaceAction({
        action: "rename",
        sessionId,
        name: task.title,
      });
    } catch (error) {
      desktop.failure(error);
    } finally {
      creatingTask.current = false;
      setCreatingTaskId(null);
    }
  };
  return { creatingTaskId, createWorkTask };
}
