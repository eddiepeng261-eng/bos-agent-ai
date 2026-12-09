import { useTranslation } from "react-i18next";
import type { ScheduledError, ScheduledTaskView } from "../../shared/scheduled";
import { ScheduledFieldError } from "./field-error";

/** Bindings are fixed in the editor; follow-ups show their source workspace. */
export function ScheduledTaskContextFields({
  task,
  shown,
}: {
  task: ScheduledTaskView | null;
  shown: ScheduledError["fields"];
}) {
  const { t } = useTranslation();
  if (task?.mode !== "followUp" && !shown.project) return null;
  return (
    <div className="scheduled-editor-context">
      {task?.mode === "followUp" && (
        <div
          className="scheduled-context-line"
          data-testid="scheduled-mode"
          title={t("scheduled.modeLocked")}
        >
          <span>{t("scheduled.modeFollowUp")}</span>
          <span aria-hidden="true">·</span>
          <span data-testid="scheduled-follow-up-project">
            {task.project ? task.projectName : t("scheduled.noProject")}
          </span>
        </div>
      )}
      <ScheduledFieldError shown={shown} name="project" gap={0} t={t} />
    </div>
  );
}
