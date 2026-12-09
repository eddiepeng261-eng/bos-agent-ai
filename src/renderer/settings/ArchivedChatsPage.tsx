import {
  SettingsConfirmDialog,
  SettingsRow,
} from "./components/SettingsPrimitives";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSessionDisplayLabels } from "../i18n";
import {
  projectName,
  sessionDisplayTitle,
  type SessionDisplayLabels,
  type SessionSummary,
} from "../../shared/workspace";
import "./ArchivedChatsPage.css";

function archivedLabel(
  archivedAt: string | null,
  t: (key: string, options?: Record<string, unknown>) => string,
  language: string,
) {
  if (!archivedAt) return t("archived.unknownTime");
  const date = new Date(archivedAt);
  if (Number.isNaN(date.getTime())) return t("archived.unknownTime");
  return t("archived.archivedAt", {
    date: new Intl.DateTimeFormat(language, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date),
  });
}

function rowTitle(session: SessionSummary, labels: SessionDisplayLabels): string {
  return sessionDisplayTitle(
    session,
    session.unbound ? "" : projectName(session.cwd),
    labels,
  );
}

/** HeroUI alert dialog before permanently deleting an archived chat. */
function DeleteConfirmDialog({
  name,
  open,
  disabled,
  onCancel,
  onConfirm,
}: {
  name: string;
  open: boolean;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <SettingsConfirmDialog
      open={open}
      title={t("archived.deleteTitle")}
      cancelLabel={t("archived.cancel")}
      confirmLabel={t("archived.delete")}
      dangerous
      confirmDisabled={disabled}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      <p>
        {t("archived.deleteBody", { name })}
      </p>
    </SettingsConfirmDialog>
  );
}

export function ArchivedChatsPage({
  focusSessionId,
  sessions,
  disabled,
  restoreDisabled,
  restore,
  remove,
}: {
  focusSessionId?: string;
  sessions: SessionSummary[];
  disabled: boolean;
  restoreDisabled: boolean;
  restore: (sessionId: string) => void;
  remove: (sessionId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const labels = useSessionDisplayLabels();
  const [query, setQuery] = useState("");
  const [pendingDelete, setPendingDelete] = useState<SessionSummary | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const focusRow = useRef<HTMLLIElement>(null);
  const needle = query.trim().toLocaleLowerCase(i18n.language);
  const filteredRows = sessions.filter((session) => {
    if (!needle) return true;
    const project = session.unbound ? t("archived.unboundSession") : projectName(session.cwd);
    return [rowTitle(session, labels), project].some((value) =>
      value.toLocaleLowerCase(i18n.language).includes(needle));
  });
  const focusKey = sessions.find(session => session.id === focusSessionId)?.id;
  const isEmpty = sessions.length === 0;
  useEffect(() => {
    focusRow.current?.scrollIntoView({ block: "center" });
    focusRow.current?.focus();
  }, [focusKey]);
  return (
    <main
      className={`archived-chats-page${isEmpty ? " archived-chats-page-empty" : ""}`}
    >
      <div className="archived-chats-content">
        <header className="archived-chats-heading">
          <h1>{t("archived.pageTitle")}</h1>
          <p>{t("archived.pageDescription")}</p>
        </header>
        {!isEmpty && (
          <label className="archived-chats-search">
            <img
              src="./assets/archived-chats/search.svg"
              alt=""
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t("archived.searchPlaceholder")}
              placeholder={t("archived.searchPlaceholder")}
            />
          </label>
        )}
        {!isEmpty && (
          <p className="archived-chats-count">
            {t(needle ? "archived.searchCount" : "archived.count", { count: needle ? filteredRows.length : sessions.length })}
          </p>
        )}
        <section
          className={`archived-chats-card${isEmpty ? " archived-chats-card-empty" : ""}`}
          aria-label={t("archived.listAria")}
        >
          {needle && !isEmpty && filteredRows.length === 0 && (
            <p className="archived-chats-state" role="status">{t("archived.noSearchResults")}</p>
          )}
          {isEmpty ? (
            <div data-testid="archived-chats-empty">
              <SettingsRow
                label={t("archived.emptyTitle")}
                description={t("archived.emptyBody")}
              >
                {null}
              </SettingsRow>
            </div>
          ) : (
            <ul
              className="archived-chats-list"
              aria-label={t("archived.listAria")}
            >
              {filteredRows.map((session) => {
                const focused = session.id === focusSessionId;
                const title = rowTitle(session, labels);
                const project = session.unbound ? t("archived.unboundSession") : projectName(session.cwd);
                const mode = t(session.kind === "chat" ? "archived.chat" : "archived.work");
                return (
                  <li
                    className="archived-chats-row"
                    key={session.id}
                    ref={focused ? focusRow : undefined}
                    tabIndex={focused ? -1 : undefined}
                  >
                    <div className="archived-chats-information">
                      <strong>
                        {title}
                        {focused && (
                          <span
                            role="status"
                            className="ml-2 text-xs text-muted"
                          >
                            {t("notifications.archived")}
                          </span>
                        )}
                      </strong>
                      <span>
                        {project} · {mode} ·{" "}
                        {archivedLabel(session.archivedAt, t, i18n.language)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="archived-chats-delete btn-icon"
                      disabled={disabled}
                      aria-label={t("archived.deleteAria", { name: title })}
                      onClick={() => {
                        setPendingDelete(session);
                        setDeleteOpen(true);
                      }}
                    >
                      <img
                        src="./assets/archived-chats/trash.svg"
                        alt=""
                        aria-hidden="true"
                      />
                    </button>
                    <button
                      type="button"
                      className="archived-chats-restore"
                      disabled={disabled || restoreDisabled}
                      onClick={() => restore(session.id)}
                    >
                      {t("archived.restore")}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {pendingDelete && (
          <DeleteConfirmDialog
            name={rowTitle(pendingDelete, labels)}
            open={deleteOpen}
            disabled={disabled}
            onCancel={() => setDeleteOpen(false)}
            onConfirm={() => {
              setDeleteOpen(false);
              remove(pendingDelete.id);
            }}
          />
        )}
      </div>
    </main>
  );
}
