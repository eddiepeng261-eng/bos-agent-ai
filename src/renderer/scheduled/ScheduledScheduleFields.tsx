import { useId, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { ScheduleRule, ScheduledError } from "../../shared/scheduled";
import { ScheduledPicker } from "./ScheduledPicker";
import { IntervalInput } from "./interval-input";

type RepeatingRule = Exclude<ScheduleRule, { type: "once" }>;

/** Calendar rules expose both their date selection and execution time. */
export function ScheduledScheduleFields({
  rule,
  saving,
  fieldClass,
  labelClass,
  fieldStyle,
  errorProps,
  onChange,
}: {
  rule: RepeatingRule;
  saving: boolean;
  fieldClass: string;
  labelClass: string;
  fieldStyle: (
    key: keyof ScheduledError["fields"],
  ) => CSSProperties | undefined;
  errorProps: (key: keyof ScheduledError["fields"]) => {
    "aria-invalid": boolean;
    "aria-describedby": string | undefined;
  };
  onChange: (change: Partial<ScheduleRule>) => void;
}) {
  const { t } = useTranslation();
  const daysId = useId();
  if (rule.type === "interval")
    return (
      <label className={labelClass}>
        <span>{t("scheduled.intervalMinutes")}</span>
        <IntervalInput
          className={`${fieldClass} scheduled-interval-value`}
          value={rule.everyMinutes}
          onChange={(everyMinutes) => onChange({ everyMinutes })}
          style={fieldStyle("schedule")}
          {...errorProps("schedule")}
        />
      </label>
    );
  const pickerErrors = {
    style: fieldStyle("schedule"),
    invalid: errorProps("schedule")["aria-invalid"],
    describedBy: errorProps("schedule")["aria-describedby"],
  };
  return (
    <>
      {rule.type === "weekly" && (
        <div className={labelClass}>
          <span id={daysId}>{t("scheduled.weekdaysTitle")}</span>
          <div
            className="scheduled-weekday-options"
            role="group"
            aria-labelledby={daysId}
            {...errorProps("schedule")}
          >
            {[1, 2, 3, 4, 5, 6, 0].map((day) => (
              <button
                key={day}
                type="button"
                data-testid={`scheduled-weekday-option-${day}`}
                aria-pressed={rule.weekdays.includes(day)}
                disabled={saving}
                onClick={() =>
                  onChange({
                    weekdays: rule.weekdays.includes(day)
                      ? rule.weekdays.filter((value) => value !== day)
                      : [...rule.weekdays, day],
                  })
                }
              >
                {t(`scheduled.weekdays.${day}`)}
              </button>
            ))}
          </div>
        </div>
      )}
      {rule.type === "monthly" && (
        <>
          <label className={labelClass}>
            <span>{t("scheduled.dayOfMonth")}</span>
            <ScheduledPicker
              testId="scheduled-month-day"
              kind="month"
              disabled={saving}
              label={t("scheduled.dayOfMonth")}
              value={String(rule.dayOfMonth)}
              onChange={(value) => onChange({ dayOfMonth: Number(value) })}
              {...pickerErrors}
            />
          </label>
          {rule.dayOfMonth >= 29 && (
            <p className="scheduled-plan-hint">
              {t("scheduled.picker.monthNotice")}
            </p>
          )}
        </>
      )}
      <div className={labelClass}>
        <span>{t("scheduled.runAt")}</span>
        <div className="scheduled-plan-time">
          <span className="scheduled-time-zone" title={rule.timeZone}>
            {rule.timeZone}
          </span>
          <ScheduledPicker
            testId="scheduled-time"
            kind="time"
            disabled={saving}
            label={t("scheduled.runAt")}
            value={rule.localTime}
            onChange={(value) => onChange({ localTime: value })}
            {...pickerErrors}
          />
        </div>
      </div>
    </>
  );
}
