import { useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { shiftDay, usageQuery } from "./queries";
import "./heatmap.css";
import { format } from "./usage-primitives";
import { formatTokens } from "./token-format";

const windowDays = 53 * 7;

export function TokenHeatmap({
  timeZone,
  today,
  snapshotId,
  showEmptyGrid = false,
}: {
  timeZone: string;
  today: string;
  snapshotId?: string;
  showEmptyGrid?: boolean;
}) {
  const tooltipId = useId();
  const [page, setPage] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "usage" });
  const query = useQuery(
    usageQuery(snapshotId ? { type: "activity", timeZone, snapshotId } : null),
  );
  const activity = query.data?.type === "activity" ? query.data : undefined;
  const days = activity?.data;
  const lastSunday = shiftDay(today, (7 - new Date(today).getUTCDay()) % 7);
  const end = shiftDay(lastSunday, -page * windowDays);
  const start = shiftDay(end, 1 - windowDays);
  const firstDay = days?.[0]?.day;
  const hasEarlier = firstDay !== undefined && firstDay < start;
  const cells = useMemo(() => {
    const lookup = new Map(days?.map((day) => [day.day, day.tokens]));
    return Array.from({ length: windowDays }, (_, i) => {
      const day = shiftDay(start, i);
      const tokens = lookup.get(day) ?? 0;
      return { day, tokens };
    });
  }, [days, start]);
  const max = Math.max(1, ...cells.map((cell) => cell.tokens));
  const selected = hover === null ? null : cells[hover];
  const months = cells.flatMap((cell, i) =>
    i === 0 || cell.day.slice(0, 7) !== cells[i - 1].day.slice(0, 7)
      ? [{ day: cell.day, week: Math.floor(i / 7), first: i === 0 }]
      : [],
  );

  return (
    <section className="token-activity" aria-labelledby="token-activity-title">
      <div className="token-activity-heading">
        <h2 id="token-activity-title">{t("activity")}</h2>
      </div>
      {query.isPending ? (
        <p>{t("loading")}</p>
      ) : query.isError && !days ? (
        <button type="button" onClick={() => void query.refetch()}>
          {t("activityFailed")}
        </button>
      ) : (
        <>
          {query.isError && <p role="alert">{t("activityStale")}</p>}
          {days && (days.length > 0 || showEmptyGrid) ? (
            <>
              <div
                className="token-activity-grid"
                onMouseLeave={() => setHover(null)}
              >
                {cells.map((cell, i) => {
                  const highlight = i === hover;
                  const label = t("activityDay", {
                    day: cell.day,
                    tokens: format(cell.tokens),
                  });
                  const level =
                    cell.tokens === 0
                      ? 0
                      : Math.max(
                          1,
                          Math.ceil(Math.sqrt(cell.tokens / max) * 4),
                        );
                  return cell.day > today ? (
                    <span key={cell.day} />
                  ) : (
                    <button
                      type="button"
                      key={cell.day}
                      className={`token-level-${level}`}
                      data-highlight={highlight}
                      aria-describedby={highlight ? tooltipId : undefined}
                      aria-label={label}
                      onMouseEnter={() => setHover(i)}
                      onFocus={() => setHover(i)}
                      onBlur={() => setHover(null)}
                      tabIndex={i === (hover ?? 0) ? 0 : -1}
                      onKeyDown={(event) => {
                        const delta = {
                          ArrowLeft: -7,
                          ArrowRight: 7,
                          ArrowUp: -1,
                          ArrowDown: 1,
                        }[event.key];
                        if (delta === undefined) return;
                        const target =
                          event.currentTarget.parentElement?.children[
                            i + delta
                          ];
                        if (target instanceof HTMLButtonElement) {
                          event.preventDefault();
                          target.focus();
                        }
                      }}
                    />
                  );
                })}
                {selected !== null && (
                  <output
                    id={tooltipId}
                    role="tooltip"
                    className="token-activity-tooltip"
                    style={{
                      top: `calc(${(((hover ?? 0) % 7) / 7) * 100}% - 8px)`,
                      left: `${Math.min(92, Math.max(8, ((Math.floor((hover ?? 0) / 7) + 0.5) / 53) * 100))}%`,
                    }}
                  >
                    <time dateTime={selected.day}>{selected.day}</time>
                    <span>
                      {t("tokenValue", {
                        tokens: formatTokens(
                          selected.tokens,
                          i18n.resolvedLanguage ?? i18n.language,
                        ),
                      })}
                    </span>
                  </output>
                )}
              </div>
              <div className="token-activity-months">
                {months.map((month, i) => {
                  const nextWeek = months[i + 1]?.week ?? 53;
                  if (month.first && nextWeek - month.week < 4) return null;
                  return (
                    <span
                      key={month.day}
                      style={{
                        left: `${(month.week / 53) * 100}%`,
                        width: `${((nextWeek - month.week) / 53) * 100}%`,
                      }}
                    >
                      {new Intl.DateTimeFormat(i18n.language, {
                        timeZone: "UTC",
                        month: "short",
                        ...(month.first ? { year: "2-digit" as const } : {}),
                      }).format(new Date(month.day))}
                    </span>
                  );
                })}
              </div>
              {(page > 0 || hasEarlier) && (
                <div className="usage-row token-activity-caption">
                  <button
                    type="button"
                    disabled={!hasEarlier}
                    onClick={() => {
                      setHover(null);
                      setPage(page + 1);
                    }}
                  >
                    {t("earlier")}
                  </button>
                  <span>
                    {start} – {end > today ? today : end}
                  </span>
                  <button
                    type="button"
                    disabled={!page}
                    onClick={() => {
                      setHover(null);
                      setPage(page - 1);
                    }}
                  >
                    {t("later")}
                  </button>
                </div>
              )}
            </>
          ) : (
            <p>{t("activityEmpty")}</p>
          )}
        </>
      )}
    </section>
  );
}
