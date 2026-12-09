import { useTranslation } from "react-i18next";
import type { ScheduledError } from "../../shared/scheduled";
import {
  ScheduledFieldError,
  scheduledFieldProps,
  scheduledFieldStyle,
} from "./field-error";
import { ScheduledPicker } from "./ScheduledPicker";

/**
 * When a plan stops scheduling itself (optimization spec 8.5). Empty means it
 * keeps running until the user pauses or deletes it; a run already in progress is
 * never interrupted by this date.
 */
export function ScheduledEndsAtField({
  value,
  shown,
  disabled,
  labelClass,
  onChange,
}: {
  /** Local date-time text, not the stored ISO instant. */
  value: string;
  shown: ScheduledError["fields"];
  disabled: boolean;
  labelClass: string;
  onChange: (input: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <label className={labelClass}>
      <span title={t("scheduled.endsAtHint")}>{t("scheduled.endsAt")}</span>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <ScheduledPicker
            testId="scheduled-ends-at"
            kind="once"
            label={t("scheduled.endsAt")}
            placeholder={t("scheduled.endsAtNone")}
            value={value}
            disabled={disabled}
            onChange={onChange}
            style={scheduledFieldStyle(shown, "endsAt")}
            invalid={!!shown.endsAt}
            describedBy={
              scheduledFieldProps(shown, "endsAt")["aria-describedby"]
            }
          />
        </div>
        {value && (
          <button
            data-testid="scheduled-ends-at-clear"
            type="button"
            className="shrink-0 text-[12px] text-ui-feedback-link enabled:cursor-pointer hover:underline"
            disabled={disabled}
            onClick={() => onChange("")}
          >
            {t("scheduled.endsAtClear")}
          </button>
        )}
      </div>
      <ScheduledFieldError shown={shown} name="endsAt" gap={9} t={t} />
    </label>
  );
}
