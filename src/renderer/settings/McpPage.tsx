import { ConnectionDialog } from "./components/ConnectionDialog";
import {
  SettingsConfirmDialog,
  SettingsEmptyState,
  SettingsSearch,
} from "./components/SettingsPrimitives";
import { useEffect, useRef, useState, type SetStateAction } from "react";
import { toast } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { mcpSettingsQueryOptions, refreshMcpSettings } from "./mcp-queries";
import {
  emptyForm,
  formFromServer,
  isMcpFormDirty,
  validateMcpForm,
} from "./mcp-form";
import { useTranslation } from "react-i18next";
import { btn, btnPrimary } from "../ui";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { CubeIcon } from "../ui/CubeIcon";
import { McpEditor, McpEditorFooter } from "./McpEditor";
import { McpProbeFeedback } from "./McpProbeFeedback";
import { McpServerList } from "./McpServerList";
import { reportRendererFailure } from "../application-failures";
import { failureReference } from "../../shared/local-failure-report";
import {
  formatUserFacingError,
  parseUserFacingError,
} from "../../shared/user-error";
import type { AgentCommand } from "../../shared/agent";
import type {
  McpProbeResult,
  McpServerInput,
  McpServerView,
  McpSnapshot,
} from "../../shared/mcp";

type AgentAction = (
  command: AgentCommand,
) => Promise<{ mcp?: McpSnapshot; mcpProbe?: McpProbeResult }>;

