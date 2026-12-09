import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";
import type { OrchestrationEvent, TaskNode, TaskStatus } from "../../shared/orchestration";

type NativeStatus = Extract<BosagentRuntimeEvent, {type: "runtime.subagent"}>["status"];

export const subagentStatus = (native: NativeStatus): TaskStatus => ({
  started: "running", pending: "queued", running: "running", completed: "succeeded", failed: "failed", aborted: "cancelled",
} as const)[native];

export const subagentLifecycleEventType = (native: NativeStatus): string => ({
  started: "started", pending: "queued", running: "running", completed: "completed", failed: "failed", aborted: "stopped",
})[native];

/** Event type recorded only when the user stops a child themselves. */
export const USER_STOP_EVENT = "stopped_by_user";

/** OMP keeps an aborted child's kernel alive and re-emits `started` when the
 *  parent messages it again. Reporting that resumed work as cancelled made
 *  every later child approval unfindable, so Main silently cancelled requests
 *  the user never saw. A user stop or a genuine completion stays terminal. */
export function subagentResumed(task: Pick<TaskNode, "id" | "status">, events: readonly OrchestrationEvent[], native: NativeStatus): boolean {
  if (task.status !== "cancelled" || native !== "started") return false;
  // Only this child's own abort is positive evidence. Sibling progress and
  // root settlement cannot override a user stop; evicted evidence stays closed.
  // Tool hints describe progress, not whether cancellation was user-owned.
  const last = events.filter(event => event.taskId === task.id && event.type !== "root_settled" && event.type !== "tool").at(-1);
  return last?.type === "stopped";
}
