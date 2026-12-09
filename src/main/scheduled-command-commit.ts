import type { ScheduledCommandRecord, ScheduledSnapshot, ScheduledTaskResult } from "../shared/scheduled";

const MAX_COMMANDS = 500;

export type CommandCommit = {
  readonly requestId: string;
  readonly paramsHash: string;
  readonly expectedVersion?: number;
  readonly operation: NonNullable<ScheduledTaskResult["operation"]>;
  readonly createdAt: string;
};

/** Commands and the state they produced share one authoritative snapshot write. */
export function withCommandRecord(
  snapshot: ScheduledSnapshot,
  commit: CommandCommit,
): ScheduledSnapshot {
  const record: ScheduledCommandRecord = {
    requestId: commit.requestId,
    action: commit.operation.action,
    ...(commit.operation.taskId ? { taskId: commit.operation.taskId } : {}),
    ...(commit.operation.deleteId
      ? { deleteId: commit.operation.deleteId }
      : {}),
    ...(commit.expectedVersion !== undefined
      ? { expectedVersion: commit.expectedVersion }
      : {}),
    paramsHash: commit.paramsHash,
    operation: commit.operation,
    createdAt: commit.createdAt,
  };
  return {
    ...snapshot,
    commands: [
      ...snapshot.commands.filter(
        (item) => item.requestId !== record.requestId,
      ),
      record,
    ].slice(-MAX_COMMANDS),
  };
}