export function McpPage({
  agentAction,
  disabled,
  taskBusy = false,
  failure,
}: {
  agentAction: AgentAction;
  disabled: boolean;
  taskBusy?: boolean;
  failure: (error: unknown) => void;
}) {
  const query = useQuery(mcpSettingsQueryOptions());
  const queryClient = useQueryClient();
  const mcp = query.data;
  const [form, setForm] = useState<McpServerInput>(emptyForm);
  const [editing, setEditing] = useState<string | null>(null);
  const [initialForm, setInitialForm] = useState<McpServerInput>(emptyForm);
  const [editRevision, setEditRevision] = useState("");
  const [discard, setDiscard] = useState<{ next: string | null } | null>(null);
  const [deleting, setDeleting] = useState<{
    name: string;
    revision: string;
  } | null>(null);
  const [removeError, setRemoveError] = useState("");
  const mutationInFlight = useRef(false);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [probe, setProbe] = useState<McpProbeResult | null>(null);
  const [oauthBusy, setOauthBusy] = useState<{
    name: string;
    action: "login" | "logout" | "cancel";
  } | null>(null);
  const { t } = useTranslation();
  const hadReadError = useRef(false);
  useEffect(() => {
    const recovered = hadReadError.current && !query.isError;
    hadReadError.current = query.isError;
    if (editing && recovered) {
      // Retry disappears on recovery; keep focus within the surviving editor.
      requestAnimationFrame(() => {
        const dialog = document.querySelector<HTMLElement>(
          '[data-testid="mcp-editor-dialog"]',
        );
        if (dialog && !dialog.contains(document.activeElement)) {
          dialog
            .querySelector<HTMLButtonElement>(".connection-config-close")
            ?.focus();
        }
      });
    }
  }, [editing, query.isError]);
  const dirty = editing !== null && isMcpFormDirty(form, initialForm);
  const busy =
    disabled || saving || !!testing || query.isFetching || query.isError;
  const existingBusy = busy || taskBusy;
  const editorBusy = editing === "__new__" ? busy : existingBusy;
  const deleteStale =
    !!deleting &&
    (deleting.revision !== mcp?.revision ||
      !mcp.servers.some((server) => server.name === deleting.name));

  function openEditor(name: string | null) {
    const server = mcp?.servers.find((item) => item.name === name);
    if (name !== null && name !== "__new__" && !server) return;
    const next = server ? formFromServer(server) : emptyForm();
    setEditing(name);
    setForm(next);
    setInitialForm(next);
    setEditRevision(mcp?.revision ?? "");
    setProbe(null);
    setMessage("");
  }

  function requestEditor(name: string | null) {
    // Read errors must not trap a draft behind a modal. Mutations remain locked.
    if (
      disabled ||
      saving ||
      testing ||
      oauthBusy ||
      name === editing ||
      (name !== null && (name === "__new__" ? busy : existingBusy))
    )
      return;
    if (dirty) setDiscard({ next: name });
    else openEditor(name);
  }

  function updateForm(update: SetStateAction<McpServerInput>) {
    setForm(update);
    setProbe(null);
  }

  function requestDelete(name: string) {
    if (!mcp || existingBusy || oauthBusy) return;
    setRemoveError("");
    setDeleting({ name, revision: mcp.revision });
  }

  function modalFailure(error: unknown) {
    const parsed = parseUserFacingError(error);
    const text =
      parsed && !parsed.code
        ? parsed.reason
        : formatUserFacingError(error, (key) => t(key));
    toast.danger(text);
    if (!failureReference(error)) void reportRendererFailure(error);
  }

  async function reload() {
    await query.refetch({ throwOnError: true });
  }

  async function save() {
    if (!mcp || editorBusy || oauthBusy || mutationInFlight.current || !dirty) return;
    const validationError = validateMcpForm(form);
    if (validationError) {
      toast.warning(t(validationError));
      return;
    }
    mutationInFlight.current = true;
    setSaving(true);
    setMessage("");
    setProbe(null);
    try {
      const result = await agentAction({
        action: "saveMcpServer",
        server: form,
        revision: editRevision,
      });
      if (!result.mcp) throw new Error(t("mcp.saveUnconfirmed"));
      await refreshMcpSettings(queryClient);
      openEditor(null);
      setMessage(t("mcp.applyHint"));
    } catch (error) {
      modalFailure(error);
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  }

  async function remove() {
    if (
      !deleting ||
      !mcp ||
      existingBusy ||
      oauthBusy ||
      deleteStale ||
      mutationInFlight.current
    )
      return;
    const target = deleting;
    mutationInFlight.current = true;
    setSaving(true);
    setProbe(null);
    setMessage("");
    setRemoveError("");
    try {
      const result = await agentAction({
        action: "deleteMcpServer",
        name: target.name,
        revision: target.revision,
      });
      if (
        !result.mcp ||
        result.mcp.servers.some((server) => server.name === target.name)
      )
        throw new Error(t("mcp.removeFailed"));
      await refreshMcpSettings(queryClient);
      if (editing === target.name) openEditor(null);
      setDeleting(null);
      setMessage(t("mcp.applyHint"));
    } catch (error) {
      setRemoveError(t("mcp.removeFailed"));
      modalFailure(error);
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  }

  async function toggle(server: McpServerView) {
    if (!mcp || existingBusy || oauthBusy || mutationInFlight.current) return;
    mutationInFlight.current = true;
    setSaving(true);
    try {
      const result = await agentAction({
        action: "setMcpServerEnabled",
        name: server.name,
        enabled: !server.enabled,
        revision: mcp.revision,
      });
      if (result.mcp) await refreshMcpSettings(queryClient);
      setMessage(t("mcp.applyHint"));
    } catch (error) {
      failure(error);
    } finally {
      mutationInFlight.current = false;
      setSaving(false);
    }
  }

  async function testConnection(source: "form" | "saved", name?: string) {
    if (source === "form") {
      const validationError = validateMcpForm(form);
      if (validationError) {
        toast.warning(t(validationError));
        return;
      }
    }
    setTesting(source === "form" ? "__form__" : name || "__saved__");
    setProbe(null);
    setMessage("");
    try {
      const result = await agentAction(
        source === "form"
          ? { action: "testMcpServer", server: form }
          : { action: "testMcpServer", name: name! },
      );
      setProbe(result.mcpProbe ?? { ok: false, reason: "unavailable" });
    } catch (error) {
      setProbe({ ok: false, reason: "failed" });
      void reportRendererFailure(error);
    } finally {
      setTesting(null);
    }
  }

  async function runOAuth(
    action: "mcpOAuthLogin" | "mcpOAuthLogout" | "mcpOAuthCancel",
    name: string,
    doneMessageKey: "mcp.loggedIn" | "mcp.cancelledAuth" | "mcp.loggedOut",
  ) {
    setOauthBusy({
      name,
      action:
        action === "mcpOAuthLogin"
          ? "login"
          : action === "mcpOAuthLogout"
            ? "logout"
            : "cancel",
    });
    setProbe(null);
    setMessage("");
    try {
      const result = await agentAction({ action, name });
      if (result.mcp) await refreshMcpSettings(queryClient);
      // Login resolves even on failure; trust the snapshot, not blind optimism.
      const status = result.mcp?.servers.find((item) => item.name === name)
        ?.oauth?.status;
      const succeeded =
        action === "mcpOAuthLogin"
          ? status === "logged_in"
          : action === "mcpOAuthLogout"
            ? status === "logged_out"
            : status !== "authorizing";
      if (succeeded) setMessage(t(doneMessageKey));
    } catch (error) {
      failure(error);
      void reload().catch(failure);
    } finally {
      setOauthBusy(null);
    }
  }

  const readFailure = (
    <div role="alert">
      <p>{t("mcp.loadFailed")}</p>
      <button
        type="button"
        className={btn}
        disabled={query.isFetching}
        onClick={() => void reload().catch(editing ? modalFailure : failure)}
      >
        {t("mcp.retry")}
      </button>
    </div>
  );

  if (!mcp && query.isPending)
    return (
      <div className="settings-management">
        <p
          className="m-0 inline-flex items-center gap-2 text-[13px] text-muted"
          role="status"
        >
          <LoaderCircle size={16} className="animate-spin" />
          {t("mcp.loading")}
        </p>
      </div>
    );

  if (!mcp) return <div className="settings-management">{readFailure}</div>;

  const servers = mcp.servers.filter((server) =>
    server.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  function addServer() {
    requestEditor("__new__");
  }

  return (
    <div className="settings-management" data-testid="mcp-page">
      {query.isError && !editing && readFailure}
      {(mcp.servers.length > 0 || editing) && (
        <div className="settings-toolbar mcp-toolbar">
          <SettingsSearch
            label={t("mcp.search")}
            value={search}
            onChange={setSearch}
          />
          <button
            type="button"
            className={btn}
            disabled={query.isFetching}
            aria-label={t("mcp.refresh")}
            onClick={() => void reload().catch(failure)}
          >
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          {!editing && (
            <button
              type="button"
              className={`${btnPrimary} settings-action`}
              data-testid="mcp-add-server"
              disabled={busy || !!oauthBusy}
              onClick={addServer}
            >
              <CubeIcon name="plus" size={16} />
              {t("mcp.addServer")}
            </button>
          )}
        </div>
      )}

      {mcp.servers.length === 0 && !editing && (
        <SettingsEmptyState
          icon={<img src="./assets/settings-mcp-empty.svg" alt="" />}
          title={t("mcp.noServers")}
          description={t("mcp.noServersHint")}
        >
          <button
            type="button"
            className={`${btnPrimary} w-auto enabled:cursor-pointer disabled:cursor-not-allowed!`}
            disabled={busy || !!oauthBusy}
            data-testid="mcp-add-server"
            onClick={addServer}
          >
            {t("mcp.addServer")}
          </button>
        </SettingsEmptyState>
      )}

      {mcp.servers.length > 0 && (
        <McpServerList
          servers={servers}
          totalCount={mcp.servers.length}
          editing={editing}
          busy={existingBusy}
          testing={testing}
          oauthBusy={oauthBusy}
          onEdit={(server) => requestEditor(server.name)}
          onDelete={requestDelete}
          onToggle={(server) => void toggle(server)}
          onTest={(name) => void testConnection("saved", name)}
          onOAuth={(action, name, message) =>
            void runOAuth(action, name, message)
          }
        />
      )}

      {editing && (
        <ConnectionDialog
          title={t(
            editing === "__new__"
              ? "mcp.addServerTitle"
              : "mcp.editServerTitle",
          )}
          closeLabel={t("mcp.cancel")}
          onClose={() => requestEditor(null)}
          pending={disabled || saving || !!testing || !!oauthBusy}
          subdialog={!!discard}
          wide
          testId="mcp-editor-dialog"
          footer={
            <McpEditorFooter
              probe={probe}
              dirty={dirty}
              busy={editorBusy || !!oauthBusy}
              testing={testing === "__form__"}
              onTest={() => void testConnection("form")}
              onCancel={() => requestEditor(null)}
            />
          }
        >
          {query.isError && readFailure}
          <McpEditor
            editing={editing}
            form={form}
            setForm={updateForm}
            busy={editorBusy || !!oauthBusy}
            onSave={() => void save()}
          />
        </ConnectionDialog>
      )}

      {!editing && probe && <McpProbeFeedback probe={probe} />}
      {!editing && message && !probe && (
        <p
          className="mt-4 rounded-lg border border-accent/15 bg-accent-soft p-3 text-[13px] font-medium leading-relaxed text-link"
          role="status"
        >
          {message}
        </p>
      )}
      <SettingsConfirmDialog
        open={!!deleting}
        title={t("mcp.removeTitle", { name: deleting?.name })}
        cancelLabel={t("mcp.cancel")}
        confirmLabel={t("mcp.removeServer")}
        dangerous
        pending={saving}
        confirmDisabled={existingBusy || !!oauthBusy || deleteStale}
        error={deleteStale ? t("mcp.configurationChanged") : removeError}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void remove()}
        testId="mcp-delete-dialog"
        confirmTestId="mcp-delete-confirm"
      >
        <p>{t("mcp.removeBody")}</p>
        {deleting?.name === editing && dirty && (
          <p>{t("mcp.removeDraftHint")}</p>
        )}
      </SettingsConfirmDialog>
      <SettingsConfirmDialog
        open={!!discard}
        title={t("mcp.discardTitle")}
        cancelLabel={t("mcp.keepEditing")}
        confirmLabel={t("mcp.discardChanges")}
        dangerous
        confirmDisabled={saving || !!testing || !!oauthBusy}
        onCancel={() => setDiscard(null)}
        onConfirm={() => {
          if (!discard || saving || testing || oauthBusy) return;
          openEditor(discard.next);
          setDiscard(null);
        }}
        testId="mcp-discard-dialog"
        confirmTestId="mcp-discard-confirm"
      >
        <p>{t("mcp.discardBody")}</p>
      </SettingsConfirmDialog>
      <p className="settings-supporting-copy">{t("mcp.intro")}</p>
    </div>
  );
}
