import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import {
  scheduledToolParamsSchema,
  type ScheduleRule,
  type ScheduledError,
  type ScheduledProjectOption,
  type ScheduledRun,
  type ScheduledSnapshot,
  type ScheduledTask,
  type ScheduledTaskDraft,
  type ScheduledToolParams,
} from "../shared/scheduled";
import { nextScheduledRunAt } from "../shared/schedule-rules";

/** A due point is identified by its plan and its planned time, not by a run. */
export function occurrenceId(taskId: string, scheduledFor: string): string {
  return `${taskId}:${scheduledFor}`;
}

export const nextRunAt = nextScheduledRunAt;

export function nextFutureRunAt(
  rule: ScheduleRule,
  afterMs: number,
): string | null {
  if (rule.type === "interval") {
    const intervalMs = rule.everyMinutes * 60_000;
    return new Date(
      afterMs +
        (Math.floor(Math.max(0, Date.now() - afterMs) / intervalMs) + 1) *
          intervalMs,
    ).toISOString();
  }
  return nextRunAt(rule, Math.max(afterMs, Date.now()));
}

export class ScheduledFault extends Error {
  readonly detail: ScheduledError;
  constructor(
    code: ScheduledError["code"],
    fields: ScheduledError["fields"] = {},
  ) {
    super(code);
    this.detail = { code, fields };
  }
}

export function appendScheduledTask(tasks: readonly ScheduledTask[], task: ScheduledTask): ScheduledTask[] {
  if (tasks.length >= 50) throw new ScheduledFault("task_limit");
  return [...tasks, task];
}

export function scheduledParamsHash(params: ScheduledToolParams): string {
  return createHash("sha256")
    .update(JSON.stringify(scheduledToolParamsSchema.parse(params)))
    .digest("hex");
}

/**
 * Recognizes a replay of the same write command. Commands are parsed by
 * `scheduledTaskCommandSchema` first, so property order is stable.
 */
export function scheduledCommandHash(command: object): string {
  return createHash("sha256")
    .update(JSON.stringify(command, (key, value) =>
      key === "requestId" ? undefined : value,
    ))
    .digest("hex");
}

export function sameScheduledProject(
  a: ScheduledProjectOption,
  b: ScheduledProjectOption,
): boolean {
  return (
    a.available &&
    b.available &&
    a.cwd === b.cwd &&
    JSON.stringify(a.ref) === JSON.stringify(b.ref)
  );
}

export function newStartedRun(
  task: Pick<ScheduledTask, "id" | "version">,
  scheduledFor: string,
  trigger: "scheduled" | "manual" | "retry",
  retryOfRunId: string | null,
): ScheduledRun {
  return {
    id: randomUUID(),
    taskId: task.id,
    scheduledFor,
    sessionId: null,
    status: "running",
    startedAt: new Date().toISOString(),
    endedAt: null,
    error: null,
    errorCode: null,
    output: null,
    trigger,
    retryOfRunId,
    outputTruncated: false,
    taskVersion: task.version,
    occurrenceId: occurrenceId(task.id, scheduledFor),
    cursor: null,
  };
}

/** Why a due point produced no run; also stored as the run's `errorCode`. */
const skippedRunMessages = {
  task_running: "到期时上一轮尚未结束，等待超过时限后跳过。",
  source_busy: "到期时来源对话正忙，等待超过时限后跳过。",
  misfire: "任务错过执行时间超过补跑窗口，已跳过。",
  misfire_expired: "任务已过期，未补跑。",
} as const;
export type SkippedRunCode = keyof typeof skippedRunMessages;

export function newSkippedRun(
  task: Pick<ScheduledTask, "id" | "version">,
  scheduledFor: string,
  code: SkippedRunCode,
  now: string,
  message?: string,
): ScheduledRun {
  return {
    id: randomUUID(),
    taskId: task.id,
    scheduledFor,
    sessionId: null,
    status: "skipped",
    startedAt: null,
    endedAt: now,
    error: message ?? skippedRunMessages[code],
    errorCode: code,
    output: null,
    trigger: "scheduled",
    retryOfRunId: null,
    outputTruncated: false,
    taskVersion: task.version,
    occurrenceId: occurrenceId(task.id, scheduledFor),
    cursor: null,
  };
}

