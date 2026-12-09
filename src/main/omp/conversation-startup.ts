import { randomUUID } from "node:crypto";
import type { AgentState } from "../../shared/agent";
import type { UserFacingError } from "../../shared/user-error";
import { scheduledReportPrompt } from "../scheduled-run-report";
import type { ConversationCommand, OmpConversationOptions } from "./conversation-contract";
import { startupFailureReason } from "./agent-turn-state";

export function beginConversationStartup() {
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  return { cancelled: false, sent: false, done, finish };
}

export function failPromptAdmission(
  options: OmpConversationOptions,
  entry: { command: ConversationCommand; requestId: string; revision: number },
  error: unknown,
): void {
  options.projection.failAdmission(entry.command.sessionId, entry.requestId, entry.revision,
    entry.command.text, startupFailureReason(error));
}

/** A known unusable model stops this input before it becomes an SDK or OMP message. */
export async function finishUnavailableModel(
  options: OmpConversationOptions,
  command: Extract<ConversationCommand, { action: "prompt" }>,
  error: UserFacingError,
  checkCurrent: () => void,
): Promise<AgentState> {
  const { sessionId, requestId = randomUUID() } = command;
  const admission = options.projection.state(sessionId).admission;
  const assertCurrent = () => {
    checkCurrent();
    const current = options.projection.state(sessionId).admission;
    if (current?.requestId !== admission?.requestId || current?.revision !== admission?.revision)
      throw new Error("Prompt admission changed");
  };
  assertCurrent();
  const publication = options.publishModelUnavailable?.(
    sessionId, requestId, error, assertCurrent,
  ).catch(() => false);
  if (command.requestId)
    await options.clearPendingPrompt?.(sessionId, requestId).catch(() => undefined);
  const synced = await publication;
  try { assertCurrent(); }
  catch { return options.projection.state(sessionId); }

  return options.projection.failStart(sessionId, synced ? null : error.detail.reason, undefined, requestId);
}

export function promptPreview(
  command: Extract<ConversationCommand, { action: "prompt" }>,
  current: AgentState,
): NonNullable<AgentState["remotePrompt"]> {
  const prompt = current.admission ?? current.queuedMessages.find(item => item.id === command.requestId);
  return {
    requestId: command.requestId ?? randomUUID(),
    text: command.text,
    attachments: prompt?.attachments ?? [],
    folders: prompt?.folders ?? [],
  };
}

/** A rejected turn is already visible. SDK delivery follows its own outcome. */
export function finishCapacityReply(
  options: OmpConversationOptions,
  command: Extract<ConversationCommand, { action: "prompt" }>,
  rejected: AgentState,
  jobId?: string,
): void {
  const { sessionId, requestId } = command;
  const deliveryId = rejected.capacityPrompt!.requestId;
  const report = jobId ? scheduledReportPrompt(command.text) : undefined;
  const assertCurrent = () => {
    if (options.projection.state(sessionId).generation !== rejected.generation)
      throw new Error("Capacity reply was superseded");
  };
  void (async () => {
    try {
      await options.beforeDispatch?.(report ? { ...command, text: report.output } : command,
        deliveryId, assertCurrent, undefined, { generation: rejected.generation, error: rejected.error });
      assertCurrent();
      if (requestId) await options.clearPendingPrompt?.(sessionId, requestId).catch(() => undefined);
      await options.afterAccepted?.(command);
    } catch (error) {
      if (options.projection.state(sessionId).generation === rejected.generation)
        options.logFailure?.({ sessionId, operation: "prompt", stage: "beforeDispatch", requestId, error });
    }
  })().catch(() => undefined);
}
