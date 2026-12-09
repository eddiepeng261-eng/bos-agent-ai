import type { Workspace as WorkspaceSnapshot } from "../../shared/workspace";
import type { SubagentRecord as Record } from "./subagent-storage";

export function associateLiveSdkEntries(records: readonly Record[], workspace: WorkspaceSnapshot): WorkspaceSnapshot {
  const current = workspace.current;
  if (!current) return workspace;
  const root = current.summary.id;
  const tasks = new Map<string, string>();
  for (const record of records) {
    if (record.snapshot.workflow.rootSessionId !== root) continue;
    for (const association of record.sdkAssociations) {
      const task = record.snapshot.tasks.find(value => value.id === association.taskId);
      if (task && task.currentAttemptId === association.attemptId && task.idempotencyKey)
        tasks.set(association.entryRecordId, task.idempotencyKey);
    }
  }
  const associate = (entries: typeof current.tree) => entries.map(entry => {
    const id = entry.sdkSubagent && tasks.get(entry.sdkSubagent.recordId);
    return id && entry.sdkSubagent ? {...entry, sdkSubagent: {...entry.sdkSubagent, liveTaskId: id}} : entry;
  });
  return {...workspace, current: {...current, tree: associate(current.tree), branch: associate(current.branch)}};
}
