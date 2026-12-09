import { useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AssistantTurn } from "../chat/MessageView";
import { AssistantMessage } from "../chat/AssistantMessage";
import { AgentHistoryLoading } from "./AgentHistoryLoading";
import { AgentTaskMessage } from "./AgentTaskMessage";
import { subagentHistoryDelegationText } from "../../shared/subagent-delegation";
import { Markdown } from "../chat/Markdown";
import { AgentRow } from "../chat/AgentActivityRow";
import { CubeIcon } from "../ui/CubeIcon";
import { TranscriptReadingModel } from "../chat/models/transcript-reading";
import { useTranscriptDisclosure } from "../chat/use-transcript-disclosure";
import { workerStatusLabelKey } from "../chat/orchestration-presentation";
import { agentResultText } from "../../shared/agent-result-text";
import type { SdkSubagentEntryLocator } from "../../shared/subagent-sdk-history";
import {
  subagentSdkRoundQueryOptions,
  useSubagentSdkRoundInvalidation,
  type SubagentSdkRoundResource,
} from "./subagent-sdk-history-query";
import { subagentSdkPresentation } from "./subagent-sdk-history-presentation";

type HistoryProps = {
  resource: SubagentSdkRoundResource;
  transcriptReading: TranscriptReadingModel;
  showThinking: boolean;
};

type EntryBlockProps = {
  disclosure?: { model: TranscriptReadingModel; owner: string; key: string };
  rootSessionId: string;
  entries: readonly SdkSubagentEntryLocator[];
  onOpenDetails?: (entry: SdkSubagentEntryLocator) => void;
};

export function SdkSubagentEntryBlock(props: EntryBlockProps) {
  const {entries, rootSessionId, onOpenDetails} = props;
  if (!entries.length) return null;
  if (entries.every(entry => entry.activity)) {
    return <ul className="m-0 list-none p-0" data-testid="agent-activity-block">
      {entries.map(entry => <SdkSubagentEntryRow key={entry.activity!.recordId}
        entry={entry} rootSessionId={rootSessionId} onOpenDetails={onOpenDetails} enabled={false} />)}
    </ul>;
  }
  return <LegacySdkSubagentEntryBlock {...props} />;
}

function LegacySdkSubagentEntryBlock({entries, rootSessionId, onOpenDetails, disclosure}: EntryBlockProps) {
  const { t } = useTranslation();
  const [localReading] = useState(() => new TranscriptReadingModel());
  const reading = useTranscriptDisclosure(disclosure?.model ?? localReading,
    disclosure?.owner ?? rootSessionId, disclosure?.key ?? "agents", false);
  const open = reading.open;
  const [opened, setOpened] = useState(open);
  useSubagentSdkRoundInvalidation(rootSessionId, opened || open);
  return (
    <details
      className="group/agentblock mb-2.5"
      open={open}
      data-testid="sdk-agent-entries"
    >
      <summary
        ref={reading.titleRef}
        className="work-agent-summary flex cursor-pointer list-none items-center gap-1.5 rounded-md py-1 pr-1 text-[12.5px] text-muted [&::-webkit-details-marker]:hidden"
        onClick={(event) => {
          event.preventDefault();
          setOpened(true);
          reading.toggle();
        }}
      >
        <span className="work-agent-label work-agent-title font-semibold text-foreground">
          {t("workers.groupCount", { count: entries.length })}
        </span>
        <CubeIcon
          name="chevron-right"
          size={18}
          className="work-agent-caret shrink-0 transition-transform group-open/agentblock:rotate-90"
          aria-hidden="true"
        />
      </summary>
      <ul className="m-0 mt-0.5 flex list-none flex-col p-0">
        {(opened || open) &&
          entries.map((entry) => (
            <SdkSubagentEntryRow
              key={entry.activity?.recordId ?? entry.recordId}
              entry={entry}
              rootSessionId={rootSessionId}
              enabled={open}
              onOpenDetails={onOpenDetails}
            />
          ))}
      </ul>
    </details>
  );
}

function historyStatus(outcome: string | null | undefined) {
  return outcome === "completed"
    ? ("succeeded" as const)
    : outcome === "stopped"
      ? ("cancelled" as const)
      : outcome === "failed"
        ? ("failed" as const)
        : outcome === "interrupted"
          ? ("interrupted" as const)
          : undefined;
}

