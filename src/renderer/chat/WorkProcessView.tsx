import { ProcessToolList } from "./ProcessToolList";
import { Disclosure } from "@heroui/react";
import { ProcessActionSummary } from "./ProcessActionSummary";
import { coalesceProcessToolParts } from "./process-tool-groups";
import { ProcessSummary } from "./ProcessSummary";
import type { WorkProcessRun } from "./work-process-run";
import { workDuration, workRequestStatus } from "./work-status-copy";
import { ProcessNarration } from "./ProcessNarration";
import { memo, useContext, useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ConversationActivity,
  ConversationActivityFocus,
} from "./conversation-activity";
import { Markdown } from "./Markdown";
import { AgentActivityBlock } from "./WorkerTaskCards";
import { SdkSubagentEntryBlock } from "../tree/SdkSubagentHistory";
import { groupProcessBodyItems } from "./process-body-items";
import { isWorkerTaskTool } from "../../shared/workers";
import type { OrchestrationSnapshot } from "../../shared/orchestration";
import type { SdkSubagentEntryLocator } from "../../shared/subagent-sdk-history";
import type {
  UiRequestView as UiRequest,
} from "../../shared/agent";
import type { ProjectFileResource } from "../../shared/review";
import {
  type AssistantPart,
  type AssistantTurnSegment,
  type ProcessActivityPart,
} from "./tool-groups";
import { useElapsedSince } from "./useElapsed";
import { TranscriptReadingModel } from "./models/transcript-reading";
import {
  TranscriptDisclosureScope,
  useTranscriptDisclosure,
} from "./use-transcript-disclosure";

function processPartStart(parts: readonly AssistantPart[]): number | null {
  const times = parts.flatMap((part) => {
    if (part.type === "tools")
      return part.tools
        .map((tool) => tool.startedAt)
        .filter((value) => Number.isFinite(value) && value > 0);
    if (part.type === "agents") return [];
    const value = part.timestamp ? Date.parse(part.timestamp) : Number.NaN;
    return Number.isFinite(value) ? [value] : [];
  });
  return times.length ? Math.min(...times) : null;
}

function processPartElapsed(
  parts: readonly AssistantPart[],
  boundaryAt?: number | null,
): number | undefined {
  const starts: number[] = [];
  const ends: number[] = [];
  for (const part of parts) {
    if (part.type === "tools") {
      for (const tool of part.tools) {
        if (!Number.isFinite(tool.startedAt) || tool.startedAt <= 0) continue;
        starts.push(tool.startedAt);
        ends.push(tool.startedAt + Math.max(0, tool.elapsedMs));
      }
    } else if (part.type !== "agents" && part.timestamp) {
      const value = Date.parse(part.timestamp);
      if (Number.isFinite(value)) {
        starts.push(value);
        ends.push(value);
      }
    }
  }
  if (boundaryAt != null && Number.isFinite(boundaryAt)) ends.push(boundaryAt);
  if (!starts.length || !ends.length) return undefined;
  return Math.max(0, Math.max(...ends) - Math.min(...starts));
}

export function turnSegmentStart(segment: AssistantTurnSegment): number | null {
  return processPartStart(segment.parts);
}

function formatProcessDuration(ms: number): string {
  const seconds = Math.max(1, Math.floor(ms / 1_000));
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainingSeconds = seconds % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (remainingSeconds > 0 || parts.length === 0)
    parts.push(`${remainingSeconds}s`);
  return parts.join(" ");
}

/** 后面只有等待授权的工具时，这次思考保持展开。 */
function thinkingStaysOpen(
  part: ProcessActivityPart,
  visible: readonly ProcessActivityPart[],
  live: boolean,
): boolean {
  if (!live || part.type !== "thinking") return false;
  return visible
    .slice(visible.indexOf(part) + 1)
    .every(
      (item) =>
        item.type === "tools" &&
        item.tools.every((tool) => tool.status === "pending"),
    );
}