/**
 * A follow-up keeps checking for a day unless the caller set an end date; every
 * other task ends only when the user says so (optimization spec 8.5).
 */
export function resolveEndsAt(
  endsAt: string | null | undefined,
  mode: ScheduledTask["mode"],
): string | null {
  if (endsAt) return endsAt;
  return mode === "followUp"
    ? new Date(Date.now() + 24 * 3_600_000).toISOString()
    : null;
}

/** Plans whose end date passed stop scheduling themselves. */
export function endedSnapshot(
  snapshot: ScheduledSnapshot,
  now: number,
): ScheduledSnapshot | null {
  const ids = new Set(
    snapshot.tasks
      .filter((task) => task.enabled && task.endsAt && Date.parse(task.endsAt) <= now)
      .map((task) => task.id),
  );
  if (!ids.size) return null;
  return {
    ...snapshot,
    tasks: snapshot.tasks.map((task) =>
      ids.has(task.id) ? { ...task, enabled: false, nextRunAt: null } : task,
    ),
  };
}

/** setTimeout caps at a signed 32-bit millisecond count. */
const MAX_TIMER_MS = 2_147_000_000;

/**
 * Milliseconds until the scheduler must wake again, or null when there is
 * nothing left to do. A held trigger outlives its plan's schedule, so a paused
 * or edited plan still needs one wake to release it (optimization spec 8.1).
 */
export function wakeDelayMs(
  snapshot: ScheduledSnapshot,
  retryAfter: number,
  pollMs: number | null,
): number | null {
  const next = nextWakeAt(snapshot);
  if (next === undefined) return pollMs;
  const delay = Math.max(
    0,
    Math.min(MAX_TIMER_MS, Math.max(next, retryAfter) - Date.now()),
  );
  return pollMs === null ? delay : Math.max(delay, pollMs);
}

/** The next instant the scheduler has to wake for a due run, end date or delete. */
export function nextWakeAt(snapshot: ScheduledSnapshot): number | undefined {
  return [
    ...snapshot.tasks
      .filter((task) => task.enabled && task.nextRunAt)
      .map((task) => Date.parse(task.nextRunAt!)),
    // The end date must wake the scheduler even when no run is due.
    ...snapshot.tasks
      .filter((task) => task.enabled && task.endsAt)
      .map((task) => Date.parse(task.endsAt!)),
    ...snapshot.deletions.map((deletion) => Date.parse(deletion.expiresAt)),
  ].sort((a, b) => a - b)[0];
}

/** Whitespace-only differences are not a change worth waking the user for. */
export function resultDigest(output: string | null): string | null {
  const text = (output ?? "").replace(/\s+/g, " ").trim();
  return text ? createHash("sha256").update(text).digest("hex") : null;
}

/**
 * The checkpoint after one run. A business cursor wins over the result text: a
 * different result at the same position is not a change worth waking the user
 * for. Without a cursor the digest stays the fallback, so a model that never
 * reports keeps the previous behavior.
 */
