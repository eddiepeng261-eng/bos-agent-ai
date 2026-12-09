import { useStore } from "zustand";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { ConversationSearchGroup, ConversationSearchResult } from "../../shared/conversation-search";
import { projectName, sessionDisplayTitle, type SessionSummary, type Workspace, type NamedProject } from "../../shared/workspace";
import { useSessionDisplayLabels } from "../i18n";
import { desktopApi } from "../desktop-api";
import type { DesktopController } from "../useDesktop";
import { conversationSearchQueryKeys, conversationSearchQueryOptions } from "./conversation-search-queries";
import "./ConversationSearchDialog.css";

function groupForSession(session: SessionSummary, workspace: Omit<Workspace, "namedProjects">, projects: readonly Readonly<NamedProject>[]): ConversationSearchGroup {
  if (session.kind === "chat") {
    const group = session.chatGroupId
      ? workspace.chatGroups.find((item) => item.id === session.chatGroupId)
      : undefined;
    return group ? { kind: "named", name: group.name } : { kind: "ungrouped" };
  }
  const project = session.projectId
    ? projects.find((item) => item.id === session.projectId)
    : undefined;
  if (project) return { kind: "named", name: project.name };
  return session.unbound
    ? { kind: "recent" }
    : { kind: "folder", name: projectName(session.cwd).slice(0, 120) || "工作区" };
}

function recentSearchResults(workspace: Omit<Workspace, "namedProjects">, projects: readonly Readonly<NamedProject>[]): ConversationSearchResult[] {
  return [...workspace.sessions]
    .filter((session) => session.messageCount > 0)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, 5)
    .map((session) => ({
      sessionId: session.id,
      kind: session.kind,
      group: groupForSession(session, workspace, projects),
      name: session.name,
      firstMessage: session.firstMessage,
      renamed: session.renamed,
      updatedAt: session.updatedAt,
    }));
}

function groupLabel(group: ConversationSearchGroup, t: (key: string) => string): string {
  if (group.kind === "recent") return t("sessionList.sessionsHeading");
  if (group.kind === "ungrouped") return t("chatMode.ungrouped");
  return group.name;
}

function displayTitle(result: ConversationSearchResult, labels: ReturnType<typeof useSessionDisplayLabels>): string {
  const project = result.kind === "work" && (result.group.kind === "folder" || result.group.kind === "named")
    ? result.group.name
    : "";
  return sessionDisplayTitle(result, project, labels);
}

function relativeDate(value: string, t: (key: string, options?: Record<string, unknown>) => string, locale: string): string {
  const date = new Date(value);
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) return "";
  const age = Math.max(0, Date.now() - timestamp);
  if (age < 60_000) return t("conversationSearch.justNow");
  if (age < 3_600_000)
    return t("conversationSearch.minutesAgo", { count: Math.max(1, Math.floor(age / 60_000)) });
  if (age < 86_400_000)
    return t("conversationSearch.hoursAgo", { count: Math.max(1, Math.floor(age / 3_600_000)) });
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate())
    return t("conversationSearch.yesterday");
  if (age < 7 * 86_400_000)
    return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(date);
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date);
}

