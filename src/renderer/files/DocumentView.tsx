import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { FileContent, FileResource } from "../../shared/workspace-files";
import { CodeEditor } from "./CodeEditor";
import { FilePreview, TextPreview } from "./Previews";

export type DocumentContent =
  | Exclude<FileContent, { type: "text" }>
  | {
      type: "text";
      text: string;
      bom?: boolean;
      eol?: string;
      truncated?: boolean;
    };

export function fullFilePath(cwd: string, path: string): string {
  const separator = cwd.includes("\\") ? "\\" : "/";
  return `${cwd.replace(/[\\/]+$/, "")}${separator}${path.replaceAll("/", separator)}`;
}

/** Identical reading/editing surface for workspace files and authorized read-only copies. */
export function DocumentView({
  path,
  displayPath,
  pathAction,
  alternatePreview,
  content,
  text: editedText,
  readOnly = true,
  status,
  loading,
  failure,
  actions,
  notice,
  children,
  onChange,
  onSave,
  resource,
  permissionKey = "",
}: {
  path: string;
  displayPath?: string;
  pathAction?: ReactNode;
  alternatePreview?: { showSource: boolean; toggle(): void; node: ReactNode };
  content: DocumentContent | null;
  text?: string;
  readOnly?: boolean;
  status: string;
  loading?: boolean;
  failure?: ReactNode;
  actions?: ReactNode;
  notice?: ReactNode;
  children?: ReactNode;
  onChange?: (text: string) => boolean | void;
  onSave?: () => void;
  resource?: FileResource;
  permissionKey?: string;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState(
    !/\.(md|markdown|json|csv|svg)$/i.test(path),
  );
  const [copyFailed, setCopyFailed] = useState(false);
  const text = editedText ?? (content?.type === "text" ? content.text : null);
  const name = displayPath?.split(/[\\/]/).at(-1) ?? path.split(/[\\/]/).at(-1);
  const directory = displayPath?.slice(
    0,
    displayPath.length - (name?.length ?? 0),
  );
  return (
    <section className="fw-document" aria-label={displayPath ?? path}>
      <div
        className="fw-breadcrumb"
        title={displayPath ?? t("fileWorkbench.pathUnavailable")}
      >
        <span className="fw-path" aria-label={displayPath}>
          {directory && (
            <span className="fw-path-directory">{directory.slice(0, -1)}</span>
          )}
          <span className="fw-path-name">{name}</span>
        </span>
        {pathAction}
      </div>
      {loading && (
        <p className="fw-notice" role="status">
          {t("fileWorkbench.readingFile")}
        </p>
      )}
      {failure}
      {(content || text !== null || alternatePreview) && (
        <div className="fw-toolbar">
          <span>
            {status}
            {readOnly ? ` · ${t("fileWorkbench.readOnly")}` : ""}
            {content?.type === "text" && content.eol
              ? ` · UTF-8${content.bom ? " BOM" : ""} · ${content.eol.toUpperCase()}`
              : ""}
          </span>
          {alternatePreview && (
            <button onClick={alternatePreview.toggle}>
              {t(
                alternatePreview.showSource
                  ? "fileWorkbench.preview"
                  : "fileWorkbench.source",
              )}
            </button>
          )}
          {text !== null && /\.(md|markdown|json|csv|svg)$/i.test(path) && (
            <button onClick={() => setSource(!source)}>
              {t(source ? "fileWorkbench.preview" : "fileWorkbench.source")}
            </button>
          )}
          {text !== null && (
            <button
              onClick={() =>
                void navigator.clipboard.writeText(text).then(
                  () => setCopyFailed(false),
                  () => setCopyFailed(true),
                )
              }
            >
              {t("fileWorkbench.copy")}
            </button>
          )}
          {actions ?? (
            <>
              <button disabled>{t("fileWorkbench.discardChanges")}</button>
              <button disabled>{t("fileWorkbench.save")}</button>
            </>
          )}
        </div>
      )}
      {copyFailed && (
        <p role="alert" className="fw-error">
          {t("fileWorkbench.errors.copyFailed")}
        </p>
      )}
      {notice}
      {content?.type === "text" && content.truncated && (
        <p className="fw-notice">{t("attachment.truncated")}</p>
      )}
      {alternatePreview?.node}
      {(!alternatePreview || alternatePreview.showSource) &&
        (text !== null ? (
          source ? (
            <CodeEditor
              path={path}
              text={text}
              readOnly={readOnly}
              onChange={onChange ?? (() => {})}
              onSave={onSave ?? (() => {})}
            />
          ) : (
            <TextPreview path={path} text={text} />
          )
        ) : content && content.type !== "text" ? (
          <FilePreview
            content={content}
            path={path}
            resource={resource}
            permissionKey={permissionKey}
          />
        ) : null)}
      {children}
    </section>
  );
}
