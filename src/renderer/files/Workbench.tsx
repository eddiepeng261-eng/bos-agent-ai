import { isHtmlPreview } from "../../shared/html-preview";
import { FileDialog } from "./FileDialog";
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import {
  officePreviewFormat,
  type FileEntry,
  type FileResource,
} from "../../shared/workspace-files";
import { desktopApi } from "../desktop-api";
import { useFileWorkbench } from "./owner";
import { fileContextKey } from "./store";
import { fileQueryOptions, refreshFiles } from "./queries";
import { FileTree } from "./FileTree";
import { FileDocument } from "./FileDocument";
import { useTranslation } from "react-i18next";
import { FileWorkbenchError, fileErrorMessage } from "./errors";
import { WorkbenchLayout } from "./WorkbenchLayout";

export function Workbench({
  resource,
  permissionKey,
  readOnly = false,
  visible = true,
}: {
  resource: FileResource | null;
  permissionKey: string;
  readOnly?: boolean;
  visible?: boolean;
}) {
  const { t } = useTranslation();
  if (!resource?.hasWorkspace)
    return <p className="fw-notice">{t("fileWorkbench.noWorkspace")}</p>;
  return (
    <BoundWorkbench
      key={fileContextKey(resource)}
      resource={resource}
      permissionKey={permissionKey}
      readOnly={readOnly}
      visible={visible}
    />
  );
}
function BoundWorkbench({
  resource,
  permissionKey,
  readOnly,
  visible,
}: {
  resource: FileResource;
  permissionKey: string;
  readOnly: boolean;
  visible: boolean;
}) {
  const { t } = useTranslation();
  const owner = useFileWorkbench();
  const state = useStore(
    owner.store,
    (value) => value.contexts[fileContextKey(resource)],
  );
  const otherContexts = useStore(
    owner.store,
    useShallow((value) =>
      Object.values(value.contexts).filter(
        (context) =>
          fileContextKey(context.resource) !== fileContextKey(resource) &&
          Object.keys(context.drafts).length > 0,
      ),
    ),
  );
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [ignored, setIgnored] = useState(false);
  const [selected, setSelected] = useState<FileEntry | null>(null);
  const [operation, setOperation] = useState<
    "file" | "directory" | "move" | null
  >(null);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [discarding, setDiscarding] = useState<{
    resource: FileResource;
    path: string;
  } | null>(null);
  const client = useQueryClient();
  const root = useQuery(
    fileQueryOptions(
      { resource, action: "list", path: "", showIgnored: ignored, offset: 0 },
      permissionKey,
    ),
  );
  const writable =
    !readOnly &&
    root.data?.kind === "entries" &&
    root.data.writable &&
    !root.isError;
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const otherDrafts = otherContexts.flatMap((context) =>
    Object.entries(context.drafts).map(([path, draft]) => ({
      resource: context.resource,
      path,
      draft,
    })),
  );
  function open(path: string) {
    try {
      owner.open(resource, path);
    } catch (failure) {
      setError(
        failure instanceof FileWorkbenchError
          ? t(`fileWorkbench.errors.${failure.key}`)
          : String(failure),
      );
    }
  }
  function start(action: "file" | "directory" | "move") {
    setError("");
    setOperation(action);
    const directory =
      selected?.kind === "directory"
        ? selected.path
        : (selected?.path.split("/").slice(0, -1).join("/") ?? "");
    setTarget(
      action === "move"
        ? (selected?.path ?? "")
        : directory
          ? `${directory}/`
          : "",
    );
  }
  async function execute() {
    if (!writable || !operation || busy || !target.trim()) return;
    if (operation === "move" && !selected) return;
    if (
      operation === "move" &&
      state &&
      Object.keys(state.drafts).some(
        (path) =>
          path === selected?.path ||
          path.startsWith(`${selected?.path}/`) ||
          path === target.trim() ||
          path.startsWith(`${target.trim()}/`),
      )
    ) {
      setError(t("fileWorkbench.errors.saveBeforeMove"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await desktopApi().workspaceFiles(
        operation === "move"
          ? {
              resource,
              action: "move",
              path: selected!.path,
              destination: target.trim(),
            }
          : {
              resource,
              action: "create",
              path: target.trim(),
              kind: operation,
            },
      );
      if (!result.ok) throw new Error(result.message);
      if (result.kind !== "changed")
        throw new Error(t("fileWorkbench.errors.invalidResponse"));
      if (operation === "move")
        owner.moved(resource, selected!.path, result.path);
      else if (operation === "file") open(result.path);
      setOperation(null);
      setSelected(null);
      await refreshFiles(client, resource);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? fileErrorMessage(failure.message, t)
          : t("fileWorkbench.errors.operationFailed"),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <WorkbenchLayout
      search={search}
      onSearch={setSearch}
      onRefresh={() => void refreshFiles(client, resource)}
      onNewFile={writable ? () => start("file") : undefined}
      onNewFolder={writable ? () => start("directory") : undefined}
      options={
        <>
          <label>
            <input
              type="checkbox"
              checked={ignored}
              onChange={(e) => setIgnored(e.target.checked)}
            />
            {t("fileWorkbench.showIgnored")}
          </label>
          <span>
            {t(writable ? "fileWorkbench.editable" : "fileWorkbench.readOnly")}
          </span>
          <button
            disabled={!writable || !selected}
            onClick={() => start("move")}
          >
            {t("fileWorkbench.renameMove")}
          </button>
          {otherDrafts.length > 0 && (
            <button onClick={() => setRecovery(!recovery)}>
              {t("fileWorkbench.otherDrafts", { count: otherDrafts.length })}
            </button>
          )}
        </>
      }
      notices={
        <>
          {error && !operation && (
            <p className="fw-error" role="alert">
              {error}
            </p>
          )}
          {recovery && (
            <div className="fw-recovery">
              <p>{t("fileWorkbench.otherDraftsDescription")}</p>
              {otherDrafts.map((item) => (
                <details key={`${fileContextKey(item.resource)}:${item.path}`}>
                  <summary>
                    {item.path} · {item.resource.cwd}
                  </summary>
                  <textarea
                    readOnly
                    value={item.draft.text}
                    aria-label={t("fileWorkbench.draftAria", {
                      path: item.path,
                    })}
                  />
                  <button
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(item.draft.text)
                        .catch(() =>
                          setError(t("fileWorkbench.clipboardFallback")),
                        )
                    }
                  >
                    {t("fileWorkbench.copyDraft")}
                  </button>
                  <button
                    onClick={() => {
                      setDiscarding(item);
                    }}
                  >
                    {t("fileWorkbench.discardDraft")}
                  </button>
                </details>
              ))}
            </div>
          )}
        </>
      }
      sidebar={
        <FileTree
          resource={resource}
          permissionKey={permissionKey}
          showIgnored={ignored}
          query={query}
          selected={selected?.path ?? state?.active ?? ""}
          onSelect={setSelected}
          onOpen={open}
        />
      }
    >
      {state?.tabs.filter((path) => !!resource.sessionId && isHtmlPreview(path)).map((path) => (
        <div className="fw-html-document" hidden={state.active !== path} key={path}>
          <FileDocument
            active={visible && state.active === path}
            readOnly={readOnly}
            resource={resource}
            path={path}
            permissionKey={permissionKey}
          />
        </div>
      ))}
      {state?.active && resource.sessionId && isHtmlPreview(state.active) ? null : state?.active &&
      (visible || !officePreviewFormat(state.active)) ? (
        <FileDocument
          readOnly={readOnly}
          key={state.active}
          resource={resource}
          path={state.active}
          permissionKey={permissionKey}
        />
      ) : (
        <div
          className="fw-empty"
          role="img"
          aria-label={t("fileWorkbench.openToView")}
        >
          <FolderOpen size={40} strokeWidth={1.25} aria-hidden="true" />
        </div>
      )}
      {operation && (
        <FileDialog
          label={t(
            operation === "move"
              ? "fileWorkbench.renameMove"
              : "fileWorkbench.newFileTitle",
          )}
          onDismiss={() => {
            if (!busy) setOperation(null);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void execute();
            }}
          >
            <h3>
              {operation === "move"
                ? t("fileWorkbench.renameMove")
                : operation === "file"
                  ? t("fileWorkbench.newFileTitle")
                  : t("fileWorkbench.newFolderTitle")}
            </h3>
            <label>
              {t("fileWorkbench.relativePath")}
              <input
                autoFocus
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder={t("fileWorkbench.pathPlaceholder")}
              />
            </label>
            <p>{t("fileWorkbench.parentMustExist")}</p>
            {error && (
              <p role="alert" className="fw-error">
                {error}
              </p>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => setOperation(null)}
            >
              {t("fileWorkbench.cancel")}
            </button>
            <button
              disabled={busy || !writable || !target.trim()}
              type="submit"
            >
              {busy
                ? t("fileWorkbench.processing")
                : t("fileWorkbench.confirm")}
            </button>
          </form>
        </FileDialog>
      )}
      {discarding && (
        <FileDialog
          label={t("fileWorkbench.discardOtherDrafts")}
          onDismiss={() => setDiscarding(null)}
        >
          <div>
            <h3>
              {t("fileWorkbench.discardDraftTitle", { name: discarding.path })}
            </h3>
            <p>{t("fileWorkbench.diskUnaffected")}</p>
            <button autoFocus onClick={() => setDiscarding(null)}>
              {t("fileWorkbench.keepDraft")}
            </button>
            <button
              onClick={() => {
                owner.discard(discarding.resource, discarding.path);
                setDiscarding(null);
              }}
            >
              {t("fileWorkbench.discardDraft")}
            </button>
          </div>
        </FileDialog>
      )}
    </WorkbenchLayout>
  );
}
