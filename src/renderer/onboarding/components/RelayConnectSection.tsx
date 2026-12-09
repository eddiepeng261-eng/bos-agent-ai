import { btn, btnPrimary, fieldInput } from "../../ui";
import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, EyeOff, Loader2, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  RELAY_PRESETS,
  type PresetModelItem,
  type RelayPreset,
} from "../../../shared/provider-presets.js";
import { AUTH_APIS, type AuthApi } from "../../../shared/auth-types";
import { ProviderSelect } from "../../ai-connections/ProviderSelect";
import { ConnectionModelList } from "../../ai-connections/ConnectionModelList";

/**
 * 特点：
 * 1. 预设驱动：服务商统一下拉选择，主流服务商自动回填 Base URL
 * 2. 模型目录：优先显示服务返回的模型，公开候选单独标明来源
 * 3. 隔离安全：切换预设立即清空已输入的 API Key，防止串 Key
 */
export function RelayConnectSection({
  selectedPresetId,
  onSelectPreset,
  connectionName = "",
  onConnectionNameChange,
  baseUrl,
  onBaseUrlChange,
  apiKey,
  onApiKeyChange,
  model,
  onModelChange,
  availableModels,
  publicCatalog,
  onFetchModels,
  isFetchingModels,
  onSubmit,
  isSubmitting,
  onCancel,
  submitError,
  busy = false,
  lockPreset = false,
  hasSavedApiKey = false,
  api,
  onApiChange,
  actionsTarget,
}: {
  selectedPresetId: string;
  onSelectPreset: (preset: RelayPreset) => void;
  connectionName?: string;
  onConnectionNameChange?: (name: string) => void;
  baseUrl: string;
  onBaseUrlChange: (url: string) => void;
  apiKey: string;
  onApiKeyChange: (key: string) => void;
  model: string;
  onModelChange: (model: string) => void;
  availableModels: readonly PresetModelItem[];
  publicCatalog?: boolean;
  onFetchModels: () => Promise<void>;
  isFetchingModels: boolean;
  onSubmit: () => Promise<void>;
  isSubmitting: boolean;
  onCancel?: () => void;
  submitError: string | null;
  busy?: boolean;
  lockPreset?: boolean;
  hasSavedApiKey?: boolean;
  api?: AuthApi;
  onApiChange?: (api: AuthApi) => void;
  actionsTarget?: HTMLElement | null;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [showKey, setShowKey] = useState(false);
  useEffect(() => setShowKey(false), [selectedPresetId]);
  const activePreset =
    RELAY_PRESETS.find((p) => p.id === selectedPresetId) ?? RELAY_PRESETS[0];

  const isCustom = activePreset.id === "custom";
  const presetItems = RELAY_PRESETS.map((preset) => {
    const displayName = t(
      `onboarding.connect.relayPresets.${preset.id}`,
      { defaultValue: preset.name },
    );
    const fullDisplayName = t(
      `onboarding.connect.relayPresetFull.${preset.id}`,
      { defaultValue: preset.name },
    );
    return {
      id: preset.id,
      label: displayName,
      subtitle: fullDisplayName !== displayName ? fullDisplayName : undefined,
      icon: preset.icon,
    };
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void onSubmit();
  };

  const actions = (
    <>
      <button
        type="submit"
        form={actionsTarget ? formId : undefined}
        data-testid="relay-submit-button"
        disabled={
          busy ||
          isSubmitting ||
          (!apiKey.trim() && !hasSavedApiKey) ||
          !model.trim()
        }
        className={btnPrimary}
      >
        {isSubmitting ? (
          <>
            <Loader2 size={14} className="animate-spin" />
            <span>{t("onboarding.connect.actions.connecting")}</span>
          </>
        ) : (
          t("onboarding.connect.relay.saveAndTest")
        )}
      </button>
      {isSubmitting && onCancel && (
        <button
          type="button"
          data-testid="connection-cancel"
          onClick={onCancel}
          className={btn}
        >
          {t("onboarding.connect.actions.cancel")}
        </button>
      )}
    </>
  );

  return (
    <form
      id={formId}
      onSubmit={handleSubmit}
      className="relay-connect-form flex flex-col gap-4"
    >
      {/* 1. 服务商预设统一下拉选择 */}
      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] font-medium text-ui-form-muted">
          {t("onboarding.connect.relay.selectPreset")}
        </label>
        <ProviderSelect
          items={presetItems}
          selectedId={selectedPresetId}
          onSelect={(id) => {
            const preset = RELAY_PRESETS.find((p) => p.id === id);
            if (preset) {
              onSelectPreset(preset);
              onApiKeyChange(""); // 切换服务商立即清空 Key，防止串 Key
            }
          }}
          disabled={busy || isSubmitting || lockPreset}
          testIdPrefix="relay-preset"
          placeholderKey="onboarding.connect.relay.selectPreset"
        />
      </div>

      <label
        className="flex flex-col gap-1 text-[12px] font-medium text-ui-form-muted"
        htmlFor="relay-connection-name"
      >
        {t("onboarding.connect.relay.connectionName")}
        <input
          id="relay-connection-name"
          type="text"
          value={connectionName}
          disabled={busy || isSubmitting}
          onChange={(event) => onConnectionNameChange?.(event.target.value)}
          placeholder={t("onboarding.connect.relay.connectionNamePlaceholder")}
          maxLength={80}
          required
          autoComplete="off"
          className={fieldInput}
        />
      </label>

      {/* 2. Base URL 地址 */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <label
            htmlFor="relay-base-url"
            className="text-[12px] font-medium text-ui-form-muted"
          >
            {t("onboarding.connect.relay.baseUrl")}
          </label>
          {!isCustom && baseUrl && (
            <span className="text-[11px] text-ui-connected font-medium">
              ✓ {t("onboarding.connect.relay.preconfigured")}
            </span>
          )}
        </div>
        <input
          id="relay-base-url"
          type="url"
          value={baseUrl}
          disabled={busy || isSubmitting}
          onChange={(e) => onBaseUrlChange(e.target.value)}
          placeholder="https://api.example.com/v1"
          required
          autoComplete="off"
          spellCheck={false}
          className={fieldInput}
        />
      </div>

      {isCustom && onApiChange && (
        <label className="grid gap-1 text-[12px] font-medium text-ui-form-muted">
          {t("auth.apiType")}
          <select
            className={fieldInput}
            value={api}
            disabled={busy || isSubmitting}
            onChange={(event) => onApiChange(event.target.value as AuthApi)}
          >
            {AUTH_APIS.map((value) => (
              <option key={value} value={value}>
                {t(`auth.apiLabels.${value}`)}
              </option>
            ))}
          </select>
        </label>
      )}
      {/* 3. API Key */}
      <div className="flex flex-col gap-1">
        <label
          htmlFor="relay-api-key"
          className="text-[12px] font-medium text-ui-form-muted"
        >
          {t("onboarding.connect.relay.apiKey")}
        </label>
        <div className="relative flex items-center">
          <input
            id="relay-api-key"
            type={showKey ? "text" : "password"}
            value={apiKey}
            disabled={busy || isSubmitting}
            onChange={(e) => onApiKeyChange(e.target.value)}
            placeholder={
              hasSavedApiKey
                ? t("settings.connections.apiKeyPlaceholderSaved")
                : activePreset.apiKeyPlaceholder
            }
            autoComplete="off"
            spellCheck={false}
            className={`${fieldInput} pr-10`}
          />
          <button
            type="button"
            aria-label={t(
              showKey
                ? "onboarding.connect.verification.hideKey"
                : "onboarding.connect.verification.showKey",
            )}
            onClick={() => setShowKey(!showKey)}
            className="absolute right-2.5 p-1 text-ui-placeholder hover:text-ui-form-muted cursor-pointer enabled:cursor-pointer disabled:cursor-not-allowed!"
          >
            {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>
      </div>

      {/* 4. 模型配置与实时拉取 */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor="relay-model-id"
            className="text-[12px] font-medium text-ui-form-muted"
          >
            {t("onboarding.connect.relay.modelId")}
          </label>
          {activePreset.websiteUrl && (
            <a
              href={activePreset.websiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 text-[12px] font-medium text-ui-link hover:text-ui-link-hover hover:underline whitespace-nowrap cursor-pointer"
            >
              <span>{t("onboarding.connect.relay.getApiKey")}</span>
              <span className="text-[13px] leading-none">↗</span>
            </a>
          )}
        </div>

        <div className="flex items-center gap-2">
          <input
            id="relay-model-id"
            type="text"
            value={model}
            disabled={busy || isSubmitting}
            onChange={(e) => onModelChange(e.target.value)}
            placeholder={t("onboarding.connect.relay.modelPlaceholder")}
            required
            autoComplete="off"
            spellCheck={false}
            className={`${fieldInput} flex-1`}
          />

          {/* 实时动态拉取模型按钮 (纯矢量 SVG 图标，无 Emoji) */}
          <button
            type="button"
            data-testid="relay-fetch-models"
            aria-busy={isFetchingModels}
            aria-label={
              isFetchingModels
                ? t("onboarding.connect.relay.fetchingModels")
                : undefined
            }
            disabled={
              busy || isSubmitting || isFetchingModels || !baseUrl.trim()
            }
            onClick={() => void onFetchModels()}
            className="flex items-center gap-1.5 shrink-0 px-3 py-2 rounded-lg border border-ui-form-border hover:bg-ui-form-subtle text-[12px] font-medium text-secondary hover:text-ui-heading transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed! enabled:cursor-pointer"
          >
            <RefreshCw
              size={13}
              className={isFetchingModels ? "animate-spin" : ""}
            />
            <span>{t("onboarding.connect.relay.fetchModels")}</span>
          </button>
        </div>

        <p className="text-[12px] text-ui-form-muted" data-testid="relay-model-help">
          {t("onboarding.connect.relay.modelHelp")}
        </p>

        <ConnectionModelList
          models={availableModels}
          countKey={publicCatalog ? "onboarding.connect.relay.publicModels" : undefined}
          selectedId={model}
          onSelect={onModelChange}
          disabled={busy || isSubmitting || isFetchingModels}
          testId="relay-model-list"
        />
      </div>

      {/* 提交报错提示 */}
      {submitError && (
        <div
          role="alert"
          className="whitespace-pre-wrap break-words rounded-lg border border-status-danger bg-status-danger-bg px-3 py-2 text-[12px] text-status-danger"
        >
          {submitError}
        </div>
      )}

      {actionsTarget ? (
        createPortal(actions, actionsTarget)
      ) : (
        <div className="flex justify-end gap-2 pt-1">{actions}</div>
      )}
    </form>
  );
}
