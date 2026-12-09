import { OfficePreviewPane } from "./OfficePreviewPane";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { FileContent, FileResource } from "../../shared/workspace-files";
import { fileQueryOptions } from "./queries";
import { parseCsv } from "./structured";
import { useTranslation } from "react-i18next";
import { fileErrorMessage } from "./errors";

function UnavailablePreview({ description }: { description?: string } = {}) {
  const { t } = useTranslation();
  return (
    <div className="fw-unavailable" data-testid="file-preview-unavailable">
      <div className="fw-unavailable-icon">
        <img src="assets/files/unsupported-preview.svg" alt="" />
      </div>
      <div className="fw-unavailable-copy">
        <p>{t("fileWorkbench.previewUnavailable")}</p>
        <span>{description ?? t("fileWorkbench.previewUnavailableDescription")}</span>
      </div>
    </div>
  );
}

export function DataTable({
  columns,
  rows,
}: {
  columns: readonly string[];
  rows: readonly (readonly string[])[];
}) {
  const { t } = useTranslation();
  const [sort, setSort] = useState<{
    index: number;
    descending: boolean;
  } | null>(null);
  const [page, setPage] = useState(0);
  const sorted = useMemo(
    () =>
      sort
        ? [...rows].sort(
            (a, b) =>
              (a[sort.index] ?? "").localeCompare(
                b[sort.index] ?? "",
                undefined,
                { numeric: true },
              ) * (sort.descending ? -1 : 1),
          )
        : rows,
    [rows, sort],
  );
  const current = Math.min(page, Math.max(0, Math.ceil(rows.length / 100) - 1));
  return (
    <div className="fw-table">
      <table>
        <thead>
          <tr>
            {columns.slice(0, 100).map((column, i) => (
              <th key={i}>
                <button
                  onClick={() => {
                    setSort({
                      index: i,
                      descending: sort?.index === i && !sort.descending,
                    });
                    setPage(0);
                  }}
                >
                  {column || t("fileWorkbench.columns", { index: i + 1 })}
                  {sort?.index === i ? (sort.descending ? " ↓" : " ↑") : ""}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.slice(current * 100, (current + 1) * 100).map((row, i) => (
            <tr key={i}>
              {row.slice(0, 100).map((cell, j) => (
                <td key={j}>{cell.slice(0, 1000)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="fw-toolbar">
        <span>
          {t("fileWorkbench.rowsAndCellLimit", { count: rows.length })}
        </span>
        <button disabled={!current} onClick={() => setPage(current - 1)}>
          {t("fileWorkbench.previousPage")}
        </button>
        <button
          disabled={(current + 1) * 100 >= rows.length}
          onClick={() => setPage(current + 1)}
        >
          {t("fileWorkbench.nextPage")}
        </button>
      </div>
    </div>
  );
}
function JsonNode({
  name,
  value,
  depth = 0,
}: {
  name: string;
  value: unknown;
  depth?: number;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(depth === 0);
  if (!value || typeof value !== "object")
    return (
      <div className="fw-json-leaf">
        <b>{name}</b>: <code>{JSON.stringify(value)?.slice(0, 1000)}</code>
      </div>
    );
  if (depth >= 12)
    return (
      <p>
        {name}: …{t("fileWorkbench.deeperJson")}
      </p>
    );
  const entries = Object.entries(value);
  return (
    <details
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        {name}{" "}
        {Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}
      </summary>
      <div className="fw-json-children">
        {expanded &&
          entries
            .slice(0, 100)
            .map(([key, item]) => (
              <JsonNode key={key} name={key} value={item} depth={depth + 1} />
            ))}
        {entries.length > 100 && <p>{t("fileWorkbench.firstJsonItems")}</p>}
      </div>
    </details>
  );
}
export function TextPreview({ path, text }: { path: string; text: string }) {
  const { t } = useTranslation();
  const result = useMemo(() => {
    try {
      if (/\.svg$/i.test(path)) return { svg: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}` };
      if (text.length > 256 * 1024)
        return { error: t("fileWorkbench.structuredLimit") };
      if (/\.json$/i.test(path)) return { json: JSON.parse(text) as unknown };
      if (/\.csv$/i.test(path)) return { csv: parseCsv(text) };
      return { markdown: text };
    } catch (failure) {
      if (failure instanceof Error && failure.message === "csvInvalid")
        return { error: t("fileWorkbench.errors.csvInvalid") };
      return { error: t("fileWorkbench.parseFailed") };
    }
  }, [path, text, t]);
  if (result.error) return <p className="fw-notice">{result.error}</p>;
  if (result.svg) return <div className="fw-image"><img src={result.svg} alt={path} /></div>;
  if (result.csv)
    return (
      <>
        <DataTable
          columns={result.csv.rows[0] ?? []}
          rows={result.csv.rows.slice(1)}
        />
        {result.csv.truncated && (
          <p className="fw-notice">{t("fileWorkbench.firstCsvRows")}</p>
        )}
      </>
    );
  if ("json" in result)
    return (
      <div className="fw-preview">
        <JsonNode name="root" value={result.json} />
      </div>
    );
  return (
    <div className="fw-preview fw-markdown-preview">
      <article className="fw-markdown-document">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            img: ({ alt }) => (
              <span className="fw-markdown-image">
                [{t("fileWorkbench.imageAlt", { alt })}]
              </span>
            ),
            a: ({ children }) => (
              <span className="fw-markdown-link">{children}</span>
            ),
            table: ({ children }) => (
              <div className="fw-markdown-table" tabIndex={0}>
                <table>{children}</table>
              </div>
            ),
          }}
        >
          {result.markdown ?? ""}
        </ReactMarkdown>
      </article>
    </div>
  );
}
function SqlitePreview({
  resource,
  path,
  permissionKey,
}: {
  resource: FileResource;
  path: string;
  permissionKey: string;
}) {
  const { t } = useTranslation();
  const initial =
    "SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') ORDER BY name";
  const [input, setInput] = useState(initial);
  const [query, setQuery] = useState(initial);
  const result = useQuery(
    fileQueryOptions(
      { resource, action: "sqlite", path, query },
      permissionKey,
    ),
  );
  const data = result.data?.kind === "sqlite" ? result.data : null;
  return (
    <div className="fw-sqlite">
      <label>
        {t("fileWorkbench.readOnlySql")}
        <textarea
          aria-label={t("fileWorkbench.readOnlySql")}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
      </label>
      <button
        disabled={result.isFetching || !input.trim()}
        onClick={() =>
          input === query ? void result.refetch() : setQuery(input)
        }
      >
        {t("fileWorkbench.runQuery")}
      </button>
      <p className="fw-notice">{t("fileWorkbench.sqliteLimit")}</p>
      {result.isPending && <p>{t("fileWorkbench.readingDatabase")}</p>}
      {result.error && (
        <p role="alert">{fileErrorMessage(result.error.message, t)}</p>
      )}
      {data && <DataTable columns={data.columns} rows={data.rows} />}
      {data?.truncated && (
        <p className="fw-notice">{t("fileWorkbench.sqliteTruncated")}</p>
      )}
    </div>
  );
}
export function FilePreview({
  content,
  path,
  resource,
  permissionKey,
}: {
  content: FileContent;
  path: string;
  resource?: FileResource;
  permissionKey: string;
}) {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState(1);
  const imageStage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stage = imageStage.current;
    if (!stage || content.type !== "image") return;
    const pinch = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom((value) =>
        Math.min(4, Math.max(0.25, value * (event.deltaY < 0 ? 1.1 : 1 / 1.1))),
      );
    };
    stage.addEventListener("wheel", pinch, { passive: false });
    return () => stage.removeEventListener("wheel", pinch);
  }, [content.type]);
  if (content.type === "office")
    return (
      <OfficePreviewPane key={permissionKey} data={content.data} format={content.format} />
    );
  if (content.type === "unavailable") {
    const reason = content.reason;
    const officeFailure =
      reason === "fileWorkbench.errors.officeTooLarge" ||
      reason === "fileWorkbench.errors.invalidOffice";
    return <UnavailablePreview description={officeFailure ? t(reason) : undefined} />;
  }
  if (content.type === "sqlite")
    return resource ? (
      <SqlitePreview
        resource={resource}
        path={path}
        permissionKey={permissionKey}
      />
    ) : (
      <UnavailablePreview />
    );
  if (content.type === "text")
    return <TextPreview path={path} text={content.text} />;
  const url = `data:${content.mimeType};base64,${content.data}`;
  if (content.type === "image")
    return (
      <>
        <div className="fw-toolbar">
          <button onClick={() => setZoom(Math.max(0.25, zoom - 0.25))}>
            −
          </button>
          <span>{Math.round(zoom * 100)}%</span>
          <button onClick={() => setZoom(Math.min(4, zoom + 0.25))}>＋</button>
          <button onClick={() => setZoom(1)}>
            {t("fileWorkbench.fitImage")}
          </button>
        </div>
        <div className="fw-image" ref={imageStage}>
          <img
            alt={path}
            src={url}
            style={{ width: `${zoom * 100}%`, maxWidth: "none" }}
          />
        </div>
      </>
    );
  if (content.type === "pdf")
    return <iframe className="fw-pdf" title={path} src={url} />;
  if (content.type === "video")
    return <video className="fw-media" src={url} controls preload="metadata" />;
  return <audio className="fw-media" src={url} controls preload="metadata" />;
}
