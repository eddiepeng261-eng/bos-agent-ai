import { formatFileSize as fileSize } from "../../shared/file-size";
import { useState } from "react";
import { toast, Button, Dropdown } from "@heroui/react";
import { btnSmall } from "../ui";
import { FileContextMenu } from "../tree/FileContextMenu";
import { CubeIcon } from "../ui/CubeIcon";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { useTranslation } from "react-i18next";
import {
  AttachmentMediaThumbnail,
  isVisualAttachment,
} from "./AttachmentMediaThumbnail";
import {
  isImageAttachment,
  MessageImageAttachment,
} from "./MessageImageAttachment";
import type {
  AttachmentPreview,
  FileAttachment,
  FolderAttachment,
} from "../../shared/attachments";
import type { AttachmentPreviewScope } from "./attachment-preview";


export function MessageAttachments({
  attachments,
  folders = [],
  unavailableFolders = [],
  onPreview,
  loadPreview,
  previewScope,
  placement = "bottom",
}: {
  attachments: FileAttachment[];
  /** Local folder references: display only, never downloadable or previewable. */
  folders?: FolderAttachment[];
  /** Folder ids whose private local mapping is gone; the card must say so. */
  unavailableFolders?: string[];
  onPreview?: (attachment: FileAttachment) => void;
  loadPreview?: (attachment: FileAttachment) => Promise<AttachmentPreview>;
  previewScope?: AttachmentPreviewScope;
  placement?: "top" | "bottom";
}) {
  const { t } = useTranslation();
  if (!attachments.length && !folders.length) return null;
  const unavailable = new Set(unavailableFolders);
  return (
    <ul
      className={`m-0 flex list-none flex-wrap justify-end gap-1.5 p-0 ${placement === "top" ? "mb-2" : "mt-2"}`}
      aria-label={t("message.attachmentsAria")}
    >
      {folders.map((folder) => (
        <li key={folder.id} className="min-w-0 max-w-full">
          <span
            className="inline-flex max-w-[min(320px,72vw,100%)] items-center gap-1.5 rounded-[7px] border border-border bg-surface px-2.5 py-1.5 text-left text-[11.5px] text-foreground shadow-card"
            title={`${folder.name} · ${t(unavailable.has(folder.id) ? "chat.composer.folderUnavailable" : "")}`}
            data-testid="message-folder"
          >
            <CubeIcon name="folder" size={14} aria-hidden="true" className="shrink-0" />
            <span className="overflow-hidden text-ellipsis whitespace-nowrap">
              {folder.name}
            </span>
            <small className="shrink-0 text-muted">
              {t(
                unavailable.has(folder.id)
                  ? "chat.composer.folderUnavailable"
                  : "",
              )}
            </small>
          </span>
        </li>
      ))}
      {attachments.map((attachment) => (
        <li key={attachment.id} className="min-w-0 max-w-full">
          {!isVisualAttachment(attachment) ? (
            <FileAttachmentButton
              compact
              reveal={
                previewScope?.source === "session"
                  ? {
                      sessionId: previewScope.sessionId,
                      run: () =>
                        window.bosagent.revealAttachment({
                          sessionId: previewScope.sessionId,
                          attachment,
                        }),
                    }
                  : undefined
              }
              name={attachment.name}
              size={attachment.size}
              onClick={() => onPreview?.(attachment)}
              disabled={!onPreview}
              title={t("message.previewAttachmentTitle", {
                name: attachment.name,
              })}
            />
          ) : isImageAttachment(attachment) && loadPreview && previewScope ? (
            <MessageImageAttachment
              attachment={attachment}
              previewScope={previewScope}
              load={loadPreview}
            />
          ) : (
            <button
              type="button"
              className={`inline-flex max-w-[min(320px,72vw,100%)] cursor-pointer items-center gap-1.5 rounded-[7px] border border-border bg-surface px-2.5 py-1.5 text-left text-[11.5px] text-foreground shadow-card transition-colors hover:border-accent/30 hover:bg-accent-soft hover:text-foreground disabled:cursor-not-allowed! disabled:opacity-60 enabled:cursor-pointer ${isVisualAttachment(attachment) ? "message-image-attachment" : ""}`}
              onClick={() => onPreview?.(attachment)}
              disabled={!onPreview}
              title={t("message.previewAttachmentTitle", {
                name: attachment.name,
              })}
            >
              {isVisualAttachment(attachment) && loadPreview && previewScope ? (
                <AttachmentMediaThumbnail
                  target={{ ...previewScope, attachment }}
                  load={() => loadPreview(attachment)}
                />
              ) : (
                <>
                  <FileTypeIcon name={attachment.name} size={16} className="shrink-0" />
                  <span className="overflow-hidden text-ellipsis whitespace-nowrap">
                    {attachment.name}
                  </span>
                  <small className="shrink-0 text-muted">
                    {fileSize(attachment.size)}
                  </small>
                </>
              )}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function FileAttachmentButton({
  name,
  size,
  onClick,
  reveal,
  disabled,
  title,
  busy = false,
  compact = false,
}: {
  name: string;
  size?: number;
  onClick(): void;
  reveal?: { sessionId: string; run: () => Promise<unknown> };
  disabled?: boolean;
  title?: string;
  busy?: boolean;
  grouped?: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    path: string;
  } | null>(null);
  return (
    <div
      className={
        compact
          ? "max-w-full"
          : "message-file-attachment work-output-card w-full"
      }
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setMenu({ x: event.clientX, y: event.clientY, path: name });
      }}
    >
      {compact ? (
        <button
          type="button"
          onClick={onClick}
          disabled={disabled}
          title={title}
          className="inline-flex max-w-[min(320px,72vw,100%)] cursor-pointer items-center gap-1.5 rounded-[7px] border border-border bg-surface px-2.5 py-1.5 text-left text-[11.5px] text-foreground shadow-card transition-colors hover:border-accent/30 hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-60"
        >
          <FileTypeIcon name={name}
            size={16}
            className={`shrink-0 ${busy ? "animate-pulse" : ""}`}
          />
          <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
            {name}
          </span>
          {size !== undefined && (
            <small className="shrink-0 text-muted">{fileSize(size)}</small>
          )}
        </button>
      ) : (
        <>
          <header>
            <button type="button" onClick={onClick} disabled={disabled} title={title}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left disabled:cursor-not-allowed disabled:opacity-60">
              <span className="work-output-icon" aria-hidden="true"><FileTypeIcon name={name} size={24} monochrome className={`shrink-0 ${busy ? "animate-pulse" : ""}`} /></span>
              <span className="min-w-0">
                <strong>{name}</strong>
                {size !== undefined && <span className="work-output-metadata">{fileSize(size)}</span>}
              </span>
            </button>
          </header>
          <footer>
            <div className="work-output-split">
              <Button variant="outline" size="sm" className={btnSmall} onPress={onClick} isDisabled={disabled}
                aria-label={`${t("message.sdkMedia.open")} ${name}`}>{t("message.sdkMedia.open")}</Button>
              {reveal && <Dropdown>
                <Dropdown.Trigger className={btnSmall} aria-label={t("workOutput.moreActions")} isDisabled={busy}>
                  <CubeIcon name="chevron-down" size={16} />
                </Dropdown.Trigger>
                <Dropdown.Popover placement="bottom end" className="work-output-menu">
                  <Dropdown.Menu aria-label={t("workOutput.moreActions")}>
                    <Dropdown.Item id="reveal" textValue={t("workOutput.reveal")}
                      onAction={() => {void reveal.run().catch(() => toast.danger(t("attachment.loadFailed")));}}>
                      {t("workOutput.reveal")}
                    </Dropdown.Item>
                  </Dropdown.Menu>
                </Dropdown.Popover>
              </Dropdown>}
            </div>
          </footer>
        </>
      )}
      {menu && (
        <FileContextMenu
          menu={menu}
          sessionId={reveal?.sessionId ?? null}
          onClose={() => setMenu(null)}
          onReveal={() => {
            void reveal
              ?.run()
              .catch(() => toast.danger(t("attachment.loadFailed")));
          }}
        />
      )}
    </div>
  );
}
