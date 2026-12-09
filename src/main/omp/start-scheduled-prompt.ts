import { replyErrorsZh } from "../../shared/locales/reply-errors";
import type { AgentState } from "../../shared/agent";
import type { ScheduledPromptResult } from "../scheduled-ports";
import type { OmpConversationOptions } from "./conversation-contract";

export type ScheduledPromptOrigin = Readonly<{ jobId: string; keepSession?: boolean }>;

export function startScheduledPrompt(
  { host, projection }: Pick<OmpConversationOptions, "host" | "projection">,
  sessionId: string,
  origin: ScheduledPromptOrigin | undefined,
  execute: () => Promise<AgentState>,
): { done: Promise<ScheduledPromptResult> } {
  const originalGeneration = projection.state(sessionId).generation;
  let accepted = false;
  let finished = false;
  let execution: Promise<AgentState>;
  const takeReport = projection.scheduledReplies.track(sessionId, origin?.jobId);
  // A follow-up borrows the user's open session. Only task-owned sessions
  // release their process when the turn ends.
  const release = () => origin?.keepSession ? undefined : host.releaseScheduledSession?.(sessionId);
  const done = new Promise<ScheduledPromptResult>((resolve, reject) => {
    const unsubscribe = projection.subscribe((state) => {
      if (state.sessionId !== sessionId || finished) return;
      if (state.busy) accepted = true;
      const rejected = state.generation !== originalGeneration && state.error === replyErrorsZh.concurrent_session_limit;
      if ((!accepted && !rejected) ||
          state.busy || !["settled", "failed", "stopped"].includes(state.status)) return;
      finished = true;
      unsubscribe();
      const report = takeReport();
      void (async () => {
        // Terminal events can precede the acknowledgement of the prompt RPC.
        await execution?.catch(() => undefined);
        if (accepted) await release();
        resolve({
          status: state.status,
          output: state.text,
          hasThinking: Boolean(state.thinkingText.trim()),
          hasToolCalls: state.turnParts.some(part => part.type === "tools" && part.ids.length > 0),
          ...(report ? { report } : {}),
          ...(state.error ? { error: state.error } : {}),
        });
      })().catch(reject);
    });
    execution = execute();
    void execution.catch(error => {
      if (finished) return;
      finished = true;
      unsubscribe();
      const report = takeReport();
      void Promise.resolve().then(release).then(() => {
        const state = projection.state(sessionId);
        if (state.status === "stopped")
          resolve({ status: "stopped", output: state.text, ...(report ? { report } : {}) });
        else reject(error);
      }).catch(reject);
    });
  });
  return { done };
}
