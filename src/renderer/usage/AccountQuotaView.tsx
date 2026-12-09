import { RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  AccountQuotaLimit,
  AccountQuotaSnapshot,
} from "../../shared/account-quota";
import "./account-quota.css";

const names = {
  "openai-codex": "ChatGPT / Codex",
  anthropic: "Claude",
  "xai-oauth": "Grok",
};

function QuotaWindow({
  limit,
  now,
}: {
  limit: AccountQuotaLimit;
  now: number;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "accountQuota" });
  const duration = limit.durationMs;
  const window =
    duration && duration % 86400000 === 0
      ? t("days", { count: duration / 86400000 })
      : duration && duration % 3600000 === 0
        ? t("hours", { count: duration / 3600000 })
        : undefined;
  // Keep provider labels for scoped/model-specific buckets; only rename shared standard windows.
  const label =
    window && /^(5h|7d|primary|secondary)$/.test(limit.windowId ?? "")
      ? t("window", { duration: window })
      : limit.label;
  let reset = t("resetUnknown");
  if (limit.resetsAt !== undefined) {
    const minutes = Math.ceil((limit.resetsAt - now) / 60000);
    const time =
      minutes < 60
        ? t("minutesLater", { count: Math.max(1, minutes) })
        : minutes < 1440
          ? t("hoursLater", {
              hours: Math.floor(minutes / 60),
              minutes: minutes % 60,
            })
          : new Date(limit.resetsAt).toLocaleString(i18n.language, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            });
    reset =
      minutes <= 0
        ? t("resetDue")
        : t(limit.resetKind === "regenerate" ? "regenerate" : "reset", {
            time,
          });
  }
  const used = limit.usedPercent;
  const warning =
    limit.status === "warning" ||
    limit.status === "exhausted" ||
    (used !== undefined && used >= 80);
  const quantity =
    limit.used !== undefined && limit.limit !== undefined
      ? t("amount", {
          used: limit.used.toLocaleString(i18n.language),
          limit: limit.limit.toLocaleString(i18n.language),
          unit: limit.unit,
        })
      : limit.remaining !== undefined
        ? t("balance", {
            value: limit.remaining.toLocaleString(i18n.language),
            unit: limit.unit,
          })
        : t("unknown");
  return (
    <div className="account-quota-window" data-warning={warning || undefined}>
      <div className="account-quota-row">
        <span>{label}</span>
        <span>
          {used === undefined ? quantity : t("remainingPercent", { value: Math.max(0, Math.round((100 - used) * 10) / 10) })}
        </span>
      </div>
      {used !== undefined && (
        <div
          className="account-quota-track"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, used)}
          aria-valuetext={t("remainingPercent", { value: Math.max(0, Math.round((100 - used) * 10) / 10) })}
        >
          <div style={{ width: `${Math.min(100, used)}%` }} />
        </div>
      )}
      {(limit.windowId || limit.resetsAt !== undefined) && (
        <div className="account-quota-meta">{reset}</div>
      )}
    </div>
  );
}

export function AccountQuotaView({
  data,
  busy,
  failed,
  refresh,
  viewAll,
}: {
  data?: AccountQuotaSnapshot;
  busy: boolean;
  failed: boolean;
  refresh: () => void;
  viewAll?: () => void;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "accountQuota" });
  const now = Date.now();
  return (
    <div className="account-quota-view" data-testid="account-quota-view">
      <div className="account-quota-row account-quota-heading">
        <h2>{t("title")}</h2>
        <button
          type="button"
          className="account-quota-refresh"
          aria-label={t("refresh")}
          title={t("refresh")}
          onClick={refresh}
          disabled={busy}
          aria-busy={busy}
        >
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </div>
      {failed && <p role="alert">{t(data ? "stale" : "failed")}</p>}
      {!data && !failed && <p role="status">{t("loading")}</p>}
      {data?.accounts.length === 0 && <p>{t("empty")}</p>}
      {data?.accounts.map((account) => (
        <section
          className="account-quota-account"
          key={`${account.providerId}:${account.identity}`}
        >
          <div className="account-quota-row">
            <h3>{names[account.providerId]}</h3>
            {account.plan && (
              <span className="account-quota-plan">{account.plan}</span>
            )}
          </div>
          {account.status === "error" && (
            <p role="alert">{t(account.limits.length ? "stale" : "failed")}</p>
          )}
          {account.status === "unavailable" && <p>{t("unavailable")}</p>}
          {account.limits.map((limit) => (
            <QuotaWindow key={limit.id} limit={limit} now={now} />
          ))}
          {account.fetchedAt !== undefined && (
            <div className="account-quota-meta">
              {t("updated", {
                time: new Date(account.fetchedAt).toLocaleTimeString(
                  i18n.language,
                ),
              })}
            </div>
          )}
        </section>
      ))}
      {viewAll && (
        <button className="account-quota-more" type="button" onClick={viewAll}>
          {t(data?.accounts.length ? "viewAll" : "localUsage")} →
        </button>
      )}
    </div>
  );
}
