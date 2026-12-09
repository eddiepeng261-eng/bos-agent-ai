import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TaskResult } from "../../shared/orchestration";
import { Markdown } from "../chat/Markdown";
import { agentResultText } from "../../shared/agent-result-text";
import { subagentResultQueryOptions } from "./subagent-result-query";
import { RawAgentResultDetails } from "./RawAgentResultDetails";

export function SubagentResultView({ rootSessionId, workflowId, result }: {
  rootSessionId: string;
  workflowId: string;
  result: TaskResult;
}) {
  const { t } = useTranslation();
  const query = useInfiniteQuery(subagentResultQueryOptions({
    rootSessionId, workflowId, taskId: result.taskId, attemptId: result.attemptId,
    version: result.body?.version,
  }));
  const pages = query.data?.pages.filter(page => page.kind === "page") ?? [];
  const first = pages[0], last = pages.at(-1);
  const text = pages.length ? pages.map(page => page.text).join("") : result.summary;
  const partial = pages.length ? last?.nextOffset !== null : !!result.summaryTruncated;
  // Partial JSON report envelopes can expose their available prose. Ordinary
  // Markdown stays as authored; loading indicators are outside the content.
  const source = first?.offset === 0 && partial && text.trimStart().startsWith("{") ? text + "\n…" : text;
  const body = agentResultText(source, {
    checks: t("task.checksLabel"), unresolved: t("task.failureLabel"),
    modules: t("task.resultModules"), dataFlow: t("task.resultDataFlow"), dataflow: t("task.resultDataFlow"),
    designPoints: t("task.resultDesignPoints"), risks: t("task.resultRisks"),
    evidence: t("task.resultEvidence"),
  });
  const unavailable = query.data?.pages[0]?.kind === "unavailable";
  const busy = query.isFetching;
  const retry = () => query.isFetchNextPageError ? query.fetchNextPage()
    : query.isFetchPreviousPageError ? query.fetchPreviousPage() : query.refetch();
  return (
    <div className="work-reply-content" data-testid="subagent-full-result">
      {query.hasPreviousPage ? <button type="button" className="agent-result-load" disabled={busy}
        onClick={() => void query.fetchPreviousPage()}>{t("task.resultLoadPrevious")}</button> : null}
      {first && first.offset > 0 ? <p className="agent-details-muted">{t("task.resultWindow")}</p> : null}
      <Markdown text={body} />
      <RawAgentResultDetails text={source} partial={partial} />
      {query.isPending || busy ? <p className="agent-details-muted" role="status">{t("task.resultLoading")}</p> : null}
      {unavailable || query.isError ? <div role="status">
        <p className="agent-details-muted">{t(unavailable ? "task.resultUnavailable" : "task.resultReadFailed")}</p>
        <button type="button" className="agent-result-load" disabled={busy}
          onClick={() => void retry()}>{t("task.retrySubtask")}</button>
      </div> : null}
      {query.hasNextPage ? <button type="button" className="agent-result-load" disabled={busy}
        onClick={() => void query.fetchNextPage()}>{t("task.resultLoadMore")}</button> : null}
    </div>
  );
}
