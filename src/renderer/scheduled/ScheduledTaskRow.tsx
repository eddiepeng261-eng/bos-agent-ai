import { Button, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import type {
  ScheduledRun,
  ScheduledTaskCommand,
  ScheduledTaskView,
} from "../../shared/scheduled";
import { CubeIcon } from "../ui/CubeIcon";
import { formatScheduledShortDateTime } from "./format";
import {
  scheduledActionAvailability,
  scheduledRuleLabel,
  runInFlight,
  runToneClass,
  taskStateKey,
} from "./scheduled-view";

export function ScheduledTaskRow({
  task,
  latest,
  activeRun,
  unread,
  selected,
  pending,
  onOpen,
  onEdit,
  onDelete,
  onAction,
}: {
  task: ScheduledTaskView;
  latest?: ScheduledRun;
  activeRun?: ScheduledRun;
  unread: number;
  selected: boolean;
  pending: boolean;
  onOpen: (tab: "details" | "runs") => void;
  onEdit: () => void;
  onDelete: () => void;
  onAction: (command: ScheduledTaskCommand) => void;
}) {
  const { t } = useTranslation();
  const projectName = task.project ? task.projectName : t("scheduled.noProject");
  const available = scheduledActionAvailability(task);
  const zone = "timeZone" in task.schedule ? task.schedule.timeZone : undefined;
  const lastStatus = task.lastRunStatus ?? latest?.status;
  const lastTime = task.lastRunAt ?? latest?.endedAt ?? latest?.startedAt ?? latest?.scheduledFor;
  const showCurrent = Boolean(task.activeRunId && (!activeRun || runInFlight(activeRun.status)));
  const currentTime = activeRun?.startedAt ?? activeRun?.scheduledFor;
  const hasLast = lastStatus != null || lastTime != null;
  const next = task.projectUnavailable
    ? t("scheduled.projectUnavailable")
    : !task.enabled
      ? t(taskStateKey(task))
      : task.nextRunAt
        ? t("scheduled.nextRun", {
            at: formatScheduledShortDateTime(
              task.nextRunAt,
              zone,
            ),
          })
        : t("scheduled.noNextRun");
  return (
    <article
      className="scheduled-task-row"
      data-selected={selected}
      data-testid={`scheduled-task-${task.id}`}
    >
      <button
        className="scheduled-row-main"
        data-testid="scheduled-open-details"
        onClick={() => onOpen("details")}
      >
        <span className="scheduled-task-glyph" aria-hidden="true" />
        <span className="scheduled-row-identity">
          <span className="scheduled-row-name">
            {task.name}
            {unread > 0 && (
              <span
                className="scheduled-unread"
                aria-label={t("notifications.unread", { count: unread })}
              >
                • {unread}
              </span>
            )}
          </span>
          <span className="scheduled-row-meta">
            <span className="scheduled-row-project" title={projectName}>{projectName}</span> ·{" "}
            {scheduledRuleLabel(task.schedule, t)}{" "}
            {"timeZone" in task.schedule ? `(${task.schedule.timeZone})` : ""} ·{" "}
            <span data-testid="scheduled-card-next">{next}</span>
            {task.pausedReason === "computer_changed" && (
              <> · {t("scheduled.otherComputer")}</>
            )}
          </span>
          {(hasLast || !showCurrent) && (
            <span className="scheduled-row-status" data-testid="scheduled-card-status">
              {hasLast ? (
                <>
                  {t("scheduled.lastRunLabel")}:{" "}
                  <span className={lastStatus != null && lastStatus !== "succeeded" ? runToneClass(lastStatus) : undefined}>
                    {t(`scheduled.runStatus.${lastStatus ?? "unknown"}`)}
                  </span>
                  {lastTime && <> · <time dateTime={lastTime}>{formatScheduledShortDateTime(lastTime, zone)}</time></>}
                </>
              ) : t("scheduled.noRunsYet")}
            </span>
          )}
          {showCurrent && (
            <span className="scheduled-row-status" data-testid="scheduled-card-current">
              {t("scheduled.currentRunLabel")}:{" "}
              <span className={activeRun ? runToneClass(activeRun.status) : undefined}>
                {t(activeRun ? `scheduled.runStatus.${activeRun.status}` : "scheduled.inProgress")}
              </span>
              {currentTime && <> · <time dateTime={currentTime}>{formatScheduledShortDateTime(currentTime, zone)}</time></>}
            </span>
          )}
        </span>
      </button>
      <MenuTrigger>
        <Button
          className="btn-icon scheduled-more"
          data-testid="scheduled-more"
          aria-label={`${t("scheduled.more")} · ${task.name}`}
        >
          <CubeIcon name="ellipsis" />
        </Button>
        <Popover className="bos-context-menu scheduled-task-menu" placement="bottom end" offset={4}>
          <Menu aria-label={t("scheduled.more")} data-testid={`scheduled-menu-${task.id}`}>
            <MenuItem
              className="bos-context-menu-item"
              data-testid="scheduled-run-now"
              isDisabled={!available.run || pending}
              onAction={() => onAction({ action: "runNow", taskId: task.id })}
            >
              <CubeIcon name="play" />
              {t(task.activeRunId ? "scheduled.inProgress" : "scheduled.runNow")}
            </MenuItem>
            <MenuItem
              className="bos-context-menu-item"
              data-testid="scheduled-toggle"
              isDisabled={!available.enable || pending}
              onAction={() => onAction({
                action: "setEnabled",
                taskId: task.id,
                enabled: !task.enabled,
                expectedVersion: task.version,
              })}
            >
              {task.enabled ? (
                <span className="scheduled-pause-glyph" aria-hidden="true" />
              ) : (
                <CubeIcon name="play" />
              )}
              {t(task.enabled ? "scheduled.pause" : "scheduled.resume")}
            </MenuItem>
            <MenuItem className="bos-context-menu-item" data-testid="scheduled-open-records" onAction={() => onOpen("runs")}>
              <CubeIcon name="list-check" />
              {t("scheduled.history")}
            </MenuItem>
            <MenuItem className="bos-context-menu-item" data-testid="scheduled-edit" isDisabled={!available.edit || pending} onAction={onEdit}>
              <CubeIcon name="pencil" />
              {t("scheduled.editTask")}
            </MenuItem>
            <MenuItem className="bos-context-menu-item" data-danger="true" data-testid="scheduled-delete" isDisabled={!available.delete || pending} onAction={onDelete}>
              <CubeIcon name="trash-bin" />
              {t("scheduled.deleteTask")}
            </MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
    </article>
  );
}
