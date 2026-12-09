import { useState, type MouseEvent } from "react";
import { FileContextMenu } from "../tree/FileContextMenu";
import { desktopApi } from "../desktop-api";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "zustand";
import {
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  File,
} from "lucide-react";
import type { FileEntry, FileResource } from "../../shared/workspace-files";
import { fileQueryOptions } from "./queries";
import { useFileWorkbench } from "./owner";
import { fileContextKey } from "./store";
import { useTranslation } from "react-i18next";
import { fileErrorMessage } from "./errors";
const empty: readonly string[] = [];
export type TreeProps = {
  resource: FileResource;
  permissionKey: string;
  showIgnored: boolean;
  onOpen: (path: string) => void;
  selected: string;
  onSelect: (entry: FileEntry) => void;
};
export function FileTree({ query, ...props }: TreeProps & { query: string }) {
  const { t } = useTranslation();
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    path: string;
  } | null>(null);
  const [error, setError] = useState("");
  const onContextMenu = (
    entry: FileEntry,
    event: MouseEvent<HTMLButtonElement>,
  ) => {
    if (entry.kind !== "file" || !props.resource.sessionId) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, path: entry.path });
  };
  return (
    <div
      className="fw-tree"
      role="tree"
      aria-label={t("fileWorkbench.projectFiles")}
    >
      <TreePage
        key={query}
        {...props}
        onContextMenu={onContextMenu}
        query={query}
        directory=""
        offset={0}
        depth={0}
      />
      {error && (
        <p className="fw-error" role="alert">
          {error}
        </p>
      )}
      {menu && (
        <FileContextMenu
          menu={menu}
          sessionId={props.resource.sessionId}
          onClose={() => setMenu(null)}
          onReveal={() => {
            if (!props.resource.sessionId) return;
            setError("");
            void desktopApi()
              .review({
                action: "revealFile",
                sessionId: props.resource.sessionId,
                path: menu.path,
              })
              .catch(() => setError(t("fileWorkbench.errors.revealFailed")));
          }}
        />
      )}
    </div>
  );
}
function TreePage(
  props: TreeProps & {
    query: string;
    directory: string;
    offset: number;
    depth: number;
    onContextMenu: (
      entry: FileEntry,
      event: MouseEvent<HTMLButtonElement>,
    ) => void;
  },
) {
  const { t } = useTranslation();
  const {
    resource,
    permissionKey,
    query,
    showIgnored,
    directory,
    offset,
    depth,
  } = props;
  const [more, setMore] = useState(false);
  const result = useQuery(
    fileQueryOptions(
      query
        ? { resource, action: "search", query, showIgnored, offset }
        : { resource, action: "list", path: directory, showIgnored, offset },
      permissionKey,
    ),
  );
  const owner = useFileWorkbench();
  const expanded = useStore(
    owner.store,
    (state) => state.contexts[fileContextKey(resource)]?.expanded ?? empty,
  );
  const data = result.data?.kind === "entries" ? result.data : null;
  return (
    <>
      {result.isPending && (
        <p className="fw-notice">{t("fileWorkbench.readingDirectory")}</p>
      )}
      {result.error && (
        <div
          className="fw-tree-placeholder"
          role="status"
          aria-label={fileErrorMessage(result.error.message, t)}
        >
          <FolderOpen size={18} strokeWidth={1.5} aria-hidden="true" />
        </div>
      )}
      {data && !data.entries.length && !offset && (
        <div
          className="fw-tree-placeholder"
          role="img"
          aria-label={t(
            query
              ? "fileWorkbench.noMatchingFiles"
              : "fileWorkbench.emptyDirectory",
          )}
        >
          <FolderOpen size={18} strokeWidth={1.5} aria-hidden="true" />
        </div>
      )}
      {data?.entries.map((entry) => {
        const isFolder = entry.kind === "directory";
        const open = expanded.includes(entry.path);
        return (
          <div
            key={entry.path}
            role="treeitem"
            aria-expanded={isFolder ? open : undefined}
            aria-selected={props.selected === entry.path}
          >
            <button
              className={`fw-tree-row ${props.selected === entry.path ? "selected" : ""}`}
              style={{ paddingLeft: 8 + depth * 13 }}
              title={entry.path}
              onContextMenu={(event) => props.onContextMenu(entry, event)}
              onClick={() => {
                props.onSelect(entry);
                if (isFolder) owner.toggle(resource, entry.path);
                else props.onOpen(entry.path);
              }}
            >
              {isFolder ? (
                open ? (
                  <ChevronDown size={12} />
                ) : (
                  <ChevronRight size={12} />
                )
              ) : (
                <span className="fw-tree-spacer" />
              )}
              {isFolder ? <Folder size={14} /> : <File size={14} />}
              <span>{query ? entry.path : entry.path.split("/").at(-1)}</span>
            </button>
            {isFolder && open && depth < 32 && (
              <div role="group">
                <TreePage
                  {...props}
                  query=""
                  directory={entry.path}
                  offset={0}
                  depth={depth + 1}
                />
              </div>
            )}
          </div>
        );
      })}
      {data?.truncated && (
        <p className="fw-notice">{t("fileWorkbench.scanLimit")}</p>
      )}
      {data?.nextOffset != null &&
        (more ? (
          <TreePage {...props} offset={data.nextOffset} />
        ) : (
          <button className="fw-load" onClick={() => setMore(true)}>
            {t("fileWorkbench.loadMore")}
          </button>
        ))}
    </>
  );
}
