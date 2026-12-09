import { isHtmlPreview } from "../../shared/html-preview";
import { HtmlPreviewPane } from "./HtmlPreviewPane";
import { FileDialog } from "./FileDialog";
import { useState } from "react";
import { FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useStore } from "zustand";
import { officePreviewFormat, type FileResource } from "../../shared/workspace-files";
import { desktopApi } from "../desktop-api";
import { useFileWorkbench } from "./owner";
import { fileContextKey } from "./store";
import { fileQueryOptions, refreshFiles } from "./queries";
import { CodeEditor } from "./CodeEditor";
import { DocumentView, fullFilePath } from "./DocumentView";
import { FileWorkbenchError, fileErrorMessage } from "./errors";
export function FileDocument({
  resource,
  path,
  permissionKey,
  readOnly: modeReadOnly = false,
  active = true,
}: {
  resource: FileResource;
  path: string;
  permissionKey: string;
  readOnly?: boolean;
  active?: boolean;
}) {
  const { t } = useTranslation();
  const [revealing, setRevealing] = useState(false);
  const owner = useFileWorkbench();
  const office = officePreviewFormat(path);
  const draft = useStore(
    owner.store,
    (state) => office ? undefined : state.contexts[fileContextKey(resource)]?.drafts[path],
  );
  const showHtmlSource = useStore(
    owner.store,
    (state) => state.contexts[fileContextKey(resource)]?.htmlSources?.includes(path) ?? false,
  );
  const showHtml = !!resource.sessionId && isHtmlPreview(path);
  const options = fileQueryOptions(
    { resource, action: "read", path },
    permissionKey,
  );
  const query = useQuery(options);
  const client = useQueryClient();
  const data = query.data?.kind === "content" ? query.data : null;
  const content = data?.content;
  const disk = content?.type === "text" ? content : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [compare, setCompare] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const conflict = !!draft && !!disk && draft.version !== disk.version;
  const readOnly =
    modeReadOnly ||
    !data?.writable ||
    !disk ||
    disk.eol === "mixed" ||
    query.isError;
  async function reveal() {
    if (!resource.sessionId || revealing) return;
    setRevealing(true);
    setError("");
    try {
      await desktopApi().review({
        action: "revealFile",
        sessionId: resource.sessionId,
        path,
      });
    } catch {
      setError(t("fileWorkbench.errors.revealFailed"));
    } finally {
      setRevealing(false);
    }
  }
  async function openOfficeExternally() {
    setBusy(true);
    setError("");
    try {
      await desktopApi().htmlPreview({ resource, path, action: "openDocument" });
    } catch {
      setError(t("workOutput.openFailed"));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!draft || busy || readOnly || conflict) return;
    setBusy(true);
    setError("");
    const submitted = draft.text;
    try {
      const result = await desktopApi().workspaceFiles({
        resource,
        action: "save",
        path,
        text: submitted,
        version: draft.version,
      });
      if (!result.ok) {
        await refreshFiles(client, resource);
        throw new Error(result.message);
      }
      if (result.kind !== "changed" || !result.version || !disk || !data)
        throw new Error(t("fileWorkbench.errors.saveResponseInvalid"));
      // Update the disk sample before clearing the submitted draft. Edits typed
      // while saving retain their text and adopt the newly saved baseline.
      client.setQueryData(options.queryKey, () => ({
        ...data,
        content: { ...disk, text: submitted, version: result.version! },
      }));
      owner.saved(resource, path, submitted, result.version);
      await refreshFiles(client, resource);
    } catch (failure) {
      setError(
        failure instanceof FileWorkbenchError
          ? t(`fileWorkbench.errors.${failure.key}`)
          : failure instanceof Error
            ? fileErrorMessage(failure.message, t)
            : t("fileWorkbench.errors.saveFailed"),
      );
    } finally {
      setBusy(false);
    }
  }
  const text = draft?.text ?? disk?.text.replace(/\r\n/g, "\n") ?? "";
  const editableText = !!disk || !!draft;
  return (
    <DocumentView
      path={path}
      alternatePreview={showHtml ? {
        showSource: showHtmlSource,
        toggle: () => owner.showHtmlSource(resource, path, !showHtmlSource),
        node: <HtmlPreviewPane key={permissionKey} resource={resource} path={path} version={disk?.version} active={active && !showHtmlSource} onRefresh={() => void query.refetch()} />,
      } : undefined}
      displayPath={fullFilePath(resource.cwd, path)}
      content={content ?? null}
      text={editableText ? text : undefined}
      readOnly={readOnly}
      resource={resource}
      permissionKey={permissionKey}
      status={t(
        draft
          ? "fileWorkbench.unsaved"
          : query.isFetching
            ? "fileWorkbench.refreshing"
            : query.isError
              ? "fileWorkbench.readFailed"
              : "fileWorkbench.synced",
      )}
      loading={query.isPending}
      pathAction={
        resource.sessionId && (
          <button
            className="right-panel-reveal-button"
            title={t("projectFiles.revealInFinder")}
            aria-label={t("projectFiles.revealInFinder")}
            disabled={revealing}
            onClick={() => void reveal()}
          >
            <FolderOpen size={12} aria-hidden="true" />
          </button>
        )
      }
      failure={
        (error || query.error) && (
          <p className="fw-error" role="alert">
            {error || (query.error && fileErrorMessage(query.error.message, t))}
            <button onClick={() => void query.refetch()}>
              {t("fileWorkbench.retryRead")}
            </button>
          </p>
        )
      }
      actions={
        resource.sessionId && office ? (
          <button disabled={busy} onClick={() => void openOfficeExternally()}>
            {t("workOutput.officeOpen")}
          </button>
        ) : (
          <>
            <button
              disabled={busy || !draft}
              onClick={() => setConfirmReload(true)}
            >
              {t("fileWorkbench.discardChanges")}
            </button>
            <button
              disabled={!draft || busy || readOnly || conflict}
              title="⌘/Ctrl+S"
              onClick={() => void save()}
            >
              {t(busy ? "fileWorkbench.saving" : "fileWorkbench.save")}
            </button>
          </>
        )
      }
      notice={
        <>
          {conflict && (
            <div className="fw-error" role="alert">
              {t("fileWorkbench.conflict")}
              <button onClick={() => setCompare(!compare)}>
                {t(
                  compare
                    ? "fileWorkbench.collapseDiskContent"
                    : "fileWorkbench.viewDiskContent",
                )}
              </button>
            </div>
          )}
          {editableText && readOnly && (
            <p className="fw-notice">{t("fileWorkbench.readOnlyReason")}</p>
          )}
        </>
      }
      onSave={() => void save()}
      onChange={(next) => {
        try {
          owner.edit(
            resource,
            path,
            next,
            disk?.text.replace(/\r\n/g, "\n") ?? "",
            disk?.version ?? draft?.version ?? "",
          );
          setError("");
        } catch (failure) {
          setError(
            failure instanceof FileWorkbenchError
              ? t(`fileWorkbench.errors.${failure.key}`)
              : failure instanceof Error
                ? failure.message
                : t("fileWorkbench.errors.draftFailed"),
          );
          return false;
        }
      }}
    >
      {compare && disk && (
        <div className="fw-compare">
          <p>{t("fileWorkbench.currentDiskContent")}</p>
          <CodeEditor
            path={path}
            text={disk.text}
            readOnly
            onChange={() => {}}
            onSave={() => {}}
          />
        </div>
      )}
      {confirmReload && (
        <FileDialog
          label={t("fileWorkbench.abandonFileChanges")}
          onDismiss={() => setConfirmReload(false)}
        >
          <div>
            <h3>
              {t("fileWorkbench.abandonFileTitle", {
                name: path.split("/").at(-1),
              })}
            </h3>
            <p>{t("fileWorkbench.draftWillBeRemoved")}</p>
            <button autoFocus onClick={() => setConfirmReload(false)}>
              {t("fileWorkbench.keepChanges")}
            </button>
            <button
              onClick={() => {
                owner.discard(resource, path);
                setConfirmReload(false);
                setCompare(false);
                void query.refetch();
              }}
            >
              {t("fileWorkbench.discardAndReload")}
            </button>
          </div>
        </FileDialog>
      )}
    </DocumentView>
  );
}
