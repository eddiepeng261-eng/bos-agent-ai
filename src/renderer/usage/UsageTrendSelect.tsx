import { ListBox, Select } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { UsageOverview } from "../../shared/usage";

const intervals = ["day", "week", "year"] as const;

export function UsageTrendSelect({
  value,
  onChange,
}: {
  value: UsageOverview["trendGroup"];
  onChange: (value: UsageOverview["trendGroup"]) => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: "usage" });
  return (
    <Select
      aria-label={t("trendInterval")}
      value={value}
      className="settings-select settings-select-compact usage-trend-filter"
      onChange={(key) => {
        if (key === "day" || key === "week" || key === "year") onChange(key);
      }}
    >
      <Select.Trigger data-usage-trend-interval={value}>
        <Select.Value>{t(value)}</Select.Value>
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover
        className="settings-select-popover settings-select-compact select-scroll-popover usage-trend-popover"
        placement="bottom end"
        offset={4}
      >
        <ListBox>
          {intervals.map((interval) => (
            <ListBox.Item key={interval} id={interval} textValue={t(interval)}>
              {t(interval)}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}
