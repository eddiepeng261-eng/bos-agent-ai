import { randomUUID } from "node:crypto";
import { taskIsTerminal, type TaskNode } from "../../shared/orchestration.js";
import { isWorkerId } from "../../shared/workers.js";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";
import type { SubagentRecord as Record } from "./subagent-storage.js";
import { createSubagentAttempt } from "./subagent-attempt.js";
import { subagentStatus as status } from "./subagent-lifecycle.js";

/** Synchronous mutations of the durable task snapshot; no IO or second cache. */
export function updateSubagentRecord(record: Record): void {
  const { workflow, tasks } = record.snapshot;
  const live = tasks.some(task => !taskIsTerminal(task.status));
  workflow.budget.taskCount = tasks.length;
  workflow.status = tasks.some(task => task.status === "waiting_input")
    ? "waiting_input"
    : live
      ? "running"
      : tasks.some(task => task.status === "interrupted")
        ? "interrupted"
        : tasks.some(task => task.status === "failed")
          ? "failed"
          : tasks.some(task => task.status === "cancelled")
            ? "cancelled"
            : "completed";
  workflow.updatedAt = new Date().toISOString();
}
export function recordSubagentEvent(
  record: Record,
  taskId: string | null,
  attemptId: string | null,
  type: string,
  detail = "",
): void {
  const events = record.snapshot.events;
  events.push({
    sequence: (events.at(-1)?.sequence ?? 0) + 1,
    at: new Date().toISOString(),
    type,
    taskId,
    attemptId,
    planRevision: record.snapshot.workflow.planRevision,
    detail: detail.slice(0, 4_000),
  });
  if (events.length > 300) events.splice(0, events.length - 300);
}

export function createSubagentTask(record: Record, event: Extract<BosagentRuntimeEvent, { type: "runtime.subagent" }>, taskId: string): TaskNode {
  const snapshot = record.snapshot;
  const now = new Date().toISOString(), attemptId = randomUUID();
  const description = event.description?.trim() ? event.description : undefined;
  const task: TaskNode = { id: taskId, workflowId: snapshot.workflow.id,
    title: description || event.task?.slice(0, 180) || record.objective.slice(0, 180),
    ...(!description ? {titleIsFallback: true} as const : {}), workerId: isWorkerId(event.agent) ? event.agent : null,
    objective: event.task || record.objective, scope: "", acceptance: [], inputRefs: [], dependsOn: [], required: true,
    policy: { readOnly: isWorkerId(event.agent) && event.agent !== "fixer", allowMcp: !isWorkerId(event.agent), permissionVersion: 0 }, status: status(event.status), waitingReason: null, currentTool: event.currentTool ?? null, sessionId: taskId, currentAttemptId: attemptId,
    idempotencyKey: taskId, planRevision: 1, expertSnapshot: null, collaborationRoleId: null, createdAt: now, updatedAt: now };
  snapshot.tasks.push(task); record.nativeIds[taskId] = event.nativeId; record.agentNames[taskId] = event.agent;
  snapshot.attempts.push(createSubagentAttempt(task, event.output));
  recordSubagentEvent(record, taskId, attemptId, "created");
  return task;
}