export function SdkSubagentEntryRow({
  entry,
  rootSessionId,
  onOpenDetails,
  enabled = true,
}: {
  entry: SdkSubagentEntryLocator;
  rootSessionId: string;
  onOpenDetails?: (entry: SdkSubagentEntryLocator) => void;
  enabled?: boolean;
}) {
  const {t} = useTranslation();
  const query = useInfiniteQuery({...subagentSdkRoundQueryOptions({rootSessionId, entry}), enabled});
  const page = query.data?.pages[0];
  const begin = query.data?.pages.flatMap(value => value.kind === "page" ? value.records : [])
    .find(record => record.kind === "round_begin");
  const status = historyStatus(entry.activity?.kind === "finished" ? entry.activity.outcome
    : entry.activity?.kind === "started" ? null : page?.kind === "page" ? page.outcome : null);
  const title = entry.agentName?.trim() || (begin?.kind === "round_begin" ? begin.agentName?.trim() : "") || t("task.agentTab");
  const statusText = entry.activity?.kind === "started" ? t("workStatus.started")
    : entry.activity?.kind === "finished" && entry.activity.outcome === "completed" ? t("workStatus.completed")
    : entry.activity?.kind === "finished" && !status ? t("workStatus.unconfirmed")
    : status ? t(workerStatusLabelKey(status))
    : query.isError || page?.kind === "unavailable" || page?.kind === "empty" ? t("task.agentHistoryUnavailable")
      : page ? t("workStatus.unconfirmed") : t("app.loading");
  return <AgentRow title={title} status={status} statusText={statusText}
    onOpenDetails={entry.threadId && onOpenDetails ? () => onOpenDetails(entry) : undefined} />;
}

export function SdkSubagentHistoryContent({
  resource,
  transcriptReading,
  showThinking,
  panel = false,
  processElapsedMs,
}: HistoryProps & {
  panel?: boolean;
  processElapsedMs?: number;
}) {
  const { t } = useTranslation();
  useSubagentSdkRoundInvalidation(resource.rootSessionId, true);
  const query = useInfiniteQuery(subagentSdkRoundQueryOptions(resource));
  const page = query.data?.pages[0];
  const history = useMemo(
    () =>
      query.data?.pages[0]?.kind === "page"
        ? subagentSdkPresentation(query.data.pages)
        : null,
    [query.data],
  );
  const unavailable =
    query.isError || page?.kind === "unavailable" || page?.kind === "empty";
  const seal = page?.kind === "page" ? page.outcome : null;
  // Until an SDK terminal record arrives, an unfinished stream is normal.
  const incomplete =
    !!history && !history.complete && !query.hasNextPage && seal !== null;
  const begin = query.data?.pages
    .flatMap((value) => (value.kind === "page" ? value.records : []))
    .find((record) => record.kind === "round_begin");
  const resultText = history?.result
    ? agentResultText(history.result.text, {
        checks: t("task.checksLabel"),
        unresolved: t("task.failureLabel"),
        modules: t("task.resultModules"),
        dataFlow: t("task.resultDataFlow"),
        dataflow: t("task.resultDataFlow"),
        designPoints: t("task.resultDesignPoints"),
        risks: t("task.resultRisks"),
        evidence: t("task.resultEvidence"),
      })
    : "";
  return (
    <div className={panel ? "agent-details-panel workspace-canvas" : undefined}>
      {panel && !unavailable && (query.isPending || page?.kind === "waiting") && (
        <AgentHistoryLoading />
      )}
      {panel && begin?.kind === "round_begin" && <AgentTaskMessage text={subagentHistoryDelegationText(begin)} />}
      {unavailable && <p>{t("task.agentHistoryUnavailable")}</p>}
      {incomplete && (
        <p>
          {page?.kind === "page" && page.incompleteReason
            ? t("task.agentHistoryIncompleteReason", {
                reason: t(`task.agentHistoryReasons.${page.incompleteReason}`),
              })
            : t("task.agentHistoryIncomplete")}
        </p>
      )}
      {/* Sealed capture gaps cannot be filled by re-reading the same bytes. */}
      {unavailable && (
        <button type="button" onClick={() => void query.refetch()}>
          {t("task.agentHistoryRetry")}
        </button>
      )}
      {query.data?.pages.some(
        (value) => value.kind === "messages" && value.unsupported > 0,
      ) && <p>{t("task.agentHistoryIncomplete")}</p>}
      {query.hasNextPage && (
        <button
          type="button"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t("task.agentHistoryLoadMore")}
        </button>)}
      {!!history?.parts.length && <section className="agent-details-stream"><AssistantTurn parts={history.parts} showThinking={showThinking} compactActivity
        stopped={seal === "stopped" || seal === "interrupted"} approvals={[]} showMessageMeta={false} processElapsedMs={processElapsedMs ?? (page?.kind === "page" ? page.elapsedMs : undefined)}
        readingScope={transcriptReading.scope(resource.rootSessionId, `sdk-subagent:${resource.entry.recordId}`)}
        transcriptReading={transcriptReading} /></section>}
      {page?.kind === "messages" && <section className="agent-details-stream">
        {[...(query.data?.pages ?? [])].reverse().flatMap(value => value.kind === "messages" ? value.messages : []).map(message =>
          message.isMe
            ? <article key={message.id} className="conversation-user-message flex w-full min-w-0 flex-col items-end">
                <section className="conversation-user-content w-max max-w-[80%] wrap-anywhere"><Markdown text={message.text} /></section>
              </article>
            : <AssistantMessage key={message.id}><div className="work-reply-content"><Markdown text={message.text} /></div></AssistantMessage>)}
      </section>}
      {resultText && <section className="agent-details-delivery"><AssistantMessage><div className="work-reply-content"><Markdown text={resultText} /></div></AssistantMessage></section>}
    </div>
  );
}
