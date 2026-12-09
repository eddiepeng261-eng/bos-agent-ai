import {
  taskIsTerminal,
  type Attempt,
  type OrchestrationEvent,
  type TaskStatus,
} from "../../shared/orchestration";

export const LIVE_TASK_STATUSES: readonly TaskStatus[] = [
  "running",
  "validating",
  "waiting_input",
  "waiting_dependency",
  "queued",
];

export function taskIsLive(status: TaskStatus): boolean {
  return LIVE_TASK_STATUSES.includes(status);
}

/**
 * True only when the run itself was cut short. Completed and failed tasks ran
 * to an end, so their process block reports elapsed work instead of a stop.
 */
export function taskRunInterrupted(status: TaskStatus): boolean {
  return status === "cancelled" || status === "interrupted" || status === "stale";
}

export function workerStatusLabelKey(status: TaskStatus): string {
  switch (status) {
    case "queued":
      return "workers.statusQueued";
    case "running":
      return "workers.statusRunning";
    case "waiting_input":
      return "workers.statusWaitingInput";
    case "waiting_dependency":
      return "workers.statusWaitingDependency";
    case "validating":
      return "workers.statusValidating";
    case "succeeded":
      return "workers.statusSucceeded";
    case "failed":
      return "workers.statusFailed";
    case "cancelled":
      return "workers.statusCancelled";
    case "interrupted":
    case "stale":
      return "workers.statusInterrupted";
  }
}

export function taskElapsedMs(
  task: Pick<{ status: TaskStatus }, "status">,
  attempt: Pick<Attempt, "startedAt" | "endedAt"> | null,
  now = Date.now(),
): number {
  if (!attempt?.startedAt) return 0;
  const started = Date.parse(attempt.startedAt);
  if (!Number.isFinite(started)) return 0;
  const ended = taskIsTerminal(task.status) && attempt.endedAt
    ? Date.parse(attempt.endedAt)
    : now;
  return Math.max(0, (Number.isFinite(ended) ? ended : now) - started);
}

export function formatWorkerDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
}

export function taskActionLabel(task: Pick<{ status: TaskStatus; currentTool?: string | null; waitingReason?: string | null }, "status" | "currentTool" | "waitingReason">): string | null {
  if (task.currentTool) return task.currentTool;
  if (task.status === "waiting_input") return task.waitingReason ?? "approval";
  if (task.status === "waiting_dependency") return task.waitingReason ?? "dependency";
  return null;
}

/**
 * Compact per-row status text: active rows stay short ("执行中"), while waiting
 * and terminal rows carry their own description so the text alone is readable
 * without relying on color.
 */
export function taskStatusText(
  task: Pick<
    { status: TaskStatus; currentTool?: string | null; waitingReason?: string | null },
    "status" | "currentTool" | "waitingReason"
  >,
): { key: string; values?: Record<string, string> } {
  if (task.status === "waiting_input" || task.status === "waiting_dependency") {
    // The row detail already names the running tool, so the status column only
    // carries the reason when there is nothing else to show.
    if (task.currentTool) return { key: workerStatusLabelKey(task.status) };
    const reason = taskActionLabel(task);
    return reason
      ? { key: "workers.statusWaitingReason", values: { reason } }
      : { key: workerStatusLabelKey(task.status) };
  }
  return { key: workerStatusLabelKey(task.status) };
}

const START_EVENT_TYPES = new Set(["started", "queued", "running", "validating"]);
const END_EVENT_TYPES = new Set([
  "completed",
  "failed",
  "stopped",
  "cancelled",
  "interrupted",
  "root_settled",
]);

export type TaskLifecycle = {
  createdAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  /** True when the only terminal evidence is restart recovery. */
  interruptedByRestart: boolean;
};

/**
 * Derive a task's create/start/end timeline from its existing orchestration
 * events. Pure and additive: no new persisted fields, and missing events stay
 * null instead of being guessed.
 */
export function taskLifecycle(
  events: readonly OrchestrationEvent[],
  taskId: string,
): TaskLifecycle {
  let createdAt: string | null = null;
  let startedAt: string | null = null;
  let endedAt: string | null = null;
  let interruptedByRestart = false;
  for (const event of events) {
    if (event.taskId !== taskId) continue;
    if (event.type === "created") createdAt ??= event.at;
    else if (START_EVENT_TYPES.has(event.type)) startedAt ??= event.at;
    else if (END_EVENT_TYPES.has(event.type)) {
      endedAt ??= event.at;
      if (event.type === "interrupted") interruptedByRestart = true;
    }
  }
  return { createdAt, startedAt, endedAt, interruptedByRestart };
}

/**
 * The goal sentence of a delegated task, for the inline row. Objectives are
 * whole prompts, so keep the part under a Goal heading (or the first line) and
 * drop the headings, list markers and indentation around it.
 */