function ThinkingActivity({
  showStatus = true,
  part,
  showThinking,
  onOpenHttpUrl,
  onOpenFile,
  fileReferenceResource,
}: {
  part: Extract<AssistantPart, { type: "thinking" }>;
  showStatus?: boolean;
  showThinking: boolean;
  /** 该思考仍是最后一项，或后面只有等待授权的工具时展开。 */
  autoOpen: boolean;
  owner: string;
  transcriptReading: TranscriptReadingModel;
  onOpenHttpUrl?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
}) {
  const { t } = useTranslation();
  const activityEnabled = useContext(ConversationActivity);
  const running = part.active && activityEnabled;
  if (!showThinking || !part.text.trim()) {
    if (!running || !showStatus) return null;
    return <div className="work-thinking-status" role="status" data-testid="thinking-status">
      <span className="work-current-action">{t("workStatus.thinking")}</span>
    </div>;
  }
  // Existing thinking events stay inside the process, in their original order.
  // The root process disclosure owns visibility; no second disclosure hides prose.
  return <div className="work-thinking-prose" data-testid="thinking-prose"
    data-active={running} aria-label={t("workStatus.reasoning")}>
    <Markdown text={part.text} onOpenHttpUrl={onOpenHttpUrl}
      onOpenFile={onOpenFile} fileReferenceResource={fileReferenceResource} />
  </div>;
}

function ProcessActivity({
  showThinkingStatus = true,
  part,
  owner,
  showThinking,
  autoOpen = false,
  transcriptReading,
  approvals,
  onOpenHttpUrl,
  onOpenFile,
  fileReferenceResource,
}: {
  part: ProcessActivityPart;
  showThinkingStatus?: boolean;
  owner: string;
  showThinking: boolean;
  autoOpen?: boolean;
  transcriptReading: TranscriptReadingModel;
  approvals: readonly UiRequest[];
  onOpenHttpUrl?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
}) {
  if (part.type === "thinking")
    return (
      <ThinkingActivity
        part={part}
        showStatus={showThinkingStatus}
        showThinking={showThinking}
        autoOpen={autoOpen}
        owner={owner}
        transcriptReading={transcriptReading}
        onOpenHttpUrl={onOpenHttpUrl}
        onOpenFile={onOpenFile}
        fileReferenceResource={fileReferenceResource}
      />
    );
  return <ProcessToolList tools={part.tools} owner={owner} transcriptReading={transcriptReading} approvals={approvals} />;
}

