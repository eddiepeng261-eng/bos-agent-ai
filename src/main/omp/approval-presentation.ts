import type { AgentState } from "../../shared/agent";

/** Automatic responses remain Main-owned pending facts, never human waits.
 * Derive every public read and publication from that same pending owner. */
export function approvalPresentation(
  state: AgentState,
  pending: ReadonlyMap<string, { automatic?: boolean; transientToolApproval?: boolean }>,
): AgentState {
  const hidden = state.ui.filter(request => pending.get(request.id)?.automatic);
  if (!hidden.length) return state;
  const ids = new Set(hidden.map(request => request.id));
  const transientToolIds = new Set(
    hidden
      .filter(request => pending.get(request.id)?.transientToolApproval)
      .map(request => request.toolCallId),
  );
  const toolIds = new Set(hidden.map(request => request.toolCallId));
  const ui = state.ui.filter(request => !ids.has(request.id));
  const tools = state.tools
    .filter(tool => !transientToolIds.has(tool.id))
    .map(tool => toolIds.has(tool.id) && tool.status === "pending"
      ? { ...tool, status: "running" as const } : tool);
  return {
    ...state,
    ui,
    status: state.status === "waiting_input" && !ui.length ? "running" : state.status,
    tools,
    inFlightToolCallIds: state.inFlightToolCallIds.filter(id => !transientToolIds.has(id)),
  };
}
