import type { AgentState } from "../../shared/agent.js";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";
import { diagnosticsToolReference } from "../diagnostics/omp-adapter.js";
import { nextTurnError } from "./agent-turn-state.js";

type PendingToolApproval = {
  sessionId: string;
  toolCallId?: string;
  transientToolApproval?: boolean;
};

/** Own tool execution transitions, including approval and diagnostic metadata.
 * Terminal execution facts cannot be undone by a delayed start/update. A real
 * end may still complete an unknown or host-settled card with native output.
 */
export function projectRuntimeTool(
  state: AgentState,
  event: Extract<BosagentRuntimeEvent, { type: "runtime.tool" }>,
  pendingRequests: Iterable<PendingToolApproval>,
  browserArtifactId?: string,
): AgentState {
  if ((!state.busy && event.phase !== "end") || !event.callId) return state;
  const index = state.tools.findIndex(tool => tool.id === event.callId);
  const previous = state.tools[index];
  if (event.phase !== "end" && (previous?.status === "done" || previous?.status === "error")) return state;
  const approvals = [...pendingRequests].filter(request =>
    request.sessionId === event.sessionId && request.toolCallId === event.callId);
  if (event.phase === "start") {
    for (const request of approvals) request.transientToolApproval = false;
  }
  const tools = [...state.tools];
  const generation = event.origin?.processGeneration;
  const diagnosticToolRef = generation ? diagnosticsToolReference(event.callId, generation) : undefined;
  if (index < 0 && event.phase === "start") {
    tools.push({
      id: event.callId,
      name: event.name ?? "tool",
      args: event.args ?? "",
      diagnosticToolRef,
      diagnosticOrigin: "live",
      ...(event.mutationPaths ? { mutationPaths: event.mutationPaths } : {}),
      output: event.output ?? "",
      status: "running",
      startedAt: Date.now(),
      elapsedMs: 0,
    });
  } else if (previous) {
    tools[index] = {
      ...previous,
      diagnosticToolRef: previous.diagnosticToolRef ?? diagnosticToolRef,
      diagnosticOrigin: previous.diagnosticOrigin ?? "live",
      name: event.name ?? previous.name,
      args: event.args ?? previous.args,
      output: event.output ?? previous.output,
      status: event.phase === "end" ? event.isError ? "error" : "done" : approvals.length ? "pending" : "running",
      elapsedMs: Date.now() - previous.startedAt,
      ...(browserArtifactId ? {
        computerUse: { sessionId: event.sessionId, artifactId: browserArtifactId, action: "screenshot" as const },
      } : {}),
    };
  }
  return {
    ...state,
    error: nextTurnError(state.error, { recovered: true }),
    tools,
    inFlightToolCallIds: tools.filter(tool => tool.status === "running").map(tool => tool.id),
  };
}
