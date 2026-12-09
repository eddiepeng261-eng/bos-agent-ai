import { useTranslation } from "react-i18next";
import { ExternalLink, Loader2 } from "lucide-react";

export interface OAuthConnectionActionProps {
  onAuthorize: () => Promise<void>;
  onCancel: () => Promise<void>;
  busy: boolean;
  cancelling: boolean;
  configured: boolean;
  disabled?: boolean;
}

/** The account method view, displayed separately from the API Key form. */
export function OAuthConnectionAction({
  onAuthorize,
  onCancel,
  busy,
  cancelling,
  configured,
  disabled = false,
}: OAuthConnectionActionProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-ui-divider p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          role={busy ? "status" : undefined}
          className="text-[12px] text-ui-form-muted"
        >
          {t(
            busy
              ? "onboarding.connect.oauth.waiting"
              : "onboarding.connect.oauth.hint",
          )}
        </span>
        {busy ? (
          <button
            type="button"
            data-testid="official-oauth-cancel"
            disabled={cancelling}
            onClick={() => void onCancel().catch(() => {})}
            className="inline-flex items-center gap-1.5 rounded-lg border border-ui-form-border px-3 py-2 text-[12px] text-secondary enabled:cursor-pointer disabled:opacity-50"
          >
            {cancelling && <Loader2 size={13} className="animate-spin" />}
            {t("onboarding.connect.actions.cancel")}
          </button>
        ) : (
          <button
            type="button"
            data-testid="official-oauth-authorize"
            disabled={disabled}
            onClick={() => void onAuthorize()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-ui-form-border px-3 py-2 text-[12px] font-medium text-ui-link enabled:cursor-pointer disabled:opacity-50"
          >
            <ExternalLink size={13} />
            {t(
              configured
                ? "onboarding.connect.oauth.reauthorize"
                : "onboarding.connect.oauth.authorize",
            )}
          </button>
        )}
      </div>
    </div>
  );
}