export function ConversationSearchDialog({
  open,
  desktop,
  onClose,
  onOpenSession,
}: {
  open: boolean;
  desktop: DesktopController;
  onClose: () => void;
  onOpenSession: (sessionId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const labels = useSessionDisplayLabels();
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const normalizedQuery = query.trim();
  const projects = useStore(desktop.projectStore, state => state.items);
  const recent = useMemo(() => open ? recentSearchResults(desktop.workspace, projects) : [], [open, desktop.workspace, projects]);
  const search = useQuery(conversationSearchQueryOptions(
    desktopApi(),
    debouncedQuery,
    open && Boolean(debouncedQuery),
  ));
  const waitingForQuery = Boolean(normalizedQuery) && normalizedQuery !== debouncedQuery;
  const results = normalizedQuery
    ? waitingForQuery ? [] : search.data?.results ?? []
    : recent;
  const loading = Boolean(normalizedQuery) && (waitingForQuery || search.isFetching);
  const failed = Boolean(normalizedQuery) && !waitingForQuery && search.isError;
  const incomplete = Boolean(normalizedQuery) && !waitingForQuery && search.data?.incomplete;
  const locale = i18n.resolvedLanguage?.startsWith("zh") ? "zh-CN" : "en-US";

  useEffect(() => {
    if (!open) {
      setQuery("");
      setDebouncedQuery("");
      setSelectedIndex(0);
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 180);
    return () => window.clearTimeout(timer);
  }, [open, query]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    inputRef.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, [open]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [normalizedQuery, debouncedQuery, search.data]);

  useEffect(() => {
    rowRefs.current[selectedIndex]?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, results.length]);

  useEffect(() => {
    if (open) return;
    void queryClient.cancelQueries({ queryKey: conversationSearchQueryKeys.all }).finally(() => {
      queryClient.removeQueries({ queryKey: conversationSearchQueryKeys.all });
    });
  }, [open, queryClient]);

  if (!open) return null;

  const close = () => onClose();
  const openSelected = (index = selectedIndex) => {
    const result = results[index];
    if (!result) return;
    onOpenSession(result.sessionId);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown" && results.length > 0) {
      event.preventDefault();
      setSelectedIndex((index) => (index + 1) % results.length);
    } else if (event.key === "ArrowUp" && results.length > 0) {
      event.preventDefault();
      setSelectedIndex((index) => (index - 1 + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      openSelected();
    }
  };
  const heading = normalizedQuery
    ? t("conversationSearch.results", { count: results.length })
    : t("conversationSearch.recent");
  const statusMessage = failed
    ? t("conversationSearch.failed")
    : incomplete && results.length === 0
      ? t("conversationSearch.incomplete")
      : loading
        ? ""
        : results.length === 0
          ? normalizedQuery
            ? t("conversationSearch.noResults")
            : t("conversationSearch.noRecent")
          : "";

  return (
    <dialog
      ref={dialogRef}
      className="conversation-search-dialog cube-conversation-search"
      role="dialog"
      aria-label={t("conversationSearch.title")}
      aria-modal="true"
      data-testid="conversation-search-dialog"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) close();
      }}
      onKeyDown={onKeyDown}
    >
      <div className="conversation-search-shell">
        <div className="conversation-search-input-row">
          <span className="conversation-search-icon conversation-search-icon-leading" aria-hidden="true" />
          <div className="conversation-search-query">
            <input
              ref={inputRef}
              type="text"
              aria-label={t("conversationSearch.title")}
              aria-controls="conversation-search-results"
              aria-activedescendant={results[selectedIndex] ? `conversation-search-result-${results[selectedIndex]!.sessionId}` : undefined}
              placeholder={t("conversationSearch.placeholder")}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSelectedIndex(0);
              }}
              autoComplete="off"
              maxLength={200}
              spellCheck={false}
            />
            {normalizedQuery ? (
              <button
                type="button"
                className="conversation-search-clear"
                aria-label={t("conversationSearch.clear")}
                onClick={() => {
                  setQuery("");
                  setSelectedIndex(0);
                  inputRef.current?.focus();
                }}
              >
                <span className="conversation-search-icon conversation-search-icon-close" aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="conversation-search-escape"
            aria-label={t("conversationSearch.close")}
            onClick={close}
          >
            <span className="conversation-search-icon conversation-search-icon-close" aria-hidden="true" />
          </button>
        </div>
        <section
          className="conversation-search-results"
          aria-busy={loading}
        >
          <div className="conversation-search-list-heading" aria-live="polite">
            {heading}
          </div>
          {incomplete && results.length > 0 ? (
            <p className="conversation-search-incomplete" role="status">{t("conversationSearch.incomplete")}</p>
          ) : null}
          <div id="conversation-search-results" className="conversation-search-list" role="listbox" aria-label={heading}>
            {results.map((result, index) => (
              <button
                type="button"
                role="option"
                aria-selected={index === selectedIndex}
                id={`conversation-search-result-${result.sessionId}`}
                key={result.sessionId}
                ref={(element) => { rowRefs.current[index] = element; }}
                className={`conversation-search-result${index === selectedIndex ? " is-selected" : ""}`}
                onMouseEnter={() => setSelectedIndex(index)}
                onClick={() => openSelected(index)}
              >
                <span className="conversation-search-icon conversation-search-icon-result" aria-hidden="true" />
                <span className="conversation-search-summary">
                  <span className="conversation-search-title">{displayTitle(result, labels)}</span>
                  <span className="conversation-search-context">
                    {result.kind === "work" ? "Work" : "Chat"} · {groupLabel(result.group, t)}
                  </span>
                </span>
                <time className="conversation-search-date" dateTime={result.updatedAt} title={new Date(result.updatedAt).toLocaleString(locale)}>
                  {relativeDate(result.updatedAt, t, locale)}
                </time>
              </button>
            ))}
          </div>
          {loading && results.length === 0 ? (
            <div className="conversation-search-state" role="status">{t("conversationSearch.searching")}</div>
          ) : null}
          {!loading && statusMessage ? (
            <div className="conversation-search-state" role={failed ? "alert" : "status"}>
              <span>{statusMessage}</span>
              {failed ? (
                <button type="button" onClick={() => void search.refetch()}>{t("conversationSearch.retry")}</button>
              ) : null}
            </div>
          ) : null}
        </section>
        <footer className="conversation-search-footer">
          <span><kbd>↑</kbd><kbd>↓</kbd>{t("conversationSearch.navigate")}</span>
          <span><kbd>Enter</kbd>{t("conversationSearch.open")}</span>
          <span><kbd>Esc</kbd>{t("conversationSearch.close")}</span>
          <span className="conversation-search-scope">{t("conversationSearch.scope")}</span>
        </footer>
      </div>
    </dialog>
  );
}
