import { WorkOutputs } from "./WorkOutputs";
import { deliveredResults } from "./work-output-model";
import { useWorkOutputCards } from "./useWorkOutputCards";
import type { WorkProcessRun } from "./work-process-run";
import { canShowWorkResultFeedback, type WorkFeedbackRun } from "./work-result-feedback";
import { SdkMediaCard } from "./SdkMediaCard";
import { ReplyContextMenu } from "./ReplyContextMenu";
import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ConversationActivity,
  ConversationActivityFocus,
} from "./conversation-activity";
import { orderedAgentProcess, withoutAgentLifecycleNarration } from "./agent-process-presentation";
import {
  workActivityFocus,
  withoutWorkerToolParts,
} from "./work-activity-focus";
import { Markdown } from "./Markdown";
import { deliveredFilePaths } from "./file-reference-plan";
import { splitWorkerTools } from "./WorkerTaskCards";
import { AssistantMessage } from "./AssistantMessage";
import { GeneratedImages } from "./GeneratedImageView";
import {
  generatedImageActivity,
  generatedImageFailureForTools,
  generatedImagePlaceholderCount,
} from "./generated-image-preview";
import type { UiRequestView as UiRequest } from "../../shared/agent";
import {
  generatedImageFailureLocaleKey,
  type GeneratedImageIdentity,
  type GeneratedImagePreview,
  type GeneratedImageSaveResult,
} from "../../shared/generated-image";
import type { OrchestrationSnapshot } from "../../shared/orchestration";
import { taskByToolCallId } from "../../shared/orchestration";
import type { ProjectFileResource } from "../../shared/review";
import {
  assistantTurnHasReplyText,
  projectAssistantTurn,
  shouldShowNoVisibleReply,
  segmentAssistantProcess,
  visibleAssistantTextParts,
  type AssistantPart,
} from "./tool-groups";
import { TranscriptReadingModel } from "./models/transcript-reading";
import {
  DoctorFeedbackSession,
  doctorFeedbackSources,
} from "../doctor/DoctorFeedbackButton";
import { MessageMeta } from "./MessageMeta";
import {
  ProcessSegmentView,
  turnSegmentStart,
} from "./WorkProcessView";
function copyText(parts: AssistantPart[]): string {
  return parts
    .filter(
      (part): part is Extract<AssistantPart, { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text)
    .filter((text) => text.trim())
    .join("\n\n");
}

/** Work-only presentation of the existing turn projection. */
export const WorkAssistantTurn = memo(function AssistantTurn({
  parts,
  streaming,
  activityEnabled = true,
  compactActivity = false,
  activitySummary,
  activityTotals,
  showThinking,
  runStartedAt,
  processElapsedMs,
  readingScope,
  readingKey,
  transcriptReading,
  stopped = false,
  timestamp,
  approvals,
  canAddToCurrent = false,
  onAddToCurrent,
  onAddToNew,
  onOpenHttpUrl,
  onOpenFile,
  fileReferenceResource,
  workflows,
  workerLastTools,
  onOpenWorkerTask,
  onOpenSdkSubagent,
  onStopWorker,
  onStopAllWorkers,
  doctorSessionId,
  generatedImages,
  sdkAttachments = [],
  loadGeneratedImage,
  saveGeneratedImage,
  onRetryGeneratedImage,
  retryGeneratedImageDisabled,
  showMessageMeta = true,
  feedbackRun,
  processRun,
}: {
  parts: AssistantPart[];
  showThinking: boolean;
  runStartedAt?: number | null;
  /** 实测耗时：仅在已结算片段自身没有时间信息时使用。 */
  processElapsedMs?: number;
  readingScope: string;
  readingKey?: string;
  transcriptReading: TranscriptReadingModel;
  streaming?: boolean;
  /** The runtime may pause while the turn remains open (approval or stopping). */
  activityEnabled?: boolean;
  /** Work-only single activity focus and concise process presentation. */
  compactActivity?: boolean;
  activitySummary?: ReactNode;
  activityTotals?: ReactNode;
  stopped?: boolean;
  timestamp?: string;
  doctorSessionId?: string;
  approvals: readonly UiRequest[];
  canAddToCurrent?: boolean;
  onAddToCurrent?: (text: string) => void;
  onAddToNew?: (text: string) => void;
  onOpenHttpUrl?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
  workflows?: OrchestrationSnapshot[];
  workerLastTools?: Record<string, string>;
  onOpenWorkerTask?: (taskId: string, workflowId: string) => void;
  onOpenSdkSubagent?: (
    entry: import("../../shared/subagent-sdk-history").SdkSubagentEntryLocator,
  ) => void;
  onStopWorker?: (taskId: string, workflowId: string) => void;
  onStopAllWorkers?: () => void;
  sdkAttachments?: readonly import("../../shared/sdk-media").SdkMedia[];
  onPreviewSdkMedia?: (
    media: import("../../shared/sdk-media").SdkMedia,
  ) => void;
  generatedImages?: readonly GeneratedImageIdentity[];
  loadGeneratedImage?: (
    image: GeneratedImageIdentity,
  ) => Promise<GeneratedImagePreview>;
  saveGeneratedImage?: (
    image: GeneratedImageIdentity,
  ) => Promise<GeneratedImageSaveResult>;
  onRetryGeneratedImage?: () => void;
  retryGeneratedImageDisabled?: boolean;
  showMessageMeta?: boolean;
  /** Current Work run only; historical turns omit these facts. */
  feedbackRun?: WorkFeedbackRun;
  /** Identity-checked current turn facts; history omits them. */
  processRun?: WorkProcessRun;
}) {
  const { t } = useTranslation();
  // Subagent entries are process evidence: they render with the agent rows, not
  // as answer text, so the projection only sees ordinary content parts.
  const contentParts = withoutAgentLifecycleNarration(parts);
  const projected = projectAssistantTurn(
    withoutWorkerToolParts(contentParts.filter(part => part.type !== "agents")),
    !streaming,
  );
  const replyParts = visibleAssistantTextParts(
    projected.responses,
    parts.some(
      (part) =>
        part.type === "tools" &&
        part.tools.some((tool) => !!tool.subagentTools?.length),
    ),
  );
  const grouped = splitWorkerTools(
    contentParts.flatMap((part) => (part.type === "tools" ? part.tools : [])),
  );
  // Legacy entries defer to the richer runtime Task. Verified lifecycle rows
  // instead retain their separate execution boundaries and frozen phase.
  const resolvedWorkerIds = new Set<string>();
  for (const tool of grouped.workers) {
    const match = taskByToolCallId(workflows ?? [], tool.id);
    if (match) resolvedWorkerIds.add(tool.id);
  }
  const sdkAgents = parts
    .flatMap((part) => (part.type === "agents" ? part.entries : []))
    .filter((entry) => !!entry.activity || !resolvedWorkerIds.has(entry.liveTaskId ?? ""));
  const processParts = orderedAgentProcess(contentParts, projected.process, resolvedWorkerIds)
    .map((part) => stopped && part.type === "thinking" ? { ...part, active: false } : part);
  const segments = segmentAssistantProcess(processParts);
  if (segments.length === 1 && processParts.every(part => part.type === "agents"))
    segments[0]!.key = "agents";
  const processReadingKey = segments.length === 1 ? readingKey : undefined;
  const lastProcessIndex = segments.map(segment => segment.kind).lastIndexOf("process");
  const lastVisibleProcessIndex = segments.map(segment =>
    segment.kind === "process" && segment.parts.some(part =>
      part.type === "tools" || (part.type === "text" && !!part.text.trim()) ||
      (part.type === "thinking" && (showThinking || !!part.active)),
    ),
  ).lastIndexOf(true);
  const hasReplyText = assistantTurnHasReplyText(projected.responses);
  const replyText = copyText(projected.responses);
  const hasProcess = segments.length > 0 || approvals.length > 0;
  // Establish reply spacing with the first text, before the turn settles.
  const showExecutionDivider =
    (hasReplyText || !streaming) &&
    (segments.length > 0 || grouped.workers.length > 0 || sdkAgents.length > 0);
  const hasImages = (generatedImages?.length ?? 0) > 0;
  const imageTools = parts.flatMap((part) =>
    part.type === "tools" ? part.tools : [],
  );
  // The shared turn owns one model cue. Tools own their execution cues; an
  // approval/question is a paused request, not ongoing model generation.
  const activityActive =
    !!streaming &&
    activityEnabled &&
    !stopped &&
    approvals.length === 0 &&
    !imageTools.some((tool) => tool.status === "pending");
  const hasRunningTools = imageTools.some((tool) => tool.status === "running");
  const awaitingResponse = activityActive && !hasRunningTools;
  const focus = compactActivity
    ? workActivityFocus(processParts, activityActive, hasRunningTools)
    : undefined;
  const showModelActivity = !activitySummary && (!compactActivity || !focus);
  const deliveredPaths = deliveredFilePaths(imageTools);
  const { outputs: outputFiles, media: outputMedia, deliveredCopies } = useWorkOutputCards(
    deliveredResults(imageTools, fileReferenceResource?.cwd ?? "", generatedImages ?? []),
    doctorSessionId ? sdkAttachments : [],
    fileReferenceResource,
  );
  const imagePhase = generatedImageActivity(imageTools, hasImages, {
    stopped: !!stopped,
  });
  const imagePlaceholderCount = generatedImagePlaceholderCount(imageTools);
  const imageFailureKind = imagePhase === "failed" ? generatedImageFailureForTools(imageTools) : null;
  const imageFailureDetail = imageFailureKind
    ? t(generatedImageFailureLocaleKey(imageFailureKind))
    : undefined;
  const showModelReply = !(imagePhase === "failed" && !hasImages);
  return (
    <DoctorFeedbackSession.Provider value={doctorSessionId}>
      <ConversationActivity.Provider value={activityActive}>
        <ConversationActivityFocus.Provider value={focus}>
          <ReplyContextMenu
            canAddToCurrent={canAddToCurrent}
            onAddToCurrent={onAddToCurrent}
            onAddToNew={onAddToNew}
          >
            <AssistantMessage>
              {activityActive ? (
                <span role="status" className="sr-only">
                  {t(
                    compactActivity ? "workStatus.working" : "process.running",
                  )}
                </span>
              ) : null}
              <div className="w-full min-w-0 break-words">
                {lastVisibleProcessIndex < 0 ? activityTotals : null}
                {segments.map((segment, index) => (
                    <ProcessSegmentView
                      key={processReadingKey ?? segment.key}
                      segment={segment}
                      readingKey={processReadingKey}
                      sourceParts={parts}
                      workflows={workflows}
                      workerLastTools={workerLastTools}
                      onOpenWorkerTask={onOpenWorkerTask}
                      onStopWorker={onStopWorker}
                      onStopAllWorkers={onStopAllWorkers}
                      doctorSessionId={doctorSessionId}
                      onOpenSdkSubagent={onOpenSdkSubagent}
                      active={
                        !!streaming &&
                        !projected.trailingReply &&
                        index === segments.length - 1
                      }
                      activityTotals={index === lastVisibleProcessIndex ? activityTotals : undefined}
                      liveActivityPresented={!!activitySummary}
                      processRun={index === lastProcessIndex ? processRun : undefined}
                      stopped={stopped}
                      showThinking={showThinking}
                      runStartedAt={runStartedAt}
                      fallbackElapsedMs={
                        segments.length === 1 ? processElapsedMs : undefined
                      }
                      endAt={
                        (segments[index + 1]
                          ? turnSegmentStart(segments[index + 1]!)
                          : undefined) ??
                        (projected.trailingReply?.timestamp
                          ? Date.parse(projected.trailingReply.timestamp)
                          : timestamp
                            ? Date.parse(timestamp)
                            : null)
                      }
                      readingScope={readingScope}
                      transcriptReading={transcriptReading}
                      approvals={approvals}
                      onOpenHttpUrl={onOpenHttpUrl}
                      onOpenFile={onOpenFile}
                      fileReferenceResource={fileReferenceResource}
                    />
                  ),
                )}
                {awaitingResponse && showModelActivity && !replyParts.length ? (
                  <div className="conversation-model-waiting flex items-center gap-2 text-sm text-muted">
                    <span className="work-current-action">
                      {t(
                        compactActivity
                          ? "workStatus.working"
                          : processParts.some(
                                (part) =>
                                  part.type === "thinking" && part.active,
                              )
                            ? "process.thinking"
                            : "process.waitingForModel",
                      )}
                    </span>
                  </div>
                ) : null}
                {showExecutionDivider ? (
                  <div
                    aria-hidden="true"
                    className="my-2.5 border-b border-border"
                  />
                ) : null}
                {showModelReply
                  ? replyParts.map((part) => (
                      <div key={part.key} className="work-reply-content mt-2 first:mt-0">
                        <Markdown
                          text={part.text}
                          onOpenHttpUrl={onOpenHttpUrl}
                          onOpenFile={onOpenFile}
                          fileReferenceResource={fileReferenceResource}
                          deliveredPaths={deliveredPaths}
                        />
                      </div>
                    ))
                  : null}
                {!streaming && <WorkOutputs files={outputFiles} resource={fileReferenceResource}
                  onOpenFile={onOpenFile} deliveredCopies={deliveredCopies} />}
                {!streaming && doctorSessionId && outputMedia.length > 0 && (
                  <ul
                    className={`m-0 mt-2 list-none ${outputMedia.every((media) => media.type === 5) ? "message-file-attachments work-output-grid w-full" : "flex flex-wrap justify-start gap-1.5 p-0"}`}
                    aria-label={t("message.attachmentsAria")}
                  >
                    {outputMedia.map((media) => (
                      <li
                        key={media.messageId}
                        className={`min-w-0 max-w-full ${media.type === 5 ? "w-full" : ""}`}
                      >
                        <SdkMediaCard media={media} />
                      </li>
                    ))}
                  </ul>
                )}
                {stopped && (hasReplyText || hasProcess) && (
                  <p className="mt-3 text-xs text-muted">
                    {t("message.replyStopped")}
                  </p>
                )}
                <GeneratedImages
                  sessionId={doctorSessionId}
                  images={generatedImages ?? []}
                  phase={imagePhase}
                  placeholderCount={imagePlaceholderCount}
                  failureDetail={imageFailureDetail}
                  load={loadGeneratedImage}
                  save={saveGeneratedImage}
                  onRetry={imageFailureKind === "unsupported" ? undefined : onRetryGeneratedImage}
                  retryDisabled={retryGeneratedImageDisabled}
                />
                {/* 只在整轮已结束（streaming=false）且没有正文时提示。 */}
                {!hasImages &&
                !sdkAttachments.length &&
                !outputFiles.length &&
                shouldShowNoVisibleReply({
                  streaming: !!streaming,
                  hasReplyText,
                  hasProcess,
                  hasWorkers:
                    grouped.workers.length > 0 || sdkAgents.length > 0,
                }) ? (
                  <p className="mt-3 text-[13px] leading-relaxed text-muted">
                    {t(
                      stopped
                        ? "message.stoppedNoVisibleReply"
                        : "message.noVisibleReply",
                    )}
                  </p>
                ) : null}
              </div>
              {!showMessageMeta &&
              awaitingResponse &&
              showModelActivity &&
              hasReplyText ? (
                <div className="conversation-model-waiting">
                  <span className="work-current-action">
                    {t(
                      compactActivity
                        ? "workStatus.working"
                        : "process.running",
                    )}
                  </span>
                </div>
              ) : null}
              {activitySummary}
              {activityActive && (
                <span className="work-live-anchor" aria-hidden="true" />
              )}
              {showMessageMeta && !streaming ? (
                <MessageMeta
                  timestamp={timestamp}
                  elapsedMs={!streaming ? processElapsedMs : undefined}
                  text={replyText}
                  align="start"
                  streaming={streaming}
                  showActivity={showModelActivity}
                  activityLabel={
                    compactActivity ? t("workStatus.working") : undefined
                  }
                  doctorSessionId={doctorSessionId}
                  doctorSources={
                    canShowWorkResultFeedback({
                      streaming: !!streaming,
                      stopped,
                      hasReplyText:
                        showModelReply &&
                        replyParts.some((part) => !!part.text.trim()),
                      hasDeliveredMedia:
                        hasImages ||
                        (!!doctorSessionId && sdkAttachments.length > 0),
                      run: feedbackRun,
                      requestCount: approvals.length,
                    })
                      ? doctorFeedbackSources(parts)
                      : undefined
                  }
                />
              ) : null}
            </AssistantMessage>
          </ReplyContextMenu>
        </ConversationActivityFocus.Provider>
      </ConversationActivity.Provider>
    </DoctorFeedbackSession.Provider>
  );
});
