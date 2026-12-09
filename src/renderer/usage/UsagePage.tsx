import { formatTokens } from "./token-format";
import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState } from "react";
import { desktopApi } from "../desktop-api";
import { useQuery } from "@tanstack/react-query";
import type { UsageScope, UsageOverview } from "../../shared/usage";
import { UsageTrend } from "./UsageTrend";
import { UsageTrendSelect } from "./UsageTrendSelect";
import { TokenHeatmap } from "./TokenHeatmap";
import { shiftDay, usageQuery } from "./queries";
import { UsageDetail } from "./UsageDetail";
import { Metric, modelIdentity, format, timeZone } from "./usage-primitives";
import { UsageModelFilter } from "./UsageModelFilter";
import { UsageDateRange } from "./UsageDateRange";
import { UsageBreakdown } from "./UsageBreakdown";
import "./usage.css";

const days = [
  { id: 1, label: "today" },
  { id: 7, label: "last7" },
  { id: 30, label: "last30" },
] as const;

export function UsagePage() {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "usage" });
  const content = useRef<HTMLDivElement>(null);
  const [viewportFloor, setViewportFloor] = useState<number>();
  const [metricsHeight, setMetricsHeight] = useState<number>();
  // Reserve only the occupied viewport, then release space as the user scrolls up.
  // A new query must not clamp scrollTop while its previous result is removed.
  function preserveViewport() {
    const scroll = content.current?.closest<HTMLElement>(".settings-scroll");
    if (!scroll) return;
    setViewportFloor(scroll.scrollTop + scroll.clientHeight);
    setMetricsHeight(
      content.current?.querySelector(".usage-grid")?.getBoundingClientRect()
        .height,
    );
  }
  useEffect(() => {
    const scroll = content.current?.closest<HTMLElement>(".settings-scroll");
    if (!scroll) return;
    const release = () =>
      setViewportFloor((previous) =>
        previous === undefined
          ? previous
          : Math.min(previous, scroll.scrollTop + scroll.clientHeight),
      );
    scroll.addEventListener("scroll", release, { passive: true });
    return () => scroll.removeEventListener("scroll", release);
  }, []);
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(Date.now());
  const [diagnostics, setDiagnostics] = useState(false);
  const [kind, setKind] = useState<UsageScope["kind"]>("all");
  const [models, setModels] = useState<readonly string[]>([]);
  const [period, setPeriod] = useState<number | "custom">(7);
  const [range, setRange] = useState({
    from: shiftDay(today, -6),
    through: today,
  });
  const [by, setBy] = useState<"session" | "model">("session");
  const [page, setPage] = useState(0);
  const [trendGroup, setTrendGroup] =
    useState<UsageOverview["trendGroup"]>("day");
  const [detail, setDetail] = useState<{
    id: string;
    scope: UsageScope;
  } | null>(null);
  const [requestId] = useState(() => crypto.randomUUID());
  const snapshotQuery = useQuery(
    usageQuery({ type: "snapshot", timeZone, requestId }),
  );
  const snapshot =
    snapshotQuery.data?.type === "snapshot" ? snapshotQuery.data : undefined;
  const { refetch: refreshSnapshot } = snapshotQuery;
  const refresh = () => {
    preserveViewport();
    setDetail(null);
    void refreshSnapshot();
  };
  useEffect(
    () =>
      desktopApi().subscribeUsage(() => {
        setPage(0);
        setDetail(null);
        void refreshSnapshot();
      }),
    [refreshSnapshot],
  );
  const scope: UsageScope = {
    ...(period === "custom"
      ? range
      : { from: shiftDay(today, 1 - period), through: today }),
    kind,
    models,
  };
  const grouping = diagnostics ? "session" : by;
  const query = useQuery(
    usageQuery(
      snapshot
        ? {
            snapshotId: snapshot.id,
            type: "overview",
            timeZone,
            scope,
            by: diagnostics ? "diagnostics" : grouping,
            offset: grouping === "session" && !diagnostics ? 0 : page * 50,
            trendGroup,
          }
        : null,
    ),
  );
  const modelQuery = useQuery(
    usageQuery(
      snapshot ? { type: "models", timeZone, snapshotId: snapshot.id } : null,
    ),
  );
  const availableModels =
    modelQuery.data?.type === "models" ? modelQuery.data.data : [];
  const overview =
    query.data?.type === "overview" ? query.data.data : undefined;

  return (
    <main className="usage-page" data-testid="usage-page">
      <div
        className="usage-content"
        ref={content}
        style={{ minHeight: viewportFloor }}
      >
        <div className="usage-row">
          <h1>{t("title")}</h1>
          <button
            type="button"
            className="usage-refresh"
            onClick={refresh}
            disabled={snapshotQuery.isFetching}
            aria-busy={snapshotQuery.isFetching}
          >
            {t("refresh")}
          </button>
        </div>
        <p>{t("description")}</p>
        {snapshot && (
          <p
            className="usage-updated"
            role={snapshotQuery.isError ? "alert" : undefined}
          >
            {snapshotQuery.isError
              ? t("stale")
              : t("updated", {
                  time: new Date(snapshot.updatedAt).toLocaleTimeString(
                    i18n.language,
                  ),
                })}
          </p>
        )}
        <div className="usage-tabs">
          <button
            type="button"
            className={!diagnostics ? "active" : ""}
            onClick={() => {
              preserveViewport();
              setDiagnostics(false);
              setPage(0);
            }}
          >
            {t("statistics")}
          </button>
          <button
            type="button"
            className={diagnostics ? "active" : ""}
            onClick={() => {
              preserveViewport();
              setDiagnostics(true);
              setPage(0);
            }}
          >
            {t("diagnostics")}
          </button>
        </div>
        <div className="usage-filters">
          <UsageModelFilter
            models={availableModels}
            selected={models}
            loading={modelQuery.isPending}
            failed={modelQuery.isError}
            onRetry={() => {
              void modelQuery.refetch();
            }}
            onChange={(next) => {
              preserveViewport();
              setModels(next);
              setPage(0);
            }}
          />
          <div className="usage-segments">
            {(["all", "work", "chat"] as const).map((value, index) => (
              <button
                type="button"
                key={value}
                className={kind === value ? "selected" : ""}
                aria-pressed={kind === value}
                onClick={() => {
                  preserveViewport();
                  setKind(value);
                  setPage(0);
                }}
              >
                {t(["all", "work", "chat"][index])}
              </button>
            ))}
          </div>
          <div className="usage-spacer" />
          <div className="usage-segments">
            {days.map((value) => (
              <button
                type="button"
                key={value.id}
                className={period === value.id ? "selected" : ""}
                aria-pressed={period === value.id}
                onClick={() => {
                  preserveViewport();
                  setPeriod(value.id);
                  setPage(0);
                }}
              >
                {t(value.label)}
              </button>
            ))}
          </div>
          <UsageDateRange
            range={scope}
            today={today}
            active={period === "custom"}
            onSelect={(next) => {
              preserveViewport();
              setRange(next);
              setPeriod("custom");
              setPage(0);
            }}
          />
        </div>
        <p className="usage-scope">
          {scope.from.replaceAll("-", "/")} –{" "}
          {scope.through.replaceAll("-", "/")} ·{" "}
          {t("dayCount", {
            count:
              Math.round(
                (Date.parse(scope.through) - Date.parse(scope.from)) /
                  86_400_000,
              ) + 1,
          })}{" "}
          · {kind === "all" ? t("allKinds") : t(kind)} ·{" "}
          {models.length
            ? models.map((value) => modelIdentity(value).name).join(", ")
            : t("allModels")}
        </p>
        {(query.isPending || snapshotQuery.isFetching) && (
          <p className="usage-sr-only" role="status">
            {t("loading")}
          </p>
        )}
        {((snapshotQuery.isError && !snapshot) || query.isError) && (
          <p role="alert">{overview ? t("stale") : t("failed")}</p>
        )}
        <div
          className="usage-grid"
          aria-busy={query.isPending}
          style={{ minHeight: query.isPending ? metricsHeight : undefined }}
        >
          {diagnostics ? (
            <>
              <Metric
                label={t("snapshots")}
                value={overview?.context.sessions ?? "—"}
                note={t("matchingFilters")}
              />
              <Metric
                label={t("highUtilization")}
                value={overview?.context.high ?? "—"}
                note={t("estimated")}
              />
              <Metric
                label={t("compactionsTrimming")}
                value={
                  overview?.context.compactions == null
                    ? "— / —"
                    : `${format(overview.context.compactions)} / —`
                }
                note={t("allModelCompactions")}
              />
            </>
          ) : (
            <>
              <Metric
                label={t("totalTokens")}
                value={
                  overview
                    ? formatTokens(
                        overview.totals.tokens,
                        i18n.resolvedLanguage ?? i18n.language,
                      )
                    : "—"
                }
                note={
                  overview
                    ? t("recordedTokens", {
                        tokens: format(overview.totals.tokens),
                      })
                    : t("loading")
                }
              />
              <Metric
                label={t("recordedCalls")}
                value={overview?.totals.calls ?? "—"}
                note={overview ? t("callsNote") : t("loading")}
              />
              <Metric
                label={t("activeSessions")}
                value={overview?.totals.sessions ?? "—"}
                note={t("distinctSessions")}
              />
            </>
          )}
        </div>
        {!diagnostics && (
          <TokenHeatmap
            timeZone={timeZone}
            today={today}
            snapshotId={snapshot?.id}
          />
        )}
        {!diagnostics && (
          <>
            <section className="usage-card usage-trend">
              <div className="usage-row">
                <div>
                  <h2>{t("trend")}</h2>
                  <p>{t("trendNote")}</p>
                </div>
                <UsageTrendSelect
                  value={trendGroup}
                  onChange={(value) => {
                    preserveViewport();
                    setTrendGroup(value);
                  }}
                />
              </div>
              {overview ? (
                <UsageTrend
                  modelKeys={availableModels}
                  points={overview.trend}
                  from={scope.from}
                  through={scope.through}
                  group={overview.trendGroup}
                />
              ) : (
                <div className="usage-trend-pending" role="status">
                  {query.isError ? t("failed") : t("loadingTrend")}
                </div>
              )}
            </section>
          </>
        )}
        {overview && (
          <>
            <UsageBreakdown
              overview={overview}
              diagnostics={diagnostics}
              by={by}
              scope={scope}
              page={page}
              onBy={(value) => {
                preserveViewport();
                setBy(value);
                setPage(0);
              }}
              onPage={(value) => {
                preserveViewport();
                setPage(value);
              }}
              onModel={(value) => {
                preserveViewport();
                setModels([value]);
                setPage(0);
              }}
              onDetail={(id) => setDetail({ id, scope })}
            />
          </>
        )}
      </div>
      {detail && snapshot && (
        <UsageDetail
          snapshotId={snapshot.id}
          target={detail}
          close={() => setDetail(null)}
        />
      )}
    </main>
  );
}
