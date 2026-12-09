import { btn, btnPrimary, fieldInput } from "../../ui";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import type { OfficialProviderItem } from "../../../shared/provider-presets.js";
import { ProviderBrandIcon } from "./ProviderBrandIcon.js";

/**
 * 合并后的单一官方 API Key 表单 (新增与编辑共用，OAuth 入口已移除)
 * 特点：
 * 1. 厂商自适应说明：Google 直标、OpenAI 兼容协议标注、其余展示官方 Key 提示
 * 2. 切换服务商立即清空已输入 Key 与校验状态，防止串 Key
 * 3. 已存凭据时输入框展示"已保存"占位文案，可仅改模型不重输 Key
 */
export function OfficialKeyForm({
  provider,
  onSaveApiKey,
  isSavingKey,
  onCancelKey,
  onKeyChange,
  busy = false,
  hasSavedApiKey = false,
  editing = false,
  children,
  actionsTarget,
}: {
  provider: OfficialProviderItem;
  onSaveApiKey: (providerId: string, key: string) => Promise<void | boolean>;
  isSavingKey: boolean;
  onCancelKey?: () => void;
  onKeyChange?: () => void;
  busy?: boolean;
  hasSavedApiKey?: boolean;
  editing?: boolean;
  children?: ReactNode;
  actionsTarget?: HTMLElement | null;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const keyId = `${formId}-key`;
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const previousProvider = useRef(provider.id);
  useEffect(() => {
    if (previousProvider.current !== provider.id) {
      previousProvider.current = provider.id;
      setApiKeyInput("");
      setShowKey(false);
      setKeyError(null);
    }
  }, [provider.id]);

  const handleKeySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKeyInput.trim();
    if (!trimmed && !hasSavedApiKey) {
      setKeyError(t("onboarding.connect.manual.invalidKeyError"));
      return;
    }
    setKeyError(null);
    try {
      const connected = await onSaveApiKey(provider.id, trimmed);
      if (connected !== false) setApiKeyInput("");
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : String(err));
    }
  };

  const noteText =
    provider.id === "google"
      ? t("onboarding.connect.official.googleNotice")
      : provider.api === "openai-completions"
        ? t("onboarding.connect.official.openAiCompatibleHint")
        : t("onboarding.connect.official.apiKeyHint");

  const actions = (
    <>
      <button
        type="submit"
        form={actionsTarget ? formId : undefined}
        data-testid={`save-official-key-${provider.id}`}
        disabled={
          busy || isSavingKey || (!apiKeyInput.trim() && !hasSavedApiKey)
        }
        className={btnPrimary}
      >
        {isSavingKey ? (
          <span className="inline-flex items-center gap-1.5">
            <Loader2 size={13} className="animate-spin" />
            <span>{t("onboarding.connect.actions.connecting")}</span>
          </span>
        ) : (
          t(
            editing
              ? "settings.connections.save"
              : "onboarding.connect.official.saveAndConnect",
          )
        )}
      </button>
      {isSavingKey && onCancelKey && (
        <button
          type="button"
          data-testid="connection-cancel"
          onClick={onCancelKey}
          className={btn}
        >
          {t("onboarding.connect.actions.cancel")}
        </button>
      )}
    </>
  );

  const keyHelp = (
    <div className="official-key-help flex items-center justify-between text-[12px] leading-none">
      <div className="flex min-w-0 items-center gap-1.5 text-ui-form-muted">
        <ProviderBrandIcon
          provider={provider.id === "google" ? "google" : provider.icon}
          size={15}
          className="shrink-0"
        />
        <span className="truncate">{noteText}</span>
      </div>
      {provider.helpUrl && (
        <a
          href={provider.helpUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-2 inline-flex shrink-0 cursor-pointer items-center gap-0.5 whitespace-nowrap text-[12px] font-medium text-ui-link hover:text-ui-link-hover hover:underline"
        >
          <span>{t("onboarding.connect.official.getApiKey")}</span>
          <span className="text-[13px] leading-none">↗</span>
        </a>
      )}
    </div>
  );

  return (
    <form
      id={formId}
      onSubmit={handleKeySubmit}
      className="official-key-form flex flex-col gap-2.5"
    >
      {actionsTarget ? <label htmlFor={keyId}>API Key</label> : keyHelp}
      <div className="flex items-center gap-2">
        <div className="relative flex flex-1 items-center">
          <input
            id={keyId}
            aria-label="API Key"
            type={showKey ? "text" : "password"}
            value={apiKeyInput}
            disabled={busy || isSavingKey}
            onChange={(e) => {
              setApiKeyInput(e.target.value);
              onKeyChange?.();
              if (keyError) setKeyError(null);
            }}
            placeholder={
              hasSavedApiKey
                ? t("settings.connections.apiKeyPlaceholderSaved")
                : provider.apiKeyPlaceholder
            }
            autoComplete="off"
            spellCheck={false}
            className={`${fieldInput} pr-9`}
          />
          <button
            type="button"
            aria-label={t(
              showKey
                ? "onboarding.connect.verification.hideKey"
                : "onboarding.connect.verification.showKey",
            )}
            onClick={() => setShowKey(!showKey)}
            className="absolute right-2.5 cursor-pointer p-1 text-ui-placeholder hover:text-ui-form-muted disabled:cursor-not-allowed!"
          >
            {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>

        {!actionsTarget && !editing && actions}
      </div>
      {actionsTarget && keyHelp}

      {keyError && (
        <p role="alert" className="m-0 text-[12px] text-status-danger">
          {keyError}
        </p>
      )}
      {children}
      {!actionsTarget && editing && (
        <div className="flex items-center justify-end gap-2">{actions}</div>
      )}
      {actionsTarget && createPortal(actions, actionsTarget)}
    </form>
  );
}
