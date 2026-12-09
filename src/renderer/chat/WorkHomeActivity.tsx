import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { desktopApi } from "../desktop-api";
import { TokenHeatmap } from "../usage/TokenHeatmap";
import { usageQuery } from "../usage/queries";
import { timeZone } from "../usage/usage-primitives";

/** Main owns usage snapshots; the home and Settings share the existing queries. */
export function WorkHomeActivity() {
  const { t } = useTranslation(undefined, { keyPrefix: "usage" });
  const [requestId] = useState(() => crypto.randomUUID());
  const query = useQuery(usageQuery({ type: "snapshot", timeZone, requestId }));
  const snapshot = query.data?.type === "snapshot" ? query.data : undefined;
  const { refetch } = query;
  useEffect(
    () =>
      desktopApi().subscribeUsage(() => {
        void refetch();
      }),
    [refetch],
  );
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(Date.now());

  return (
    <div className="work-home-activity" aria-busy={query.isFetching}>
      {snapshot ? (
        <>
          <TokenHeatmap
            key={snapshot.id}
            timeZone={timeZone}
            today={today}
            snapshotId={snapshot.id}
            showEmptyGrid
          />
          {query.isError && (
            <button type="button" role="alert" onClick={() => void refetch()}>
              {t("activityStale")} {t("refresh")}
            </button>
          )}
        </>
      ) : (
        <section className="token-activity" aria-label={t("activity")}>
          <div className="token-activity-heading">
            <h2>{t("activity")}</h2>
          </div>
          {query.isError ? (
            <button type="button" onClick={() => void refetch()}>
              {t("activityFailed")}
            </button>
          ) : (
            <p role="status">{t("loading")}</p>
          )}
        </section>
      )}
    </div>
  );
}
