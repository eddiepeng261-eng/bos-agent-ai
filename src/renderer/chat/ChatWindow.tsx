import { workProcessRunForTurn } from "./work-process-run";
import { MEMORY_RECALL_NOTICE } from "../../shared/global-memory";
import { useShortcutCopy } from "./shortcut-copy";
import type { ShortcutTrigger } from "../../shared/composer-shortcuts";
import { pendingWorkCommand } from "../../shared/work-shortcut-command";
import { parseSlashCommand, slashPrefill, slashQuery, type SlashCommandId } from "../../shared/slash";
import { computerMentionItems, referenceItems } from "./shortcut-items";
import { useMcpShortcuts, useSkillShortcuts } from "./shortcut-capabilities";

import { useSdkWorkTimeline } from "./useSdkWorkTimeline";
import { timelineMarkers as buildTimelineMarkers } from "./timeline-markers";
import { FolderPicker } from "./FolderPicker";
import { useChatRowOffset } from "./useChatRowOffset";
import { useMessageWindow } from "./useMessageWindow";
import { PermissionPicker } from "./PermissionPicker";
import { WorkspaceIcon } from "../WorkspaceIcon";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { DragEvent, Ref, ReactNode } from "react";
import { CubeIcon } from "../ui/CubeIcon";
import { Button, Tooltip } from "@heroui/react";
import {
  draftKey,
  type SessionView,
} from "../../shared/workspace";
import type {
  AgentStateView as AgentState,
  AppConfig,
  InteractionMode,
  TurnPartView as TurnPart,
} from "../../shared/agent";
import type {
  GitStatus,
  ProjectFileResource,
} from "../../shared/review";
import type { PlanDraftView as PlanDraft } from "../../shared/plan";
import type { OrchestrationSnapshot } from "../../shared/orchestration";
import {
  permissionTier,
  formatSessionStatus,
  type PermissionTier,
} from "../../shared/permissions";
import { PlanDraftCard } from "./PlanDraftCard";
import { RequestComposerSlot } from "./RequestComposerSlot";
import { CopyableError } from "./CopyableError";
import { SessionRunError } from "./SessionRunError";
import { MessageQueue } from "./MessageQueue";
import { MarkdownEditor, type MarkdownEditorHandle } from "./MarkdownEditor";
import { activeSuggestionIndex, moveSuggestionIndex, SuggestList, slashItems } from "./SuggestList";
import type {
  AttachmentPreview,
  FileAttachment,
  FolderAttachment,
} from "../../shared/attachments";
import {
  AttachmentMediaThumbnail,
  isVisualAttachment,
} from "./AttachmentMediaThumbnail";
import { ModelPicker } from "./ModelPicker";
import { ModelQuota } from "../usage/ModelQuota";
import type { AuthStateStore } from "../ai-connections/model";
import type { ThinkingLevel } from "../../shared/model-config";
import { MessageView, AssistantTurn } from "./MessageView";
import type { ScheduledReceiptTool } from "../scheduled/scheduled-receipt";
import { TranscriptReadingModel } from "./models/transcript-reading";
import type { AttachmentPreviewScope } from "./attachment-preview";
import type {
  GeneratedImageIdentity,
  GeneratedImagePreview,
  GeneratedImageSaveResult,
} from "../../shared/generated-image";
import { FirstTaskGuide } from "../onboarding/first-task/FirstTaskGuide";
import type { FirstTaskGuideController } from "../onboarding/first-task/FirstTaskGuide";
import { WorkStart } from "./WorkStart";
import { WorkActivityCue } from "./WorkActivityCue";
import { btn } from "../ui";
import { visibleDeliveredUsers, visibleQueuedMessages } from "./delivered-users";
import {
  assembleChatSources,
  buildChatBlocks,
  expectingAssistantReply,
  groupAssistantTurns,
  historyCoversTurn,
  isLiveTurnVisible,
  messagesForLiveTurn,
  chatItemDomKey,
  historyBeforeCutoff,
  isRenderableConversationEntry,
  resolveStream,
  reconcileCarryover,
  stabilizeChatItems,
  type ChatItem,
  type PendingUser,
} from "./tool-groups";
import { retainSdkReplyDuringHandoff } from "./sdk-live-turn";
import { workPendingPrompt, usePhoneTurnReceipt } from "./sdk-pending-prompt";
const COMPOSER_MAX_LENGTH = 4000;
/** Agent status labels live in the dictionary (chat.status.*) so a language
 *  switch re-renders them instantly. */
