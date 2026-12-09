import { useTranslation } from "react-i18next";
import type {
  ScheduledListStatus,
  ScheduledTaskCounts,
} from "./scheduled-view";

/** The order the PRD lists them in: everything, running, paused, finished, blocked. */
export const scheduledStatusFilters = [
  "all",
  "enabled",
  "paused",
  "ended",
  "attention",
] as const;

/**
 * Status chips with their counts. "Needs attention" replaces the old
 * failure-only chip: it covers failures plus blocked and self-paused plans,
 * and B5's waiting or unknown runs (PRD 11.3).
 */
export function ScheduledStatusFilter({
  status,
  counts,
  onSelect,
}: {
  status: ScheduledListStatus;
  counts: ScheduledTaskCounts;
  onSelect: (status: ScheduledListStatus) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="scheduled-status-filter"
      role="group"
      aria-label={t("scheduled.filters")}
    >
      {scheduledStatusFilters.map((value) => (
        <button
          key={value}
          type="button"
          data-testid={`scheduled-filter-${value}`}
          aria-pressed={status === value}
          className="btn btn-sm btn-ghost scheduled-status-option"
          onClick={() => onSelect(value)}
        >
          <span>{t(`scheduled.filtersStatus.${value}`)}</span>
          <span className="scheduled-status-count">{counts[value]}</span>
        </button>
      ))}
    </div>
  );
}
