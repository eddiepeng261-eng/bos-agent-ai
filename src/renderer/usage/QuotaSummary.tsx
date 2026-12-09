import { useQuery } from "@tanstack/react-query";
import { accountQuotaQuery } from "./account-quota-query";
import { useTranslation } from "react-i18next";
import type { AccountQuota, AccountQuotaLimit } from "../../shared/account-quota";

export function quotaLabel(limit: AccountQuotaLimit, t: (key: string, options?: Record<string, unknown>) => string) {
  if (limit.durationMs === 5 * 3600000) return t("fiveHours");
  if (limit.durationMs === 7 * 86400000) return t("weekly");
  return limit.label;
}

export function QuotaSummary({ account, failed, eligible }: { account?: AccountQuota; failed: boolean; eligible: boolean }) {
  const { t } = useTranslation(undefined, { keyPrefix: "accountQuota" });
  if (!eligible) return null;
  const limits = account?.limits.filter(limit => limit.usedPercent !== undefined) ?? [];
  return <p className="model-connection-quota" role={failed || account?.status === "error" ? "alert" : undefined}>
    {failed || account?.status === "error" ? t(account?.limits.length ? "stale" : "failed") :
      limits.length ? limits.map(limit => `${quotaLabel(limit, t)}: ${t("remainingPercent", { value: Math.max(0, Math.round((100 - limit.usedPercent!) * 10) / 10) })}`).join(" · ") :
        account ? t("unavailable") : t("loading")}
  </p>;
}

export function ConnectionQuotaSummary({ providerId, identity }: { providerId: string; identity: string }) {
  const resource = JSON.stringify([{ providerId, identity }]);
  const query = useQuery(accountQuotaQuery(resource));
  return <QuotaSummary eligible account={query.data?.accounts[0]} failed={query.isError} />;
}
