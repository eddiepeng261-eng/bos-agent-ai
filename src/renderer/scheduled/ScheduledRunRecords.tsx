import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import type {
  ScheduledTaskView,
  ScheduledRun,
  ScheduledTaskCommand,
} from "../../shared/scheduled";
import { btn, btnGhost, btnIcon } from "../ui";
import { formatScheduledDateTime } from "./format";
import {
  selectTaskRuns,
  chooseSelectedRun,
  copyScheduledResult,
  runInFlight,
  runToneClass,
  scheduledActionAvailability,
} from "./scheduled-view";
export function ScheduledRunRecords({
  task,
  runs,
  initialRunId,
  onVisibleRun,
  onAction,
  onOpenSession,
}: {
  initialRunId?: string;
  onVisibleRun?: (run: { taskId: string; runId: string } | null) => void;
  task: ScheduledTaskView;
  runs: ScheduledRun[];
  onAction: (command: ScheduledTaskCommand) => Promise<void>;
  onOpenSession: (id: string) => void;
}) {
  const { t } = useTranslation(),
    records = selectTaskRuns(runs, task.id),
    latest = records[0]?.id ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(
      initialRunId ?? latest,
    ),
    previousLatest = useRef<string | null>(latest),
    [copied, setCopied] = useState(false),
    [copyError, setCopyError] = useState(false),
    [pending, setPending] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const ids = records.map((run) => run.id).join(",");
  useEffect(() => {
    const previous = previousLatest.current;
    setSelectedId((current) =>
      chooseSelectedRun(current, previous, records, initialRunId),
    );
    previousLatest.current = latest;
  }, [latest, ids, initialRunId]);
  useEffect(() => {
    setCopied(false);
    setCopyError(false);
  }, [selectedId]);
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );
  const selected = records.find((run) => run.id === selectedId),
    availability = scheduledActionAvailability(task, selected);
  useEffect(() => {
    onVisibleRun?.(selected ? { taskId: task.id, runId: selected.id } : null);
    return () => onVisibleRun?.(null);
  }, [task.id, selected?.id]);
  const text = selected
    ? [selected.error, selected.output].filter(Boolean).join("\n\n")
    : "";
  async function act(command: ScheduledTaskCommand) {
    if (pending) return;
    setPending(true);
    try {
      await onAction(command);
    } finally {
      setPending(false);
    }
  }
  async function copy() {
    setCopyError(false);
    try {
      await copyScheduledResult(text, (value) =>
        navigator.clipboard.writeText(value),
      );
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError(true);
    }
  }
  if (initialRunId && !selected)
    return <p role="status">{t("notifications.unavailableTarget")}</p>;
  if (!records.length)
    return (
      <div
        data-testid="scheduled-record-empty"
        className="grid gap-2 rounded-[8px] bg-surface px-4 py-3"
      >
        <p className="text-[14px] leading-5 text-ui-body">
          {t("scheduled.emptyRecords")}
        </p>
        <p className="text-[12px] leading-[17px] text-ui-caption">
          {t("scheduled.emptyRecordsHint")}
        </p>
      </div>
    );
  return (
    <div className="scheduled-run-records" data-testid="scheduled-records">
      <p className="scheduled-timezone">
        {t("scheduled.timeZone")}:{" "}
        {Intl.DateTimeFormat().resolvedOptions().timeZone}
      </p>
      {records.map((run) => {
        const expanded = run.id === selected?.id;
        return (
          <article
            key={run.id}
            className="scheduled-run-card"
            data-testid={`scheduled-record-${run.id}`}
          >
            <button
              className="scheduled-run-heading"
              aria-expanded={expanded}
              aria-controls={`scheduled-run-body-${run.id}`}
              onClick={() => setSelectedId(run.id)}
            >
              <span
                className={runToneClass(run.status)}
                data-testid={expanded ? "scheduled-run-status" : undefined}
              >
                {t(`scheduled.runStatus.${run.status}`)}
              </span>
              <span>
                {formatScheduledDateTime(run.startedAt ?? run.scheduledFor)} ·{" "}
                {t(`scheduled.triggers.${run.trigger}`)}
              </span>
            </button>
            {!expanded &&
              (run.error || (run.status !== "skipped" && run.output)) && (
                <p className="scheduled-run-summary">
                  {run.error || run.output}
                </p>
              )}
            <div id={`scheduled-run-body-${run.id}`} hidden={!expanded}>
              {expanded && (
                <>
                  {run.error && (
                    <p
                      data-testid="scheduled-run-error"
                      className={
                        run.status === "skipped"
                          ? "scheduled-run-message"
                          : "scheduled-run-message text-status-danger"
                      }
                    >
                      {run.error}
                    </p>
                  )}
                  {run.status !== "skipped" && (
                    <>
                      {run.output && (
                        <pre
                          data-testid="scheduled-result"
                          className="scheduled-run-output"
                        >
                          {run.output}
                        </pre>
                      )}
                      <dl
                        className="scheduled-run-times"
                        data-testid="scheduled-result-card"
                      >
                        <div>
                          <dt>{t("scheduled.startedAt")}</dt>
                          <dd>
                            {run.startedAt
                              ? formatScheduledDateTime(run.startedAt, true)
                              : "—"}
                          </dd>
                        </div>
                        <div>
                          <dt>{t("scheduled.endedAt")}</dt>
                          <dd>
                            {run.endedAt
                              ? formatScheduledDateTime(run.endedAt, true)
                              : runInFlight(run.status)
                                ? t("scheduled.inProgress")
                                : "—"}
                          </dd>
                        </div>
                      </dl>
                    </>
                  )}
                  <div className="scheduled-run-actions">
                    {run.sessionId && run.status !== "skipped" && (
                      <button
                        className={btnGhost}
                        data-testid="scheduled-open-result"
                        onClick={() => onOpenSession(run.sessionId!)}
                      >
                        {t("scheduled.openResult")}
                      </button>
                    )}
                    {!!text && (
                      <button
                        className={btnIcon}
                        data-testid="scheduled-copy"
                        aria-label={t(
                          copied ? "scheduled.resultCopied" : "scheduled.copy",
                        )}
                        title={t(
                          copied ? "scheduled.resultCopied" : "scheduled.copy",
                        )}
                        onClick={() => void copy()}
                      >
                        <CubeIcon name={copied ? "check" : "copy"} />
                      </button>
                    )}
                    {runInFlight(run.status) && (
                      <button
                        className={btn}
                        data-testid="scheduled-stop"
                        disabled={!availability.stop || pending}
                        onClick={() =>
                          void act({
                            action: "stopRun",
                            taskId: task.id,
                            runId: run.id,
                          })
                        }
                      >
                        {t(
                          task.stopping
                            ? "scheduled.stopping"
                            : "scheduled.stop",
                        )}
                      </button>
                    )}
                    {run.status === "failed" && (
                      <button
                        className={btn}
                        data-testid="scheduled-retry"
                        disabled={!availability.retry || pending}
                        onClick={() =>
                          void act({
                            action: "retryRun",
                            taskId: task.id,
                            runId: run.id,
                          })
                        }
                      >
                        {t("scheduled.retry")}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </article>
        );
      })}
      {copyError && (
        <p role="alert" className="text-status-danger">
          {t("scheduled.copyFailed")}
        </p>
      )}
      {copied && (
        <p
          role="status"
          data-testid="scheduled-copy-feedback"
          className="text-secondary"
        >
          {t("scheduled.resultCopied")}
        </p>
      )}
    </div>
  );
}