export const ProcessSegmentView = memo(function ProcessSegmentView({
  segment,
  readingKey,
  sourceParts,
  workflows, workerLastTools, onOpenWorkerTask, onStopWorker, onStopAllWorkers,
  doctorSessionId, onOpenSdkSubagent,
  active,
  stopped,
  processRun,
  activityTotals,
  liveActivityPresented = false,
  showThinking,
  runStartedAt,
  endAt,
  fallbackElapsedMs,
  readingScope,
  transcriptReading,
  approvals,
  onOpenHttpUrl,
  onOpenFile,
  fileReferenceResource,
}: {
  segment: Extract<AssistantTurnSegment, { kind: "process" }>;
  readingKey?: string;
  sourceParts?: readonly AssistantPart[];
  workflows?: OrchestrationSnapshot[];
  workerLastTools?: Record<string, string>;
  onOpenWorkerTask?: (taskId: string, workflowId: string) => void;
  onStopWorker?: (taskId: string, workflowId: string) => void;
  onStopAllWorkers?: () => void;
  doctorSessionId?: string;
  onOpenSdkSubagent?: (entry: SdkSubagentEntryLocator) => void;
  active: boolean;
  stopped: boolean;
  processRun?: WorkProcessRun;
  activityTotals?: ReactNode;
  liveActivityPresented?: boolean;
  showThinking: boolean;
  runStartedAt?: number | null;
  endAt?: number | null;
  /** 已结算且片段自带时间缺失时使用的实测窗口（由任务/尝试记录提供）。 */
  fallbackElapsedMs?: number;
  readingScope: string;
  transcriptReading: TranscriptReadingModel;
  approvals: readonly UiRequest[];
  onOpenHttpUrl?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
}) {
  const { t } = useTranslation();
  const tools = segment.parts.flatMap((part) =>
    part.type === "tools" ? part.tools.filter(tool => !isWorkerTaskTool(tool.name)) : [],
  );
  const thinkingParts = segment.parts.filter(
    (part): part is Extract<AssistantPart, { type: "thinking" }> =>
      part.type === "thinking" && (showThinking || !!part.active),
  );
  const activityEnabled = useContext(ConversationActivity);
  const focus = useContext(ConversationActivityFocus);
  const ownsFocus =
    focus?.kind === "tool"
      ? tools.some((tool) => tool.id === focus.id)
      : focus?.kind === "thinking" &&
        thinkingParts.some((part) => part.key === focus.key);
  const pendingApproval =
    tools.some((tool) => tool.status === "pending") ||
    (active && approvals.length > 0);
  const incomplete = tools.some(
    (tool) =>
      tool.status === "unknown" || (!active && tool.status === "running"),
  );
  const visibleParts = coalesceProcessToolParts(segment.parts, sourceParts)
    .filter(
      (part): part is AssistantPart =>
        (part.type === "text" && !!part.text.trim()) ||
        part.type === "agents" ||
        part.type === "tools" ||
        (part.type === "thinking" && (showThinking || !!part.active)),
    )
    .map((part) =>
      stopped && part.type === "thinking" ? { ...part, active: false } : part,
    );
  const turnLive = !stopped && active;
  const isActive = turnLive && !pendingApproval && !processRun;
  const activelyThinking = thinkingParts.some((part) => part.active);
  const key = `process:${readingKey ?? segment.key}`;
  const disclosure = useTranscriptDisclosure(
    transcriptReading,
    readingScope,
    key,
    focus === undefined && turnLive,
  );
  const detailsId = useId();
  const startedAt =
    processPartStart(segment.parts) ??
    (isActive ? (runStartedAt ?? null) : null);
  const elapsedNow = useElapsedSince(startedAt, isActive);
  const segmentElapsedMs = isActive
    ? undefined
    : processPartElapsed(segment.parts, endAt);
  // Some SDK history rows share a timestamp or lack tool timing. A zero span
  // between those rows does not establish the elapsed time of a settled segment.
  const elapsedMs = isActive
    ? elapsedNow
    : segmentElapsedMs || fallbackElapsedMs;
  if (!visibleParts.length) return null;
  const workTime =
    elapsedMs != null && Number.isFinite(elapsedMs)
      ? !isActive && elapsedMs < 1_000
        ? t("workStatus.underOneSecond")
        : workDuration(elapsedMs, t)
      : undefined;
  const processTime = formatProcessDuration(elapsedMs ?? 0);
  const thinking = activelyThinking && focus?.kind !== "tool";
  const failureReason = processRun?.status === "failed" ? processRun.error?.trim() : undefined;
  const label = processRun?.status === "stopping"
    ? t("workStatus.stopping")
    : processRun?.status === "failed"
      ? t("chat.status.failed")
      : focus !== undefined
      ? stopped
        ? workTime === undefined
          ? t("workStatus.stopped")
          : t("workStatus.stoppedFor", { time: workTime })
        : pendingApproval
          ? t(
              workRequestStatus(
                approvals,
                tools.some((tool) => tool.status === "pending"),
              ),
            )
          : isActive
            ? t(liveActivityPresented ? "workStatus.processFor" : thinking ? "workStatus.thinkingFor" : "workStatus.workingFor", {
                time: workTime ?? workDuration(0, t),
              })
            : workTime === undefined
              ? t(incomplete ? "workStatus.unconfirmed" : "workStatus.ended")
              : t(
                  incomplete
                    ? "workStatus.unconfirmedFor"
                    : "workStatus.elapsed",
                  { time: workTime },
                )
      : stopped
        ? t("process.stoppedFor", { time: processTime })
        : pendingApproval
          ? t("process.waitingForApproval", { time: processTime })
          : isActive
            ? t(
                activelyThinking
                  ? "process.thinkingFor"
                  : "process.processingFor",
                { time: processTime },
              )
            : t(incomplete ? "process.incompleteFor" : "process.processedFor", {
                time: processTime,
              });
  const activities = visibleParts.filter(
    (part): part is ProcessActivityPart => part.type === "thinking" || part.type === "tools",
  );
  return (
    <>
    <Disclosure.Root
      className="conversation-process work-disclosure group/process-segment mb-2 w-full min-w-0"
      isExpanded={disclosure.open}
      onExpandedChange={disclosure.toggle}
      data-testid="process-segment"
    >
      <ProcessSummary work titleRef={disclosure.titleRef} open={disclosure.open}
        detailsId={detailsId} toggle={disclosure.toggle} active={!liveActivityPresented && activityEnabled && !disclosure.open && (focus === undefined ? isActive : ownsFocus)} label={label} trailing={activityTotals}>
        <ProcessActionSummary tools={tools} />
      </ProcessSummary>
      {disclosure.present ? (
        <Disclosure.Content
          id={detailsId}
          className="work-process-list transcript-disclosure-body text-[13px] text-muted"
          inert={!disclosure.open}
          aria-hidden={!disclosure.open}
          role="region"
          aria-label={label}
          {...disclosure.bodyEvents}
        >
          <TranscriptDisclosureScope claim={disclosure.claim}>
            {groupProcessBodyItems(visibleParts).map((item) =>
              item.type === "text" ? (
                <ProcessNarration
                  key={item.part.key}
                  part={item.part}
                  owner={readingScope}
                  transcriptReading={transcriptReading}
                  onOpenHttpUrl={onOpenHttpUrl}
                  onOpenFile={onOpenFile}
                  fileReferenceResource={fileReferenceResource}
                />
              ) : item.type === "agents" ? (
                doctorSessionId ? <SdkSubagentEntryBlock key={item.part.key} entries={item.part.entries}
                  rootSessionId={doctorSessionId} onOpenDetails={onOpenSdkSubagent}
                  disclosure={{ model: transcriptReading, owner: readingScope, key: `agents:${item.part.key ?? item.part.entries[0]?.activity?.recordId ?? item.part.entries[0]?.recordId}` }} /> : null
              ) : item.type === "workers" ? (
                <AgentActivityBlock key={item.key} tools={item.tools} workflows={workflows} lastTools={workerLastTools}
                  onOpenTask={onOpenWorkerTask} onStopTask={onStopWorker} onStopAll={onStopAllWorkers} />
              ) : item.parts.map((part, index) => (
                <ProcessActivity
                  key={part.key ?? (part.type === "tools" ? part.tools[0]?.id : undefined) ?? index}
                  part={part}
                  owner={readingScope}
                  showThinking={showThinking}
                  showThinkingStatus={!liveActivityPresented}
                  autoOpen={thinkingStaysOpen(part, activities, turnLive)}
                  transcriptReading={transcriptReading}
                  approvals={approvals}
                  onOpenHttpUrl={onOpenHttpUrl}
                  onOpenFile={onOpenFile}
                  fileReferenceResource={fileReferenceResource}
                />
              )),
            )}
          </TranscriptDisclosureScope>
        </Disclosure.Content>
      ) : null}
    </Disclosure.Root>
    {failureReason ? (
      <div className="work-process-failure min-w-0 break-words whitespace-pre-wrap text-[13px] font-normal text-danger">
        {t("task.failureLabel")}{failureReason}
      </div>
    ) : null}
    </>
  );
});
