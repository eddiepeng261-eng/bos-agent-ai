import { useTranslation } from "react-i18next";
import type { AuthSnapshot } from "../../../shared/auth-types.js";
import {
  MORE_OFFICIAL_PROVIDERS,
  OFFICIAL_PROVIDERS,
  findOfficialProvider,
  type OfficialProviderItem,
} from "../../../shared/provider-presets.js";
import {
  ProviderSelect,
  type ProviderSelectItem,
} from "../../ai-connections/ProviderSelect";
import { ConnectionModelList } from "../../ai-connections/ConnectionModelList";
import {
  OAuthConnectionAction,
  type OAuthConnectionActionProps,
} from "../../ai-connections/OAuthConnectionAction";
import { OfficialKeyForm } from "./OfficialKeyForm.js";

const OFFICIAL_OPTIONS: readonly ProviderSelectItem[] = [
  ...OFFICIAL_PROVIDERS,
  ...MORE_OFFICIAL_PROVIDERS,
].map((provider) => ({
  id: provider.id,
  label: provider.brand,
  subtitle: provider.name,
  icon: provider.icon,
}));

/**
 * 官方服务商接入面板 (新增与编辑共用)
 * 特点：
 * 1. 服务商统一下拉选择 (官方 6 大直连 + 更多官方服务商)
 * 2. 支持账号授权的服务商默认展示授权；切换后单独展示 API Key 表单
 * 3. 编辑模式展示并支持切换该连接的可用模型
 */
export function OfficialConnectSection({
  auth,
  selectedProvider,
  onSelectProvider,
  onSaveApiKey,
  isSavingKey,
  onCancelKey,
  onKeyChange,
  availableModels = [],
  publicCatalog,
  selectedModel,
  onSelectModel,
  onRefreshCatalog,
  isRefreshingCatalog = false,
  busy = false,
  lockProvider = false,
  hasSavedApiKey = false,
  editing = false,
  defaultOpen = false,
  oauth,
  authMode,
  onAuthModeChange,
  switchDisabled = false,
  actionsTarget,
}: {
  auth?: AuthSnapshot;
  selectedProvider: string;
  onSelectProvider: (id: string) => void;
  onSaveApiKey: (providerId: string, key: string) => Promise<void | boolean>;
  isSavingKey: boolean;
  onCancelKey?: () => void;
  onKeyChange?: () => void;
  availableModels?: readonly { id: string; name: string }[];
  publicCatalog?: boolean;
  selectedModel?: string;
  onSelectModel?: (id: string) => void;
  onRefreshCatalog?: () => void;
  isRefreshingCatalog?: boolean;
  busy?: boolean;
  lockProvider?: boolean;
  hasSavedApiKey?: boolean;
  editing?: boolean;
  defaultOpen?: boolean;
  oauth?: OAuthConnectionActionProps;
  authMode?: "oauth" | "api_key";
  onAuthModeChange?: (mode: "oauth" | "api_key") => Promise<void>;
  switchDisabled?: boolean;
  actionsTarget?: HTMLElement | null;
}) {
  const { t } = useTranslation();
  const providerList = auth?.providers ?? [];
  const activeConfig: OfficialProviderItem =
    findOfficialProvider(selectedProvider) ?? OFFICIAL_PROVIDERS[0];

  const supportsOAuth =
    activeConfig.supportedMethods.includes("oauth") && Boolean(oauth);
  const showOAuth =
    supportsOAuth &&
    (authMode ?? (hasSavedApiKey ? "api_key" : "oauth")) === "oauth";

  // 同一官方服务可以用固定供应商 ID 或相同的端点保存。
  const isProviderConfigured = (provider: OfficialProviderItem) => {
    const isLoginConfigured =
      auth?.login?.status === "configured" &&
        provider.id === "grok" &&
        auth.login.providerId === "xai-oauth";
    if (isLoginConfigured) return true;

    return providerList.some(
      (p) =>
        (p.providerId === provider.id ||
          (provider.id === "grok" && p.providerId === "xai-oauth") ||
          (p.baseUrl &&
            p.baseUrl.replace(/\/+$/, "") ===
              provider.defaultBaseUrl.replace(/\/+$/, ""))) &&
        p.status === "configured",
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <label className="text-[12px] font-medium text-ui-form-muted">
          {t("onboarding.connect.official.selectProvider")}
        </label>
        <ProviderSelect
          items={OFFICIAL_OPTIONS}
          selectedId={selectedProvider}
          onSelect={onSelectProvider}
          isItemConfigured={(id) => {
            const item = findOfficialProvider(id);
            return item ? isProviderConfigured(item) : false;
          }}
          disabled={busy || lockProvider}
          testIdPrefix="official-provider"
          defaultOpen={defaultOpen}
        />
      </div>
      {!showOAuth && (
        <div className="official-key-panel flex flex-col gap-3 rounded-xl border border-ui-divider bg-ui-form-hover/80 p-4">
          <OfficialKeyForm
            provider={activeConfig}
            onSaveApiKey={onSaveApiKey}
            isSavingKey={isSavingKey}
            onCancelKey={onCancelKey}
            onKeyChange={onKeyChange}
            busy={busy}
            hasSavedApiKey={hasSavedApiKey}
            editing={editing}
            actionsTarget={actionsTarget}
          >
            {editing && availableModels.length > 0 && (
              <ConnectionModelList
                models={availableModels}
                countKey={publicCatalog ? "onboarding.connect.relay.publicModels" : undefined}
                selectedId={selectedModel}
                onSelect={(id) => onSelectModel?.(id)}
                onRefresh={onRefreshCatalog}
                isRefreshing={isRefreshingCatalog}
                disabled={busy || isSavingKey}
                testId="official-model-list"
              />
            )}
          </OfficialKeyForm>
        </div>
      )}
      {showOAuth && oauth && <OAuthConnectionAction {...oauth} />}
      {supportsOAuth && (
        <button
          type="button"
          data-testid={
            showOAuth ? "official-use-api-key" : "official-use-oauth"
          }
          disabled={switchDisabled || !onAuthModeChange}
          onClick={() => {
            if (onAuthModeChange)
              void onAuthModeChange(showOAuth ? "api_key" : "oauth").catch(
                () => {},
              );
          }}
          className="self-center text-[12px] text-ui-link hover:underline underline-offset-4 enabled:cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed!"
        >
          {t(
            showOAuth
              ? "onboarding.connect.oauth.useApiKey"
              : "onboarding.connect.oauth.useAccount",
          )}
        </button>
      )}
    </div>
  );
}
