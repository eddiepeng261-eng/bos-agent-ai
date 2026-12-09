import { formatTokens } from "./token-format";
import { useTranslation } from "react-i18next";
import type { UsageOverview, UsageScope } from "../../shared/usage";
import { dateTime, format, modelIdentity, Paging } from "./usage-primitives";

export function UsageBreakdown({
  overview,
  diagnostics,
  by,
  scope,
  page,
  onBy,
  onPage,
  onModel,
  onDetail,
}: {
  overview: UsageOverview;
  diagnostics: boolean;
  by: "session" | "model";
  scope: UsageScope;
  page: number;
  onBy: (by: "session" | "model") => void;
  onPage: (page: number) => void;
  onModel: (model: string) => void;
  onDetail: (id: string) => void;
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "usage" });
  const model = !diagnostics && by === "model";
  return (
    <section className="usage-details">
      <div className="usage-row">
        <h2>{diagnostics ? t("sessionDiagnostics") : t("details")}</h2>
        {!diagnostics && (
          <div className="usage-segments">
            {(["session", "model"] as const).map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={by === value}
                className={by === value ? "selected" : ""}
                onClick={() => onBy(value)}
              >
                {t(value === "session" ? "bySession" : "byModel")}
              </button>
            ))}
          </div>
        )}
      </div>
      {overview.rows.length ? (
        <div className="usage-table-wrap">
          <div
            role="table"
            aria-label={diagnostics ? t("sessionDiagnostics") : t("details")}
            className={
              diagnostics
                ? "usage-diagnostics-table"
                : model
                  ? "usage-model-table"
                  : "usage-session-table"
            }
          >
            <div role="rowgroup">
              <div role="row" className="usage-header-row">
                <div role="columnheader">
                  {model ? t("modelProvider") : t("session")}
                </div>
                {!model && (
                  <>
                    <div role="columnheader">{t("type")}</div>
                    <div role="columnheader">{t("modelsUsed")}</div>
                  </>
                )}
                {diagnostics && (
                  <>
                    <div role="columnheader">{t("peak")}</div>
                    <div role="columnheader">{t("agentModel")}</div>
                    <div role="columnheader">{t("compactions")}</div>
                  </>
                )}
                <div
                  role="columnheader"
                  aria-sort={diagnostics ? undefined : "descending"}
                >
                  {t("totalTokens")} ↓
                </div>
                <div role="columnheader">{t("recordedCalls")}</div>
                {model ? (
                  <>
                    <div role="columnheader">{t("sessions")}</div>
                    <div role="columnheader">{t("share")}</div>
                  </>
                ) : (
                  <>
                    <div role="columnheader">{t("lastActive")}</div>
                    <div role="columnheader">
                      <span className="usage-sr-only">{t("viewDetails")}</span>
                    </div>
                  </>
                )}
              </div>
            </div>
            <div role="rowgroup">
              {overview.rows.map((row) => (
                <div role="row" className="usage-data-row" key={row.key}>
                  <div role="cell">
                    {model ? (
                      <>
                        <button
                          type="button"
                          className="usage-model-name"
                          onClick={() => onModel(row.key)}
                        >
                          {modelIdentity(row.key).name}
                        </button>
                      </>
                    ) : (
                      <span
                        className="usage-session-name"
                        title={
                          row.label === "Unavailable session"
                            ? t("unavailableSession")
                            : row.label
                        }
                      >
                        {row.label === "Unavailable session"
                          ? t("unavailableSession")
                          : row.label}
                      </span>
                    )}
                  </div>
                  {!model && (
                    <>
                      <div role="cell">
                        {t(row.kind === "chat" ? "chat" : "work")}
                      </div>
                      <div role="cell" title={row.singleModel ?? undefined}>
                        {row.singleModel
                          ? modelIdentity(row.singleModel).name
                          : t("modelCount", { count: row.models })}
                      </div>
                    </>
                  )}
                  {diagnostics && (
                    <>
                      <div role="cell">
                        {row.peak === null
                          ? "—"
                          : `≈ ${(row.peak * 100).toFixed(1)}%`}
                      </div>
                      <div role="cell">
                        {row.peakModel
                          ? `${t("mainAgent")} · ${modelIdentity(row.peakModel).name}`
                          : "—"}
                      </div>
                      <div role="cell">
                        {scope.models.length ? "—" : row.compactions}
                      </div>
                    </>
                  )}
                  <div
                    role="cell"
                    title={t("tokenValue", { tokens: format(row.tokens) })}
                  >
                    {formatTokens(
                      row.tokens,
                      i18n.resolvedLanguage ?? i18n.language,
                    )}
                  </div>
                  <div role="cell">{format(row.calls)}</div>
                  {model ? (
                    <>
                      <div role="cell">{format(row.sessions)}</div>
                      <div role="cell">
                        {overview.totals.tokens
                          ? `${((row.tokens / overview.totals.tokens) * 100).toFixed(1)}%`
                          : "—"}
                      </div>
                    </>
                  ) : (
                    <>
                      <div role="cell" title={dateTime(row.latest)}>
                        {row.latest
                          ? new Intl.DateTimeFormat(i18n.language, {
                              month: "2-digit",
                              day: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                              hourCycle: "h23",
                            })
                              .format(row.latest)
                              .replace(",", "")
                          : "—"}
                      </div>
                      <div role="cell">
                        <button
                          type="button"
                          className="usage-link"
                          onClick={() => onDetail(row.key)}
                        >
                          {t("viewDetails")}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <p>{t("emptyCalls")}</p>
      )}
      {(diagnostics || model) && (
        <Paging page={page} more={overview.more} onPage={onPage} />
      )}
    </section>
  );
}
