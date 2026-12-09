import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Popover } from "@heroui/react";
import { Button } from "react-aria-components";
import { useTranslation } from "react-i18next";
import {
  calendarCells,
  parsePickerDateTime,
  validPickerTime,
} from "./scheduled-picker-values";

type PickerKind = "time" | "weekday" | "month" | "once";
const chevron = "./assets/scheduled/chevron.svg";
const check = "./assets/scheduled/check.svg";
const pad = (value: number) => String(value).padStart(2, "0");

function TimeColumn({
  title,
  part,
  value,
  onChange,
}: {
  title: string;
  part: "hour" | "minute";
  value: string;
  onChange: (value: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const selected = Number(value.split(":")[part === "hour" ? 0 : 1]);
  const count = part === "hour" ? 24 : 60;
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = Math.max(0, selected - 2) * 32;
  }, [selected]);
  const select = (index: number) => {
    const parts = value.split(":");
    parts[part === "hour" ? 0 : 1] = pad(index);
    onChange(parts.join(":"));
  };
  return (
    <div className="scheduled-picker-time-column">
      <span className="scheduled-picker-column-label">{title}</span>
      <div
        ref={list}
        className="scheduled-picker-time-list"
        role="listbox"
        aria-label={title}
      >
        {Array.from({ length: count }, (_, index) => (
          <button
            type="button"
            key={index}
            role="option"
            aria-selected={selected === index}
            tabIndex={selected === index ? 0 : -1}
            data-testid={`scheduled-${part}-option-${pad(index)}`}
            className="scheduled-picker-option enabled:cursor-pointer disabled:cursor-not-allowed!"
            onClick={() => select(index)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              const next = Math.min(
                count - 1,
                Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)),
              );
              select(next);
              list.current
                ?.querySelector<HTMLButtonElement>(
                  `[data-testid="scheduled-${part}-option-${pad(next)}"]`,
                )
                ?.focus();
            }}
          >
            <span>{pad(index)}</span>
            {selected === index && <img src={check} alt="" />}
          </button>
        ))}
      </div>
    </div>
  );
}

function gridKey(
  event: KeyboardEvent<HTMLButtonElement>,
  index: number,
  selectors: string[],
) {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[
    event.key
  ];
  if (step === undefined) return;
  event.preventDefault();
  const next = Math.min(selectors.length - 1, Math.max(0, index + step));
  event.currentTarget
    .closest(".scheduled-picker-grid")
    ?.querySelector<HTMLButtonElement>(selectors[next])
    ?.focus();
}

