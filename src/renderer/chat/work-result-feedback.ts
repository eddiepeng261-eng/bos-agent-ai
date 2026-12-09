import type { AgentStateView } from "../../shared/agent";

export type WorkFeedbackRun = Pick<AgentStateView, "status" | "busy" | "finalReplyReceived">;

/** Result feedback is separate from the transient model/tool activity cue. */
export function canShowWorkResultFeedback({
  streaming, stopped, hasReplyText, hasDeliveredMedia, run, requestCount,
}: {
  streaming: boolean;
  stopped: boolean;
  hasReplyText: boolean;
  hasDeliveredMedia: boolean;
  run?: WorkFeedbackRun;
  requestCount: number;
}): boolean {
  if (streaming || stopped || (!hasReplyText && !hasDeliveredMedia)) return false;
  // Historical turns have no current-run facts. A newer run's requests must
  // not remove feedback from an already delivered historical response.
  if (!run) return true;
  if (run.busy || run.status !== "settled" || requestCount > 0) return false;
  return hasDeliveredMedia || (hasReplyText && run.finalReplyReceived !== false);
}
