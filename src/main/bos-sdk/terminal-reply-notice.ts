import type { AgentState } from "../../shared/agent";
import { failedReplyMetadata, stoppedReplyMetadata } from "../../shared/reply-status";
import type { StepOutcome } from "./complete-steps";
import { savedRunError } from "./run-error";

export type TerminalReplyNotice = { text: string; ext: Readonly<Record<string, unknown>> };

/** Encode only safe terminal notices; process/step completion stays with its owner. */
export function terminalReplyNotice(
  outcome: StepOutcome,
  turn: { processMessages: boolean; runId?: string | null; turnId?: string; candidateText?: string },
  state?: AgentState,
  error?: string,
): TerminalReplyNotice | undefined {
  let notice: TerminalReplyNotice | undefined;
  if (outcome === "failed" || (outcome === "interrupted" && (!turn.processMessages || error))) {
    const failure = savedRunError(state?.error ?? error);
    const detail = failure && failure.code !== "execution_failed" ? `\n\n${failure.message}${failure.detail ? `\n${failure.detail}` : ""}` : "";
    notice = { text: failure?.code === "concurrent_session_limit" ? failure.message : `\n\n本轮未能完成${detail}`, ext: {
      ...failedReplyMetadata(), bosagent_result: { version: 1, run_id: turn.runId, turn_id: turn.turnId,
        status: "failed", ended_at: new Date().toISOString(), error: failure ?? { code: "execution_failed", message: "本轮执行失败。" } } } };
  }
  else if (outcome === "stopped" && (state?.stoppedBeforeExecution || !turn.processMessages)) {
    // Encryption eligibility also applies to terminal snapshot metadata.
    notice = { text: state?.stoppedBeforeExecution ? "已停止，未开始执行" : "已停止",
      ext: stoppedReplyMetadata("", state?.text ?? turn.candidateText ?? "", state?.stoppedBeforeExecution) };
  }
  return notice;
}
