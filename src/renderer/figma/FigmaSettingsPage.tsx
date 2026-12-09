import { ConnectionDialog } from "../settings/components/ConnectionDialog";
import { SettingsConfirmDialog } from "../settings/components/SettingsPrimitives";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { FigmaCommand } from "../../shared/figma";
import { desktopApi } from "../desktop-api";
import { btn, btnPrimary, fieldInput } from "../ui";
import { figmaConnectionQueryOptions, figmaConnectionKey } from "./queries";

export function FigmaSettingsPage({ onClose }: { onClose?: () => void } = {}) {
  const { t } = useTranslation();
  const query = useQuery(figmaConnectionQueryOptions()),
    client = useQueryClient();
  const [editing, setEditing] = useState(
      !!onClose && query.data?.configured === false,
    ),
    [token, setToken] = useState("");
  const [discard, setDiscard] = useState(false);
  const discardClosesDialog = useRef(true);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing && !onClose) {
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLButtonElement>(
            '[data-testid="figma-connect-trigger"]',
          )
          ?.focus(),
      );
    }
    wasEditing.current = editing;
  }, [editing, onClose]);
  function closeEditor(closeDialog = true) {
    if (pending && request.current) {
      void desktopApi().figma({ action: "cancel", requestId: request.current });
    } else if (token) {
      discardClosesDialog.current = closeDialog;
      setDiscard(true);
    } else {
      setEditing(false);
      setError(null);
      if (closeDialog) onClose?.();
    }
  }
  const [pending, setPending] = useState(false),
    [error, setError] = useState<string | null>(null);
  const request = useRef<string | null>(null),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (request.current)
        void desktopApi()
          .figma({ action: "cancel", requestId: request.current })
          .catch(() => {});
    };
  }, []);
  async function run(command: FigmaCommand) {
    setError(null);
    setPending(true);
    request.current = "requestId" in command ? command.requestId : null;
    try {
      const result = await desktopApi().figma(command);
      if (!mounted.current) return;
      if (!result.ok) setError(result.error.code);
      else if (command.action === "save") {
        setToken("");
        setEditing(false);
      }
      await client.invalidateQueries({ queryKey: figmaConnectionKey });
    } catch {
      if (mounted.current) setError("network_failed");
    } finally {
      request.current = null;
      if (mounted.current) setPending(false);
    }
  }
  const snapshot = query.data;
  if (query.isPending) return <p role="status">{t("figma.loading")}</p>;
  if (!snapshot)
    return (
      <div role="alert">
        <p>
          {t(
            `figma.errors.${query.error?.message === "secure_storage_failed" ? "secure_storage_failed" : "network_failed"}`,
          )}
        </p>
        <button
          type="button"
          className={btn}
          onClick={() => void query.refetch()}
        >
          {t("figma.retry")}
        </button>
      </div>
    );
  const content = (
    <section className="figma-connection" aria-label="Figma">
      <div className="space-y-4" data-testid="figma-settings">
        {!snapshot.configured && (
          <p role="status">{t("figma.notConfigured")}</p>
        )}
        <p className="text-sm">{t("figma.permissions")}</p>
        <p className="text-sm">{t("figma.usage")}</p>
        {error && <p role="alert">{t(`figma.errors.${error}`)}</p>}
        {query.isError && (
          <p role="alert">{t("figma.errors.network_failed")}</p>
        )}
        {editing ? (
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending && token.trim())
                void run({
                  action: "save",
                  revision: snapshot.revision,
                  requestId: crypto.randomUUID(),
                  token: token.trim(),
                });
            }}
          >
            <p className="text-sm">{t("figma.instructions")}</p>
            <button
              type="button"
              className={btn}
              onClick={() =>
                void desktopApi().openExternal("https://www.figma.com/")
              }
            >
              {t("figma.open")}
            </button>
            <label className="block" htmlFor="figma-pat">
              {t("figma.token")}
            </label>
            <input
              id="figma-pat"
              data-testid="figma-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              className={fieldInput}
              value={token}
              disabled={pending}
              onChange={(event) => {
                setToken(event.target.value);
                setError(null);
              }}
            />
            <div className="connection-config-actions">
              <button
                type="submit"
                className={btnPrimary}
                disabled={pending || !token.trim()}
              >
                {pending ? t("figma.working") : t("figma.save")}
              </button>
              <button
                type="button"
                className={btn}
                onClick={() => {
                  if (pending && request.current)
                    void desktopApi().figma({
                      action: "cancel",
                      requestId: request.current,
                    });
                  else closeEditor(!onClose || !snapshot.configured);
                }}
              >
                {t("figma.cancel")}
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={btnPrimary}
              data-testid="figma-connect-trigger"
              disabled={pending}
              onClick={() => {
                setEditing(true);
                setError(null);
              }}
            >
              {t(snapshot.configured ? "figma.replace" : "figma.connect")}
            </button>
            {snapshot.configured && (
              <>
                <button
                  type="button"
                  className={btn}
                  disabled={pending}
                  onClick={() =>
                    void run({
                      action: "verify",
                      revision: snapshot.revision,
                      requestId: crypto.randomUUID(),
                    })
                  }
                >
                  {pending ? t("figma.working") : t("figma.verify")}
                </button>
                <button
                  type="button"
                  className={btn}
                  disabled={pending}
                  onClick={() =>
                    void run({
                      action: "disconnect",
                      revision: snapshot.revision,
                    })
                  }
                >
                  {t("figma.disconnect")}
                </button>
              </>
            )}
          </div>
        )}
        <p className="text-sm text-muted">{t("figma.storage")}</p>
      </div>
    </section>
  );
  if (!editing && !onClose) return content;
  return (
    <>
      <ConnectionDialog
        title={t("figma.title")}
        closeLabel={t("figma.cancel")}
        onClose={() => closeEditor()}
        pending={pending}
        subdialog={discard}
        testId="figma-connection-dialog"
      >
        {content}
      </ConnectionDialog>
      <SettingsConfirmDialog
        open={discard}
        title={t("mcp.discardTitle")}
        cancelLabel={t("mcp.keepEditing")}
        confirmLabel={t("mcp.discardChanges")}
        onCancel={() => setDiscard(false)}
        onConfirm={() => {
          setToken("");
          setEditing(false);
          setError(null);
          setDiscard(false);
          if (discardClosesDialog.current) onClose?.();
        }}
        testId="figma-discard-dialog"
      >
        <p>{t("mcp.discardBody")}</p>
      </SettingsConfirmDialog>
    </>
  );
}
