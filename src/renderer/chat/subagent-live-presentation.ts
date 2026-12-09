import type { ToolCardView as ToolCard } from "../../shared/agent";
import type { HistoryEntry } from "../../shared/workspace";
import { isWorkerTaskTool } from "../../shared/workers";

/** Match SDK entries to their exact live tools only for the current run. */
export function subagentLivePresentation(messages: readonly HistoryEntry[], tools: readonly ToolCard[]) {
  const children = tools.flatMap(tool => [
    ...(isWorkerTaskTool(tool.name) ? [tool] : []), ...(tool.subagentTools ?? []),
  ]);
  // Frozen lifecycle rows belong to their verified execution boundaries, never
  // to the live Task's call site. Only legacy entries use call-site replacement.
  const byTask = new Map(messages.flatMap(entry => entry.sdkSubagent?.liveTaskId && !entry.sdkSubagent.activity
    ? [[entry.sdkSubagent.liveTaskId, entry] as const] : []));
  const present = new Set(children.flatMap(tool => [tool.id, ...(tool.agentActivity ? [tool.agentActivity.taskCallId] : [])]));
  const finished = new Map(children.flatMap(tool => {
    const entry = byTask.get(tool.id);
    return entry && tool.status !== "running" && tool.status !== "pending" ? [[tool.id, entry] as const] : [];
  }));
  return {
    finished,
    visible: (entries: HistoryEntry[]) => entries.filter(entry => !!entry.sdkSubagent?.activity || !entry.sdkSubagent?.liveTaskId || !present.has(entry.sdkSubagent.liveTaskId)),
  };
}