export function ScheduledPicker({
  kind,
  value,
  label,
  testId,
  placeholder,
  onChange,
  style,
  invalid,
  describedBy,
  disabled,
}: {
  kind: PickerKind;
  value: string;
  label: string;
  testId: string;
  /** Shown instead of an empty value; the picker still commits a real date. */
  placeholder?: string;
  onChange: (value: string) => void;
  style?: CSSProperties;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [datePicked, setDatePicked] = useState(
    () => parsePickerDateTime(value) !== null,
  );
  const [month, setMonth] = useState({
    year: new Date().getFullYear(),
    month: new Date().getMonth(),
  });
  const [width, setWidth] = useState(394);
  const weekdayText = (day: number, short = false) =>
    new Intl.DateTimeFormat(i18n.language, {
      weekday: short ? "short" : "long",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(2026, 0, 4 + day)));
  const ordinal = (day: number) => {
    const suffix =
      day % 100 >= 11 && day % 100 <= 13
        ? "th"
        : ({ 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th");
    return `${day}${suffix}`;
  };
  const monthLabel = (day: number) =>
    t("scheduled.monthlyDateOption", { day, ordinal: ordinal(day) });
  const displayValue =
    (kind === "weekday"
      ? weekdayText(Number(value))
      : kind === "month"
        ? monthLabel(Number(value))
        : kind === "once"
          ? value.replaceAll("-", "/").replace("T", " ")
          : value) ||
    (placeholder ?? "");
  const setOpened = (next: boolean) => {
    if (next) {
      setDraft(value);
      const parsed = parsePickerDateTime(value);
      setDatePicked(parsed !== null);
      setMonth(
        parsed
          ? { year: parsed.year, month: parsed.month }
          : { year: new Date().getFullYear(), month: new Date().getMonth() },
      );
      // Compact row triggers must not squeeze the calendar or time columns.
      setWidth(
        Math.min(
          window.innerWidth - 40,
          Math.max(320, trigger.current?.getBoundingClientRect().width ?? 394),
        ),
      );
    }
    setOpen(next);
  };
  const commit = (next = draft) => {
    onChange(next);
    setOpen(false);
  };
  const parsed = parsePickerDateTime(draft);
  const canApply =
    kind === "time"
      ? validPickerTime(draft)
      : kind === "once"
        ? parsed !== null && (value !== "" || datePicked)
        : kind === "weekday"
          ? Number(draft) >= 0 && Number(draft) <= 6
          : Number(draft) >= 1 && Number(draft) <= 31;
  const time =
    kind === "time"
      ? validPickerTime(draft)
        ? draft
        : validPickerTime(value)
          ? value
          : "09:00"
      : (parsed?.time ?? "09:00");
  const pickedDate = datePicked ? parsed?.date : undefined;
  const dateValue = parsed?.date ?? `${month.year}-${pad(month.month + 1)}-01`;
  const cells = calendarCells(month.year, month.month);
  const title = t(
    `scheduled.picker.${kind === "time" ? "selectTime" : kind === "weekday" ? "selectWeekday" : kind === "month" ? "dayOfMonth" : "selectDateTime"}`,
  );
  const input = (compact = false) => (
    <input
      data-testid="scheduled-picker-time-input"
      className={`scheduled-picker-editable ${compact ? "scheduled-picker-compact-time" : ""}`}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      maxLength={5}
      aria-label={t("scheduled.picker.time")}
      aria-invalid={
        kind === "time"
          ? !validPickerTime(draft)
          : kind === "once" && draft !== ""
            ? !parsed
            : false
      }
      placeholder="HH:mm"
      value={
        kind === "time"
          ? draft
          : draft === ""
            ? time
            : (draft.split(/[T ]/).at(-1) ?? "")
      }
      onChange={(event) =>
        setDraft(
          kind === "time"
            ? event.target.value
            : `${dateValue}T${event.target.value}`,
        )
      }
    />
  );
  const divider = <div className="scheduled-picker-divider" />;
  const footer = (
    <div className="scheduled-picker-actions">
      <button
        data-testid="scheduled-picker-cancel"
        type="button"
        className="scheduled-picker-cancel enabled:cursor-pointer disabled:cursor-not-allowed!"
        onClick={() => setOpen(false)}
      >
        {t("scheduled.cancel")}
      </button>
      <button
        data-testid="scheduled-picker-apply"
        type="button"
        className="scheduled-picker-apply enabled:cursor-pointer disabled:cursor-not-allowed!"
        disabled={!canApply}
        onClick={() => commit()}
      >
        {t("scheduled.picker.apply")}
      </button>
    </div>
  );
  let content: ReactNode;
  if (kind === "time")
    content = (
      <>
        <div className="scheduled-picker-section">
          <p className="scheduled-picker-heading">{title}</p>
          {input()}
        </div>
        <div className="scheduled-picker-time-columns">
          <TimeColumn
            part="hour"
            title={t("scheduled.picker.hour")}
            value={time}
            onChange={setDraft}
          />
          <TimeColumn
            part="minute"
            title={t("scheduled.picker.minute")}
            value={time}
            onChange={setDraft}
          />
        </div>
        {divider}
        {footer}
      </>
    );
  else if (kind === "weekday")
    content = (
      <div className="scheduled-picker-section">
        <p className="scheduled-picker-heading">{title}</p>
        <div
          role="listbox"
          aria-label={title}
          className="scheduled-picker-weekdays"
        >
          {[1, 2, 3, 4, 5, 6, 0].map((day, index, days) => (
            <button
              type="button"
              role="option"
              aria-selected={Number(value) === day}
              tabIndex={Number(value) === day ? 0 : -1}
              key={day}
              className="scheduled-picker-option enabled:cursor-pointer disabled:cursor-not-allowed!"
              data-testid={`scheduled-weekday-option-${day}`}
              onClick={() => commit(String(day))}
              onKeyDown={(event) => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                  return;
                event.preventDefault();
                const next =
                  days[
                    Math.min(
                      6,
                      Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)),
                    )
                  ];
                event.currentTarget.parentElement
                  ?.querySelector<HTMLButtonElement>(
                    `[data-testid="scheduled-weekday-option-${next}"]`,
                  )
                  ?.focus();
              }}
            >
              <span>{weekdayText(day)}</span>
              {Number(value) === day && <img alt="" src={check} />}
            </button>
          ))}
        </div>
      </div>
    );
  else if (kind === "month")
    content = (
      <>
        <div className="scheduled-picker-section">
          <p className="scheduled-picker-heading">{title}</p>
          <div className="scheduled-picker-grid" aria-label={title}>
            {Array.from({ length: 31 }, (_, index) => index + 1).map(
              (day, index) => (
                <div className="scheduled-picker-day-cell" key={day}>
                  <button
                    type="button"
                    className="scheduled-picker-day enabled:cursor-pointer disabled:cursor-not-allowed!"
                    aria-pressed={Number(draft) === day}
                    tabIndex={Number(draft) === day ? 0 : -1}
                    data-testid={`scheduled-month-option-${day}`}
                    onClick={() => setDraft(String(day))}
                    onKeyDown={(event) =>
                      gridKey(
                        event,
                        index,
                        Array.from(
                          { length: 31 },
                          (_, i) =>
                            `[data-testid="scheduled-month-option-${i + 1}"]`,
                        ),
                      )
                    }
                  >
                    {day}
                  </button>
                </div>
              ),
            )}
          </div>
        </div>
        {divider}
        <div className="scheduled-picker-month-note">
          <p>{monthLabel(Number(draft))}</p>
          <p>
            {Number(draft) === 31
              ? t("scheduled.picker.day31Notice")
              : t("scheduled.picker.monthNotice")}
          </p>
        </div>
        {divider}
        {footer}
      </>
    );
  else
    content = (
      <>
        <div className="scheduled-picker-section">
          <p className="scheduled-picker-heading">{title}</p>
          <div className="scheduled-picker-calendar">
            <div className="scheduled-picker-calendar-nav">
              <span>
                {new Intl.DateTimeFormat(i18n.language, {
                  year: "numeric",
                  month: "long",
                  timeZone: "UTC",
                }).format(new Date(Date.UTC(month.year, month.month, 1)))}
              </span>
              {([-1, 1] as const).map((direction) => (
                <button
                  type="button"
                  key={direction}
                  className="scheduled-picker-calendar-nav-button enabled:cursor-pointer disabled:cursor-not-allowed!"
                  data-testid={`scheduled-picker-${direction < 0 ? "previous" : "next"}`}
                  aria-label={t(
                    `scheduled.picker.${direction < 0 ? "previousMonth" : "nextMonth"}`,
                  )}
                  onClick={() => {
                    const next = new Date(
                      Date.UTC(month.year, month.month + direction, 1),
                    );
                    setMonth({
                      year: next.getUTCFullYear(),
                      month: next.getUTCMonth(),
                    });
                  }}
                >
                  <img
                    src={chevron}
                    alt=""
                    style={{
                      transform: `rotate(${direction < 0 ? 90 : -90}deg)`,
                    }}
                  />
                </button>
              ))}
            </div>
            <div className="scheduled-picker-calendar-headings">
              {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                <span key={day}>
                  {i18n.language.startsWith("en")
                    ? weekdayText(day, true).slice(0, 2)
                    : weekdayText(day, true).replace("周", "")}
                </span>
              ))}
            </div>
            <div className="scheduled-picker-grid" aria-label={title}>
              {cells.map((cell, index) => (
                <div className="scheduled-picker-day-cell" key={cell.date}>
                  <button
                    type="button"
                    className="scheduled-picker-day enabled:cursor-pointer disabled:cursor-not-allowed!"
                    data-adjacent={!cell.inMonth || undefined}
                    aria-pressed={pickedDate === cell.date}
                    aria-label={cell.date}
                    data-testid={`scheduled-date-option-${cell.date}`}
                    tabIndex={
                      pickedDate === cell.date ||
                      (!pickedDate && cell.inMonth && cell.day === 1)
                        ? 0
                        : -1
                    }
                    onClick={() => {
                      setDraft(`${cell.date}T${time}`);
                      setDatePicked(true);
                    }}
                    onKeyDown={(event) =>
                      gridKey(
                        event,
                        index,
                        cells.map(
                          (c) =>
                            `[data-testid="scheduled-date-option-${c.date}"]`,
                        ),
                      )
                    }
                  >
                    {cell.day}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
        {divider}
        <label className="scheduled-picker-time-row">
          <span>{t("scheduled.picker.time")}</span>
          {input(true)}
        </label>
        {divider}
        {footer}
      </>
    );
  return (
    <Popover isOpen={open} onOpenChange={setOpened}>
      <Button
        ref={trigger}
        data-testid={testId}
        data-picker-kind={kind}
        data-open={open || undefined}
        data-empty={displayValue ? undefined : true}
        value={value}
        className="scheduled-picker-trigger disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!"
        aria-label={`${label}: ${displayValue}`}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        isDisabled={disabled}
        style={style}
      >
        <span>{displayValue}</span>
        <img
          src={chevron}
          alt=""
          style={{ transform: open ? "rotate(180deg)" : undefined }}
        />
      </Button>
      <Popover.Content
        placement="bottom start"
        offset={8}
        className="scheduled-picker-popover"
        style={{ width }}
        data-testid="scheduled-picker-popover"
        data-scheduled-picker
        data-visible-month={`${month.year}-${pad(month.month + 1)}`}
      >
        <Popover.Dialog className="scheduled-picker-dialog" aria-label={title}>
          {content}
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}
