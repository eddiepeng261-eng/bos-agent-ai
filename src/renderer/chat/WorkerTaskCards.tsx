import { memo, useMemo } from "react";
import type { ToolCardView as ToolCard } from "../../shared/agent";
import {
  resultForTask,
  taskByToolCallId,
  type OrchestrationSnapshot,
  type RootAgentActivityTask,
} from "../../shared/orchestration";
import { AgentActivityRow } from "./AgentActivityRow";
import { isWorkerTaskTool, parseTaskToolArgs } from "../../shared/workers";


export function splitWorkerTools(tools: ToolCard[]): {
  workers: ToolCard[];
  rest: ToolCard[];
} {
  const workers: ToolCard[] = [];
  const rest: ToolCard[] = [];
  for (const tool of tools) {
    if (isWorkerTaskTool(tool.name))
      workers.push(
        ...(tool.subagentTools?.length ? tool.subagentTools : [tool]),
      );
    else rest.push(tool);
  }
  return { workers, rest };
}

/**
 * Inline Agent activity within the process. Each row opens the right panel.
 */
export const AgentActivityBlock = memo(function AgentActivityBlock({
  tools,
  workflows,
  onOpenTask,
  onStopTask,
}: {
  tools: ToolCard[];
  workflows?: OrchestrationSnapshot[];
  lastTools?: Record<string, string>;
  onOpenTask?: (taskId: string, workflowId: string) => void;
  onStopTask?: (taskId: string, workflowId: string) => void | Promise<void>;
  onStopAll?: () => void | Promise<void>;
}) {
  const snapshots = useMemo(() => workflows ?? [], [workflows]);

  const entries = useMemo(() => {
    const rows: Array<{ key: string; agentName?: string; activity?: ToolCard["agentActivity"]; entry: RootAgentActivityTask }> = [];
    for (const tool of tools) {
      const match = taskByToolCallId(snapshots, tool.agentActivity?.taskCallId ?? tool.id);
      if (!match) continue;
      const { snapshot, task } = match;
      rows.push({
        key: tool.id,
        agentName: parseTaskToolArgs(tool.args).agentName,
        activity: tool.agentActivity,
        entry: {
          snapshot,
          task,
          attempt: task.currentAttemptId
            ? snapshot.attempts.find(
                (attempt) => attempt.id === task.currentAttemptId,
              ) ?? null
            : null,
          result: resultForTask(snapshot, task.id) ?? null,
        },
      });
    }
    return rows;
  }, [tools, snapshots]);
  if (!entries.length) return null;
  return <ul className="m-0 list-none p-0" data-testid="agent-activity-block">
    {entries.map(({key, entry, agentName, activity}) => <AgentActivityRow key={key} entry={entry} agentName={agentName} activity={activity}
      onOpenDetails={onOpenTask ? () => onOpenTask(entry.task.id, entry.task.workflowId) : undefined}
      onStop={onStopTask ? () => onStopTask(entry.task.id, entry.task.workflowId) : undefined} />)}
  </ul>;

});

/** @deprecated Use AgentActivityBlock; kept while callers migrate. */
export const WorkerTaskCards = AgentActivityBlock;
