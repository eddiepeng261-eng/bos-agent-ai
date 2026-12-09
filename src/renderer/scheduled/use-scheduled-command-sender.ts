import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ScheduledTaskOperationError,
  type ScheduledTaskCommand,
  type ScheduledTaskView,
} from "../../shared/scheduled";
import type { DesktopController } from "../useDesktop";

/** Writes that must not apply twice when the UI retries a failed attempt. */
const idempotentActions: ReadonlySet<ScheduledTaskCommand["action"]> = new Set([
  "create",
  "update",
  "setEnabled",
  "runNow",
  "retryRun",
  "delete",
  "undoDelete",
]);

/**
 * Sends scheduled-task commands, keeps one requestId per pending write so a
 * transport retry cannot apply twice, and owns the transient error and
 * feedback banners the page renders.
 */
export function useScheduledCommandSender(
  desktop: DesktopController,
  onStaleTask: (latest: ScheduledTaskView) => void,
) {
  const { t } = useTranslation();
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState<Set<string>>(new Set());
  const requests = useRef(new Map<string, string>());
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );
  function notify(message: string) {
    setFeedback(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setFeedback(""), 4000);
  }
  async function execute(input: ScheduledTaskCommand) {
    setError("");
    const requestKey = idempotentActions.has(input.action)
      ? JSON.stringify(input)
      : null;
    let command = input;
    if (requestKey) {
      let requestId = requests.current.get(requestKey);
      if (!requestId) {
        requestId = crypto.randomUUID();
        requests.current.set(requestKey, requestId);
      }
      command = { ...input, requestId } as ScheduledTaskCommand;
    }
    const key =
      "taskId" in command
        ? command.taskId
        : "deleteId" in command
          ? command.deleteId
          : "page";
    setPending((current) => new Set(current).add(key));
    try {
      await desktop.scheduledTaskAction(command);
      if (requestKey) requests.current.delete(requestKey);
      // The undo notice already reports a successful deletion.
      if (
        command.action !== "list" &&
        command.action !== "preview" &&
        command.action !== "delete"
      )
        notify(t(`scheduled.feedback.${command.action}`));
    } catch (cause) {
      const detail =
        cause instanceof ScheduledTaskOperationError ? cause.detail : null;
      // Only an unknown outcome (transport or timeout) reuses the requestId.
      // A known rejection gets a fresh one so the user can fix the cause.
      if (requestKey && detail) requests.current.delete(requestKey);
      if (detail?.code === "request_conflict" && command.action === "update")
        try {
          const latest = (
            await desktop.scheduledTaskAction({ action: "list" })
          ).tasks.find((task) => task.id === command.taskId);
          if (latest) onStaleTask(latest);
        } catch {
          /* The conflict message remains actionable if refresh also fails. */
        }
      setError(t(
        detail?.code === "validation_failed" && detail.fields.schedule === "past_time"
          ? "scheduled.errors.schedule_past_time"
          : `scheduled.errors.${detail?.code ?? "operation_failed"}`,
      ));
      throw cause;
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }
  function act(command: ScheduledTaskCommand) {
    void execute(command).catch(() => {});
  }
  return { error, setError, feedback, pending, execute, act };
}
