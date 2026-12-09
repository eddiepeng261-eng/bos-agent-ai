import { ExternalLink, Timer } from "lucide-react";
import { CubeIcon } from "../ui/CubeIcon";
import { useTranslation } from "react-i18next";
import type {
  ScheduledChatDraft,
  ScheduledTaskView,
} from "../../shared/scheduled";
import { scheduledRuleLabel } from "../scheduled/scheduled-view";
import { btnPrimary } from "../ui";

/** Chat renders the draft, never saves it: creation stays in Work. */
export function ScheduledDraftCard({
  draft,
  task,
  onCreate,
  onOpenTask,
}: {
  draft: ScheduledChatDraft;
  /** Saved task for this card, when the user already confirmed it in Work. */
  task?: ScheduledTaskView | null;
  onCreate?: (draft: ScheduledChatDraft) => void;
  onOpenTask?: (taskId: string) => void;
}) {
  const { t } = useTranslation(),
    name = task?.name ?? draft.name,
    rule = task?.schedule ?? draft.schedule,
    prompt = task?.prompt ?? draft.prompt,
    stopCondition = task?.stopCondition ?? draft.stopCondition;
  return (
    <section
      className="mt-3 rounded-xl border border-border bg-surface/70 p-4 text-[13px]"
      aria-label={t("chatMode.scheduledDraftCard")}
      data-testid="chat-scheduled-task-card"
    >
      <div className="flex items-center gap-2 font-medium text-foreground">
        <Timer size={16} aria-hidden="true" className="text-accent" />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {task && (
          <span className="shrink-0 rounded-full bg-hover px-2 py-0.5 text-[11px] font-medium text-status-success">
            {t("chatMode.scheduledDraftCreatedStatus", {
              status: t(task.enabled ? "scheduled.enabled" : "scheduled.paused"),
            })}
          </span>
        )}
      </div>
      <p className="mt-2 text-muted">
        {scheduledRuleLabel(rule, t)}
        {" · "}
        {task?.projectName
          ? task.projectName
          : t("scheduled.noProject")}
      </p>
      <details className="mt-2 text-muted">
        <summary className="cursor-pointer select-none">
          {t("chatMode.scheduledDraftDetails")}
        </summary>
        <div className="mt-2 whitespace-pre-wrap">{prompt}</div>
        {stopCondition && (
          <p className="mt-2 text-[12px]">
            {t("scheduled.stopCondition")}: {stopCondition}
          </p>
        )}
      </details>
      {task ? (
        <>
          <p className="mt-2 text-[12px] text-muted">
            {t("chatMode.scheduledDraftCreatedHint")}
          </p>
          <button
            type="button"
            className={`${btnPrimary} mt-3`}
            disabled={!onOpenTask}
            onClick={() => onOpenTask?.(task.id)}
          >
            <ExternalLink size={14} aria-hidden="true" />
            {t("chatMode.openScheduledTask")}
          </button>
        </>
      ) : (
        <>
          <p className="mt-2 text-[12px] text-muted">
            {t("chatMode.scheduledDraftNoProject")}
          </p>
          <button
            type="button"
            className={`${btnPrimary} mt-3`}
            disabled={!onCreate}
            onClick={() => onCreate?.(draft)}
          >
            <CubeIcon name="check" size={14} aria-hidden="true" />
            {t("chatMode.createScheduledDraft")}
          </button>
        </>
      )}
    </section>
  );
}
