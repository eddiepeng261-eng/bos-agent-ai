import { useTranslation } from "react-i18next";
import type { AgentState } from "../../shared/agent";
import type { SessionView } from "../../shared/workspace";
import { CopyableError, replyFailureDisplayKey } from "./CopyableError";
import { MessageView } from "./MessageView";
import { modelUnavailableReply } from "../../shared/model-unavailable-reply";

/** A restored result belongs to one SDK execution, not any future local run. */
export function sessionRunError(
  session: SessionView | null | undefined,
  agent: Readonly<
    Pick<AgentState, "sessionId" | "runId" | "busy" | "status" | "error" | "modelUnavailableRequestId">
  >,
  pending = false,
): string | undefined {
  if (!session) return;
  const matches = agent.sessionId === session.summary.id;
  if (matches && agent.error) return agent.error;
  if (matches && agent.modelUnavailableRequestId) return;
  if (session.previewId || pending) return;
  if (matches && agent.busy) return;
  const result = session.sdkRunResult;
  if (!session.summary.sdkFeedId || result?.status !== "failed") return;
  if (matches && agent.runId && agent.runId !== result.executionId) return;
  return result.error;
}

/** A warning about available records, never a claim that the execution itself failed. */
export function sessionProcessIncomplete(
  session: SessionView | null | undefined,
  agent: Pick<AgentState, "sessionId" | "busy">,
  pending = false,
): boolean {
  return !!(!pending && !session?.previewId &&
    !(agent.sessionId === session?.summary.id && agent.busy) &&
    session?.branch.some(entry => entry.processIncomplete));
}

export function SessionRunError({
  session,
  agent,
  pending,
  showPreparing = true,
  work = false,
}: {
  session?: SessionView | null;
  agent: Readonly<
    Pick<AgentState, "sessionId" | "runId" | "busy" | "status" | "error" | "modelUnavailableRequestId"> &
    Partial<Pick<AgentState, "editorText" | "stoppedBeforeExecution">>
  >;
  pending?: boolean;
  showPreparing?: boolean;
  work?: boolean;
}) {
  const { t } = useTranslation();
  const error = sessionRunError(session, agent, pending);
  if (!error) {
    if (session && !session.previewId) {
      const status = agent.sessionId === session.summary.id ? agent.status : "idle";
      if (status === "starting" && showPreparing) {
        return <div role="status" className="mt-3 text-sm text-secondary">
          <span className={work ? "work-current-action" : undefined}>{t("chat.status.starting")}</span>
        </div>;
      }
      const stoppedBeforeExecution = (status === "stopped" && agent.stoppedBeforeExecution) ||
        (status === "idle" && !pending && session.branch?.at(-1)?.stoppedBeforeExecution);
      const key = status === "stopped" && typeof agent.editorText === "string" ? "chat.status.stoppedUnsent"
        : stoppedBeforeExecution ? "chat.status.stoppedBeforeExecution" : null;
      if (key) return <div role="status" className="mt-3 text-sm text-secondary">{t(key)}</div>;
    }
    const incomplete = sessionProcessIncomplete(session, agent, pending);
    return incomplete ? <div role="status" className="mt-3 text-sm text-secondary">
      {t("chat.processHistoryIncomplete")}
    </div> : null;
  }
  const key = replyFailureDisplayKey(error);
  if (key === "replyErrors.concurrent_session_limit" || error === modelUnavailableReply) {
    const latest = session?.branch?.at(-1);
    if (session?.previewId || (latest?.kind === "assistant" && latest.text === error)) return null;
    return <MessageView kind="assistant" text={key ? t(key) : error} />;
  }
  return (
    <div
      role="alert"
      className={
        work
          ? "mt-3 rounded-lg border border-danger/15 bg-danger-soft px-3.5 py-3 text-[13px] leading-relaxed text-danger-soft-foreground"
          : "text-danger"
      }
    >
      <CopyableError
        message={error}
        displayMessage={key ? t(key) : undefined}
      />
    </div>
  );
}
