import { agentStateSchema, type AgentState, type TurnPart } from "../../shared/agent.js";
import { MEMORY_RECALL_NOTICE } from "../../shared/global-memory.js";
import { replyErrorsZh } from "../../shared/locales/reply-errors.js";
import { userFacingErrorText } from "../../shared/user-error.js";

export function hasVisibleTurnParts(parts: readonly TurnPart[]): boolean {
  return parts.some(part => part.type === "tools" ? part.ids.length > 0 : part.text.length > 0 || part.thinking.length > 0);
}

export function nextTurnError(
  current: string | null,
  update: { stopReason?: "error"; error?: string; recovered?: boolean; finalReply?: boolean },
): string | null {
  if (update.stopReason === "error") return update.error ?? current ?? "本轮执行失败。";
  if (!current || current === replyErrorsZh.concurrent_session_limit) return current;
  if (current === replyErrorsZh.empty_reply) return update.finalReply ? null : current;
  return update.recovered || update.finalReply ? null : current;
}

export function finishThinking(state: AgentState): AgentState {
  if (state.thinkingStartedAt === null) return state;
  return {
    ...state,
    thinkingMs:
      state.thinkingMs + Math.max(0, Date.now() - state.thinkingStartedAt),
    thinkingStartedAt: null,
  };
}

export function clearTurnNotices(notices: AgentState["notices"]): AgentState["notices"] {
  return notices.filter(notice => typeof notice === "string" && notice !== MEMORY_RECALL_NOTICE);
}

export function appendNotice(notices: AgentState["notices"], message: AgentState["notices"][number]): AgentState["notices"] {
  return [...notices.slice(-9), message];
}

export function startupTerminalState(
  current: AgentState,
  status: "stopping" | "stopped",
  editorText = current.editorText,
  stoppedBeforeExecution?: boolean,
): AgentState {
  const busy = status === "stopping";
  return agentStateSchema.parse({
    ...current,
    sequence: current.sequence + 1,
    status,
    busy,
    runId: busy ? current.runId : null,
    runStartedAt: busy ? current.runStartedAt : null,
    editorText,
    stoppedBeforeExecution,
    ui: [],
    inFlightToolCallIds: [],
    error: null,
  });
}

export function failedStartupState(
  current: AgentState,
  reason: string | null,
  editorText?: string,
  modelUnavailableRequestId?: string,
): AgentState {
  return agentStateSchema.parse({
    ...current,
    sequence: current.sequence + 1,
    status: "failed",
    busy: false,
    runId: null,
    runStartedAt: null,
    error: reason,
    editorText: editorText ?? current.editorText,
    modelUnavailableRequestId,
    ...(modelUnavailableRequestId && {
      admission: null,
      editorText: null,
      remotePrompt: undefined,
      capacityPrompt: undefined,
    }),
  });
}

/** Startup gates can supply a user-facing reason. Invalid reasons use a fixed
 * fallback, so an unexpected value never becomes part of the transcript. */
export function startupFailureReason(error: unknown): string {
  if (!(error instanceof Error)) return "OMP prompt failed to start";
  const message = userFacingErrorText(error).trim();
  return message.length > 0 && message.length <= 500
    ? message
    : "OMP prompt failed to start";
}
