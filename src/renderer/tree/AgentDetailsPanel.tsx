import { SdkSubagentHistoryContent } from "./SdkSubagentHistory";
import { useMemo, useState } from "react";
import {
  Bot,
  CheckCircle2,
  CircleAlert,
  Clock3,
  LoaderCircle,
  Square,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { RootAgentActivityTask } from "../../shared/orchestration";
import type { AgentStateView } from "../../shared/agent";
import { taskIsTerminal } from "../../shared/orchestration";
import { subagentDelegationDescription } from "../../shared/subagent-delegation";
import {
  taskElapsedMs,
  taskRunInterrupted,
  taskDisplayName,
  workerStatusLabelKey,
} from "../chat/orchestration-presentation";
import { AssistantTurn } from "../chat/MessageView";
import { SubagentResultView } from "./SubagentResultView";
import { RawAgentResultDetails } from "./RawAgentResultDetails";
import { AssistantMessage } from "../chat/AssistantMessage";
import { AgentHistoryLoading } from "./AgentHistoryLoading";
import { AgentTaskMessage } from "./AgentTaskMessage";
import { Markdown } from "../chat/Markdown";
import { agentResultText } from "../../shared/agent-result-text";
import type { TranscriptReadingModel } from "../chat/models/transcript-reading";
import type { AssistantPart } from "../chat/tool-groups";

function statusTone(status: RootAgentActivityTask["task"]["status"]): string {
  if (status === "running" || status === "validating") return "is-live";
  if (status === "waiting_input") return "is-waiting";
  if (status === "succeeded") return "is-done";
  if (status === "failed") return "is-failed";
  return "is-muted";
}

function statusIcon(status: RootAgentActivityTask["task"]["status"]) {
  if (status === "running" || status === "validating")
    return <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />;
  if (status === "succeeded")
    return <CheckCircle2 size={13} aria-hidden="true" />;
  if (status === "failed") return <CircleAlert size={13} aria-hidden="true" />;
  return <Clock3 size={13} aria-hidden="true" />;
}

export function AgentDetailsPanel({
  entry,
  agentState,
  transcriptReading,
  showThinking,
  lastTool,
  onStop,
  sdkHistoryOwned = false,
  sdkEntry,
}: {
  entry: RootAgentActivityTask;
  agentState?: AgentStateView;
  transcriptReading: TranscriptReadingModel;
  showThinking: boolean;
  lastTool?: string;
  onStop?: () => void | Promise<void>;
  sdkHistoryOwned?: boolean;
  sdkEntry?: import("../../shared/subagent-sdk-history").SdkSubagentEntryLocator;
}) {
  const { t } = useTranslation();
  const { snapshot, task, attempt, result } = entry;
  const resultLabels = useMemo(() => ({
    checks: t("task.checksLabel"), unresolved: t("task.failureLabel"),
    modules: t("task.resultModules"), dataFlow: t("task.resultDataFlow"), dataflow: t("task.resultDataFlow"),
    designPoints: t("task.resultDesignPoints"), risks: t("task.resultRisks"),
    evidence: t("task.resultEvidence"),
  }), [t]);
  const resultText = useMemo(() => agentResultText(result?.summary ?? "", resultLabels), [result?.summary, resultLabels]);
  const previewOnly = result?.summaryTruncated ?? !!result?.summary.endsWith("\n…");
  const [stopping, setStopping] = useState(false);
  const active = !taskIsTerminal(task.status);
  // A finished task is not a stopped one: only an interrupted run may say 已停止.
  const interrupted = taskRunInterrupted(task.status);
  const detailedTool = task.currentTool && lastTool?.startsWith(`${task.currentTool} · `)
    ? lastTool : task.currentTool ?? lastTool;
  const currentTool = active ? detailedTool : undefined;
  const taskLabel = taskDisplayName(task) || t("workers.untitled");
  const agentName = sdkEntry?.agentName?.trim() || taskLabel;
  const dependencies = task.dependsOn
    .map((id) => snapshot.tasks.find((item) => item.id === id)?.title ?? id);
  const waitingReason = task.waitingReason === "approval"
    ? t("task.agentWaitingApproval")
    : task.waitingReason;
  const emptyProgress = active
    ? waitingReason || (agentState?.thinkingStartedAt !== null && agentState?.thinkingStartedAt !== undefined
      ? t("process.thinking")
      : currentTool ? t("task.agentActionWaiting", { action: currentTool, interpolation: { escapeValue: false } }) : t("process.waitingForModel"))
    : interrupted
      ? t("task.agentStoppedNoReply")
      : t("task.agentNoReply");
  const assistantParts = useMemo<AssistantPart[]>(() => {
    const parts: AssistantPart[] = [];
    for (const [index, part] of (agentState?.turnParts ?? []).entries()) {
      if (part.type === "tools") {
        const tools = part.ids.flatMap(id => {
          const tool = agentState?.tools.find(item => item.id === id);
          return tool ? [tool] : [];
        });
        if (tools.length) parts.push({ type: "tools", key: tools[0]!.id, tools });
        continue;
      }
      const key = part.messageId ?? `subagent-${task.id}-${index}`;
      if (part.thinking)
        parts.push({ type: "thinking", key: `${key}:thinking:${part.contentIndex ?? index}`, text: part.thinking });
      if (part.text) {
        const text = agentResultText(part.text, resultLabels);
        if (!previewOnly || text.trim() !== resultText.trim())
          parts.push({ type: "text", key: `${key}:text:${part.contentIndex ?? index}`, text, ...(part.timestamp ? { timestamp: part.timestamp } : {}) });
      }
    }
    if (!parts.length && agentState?.text.trim() &&
        (!previewOnly || agentResultText(agentState.text, resultLabels).trim() !== resultText.trim()))
      parts.push({ type: "text", key: `subagent-${task.id}:text`, text: agentResultText(agentState.text, resultLabels) });
    return parts;
  }, [agentState, task.id, resultLabels, previewOnly, resultText]);
  const assistantText = assistantParts
    .filter((part): part is Extract<AssistantPart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  const resultSummaryAlreadyReplied = Boolean(
    resultText.trim() && assistantText.includes(resultText.trim()),
  );
  const processParts = resultSummaryAlreadyReplied
    ? assistantParts.filter(part => part.type !== "text" || !part.text.includes(resultText.trim()))
    : assistantParts;
  const measuredElapsedMs = active ? undefined : taskElapsedMs(task, attempt) || undefined;
  const stop = async () => {
    if (!onStop || stopping) return;
    setStopping(true);
    try {
      await onStop();
    } finally {
      setStopping(false);
    }
  };

  const showSdkHistory = !active && sdkHistoryOwned;
  if (showSdkHistory && sdkEntry) {
    return (
      <SdkSubagentHistoryContent
        panel
        resource={{ rootSessionId: snapshot.workflow.rootSessionId, entry: sdkEntry }}
        transcriptReading={transcriptReading}
        showThinking={showThinking}
      />
    );
  }

  const header = (
    <header className="agent-details-header">
      <span className="agent-details-avatar">
        <Bot size={17} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="agent-details-title" title={agentName}>{agentName}</h3>
      </div>
      <div className={`agent-details-status ${statusTone(task.status)}`} role="status">
        <span className="agent-details-status-label">
          {statusIcon(task.status)}
          <span>{t(workerStatusLabelKey(task.status))}</span>
        </span>
      </div>
      {active && onStop ? (
        <button
          type="button"
          className="agent-details-stop enabled:cursor-pointer disabled:cursor-not-allowed!"
          onClick={() => void stop()}
          title={stopping ? t("workers.stopping") : t("task.stopSubtask")}
          aria-label={t("task.stopSubtaskAria", { title: task.title })}
          data-testid="agent-details-stop"
          disabled={stopping}
          aria-busy={stopping}
        >
          <Square size={12} aria-hidden="true" />
        </button>
      ) : null}
    </header>
  );

  if (showSdkHistory) {
    return (
      <div className="agent-details-panel workspace-canvas" data-testid="agent-details-panel">
        {header}
        <AgentHistoryLoading />
      </div>
    );
  }

  return (
    <div className="agent-details-panel workspace-canvas" data-testid="agent-details-panel">
      {header}
      <section className="agent-details-task" data-testid="agent-details-task">
        <AgentTaskMessage text={subagentDelegationDescription({
          title: task.title, objective: task.objective, titleIsFallback: task.titleIsFallback,
          role: sdkEntry?.role ?? task.workerId ?? "",
        }).objective} />
        {task.scope ? <div className="agent-details-objective-extra">
          <h4>{t("task.scopeLabel")}</h4><p>{task.scope}</p>
        </div> : null}
        {dependencies.length ? <div className="agent-details-objective-extra">
          <h4>{t("task.dependsLabel")}</h4><ul>{dependencies.map((title) => <li key={title}>{title}</li>)}</ul>
        </div> : null}
      </section>

      <section className="agent-details-stream" data-testid="agent-details-stream">
        {processParts.length ? (
          <AssistantTurn
            parts={processParts}
            streaming={active && Boolean(agentState?.busy)}
            stopped={interrupted}
            showThinking={showThinking}
            compactActivity
            runStartedAt={attempt?.startedAt ? Date.parse(attempt.startedAt) : null}
            processElapsedMs={measuredElapsedMs}
            readingScope={transcriptReading.scope(snapshot.workflow.rootSessionId, `subagent:${task.sessionId ?? task.id}`)}
            transcriptReading={transcriptReading}
            approvals={[]}
            showMessageMeta={false}
          />
        ) : !result?.summary.trim() ? <p className="agent-details-muted">{emptyProgress}</p> : null}
      </section>

      {(attempt?.failure || result?.unresolved.length) ? (
        <section className="agent-details-result is-error">
          <h4>{t("task.failureLabel")}</h4>
          {attempt?.failure ? <p>{attempt.failure}</p> : null}
          {result?.unresolved.map((item) => <p key={item}>{item}</p>)}
        </section>
      ) : null}

      {result ? (
        <section className="agent-details-delivery" data-testid="agent-details-delivery">
          <AssistantMessage>
            {previewOnly ? <SubagentResultView
              rootSessionId={snapshot.workflow.rootSessionId} workflowId={snapshot.workflow.id} result={result}
            /> : <div className="work-reply-content">
              <Markdown text={resultText} />
              <RawAgentResultDetails text={result.summary} />
            </div>}
            {result.checks.length ? <><h5>{t("task.checksLabel")}</h5><ul>{result.checks.map((check) => <li key={check}>{check}</li>)}</ul></> : null}
            {result.artifactRefs.length ? <p className="agent-details-muted">{t("task.artifactsCount", { count: result.artifactRefs.length })}</p> : null}
          </AssistantMessage>
        </section>
      ) : null}

    </div>
  );
}