const BOTTOM_GAP = 200;
// 跟随（钉底）判定用紧阈值：离开精确底部就视为用户在向上翻阅。若沿用
// BOTTOM_GAP 的松阈值，流式重钉会与用户小幅向上滚动互相拉扯。
const PIN_GAP = 2;
const SEND_SPACER_RATIO = 1 / 2;
function isAtBottom(el: HTMLElement) {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= BOTTOM_GAP;
}
function isPinned(el: HTMLElement) {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= PIN_GAP;
}
function lastUserBlock(list: HTMLElement) {
  const nodes = list.querySelectorAll<HTMLElement>('[data-chat-kind="user"]');
  return nodes[nodes.length - 1];
}
function trailingSpacerPx(
  scroller: HTMLElement,
  list: HTMLElement,
  spacer: HTMLElement,
) {
  const user = lastUserBlock(list);
  if (!user) return 0;
  // Keep subpixel line heights: rounding each offset moves the first token.
  const afterUser =
    spacer.getBoundingClientRect().top - user.getBoundingClientRect().bottom;
  const room = scroller.clientHeight * SEND_SPACER_RATIO;
  return Math.max(0, room - afterUser);
}
function fileSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.ceil(size / 102.4) / 10} KB`;
  return `${Math.ceil(size / (1024 * 102.4)) / 10} MB`;
}
function isPotentialFileDrag(event: DragEvent<HTMLElement>) {
  const { dataTransfer } = event;
  if (dataTransfer.files.length > 0) return true;
  if (Array.from(dataTransfer.items).some((item) => item.kind === "file"))
    return true;
  // During hover Chromium may hide File objects. Keep native file markers,
  // but not text/uri-list: ordinary browser links advertise that type too.
  // On drop only actual File objects can enter the attachment pipeline.
  return Array.from(dataTransfer.types).some((type) =>
    [
      "Files",
      "application/x-moz-file",
      "public.file-url",
    ].includes(type),
  );
}

function Composer({
  computerDesktopEnabled = true,
  sessionId,
  cwd,
  empty = false,
  systemWorkspace = false,
  folderProjects = [],
  composerProject = null,
  canSwitchFolder = false,
  onSwitchFolder,
  onCreateProject,
  onCreateProjectFromFolder,
  gitStatus = null,
  config,
  authStore,
  onOpenShortcutConversation,
  historyAttachments = [],
  onCompact,
  onPermission,
  onRevokeApprovals,
  optimisticTier,
  onSlashStatus,
  draft,
  draftEpoch,
  hasSession,
  modelChangeEnabled,
  canCreateSession,
  readOnly,
  busy,
  agentBusy,
  agentStatus,
  matches,
  sending = false,
  sendingHere = false,
  attachments,
  folders = [],
  interactionMode,
  models,
  selectedProvider,
  selectedModel,
  modelCatalogReady,
  onDraft,
  onSend,
  onAttach,
  onDropAttachments,
  onAttachmentsUnavailable,
  onPasteAttachments,
  onRemoveAttachment,
  onLoadPendingAttachmentPreview,
  onInteractionMode,
  onStop,
  onSelectThinking,
  thinkingDisabled,
  onSelectModel,
  onRefreshModels,
  editorRef,
  showProjectPicker = true,
  onConfigure,
  needsModelSetup = false,
  canResumeQueue = false,
}: {
  computerDesktopEnabled?: boolean;
  sessionId: string;
  cwd: string | null;
  /** 是否展示工作目录行：仅在会话还没有任何消息（新会话/空会话）时为真。 */
  empty?: boolean;
  /** 「最近」会话落在应用公共目录时，文件夹选择仍可选。 */
  systemWorkspace?: boolean;
  /** 项目选择列表（文件夹项目 + 命名项目），供输入框上方选择器展示。 */
  folderProjects?: {
    key: string;
    name: string;
    cwd: string | null;
    projectId: string | null;
  }[];
  /** 当前会话/草稿归属的项目（按 cwd 或 projectId 匹配）。 */
  composerProject?: {
    key: string;
    name: string;
    cwd: string | null;
    projectId: string | null;
  } | null;
  /** 是否允许切换绑定（草稿或未绑定会话；已绑定项目会话不可切换）。 */
  canSwitchFolder?: boolean;
  /** 选择项目后切换当前会话/草稿的绑定目标。 */
  onSwitchFolder?: (target: {
    cwd: string | null;
    projectId: string | null;
  }) => void;
  /** 弹层里的「新建项目」入口：打开新建项目弹窗（名称 + 可选源文件夹）。 */
  onCreateProject?: () => void;
  onCreateProjectFromFolder?: () => void;
  gitStatus?: GitStatus | null;
  config?: AppConfig;
  authStore?: AuthStateStore;
  onOpenShortcutConversation?: (feedId: string) => void;
  historyAttachments?: FileAttachment[];
  onCompact?: () => Promise<void>;
  onPermission?: (tier: PermissionTier) => Promise<void>;
  onRevokeApprovals?: (scope: "session" | "workspace") => Promise<void>;
  /** 待保存的乐观档位：由 WorkspacePage 持有，已保存档位追上前覆盖显示。 */
  optimisticTier?: PermissionTier | null;
  onSlashStatus?: (text: string) => void;
  draft: string;
  draftEpoch: number;
  hasSession: boolean;
  modelChangeEnabled: boolean;
  canCreateSession: boolean;
  readOnly: boolean;
  busy: boolean;
  agentBusy: boolean;
  agentStatus: AgentState["status"];
  matches: boolean;
  sending?: boolean;
  sendingHere?: boolean;
  attachments: FileAttachment[];
  /** Work-only local folder references; never uploaded, never sized. */
  folders?: FolderAttachment[];
  interactionMode: InteractionMode;
  models: AppConfig["models"];
  selectedProvider: string;
  selectedModel: string;
  modelCatalogReady: boolean;
  onDraft: (text: string) => void;
  onSend: (mode: "prompt" | "steer" | "followUp") => void;
  onAttach: () => void;
  onDropAttachments: (files: File[]) => void;
  onAttachmentsUnavailable: (message: string) => void;
  onPasteAttachments: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  onLoadPendingAttachmentPreview?: (
    attachment: FileAttachment,
  ) => Promise<AttachmentPreview>;
  onInteractionMode: (mode: InteractionMode) => void;
  onStop: () => void;
  onSelectThinking?: (level: ThinkingLevel) => Promise<unknown>;
  thinkingDisabled?: boolean;
  onSelectModel: (provider: string, model: string) => Promise<void>;
  onRefreshModels: () => Promise<void>;
  editorRef?: Ref<MarkdownEditorHandle>;
  /** When true, show the “configure models” CTA instead of the model pickers. */
  needsModelSetup?: boolean;
  /** The Work start screen hosts the same selector in its project context. */
  showProjectPicker?: boolean;
  onConfigure?: () => void;
  canResumeQueue?: boolean;
}) {
  const { t } = useTranslation();
  const shortcutCopy = useShortcutCopy();
  const [text, setText] = useState(draft);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [trigger, setTrigger] = useState<ShortcutTrigger | null>(null);
  const menuQuery = trigger?.keyword ?? "";
  const commandQuery = agentBusy ? null : slashQuery(text);
  const skills = useSkillShortcuts(trigger?.symbol === "/" ? menuQuery : null, cwd);
  const hasSlashItems = commandQuery !== null || skills.length > 0;
  const menu = trigger?.symbol === "/" && hasSlashItems ? "slash" :
    trigger?.symbol === "@" ? "mention" : trigger?.symbol === "#" ? "mcp" : null;
  const mcp = useMcpShortcuts(menu === "mcp" ? menuQuery : null, interactionMode === "agent");
  const [menuIndex, setMenuIndex] = useState(0);
  const composerAnchor = useRef<HTMLDivElement>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const dragDepth = useRef(0);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useLayoutEffect(() => {
    setText(draftRef.current);
  }, [sessionId, draftEpoch]);
  useEffect(() => {
    dragDepth.current = 0;
    setDraggingFiles(false);
  }, [sessionId]);
  const canSend =
    hasSession &&
    !needsModelSetup &&
    (!!text.trim() || attachments.length > 0 || folders.length > 0 || canResumeQueue) &&

    !readOnly &&
    !sending &&
    agentStatus !== "stopping";
  const canAttach =
    (hasSession || canCreateSession) && !readOnly && agentStatus !== "stopping";
  const attachmentUnavailableMessage = readOnly
    ? t("chat.composer.attachPreviewing")
    : agentStatus === "stopping"
      ? t("chat.composer.attachStopping")
      : t("chat.composer.attachNoCwd");
  const attachmentDropMessage = canAttach
    ? hasSession
      ? t("chat.composer.dropAddFiles")
      : t("chat.composer.dropNewChat")
    : attachmentUnavailableMessage;
  const canChangeModel =
    hasSession && modelChangeEnabled && !!selectedProvider && !readOnly;
  const refreshModels = () => {
    // The selector aggregates every configured provider's persisted server
    // catalog. Do not refresh an empty current provider merely because the
    // user opens it: a valid Codex login can currently have no entitlement,
    // while another API-key provider still has selectable models.
    if (
      !canChangeModel ||
      modelCatalogReady ||
      models.length > 0 ||
      refreshingModels
    )
      return;
    setRefreshingModels(true);
    void onRefreshModels()
      .catch(() => {})
      .finally(() => setRefreshingModels(false));
  };
  const tier = permissionTier({
    mode: interactionMode,
    tools: config?.tools ?? [],
    localExecutionAccepted: config?.localExecutionAccepted,
  });
  const slashMenu =
    menu === "slash" && commandQuery !== null
      ? slashItems(commandQuery, shortcutCopy.commandHints).map((item) => {
          const compactBlocked =
            item.id === "compact" && (agentBusy || busy || readOnly);
          return {
            ...item,
            disabled: compactBlocked,
            hint: compactBlocked ? "忙碌时不可压缩" : item.hint,
          };
        })
      : [];
  const mentionMenu = [
    ...computerMentionItems(menuQuery, interactionMode === "agent", computerDesktopEnabled, shortcutCopy, t),
    ...referenceItems(menuQuery, attachments, historyAttachments,
      canAttach, shortcutCopy, "work"),
  ];
  const items = menu === "slash" ? [...slashMenu, ...skills] : menu === "mcp" ? mcp : mentionMenu;
  const active = activeSuggestionIndex(items, menuIndex);
  const applyText = (next: string) => {
    if (editorRef && "current" in editorRef && editorRef.current) {
      editorRef.current.replaceMarkdown(next);
    } else {
      setText(next);
      onDraft(next);
    }
  };
  const closeMenu = () => {
    setTrigger(null);
    setMenuIndex(0);
  };
  const pickSlash = (id: SlashCommandId) => {
    const prefill = slashPrefill(id);
    if (prefill.mode) onInteractionMode(prefill.mode);
    if (id === "compact") {
      applyText("");
      closeMenu();
      if (agentBusy || busy || readOnly) return;
      void onCompact?.();
      return;
    }
    if (id === "status") {
      const note = formatSessionStatus({
        model: selectedProvider && selectedModel ? `${selectedProvider} / ${selectedModel}` : null,
        mode: interactionMode,
        tier,
        branch: gitStatus?.kind === "git" ? gitStatus.branch : null,
        dirty: gitStatus?.kind === "git" ? gitStatus.dirty : false,
        compaction: config?.compaction === true,
      });
      setStatusNote(note);
      onSlashStatus?.(note);
    }
    applyText(prefill.text);
    closeMenu();
  };
  const pick = (id: string) => {
    const item = items.find(item => item.id === id);
    if (!trigger || !item || item.disabled || !editorRef || !("current" in editorRef)) return;
    const editor = editorRef.current;
    if (!editor) return;
    if (menu === "slash" && !item.choice) {
      pickSlash(id as SlashCommandId);
      return;
    }
    if (id === "add-attachment") {
      editor.chooseShortcut(trigger);
      onAttach();
    } else {
      if (item.choice) editor.chooseShortcut(trigger, item.choice);
      else if (id.startsWith("target:")) editor.chooseShortcut(trigger, { kind: "application", id: id.slice(7), label: item.label });
    }

    closeMenu();
  };
  const dispatchSend = (mode: "prompt" | "steer" | "followUp") => {
    // The submission flow owns draft clearing. A send can open a confirmation
    // or be cancelled before admission; the editor must preserve that draft.
    onSend(mode);
    if (editorRef && "current" in editorRef) {
      requestAnimationFrame(() =>
        editorRef.current?.focus({ preventScroll: true }),
      );
    }
    closeMenu();
  };
  const send = () => {
    // Drafts saved by the previous version may still contain a command marker.
    const parsed = pendingWorkCommand(text) ?? parseSlashCommand(text);
    if (parsed?.id === "plan" || parsed?.id === "ask") {
      onInteractionMode(parsed.id);
      applyText(parsed.rest);
      if (!parsed.rest) return;
    } else if (parsed) {
      pickSlash(parsed.id);
      return;
    }
    dispatchSend(agentBusy ? "followUp" : "prompt");
  };
  const editorPlaceholder = readOnly
    ? t("chat.composer.placeholderReadOnly")
    : !hasSession
      ? t("chat.composer.placeholderNoSession")
      : agentBusy || sendingHere
        ? t("chat.composer.placeholderBusy")
        : interactionMode === "ask"
          ? t("chat.composer.placeholderAsk")
          : interactionMode === "plan"
            ? t("chat.composer.placeholderPlan")
            : t("chat.composer.placeholderEmpty");
  // 项目上下文托盘：显示当前绑定（项目名/目录名/公共目录），
  // 点击弹出项目列表（搜索、勾选当前、新建项目）。
  const currentProjectKey =
    composerProject?.projectId ?? composerProject?.cwd ?? null;
  const folderPicker = (
    <FolderPicker
      projects={folderProjects}
      currentKey={currentProjectKey}
      systemWorkspace={systemWorkspace}
      cwd={cwd}
      disabled={!canSwitchFolder || readOnly || busy || agentBusy}
      emptyLabel={t("chat.workInProject")}
      onSelect={onSwitchFolder ?? (() => undefined)}
      onCreate={onCreateProject ?? (() => undefined)}
      onCreateFromFolder={onCreateProjectFromFolder ?? (() => undefined)}
    />
  );
  return (
    <div
      className={`workspace-composer w-full self-center ${
        empty ? "max-w-[832px]" : "max-w-[832px] mx-auto"
      }`}
    >
      <div
        ref={composerAnchor}
        className={`workspace-editor-surface relative z-[1] rounded-2xl border border-border p-3 shadow-composer transition duration-150 ${
          draggingFiles
            ? canAttach
              ? "bg-accent-soft ring-2 ring-accent ring-offset-2 ring-offset-background"
              : "bg-default ring-2 ring-border ring-offset-2 ring-offset-background"
            : "bg-surface"
        }`}
        data-testid="composer-drop-zone"
        data-dragging={draggingFiles ? "true" : undefined}
        onDragEnter={(event) => {
          if (!isPotentialFileDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = canAttach ? "copy" : "none";
          dragDepth.current += 1;
          setDraggingFiles(true);
        }}
        onDragOver={(event) => {
          if (!isPotentialFileDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = canAttach ? "copy" : "none";
        }}
        onDragLeave={(event) => {
          if (dragDepth.current === 0) return;
          event.preventDefault();
          dragDepth.current -= 1;
          if (dragDepth.current === 0) setDraggingFiles(false);
        }}
        onDrop={(event) => {
          dragDepth.current = 0;
          setDraggingFiles(false);
          if (!isPotentialFileDrag(event)) return;
          event.preventDefault();
          const files = Array.from(event.dataTransfer.files);
          // A native marker alone does not prove a readable file was dropped.
          if (!files.length) return;
          if (!canAttach) {
            onAttachmentsUnavailable(attachmentUnavailableMessage);
            return;
          }
          onDropAttachments(files);
        }}
      >
        {menu && <SuggestList anchor={composerAnchor} items={items} active={active} onPick={pick}
          onDismiss={closeMenu}
          title={menu === "slash" ? shortcutCopy.commands : menu === "mcp" ? shortcutCopy.mcp : shortcutCopy.referenceApps}
          keyword={menuQuery} kind={menu === "slash" ? "commands" : menu === "mcp" ? "mcp" : "references"} work
          testId={menu === "slash" ? "slash-menu" : menu === "mcp" ? "mcp-menu" : "mention-menu"} />}
        {draggingFiles && (
          <div
            className={`pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl border-2 border-dashed px-4 text-center text-sm font-semibold ${
              canAttach
                ? "border-accent bg-accent-soft/95 text-link"
                : "border-border bg-default/95 text-muted"
            }`}
          >
            {attachmentDropMessage}
          </div>
        )}
        {statusNote && (
          <pre className="mb-1 max-h-24 overflow-auto whitespace-pre-wrap rounded-lg bg-background px-2 py-1.5 text-[11.5px] text-muted">
            {statusNote}
          </pre>
        )}
        {attachments.length > 0 && (
          <ul
            className="composer-attachment-previews"
            aria-label={t("chat.composer.attachmentsAria")}
          >
            {attachments.map((attachment) => (
              <li key={attachment.id}>
                {isVisualAttachment(attachment) &&
                onLoadPendingAttachmentPreview ? (
                  <AttachmentMediaThumbnail
                    target={{ source: "pending", attachment }}
                    load={() => onLoadPendingAttachmentPreview(attachment)}
                  />
                ) : (
                  <span
                    className="composer-attachment-file"
                    title={attachment.name}
                  >
                    <CubeIcon name="document" size={14} aria-hidden="true" />
                    <span className="composer-attachment-name">{attachment.name}</span>
                    <small>{fileSize(attachment.size)}</small>
                  </span>
                )}
                <button
                  type="button"
                  className="composer-attachment-remove enabled:cursor-pointer disabled:cursor-not-allowed!"
                  aria-label={t("chat.composer.removeAttachmentAria", {
                    name: attachment.name,
                  })}
                  disabled={!canAttach}
                  onClick={() => onRemoveAttachment(attachment.id)}
                >
                  <CubeIcon name="xmark" size={13} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {folders.length > 0 && (
          <ul
            className="composer-attachment-previews"
            aria-label={t("chat.composer.foldersAria")}
            data-testid="composer-folders"
          >
            {folders.map((folder) => (
              <li key={folder.id}>
                <span
                  className="composer-attachment-file"
                  title={`${folder.name}`}
                >
                  <CubeIcon name="folder" size={14} aria-hidden="true" />
                  <span className="composer-attachment-name">{folder.name}</span>
                </span>
                <button
                  type="button"
                  className="composer-attachment-remove enabled:cursor-pointer disabled:cursor-not-allowed!"
                  aria-label={t("chat.composer.removeAttachmentAria", {
                    name: folder.name,
                  })}
                  disabled={!canAttach}
                  onClick={() => onRemoveAttachment(folder.id)}
                >
                  <CubeIcon name="xmark" size={13} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <label className="sr-only" htmlFor="prompt">
          {t("chat.composer.promptAria")}
        </label>
        <div className="relative">
          <MarkdownEditor
            key={sessionId}
            value={text}
            pendingPlaceholder={sendingHere && Boolean(text)}
            refreshKey={draftEpoch}
            disabled={!hasSession || readOnly || sending}
            placeholder={editorPlaceholder}
            maxLength={COMPOSER_MAX_LENGTH}
            editorRef={editorRef}
            onChange={(next) => {
              setText(next);
              onDraft(next);
            }}
            onOpenConversation={onOpenShortcutConversation}
            onShortcutQuery={(next) => {
              setTrigger(next);
              setMenuIndex(0);

            }}
            onKeyDown={(event) => {
              if (event.key === "Escape" && menu) {
                event.preventDefault();
                closeMenu();
                return;
              }
              if (menu) {
                if (event.key === "Tab" && (active < 0 || event.shiftKey)) {
                  closeMenu();
                  return;
                }
                if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                  event.preventDefault();
                  setMenuIndex(value => moveSuggestionIndex(items, value, event.key === "ArrowUp" ? -1 : 1));
                  return;
                }
                if ((event.key === "Tab" && !event.shiftKey && active >= 0) ||
                    (event.key === "Enter" && !event.shiftKey)) {
                  event.preventDefault();
                  const selected = items[active];
                  if (selected) pick(selected.id);
                  return;
                }
              }
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey &&
                !event.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                if (canSend) send();
              }
            }}
            onPasteFiles={(files) => {
              if (canAttach) onPasteAttachments(files);
              else onAttachmentsUnavailable(attachmentUnavailableMessage);
            }}
          />
        </div>
        <div className="workspace-composer-actions flex items-center justify-between">
          <div className="workspace-composer-left flex min-w-0 items-center">
            {/* Keep the functional controls; style their triggers to the design. */}
            <Tooltip>
              <Button
                variant="outline"
                className="workspace-attachment disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!"
                data-testid="composer-attach"
                isDisabled={!canAttach}
                isIconOnly
                onPress={onAttach}
              >
                <WorkspaceIcon name="attachment" />
              </Button>
              <Tooltip.Content placement="top" className="max-w-[280px]">
                {t("chat.composer.attachTooltip")}
              </Tooltip.Content>
            </Tooltip>
            <PermissionPicker
              value={optimisticTier ?? tier}
              disabled={!hasSession || readOnly || !onPermission}
              interactionMode={interactionMode}
              onChange={onPermission}
              onRevoke={onRevokeApprovals}
            />
          </div>
          <div className="flex items-center gap-2">
            {/* 模型名称按设计使用无边框选择器，过长名称省略展示，不换行。
                react-aria 的 filterDOMProps 会剥离原生 title，悬停全名走 Tooltip 不可用，
                省略后靠下拉菜单本身展示全名。 */}
            {needsModelSetup ? (
              <button
                type="button"
                className="workspace-select-trigger workspace-model-setup model-missing enabled:cursor-pointer disabled:cursor-not-allowed!"
                onClick={onConfigure}
                aria-label={t("chat.configureModels")}
              >
                <span className="truncate">{t("chat.composer.addModel")}</span>
                <WorkspaceIcon name="chevron" />
              </button>
            ) : (
              <>
                {authStore && <ModelQuota key={selectedProvider} authStore={authStore} provider={selectedProvider} />}
                <ModelPicker
                  key={sessionId ?? "draft"}
                  models={models}
                  provider={selectedProvider}
                  modelId={selectedModel}
                  thinking={
                    config?.thinkingBySession?.[sessionId] ?? config?.thinking
                  }
                  defaultThinking={config?.thinking}
                  disabled={!canChangeModel || refreshingModels}
                  placeholder={
                    models.length === 0
                      ? refreshingModels
                        ? t("chat.composer.modelRefreshing")
                        : modelCatalogReady
                          ? t("chat.composer.modelNone")
                          : t("chat.composer.modelFetchHint")
                      : t("chat.composer.modelPlaceholder")
                  }
                  onOpen={refreshModels}
                  onConfigure={onConfigure}
                  onSelectModel={onSelectModel}
                  thinkingDisabled={thinkingDisabled}
                  onSelectThinking={onSelectThinking}
                />
              </>
            )}
            {agentBusy && matches ? (
              <Tooltip>
                <Button
                  variant="primary"
                  isIconOnly
                  isDisabled={agentStatus === "stopping"}
                  onPress={onStop}
                  aria-label={t("chat.composer.stopAria")}
                  className="workspace-send disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!"
                >
                  <CubeIcon name="stop-fill" aria-hidden="true" />
                </Button>
                <Tooltip.Content placement="top">
                  {t("chat.composer.stopTooltip")}
                </Tooltip.Content>
              </Tooltip>
            ) : (
              <Tooltip>
                <Button
                  variant="primary"
                  className={`workspace-send h-8 w-8 min-w-8 rounded-full bg-ui-button shadow-[0_0_12px_#3b83f835] disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!${needsModelSetup ? " model-missing" : ""}`}
                  isIconOnly
                  isDisabled={!canSend}
                  onPress={send}
                  aria-label={t(
                    canResumeQueue && !text.trim() && !attachments.length
                      ? "chat.resumeQueue"
                      : "chat.composer.sendAria",
                  )}
                >
                  <WorkspaceIcon name="send" />
                </Button>
                <Tooltip.Content placement="top">
                  {t(
                    canResumeQueue && !text.trim() && !attachments.length
                      ? "chat.resumeQueue"
                      : "chat.composer.sendTooltip",
                  )}
                </Tooltip.Content>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
      {empty && showProjectPicker && (
        <div className="workspace-context-tray">{folderPicker}</div>
      )}
    </div>
  );
}
export function ChatWindow({
  computerDesktopEnabled = true,
  showThinking,
  transcriptReading,
  session,
  onLoadEarlier,
  sdkTimeline,
  draftActive,
  draftCwd,
  draftUnbound = false,
  agent,
  pendingUser,
  queuedMessages = [],
  queueError = null,
  onDismissQueueError,
  admission = null,
  onCancelAdmission,
  onWithdrawQueued,
  onInterjectQueued,
  onQueueInteraction,
  onSendQueued,
  historyCutoff = null,
  editingResend = false,
  configured,
  models,
  selectedProvider,
  selectedModel,
  modelCatalogReady,
  busy,
  sending = false,
  sendingHere = false,
  draft,
  attachments,
  folders = [],
  canCreateSession,
  interactionMode,
  draftEpoch,
  onDraft,
  onQuickStart,
  onReturn,
  onSend,
  onAttach,
  onDropAttachments,
  onAttachmentsUnavailable,
  onPasteAttachments,
  onRemoveAttachment,
  onInteractionMode,
  onStop,
  onSelectThinking,
  thinkingDisabled,
  onSelectModel,
  onRefreshModels,
  onConfigure,
  onPreviewAttachment,
  onPreviewSdkMedia,
  onLoadAttachmentPreview,
  loadGeneratedImage,
  saveGeneratedImage,
  onRetryGeneratedImage,
  onLoadPendingAttachmentPreview,
  onRespond,
  folderProjects = [],
  composerProject = null,
  canSwitchFolder = false,
  onSwitchFolder,
  onCreateProject,
  onCreateProjectFromFolder,
  firstTaskGuide,
  onAddReplyToCurrent,
  onAddReplyToNew,
  onEditMessage,
  gitStatus = null,
  config,
  authStore,
  onOpenShortcutConversation,
  onCompact,
  onPermission,
  onRevokeApprovals,
  optimisticTier,
  onOpenHttpUrl,
  onOpenConversationFile,
  fileReferenceResource,
  workflows,
  workerLastTools,
  onOpenWorkerTask,
  onOpenSdkSubagent,
  onStopWorker,
  onStopAllWorkers,
  renderScheduledReceipt,
  renderLatestActivity,
}: {
  computerDesktopEnabled?: boolean;
  showThinking?: boolean;
  transcriptReading?: TranscriptReadingModel;
  session: SessionView | null;
  sdkTimeline?: ReturnType<typeof useSdkWorkTimeline>;
  onLoadEarlier?(cursor: string): Promise<boolean>;
  /** 草稿 composer 是否激活（含未绑定文件夹的普通会话草稿）。 */
  draftActive: boolean;
  draftCwd: string | null;
  /** 「最近」草稿：即使已选文件夹也不升格成项目。 */
  draftUnbound?: boolean;
  agent: AgentState;
  pendingUser: PendingUser | PendingUser[] | null;
  queuedMessages?: AgentState["queuedMessages"];
  queueError?: string | null;
  onDismissQueueError?: () => void;
  admission?: AgentState["admission"];
  onCancelAdmission?: () => void;
  onWithdrawQueued?: (id: string) => void;
  onInterjectQueued?: (id: string) => void;
  onQueueInteraction?: (
    queueId: string,
    interaction: "availability" | "click",
    availability?: "enabled" | "disabled",
    reasonCode?:
      | "read_only"
      | "sending"
      | "not_busy"
      | "stopping"
      | "stopped"
      | "not_withdrawable"
      | "clicked",
  ) => void;
  onSendQueued?: (id: string) => void;
  /** Index into the unfiltered branch: hide this entry and everything after
   *  it while an optimistic send/edit-resend is in flight. */
  historyCutoff?: number | null;
  /** Suppress old-run carryover while navigating to the edited branch. */
  editingResend?: boolean;
  configured: boolean;
  models: AppConfig["models"];
  selectedProvider: string;
  selectedModel: string;
  modelCatalogReady: boolean;
  busy: boolean;
  sending?: boolean;
  sendingHere?: boolean;
  draft: string;
  attachments: FileAttachment[];
  /** Work-only local folder references; never uploaded, never sized. */
  folders?: FolderAttachment[];
  canCreateSession: boolean;
  interactionMode: InteractionMode;
  draftEpoch: number;
  onDraft: (text: string) => void;
  onQuickStart: (draft: string, options?: { mode?: InteractionMode }) => void;
  onReturn: () => void;
  onSend: (mode: "prompt" | "steer" | "followUp") => void;
  onAttach: () => void;
  onDropAttachments: (files: File[]) => void;
  onAttachmentsUnavailable: (message: string) => void;
  onPasteAttachments: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  onInteractionMode: (mode: InteractionMode) => void;
  onStop: () => void;
  onSelectThinking?: (level: ThinkingLevel) => Promise<unknown>;
  thinkingDisabled?: boolean;
  onSelectModel: (provider: string, model: string) => Promise<void>;
  onRefreshModels: () => Promise<void>;
  onConfigure: () => void;
  onFailure?: (error: unknown) => void;
  onPreviewSdkMedia?: (
    media: import("../../shared/sdk-media").SdkMedia,
  ) => void;

  onPreviewAttachment: (
    attachment: FileAttachment,
    source: AttachmentPreviewScope["source"],
  ) => void;
  onLoadAttachmentPreview?: (
    attachment: FileAttachment,
    source: AttachmentPreviewScope["source"],
  ) => Promise<AttachmentPreview>;
  loadGeneratedImage?: (
    image: GeneratedImageIdentity,
  ) => Promise<GeneratedImagePreview>;
  saveGeneratedImage?: (
    image: GeneratedImageIdentity,
  ) => Promise<GeneratedImageSaveResult>;
  onRetryGeneratedImage?: () => void;
  onLoadPendingAttachmentPreview?: (
    attachment: FileAttachment,
  ) => Promise<AttachmentPreview>;
  onRespond: (
    id: string,
    generation: number,
    value: string | boolean | null,
  ) => void | Promise<void>;
  /** 项目选择列表（文件夹项目 + 命名项目），供输入框上方选择器展示。 */
  folderProjects?: {
    key: string;
    name: string;
    cwd: string | null;
    projectId: string | null;
  }[];
  /** 当前会话/草稿归属的项目（按 cwd 或 projectId 匹配）。 */
  composerProject?: {
    key: string;
    name: string;
    cwd: string | null;
    projectId: string | null;
  } | null;
  /** 是否允许切换绑定（草稿或未绑定会话；已绑定项目会话不可切换）。 */
  canSwitchFolder?: boolean;
  /** 选择项目后切换当前会话/草稿的绑定目标。 */
  onSwitchFolder?: (target: {
    cwd: string | null;
    projectId: string | null;
  }) => void;
  /** 弹层里的「新建项目」入口：打开新建项目弹窗（名称 + 可选源文件夹）。 */
  onCreateProject?: () => void;
  onCreateProjectFromFolder?: () => void;
  firstTaskGuide?: FirstTaskGuideController;
  /** 把助手回复填入当前会话输入框。 */
  onAddReplyToCurrent: (text: string) => void;
  /** 开新对话并把助手回复放入输入框。 */
  onAddReplyToNew: (text: string) => void | Promise<void>;
  /** 编辑重发一条用户消息：截断该消息之后的对话（旧分支保留），
   * 用编辑后的文案重新发送。 */
  onEditMessage?: (
    entryId: string,
    text: string,
    attachments: FileAttachment[],
  ) => void | Promise<void>;
  gitStatus?: GitStatus | null;
  config?: AppConfig;
  authStore?: AuthStateStore;
  onOpenShortcutConversation?: (feedId: string) => void;
  onCompact?: () => Promise<void>;
  onPermission?: (tier: PermissionTier) => Promise<void>;
  optimisticTier?: PermissionTier | null;
  onRevokeApprovals?: (scope: "session" | "workspace") => Promise<void>;
  onOpenHttpUrl?: (url: string) => void;
  onOpenConversationFile?: (path: string) => void;
  fileReferenceResource?: ProjectFileResource | null;
  workflows?: OrchestrationSnapshot[];
  workerLastTools?: Record<string, string>;
  onOpenWorkerTask?: (taskId: string, workflowId: string) => void;
  onOpenSdkSubagent?: (
    entry: import("../../shared/subagent-sdk-history").SdkSubagentEntryLocator,
  ) => void;
  onStopWorker?: (taskId: string, workflowId: string) => void;
  onStopAllWorkers?: () => void;
  /** Creation receipt for tasks a conversation tool call saved (spec 5.4). */
  renderScheduledReceipt?: (
    tools: readonly ScheduledReceiptTool[],
  ) => ReactNode;
  renderLatestActivity?: (placement: "totals" | "behavior") => ReactNode;
}) {
  const { t } = useTranslation();
  const [localTranscriptReading] = useState(() => new TranscriptReadingModel());
  const readingModel = transcriptReading ?? localTranscriptReading;
  const thinkingVisible = showThinking ?? true;
  const [atBottom, setAtBottom] = useState(true);
  const [timelineMarkers, setTimelineMarkers] = useState<
    {
      key: string;
      top: number;
      question: string;
      reply: string;
      unavailable?: boolean;
    }[]
  >([]);
  const [timelineHeight, setTimelineHeight] = useState(0);
  const [activeTimelineKey, setActiveTimelineKey] = useState<string | null>(
    null,
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const showAdmission = admission?.reason === "recovered";
  const admissionStatusLabel = showAdmission ? t("chat.status.recovered") : "";
  const scroll = useRef<HTMLDivElement>(null);
  // 快速开始卡片填入提示语后把焦点交回输入框。
  const promptRef = useRef<MarkdownEditorHandle>(null);
  const list = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  // 钉底状态机（业界通用的附着式模型）：follow 表示“出现新内容时是否贴住
  // 底部”。仅当用户向上滚动离开底部时脱离跟随；手动滚回底部、点击“回到
  // 最新”或发送新消息时恢复。hover 不参与判定（鼠标路过/停在消息区是低
  // 意图信号，不应杀死跟随）；按住鼠标（选择文本、拖动滚动条）期间暂时
  // 暂停钉底，避免流式内容在选区下移动，松开后若仍在跟随则补齐。
  const follow = useRef(true);
  const pointerHeld = useRef(false);
  // 程序化滚动的预期位置：scroll 事件的位置与预期一致时视为我们自己触发
  // 的滚动并忽略；一旦实际位置偏离（用户同帧滚动了），立即按用户意图处理。
  // 相比布尔标志，位置校验不会把同帧到达的用户滚动一起吞掉。
  const expectedScrollTop = useRef<number | null>(null);
  const animFrame = useRef<number | null>(null);
  const scrollOnSend = useRef(false);
  const lastView = useRef("");
  const reserveOnSend = useRef(false);
  const exceededViewport = useRef(false);
  // 展开或收起消息内折叠层是明确的阅读意图：立即脱离跟随。否则底部跟随中
  // 展开工具时，内容高度变化会被 ResizeObserver 重新钉底，把工具行推向上方。
  useEffect(() => {
    return readingModel.store.subscribe(() => {
      follow.current = false;
    });
  }, [readingModel]);
  const pendingSeen = useRef(0);
  const heldParts = useRef<readonly TurnPart[]>([]);
  const heldGroups = useRef<readonly (readonly TurnPart[])[]>([]);
  const matches = agent.sessionId === session?.summary.id;
  const notice = agent.notices.at(-1);
  const latestNotice = typeof notice === "string" ? notice : notice?.message;
  const noticeDiagnostic = typeof notice === "object" && "diagnostic" in notice ? notice.diagnostic : undefined;
  const computerBusyNotice = typeof notice === "object" && "kind" in notice && notice.kind === "computer_busy";
  const historical = sdkTimeline?.active;
  const readOnly = !!session?.previewId;
  const preview = readOnly || !!historical;
  const addReplyToCurrent = useCallback(
    (text: string) => {
      onAddReplyToCurrent(text.slice(0, COMPOSER_MAX_LENGTH));
      promptRef.current?.focus();
    },
    [onAddReplyToCurrent],
  );
  const addReplyToNew = useCallback(
    (text: string) => {
      void Promise.resolve(
        onAddReplyToNew(text.slice(0, COMPOSER_MAX_LENGTH)),
      ).then(() => {
        promptRef.current?.focus();
      });
    },
    [onAddReplyToNew],
  );
  const handleEditStart = useCallback((key: string) => setEditingId(key), []);
  const handleEditCancel = useCallback(
    (key: string) =>
      setEditingId((current) => (current === key ? null : current)),
    [],
  );
  const onEditMessageRef = useRef(onEditMessage);
  onEditMessageRef.current = onEditMessage;
  const handleEditSubmit = useCallback(
    (key: string, text: string, attachments: FileAttachment[]) => {
      setEditingId((current) => (current === key ? null : current));
      void onEditMessageRef.current?.(key, text, attachments);
    },
    [],
  );
  const branch = historical?.entries ?? session?.branch;
  const { visiblePending, pendingAfterRuntime, pendingCount } =
    workPendingPrompt(pendingUser, session, agent, !!historical);
  const visibleCutoff = historical ? null : historyCutoff;
  const turnParts = agent.turnParts;
  const turnGroups = agent.turnGroups;
  const liveTools = agent.tools;
  const inFlightToolCallIds = agent.inFlightToolCallIds;
  const streamText = agent.text;
  const streamThinking = agent.thinkingText;
  const agentBusy = agent.busy;
  const agentStatus = agent.status;
  // Main clears runId on interruption but keeps the failed turn's output.
  const hasFailedTurnOutput =
    agentStatus === "failed" &&
    agent.editorText === null &&
    agent.finalReplyReceived !== null &&
    agent.turnParts.length > 0;
  const sessionId =
    session?.summary.id ??
    (draftActive ? draftKey(draftCwd, null, draftUnbound) : "");
  useEffect(() => {
    promptRef.current?.focus();
  }, [sessionId, draftEpoch]);
  useEffect(() => {
    setEditingId(null);
  }, [sessionId]);
  const hasWorkspace = session
    ? session.summary.hasWorkspace
    : Boolean(draftActive && draftCwd);
  const systemWorkspace = Boolean(session?.summary.systemWorkspace);
  const [planDraft, setPlanDraft] = useState<PlanDraft | null>(agent.planDraft);
  useEffect(() => {
    setPlanDraft(agent.planDraft);
  }, [agent.planDraft, sessionId]);
  const viewKey = `${sessionId}:${session?.previewId ?? ""}:${historical?.id ?? ""}`;
  const heldView = useRef(viewKey);
  if (heldView.current !== viewKey) {
    heldView.current = viewKey;
    heldParts.current = [];
    heldGroups.current = [];
  }
  const lastRunId = useRef(agent.runId);
  if (lastRunId.current !== agent.runId) {
    lastRunId.current = agent.runId;
    heldParts.current = [];
    heldGroups.current = [];
  }
  // items 引用缓存（按视图隔离）：stabilizeChatItems 用它把内容未变的
  // 条目引用带回下一次渲染，见 tool-groups.stabilizeChatItems。
  const itemsCache = useRef<{ key: string; byId: Map<string, ChatItem> }>({
    key: "",
    byId: new Map(),
  });
  const displayedQueuedMessages = useMemo(
    () => visibleQueuedMessages(branch, queuedMessages),
    [branch, queuedMessages],
  );
  const items = useMemo(() => {
    const messages = historyBeforeCutoff(branch ?? [], visibleCutoff).filter(
      isRenderableConversationEntry,
    );
    const currentDeliveredUsers =
      matches && !preview ? agent.deliveredUsers : [];
    const deliveredForReply = visibleDeliveredUsers(
      messages,
      currentDeliveredUsers,
    );
    if (matches && !preview && !editingResend) {
      if (session?.summary.sdkFeedId) retainSdkReplyDuringHandoff(messages, agent);
      else reconcileCarryover(messages, agent);
    }
    const activeGroups =
      turnGroups.length > 0 ? turnGroups : heldGroups.current;
    const overlayParts = activeGroups.length
      ? activeGroups.flat()
      : turnParts.length > 0
        ? turnParts
        : heldParts.current;
    if (turnGroups.length > 0) {
      heldGroups.current = turnGroups;
      heldParts.current = turnParts;
    } else if (turnParts.length > 0) {
      heldParts.current = turnParts;
    } else if (
      activeGroups.length > 0 &&
      historyCoversTurn(messages, activeGroups.flat())
    ) {
      heldGroups.current = [];
      heldParts.current = [];
    }
    const liveTurn = isLiveTurnVisible({
      matchesSession: matches,
      preview,
      messages,
      turnParts: overlayParts,
      retainRuntime: turnParts.length > 0,
    });
    const streamed = resolveStream({
      turnParts: matches && !preview ? overlayParts : [],
      messages: liveTurn
        ? messagesForLiveTurn(messages, visiblePending, overlayParts)
        : messages,
      live:
        matches && !preview
          ? { text: streamText, thinking: streamThinking }
          : null,
    });
    const awaitingReply =
      matches &&
      !preview &&
      expectingAssistantReply({
        messages: deliveredForReply.length
          ? [...messages, ...deliveredForReply.map(({ entry }) => entry)]
          : messages,
        pendingUser: visiblePending,
        busy: agentBusy,
        status: agentStatus === "stopped" && agent.editorText !== null ? "idle" : agentStatus,
      });
    const next = groupAssistantTurns(
      buildChatBlocks(
        assembleChatSources({
          messages,
          pendingUser: visiblePending,
          pendingAfterRuntime,
          deliveredUsers: currentDeliveredUsers,
          stream: streamed.stream,
          streamActive: agentBusy,
          liveTools: matches && !preview ? liveTools : [],
          turnParts: liveTurn ? overlayParts : [],
          turnGroups: liveTurn ? activeGroups : [],
          inFlightToolCallIds: matches && !preview ? inFlightToolCallIds : [],
          runtimeGeneration: matches && !preview ? agent.generation : undefined,
          retainRuntime: liveTurn && turnParts.length > 0,
          awaitingReply,
          thinkingActive:
            matches && !preview && agent.thinkingStartedAt !== null,
        }),
      ),
    );
    // 当前会话还在 busy 时，这一轮用户消息之后的助手气泡保持进行中。
    // 不根据「此刻有没有 token / 工具是否刚结束」切换已思考或占位文案。
    if (itemsCache.current.key !== viewKey)
      itemsCache.current = { key: viewKey, byId: new Map() };
    return stabilizeChatItems(
      next,
      itemsCache.current.byId,
      matches && !preview && agentBusy,
    );
  }, [
    branch,
    session?.summary.sdkFeedId,
    visibleCutoff,
    editingResend,
    matches,
    preview,
    visiblePending,
    pendingAfterRuntime,
    agent.deliveredUsers,
    turnParts,
    turnGroups,
    liveTools,
    inFlightToolCallIds,
    streamText,
    streamThinking,
    agentBusy,
    agentStatus,
    agent.editorText,
    agent.runId,
    agent.carryoverParts,
    agent.carryoverRun,
    agent.generation,
    agent.thinkingStartedAt,
    viewKey,
  ]);
  const sendRevision = useRef(0);
  if (lastView.current === viewKey && pendingCount > pendingSeen.current) {
    scrollOnSend.current = true;
    sendRevision.current++;
  }
  pendingSeen.current = pendingCount;
  const rowOffset = useChatRowOffset(viewKey, session?.sdkHistoryBefore, items);
  const rowKeys = items.map((item, index) =>
    chatItemDomKey(item, index - rowOffset),
  );
  const messageWindow = useMessageWindow({
    viewKey,
    rowKeys,
    scroller: scroll,
    body: list,
    before: historical ? undefined : session?.sdkHistoryBefore,
    loadBefore: onLoadEarlier,
    sendId: String(sendRevision.current),
    onBrowse: () => {
      follow.current = false;
      stopScrollAnim();
    },
    isFollowing: () => follow.current && !pointerHeld.current,
  });
  const latestItem = items.at(-1);
  const latestActivity = matches && !preview && messageWindow.atTail &&
    latestItem?.type === "assistant" && (agentStatus !== "starting" || latestItem.streaming)
    ? renderLatestActivity?.("behavior")
    : null;
  usePhoneTurnReceipt(preview ? null : session, agent, items, messageWindow, visiblePending);
  const windowRef = useRef(messageWindow);
  windowRef.current = messageWindow;
  const placedTimelineView = useRef("");
  useLayoutEffect(() => {
    if (!historical) {
      placedTimelineView.current = "";
      return;
    }
    if (placedTimelineView.current === viewKey) return;
    const index = items.findIndex((item) => item.key === historical.id);
    if (index < 0) return;
    placedTimelineView.current = viewKey;
    messageWindow.jumpTo(index);
  });
  const sdkMarkers = sdkTimeline?.markers;
  const refreshTimeline = useCallback(() => {
    const scroller = scroll.current;
    if (!scroller || !list.current) return;
    const height = scroller.clientHeight;
    const next = buildTimelineMarkers(items, sdkMarkers, !!historical, height);
    setTimelineHeight(height);
    setTimelineMarkers((current) => {
      if (
        current.length === next.length &&
        current.every(
          (marker, index) =>
            marker.key === next[index]?.key &&
            Math.abs(marker.top - (next[index]?.top ?? 0)) < 1 &&
            marker.question === next[index]?.question &&
            marker.reply === next[index]?.reply &&
            marker.unavailable === next[index]?.unavailable,
        )
      )
        return current;
      return next;
    });
  }, [items, sdkMarkers, historical]);
  const updateActiveTimelineMarker = useCallback(() => {
    const scroller = scroll.current;
    const body = list.current;
    if (!scroller || !body) return;
    const viewportTop = scroller.getBoundingClientRect().top;
    const mounted = Array.from(
      body.querySelectorAll<HTMLElement>("[data-window-index]"),
    );
    const rowAtTop =
      mounted
        .filter((row) => row.getBoundingClientRect().top <= viewportTop + 32)
        .at(-1) ?? mounted[0];
    let index = rowAtTop ? Number(rowAtTop.dataset.windowIndex) : -1;
    // A segment can begin with a reply whose user row is outside the DOM.
    for (; index >= 0; index--) {
      const item = items[index];
      if (item?.type === "message" && item.kind === "user") {
        setActiveTimelineKey(item.key);
        return;
      }
    }
    setActiveTimelineKey(null);
  }, [items]);
  useLayoutEffect(() => {
    refreshTimeline();
    updateActiveTimelineMarker();
    const body = list.current;
    const scroller = scroll.current;
    if (!body || !scroller) return;
    let frame = window.requestAnimationFrame(refreshTimeline);
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(refreshTimeline);
    });
    observer.observe(body);
    observer.observe(scroller);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [items, refreshTimeline, sessionId, updateActiveTimelineMarker]);
  const jumpToTimelineMessage = (key: string) => {
    const index = items.findIndex((item) => item.key === key);
    if (index >= 0) {
      sdkTimeline?.cancel();
      setActiveTimelineKey(key);
      messageWindow.jumpTo(index);
      return;
    }
    const target = sdkMarkers?.find((marker) => marker.id === key);
    if (target) void sdkTimeline?.open(target);
  };
  const lastAssistantKey = useMemo(() => {
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      if (item?.type === "assistant") return item.key;
    }
    return null;
  }, [items]);
  const markBottom = (el: HTMLElement) => {
    const next = !historical && windowRef.current.atTail && isAtBottom(el);
    setAtBottom((current) => (current === next ? current : next));
  };
  const updateSpacer = () => {
    const el = scroll.current;
    const body = list.current;
    const pad = spacer.current;
    if (!el || !body || !pad) return;
    const next = `${windowRef.current.atTail && reserveOnSend.current ? trailingSpacerPx(el, body, pad) : 0}px`;
    if (pad.style.height !== next) pad.style.height = next;
  };
  const stopScrollAnim = () => {
    if (animFrame.current != null) {
      cancelAnimationFrame(animFrame.current);
      animFrame.current = null;
    }
    expectedScrollTop.current = null;
  };
  // 瞬时钉底：绘制前同步对齐底部。流式内容逐帧增量追加时，每帧只挪动
  // 一小段，视觉上连续无抖动；不用动画，动画反而会跟不上追加节奏。
  const pinBottomInstant = () => {
    const el = scroll.current;
    if (!el) return;
    if (!windowRef.current.atTail || windowRef.current.ownsScroll.current)
      return;
    updateSpacer();
    el.scrollTop = el.scrollHeight;
    expectedScrollTop.current = el.scrollTop;
    markBottom(el);
    requestAnimationFrame(() => {
      expectedScrollTop.current = null;
    });
  };
  // 平滑回底：仅用于松开鼠标后的补齐（选中文本期间钉底被暂停，松开后贴回，
  // 位移小，平滑不突兀）。发送与“回到最新”按钮是显式跳转，走瞬时钉底。
  const smoothToBottom = () => {
    const el = scroll.current;
    if (!el) return;
    if (!windowRef.current.atTail || windowRef.current.ownsScroll.current)
      return;
    stopScrollAnim();
    updateSpacer();
    const gap = () => el.scrollHeight - el.clientHeight - el.scrollTop;
    if (gap() <= 1) {
      pinBottomInstant();
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      pinBottomInstant();
      return;
    }
    const start = el.scrollTop;
    const duration = Math.min(450, Math.max(160, gap() * 0.3));
    const startAt = performance.now();
    const step = (now: number) => {
      if (scroll.current !== el) {
        animFrame.current = null;
        expectedScrollTop.current = null;
        return;
      }
      const progress = Math.min(1, (now - startAt) / duration);
      const eased = 1 - (1 - progress) ** 3;
      el.scrollTop =
        start + (el.scrollHeight - el.clientHeight - start) * eased;
      expectedScrollTop.current = el.scrollTop;
      if (progress < 1) {
        animFrame.current = requestAnimationFrame(step);
        return;
      }
      animFrame.current = null;
      follow.current = true;
      pinBottomInstant();
    };
    animFrame.current = requestAnimationFrame(step);
  };
  // 点击“回到最新”：显式回底意图，瞬间钉底，不做平滑动画。瞬时跳转的
  // scroll 事件由 expectedScrollTop 位置匹配吞掉；pinBottomInstant 内的
  // markBottom 同步隐藏按钮；用户随后上滚会照常按用户意图恢复判定。
  const scrollToBottom = () => {
    sdkTimeline?.reset();
    if (historical) return;
    follow.current = true;
    if (messageWindow.showLatest()) return;
    pinBottomInstant();
  };
  const spacerRef = useRef(updateSpacer);
  spacerRef.current = updateSpacer;
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const switched = lastView.current !== viewKey;
    lastView.current = viewKey;
    if (switched) {
      reserveOnSend.current = false;
      exceededViewport.current = false;
    } else if (scrollOnSend.current) reserveOnSend.current = exceededViewport.current;
    updateSpacer();
    if (el.scrollHeight - (spacer.current?.offsetHeight ?? 0) > el.clientHeight + 1)
      exceededViewport.current = true;
    if (switched) {
      scrollOnSend.current = false;
      stopScrollAnim();
      follow.current = true;
      pointerHeld.current = false;
      pinBottomInstant();
      return;
    }
    if (scrollOnSend.current) {
      scrollOnSend.current = false;
      follow.current = true;
      // 发送是显式“回到最新”信号：瞬间钉底，不做平滑动画。
      pinBottomInstant();
      return;
    }
    // 流式增量：跟随中且未按住鼠标（选择文本）时，绘制前同步贴底。
    if (follow.current && !pointerHeld.current && animFrame.current == null)
      pinBottomInstant();
    markBottom(el);
  }, [
    viewKey,
    sessionId,
    agent.sequence,
    displayedQueuedMessages.length,
    session?.branch.length,
    pendingUser,
    items.length,
    messageWindow.start,
    messageWindow.end,
    messageWindow.atTail,
  ]);
  useEffect(() => {
    const el = scroll.current;
    const body = list.current;
    if (!el || !body) return;
    const onResize = () => {
      spacerRef.current();
      const current = scroll.current;
      if (current && current.scrollHeight - (spacer.current?.offsetHeight ?? 0) > current.clientHeight + 1)
        exceededViewport.current = true;
      if (!current || animFrame.current != null) return;
      // 图片加载、代码高亮等异步高度变化也保持钉底。
      if (follow.current && !pointerHeld.current) pinBottomInstant();
      else markBottom(current);
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(body);
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewKey]);
  // 用户输入立即接管滚动：wheel/touch 取消进行中的平滑动画，随后的
  // scroll 事件按用户意图处理（离开底部脱离跟随，回到底部恢复跟随）。
  // 按住鼠标（选择文本、拖动滚动条）期间暂停钉底，避免流式内容在选区
  // 下移动；松开后若仍处于跟随状态则平滑补齐。
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const interrupt = () => stopScrollAnim();
    // 向上滚动是明确的阅读意图：立即脱离跟随，不依赖后续 scroll 事件。
    // 否则流式重钉与滚轮同帧竞态时，scroll 事件会被当作程序滚动吞掉，
    // 用户每次上滚都会被拉回底部。
    const onWheel = (event: WheelEvent) => {
      // 排除 ctrl+wheel（触控板捏合缩放也走 wheel 事件），避免误判为向上滚动。
      if (event.deltaY < 0 && !event.ctrlKey && el.scrollTop > 0)
        follow.current = false;
      stopScrollAnim();
    };
    const press = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pointerHeld.current = true;
      stopScrollAnim();
    };
    const release = () => {
      if (!pointerHeld.current) return;
      pointerHeld.current = false;
      if (follow.current) smoothToBottom();
    };
    const cancel = () => {
      pointerHeld.current = false;
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", interrupt, { passive: true });
    el.addEventListener("pointerdown", press);
    el.addEventListener("pointerleave", cancel);
    window.addEventListener("pointerup", release);
    window.addEventListener("blur", cancel);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", interrupt);
      el.removeEventListener("pointerdown", press);
      el.removeEventListener("pointerleave", cancel);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("blur", cancel);
    };
  }, [viewKey]);
  useEffect(
    () => () => {
      if (animFrame.current != null) cancelAnimationFrame(animFrame.current);
    },
    [],
  );
  return (
    <main
      className={`workspace-canvas ${items.length === 0 ? "workspace-home" : ""} relative flex min-h-0 min-w-0 flex-1 flex-col px-6 pt-3 pb-4 max-[1100px]:px-4 ${items.length === 0 ? "" : "overflow-hidden"}`}
    >
      {items.length === 0 && (
        <>
          <img
            className="workspace-glow workspace-glow-mint"
            src="assets/workspace/mint.svg"
            width={486}
            height={456}
            alt=""
            aria-hidden
          />
          <img
            className="workspace-glow workspace-glow-lilac"
            src="assets/workspace/lilac.svg"
            width={737}
            height={696}
            alt=""
            aria-hidden
          />
        </>
      )}
      {preview && (
        <div className="z-20 mx-auto mb-3 flex w-full max-w-[832px] flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/15 bg-accent-soft px-4 py-2.5 text-[13px] text-foreground">
          <span className="min-w-0 break-words">{t("chat.historyBanner")}</span>
          <button
            className={`${btn} whitespace-nowrap px-3 py-1.5 text-[11.5px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
            onClick={onReturn}
          >
            {t("chat.returnToCurrent")}
          </button>
        </div>
      )}
      {session?.summary.historyUnavailable && (
        <p
          role="alert"
          className="z-20 mx-auto mb-3 w-full max-w-[832px] rounded-lg border border-danger/15 bg-danger-soft px-3.5 py-3 text-[13px] text-danger-soft-foreground"
        >
          {t("chat.historyUnavailable")}
        </p>
      )}
      <div
        className={items.length === 0 ? "workspace-home-layout" : "contents"}
      >
        <div
          className={
            items.length === 0
              ? "workspace-home-content flex w-full min-w-0 flex-col"
              : "contents"
          }
        >
          <div
            className={`relative flex min-h-0 flex-col ${items.length === 0 ? "workspace-start-region" : "workspace-transcript-region flex-1"}`}
          >
            {items.length > 0 && timelineMarkers.length > 1 && (
              <nav
                aria-label={t("chat.timeline.label")}
                className="conversation-timeline pointer-events-none absolute top-0 left-0 z-[6] hidden w-9 md:block"
                style={{ height: timelineHeight }}
              >
                {timelineMarkers.map((marker, index) => {
                  const active = marker.key === activeTimelineKey;
                  const label = t("chat.timeline.jumpToMessage", {
                    index: index + 1,
                  });
                  return (
                    <div
                      key={`${marker.key}-${index}`}
                      className="pointer-events-auto absolute top-0 left-0"
                      style={{ top: marker.top }}
                    >
                      <Tooltip delay={0}>
                        <Button
                          isIconOnly
                          variant="ghost"
                          type="button"
                          aria-label={label}
                          aria-current={active ? "location" : undefined}
                          isDisabled={marker.unavailable}
                          className="group flex -translate-y-1/2 cursor-pointer items-center justify-start rounded-none border-0 p-0 shadow-none hover:!bg-transparent active:!bg-transparent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
                          style={{
                            width: 36,
                            minWidth: 36,
                            height: 8,
                            minHeight: 8,
                            backgroundColor: "transparent",
                          }}
                          onPress={() => jumpToTimelineMessage(marker.key)}
                        >
                          <span
                            className={`h-0.5 rounded-full transition-[width,background-color] group-hover:w-3.5 group-focus-visible:w-3.5 ${active ? "w-3.5 bg-foreground" : "w-2 bg-muted/45 group-hover:bg-muted/80"}`}
                          />
                        </Button>
                        <Tooltip.Content
                          placement="right"
                          offset={10}
                          className="!max-w-[320px] !break-words !rounded-xl !border !border-border !bg-overlay !p-0 !text-overlay-foreground !shadow-overlay"
                        >
                          <div className="flex w-[320px] max-w-[calc(100vw-40px)] flex-col gap-1.5 px-3.5 py-3">
                            {!marker.question && !marker.reply && (
                              <p className="m-0 text-[13px]">{label}</p>
                            )}
                            {marker.question && (
                              <p className="line-clamp-2 whitespace-pre-wrap break-words text-[13px] mb-0  font-semibold leading-[1.5] text-overlay-foreground">
                                {marker.question}
                              </p>
                            )}
                            {marker.reply && (
                              <p className="line-clamp-3 whitespace-pre-wrap break-words text-[13px] leading-[1.55] text-muted">
                                {marker.reply}
                              </p>
                            )}
                          </div>
                        </Tooltip.Content>
                      </Tooltip>
                    </div>
                  );
                })}
              </nav>
            )}
            <div
              className={`conversation-scroll min-h-0 ${items.length === 0 ? "workspace-start-scroll" : "conversation-scroll-populated mb-4 flex-1 overflow-x-hidden overflow-y-auto"} [overflow-anchor:none]`}
              ref={scroll}
              onWheel={messageWindow.onWheel}
              onScroll={() => {
                const el = scroll.current;
                if (!el) return;
                updateActiveTimelineMarker();
                if (messageWindow.onScroll()) {
                  markBottom(el);
                  return;
                }
                const expected = expectedScrollTop.current;
                if (expected != null) {
                  // 位置与程序化滚动的预期一致：是我们自己触发的事件，忽略。
                  if (Math.abs(el.scrollTop - expected) <= 1) return;
                  // 实际位置已偏离（用户同帧滚动）：按用户意图处理。
                  expectedScrollTop.current = null;
                }
                // 用户滚动：离开精确底部（向上翻）即脱离跟随，滚回底部恢复。
                follow.current = messageWindow.atTail && isPinned(el);
                markBottom(el);
              }}
            >
              <div
                className={`flex min-h-full flex-col ${items.length === 0 ? "" : "mx-auto w-full max-w-[832px]"}`}
                ref={list}
              >
                {!historical &&
                  session?.sdkHistoryBefore &&
                  messageWindow.start === 0 && (
                    <button
                      type="button"
                      className="mx-auto text-xs"
                      disabled={messageWindow.loadingBefore}
                      onClick={messageWindow.requestBefore}
                    >
                      {t("task.resultLoadPrevious")}
                    </button>
                  )}
                {items.length ? (
                  <>
                    {items
                      .slice(messageWindow.start, messageWindow.end)
                      .map((item, offset) => {
                        const index = messageWindow.start + offset;
                        return item.type === "assistant" ? (
                          <div
                            className="flex w-full min-w-0 flex-col self-stretch"
                            data-chat-key={item.key}
                            data-chat-kind="assistant"
                            data-window-key={rowKeys[index]}
                            data-window-index={index}
                            key={rowKeys[index]}
                          >
                            <AssistantTurn
                              compactActivity
                              processRun={matches && !preview && index === items.length - 1
                                ? workProcessRunForTurn(agent, item.parts) : undefined}
                              feedbackRun={
                                matches &&
                                !preview &&
                                (agent.runId || hasFailedTurnOutput) &&
                                index === items.length - 1
                                  ? agent
                                  : undefined
                              }
                              activitySummary={
                                index === items.length - 1 ? latestActivity : undefined
                              }
                              activityTotals={
                                !preview && index === items.length - 1
                                  ? renderLatestActivity?.("totals")
                                  : undefined
                              }
                              activityEnabled={
                                agentBusy &&
                                [
                                  "starting",
                                  "running",
                                  "retrying",
                                  "compacting",
                                ].includes(agentStatus)
                              }
                              doctorSessionId={sessionId}
                              parts={item.parts}
                              generatedImages={item.generatedImages}
                              sdkAttachments={item.sdkAttachments}
                              onPreviewSdkMedia={onPreviewSdkMedia}
                              loadGeneratedImage={loadGeneratedImage}
                              saveGeneratedImage={saveGeneratedImage}
                              onRetryGeneratedImage={
                                readOnly || !onRetryGeneratedImage
                                  ? undefined
                                  : onRetryGeneratedImage
                              }
                              retryGeneratedImageDisabled={busy || sending}
                              streaming={item.streaming}
                              showThinking={thinkingVisible}
                              runStartedAt={agent.runStartedAt}
                              processElapsedMs={item.elapsedMs}
                              readingScope={sessionId}
                              readingKey={item.readingKey}
                              transcriptReading={readingModel}
                              stopped={
                                item.stopped ||
                                (matches &&
                                  !preview &&
                                  item.key === lastAssistantKey &&
                                  agentStatus === "stopped" && agent.editorText === null)
                              }
                              timestamp={item.timestamp}
                              approvals={agent.ui}
                              canAddToCurrent={!readOnly}
                              onAddToCurrent={addReplyToCurrent}
                              onAddToNew={addReplyToNew}
                              onOpenHttpUrl={onOpenHttpUrl}
                              onOpenFile={onOpenConversationFile}
                              fileReferenceResource={fileReferenceResource}
                              workflows={workflows}
                              workerLastTools={workerLastTools}
                              onOpenWorkerTask={onOpenWorkerTask}
                              onOpenSdkSubagent={onOpenSdkSubagent}
                              onStopWorker={onStopWorker}
                              onStopAllWorkers={onStopAllWorkers}
                            />
                            {renderScheduledReceipt?.(
                              item.parts.flatMap((part) =>
                                part.type === "tools" ? part.tools : [],
                              ),
                            )}
                          </div>
                        ) : (
                          <div
                            className="flex w-full min-w-0 flex-col self-stretch"
                            data-chat-key={item.key}
                            data-chat-kind={item.kind}
                            data-window-key={rowKeys[index]}
                            data-window-index={index}
                            key={rowKeys[index]}
                          >
                            <MessageView
                              doctorSessionId={sessionId}
                              diagnosticSource={item.diagnosticSource}
                              kind={item.kind}
                              text={item.text}
                              referenceRanges={item.referenceRanges}
                              onOpenConversation={onOpenShortcutConversation}
                              attachments={item.attachments}
                              folders={item.folders}
                              unavailableFolders={item.unavailableFolders}
                              sdkMedia={item.sdkMedia}
                              timestamp={item.timestamp}
                              attachmentPreviewScope={{
                                source: item.key.startsWith("pending-user")

                                  ? "pending"
                                  : "session",
                                sessionId,
                              }}
                              onPreviewSdkMedia={onPreviewSdkMedia}
                              onPreviewAttachment={(attachment) =>
                                onPreviewAttachment(
                                  attachment,
                                  item.key.startsWith("pending-user")
                                    ? "pending"
                                    : "session",
                                )
                              }
                              loadAttachmentPreview={
                                onLoadAttachmentPreview &&
                                ((attachment) =>
                                  onLoadAttachmentPreview(
                                    attachment,
                                    item.key.startsWith("pending-user")
                                      ? "pending"
                                      : "session",
                                  ))
                              }
                              canEdit={
                                onEditMessage != null &&
                                !historical &&
                                item.kind === "user" &&
                                !item.key.startsWith("pending-user") &&
                                !readOnly &&
                                !agentBusy &&
                                !sending
                              }
                              entryId={item.key}
                              editing={editingId === item.key}
                              onEditStart={handleEditStart}
                              onEditCancel={handleEditCancel}
                              onEditSubmit={handleEditSubmit}
                              onOpenHttpUrl={onOpenHttpUrl}
                              onOpenFile={onOpenConversationFile}
                              fileReferenceResource={fileReferenceResource}
                            />
                          </div>
                        );
                      })}
                  </>
                ) : firstTaskGuide ? (
                  <FirstTaskGuide
                    {...firstTaskGuide}
                    onPickPrompt={(prompt) => {
                      firstTaskGuide.onPickPrompt(prompt);
                      promptRef.current?.focus();
                    }}
                    draft={draft}
                    configured={configured}
                    hasResources={attachments.length > 0 || folders.length > 0}
                    busy={busy || sending || agentBusy}
                    onStart={() => onSend("prompt")}
                    onConfigure={onConfigure}
                  />
                ) : (
                  <WorkStart />
                )}
                <SessionRunError session={session} agent={agent} pending={preview || sending || pendingCount > 0}
                  showPreparing={!preview && !latestActivity} work />
                <div
                  className="pointer-events-none shrink-0"
                  ref={spacer}
                  aria-hidden="true"
                />
              </div>
            </div>
            {items.length > 0 && (
              <WorkActivityCue
                key={viewKey}
                scroller={scroll}
                owner={viewKey}
                revision={agent.sequence}
                status={agentStatus}
                busy={agentBusy}
                requestCount={agent.ui.length}
                atBottom={atBottom}
                tailMounted={messageWindow.atTail && !historical}
                onJump={scrollToBottom}
              />
            )}
          </div>
          {matches && latestNotice && latestNotice !== agent.error &&
            (agent.busy || agent.queuePaused || agent.status === "failed" ||
              latestNotice === MEMORY_RECALL_NOTICE || noticeDiagnostic || computerBusyNotice) && (
              <div
                role={agent.status === "failed" ? "alert" : "status"}
                className={`mx-auto mb-3 w-full max-w-[832px] rounded-lg border px-3.5 py-3 text-[13px] leading-relaxed ${agent.status === "failed" ? "border-danger/15 bg-danger-soft text-danger-soft-foreground" : "border-border bg-surface text-muted"}`}
              >
                <CopyableError
                  message={latestNotice === MEMORY_RECALL_NOTICE
                    ? t("settingsSurface.memory.recallUnavailable")
                    : latestNotice}
                  diagnostic={noticeDiagnostic}
                />
              </div>
            )}
          {planDraft && !readOnly && (
            <div className="mx-auto w-full max-w-[832px]">
              <PlanDraftCard
                draft={planDraft}
                readOnly={readOnly || busy || sending}
                onChange={setPlanDraft}
                onImplement={(prompt) => {
                  onInteractionMode("agent");
                  onQuickStart(prompt, { mode: "agent" });
                  promptRef.current?.focus();
                }}
                onRunChecks={(prompt) => {
                  onInteractionMode("agent");
                  onQuickStart(prompt, { mode: "agent" });
                  promptRef.current?.focus();
                }}
              />
            </div>
          )}
          <RequestComposerSlot
            workStatusCopy
            key={sessionId}
            requests={matches && !readOnly ? agent.ui : []}
            tools={agent.tools}
            onRespond={onRespond}
            beforeComposer={
              matches && (
                <div className="composer-queue">
                  {admission && showAdmission && (
                    <div
                      className="workspace-queue-paused workspace-admission-waiting"
                      role="status"
                      data-testid="agent-admission-waiting"
                    >
                      <span className="workspace-queue-content">
                        <span
                          className="workspace-queue-text"
                          title={admissionStatusLabel}
                        >
                          {admissionStatusLabel}
                        </span>
                      </span>
                      {onCancelAdmission && (
                        <button
                          type="button"
                          className="workspace-queue-action"
                          onClick={onCancelAdmission}
                        >
                          {t("chat.dismissRecovery")}
                        </button>
                      )}
                    </div>
                  )}
                  {queueError && (
                    <div
                      role="alert"
                      className="mx-6 flex items-center gap-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-soft-foreground"
                    >
                      <CopyableError
                        message={queueError}
                        className="flex-1"
                      />
                      <button
                        type="button"
                        className="cursor-pointer underline"
                        onClick={onDismissQueueError}
                      >
                        {t("chat.dismissQueueError")}
                      </button>
                    </div>
                  )}
                  <MessageQueue
                    messages={displayedQueuedMessages}
                    paused={agent.queuePaused}
                    queueRevision={agent.queueRevision}
                    interjectDisabledReason={
                      readOnly
                        ? "read_only"
                        : sending
                          ? "sending"
                          : !agent.busy
                            ? "not_busy"
                            : agent.status === "stopping"
                              ? "stopping"
                              : agent.status === "stopped"
                                ? "stopped"
                                : undefined
                    }
                    canInterject={
                      !readOnly &&
                      !sending &&
                      agent.busy &&
                      agent.status !== "stopping" &&
                      agent.status !== "stopped"
                    }
                    onInterject={onInterjectQueued}
                    onQueueInteraction={onQueueInteraction}
                    canSend={
                      !readOnly &&
                      !sending &&
                      !agent.busy &&
                      !admission &&
                      agent.status !== "stopping"
                    }
                    onSend={onSendQueued}
                    onWithdraw={onWithdrawQueued}
                  />
                </div>
              )
            }
          >
            <Composer
              computerDesktopEnabled={computerDesktopEnabled}
              key={sessionId}
              canResumeQueue={
                matches &&
                !readOnly &&
                !agent.busy &&
                !admission &&
                agent.status !== "stopping" &&
                agent.queuePaused &&
                queuedMessages.some((item) => item.withdrawable)
              }
              sessionId={sessionId}
              editorRef={promptRef}
              cwd={
                hasWorkspace
                  ? (session?.summary.cwd ?? (draftActive ? draftCwd : null))
                  : null
              }
              empty={items.length === 0}
              onConfigure={onConfigure}
              needsModelSetup={!configured && !session?.summary.modelSelection}
              systemWorkspace={systemWorkspace}
              folderProjects={folderProjects}
              composerProject={composerProject}
              canSwitchFolder={canSwitchFolder}
              onSwitchFolder={onSwitchFolder}
              onCreateProject={onCreateProject}
              onCreateProjectFromFolder={onCreateProjectFromFolder}
              gitStatus={hasWorkspace ? gitStatus : null}
              config={config}
              authStore={authStore}
              onOpenShortcutConversation={onOpenShortcutConversation}
              historyAttachments={session?.branch.flatMap(entry => entry.attachments ?? [])}
              onCompact={onCompact}
              onPermission={onPermission}
              onRevokeApprovals={hasWorkspace ? onRevokeApprovals : undefined}
              optimisticTier={optimisticTier}
              draft={draft}
              draftEpoch={draftEpoch}
              hasSession={!!session || draftActive}
              modelChangeEnabled={!!session || draftActive}
              canCreateSession={canCreateSession}
              readOnly={readOnly}
              busy={busy}
              agentBusy={agent.busy || admission?.reason === "preparing"}
              agentStatus={agent.status}
              matches={matches}
              sending={sending}
              sendingHere={sendingHere}
              attachments={attachments}
              folders={folders}
              interactionMode={interactionMode}
              models={models}
              selectedProvider={selectedProvider}
              selectedModel={selectedModel}
              modelCatalogReady={modelCatalogReady}
              onDraft={onDraft}
              onSend={(mode) => {
                void firstTaskGuide?.onSkip();
                // 排队只更新输入区，保留用户在对话中的阅读位置。
                if (mode !== "followUp") {
                  sdkTimeline?.reset();
                  scrollOnSend.current = true;
                  follow.current = true;
                  setAtBottom(true);
                }
                onSend(mode);
              }}
              onAttach={onAttach}
              onDropAttachments={onDropAttachments}
              onAttachmentsUnavailable={onAttachmentsUnavailable}
              onPasteAttachments={onPasteAttachments}
              onRemoveAttachment={onRemoveAttachment}
              onLoadPendingAttachmentPreview={onLoadPendingAttachmentPreview}
              onInteractionMode={onInteractionMode}
              onStop={
                admission?.reason === "preparing" && onCancelAdmission
                  ? onCancelAdmission
                  : onStop
              }
              thinkingDisabled={thinkingDisabled}
              onSelectThinking={onSelectThinking}
              onSelectModel={onSelectModel}
              onRefreshModels={onRefreshModels}
            />
          </RequestComposerSlot>
        </div>
        {items.length === 0 && (
          <p className="workspace-home-footnote">{t("chat.homeFootnote")}</p>
        )}
      </div>
    </main>
  );
}
