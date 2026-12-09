import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";
import type { OmpAgentProjection } from "./agent-adapter.js";
import type { OmpSubagentProjection } from "./subagent-projection.js";

/** Apply the owned child lifecycle to its transcript projection. Process
 * teardown has no per-child terminal frame, so finish those projections here. */
export function projectSubagentAgentState(
  children: OmpSubagentProjection,
  agents: OmpAgentProjection,
  event: BosagentRuntimeEvent,
): void {
  if (event.type === "runtime.subagent-stream") {
    const id = children.childSessionId(event.sessionId, event.nativeId);
    if (id) agents.ingest({ ...event.event, sessionId: id });
  } else if (event.type === "runtime.subagent") {
    const states = children.childStates(event.sessionId);
    for (const child of states) agents.seedSubagentState(child);
    const id = children.childSessionId(event.sessionId, event.nativeId);
    const child = states.find(state => state.sessionId === id);
    if (id && child?.busy && event.status === "started" && !agents.state(id).busy) {
      // Restore the accepted live owner without erasing the prior child history.
      agents.resumeSubagentState(id);
    }
    const expected = event.status === "completed" ? "settled" : event.status === "failed" ? "failed" : event.status === "aborted" ? "stopped" : null;
    // The durable task may have rejected a conflicting late terminal frame.
    // Apply its accepted outcome to the transcript, not the rejected frame.
    if (id && child && expected === child.status && (agents.state(id).busy || agents.state(id).status !== expected))
      agents.finishSubagentState(id, event.status === "completed" ? "succeeded" : event.status === "failed" ? "failed" : "cancelled");
  } else if (event.type === "runtime.status" && event.status === "interrupted") {
    for (const child of children.childStates(event.sessionId))
      if (child.sessionId && agents.state(child.sessionId).busy)
        agents.finishSubagentState(child.sessionId, "cancelled");
  }
}
