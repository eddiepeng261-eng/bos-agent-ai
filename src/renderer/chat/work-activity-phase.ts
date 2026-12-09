import type { AgentStateView } from "../../shared/agent";

/** Presentation is derived from runtime facts, never a second execution state. */
export function workActivityPhase(
  status: AgentStateView["status"],
  busy: boolean,
  requestCount: number,
): "running" | "waiting" | "failed" | null {
  if (requestCount > 0 || status === "waiting_input") return "waiting";
  if (status === "failed") return "failed";
  return busy && ["starting", "running", "retrying", "compacting"].includes(status)
    ? "running"
    : null;
}
