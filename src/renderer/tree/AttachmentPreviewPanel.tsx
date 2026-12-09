import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { File, FolderOpen } from "lucide-react";
import type { AttachmentPreview } from "../../shared/attachments";
import type { FileResource } from "../../shared/workspace-files";
import {
  attachmentPreviewQueryOptions,
  attachmentTargetKey,
  type AttachmentPreviewTarget,
} from "../chat/attachment-preview";
import { DocumentView, type DocumentContent } from "../files/DocumentView";
import { WorkbenchLayout } from "../files/WorkbenchLayout";
import { uniqueFileTargets } from "../files/conversation-files";
import { GeneratedImageContextMenu } from "../chat/GeneratedImageContextMenu";
import { desktopApi } from "../desktop-api";

export function AttachmentPreviewPanel({
  target,
  targets = [],
  load,
  onOpen,
  onOpenWorkspaceFile,
  onSaveCopy,
}: {
  target: AttachmentPreviewTarget;
  targets?: readonly AttachmentPreviewTarget[];
  load: (target: AttachmentPreviewTarget) => Promise<AttachmentPreview>;
  onOpen?: (target: AttachmentPreviewTarget) => void;
  onSaveCopy?: (target: AttachmentPreviewTarget) => Promise<unknown>;
  onOpenWorkspaceFile?: (file: {
    resource: FileResource;
    path: string;
  }) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const query = useQuery(attachmentPreviewQueryOptions(target, load));
  const files = uniqueFileTargets([...targets, target]).filter(
    (file) => file.sessionId === target.sessionId,
  );
  return (
    <WorkbenchLayout
      search={search}
      onSearch={setSearch}
      onRefresh={() => void query.refetch()}
      options={
        <>
          <span>{t("fileWorkbench.readOnlyCopy")}</span>
          <button disabled>{t("fileWorkbench.renameMove")}</button>
        </>
      }
      sidebar={
        <div
          className="fw-tree"
          aria-label={t("fileWorkbench.conversationFiles")}
        >
          <p className="fw-notice">{t("fileWorkbench.conversationFiles")}</p>
          {files
            .filter((file) =>
              file.attachment.name
                .toLocaleLowerCase()
                .includes(search.toLocaleLowerCase()),
            )
            .map((file) => (
              <button
                key={attachmentTargetKey(file)}
                className={`fw-tree-row ${attachmentTargetKey(file) === attachmentTargetKey(target) ? "selected" : ""}`}
                onClick={() => onOpen?.(file)}
                title={file.attachment.name}
              >
                <File size={14} aria-hidden="true" />
                <span>{file.attachment.name}</span>
              </button>
            ))}
        </div>
      }
    >
      <AttachmentDocument
        key={attachmentTargetKey(target)}
        target={target}
        preview={query.data ?? null}
        loading={query.isPending}
        refreshing={query.isFetching}
        failed={query.isError}
        retry={() => void query.refetch()}
        onOpenWorkspaceFile={onOpenWorkspaceFile}
        onSaveCopy={onSaveCopy}
      />
    </WorkbenchLayout>
  );
}

function AttachmentDocument({
  target,
  preview,
  loading,
  refreshing,
  failed,
  retry,
  onOpenWorkspaceFile,
  onSaveCopy,
}: {
  target: AttachmentPreviewTarget;
  preview: AttachmentPreview | null;
  loading: boolean;
  refreshing: boolean;
  failed: boolean;
  retry(): void;
  onSaveCopy?: (target: AttachmentPreviewTarget) => Promise<unknown>;
  onOpenWorkspaceFile?: (file: {
    resource: FileResource;
    path: string;
  }) => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState("");
  const [revealing, setRevealing] = useState(false);
  const [saving, setSaving] = useState(false);
  const opened = useRef(false);
  const workspace = preview?.location?.workspaceFile;
  useEffect(() => {
    if (!failed && workspace && onOpenWorkspaceFile && !opened.current) {
      opened.current = true;
      onOpenWorkspaceFile(workspace);
    }
  }, [failed, workspace, onOpenWorkspaceFile]);
  const content: DocumentContent | null = !preview
    ? null
    : preview.kind === "text"
      ? { type: "text", text: preview.text, truncated: preview.truncated }
      : preview.kind === "unavailable"
        ? { type: "unavailable", reason: preview.reason }
        : preview.kind === "office"
          ? { type: "office", format: preview.format, data: preview.data }
          : {
              type: preview.kind,
              data: preview.data,
              mimeType: preview.mimeType,
            };
  async function reveal() {
    if (revealing || !target.sessionId) return;
    setRevealing(true);
    setError("");
    try {
      if (target.source === "session")
        await desktopApi().revealAttachment({
          sessionId: target.sessionId,
          attachment: target.attachment,
        });
    } catch {
      setError(t("fileWorkbench.errors.revealFailed"));
    } finally {
      setRevealing(false);
    }
  }
  const document = (
    <DocumentView
      path={preview?.attachment.name ?? target.attachment.name}
      displayPath={preview?.location?.displayPath}
      content={content}
      status={t(
        failed
          ? "fileWorkbench.readFailed"
          : refreshing
            ? "fileWorkbench.refreshing"
            : "fileWorkbench.loadedCopy",
      )}
      loading={loading}
      failure={
        (failed || error) && (
          <p className="fw-error" role="alert">
            {error || t("attachment.loadFailed")}
            <button onClick={retry}>{t("fileWorkbench.retryRead")}</button>
          </p>
        )
      }
      notice={
        preview &&
        !preview.location?.displayPath && (
          <p className="fw-notice">{t("fileWorkbench.pathUnavailable")}</p>
        )
      }
      actions={
        target.source === "generated" ? (
          <button
            disabled={saving || !preview}
            onClick={() => {
              setSaving(true);
              const save =
                (onSaveCopy ? () => onSaveCopy(target) : undefined) ??
                (() =>
                  desktopApi().saveGeneratedImage({
                    sessionId: target.sessionId,
                    entryId: target.image.entryId,
                    index: target.image.index,
                  }));
              void save()
                .catch(() => setError(t("message.generatedImageSaveFailed")))
                .finally(() => setSaving(false));
            }}
          >
            {t(saving ? "fileWorkbench.saving" : "message.generatedImageSave")}
          </button>
        ) : undefined
      }
      pathAction={
        target.source === "session" && (
          <button
            className="right-panel-reveal-button"
            aria-label={t("projectFiles.revealInFinder")}
            title={t("projectFiles.revealInFinder")}
            disabled={revealing}
            onClick={() => void reveal()}
          >
            <FolderOpen size={12} aria-hidden="true" />
          </button>
        )
      }
    />
  );
  return target.source === "generated" ? (
    <GeneratedImageContextMenu
      request={{
        sessionId: target.sessionId,
        entryId: target.image.entryId,
        index: target.image.index,
      }}
    >
      {document}
    </GeneratedImageContextMenu>
  ) : (
    document
  );
}