export function taskObjectiveLine(objective: string, maxLength = 180): string {
  const text = objective.replace(/\r\n?/g, "\n");
  const heading = /^[ \t]*#+[ \t]*(?:goal|目标)[ \t]*:?[ \t]*(.*)$/im.exec(text);
  const rest = heading ? text.slice(heading.index + heading[0].length) : text;
  // Text on the heading line itself, then the lines up to the next heading:
  // the following sections are background and acceptance, not the goal.
  const body = [heading?.[1] ?? "", rest.split(/^[ \t]*#+[ \t]/m)[0] ?? rest].join("\n");
  const line = body
    .split("\n")
    .map((item) => item.replace(/^[\s>#]*(?:[-*+]|\d+[.)])?\s*/, "").trim())
    .find(Boolean) ?? "";
  const flat = line.replace(/\s+/g, " ").trim();
  return flat.length <= maxLength ? flat : `${flat.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Prefer the task's explicit Target heading for a short, distinguishing row label. */
export function taskObjectiveTargetLine(objective: string, maxLength = 56): string {
  const text = objective.replace(/\r\n?/g, "\n");
  const heading = /^[ \t]*#+[ \t]*(?:target|目标)[ \t]*:?[ \t]*(.*)$/im.exec(text);
  if (!heading) return "";
  const rest = text.slice(heading.index + heading[0].length);
  const body = [heading[1] ?? "", rest.split(/^[ \t]*#+[ \t]/m)[0] ?? rest].join("\n");
  const line = body
    .split("\n")
    .map((item) => item.replace(/^[\s>#]*(?:[-*+]|\d+[.)])?\s*/, "").trim())
    .find(Boolean) ?? "";
  const flat = line.replace(/\s+/g, " ").trim();
  return flat.length <= maxLength ? flat : `${flat.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Task labels are derived from the existing title/objective, never the role. */
export function taskDisplayName(task: {title?: string; objective?: string}, maxLength = 40): string {
  return taskObjectiveLine(task.title ?? "", maxLength)
    || taskObjectiveTargetLine(task.objective ?? "", maxLength)
    || taskObjectiveLine(task.objective ?? "", maxLength);
}

/** The tools a task ran, oldest first. The projection records one event per
 * tool change, so this is a trajectory rather than a call count. */
export function taskToolTrail(
  events: readonly OrchestrationEvent[],
  taskId: string,
  limit = 4,
): string[] {
  const trail: string[] = [];
  for (const event of events)
    if (event.taskId === taskId && event.type === "tool" && event.detail)
      trail.push(event.detail);
  return trail.slice(-limit);
}

export type AgentActivityGroup = {
  total: number;
  live: number;
  /** Stable display order: live states first, then terminal outcomes. */
  counts: Array<{ status: TaskStatus; count: number }>;
  startedAt: number | null;
  endedAt: number | null;
};

const GROUP_ORDER: readonly TaskStatus[] = [
  "running",
  "validating",
  "waiting_input",
  "waiting_dependency",
  "queued",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
  "stale",
];

/**
 * Group a root session's tasks into the one-line summary: how many are live,
 * the stable status distribution, and the wall-clock span of the whole group.
 */
export function summarizeAgentActivity(
  tasks: ReadonlyArray<{
    status: TaskStatus;
    createdAt: string;
    updatedAt: string;
  }>,
): AgentActivityGroup {
  const counts = new Map<TaskStatus, number>();
  let live = 0;
  let startedAt: number | null = null;
  let endedAt: number | null = null;
  for (const task of tasks) {
    counts.set(task.status, (counts.get(task.status) ?? 0) + 1);
    if (taskIsLive(task.status)) live += 1;
    const created = Date.parse(task.createdAt);
    if (Number.isFinite(created))
      startedAt = startedAt === null ? created : Math.min(startedAt, created);
    const ended = Date.parse(task.updatedAt);
    if (taskIsTerminal(task.status) && Number.isFinite(ended))
      endedAt = endedAt === null ? ended : Math.max(endedAt, ended);
  }
  return {
    total: tasks.length,
    live,
    counts: GROUP_ORDER.filter((status) => counts.has(status)).map((status) => ({
      status,
      count: counts.get(status) ?? 0,
    })),
    startedAt,
    endedAt,
  };
}

/** Wall-clock span of a group: live groups run to now, finished groups stop. */
export function agentActivityElapsedMs(
  group: AgentActivityGroup,
  now = Date.now(),
): number {
  if (group.startedAt === null) return 0;
  const end = group.live > 0 || group.endedAt === null
    ? now
    : Math.max(group.endedAt, group.startedAt);
  return Math.max(0, end - group.startedAt);
}

/** Compact single-token duration for dense list rows. */
export function formatCompactDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m ${String(totalSeconds % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}