export function nextCheckpoint(
  task: Pick<ScheduledTask, "checkpoint">,
  run: Pick<ScheduledRun, "id" | "status" | "output" | "cursor">,
): ScheduledTask["checkpoint"] {
  if (run.status !== "succeeded") return task.checkpoint;
  const digest = resultDigest(run.output);
  const cursor = run.cursor ?? null;
  if (cursor) {
    if (task.checkpoint?.cursor === cursor) return task.checkpoint;
    return {
      digest,
      cursor,
      runId: run.id,
      updatedAt: new Date().toISOString(),
    };
  }
  if (!digest || digest === task.checkpoint?.digest) return task.checkpoint;
  return {
    digest,
    cursor: null,
    runId: run.id,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * One place for the defaults a new plan gets, so the two creation paths cannot
 * drift apart (page form and conversation tool).
 */
export function newScheduledTask(
  draft: ScheduledTaskDraft,
  options: {
    id: string;
    cwd: string;
    project: ScheduledTask["project"];
    sourceSessionId: string | null;
    mode: ScheduledTask["mode"];
    origin: ScheduledTask["origin"];
    createdByTool: ScheduledTask["createdByTool"];
    pcId: string;
    now: string;
    nextRunAt: string | null;
  },
): ScheduledTask {
  return {
    id: options.id,
    version: 1,
    name: draft.name,
    prompt: draft.prompt,
    mode: options.mode,
    sourceSessionId: options.sourceSessionId,
    conversationId: null,
    followUpContext: null,
    cwd: options.cwd,
    project: options.project,
    projectRepairRequired: false,
    origin: options.origin,
    createdByTool: options.createdByTool,
    schedule: draft.schedule,
    enabled: draft.enabled,
    notificationPolicy: draft.notificationPolicy,
    misfirePolicy: draft.misfirePolicy ?? "sideEffect",
    endsAt: resolveEndsAt(draft.endsAt, options.mode),
    stopCondition: draft.stopCondition ?? null,
    endedReason: null,
    checkpoint: null,
    pcId: options.pcId,
    modelPolicy: "followDefault",
    pausedReason: null,
    createdAt: options.now,
    updatedAt: options.now,
    nextRunAt: options.nextRunAt,
    lastRunAt: null,
    lastRunStatus: null,
    consecutiveFailures: 0,
  };
}

/**
 * Binds plans to this installation. A plan created before the binding existed
 * adopts the current one; a plan bound elsewhere is paused with a reason instead
 * of being silently rebound (optimization spec 7.3).
 */
export function pcBindingSnapshot(
  snapshot: ScheduledSnapshot,
  pcId: string,
): ScheduledSnapshot | null {
  let changed = false;
  const tasks = snapshot.tasks.map((task) => {
    if (!task.pcId) {
      changed = true;
      return { ...task, pcId };
    }
    if (task.pcId === pcId || !task.enabled) return task;
    changed = true;
    return {
      ...task,
      enabled: false,
      nextRunAt: null,
      pausedReason: "computer_changed",
    };
  });
  return changed ? { ...snapshot, tasks } : null;
}

/** Stale edits must not overwrite newer configuration (PRD A5). */
export function nextTaskVersion(
  task: Pick<ScheduledTask, "version">,
  expected: number,
): number {
  if (expected !== task.version) throw new ScheduledFault("request_conflict");
  return task.version + 1;
}

/** What a plan may show as its last outcome; in-flight states are not outcomes. */
export function settledRunStatus(
  status: ScheduledRun["status"],
): ScheduledTask["lastRunStatus"] {
  return status === "queued" ||
    status === "running" ||
    status === "waiting" ||
    status === "stopping"
    ? null
    : status;
}

/** Final failures in a row (retries excluded) before the plan pauses itself. */
export const MAX_CONSECUTIVE_FAILURES = 3;

export function nextFailureStreak(
  task: Pick<ScheduledTask, "enabled" | "consecutiveFailures">,
  run: Pick<ScheduledRun, "status" | "trigger">,
): { consecutiveFailures: number; pause: boolean } {
  // Retries never extend the streak; unknown, stopped and skipped
  // outcomes neither count nor reset it.
  const consecutiveFailures =
    run.status === "succeeded"
      ? 0
      : run.status === "failed" && run.trigger !== "retry"
        ? task.consecutiveFailures + 1
        : task.consecutiveFailures;
  return {
    consecutiveFailures,
    pause: task.enabled && consecutiveFailures >= MAX_CONSECUTIVE_FAILURES,
  };
}
