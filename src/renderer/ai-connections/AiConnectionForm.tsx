import { useTranslation } from "react-i18next";
import { AnimatePresence, motion } from "motion/react";
import { OfficialConnectSection } from "../onboarding/components/OfficialConnectSection";
import { RelayConnectSection } from "../onboarding/components/RelayConnectSection";
import { SegmentedControl } from "../onboarding/components/SegmentedControl";
import { useStartupReducedMotion } from "../onboarding/StartupStage";
import type { AuthSnapshot } from "../../shared/auth-types";
import type { useAiConnection } from "./useAiConnection";

export function AiConnectionForm({
  connection,
  auth,
  disabled,
  variant = "startup",
  actionsTarget,
}: {
  connection: ReturnType<typeof useAiConnection>;
  auth?: AuthSnapshot;
  disabled: boolean;
  variant?: "startup" | "settings";
  actionsTarget?: HTMLElement | null;
}) {
  const { t } = useTranslation();
  const reduced = useStartupReducedMotion();
  const apiDisabled = disabled || connection.oauth.busy;
  const {
    activeTab,
    handleTabChange,
    selectedOfficial,
    setSelectedOfficial,
    isSavingOfficialKey,
    isSubmittingRelay,
    notice,
    handleSaveOfficialKey,
    cancelConnection,
    selectedRelayPresetId,
    handleSelectRelayPreset,
    relayConnectionName,
    setRelayConnectionName,
    relayConnectionNameEdited,
    relayBaseUrl,
    setRelayBaseUrl,
    relayApiKey,
    setRelayApiKey,
    relayModel,
    setRelayModel,
    setRelayImageModels,
    relayAvailableModels,
    publicCandidates,
    setRelayAvailableModels,
    handleFetchRelayModels,
    isFetchingRelayModels,
    handleSubmitRelay,
    relaySubmitError,
    setRelaySubmitError,
    invalidateCatalog,
    relayApi,
    setRelayApi,
    selectedModel,
    setSelectedModel,
    officialAvailableModels,
    isRefreshingOfficialCatalog,
    handleRefreshOfficialCatalog,
  } = connection;
  return (
    <div className="ai-connection-form" data-testid="ai-connection-form">
      {/* 顶部分段控制器 */}
      {!connection.editing && (
        <SegmentedControl
          activeTab={activeTab}
          onChange={handleTabChange}
          disabled={
            apiDisabled ||
            Boolean(connection.editing) ||
            isSavingOfficialKey ||
            isSubmittingRelay
          }
        />
      )}

      {/* 警告或提示横幅 */}
      <AnimatePresence>
        {isSavingOfficialKey || isSubmittingRelay ? (
          <motion.div
            key="alert-progress"
            initial={
              reduced ? false : { opacity: 0, height: 0, marginBottom: 0 }
            }
            animate={{ opacity: 1, height: "auto", marginBottom: 16 }}
            exit={
              reduced ? undefined : { opacity: 0, height: 0, marginBottom: 0 }
            }
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            role="status"
            data-testid="connection-progress-alert"
            className="overflow-hidden rounded-lg border border-blue-100 bg-blue-50/80 px-3.5 py-2.5 text-[12px] text-blue-700 leading-[18px]"
          >
            {t("onboarding.connect.verification.progress")}
          </motion.div>
        ) : notice ? (
          <motion.div
            key="alert-notice"
            initial={
              reduced ? false : { opacity: 0, height: 0, marginBottom: 0 }
            }
            animate={{ opacity: 1, height: "auto", marginBottom: 16 }}
            exit={
              reduced ? undefined : { opacity: 0, height: 0, marginBottom: 0 }
            }
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            role="alert"
            className="overflow-hidden rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-800"
          >
            {notice}
          </motion.div>
        ) : null}
      </AnimatePresence>
      {/* Tab 页面主体 */}
      <div className="ai-connection-content min-h-[200px]">
        <AnimatePresence mode="wait" initial={false}>
          {activeTab === "official" || activeTab === "authorize" ? (
            <motion.div
              key="official-tab-content"
              initial={reduced ? false : { opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -5 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              <OfficialConnectSection
                authMode={connection.officialAuthMode}
                onAuthModeChange={connection.changeOfficialAuthMode}
                switchDisabled={
                  disabled ||
                  isSavingOfficialKey ||
                  isSubmittingRelay ||
                  connection.oauth.cancelling
                }
                oauth={
                  connection.oauth.available
                    ? {
                        onAuthorize: connection.oauth.authorize,
                        onCancel: () => connection.oauth.cancel(),
                        busy: connection.oauth.busy,
                        cancelling: connection.oauth.cancelling,
                        configured: connection.oauth.configured,
                        disabled:
                          disabled || isSavingOfficialKey || isSubmittingRelay,
                      }
                    : undefined
                }
                auth={auth}
                hasSavedApiKey={connection.hasSavedApiKey}
                lockProvider={Boolean(connection.editing)}
                selectedProvider={selectedOfficial}
                onSelectProvider={(id) => {
                  setSelectedOfficial(id);
                }}
                onSaveApiKey={handleSaveOfficialKey}
                isSavingKey={isSavingOfficialKey}
                onCancelKey={() => void cancelConnection().catch(() => {})}
                busy={apiDisabled || isSavingOfficialKey || isSubmittingRelay}
                availableModels={publicCandidates?.target === "official" ? publicCandidates.models : officialAvailableModels}
                publicCatalog={publicCandidates?.target === "official"}
                selectedModel={selectedModel}
                onSelectModel={(id) => {
                  setSelectedModel(id);
                }}
                onRefreshCatalog={() =>
                  void handleRefreshOfficialCatalog().catch(() => {})
                }
                isRefreshingCatalog={isRefreshingOfficialCatalog}
                editing={Boolean(connection.editing)}
                actionsTarget={actionsTarget}
              />
            </motion.div>
          ) : (
            <motion.div
              key="relay-tab-content"
              initial={reduced ? false : { opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -5 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            >
              <RelayConnectSection
                hasSavedApiKey={connection.hasSavedApiKey}
                lockPreset={Boolean(connection.editing)}
                selectedPresetId={selectedRelayPresetId}
                api={relayApi}
                onApiChange={
                  variant === "settings"
                    ? (api) => {
                        invalidateCatalog();
                        setRelayApi(api);
                        setRelayAvailableModels([]);
                        setRelayImageModels([]);
                        setRelaySubmitError(null);
                      }
                    : undefined
                }
                onSelectPreset={handleSelectRelayPreset}
                connectionName={relayConnectionName}
                onConnectionNameChange={(name) => {
                  relayConnectionNameEdited.current = true;
                  setRelayConnectionName(name);
                }}
                baseUrl={relayBaseUrl}
                onBaseUrlChange={(url) => {
                  invalidateCatalog();
                  setRelayBaseUrl(url);
                  if (!relayConnectionNameEdited.current) {
                    try {
                      setRelayConnectionName(new URL(url).hostname);
                    } catch {
                      setRelayConnectionName("");
                    }
                  }

                  setRelayAvailableModels([]);
                  setRelayImageModels([]);
                  setRelaySubmitError(null);
                }}
                apiKey={relayApiKey}
                onApiKeyChange={(key) => {
                  invalidateCatalog();
                  setRelayApiKey(key);

                  setRelaySubmitError(null);
                }}
                model={relayModel}
                onModelChange={(model) => {
                  setRelayModel(model);

                  setRelaySubmitError(null);
                }}
                availableModels={publicCandidates?.target === "relay" ? publicCandidates.models : relayAvailableModels}
                publicCatalog={publicCandidates?.target === "relay"}
                onFetchModels={handleFetchRelayModels}
                isFetchingModels={isFetchingRelayModels}
                onSubmit={handleSubmitRelay}
                isSubmitting={isSubmittingRelay}
                onCancel={() => void cancelConnection().catch(() => {})}
                submitError={relaySubmitError}
                busy={apiDisabled || isSavingOfficialKey || isSubmittingRelay}
                actionsTarget={actionsTarget}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
