import { ProcessActionSummary } from "./ProcessActionSummary";
import { MessageMeta } from "./MessageMeta";
import { ConversationActivity } from "./conversation-activity";
import { ProcessSummary } from "./ProcessSummary";
import { composerInput, restoreShortcutMarkers } from "../../shared/composer-shortcuts";
import { MarkdownEditor, type MarkdownEditorHandle } from "./MarkdownEditor";

import { WorkAssistantTurn } from "./WorkAssistantTurn";
import { MessageAttachments } from "./MessageAttachments";
import { SdkMediaCard } from "./SdkMediaCard";
import { ReplyContextMenu } from "./ReplyContextMenu";
import {
  memo,
  useEffect,
  useContext,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Sparkles } from "lucide-react";
import { CubeIcon } from "../ui/CubeIcon";
import { Markdown } from "./Markdown";
import { deliveredFilePaths } from "./file-reference-plan";
import { ToolView } from "./ToolView";
import { ComputerScreenshots } from "./ComputerScreenshot";
import { AgentActivityBlock, splitWorkerTools } from "./WorkerTaskCards";
import { AssistantMessage } from "./AssistantMessage";
import { UserMessage } from "./UserMessage";
import {
  isVisualAttachment,
} from "./AttachmentMediaThumbnail";
import { GeneratedImages } from "./GeneratedImageView";
import {
  generatedImageActivity,
  generatedImageFailureForTools,
  generatedImagePlaceholderCount,
} from "./generated-image-preview";
import type { AttachmentPreviewScope } from "./attachment-preview";
import { btn, btnPrimary } from "../ui";
import type {
  UiRequestView as UiRequest,
} from "../../shared/agent";
import type {
  AttachmentPreview,
  FileAttachment,
} from "../../shared/attachments";
import {
  generatedImageFailureLocaleKey,
  type GeneratedImageIdentity,
  type GeneratedImagePreview,
  type GeneratedImageSaveResult,
} from "../../shared/generated-image";
import type { OrchestrationSnapshot } from "../../shared/orchestration";
import { SdkSubagentEntryBlock } from "../tree/SdkSubagentHistory";
import type { ProjectFileResource } from "../../shared/review";
import {
  assistantTurnHasReplyText,
  groupProcessBodyItems,
  projectAssistantTurn,
  shouldShowNoVisibleReply,
  segmentAssistantProcess,
  thinkingPreview,
  visibleAssistantTextParts,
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
import {
  DoctorFeedbackSession,
  doctorFeedbackSources,
} from "../doctor/DoctorFeedbackButton";
import type { DoctorObjectSource } from "../../shared/doctor";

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

/** 内联编辑保留消息原文。Enter 重发，Esc 取消。 */
function EditMessageComposer({
  initialText,
  withReferences,
  onOpenConversation,
  onSubmit,
  onCancel,
}: {
  initialText: string;
  withReferences: boolean;
  onOpenConversation?: (feedId: string) => void;
  onSubmit: (text: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initialText);
  const composing = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const richEditor = useRef<MarkdownEditorHandle>(null);
  useEffect(() => {
    richEditor.current?.focus({ atEnd: true });
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const canSubmit = !!value.trim();
  const submit = () => {
    const next = value.trim();
    if (!next) return;
    onSubmit(next);
  };
  return (
    <div
      className="w-full max-w-[80%] rounded-2xl border border-accent/40 bg-surface p-2.5 shadow-bubble"
      data-testid="message-edit-composer"
    >
      {withReferences ? <MarkdownEditor
        scene="message-edit"
        editorRef={richEditor}
        value={value}
        refreshKey={0}
        disabled={false}
        placeholder={t("message.editAria")}
        maxLength={100000}
        onChange={setValue}
        onOpenConversation={onOpenConversation}
        onPasteFiles={() => {}}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
        }}
      /> : <textarea
        ref={ref}
        value={value}
        rows={1}
        className="block min-h-[48px] max-h-[320px] w-full resize-none border-0 bg-transparent p-0 text-[13.5px] leading-relaxed text-foreground outline-none"
        aria-label={t("message.editAria")}
        onChange={(event) => {
          setValue(event.target.value);
          const el = event.target;
          el.style.height = "auto";
          el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
            return;
          }
          if (event.key !== "Enter" || event.shiftKey) return;
          if (
            event.nativeEvent.isComposing ||
            composing.current ||
            event.keyCode === 229
          )
            return;
          event.preventDefault();
          if (canSubmit) submit();
        }}
      />}
      <div className="mt-2 flex items-center justify-end gap-2">
        <button
          type="button"
          className={`${btn} px-3 py-1.5 text-[12px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
          onClick={onCancel}
        >
          {t("message.editCancel")}
        </button>
        <button
          type="button"
          className={`${btnPrimary} px-3 py-1.5 text-[12px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
          disabled={!canSubmit}
          data-testid="message-edit-send"
          onClick={submit}
        >
          {t("message.editSend")}
        </button>
      </div>
    </div>
  );
}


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

function turnSegmentStart(segment: AssistantTurnSegment): number | null {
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


function ThinkingActivity({
  part,
  showThinking,
  owner,
  transcriptReading,
  onOpenHttpUrl,
  onOpenFile,
  fileReferenceResource,
}: {
  part: Extract<AssistantPart, { type: "thinking" }>;
  showThinking: boolean;
  owner: string;
  transcriptReading: TranscriptReadingModel;
  onOpenHttpUrl?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
}) {
  const { t } = useTranslation();
  const open = useTranscriptDisclosure(
    transcriptReading,
    owner,
    `thinking:${part.key}`,
    true,
  );
  if (!showThinking && !part.active) return null;
  if (!showThinking && part.active)
    return (
      <div
        className="thinking-row-compact"
        role="status"
        data-testid="thinking-status"
      >
        <CubeIcon name="brain" size={18} className="thinking-row-icon" aria-hidden="true" />
        <span className="thinking-row-name process-running-label">
          {t(part.active ? "workStatus.thinking" : "workStatus.reasoning")}
        </span>
      </div>
    );
  const summary = thinkingPreview(part.text);
  return (
    <details
      className="thinking-row"
      open={open.open}
      data-testid="thinking-disclosure"
      {...open.bodyEvents}
    >
      <summary
        ref={open.titleRef}
        className="thinking-row-header transcript-row-header rounded"
        aria-label={t(
          open.open ? "process.collapseThinking" : "process.thinking",
        )}
        onClick={(event) => {
          event.preventDefault();
          open.toggle();
        }}
      >
        <CubeIcon name="brain" size={18} className="thinking-row-icon" aria-hidden="true" />
        <span
          className={`thinking-row-name${part.active ? " process-running-label" : ""}`}
        >
          {t(part.active ? "workStatus.thinking" : "workStatus.reasoning")}
        </span>
        <span className="thinking-row-summary">{summary}</span>
        <CubeIcon name="chevron-right"
          size={12}
          className="thinking-row-caret"
          aria-hidden="true"
        />
      </summary>
      {open.open ? (
        <div
          className="thinking-row-body transcript-disclosure-body"
          {...open.bodyEvents}
        >
          <Markdown
            className="thinking-prose"
            text={part.text}
            onOpenHttpUrl={onOpenHttpUrl}
            onOpenFile={onOpenFile}
            fileReferenceResource={fileReferenceResource}
          />
        </div>
      ) : null}
    </details>
  );
}

function ProcessActivity({
  part,
  owner,
  showThinking,
  transcriptReading,
  approvals,
  onOpenHttpUrl,
  onOpenFile,
  fileReferenceResource,
}: {
  part: ProcessActivityPart;
  owner: string;
  showThinking: boolean;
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
        showThinking={showThinking}
        owner={owner}
        transcriptReading={transcriptReading}
        onOpenHttpUrl={onOpenHttpUrl}
        onOpenFile={onOpenFile}
        fileReferenceResource={fileReferenceResource}
      />
    );
  return part.tools.map((tool) => (
    <div key={tool.id}>
      <ToolView
        tool={tool}
        approval={approvals.find((request) => request.toolCallId === tool.id)}
        disclosure={{ model: transcriptReading, owner, key: tool.id }}
      />
      <ComputerScreenshots tools={[tool]} />
    </div>
  ));
}

function ProcessActivityGroup({
  item,
  active,
  owner,
  showThinking,
  transcriptReading,
  approvals,
  onOpenHttpUrl,
  onOpenFile,
  fileReferenceResource,
}: {
  item: Extract<
    ReturnType<typeof groupProcessBodyItems>[number],
    { type: "activities" }
  >;
  active: boolean;
  owner: string;
  showThinking: boolean;
  transcriptReading: TranscriptReadingModel;
  approvals: readonly UiRequest[];
  onOpenHttpUrl?: (url: string) => void;
  onOpenFile?: (path: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
}) {
  const { t } = useTranslation();
  const visible = item.parts.filter(
    (part) => part.type !== "thinking" || showThinking || part.active,
  );
  const tools = visible.flatMap((part) =>
    part.type === "tools" ? part.tools : [],
  );
  const searchesOnly =
    tools.length > 0 &&
    tools.every((tool) => {
      const name = tool.name.toLowerCase().replace(/[^a-z0-9]/g, "");
      return (
        !name.endsWith("websearch") &&
        ["grep", "rg", "search", "searchfiles"].some((alias) =>
          name.endsWith(alias),
        )
      );
    });
  const includesThinking =
    tools.length > 0 && visible.some((part) => part.type === "thinking");
  const group = useTranscriptDisclosure(
    transcriptReading,
    owner,
    `activity-group:${item.key}`,
    true,
  );
  if (!visible.length) return null;
  if (visible.length === 1)
    return (
      <TranscriptDisclosureScope claim={group.claim}>
        <ProcessActivity
          part={visible[0]!}
          owner={owner}
          showThinking={showThinking}
          transcriptReading={transcriptReading}
          approvals={approvals}
          onOpenHttpUrl={onOpenHttpUrl}
          onOpenFile={onOpenFile}
          fileReferenceResource={fileReferenceResource}
        />
      </TranscriptDisclosureScope>
    );
  return (
    <details
      className="group/activity my-1.5 w-full min-w-0 text-[13px]"
      open={group.open}
      data-testid="process-activity-group"
    >
      <summary
        ref={group.titleRef}
        className="process-summary-row flex min-h-[26px] w-full min-w-0 cursor-pointer list-none items-center gap-[5px] rounded py-0.5 text-left font-medium text-muted outline-none select-none [&::-webkit-details-marker]:hidden [&::marker]:hidden"
        onClick={(event) => {
          event.preventDefault();
          group.toggle();
        }}
      >
        <Sparkles size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">
          {tools.length
            ? t(
                searchesOnly
                  ? "process.searchCount"
                  : "process.activityToolCount",
                {
                  count: tools.length,
                },
              )
            : t("process.thinkingOnly")}
        </span>
        {includesThinking ? (
          <span className="shrink-0 text-[11.5px] font-normal text-muted">
            {t("process.includesThinking")}
          </span>
        ) : null}
        {active ? (
          <span className="shrink-0 text-[11.5px] font-normal text-muted">
            {t("process.running")}
          </span>
        ) : null}
        <CubeIcon name="chevron-right"
          size={13}
          className="ml-auto shrink-0 text-muted transition-transform duration-150 group-open/activity:rotate-90"
          aria-hidden="true"
        />
      </summary>
      {group.open ? (
        <div
          className="transcript-disclosure-body mt-[3px] mb-1.5"
          {...group.bodyEvents}
        >
          <TranscriptDisclosureScope claim={group.claim}>
            {visible.map((part) => (
              <ProcessActivity
                key={
                  part.key ??
                  (part.type === "tools" ? part.tools[0]?.id : "thinking")
                }
                part={part}
                owner={owner}
                showThinking={showThinking}
                transcriptReading={transcriptReading}
                approvals={approvals}
                onOpenHttpUrl={onOpenHttpUrl}
                onOpenFile={onOpenFile}
                fileReferenceResource={fileReferenceResource}
              />
            ))}
          </TranscriptDisclosureScope>
        </div>
      ) : null}
    </details>
  );
}

const ProcessSegmentView = memo(function ProcessSegmentView({
  segment,
  active,
  stopped,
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
  doctorSessionId, workflows, workerLastTools, onOpenWorkerTask, onOpenSdkSubagent, onStopWorker, onStopAllWorkers,
}: {
  segment: Extract<AssistantTurnSegment, { kind: "process" }>;
  active: boolean;
  stopped: boolean;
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
  doctorSessionId?: string;
  workflows?: OrchestrationSnapshot[];
  workerLastTools?: Record<string, string>;
  onOpenWorkerTask?: (taskId: string, workflowId: string) => void;
  onOpenSdkSubagent?: (entry: import("../../shared/subagent-sdk-history").SdkSubagentEntryLocator) => void;
  onStopWorker?: (taskId: string, workflowId: string) => void;
  onStopAllWorkers?: () => void;
}) {
  const { t } = useTranslation();
  const tools = segment.parts.flatMap((part) =>
    part.type === "tools" ? part.tools : [],
  );
  const thinkingParts = segment.parts.filter(
    (part): part is Extract<AssistantPart, { type: "thinking" }> =>
      part.type === "thinking" && (showThinking || !!part.active),
  );
  const activityEnabled = useContext(ConversationActivity);
  const pendingApproval = tools.some((tool) => tool.status === "pending") || (active && approvals.length > 0);
  const visibleParts = segment.parts
    .filter(
      (part) =>
        (part.type === "text" && !!part.text.trim()) ||
        part.type === "tools" ||
        part.type === "agents" ||
        (part.type === "thinking" && (showThinking || !!part.active)),
    )
    .map((part) =>
      stopped && part.type === "thinking" ? { ...part, active: false } : part,
    );
  const turnLive = !stopped && active;
  const isActive = turnLive && !pendingApproval;
  const activelyThinking = thinkingParts.some((part) => part.active);
  const key = `process:${segment.key}`;
  const disclosure = useTranscriptDisclosure(
    transcriptReading,
    readingScope,
    key,
    true,
  );
  const detailsId = useId();
  const startedAt =
    processPartStart(segment.parts) ??
    (isActive ? (runStartedAt ?? null) : null);
  const elapsedNow = useElapsedSince(startedAt, isActive);
  // 结算后读的是 SDK 历史：其中的工具卡片没有开始时间与耗时，按片段推导
  // 只能得到 undefined（显示成 1s）。此时回落到任务自身记录的实测窗口。
  const elapsedMs =
    (isActive ? elapsedNow : processPartElapsed(segment.parts, endAt)) ??
    (isActive ? undefined : fallbackElapsedMs);
  if (!visibleParts.length) return null;
  const seconds = elapsedMs ?? 0;
  const processTime = formatProcessDuration(seconds);
  const label = stopped
    ? t("process.stoppedFor", { time: processTime })
    : pendingApproval
      ? t("process.waitingForApproval", { time: processTime })
      : isActive
        ? t(
            activelyThinking ? "process.thinkingFor" : "process.processingFor",
            { time: processTime },
          )
        : t("process.processedFor", { time: processTime });
  const bodyItems = groupProcessBodyItems(visibleParts);
  return (
    <details
      className="conversation-process group/process-segment mb-2 w-full min-w-0"
      open={disclosure.open}
      data-testid="process-segment"
    >
      <ProcessSummary titleRef={disclosure.titleRef} open={disclosure.open}
        detailsId={detailsId} toggle={disclosure.toggle} active={activityEnabled && isActive && !disclosure.open} label={label}>
        <ProcessActionSummary tools={tools} />
      </ProcessSummary>
      {disclosure.open ? (
        <div
          id={detailsId}
          className="transcript-disclosure-body text-[13px] text-muted"
          {...disclosure.bodyEvents}
        >
          <TranscriptDisclosureScope claim={disclosure.claim}>
            {bodyItems.map((item) =>
              item.type === "text" ? (
                <div key={item.part.key} className="process-narration-plain">
                  <Markdown
                    text={item.part.text}
                    onOpenHttpUrl={onOpenHttpUrl}
                    onOpenFile={onOpenFile}
                    fileReferenceResource={fileReferenceResource}
                  />
                </div>
              ) : item.type === "agents" ? (
                doctorSessionId ? <SdkSubagentEntryBlock key={item.part.key} entries={item.part.entries}
                  rootSessionId={doctorSessionId} onOpenDetails={onOpenSdkSubagent} /> : null
              ) : item.type === "workers" ? (
                <AgentActivityBlock key={item.key} tools={item.tools} workflows={workflows} lastTools={workerLastTools}
                  onOpenTask={onOpenWorkerTask} onStopTask={onStopWorker} onStopAll={onStopAllWorkers} />
              ) : (
                <ProcessActivityGroup
                  key={item.key}
                  item={item}
                  active={isActive && item === bodyItems.at(-1)}
                  owner={readingScope}
                  showThinking={showThinking}
                  transcriptReading={transcriptReading}
                  approvals={approvals}
                  onOpenHttpUrl={onOpenHttpUrl}
                  onOpenFile={onOpenFile}
                  fileReferenceResource={fileReferenceResource}
                />
              ),
            )}
          </TranscriptDisclosureScope>
        </div>
      ) : null}
    </details>
  );
});

export const MessageView = memo(function MessageView({
  kind,
  text,
  referenceRanges,
  onOpenConversation,
  attachments = [],
  folders = [],
  unavailableFolders = [],
  sdkMedia,
  timestamp,
  onPreviewAttachment,
  loadAttachmentPreview,
  attachmentPreviewScope,
  canEdit,
  editing,
  entryId,
  onEditStart,
  onEditSubmit,
  onEditCancel,
  onOpenHttpUrl,
  doctorSessionId,
  diagnosticSource,
  onOpenFile,
  fileReferenceResource,
}: {
  kind: string;
  text: string;
  referenceRanges?: import("../../shared/composer-shortcuts").ConversationReferenceRanges;
  onOpenConversation?: (feedId: string) => void;
  attachments?: FileAttachment[];
  /** Local folder references shown with the same user message. */
  folders?: import("../../shared/attachments").FolderAttachment[];
  /** Folder ids whose local mapping is gone; rendered as unavailable. */
  unavailableFolders?: string[];
  sdkMedia?: import("../../shared/sdk-media").SdkMedia;
  onPreviewSdkMedia?: (media: import("../../shared/sdk-media").SdkMedia) => void;
  timestamp?: string;
  onPreviewAttachment?: (attachment: FileAttachment) => void;
  loadAttachmentPreview?: (
    attachment: FileAttachment,
  ) => Promise<AttachmentPreview>;
  attachmentPreviewScope?: AttachmentPreviewScope;
  /** 悬停时是否展示编辑入口（用户消息、非预览、非忙碌）。 */
  canEdit?: boolean;
  /** 当前是否处于内联编辑态：气泡替换为编辑框。 */
  editing?: boolean;
  /** 编辑回调的操作对象：当前消息的会话条目 ID。 */
  entryId?: string;
  onEditStart?: (entryId: string) => void;
  onEditSubmit?: (
    entryId: string,
    text: string,
    attachments: FileAttachment[],
  ) => void;
  onEditCancel?: (entryId: string) => void;
  onOpenHttpUrl?: (url: string) => void;
  doctorSessionId?: string;
  diagnosticSource?: DoctorObjectSource;
  onOpenFile?: (path: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
}) {
  const { t } = useTranslation();
  const isUser = kind === "user";
  const input = isUser && !referenceRanges ? composerInput(text) : undefined;
  const displayText = input?.text ?? text;
  const displayReferences = referenceRanges ?? input?.referenceRanges;
  const showEditor =
    isUser && editing && !!entryId && !!onEditSubmit && !!onEditCancel;
  // 用户消息默认收起：内容超过上限时截断并显示“显示更多”，由用户手动展开。
  // 展开期间不重新测量，保持开关可见；回到收起后再按当前文本重新判断。
  const [userExpanded, setUserExpanded] = useState(false);
  const [userOverflow, setUserOverflow] = useState(false);
  const userClampRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!isUser || showEditor || userExpanded) return;
    const el = userClampRef.current;
    if (!el) return;
    setUserOverflow(el.scrollHeight > el.clientHeight + 1);
  }, [isUser, showEditor, userExpanded, displayText]);
  if (kind === "custom_message") {
    if (!text.trim()) return null;
    return (
      <aside
        role="note"
        aria-label={t("message.customMessage")}
        className="conversation-custom-message group mb-3 w-full min-w-0 self-stretch"
      >
        <div className="flex min-w-0 gap-2.5 rounded-xl border border-border border-l-2 border-l-accent/50 bg-background px-3.5 py-3 text-[12.5px] text-foreground">
          <CubeIcon name="chat"
            size={15}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-accent"
          />
          <div className="min-w-0 flex-1 wrap-anywhere">
            {text ? (
              <Markdown
                text={text}
                onOpenHttpUrl={onOpenHttpUrl}
                onOpenFile={onOpenFile}
                fileReferenceResource={fileReferenceResource}
              />
            ) : null}
          </div>
        </div>
        <MessageMeta
          timestamp={timestamp}
          text={text}
          align="start"
          doctorSessionId={doctorSessionId}
          doctorSources={diagnosticSource ? [diagnosticSource] : []}
        />
      </aside>
    );
  }
  if (kind === "compaction" || kind === "branch_summary") {
    // 自动压缩/分支摘要：给模型的上下文，不是对话内容；
    // 折叠呈现，保留可查性但不打断聊天流。
    return (
      <article className="mb-3 w-full min-w-0 self-stretch">
        <details className="rounded-xl border border-border bg-background px-3.5 py-2.5 text-[12.5px] text-muted">
          <summary className="cursor-pointer select-none text-[12px] font-medium text-muted">
            {kind === "compaction"
              ? t("message.compactionSummary")
              : t("message.branchSummary")}
          </summary>
          {text ? (
            <div className="mt-2 wrap-anywhere">
              <Markdown
                text={text}
                onOpenHttpUrl={onOpenHttpUrl}
                onOpenFile={onOpenFile}
                fileReferenceResource={fileReferenceResource}
              />
            </div>
          ) : null}
        </details>
      </article>
    );
  }
  const body = (
    <>
      {!isUser && kind !== "assistant" && (
        <header className="mb-2 flex items-center gap-2 text-[11px] font-normal text-muted">
          {kind}
        </header>
      )}
      {isUser && (
        <MessageAttachments
          attachments={attachments.filter(isVisualAttachment)}
          onPreview={onPreviewAttachment}
          loadPreview={loadAttachmentPreview}
          previewScope={attachmentPreviewScope}
          placement="top"
        />
      )}
      {sdkMedia && doctorSessionId && !attachments.length && <SdkMediaCard media={sdkMedia} />}
      {showEditor ? (
        <EditMessageComposer
          initialText={restoreShortcutMarkers(displayText, displayReferences)}
          withReferences={!!displayReferences?.length}
          onOpenConversation={onOpenConversation}
          onSubmit={(next) => onEditSubmit!(entryId!, next, attachments)}
          onCancel={() => onEditCancel!(entryId!)}
        />
      ) : text ? (
        isUser ? (
          <div
            className={`conversation-user-content w-max max-w-[80%] wrap-anywhere${displayReferences ? " conversation-user-content-reference" : ""}`}
          >
            <div
              ref={userClampRef}
              className={`conversation-user-content-clamp${userExpanded ? "" : " is-collapsed"}${userOverflow && !userExpanded ? " is-faded" : ""}`}
            >
              <Markdown
                text={displayText}
                referenceRanges={displayReferences}
                onOpenConversation={onOpenConversation}
                onAccent={isUser}
                onOpenHttpUrl={onOpenHttpUrl}
                onOpenFile={onOpenFile}
                fileReferenceResource={fileReferenceResource}
              />
            </div>
            {userOverflow ? (
              <button
                type="button"
                className={`conversation-user-content-toggle${userExpanded ? " is-expanded" : ""}`}
                aria-expanded={userExpanded}
                onClick={() => setUserExpanded((value) => !value)}
              >
                {userExpanded ? t("message.showLess") : t("message.showMore")}
                <CubeIcon name="chevron-down" size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : (
          <div className="conversation-answer-text w-full min-w-0 wrap-anywhere">
            <Markdown
              text={displayText}
              referenceRanges={displayReferences}
              onOpenConversation={onOpenConversation}
              onAccent={isUser}
              onOpenHttpUrl={onOpenHttpUrl}
              onOpenFile={onOpenFile}
              fileReferenceResource={fileReferenceResource}
            />
          </div>
        )
      ) : null}
      {isUser && (
        <MessageAttachments
          attachments={attachments.filter(
            (attachment) => !isVisualAttachment(attachment),
          )}
          folders={folders}
          unavailableFolders={unavailableFolders}
          onPreview={onPreviewAttachment}
        />
      )}
    </>
  );
  return isUser ? (
    <UserMessage
      attachments={attachments}
      onPreview={onPreviewAttachment}
      onEdit={onEditStart}
      entryId={entryId}
    >
      {body}
      <MessageMeta
        timestamp={timestamp}
        text={displayText}
        align="end"
        canEdit={!showEditor ? canEdit : false}
        onEditStart={() => onEditStart?.(entryId ?? "")}
        doctorSessionId={doctorSessionId}
        doctorSources={diagnosticSource ? [diagnosticSource] : []}
      />
    </UserMessage>
  ) : kind === "assistant" ? (
    <AssistantMessage>{body}{!(sdkMedia && !text.trim()) && <MessageMeta timestamp={timestamp} text={text} align="start"
      doctorSessionId={doctorSessionId} doctorSources={diagnosticSource ? [diagnosticSource] : []} />}</AssistantMessage>
  ) : (
    <article className="conversation-history-message group mb-3 flex w-full min-w-0 flex-col self-stretch">
      <div className="w-full min-w-0 rounded-xl bg-surface px-4 py-3.5 shadow-card">
        {body}
      </div>
      <MessageMeta
        timestamp={timestamp}
        text={text}
        align="start"
        doctorSessionId={doctorSessionId}
        doctorSources={diagnosticSource ? [diagnosticSource] : []}
      />
    </article>
  );
});

const ChatAssistantTurn = memo(function AssistantTurn({
  parts,
  streaming,
  activityEnabled = true,
  showThinking,
  runStartedAt,
  processElapsedMs,
  readingScope,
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
}: {
  parts: AssistantPart[];
  showThinking: boolean;
  runStartedAt?: number | null;
  /** 实测耗时：仅在已结算片段自身没有时间信息时使用。 */
  processElapsedMs?: number;
  readingScope: string;
  transcriptReading: TranscriptReadingModel;
  streaming?: boolean;
  activityEnabled?: boolean;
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
  onOpenSdkSubagent?: (entry: import("../../shared/subagent-sdk-history").SdkSubagentEntryLocator) => void;
  onStopWorker?: (taskId: string, workflowId: string) => void;
  onStopAllWorkers?: () => void;
  sdkAttachments?: readonly import("../../shared/sdk-media").SdkMedia[];
  onPreviewSdkMedia?: (media: import("../../shared/sdk-media").SdkMedia) => void;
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
}) {
  const { t } = useTranslation();
  const contentParts = parts;
  const projected = projectAssistantTurn(contentParts, !streaming);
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
  const processParts: AssistantPart[] = projected.process
    .map((part) =>
      stopped && part.type === "thinking" ? { ...part, active: false } : part,
    );
  const segments = segmentAssistantProcess(processParts);
  const sdkAgents = parts
    .flatMap((part) => (part.type === "agents" ? part.entries : []));
  const hasReplyText = assistantTurnHasReplyText(projected.responses);
  const replyText = copyText(projected.responses);
  const hasProcess =
    segments.length > 0 || approvals.length > 0;
  // Establish reply spacing with the first text, before the turn settles.
  const showExecutionDivider =
    (hasReplyText || !streaming) &&
    (segments.length > 0 ||
      grouped.workers.length > 0 ||
      sdkAgents.length > 0);
  const hasImages = (generatedImages?.length ?? 0) > 0;
  const imageTools = parts.flatMap((part) =>
    part.type === "tools" ? part.tools : [],
  );
  const deliveredPaths = deliveredFilePaths(imageTools);
  const imagePhase = generatedImageActivity(imageTools, hasImages, {
    stopped: !!stopped,
  });
  const imagePlaceholderCount = generatedImagePlaceholderCount(imageTools);
  const imageFailureKind = imagePhase === "failed" ? generatedImageFailureForTools(imageTools) : null;
  const imageFailureDetail = imageFailureKind
    ? t(generatedImageFailureLocaleKey(imageFailureKind))
    : undefined;
  const activityActive = !!streaming && activityEnabled && !stopped && approvals.length === 0 && !imageTools.some(tool => tool.status === "pending");
  const showModelActivity = activityActive && !imageTools.some(tool => tool.status === "running");
  const showModelReply = !(imagePhase === "failed" && !hasImages);
  return (
    <DoctorFeedbackSession.Provider value={doctorSessionId}>
    <ConversationActivity.Provider value={activityActive}>
    <ReplyContextMenu
      canAddToCurrent={canAddToCurrent}
      onAddToCurrent={onAddToCurrent}
      onAddToNew={onAddToNew}
    >
      <AssistantMessage>
        <div className="w-full min-w-0 break-words">
          {segments.map((segment, index) => (
              <ProcessSegmentView
                key={segment.key}
                segment={segment}
                active={
                  !!streaming &&
                  !projected.trailingReply &&
                  index === segments.length - 1
                }
                stopped={stopped}
                showThinking={showThinking}
                runStartedAt={runStartedAt}
                fallbackElapsedMs={processElapsedMs}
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
                doctorSessionId={doctorSessionId}
                workflows={workflows}
                workerLastTools={workerLastTools}
                onOpenWorkerTask={onOpenWorkerTask}
                onOpenSdkSubagent={onOpenSdkSubagent}
                onStopWorker={onStopWorker}
                onStopAllWorkers={onStopAllWorkers}
              />
            ),
          )}
          {!segments.length && showModelActivity && !replyParts.length ? (
            <div className="conversation-model-waiting flex items-center gap-2 text-sm text-muted">
              <span className="work-current-action">{t("workStatus.working")}</span>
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
                <div key={part.key} className="conversation-answer-text mt-2 first:mt-0">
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
          {!streaming && doctorSessionId && sdkAttachments.length > 0 && (
            <ul className={`m-0 mt-2 list-none ${sdkAttachments.every(media => media.type === 5) ? "message-file-attachments work-output-grid w-full" : "flex flex-wrap justify-start gap-1.5 p-0"}`} aria-label={t("message.attachmentsAria")}>
              {sdkAttachments.map(media => <li key={media.messageId} className={`min-w-0 max-w-full ${media.type === 5 ? "w-full" : ""}`}><SdkMediaCard media={media} /></li>)}
            </ul>
          )}
          {stopped && (hasReplyText || hasProcess) && (
            <p className="mt-3 text-xs text-muted">{t("message.replyStopped")}</p>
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
          {!hasImages && !sdkAttachments.length && shouldShowNoVisibleReply({
            streaming: !!streaming,
            hasReplyText,
            hasProcess,
            hasWorkers: grouped.workers.length > 0 || sdkAgents.length > 0,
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
        {showMessageMeta ? <MessageMeta
          timestamp={timestamp}
          text={replyText}
          align="start"
          streaming={streaming}
          showActivity={showModelActivity}
          activityLabel={t("workStatus.working")}
          doctorSessionId={doctorSessionId}
          doctorSources={doctorFeedbackSources(parts)}
        /> : null}
      </AssistantMessage>
    </ReplyContextMenu>
    </ConversationActivity.Provider>
    </DoctorFeedbackSession.Provider>
  );
});

/** Keep ordinary Chat rendering on its existing SDK presentation path. */
export function AssistantTurn(props: Parameters<typeof WorkAssistantTurn>[0]) {
  return props.compactActivity ? <WorkAssistantTurn {...props} /> : <ChatAssistantTurn {...props} />;
}
