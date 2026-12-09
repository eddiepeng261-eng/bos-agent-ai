import { randomUUID } from "node:crypto";
import { taskIsTerminal, type Attempt, type TaskNode } from "../../shared/orchestration";
import type { SubagentRecord } from "./subagent-storage";

export function createSubagentAttempt(task: TaskNode, output?: string): Attempt {
  return {id: task.currentAttemptId!, taskId: task.id, sessionId: task.sessionId!, runnerRunId: null,
    runtimeGeneration: 0, status: task.status, startedAt: task.updatedAt,
    endedAt: taskIsTerminal(task.status) ? task.updatedAt : null,
    failure: task.status === "failed" && output?.trim() ? output.slice(0, 4000) : null,
    usage: {tokens: null, cost: null}};
}

/** The Task owner has accepted a new live run of the same child. Keep the old
 * attempt and SDK association immutable; only the active attempt moves on. */
export function resumeSubagentAttempt(record: SubagentRecord, task: TaskNode): boolean {
  if (record.snapshot.attempts.length >= 80) return false;
  task.currentAttemptId = randomUUID();
  task.status = "running";
  task.updatedAt = new Date().toISOString();
  task.currentTool = null;
  task.waitingReason = null;
  delete record.outputs[task.id];
  delete record.tools[task.id];
  delete record.resultFiles[task.id];
  record.snapshot.attempts.push(createSubagentAttempt(task));
  return true;
}
