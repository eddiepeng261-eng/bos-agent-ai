import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector";
import { taskIsTerminal } from "../../shared/orchestration";
import type { ToolCard } from "../../shared/agent";
import type { SubagentRecord } from "./subagent-storage";

function owner(records: readonly SubagentRecord[], event: BosagentRuntimeEvent) {
  if (event.type !== "runtime.ui-request" || !event.nativeSubagentId) return null;
  const record = records.find(item => item.snapshot.workflow.rootSessionId === event.sessionId && Object.values(item.nativeIds).includes(event.nativeSubagentId!));
  const task = record?.snapshot.tasks.find(item => record.nativeIds[item.id] === event.nativeSubagentId);
  return record && task && !taskIsTerminal(task.status) ? {record, task} : null;
}

export function subagentApprovalTool(records: readonly SubagentRecord[], event: BosagentRuntimeEvent): ToolCard | null {
  if (event.type !== "runtime.ui-request" || !event.toolCallId || !event.toolName || !event.approvalArgs || !owner(records, event)) return null;
  return {id: event.toolCallId, name: event.toolName, args: event.approvalArgs, output: "", status: "pending", startedAt: Date.now(), elapsedMs: 0};
}

export function subagentApprovalContext(records: readonly SubagentRecord[], event: BosagentRuntimeEvent): { rootSessionId: string; workflowId: string; taskId: string; workerId: string | null; title: string } | null {
  const match = owner(records, event);
  if (!match) return null;
  return {rootSessionId: match.record.snapshot.workflow.rootSessionId, workflowId: match.record.snapshot.workflow.id,
    taskId: match.task.id, workerId: match.task.workerId, title: match.task.title};
}
