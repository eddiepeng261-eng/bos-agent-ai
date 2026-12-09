import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ScheduledTaskOperationError,
  type ScheduledTaskView,
  type ScheduledRun,
  type ScheduledTaskCommand,
} from "../../shared/scheduled";
import { btn, btnGhost, btnIcon } from "../ui";
import { CubeIcon } from "../ui/CubeIcon";
import { ScheduledDialog } from "./ScheduledDialog";
import { ScheduledRunRecords } from "./ScheduledRunRecords";
import { formatScheduledDateTime } from "./format";
import { nextScheduledRuns } from "../../shared/schedule-rules";
import {
  runInFlight,
  runToneClass,
  scheduledActionAvailability,
  scheduledRuleLabel,
  selectTaskRuns,
  taskStateKey,
} from "./scheduled-view";
export function ScheduledTaskDetailsDialog({
  task,
  runs,
  initialRunId,
  onVisibleRun,
  initialTab,
  onAction,
  onEdit,
  onCopyAsIndependent,
  onDelete,
  onClose,
  onOpenSession,
}: {
  initialRunId?: string;
  onVisibleRun?: (run: { taskId: string; runId: string } | null) => void;
  task: ScheduledTaskView;
  runs: ScheduledRun[];
  initialTab: "details" | "runs";
  onAction: (command: ScheduledTaskCommand) => Promise<void>;
  onEdit: (task: ScheduledTaskView) => void;
  onCopyAsIndependent: (task: ScheduledTaskView) => void;
  onDelete: (task: ScheduledTaskView) => void;
  onClose: () => void;
  onOpenSession: (id: string) => void;
}) {
  const { t } = useTranslation(),
    [tab, setTab] = useState(initialTab),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const availability = scheduledActionAvailability(task),
    taskRuns = selectTaskRuns(runs, task.id),
    latest = taskRuns[0],
    upcomingRuns =
      task.enabled && task.nextRunAt
        ? nextScheduledRuns(task.schedule, Date.parse(task.nextRunAt), 3).slice(
            1,
          )
        : [];
  const timeZone =
    "timeZone" in task.schedule ? task.schedule.timeZone : undefined;
  const valueClass = "text-[12px] leading-[18px] text-ui-content";
  async function act(command: ScheduledTaskCommand) {
    setError("");
    setPending(true);
    try {
      await onAction(command);
    } catch (cause) {
      setError(
        t(
          `scheduled.errors.${cause instanceof ScheduledTaskOperationError ? cause.detail.code : "operation_failed"}`,
        ),
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <ScheduledDialog
      title={t("scheduled.detailsTitle")}
      onClose={onClose}
      testId="scheduled-details"
      placement="drawer"
      headerActions={
        <>
          <span
            className={`scheduled-plan-state ${task.enabled ? "text-status-success" : "text-secondary"}`}
            data-testid="scheduled-task-state"
          >
            {t(taskStateKey(task))}
          </span>
          <button
            className={btnGhost}
            disabled={!availability.edit || pending}
            onClick={() => onEdit(task)}
            aria-label={t("scheduled.editTask")}
          >
            <CubeIcon name="pencil" />
            {t("scheduled.editTask")}
          </button>
          <button
            className={btn}
            data-testid="scheduled-detail-run"
            disabled={!availability.run || pending}
            onClick={() => void act({ action: "runNow", taskId: task.id })}
          >
            <CubeIcon name="play" size={20} />
            {t(task.activeRunId ? "scheduled.inProgress" : "scheduled.runNow")}
          </button>
          <button
            className={btnIcon}
            data-testid="scheduled-detail-toggle"
            aria-label={t(
              task.enabled ? "scheduled.pause" : "scheduled.resume",
            )}
            title={t(task.enabled ? "scheduled.pause" : "scheduled.resume")}
            disabled={!availability.enable || pending}
            onClick={() =>
              void act({
                action: "setEnabled",
                taskId: task.id,
                enabled: !task.enabled,
                expectedVersion: task.version,
              })
            }
          >
            {task.enabled ? (
              <span className="scheduled-pause-glyph" aria-hidden="true" />
            ) : (
              <CubeIcon name="play" size={20} />
            )}
          </button>
        </>
      }
    >
      <div className="scheduled-details-content">
        <div className="scheduled-details-body">
          <div className="scheduled-details-identity">
            <div className="flex min-w-0 flex-col gap-2">
              <h3 className="scheduled-detail-title">{task.name}</h3>
              <p className="truncate text-[12px] leading-[18px] text-secondary">
                {task.project ? task.projectName : t("scheduled.noProject")} ·{" "}
                {scheduledRuleLabel(task.schedule, t)}
              </p>
            </div>
          </div>
          <div
            role="tablist"
            className="scheduled-detail-tabs"
            aria-label={t("scheduled.detailsTitle")}
          >
            {(["details", "runs"] as const).map((value) => (
              <button
                key={value}
                role="tab"
                aria-selected={tab === value}
                tabIndex={tab === value ? 0 : -1}
                id={`scheduled-tab-${value}`}
                aria-controls="scheduled-detail-tabpanel"
                onKeyDown={(event) => {
                  if (
                    !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                      event.key,
                    )
                  )
                    return;
                  event.preventDefault();
                  const next =
                    event.key === "Home"
                      ? "details"
                      : event.key === "End"
                        ? "runs"
                        : value === "details"
                          ? "runs"
                          : "details";
                  setTab(next);
                  document.getElementById(`scheduled-tab-${next}`)?.focus();
                }}
                data-testid={`scheduled-tab-${value}`}
                className="btn btn-sm btn-ghost scheduled-detail-tab"
                onClick={() => setTab(value)}
              >
                {t(
                  value === "details"
                    ? "scheduled.details"
                    : "scheduled.history",
                )}
                {value === "runs" ? ` (${taskRuns.length})` : ""}
              </button>
            ))}
          </div>
          <div
            className="scheduled-detail-scroll"
            role="tabpanel"
            id="scheduled-detail-tabpanel"
            aria-labelledby={`scheduled-tab-${tab}`}
          >
            {task.projectUnavailable && (
              <div className="mb-3 rounded-lg bg-status-danger-bg px-3 py-2 text-xs text-status-danger">
                <p>
                  {t(
                    task.mode === "followUp"
                      ? "scheduled.followUpProjectUnavailable"
                      : "scheduled.projectUnavailable",
                  )}
                </p>
                {task.mode === "followUp" && (
                  <button
                    type="button"
                    className="mt-2 cursor-pointer font-medium underline"
                    onClick={() => onCopyAsIndependent(task)}
                    data-testid="scheduled-copy-as-independent"
                  >
                    {t("scheduled.copyAsIndependent")}
                  </button>
                )}
              </div>
            )}
            {error && (
              <p role="alert" className="mb-3 text-sm text-status-danger">
                {error}
              </p>
            )}
            {tab === "runs" ? (
              <ScheduledRunRecords
                task={task}
                runs={runs}
                initialRunId={initialRunId}
                onVisibleRun={onVisibleRun}
                onAction={act}
                onOpenSession={onOpenSession}
              />
            ) : (
              <div
                className="grid gap-6 text-sm"
                data-testid="scheduled-details-panel"
              >
                <section className="grid gap-2">
                  <h4 className="text-[14px] leading-[18px] text-ui-content">
                    {t("scheduled.prompt")}
                  </h4>
                  <p className="scheduled-prompt-panel">{task.prompt}</p>
                </section>
                <section className="grid gap-2">
                  <h4 className="text-[14px] leading-[18px] text-ui-content">
                    {t("scheduled.scheduleSection")}
                  </h4>
                  <dl className="scheduled-facts-panel">
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("scheduled.status")}
                      </dt>
                      <dd
                        className={valueClass}
                        data-testid="scheduled-task-state-value"
                      >
                        {t(taskStateKey(task))}
                      </dd>
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("scheduled.executionComputer")}
                      </dt>
                      <dd className={valueClass}>
                        {t(
                          task.pausedReason === "computer_changed"
                            ? "scheduled.otherComputer"
                            : "scheduled.thisComputer",
                        )}
                      </dd>
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("scheduled.modelPolicy")}
                      </dt>
                      <dd className={valueClass}>
                        {t("scheduled.modelFollowDefault")}
                      </dd>
                    </div>
                    {task.pausedReason === "computer_changed" && (
                      <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                        <dt className="text-ui-caption">
                          {t("scheduled.pausedReason")}
                        </dt>
                        <dd className="text-status-danger">
                          {t("scheduled.pausedByComputerChange")}
                        </dd>
                      </div>
                    )}
                    {task.createdByTool?.summary.readQuery && (
                      <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                        <dt className="text-ui-caption">MCP</dt>
                        <dd className={`${valueClass} break-all`}>
                          {task.createdByTool.summary.readQuery.server} / {task.createdByTool.summary.readQuery.tool}
                        </dd>
                      </div>
                    )}
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("scheduled.repeat")}
                      </dt>
                      <dd className={valueClass}>
                        {scheduledRuleLabel(task.schedule, t)}
                      </dd>
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("scheduled.contextMode")}
                      </dt>
                      <dd className={valueClass}>
                        {t(
                          task.mode === "followUp"
                            ? "scheduled.modeFollowUp"
                            : "scheduled.modeIndependent",
                        )}
                        {task.mode === "followUp" && task.sourceSessionId && (
                          <button
                            type="button"
                            className="ml-2 text-ui-feedback-link enabled:cursor-pointer hover:underline"
                            onClick={() => onOpenSession(task.sourceSessionId!)}
                          >
                            {t("scheduled.openSourceConversation")}
                          </button>
                        )}
                      </dd>
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("scheduled.nextRunTitle")}
                      </dt>
                      <dd className={valueClass}>
                        {task.nextRunAt
                          ? formatScheduledDateTime(
                              task.nextRunAt,
                              false,
                              timeZone,
                            )
                          : t(
                              task.enabled
                                ? "scheduled.noNextRun"
                                : taskStateKey(task),
                            )}
                      </dd>
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("scheduled.endsAt")}
                      </dt>
                      <dd className={valueClass}>
                        {task.endsAt
                          ? formatScheduledDateTime(
                              task.endsAt,
                              false,
                              timeZone,
                            )
                          : t("scheduled.endsAtNone")}
                      </dd>
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("scheduled.stopCondition")}
                      </dt>
                      <dd
                        className={valueClass}
                        data-testid="scheduled-stop-condition-value"
                      >
                        {task.stopCondition ?? t("scheduled.stopConditionNone")}
                      </dd>
                    </div>
                    {task.endedReason === "stop_condition" && (
                      <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                        <dt className="text-ui-caption">
                          {t("scheduled.endedReason")}
                        </dt>
                        <dd className="text-status-success">
                          {t("scheduled.endedByStopCondition")}
                        </dd>
                      </div>
                    )}
                    {upcomingRuns.length > 0 && (
                      <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                        <dt className="text-ui-caption">
                          {t("scheduled.upcomingTitle")}
                        </dt>
                        <dd className={valueClass}>
                          {upcomingRuns
                            .map((run) =>
                              formatScheduledDateTime(run, false, timeZone),
                            )
                            .join("、")}
                        </dd>
                      </div>
                    )}
                    {"timeZone" in task.schedule && (
                      <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                        <dt className="text-ui-caption">
                          {t("scheduled.timeZone")}
                        </dt>
                        <dd className={valueClass}>{task.schedule.timeZone}</dd>
                      </div>
                    )}
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("notifications.policy")}
                      </dt>
                      <dd className={valueClass}>
                        {t(`notifications.${task.notificationPolicy}`)}
                      </dd>
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] gap-3">
                      <dt className="text-ui-caption">
                        {t("scheduled.createdAt")}
                      </dt>
                      <dd className={valueClass}>
                        {formatScheduledDateTime(
                          task.createdAt,
                          false,
                          timeZone,
                        )}
                      </dd>
                    </div>
                  </dl>
                </section>
                <section className="grid gap-2">
                  <h4 className="text-[14px] leading-[18px] text-ui-content">
                    {t("scheduled.latestRunTitle")}
                  </h4>
                  <div className="flex min-h-[42px] items-center justify-between gap-3 rounded-[8px] bg-surface px-4 py-3">
                    <span
                      className={`flex items-center gap-2 text-[12px] font-medium ${latest ? runToneClass(latest.status) : "text-secondary"}`}
                    >
                      <CubeIcon
                        name={
                          latest?.status === "succeeded"
                            ? "check"
                            : latest && runInFlight(latest.status)
                              ? "play"
                              : "list-check"
                        }
                      />
                      {latest
                        ? t(`scheduled.runStatus.${latest.status}`)
                        : t("scheduled.emptyRecords")}
                    </span>
                    <span className="text-right text-[12px] leading-[18px] text-ui-content">
                      {latest
                        ? formatScheduledDateTime(
                            latest.startedAt ?? latest.scheduledFor,
                            false,
                            timeZone,
                          )
                        : "—"}
                    </span>
                  </div>
                  {latest?.error && (
                    <p className="text-[12px] leading-[16px] text-ui-danger">
                      {latest.error}
                    </p>
                  )}
                  <p className="text-[12px] leading-[16px] text-ui-hint">
                    {t("scheduled.detailNotice")}
                  </p>
                </section>
              </div>
            )}
          </div>
        </div>
        <footer className="scheduled-detail-footer">
          <button
            className="btn btn-ghost"
            disabled={!availability.delete || pending}
            onClick={() => onDelete(task)}
          >
            <CubeIcon name="trash-bin" />
            {t("scheduled.deleteTask")}
          </button>
        </footer>
      </div>
    </ScheduledDialog>
  );
}
