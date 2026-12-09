import { useTranslation } from "react-i18next";
import type { ScheduledTaskDraft } from "../../shared/scheduled";

const policies = ["all", "failuresOnly", "onChange", "off"] as const;

/**
 * How loud a plan is. `onChange` compares each success with the stored checkpoint
 * and only speaks up when the result differs (PRD C1, C3).
 */
export function ScheduledNotificationField({
  value,
  disabled,
  fieldClass,
  labelClass,
  onChange,
}: {
  value: ScheduledTaskDraft["notificationPolicy"];
  disabled: boolean;
  fieldClass: string;
  labelClass: string;
  onChange: (policy: ScheduledTaskDraft["notificationPolicy"]) => void;
}) {
  const { t } = useTranslation();
  return (
    <label className={labelClass}>
      {t("notifications.policy")}
      <select
        data-testid="scheduled-notification-policy"
        className={`${fieldClass} appearance-none`}
        value={value}
        disabled={disabled}
        onChange={(event) =>
          onChange(event.target.value as ScheduledTaskDraft["notificationPolicy"])
        }
      >
        {policies.map((policy) => (
          <option key={policy} value={policy}>
            {t(`notifications.${policy}`)}
          </option>
        ))}
      </select>
    </label>
  );
}
