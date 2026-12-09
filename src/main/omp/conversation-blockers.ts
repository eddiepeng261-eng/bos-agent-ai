import type { AgentState } from "../../shared/agent";
import type { UpdateBlocker } from "../../shared/updates";

export class ConfigurationBlockedError extends Error {
  constructor(message = "请先停止运行中的会话，再修改认证设置。") {
    super(message);
    this.name = "ConfigurationBlockedError";
  }
}

/** Reads the adapter's existing reservations and projections; owns no task state. */
export function conversationBlockers(source: {
  configuration: boolean;
  starting: ReadonlyMap<string, unknown>;
  admissions: ReadonlyMap<string, { entry: { command: { sessionId: string } } }>;
  operations: ReadonlyMap<string, unknown>;
  queue: ReadonlyMap<string, { sessionId: string }>;
  dispatching: ReadonlySet<string>;
  deferred: ReadonlyMap<string, readonly unknown[]>;
  states: Readonly<Record<string, AgentState>>;
}, includePausedFollowUps = true): UpdateBlocker[] {
  const result: UpdateBlocker[] = [];
  const add = (reason: UpdateBlocker["reason"], sessionId?: string, count = 1) => {
    const index = result.findIndex(item => item.reason === reason && item.sessionId === sessionId);
    if (index < 0) result.push({ reason, count, ...(sessionId ? { sessionId } : {}) });
    else result[index] = { ...result[index]!, count: result[index]!.count + count };
  };
  if (source.configuration) add("configuration");
  for (const id of source.starting.keys()) add("session_preparation", id);
  for (const { entry } of source.admissions.values()) add("prompt_admission", entry.command.sessionId);
  for (const id of source.operations.keys()) add("session_operation", id);
  for (const item of source.queue.values()) add("queue_admission", item.sessionId);
  for (const id of source.dispatching) add("queue_dispatch", id);
  for (const [id, queue] of source.deferred) {
    if (queue.length && (includePausedFollowUps || !source.states[id]?.queuePaused))
      add("queued_follow_up", id, queue.length);
  }
  const statuses = {
    starting: "session_starting", running: "session_running", waiting_input: "session_waiting_input",
    stopping: "session_stopping", retrying: "session_retrying", compacting: "session_compacting",
  } as const;
  for (const [id, state] of Object.entries(source.states)) {
    const reason = statuses[state.status as keyof typeof statuses];
    if (reason) add(reason, id);
    else if (state.busy) add("session_busy", id);
  }
  return result.sort((a, b) => a.reason.localeCompare(b.reason) || (a.sessionId ?? "").localeCompare(b.sessionId ?? ""));
}
