import { useTranslation } from "react-i18next";
import { useMemo, useState } from "react";
import { DateField, DateRangePicker, RangeCalendar } from "@heroui/react";
import { parseDate } from "@internationalized/date";
import { Dialog } from "react-aria-components";

type Range = Readonly<{ from: string; through: string }>;

export function UsageDateRange({
  range,
  today,
  active,
  onSelect,
}: {
  range: Range;
  today: string;
  active: boolean;
  onSelect: (range: Range) => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: "usage" });
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const maximum = useMemo(() => parseDate(today), [today]);
  const minimum = useMemo(() => parseDate("1970-01-01"), []);
  const value = useMemo(
    () => ({ start: parseDate(range.from), end: parseDate(range.through) }),
    [range.from, range.through],
  );
  return (
    <DateRangePicker
      aria-label={t("customRange")}
      className="usage-date-picker"
      value={value}
      minValue={minimum}
      maxValue={maximum}
      isOpen={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError(false);
      }}
      onChange={(next) => {
        if (
          !next ||
          next.start.compare(minimum) < 0 ||
          next.end.compare(maximum) > 0
        )
          return;
        if (next.start.add({ days: 3660 }).compare(next.end) < 0) {
          setError(true);
          return;
        }
        onSelect({ from: next.start.toString(), through: next.end.toString() });
        setOpen(false);
        setError(false);
      }}
    >
      <DateField.Group className="usage-date-anchor">
        <DateRangePicker.Trigger
          className="usage-custom"
          aria-pressed={active}
          aria-label={t("custom")}
        >
          {active
            ? `${range.from.replaceAll("-", "/")} – ${range.through.replaceAll("-", "/")}`
            : t("custom")}
          <img
            src="./assets/usage/chevron-down.svg"
            alt=""
            width="20"
            height="20"
          />
        </DateRangePicker.Trigger>
      </DateField.Group>
      <DateRangePicker.Popover
        className="usage-date-popover"
        placement="bottom end"
        offset={8}
        data-testid="usage-date-popover"
      >
        <Dialog aria-label={t("chooseDates")} className="usage-date-dialog">
          <RangeCalendar
            aria-label={t("dateRange")}
            minValue={minimum}
            maxValue={maximum}
            defaultFocusedValue={value.end}
            firstDayOfWeek="mon"
          >
            <RangeCalendar.Header>
              <RangeCalendar.YearPickerTrigger>
                <RangeCalendar.YearPickerTriggerHeading />
                <RangeCalendar.YearPickerTriggerIndicator />
              </RangeCalendar.YearPickerTrigger>
              <RangeCalendar.NavButton
                slot="previous"
                data-testid="usage-date-previous"
              />
              <RangeCalendar.NavButton
                slot="next"
                data-testid="usage-date-next"
              />
            </RangeCalendar.Header>
            <RangeCalendar.Grid>
              <RangeCalendar.GridHeader>
                {(day) => (
                  <RangeCalendar.HeaderCell>{day}</RangeCalendar.HeaderCell>
                )}
              </RangeCalendar.GridHeader>
              <RangeCalendar.GridBody>
                {(date) => (
                  <RangeCalendar.Cell
                    date={date}
                    data-usage-day={date.toString()}
                  />
                )}
              </RangeCalendar.GridBody>
            </RangeCalendar.Grid>
            <RangeCalendar.YearPickerGrid>
              <RangeCalendar.YearPickerGridBody>
                {({ year }) => <RangeCalendar.YearPickerCell year={year} />}
              </RangeCalendar.YearPickerGridBody>
            </RangeCalendar.YearPickerGrid>
          </RangeCalendar>
          {error && <p role="alert">{t("rangeLimit")}</p>}
        </Dialog>
      </DateRangePicker.Popover>
    </DateRangePicker>
  );
}
