import type {
  ScheduledMisfirePolicy,
  ScheduledOccurrence,
  ScheduledRun,
  ScheduledSnapshotV2,
  ScheduledTask,
} from "../shared/scheduled";
import { nextFutureRunAt, occurrenceId } from "./scheduled-primitives";

/**
 * Adds or updates one due point. Re-evaluating the same plan time must not
 * create a second record, so the id decides identity and the newest disposition
 * wins (optimization spec 8.1).
 */
export function withOccurrence(
  list: readonly ScheduledOccurrence[],
  task: Pick<ScheduledTask, "id" | "version">,
  scheduledFor: string,
  disposition: ScheduledOccurrence["disposition"],
  runId: string | null,
  reason: string | null = null,
  now = new Date().toISOString(),
): ScheduledOccurrence[] {
  const id = occurrenceId(task.id, scheduledFor),
    previous = list.find((item) => item.id === id),
    next: ScheduledOccurrence = {
      id,
      taskId: task.id,
      taskVersion: task.version,
      scheduledFor,
      disposition,
      runId,
      reason,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
  return [...list.filter((item) => item.id !== id), next].slice(-500);
}

/** A held trigger dropped by an edit or a pause keeps a trace (PRD 9). */
export function cancelledSnapshot(
  snapshot: ScheduledSnapshotV2,
  task: Pick<ScheduledTask, "id" | "version">,
  scheduledFor: string,
  reason: "task_changed" | "task_paused",
): ScheduledSnapshotV2 {
  return {
    ...snapshot,
    occurrences: withOccurrence(
      snapshot.occurrences ?? [],
      task,
      scheduledFor,
      "cancelled",
      null,
      reason,
    ),
  };
}

/**
 * Admits a due point: the run and its trigger record are written together, so a
 * crash can never leave a run without its due point (optimization spec 8.1).
 */
export function admittedSnapshot(
  snapshot: ScheduledSnapshotV2,
  task: Pick<ScheduledTask, "id" | "version">,
  scheduledFor: string,
  run: ScheduledRun,
  trigger: ScheduledRun["trigger"],
): ScheduledSnapshotV2 {
  return {
    ...snapshot,
    runs: [...snapshot.runs, run],
    occurrences: withOccurrence(
      (snapshot.occurrences ?? []),
      task,
      scheduledFor,
      "started",
      run.id,
    ),
    tasks: snapshot.tasks.map((item) => {
      if (item.id !== task.id) return item;
      // Only the scheduled trigger consumes a once plan; manual runs and retries
      // leave the original schedule waiting (optimization spec 8.1, R03).
      if (trigger !== "scheduled") return item;
      if (item.schedule.type === "once")
        return { ...item, enabled: false, nextRunAt: null };
      return {
        ...item,
        nextRunAt: nextFutureRunAt(item.schedule, Date.parse(scheduledFor)),
      };
    }),
  };
}

/**
 * Keeps a skipped or expired due point in the run list the page already renders,
 * so the surface stays the same while the record explains what happened.
 */
export function skippedSnapshot(
  snapshot: ScheduledSnapshotV2,
  task: Pick<ScheduledTask, "id" | "version" | "schedule">,
  scheduledFor: string,
  run: ScheduledRun,
  now: string,
  expired = false,
): ScheduledSnapshotV2 {
  return {
    ...snapshot,
    tasks: snapshot.tasks.map((item) =>
      item.id !== task.id
        ? item
        : {
            ...item,
            enabled: item.schedule.type === "once" ? false : item.enabled,
            nextRunAt:
              item.schedule.type === "once"
                ? null
                : nextFutureRunAt(item.schedule, Date.parse(scheduledFor)),
            lastRunAt: now,
            lastRunStatus: "skipped",
          },
    ),
    runs: [...snapshot.runs, run],
    occurrences: withOccurrence(
      (snapshot.occurrences ?? []),
      task,
      scheduledFor,
      expired ? "expired" : "skipped",
      run.id,
      run.error,
      now,
    ),
  };
}

/** How late a plan may be and still run, per policy (optimization spec 8.3). */
const catchUpMs: Record<ScheduledMisfirePolicy, number> = {
  reminder: 15 * 60_000,
  onceCheck: 24 * 3_600_000,
  recurringCheck: 24 * 3_600_000,
  followUp: 5 * 60_000,
  // A side-effecting task only tolerates scheduler latency, not a missed run.
  sideEffect: 90_000,
};

export type MisfireDecision = {
  kind: "run" | "skip" | "expire";
  /** Stable code for diagnostics and the run error text. */
  reason: string;
};

/**
 * Decides one overdue due point. Policies differ only in the window and in what
 * an out-of-window due point becomes; a skipped one stays visible in the run
 * list, an expired one means the plan will never make it up.
 */
export function decideMisfire(
  task: Pick<ScheduledTask, "schedule" | "misfirePolicy">,
  scheduledFor: string,
  nowMs: number,
): MisfireDecision {
  const late = nowMs - Date.parse(scheduledFor),
    window = catchUpMs[task.misfirePolicy],
    once = task.schedule.type === "once";
  if (late <= window) return { kind: "run", reason: "on_time" };
  // A one-off reminder or check that is far too late has no value any more;
  // a recurring plan simply moves on to its next due point.
  return once
    ? { kind: "expire", reason: "misfire_expired" }
    : { kind: "skip", reason: "misfire" };
}
