import { useChatComposerLayout } from "./useChatComposerLayout";
import { MessageQueue } from "./MessageQueue";
import { visibleQueuedMessages } from "./delivered-users";
import { RequestComposerSlot } from "./RequestComposerSlot";
import { useShortcutCopy } from "./shortcut-copy";
import { MarkdownEditor, type MarkdownEditorHandle } from "./MarkdownEditor";
import { activeSuggestionIndex, moveSuggestionIndex, SuggestList } from "./SuggestList";
import { referenceItems } from "./shortcut-items";
import type { ShortcutTrigger } from "../../shared/composer-shortcuts";
import { QueueSendConfirmation } from "./QueueSendConfirmation";
import { ModelPicker } from "./ModelPicker";
import { ModelQuota } from "../usage/ModelQuota";
import { MAX_ATTACHMENTS } from "../../shared/attachments";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import type { DesktopController } from "../useDesktop";
import { WorkspaceIcon } from "../WorkspaceIcon";
import type { useChatSubmission } from "./useChatSubmission";
import { AttachmentMediaThumbnail, isVisualAttachment } from "./AttachmentMediaThumbnail";
export function ChatComposer({
  desktop,
  submission,
  configure,
  requestSlot,
}: {
  desktop: DesktopController;
  submission: ReturnType<typeof useChatSubmission>;
  configure: () => void;
  requestSlot?: Pick<ComponentProps<typeof RequestComposerSlot>, "requests" | "tools" | "onRespond">;
}) {
  const { t } = useTranslation();
  const shortcutCopy = useShortcutCopy();
  const { config } = desktop,
    [changing, setChanging] = useState(false),
    editor = useRef<MarkdownEditorHandle>(null);
  const editorWrapper = useRef<HTMLDivElement>(null);
  const composerAnchor = useRef<HTMLDivElement>(null);
  const [trigger, setTrigger] = useState<ShortcutTrigger | null>(null);
  const [index, setIndex] = useState(0);
  const session =
    !desktop.chatDraft && desktop.workspace.current?.summary.kind === "chat"
      ? desktop.workspace.current
      : null;
  const choice = session?.summary.modelSelection;
  const models = config?.models ?? [];
  const providerId = choice?.provider ?? config?.provider ?? "";
  const configured = Boolean(
    config &&
      (choice?.modelId ?? config.model) &&
      config.credentials.includes(providerId),
  );
  const canSendWithSelection = configured || Boolean(choice);
  const showModelPicker = configured || (Boolean(choice) && models.length > 0);
  const settingsDisabled =
    desktop.crashed || changing || Boolean(session?.previewId);
  const disabled = submission.sending || settingsDisabled;
  const hasInput = Boolean(submission.text.trim() || submission.attachments.length);
  const canResumeQueue = submission.queuePaused && submission.queuedMessages.some(item => item.withdrawable);
  const send = () => {
    void submission.send().finally(() => {
      requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }));
    });
  };
  const owner = submission.activeKey ?? "";
  const rows = referenceItems(trigger?.keyword ?? "",
    submission.attachments, session?.branch.flatMap(entry => entry.attachments ?? []) ?? [],
    !disabled && submission.attachments.length < MAX_ATTACHMENTS, shortcutCopy, "chat");
  const active = activeSuggestionIndex(rows, index);
  const pick = (id: string) => {
    const handle = editor.current;
    if (!trigger || !handle) return;
    if (id === "add-attachment") {
      handle.chooseShortcut(trigger);
      void submission.chooseAttachments();
    } else {
      const item = rows.find(row => row.id === id);
      if (!item || item.disabled || !item.choice) return;
      handle.chooseShortcut(trigger, item.choice);
    }
    setTrigger(null);
  };
  const expandedInput = useChatComposerLayout(editorWrapper, owner, submission.text);
  useEffect(() => {
    setTrigger(null);
    editor.current?.focus();
  }, [submission.activeKey, session?.summary.id]);
  const displayedQueuedMessages = visibleQueuedMessages(session?.branch, submission.queuedMessages);
  const queue = displayedQueuedMessages.length > 0 && (
    <div className="composer-queue">
      <MessageQueue
        messages={displayedQueuedMessages}
        paused={submission.queuePaused}
        queueRevision={submission.queueRevision}
        canInterject={false}
        canSend={!disabled && !submission.agentBusy}
        onSend={(id) => void submission.sendQueued(id)}
        onWithdraw={(id) => void submission.withdrawQueued(id)}
      />
    </div>
  );
  const input = (
    <div
      ref={composerAnchor}
      className="chat-composer"
      data-testid="chat-composer"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        void submission.dropAttachments(Array.from(e.dataTransfer.files));
      }}
    >
      {trigger && <SuggestList anchor={composerAnchor} items={rows} active={active} onPick={pick}
        onDismiss={() => setTrigger(null)}
        title={shortcutCopy.reference} keyword={trigger?.keyword ?? ""} kind="references"
        testId="chat-mention-menu" />}
      <QueueSendConfirmation open={Boolean(submission.queueConfirmation)}
        onCancel={submission.cancelQueueSend} onConfirm={submission.confirmQueueSend} />
      {submission.attachments.length > 0 && (
        <ul className="chat-pending-attachments composer-attachment-previews">
          {submission.attachments.map((file) => (
            <li key={file.id}>
              {isVisualAttachment(file) ? (
                <AttachmentMediaThumbnail
                  target={{ source: "pending", attachment: file }}
                  load={() => desktop.previewPendingAttachment({ attachment: file })}
                />
              ) : <span title={file.name}>{file.name}</span>}
              <button
                type="button"
                aria-label={`${t("chatMode.remove")} ${file.name}`}
                disabled={disabled}
                onClick={() => submission.removeAttachment(file.id)} className="composer-attachment-remove enabled:cursor-pointer disabled:cursor-not-allowed!"
              >
                <CubeIcon name="xmark" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className={`chat-composer-row${expandedInput ? " chat-composer-row-expanded" : ""}`}>
        <div className="chat-composer-input">
          <button
            type="button"
            className="chat-attach enabled:cursor-pointer disabled:cursor-not-allowed!"
            aria-label={t("chatMode.attach")}
            disabled={
              disabled || submission.attachments.length >= MAX_ATTACHMENTS
            }
            onClick={() => void submission.chooseAttachments()}
          >
            <WorkspaceIcon name="attachment" chat />
          </button>
          <div ref={editorWrapper} className="chat-editor-shell">
            <MarkdownEditor key={owner} editorRef={editor} scene="chat" value={submission.text}
              onOpenConversation={feedId => void desktop.workspaceAction({ action: "openSdkFeed", feedId }).catch(desktop.failure)}
              refreshKey={0} maxLength={100000} disabled={disabled} placeholder={t("chatMode.placeholder")}
              onChange={submission.updateText}
              onShortcutQuery={(next) => { setTrigger(next); setIndex(0); }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && trigger) {
                  event.preventDefault();
                  setTrigger(null);
                  return;
                }
                if (trigger) {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    setIndex(current => moveSuggestionIndex(rows, current, event.key === "ArrowUp" ? -1 : 1));
                    return;
                  }
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    const row = rows[active];
                    if (row) pick(row.id);
                    return;
                  }
                }
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  if (canSendWithSelection) send();
                  else configure();
                }
              }}
              onPasteFiles={(files) => void submission.pasteAttachments(files)}
            />
          </div>
        </div>
        <div className="chat-composer-footer">
          <div className="chat-composer-actions">
            {!showModelPicker ? (
              <button
                className="workspace-select-trigger chat-model-setup model-missing enabled:cursor-pointer disabled:cursor-not-allowed!"
                type="button"
                onClick={configure}
              >
                {t("chat.composer.addModel")}
                <WorkspaceIcon name="chevron" chat />
              </button>
            ) : (
              <>
                {configured && <ModelQuota key={providerId} authStore={desktop.authStore} provider={providerId} />}
                <ModelPicker
                  key={session?.summary.id ?? "draft"}
                  models={models}
                  provider={providerId}
                  modelId={choice?.modelId ?? config?.model ?? ""}
                  placeholder={choice ? t("chat.composer.modelUnavailable") : undefined}
                  thinking={(session ? config?.thinkingBySession?.[session.summary.id] : undefined) ?? config?.thinking}
                  defaultThinking={config?.thinking}
                  disabled={desktop.crashed || Boolean(session?.previewId)}
                  chat
                  onPendingChange={setChanging}
                  onOpen={() => {
                    void desktop.agentAction({ action: "config" }).catch(desktop.failure);
                  }}
                  onSelectModel={async (provider, model) => {
                    if (!config) return;
                    await desktop.agentAction(session ? {
                      action: "selectModel", sessionId: session.summary.id,
                      provider, model, revision: config.revision,
                    } : {
                      action: "setDefaultModel", provider, model, revision: config.revision,
                    }).catch(error => { desktop.failure(error); throw error; });
                  }}
                  onSelectThinking={async thinking => {
                    if (!config) return;
                    await desktop.agentAction({
                      action: "setThinking", sessionId: session?.summary.id,
                      provider: providerId, model: choice?.modelId ?? config.model,
                      thinking, revision: config.revision,
                    }).catch(error => { desktop.failure(error); throw error; });
                  }}
                />
              </>
            )}
            {submission.agentBusy ? (
              <button type="button" className="chat-send" data-testid="chat-stop"
                aria-label={t("chatMode.stop")} disabled={submission.agentStatus === "stopping"}
                onClick={() => void submission.stop()}>
                <CubeIcon name="stop-fill" size={16} />
              </button>
            ) : (
              <button
                type="button"
                className={`chat-send${canSendWithSelection ? " model-configured" : " model-missing"} enabled:cursor-pointer disabled:cursor-not-allowed!`}
                data-testid="chat-send"
                aria-label={t(canResumeQueue && !hasInput ? "chat.resumeQueue" : "chatMode.send")}
                disabled={disabled || !canSendWithSelection || (!hasInput && !canResumeQueue)}
                onClick={() => {
                  send();
                }}
              >
                <WorkspaceIcon name="send" chat />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
  if (requestSlot) {
    return (
      <RequestComposerSlot {...requestSlot} beforeComposer={queue}>
        {input}
      </RequestComposerSlot>
    );
  }
  return <>{queue}{input}</>;
}
