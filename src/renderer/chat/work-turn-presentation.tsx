import type { AgentStateView } from "../../shared/agent";
import type { ReviewReads, ReviewResource } from "../review/queries";
import { WorkActivitySummary } from "./WorkActivitySummary";

/** Assemble the current Work turn's busy-activity placement.
 * The component retains its existing query and runtime ownership. */
export function workTurnPresentation({ sessionId, agent, resource, reads }: {
  sessionId: string | undefined;
  agent: AgentStateView;
  resource: ReviewResource | null;
  reads: ReviewReads;
}) {
  return {
    renderLatestActivity: (placement: "totals" | "behavior") => (
      agent.busy || (placement === "behavior" && agent.status === "starting")
    ) ? (
      <WorkActivitySummary
        key={`${sessionId}:${agent.runId}`}
        placement={placement}
        includeToolCounts={false}
        agent={agent}
        resource={resource}
        reads={reads}
      />
    ) : null,
  };
}
