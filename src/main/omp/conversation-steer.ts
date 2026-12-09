import { randomUUID } from "node:crypto";
import type { AgentState } from "../../shared/agent";
import type { DiagnosticsFields } from "../../shared/diagnostics";
import { ensureUserFacingError } from "../../shared/user-error";
import { OmpRpcRejectedError } from "../../transport/omp-rpc-client";
import type { ConversationCommand, OmpConversationOptions } from "./conversation-contract";
import { diagnosticsReference, diagnosticsOperationReference, diagnosticsRunReference, diagnosticsSessionReference } from "../diagnostics/omp-adapter";

type Steer = Extract<ConversationCommand, { action: "steer" }>;

export function queuedSteerRejection(state: AgentState, runId: string, generation: number):
  DiagnosticsFields["host.message_queue"]["reasonCode"] {
  if (!state.busy) return "not_busy";
  if (state.status === "stopping") return "stopping";
  if (state.status === "stopped") return "stopped";
  if (state.runId !== runId) return "stale_run";
  if (state.generation !== generation) return "stale_generation";
}

export function steerRunChanged() {
  return ensureUserFacingError(new Error("当前任务已改变，消息未交给模型。"), "not_started");
}

export function recordQueueEvent(options: OmpConversationOptions, sessionId: string, queueId: string,
  action: DiagnosticsFields["host.message_queue"]["action"],
  outcome: DiagnosticsFields["host.message_queue"]["outcome"],
  reasonCode?: DiagnosticsFields["host.message_queue"]["reasonCode"], operationId?: string): void {
  if (!options.hostDiagnostics) return;
  const state = options.projection.state(sessionId);
  options.hostDiagnostics.recordMessageQueue({
    sessionId: diagnosticsSessionReference(sessionId),
    ...(state.runId ? { runId: diagnosticsRunReference(state.runId) } : {}),
    ...(operationId ? { hostOperationId: diagnosticsOperationReference(operationId) } : {}),
  }, { queueId: diagnosticsReference("queue", queueId), queueRevision: state.queueRevision, action, outcome,
    ...(reasonCode ? { reasonCode } : {}) });
}

export function assertSteerTarget(command: Steer, state: AgentState): void {
  if ((command.expectedRunId !== undefined && command.expectedRunId !== state.runId) ||
      (command.expectedGeneration !== undefined && command.expectedGeneration !== state.generation) ||
      (command.expectedRunId !== undefined && (!state.busy || state.status === "stopping")))
    throw new Error("OMP target run is no longer active");
}

/** The complete steering dispatch boundary: input preparation, SDK parent,
 * target revalidation and native enqueue must all refer to the same run. */
export async function dispatchSteer(command: Steer, options: OmpConversationOptions, hooks: {
  input: NonNullable<OmpConversationOptions["prepareInput"]>;
  beforeDispatch: NonNullable<OmpConversationOptions["beforeDispatch"]>;
  record(sessionId: string, queueId: string, action: DiagnosticsFields["host.message_queue"]["action"],
    outcome: DiagnosticsFields["host.message_queue"]["outcome"],
    reason: DiagnosticsFields["host.message_queue"]["reasonCode"], operation: string): void;
}): Promise<AgentState> {
  const state = options.projection.state(command.sessionId);
  assertSteerTarget(command, state);
  if (!state.busy)
    throw ensureUserFacingError(new Error("OMP session is not currently running"), "not_started");
  if (command.mode && command.mode !== state.mode)
    throw ensureUserFacingError(new Error("Cannot change OMP permission mode during a running turn"), "not_started");
  const processCurrent = options.host.steerGuard?.(command.sessionId);
  processCurrent?.();
  const hostOperationId = randomUUID();
  let input: Awaited<ReturnType<typeof hooks.input>>;
  try { input = await hooks.input(command); }
  catch (error) { throw ensureUserFacingError(error, "not_started"); }
  const checkCurrent = () => {
    const latest = options.projection.state(command.sessionId);
    if (!latest.busy || latest.runId !== state.runId || latest.generation !== state.generation ||
        latest.mode !== state.mode || latest.status === "stopping")
      throw ensureUserFacingError(new Error("OMP running turn changed while preparing queued input"), "not_started");
    processCurrent?.();
  };
  checkCurrent();
  const queued = options.projection.queue(command.sessionId, command.action, command.text, input.message, { id: command.queueId });
  hooks.record(command.sessionId, queued, "dispatching", "succeeded", undefined, hostOperationId);
  try {
    await hooks.beforeDispatch(command, command.queueId ?? hostOperationId, checkCurrent);
    checkCurrent();
    await options.host.steer(command.sessionId, input.message, input.images,
      { ...(state.runId ? { runId: state.runId } : {}), queueId: queued, hostOperationId });
  } catch (error) {
    hooks.record(command.sessionId, queued,
      error instanceof OmpRpcRejectedError ? "native_rejected" : "dispatching",
      error instanceof OmpRpcRejectedError ? "failed" : "outcome_unknown",
      error instanceof OmpRpcRejectedError ? "native_rejected" : "transport_lost", hostOperationId);
    options.projection.removeQueued(command.sessionId, queued);
    throw error;
  }
  await options.afterAccepted?.(command).catch(() => undefined);
  return options.projection.state(command.sessionId);
}
