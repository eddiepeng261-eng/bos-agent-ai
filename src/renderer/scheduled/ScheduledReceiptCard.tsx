import { Copy, ExternalLink, Pause, Pencil, Play, Timer } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ScheduledTaskView } from "../../shared/scheduled";
import { formatScheduledDateTime } from "./format";
import { btn } from "../ui";
import { scheduledRuleLabel, taskStateKey } from "./scheduled-view";

/**
 * What a conversation-created task looks like once it is saved. The receipt
 * reads the stored task, never the model's arguments, and offers the actions the
 * PRD asks for: view, edit, and pause or resume (optimization spec 5.4, 11.1).
 */
export function ScheduledReceiptCard({
  task,
  onOpen,
  onEdit,
  onDuplicate,
  onToggle,
}: {
  task: ScheduledTaskView;
  onOpen: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onToggle: () => void;
}) {
  const { t } = useTranslation(),
    finished =
      task.schedule.type === "once" &&
      !task.nextRunAt &&
      Boolean(task.lastRunAt),
    nextRun = task.nextRunAt
      ? formatScheduledDateTime(task.nextRunAt)
      : t(task.enabled ? "scheduled.noNextRun" : "scheduled.paused");
  const action = `${btn} inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-[12px] text-foreground enabled:cursor-pointer hover:bg-hover`;
  return (
    <section
      className="mt-3 rounded-xl border border-border bg-surface/70 p-4 text-[13px]"
      aria-label={t("scheduled.receiptTitle")}
      data-testid="scheduled-receipt-card"
    >
      <div className="flex items-center gap-2 font-medium text-foreground">
        <Timer size={16} aria-hidden="true" className="text-accent" />
        <span className="min-w-0 flex-1 truncate">{task.name}</span>
        <span className="shrink-0 rounded-full bg-hover px-2 py-0.5 text-[11px] font-medium text-ui-caption">
          {t(taskStateKey(task))}
        </span>
      </div>
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12px]">
        <dt className="text-ui-caption">{t("scheduled.repeat")}</dt>
        <dd className="min-w-0 text-muted">
          {scheduledRuleLabel(task.schedule, t)}
          {" · "}
          {t(
            task.mode === "followUp"
              ? "scheduled.modeFollowUp"
              : "scheduled.modeIndependent",
          )}
        </dd>
        <dt className="text-ui-caption">{t("scheduled.nextRunTitle")}</dt>
        <dd className="min-w-0 text-muted" data-testid="scheduled-receipt-next">
          {nextRun}
        </dd>
        <dt className="text-ui-caption">{t("scheduled.endsAt")}</dt>
        <dd className="min-w-0 text-muted">
          {task.endsAt
            ? formatScheduledDateTime(task.endsAt)
            : t("scheduled.endsAtNone")}
        </dd>
        <dt className="text-ui-caption">{t("scheduled.stopCondition")}</dt>
        <dd className="min-w-0 text-muted">
          {task.stopCondition ?? t("scheduled.stopConditionNone")}
        </dd>
        <dt className="text-ui-caption">{t("notifications.policy")}</dt>
        <dd className="min-w-0 text-muted">
          {t(`notifications.${task.notificationPolicy}`)}
        </dd>
        <dt className="text-ui-caption">{t("scheduled.receiptWorkspace")}</dt>
        <dd className="min-w-0 text-muted">
          {task.projectName ?? t("scheduled.receiptSystemWorkspace")}
        </dd>
      </dl>
      {!task.project && (
        <p className="mt-2 text-[12px] text-muted">
          {t("scheduled.receiptSystemWorkspaceHint")}
        </p>
      )}
      {task.endedReason === "stop_condition" ? (
        <p className="mt-2 text-[12px] text-muted">
          {t("scheduled.receiptEndedHint")}
        </p>
      ) : (
        !task.enabled &&
        !finished && (
          <p className="mt-2 text-[12px] text-muted">
            {t("scheduled.receiptPausedHint")}
          </p>
        )
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={action} onClick={onOpen}>
          <ExternalLink size={13} aria-hidden="true" />
          {t("scheduled.receiptView")}
        </button>
        <button type="button" className={action} onClick={onEdit}>
          <Pencil size={13} aria-hidden="true" />
          {t("scheduled.receiptEdit")}
        </button>
        {finished ? (
          !task.createdByTool?.summary.readQuery && (
            <button type="button" className={action} onClick={onDuplicate}>
              <Copy size={13} aria-hidden="true" />
              {t("scheduled.receiptDuplicate")}
            </button>
          )
        ) : (
          <button type="button" className={action} onClick={onToggle}>
            {task.enabled ? (
              <Pause size={13} aria-hidden="true" />
            ) : (
              <Play size={13} aria-hidden="true" />
            )}
            {t(task.enabled ? "scheduled.pause" : "scheduled.resume")}
          </button>
        )}
      </div>
    </section>
  );
}
