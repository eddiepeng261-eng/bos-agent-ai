import { useTranslation } from "react-i18next";
import type { ScheduledError } from "../../shared/scheduled";
import {
  ScheduledFieldError,
  scheduledFieldProps,
  scheduledFieldStyle,
} from "./field-error";

/**
 * A goal the model may judge complete. Empty means the plan keeps running until
 * its end date or the user pauses it; a successful `done` observation ends it
 * (optimization spec 8.5, run-report design 4.4).
 */
export function ScheduledStopConditionField({
  value,
  shown,
  disabled,
  fieldClass,
  labelClass,
  onChange,
  onBlur,
}: {
  value: string;
  shown: ScheduledError["fields"];
  disabled: boolean;
  fieldClass: string;
  labelClass: string;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const { t } = useTranslation();
  return (
    <label className={labelClass}>
      <span title={t("scheduled.stopConditionHint")}>
        {t("scheduled.stopCondition")}
      </span>
      <textarea
        data-testid="scheduled-stop-condition"
        className={`${fieldClass} h-[62px] min-h-[62px] resize-none px-4 py-2`}
        maxLength={1000}
        value={value}
        placeholder={t("scheduled.stopConditionPlaceholder")}
        aria-description={t("scheduled.stopConditionHint")}
        disabled={disabled}
        style={scheduledFieldStyle(shown, "stopCondition")}
        {...scheduledFieldProps(shown, "stopCondition")}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
      <ScheduledFieldError shown={shown} name="stopCondition" gap={9} t={t} />
    </label>
  );
}
