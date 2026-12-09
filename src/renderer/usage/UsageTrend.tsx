import { formatTokens } from "./token-format";
import { useTranslation } from "react-i18next";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { UsageOverview, UsagePoint } from "../../shared/usage";
import { shiftDay } from "./queries";
import { format, modelIdentity } from "./usage-primitives";

const colors = [
  "#2563eb",
  "#14b8a6",
  "#db2777",
  "#c27800",
  "#8055d3",
  "#7e8491",
];

export function UsageTrend({
  points,
  from,
  through,
  group,
  modelKeys = [],
}: {
  points: readonly UsagePoint[];
  from: string;
  through: string;
  group: UsageOverview["trendGroup"];
  modelKeys?: readonly string[];
}) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "usage" });
  const id = useId();
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = plot.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const start =
    group === "year"
      ? `${from.slice(0, 4)}-01-01`
      : group === "week"
        ? shiftDay(from, -((new Date(from).getUTCDay() + 6) % 7))
        : from;
  const dates: string[] = [];
  for (
    let day = start;
    day <= through;
    day =
      group === "year"
        ? `${Number(day.slice(0, 4)) + 1}-01-01`
        : shiftDay(day, group === "week" ? 7 : 1)
  )
    dates.push(day);
  const totals = new Map<string, number>();
  const values = new Map<string, Map<string, number>>();
  for (const point of points) {
    totals.set(point.model, (totals.get(point.model) ?? 0) + point.tokens);
    if (!values.has(point.model)) values.set(point.model, new Map());
    values.get(point.model)!.set(point.day, point.tokens);
  }
  const labels = [...totals]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label]) => label);
  const color = (index: number) => {
    const known = modelKeys.indexOf(labels[index]);
    const rank = known < 0 ? index : known;
    return colors[rank] ?? `hsl(${(rank * 137.508) % 360} 65% 48%)`;
  };
  const series = labels.map((label) =>
    dates.map((day) => values.get(label)?.get(day) ?? 0),
  );
  const max = series.reduce((largest, row) => Math.max(largest, ...row), 4);
  const magnitude = 10 ** Math.floor(Math.log10(max));
  const top = Math.ceil(max / magnitude) * magnitude;
  const left = width * 0.06;
  const right = width * 0.94;
  const x = (i: number) =>
    dates.length === 1
      ? width / 2
      : left + (i * (right - left)) / (dates.length - 1);
  const y = (n: number) => 184 - (n / top) * 176;
  const ticks = Array.from({ length: 5 }, (_, i) => (i * top) / 4);
  const dateTicks = [
    ...new Set(
      Array.from({ length: 7 }, (_, i) =>
        Math.round((i * (dates.length - 1)) / 6),
      ),
    ),
  ];
  const active = hover === null ? null : Math.min(hover, dates.length - 1);
  return (
    <>
      <div className="usage-legend">
        {labels.map((label, i) => (
          <span key={label} title={label}>
            <i style={{ background: color(i) }} />
            {modelIdentity(label).name}
          </span>
        ))}
      </div>
      <div className="usage-trend-graphic" ref={plot}>
        {!points.length ? (
          <p className="usage-trend-empty">{t("emptyTrend")}</p>
        ) : (
          <>
            <svg
              viewBox={`0 0 ${width} 192`}
              role="img"
              aria-label={t("trendAria", { group: t(group) })}
              onMouseLeave={() => setHover(null)}
              onMouseMove={(event) => {
                const bounds = event.currentTarget.getBoundingClientRect();
                const position = event.clientX - bounds.left;
                setHover(
                  dates.length === 1
                    ? 0
                    : Math.max(
                        0,
                        Math.min(
                          dates.length - 1,
                          Math.round(
                            ((position - left) / (right - left)) *
                              (dates.length - 1),
                          ),
                        ),
                      ),
                );
              }}
            >
              <defs>
                {labels.map((label, i) => (
                  <pattern
                    id={`${id}-${i}`}
                    key={label}
                    width="6"
                    height="6"
                    patternUnits="userSpaceOnUse"
                  >
                    <circle
                      cx="2"
                      cy="2"
                      r="0.65"
                      fill={color(i)}
                      fillOpacity="0.65"
                    />
                  </pattern>
                ))}
              </defs>
              {ticks.map((n) => (
                <line
                  key={n}
                  x1="0"
                  x2={width}
                  y1={y(n)}
                  y2={y(n)}
                  stroke="var(--border-subtle, #ebebeb)"
                  strokeWidth="0.7"
                />
              ))}
              {series.map((level, i) => {
                const upper = level
                  .map((value, j) => `${x(j)},${y(value)}`)
                  .join(" ");
                const lower = dates
                  .map(() => 0)
                  .map((value, j) => `${x(j)},${y(value)}`)
                  .reverse()
                  .join(" ");
                return (
                  <g key={labels[i]}>
                    <polygon
                      points={`${upper} ${lower}`}
                      fill={`url(#${id}-${i})`}
                    />
                    <polyline
                      points={upper}
                      fill="none"
                      stroke={color(i)}
                      strokeWidth="1.5"
                      strokeLinejoin="round"
                    />
                    {dates.length === 1 && (
                      <circle
                        cx={x(0)}
                        cy={y(level[0])}
                        r="3"
                        fill={color(i)}
                      />
                    )}
                  </g>
                );
              })}
              {active !== null && (
                <line
                  x1={x(active)}
                  x2={x(active)}
                  y1="0"
                  y2="192"
                  stroke="var(--text-muted)"
                  strokeDasharray="3 3"
                />
              )}
            </svg>
            <div className="usage-chart-labels" aria-hidden="true">
              {ticks.map((n) => (
                <span
                  className="usage-axis-y"
                  key={n}
                  style={{ top: `${y(n)}px` }}
                >
                  {n
                    ? formatTokens(n, i18n.resolvedLanguage ?? i18n.language)
                    : "0"}
                </span>
              ))}
              {dateTicks.map((i) => (
                <span
                  className="usage-axis-x"
                  key={i}
                  style={{ left: `${(x(i) / width) * 100}%` }}
                >
                  {group === "year"
                    ? dates[i].slice(0, 4)
                    : dates[i].slice(5).replace("-", "/")}
                </span>
              ))}
            </div>
            {active !== null && (
              <output
                className="usage-trend-tooltip"
                style={{
                  left: `${Math.max(15, Math.min(85, (x(active) / width) * 100))}%`,
                }}
              >
                <b>
                  {group === "year" ? dates[active].slice(0, 4) : dates[active]}
                </b>
                {labels.map((label, i) => (
                  <span
                    key={label}
                    title={t("tokenValue", {
                      tokens: format(
                        values.get(label)?.get(dates[active]) ?? 0,
                      ),
                    })}
                  >
                    <i style={{ background: color(i) }} />
                    {modelIdentity(label).name}:{" "}
                    {formatTokens(
                      values.get(label)?.get(dates[active]) ?? 0,
                      i18n.resolvedLanguage ?? i18n.language,
                    )}
                  </span>
                ))}
              </output>
            )}
          </>
        )}
      </div>
    </>
  );
}
