import {
  SettingsConfirmDialog,
  SettingsPageHeader,
} from "./components/SettingsPrimitives";
import { useState } from "react";
import { ConnectionQuotaSummary } from "../usage/QuotaSummary";
import { CubeIcon } from "../ui/CubeIcon";
import { Modal, toast } from "@heroui/react";
import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AuthProvider, AuthSnapshot } from "../../shared/auth-types";
import type { AuthHandlers } from "./auth-handlers";
import { AiConnectionForm } from "../ai-connections/AiConnectionForm";
import { useAiConnection } from "../ai-connections/useAiConnection";
import {
  connectionEditorSeed,
  savedConnections,
} from "../ai-connections/connection-editor";
import { ProviderBrandIcon } from "../onboarding/components/ProviderBrandIcon";
import { btn, btnIcon, btnPrimary } from "../ui";

function ConnectionEditor({
  editing,
  auth,
  disabled,
  currentModel,
  onClose,
  ...handlers
}: {
  editing?: AuthProvider;
  auth?: AuthSnapshot;
  disabled: boolean;
  currentModel?: string;
  onClose: () => void;
} & Omit<AuthHandlers, "onRefreshModels">) {
  const { t } = useTranslation();
  const connection = useAiConnection({
    ...handlers,
    auth,
    disabled,
    editing,
    selectedModel: currentModel,
    onFinish: () => {
      toast.success(t("settings.connections.saved"));
      onClose();
    },
    onFeedback: (kind, message) => {
      if (kind === "info") toast.info(message);
      else toast[kind](message);
    },
  });
  const [closing, setClosing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const close = async (confirmed = false) => {
    if (closing) return;
    if (dirty && !confirmed) {
      setDiscard(true);
      return;
    }
    setClosing(true);
    try {
      await connection.dismiss(onClose);
    } finally {
      setClosing(false);
    }
  };
  return (
    <>
      <Modal.Root
        isOpen
        onOpenChange={(open) => {
          if (!open) void close();
        }}
      >
        <Modal.Backdrop>
          <Modal.Container size="md">
            <Modal.Dialog
              className="connection-editor-dialog"
              data-testid="connection-editor"
              data-subdialog-open={discard || undefined}
            >
              <Modal.Header className="connection-editor-header">
                <div>
                  <Modal.Heading>
                    {t(
                      editing
                        ? "settings.connections.editTitle"
                        : "settings.connections.addTitle",
                    )}
                  </Modal.Heading>
                  <p className="mb-0 mt-1.5 text-[13px] leading-5 text-muted">
                    {t(
                      editing?.credentialType === "oauth"
                        ? "settings.connections.oauthToApiKeyHint"
                        : editing
                          ? "settings.connections.editHint"
                          : "onboarding.connect.subtitle",
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  className="cube-close-button enabled:cursor-pointer disabled:cursor-not-allowed!"
                  aria-label={t("settings.connections.close")}
                  data-testid="connection-editor-close"
                  disabled={closing}
                  onClick={() => void close()}
                >
                  <CubeIcon name="xmark" size={16} />
                </button>
              </Modal.Header>
              <Modal.Body className="connection-editor-body mt-5">
                <div onChangeCapture={() => setDirty(true)}>
                  <AiConnectionForm
                    variant="settings"
                    connection={connection}
                    auth={auth}
                    disabled={disabled || closing}
                  />
                </div>
              </Modal.Body>
              {editing && (
                <Modal.Footer>
                  <button type="button" className={btn} disabled={closing} onClick={() => void close()}>
                    {t("onboarding.connect.actions.back")}
                  </button>
                </Modal.Footer>
              )}
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal.Root>
      <SettingsConfirmDialog
        open={discard}
        title={t("settingsSurface.discardTitle")}
        cancelLabel={t("settingsSurface.cancel")}
        confirmLabel={t("settingsSurface.discard")}
        onCancel={() => setDiscard(false)}
        onConfirm={() => {
          setDiscard(false);
          void close(true);
        }}
        pending={closing}
        testId="connection-discard-dialog"
      >
        <p>{t("settingsSurface.discardBody")}</p>
      </SettingsConfirmDialog>
    </>
  );
}

export function ModelConnectionsPage({
  auth,
  disabled,
  agentBusy = false,
  currentProvider,
  currentModel,
  onRetryCredentials,
  onOpenDiagnostics,
  onRefreshModels,
  ...handlers
}: {
  auth?: AuthSnapshot;
  disabled: boolean;
  agentBusy?: boolean;
  currentProvider?: string;
  currentModel?: string;
  onRetryCredentials?: () => Promise<void>;
  onOpenDiagnostics?: () => void;
} & AuthHandlers) {
  const { t } = useTranslation();
  const [editor, setEditor] = useState<{ provider?: AuthProvider } | null>(
    null,
  );
  const [deleting, setDeleting] = useState<AuthProvider | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const [checkingStorage, setCheckingStorage] = useState(false);
  const [refreshingProvider, setRefreshingProvider] = useState<string | null>(null);
  const providers = savedConnections(auth?.providers ?? []);
  const storageIssues = Boolean(auth?.storageIssues?.length);
  const storageUnavailable = Boolean(
    auth?.storageIssues?.some((issue) => !issue.providerId),
  );
  const busy = disabled || agentBusy || removing || storageUnavailable || refreshingProvider !== null;
  const empty = auth && providers.length === 0 && !storageUnavailable;
  const refreshModels = async (provider: AuthProvider) => {
    if (busy || provider.status !== "configured") return;
    setRefreshingProvider(provider.providerId);
    try {
      await onRefreshModels(provider.providerId);
      toast.success(t("settingsSurface.modelRefresh.success"));
    } catch {
      toast.danger(t("settingsSurface.modelRefresh.failed"));
    } finally {
      setRefreshingProvider(null);
    }
  };
  const addModel = (
    <button
      type="button"
      data-testid="connection-add"
      className={`${empty ? btnPrimary : btn} settings-action shrink-0 enabled:cursor-pointer disabled:cursor-not-allowed!`}
      disabled={disabled || removing || !auth || storageUnavailable || refreshingProvider !== null}
      onClick={() => setEditor({})}
    >
      {!empty && <CubeIcon name="plus" size={16} />}
      {t("settings.connections.add")}
    </button>
  );
  return (
    <section className="model-connections-page" data-testid="auth-page">
      <SettingsPageHeader
        title={t(empty ? "settings.connections.title" : "settingsSurface.modelsTitle")}
        description={t("settingsSurface.modelsDescription")}
      />
      {storageIssues && (
        <div
          role="alert"
          className="settings-notice"
          data-testid="credential-storage-unavailable"
        >
          <div>
            <p className="m-0 text-sm">
              {t(
                storageUnavailable
                  ? "settings.connections.storageUnavailable"
                  : "settings.connections.partialStorageUnavailable",
              )}
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                className={btn}
                disabled={disabled || checkingStorage || !onRetryCredentials}
                data-testid="credential-storage-retry"
                onClick={() => {
                  if (!onRetryCredentials || checkingStorage) return;
                  setCheckingStorage(true);
                  void onRetryCredentials().finally(() =>
                    setCheckingStorage(false),
                  );
                }}
              >
                {t("settings.connections.retryStorage")}
              </button>
              <button
                type="button"
                className={btn}
                disabled={!onOpenDiagnostics}
                data-testid="credential-storage-doctor"
                onClick={onOpenDiagnostics}
              >
                {t("settings.connections.openDiagnostics")}
              </button>
            </div>
          </div>
        </div>
      )}
      {!empty && (
        <div className="model-connections-toolbar">
          <span>
            {auth && t("settings.connections.count", { count: providers.length })}
          </span>
          {addModel}
        </div>
      )}
      {!auth ? (
        <p role="status" className="text-sm text-muted">
          {t("settings.modelUnavailable")}
        </p>
      ) : empty ? (
        <div className="model-connections-empty" data-testid="connections-empty">
          <img src="./assets/settings-mcp-empty.svg" width="32" height="32" alt="" />
          <h2>{t("settings.connections.empty")}</h2>
          <p>{t("settings.connections.emptyHint")}</p>
          {addModel}
        </div>
      ) : (
        <>
          <ul
            className="settings-connections-list"
            data-testid="connections-list"
          >
            {providers.map((item) => {
              const seed = connectionEditorSeed(item);
              const current = item.providerId === currentProvider;
              const refreshing = item.providerId === refreshingProvider;
              const model =
                item.models.length > 0
                  ? current && currentModel
                    ? currentModel
                    : item.models[0].id
                  : undefined;
              return (
                <li
                  key={item.providerId}
                  className="model-connection-row"
                  data-testid={`connection-row-${item.providerId}`}
                >
                  <ProviderBrandIcon
                    provider={seed.officialId ?? seed.relayId}
                    size={32}
                  />
                  <div className="model-connection-identity">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="text-[14px] font-medium text-foreground break-words">
                        {item.name}
                      </strong>
                      {current && (
                        <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] text-accent">
                          {t("settings.connections.default")}
                        </span>
                      )}
                    </div>
                    {item.status === "configured" && item.credentialType === "oauth" && item.quotaIdentity && (
                      <ConnectionQuotaSummary providerId={item.providerId} identity={item.quotaIdentity} />
                    )}
                    {model && (
                      <p className="model-connection-model" title={model}>
                        {model}
                      </p>
                    )}
                    <p className="model-connection-protocol">
                      {item.credentialType === "oauth" ? "OAuth" : "API Key"}
                    </p>
                    {item.baseUrl && (
                      <p
                        className="model-connection-endpoint"
                        title={item.baseUrl}
                      >
                        {item.baseUrl}
                      </p>
                    )}
                  </div>
                  <div
                    className="model-connection-status"
                    data-status={item.status}
                    role="status"
                  >
                    {t(
                      item.credentialType === "oauth"
                        ? `auth.status.${item.status}`
                        : [
                            `auth.apiKeyStatus.${item.status}`,
                            `auth.status.${item.status}`,
                          ],
                    )}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      className={`${btnIcon} enabled:cursor-pointer disabled:cursor-not-allowed!`}
                      title={t("settingsSurface.modelRefresh.label")}
                      aria-label={t("settingsSurface.modelRefresh.provider", { name: item.name })}
                      aria-busy={refreshing}
                      data-testid={`connection-refresh-${item.providerId}`}
                      disabled={busy || item.status !== "configured"}
                      onClick={() => void refreshModels(item)}
                    >
                      <RefreshCw size={16} className={refreshing ? "motion-safe:animate-spin" : undefined} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`${btnIcon || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
                      title={t("auth.edit")}
                      aria-label={t("settings.connections.editAria", {
                        name: item.name,
                      })}
                      data-testid={`connection-edit-${item.providerId}`}
                      disabled={busy || item.status === "unavailable"}
                      onClick={() => setEditor({ provider: item })}
                    >
                      <span
                        aria-hidden="true"
                        className="model-connection-action-icon"
                        style={{
                          maskImage: "url(./assets/cube-settings/pencil.svg)",
                        }}
                      />
                    </button>
                    <button
                      type="button"
                      className={`${btnIcon} hover:text-danger enabled:cursor-pointer disabled:cursor-not-allowed!`}
                      title={t("auth.delete")}
                      aria-label={t("settings.connections.deleteAria", {
                        name: item.name,
                      })}
                      data-testid={`connection-delete-${item.providerId}`}
                      disabled={busy || item.status === "unavailable"}
                      onClick={() => {
                        setRemoveError("");
                        setDeleting(item);
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className="model-connection-action-icon"
                        style={{
                          maskImage:
                            "url(./assets/cube-settings/trash-bin.svg)",
                        }}
                      />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div className="settings-notice model-connections-footnote">
        <CubeIcon name="locked" size={20} className="shrink-0" />
        <div>
          <p className="m-0 text-[13px] text-foreground">
            {t("settings.connections.storage")}
          </p>
          <p className="mb-0 mt-1 text-xs leading-5 text-muted">
            {t("settings.connections.statusHint")}
          </p>
        </div>
      </div>
      {editor && (
        <ConnectionEditor
          key={editor.provider?.providerId ?? "new"}
          editing={editor.provider}
          currentModel={
            editor.provider?.providerId === currentProvider
              ? currentModel
              : undefined
          }
          auth={auth}
          disabled={disabled || (agentBusy && Boolean(editor.provider))}
          onClose={() => setEditor(null)}
          {...handlers}
        />
      )}
      <Modal.Root
        isOpen={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open && !removing) setDeleting(null);
        }}
      >
        <Modal.Backdrop
          isDismissable={!removing}
          isKeyboardDismissDisabled={removing}
        >
          <Modal.Container size="sm">
            <Modal.Dialog data-testid="connection-delete-dialog">
              <Modal.Header>
                <Modal.Heading>
                  {t("settings.connections.deleteTitle")}
                </Modal.Heading>
              </Modal.Header>
              <Modal.Body>
                <p className="text-sm leading-6 text-muted">
                  {t("settings.connections.deleteHint", {
                    name: deleting?.name,
                  })}
                </p>
                {removeError && (
                  <p role="alert" className="text-sm text-danger">
                    {removeError}
                  </p>
                )}
              </Modal.Body>
              <Modal.Footer>
                <button
                  type="button"
                  className={`${btn || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
                  autoFocus
                  disabled={removing}
                  onClick={() => setDeleting(null)}
                >
                  {t("auth.cancel")}
                </button>
                <button
                  type="button"
                  className="btn btn-danger enabled:cursor-pointer disabled:cursor-not-allowed!"
                  data-testid="connection-delete-confirm"
                  disabled={busy}
                  onClick={() => {
                    if (!deleting) return;
                    setRemoving(true);
                    void (
                      deleting.custom
                        ? handlers.onDelete(deleting.providerId)
                        : handlers.onLogout(deleting.providerId)
                    )
                      .then(() => {
                        setDeleting(null);
                        toast.success(t("settings.connections.removed"));
                      })
                      .catch((error) => {
                        setRemoveError(
                          error instanceof Error
                            ? error.message
                            : String(error),
                        );
                      })
                      .finally(() => setRemoving(false));
                  }}
                >
                  {t("auth.delete")}
                </button>
              </Modal.Footer>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      </Modal.Root>
    </section>
  );
}
