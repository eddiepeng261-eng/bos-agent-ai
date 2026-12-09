import type { CSSProperties, Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import type { ScheduleRule } from "../../shared/scheduled";
import { CubeIcon } from "../ui/CubeIcon";
import { ScheduledPicker } from "./ScheduledPicker";
import { ScheduledScheduleFields } from "./ScheduledScheduleFields";
import { formatLocalOnce, parseLocalOnce } from "./once-input";
import {
  scheduledRuleLabel,
  switchScheduledPeriod,
  type ScheduledEditorState,
} from "./scheduled-view";

/** One summary field backed by supported rules, without guessing natural-language dates. */
export function ScheduledTimeField({
  state,
  setState,
  saving,
  invalid,
  describedBy,
  style,
}: {
  state: ScheduledEditorState;
  setState: Dispatch<SetStateAction<ScheduledEditorState>>;
  saving: boolean;
  invalid: boolean;
  describedBy?: string;
  style?: CSSProperties;
}) {
  const { t } = useTranslation();
  const rule = state.rules[state.kind];
  function change(update: Partial<ScheduleRule>) {
    setState((current) => ({
      ...current,
      rules: {
        ...current.rules,
        [current.kind]: { ...current.rules[current.kind], ...update },
      },
    }));
  }
  return (
    <div className="scheduled-editor-label" data-testid="scheduled-time-field">
      <span id="scheduled-time-label">{t("scheduledCreation.time")}</span>
      <details className="scheduled-time-details">
        <summary
          className="field-input scheduled-editor-field"
          data-testid="scheduled-schedule-summary"
          aria-disabled={saving}
          tabIndex={saving ? -1 : 0}
          onClick={(event) => {
            if (saving) event.preventDefault();
          }}
          aria-labelledby="scheduled-time-label scheduled-time-value"
          aria-invalid={invalid}
          aria-describedby={describedBy}
          style={style}
        >
          <span id="scheduled-time-value">{scheduledRuleLabel(rule, t)}</span>
          <CubeIcon name="chevron-down" size={16} />
        </summary>
        <div className="scheduled-time-controls">
          <label
            className="scheduled-editor-label"
            data-testid="scheduled-period-field"
          >
            <span>{t("scheduled.repeat")}</span>
            <span className="scheduled-period-control">
              <select
                className="field-input scheduled-editor-field"
                data-testid="scheduled-period"
                value={state.kind}
                onChange={(event) =>
                  setState((current) =>
                    switchScheduledPeriod(
                      current,
                      event.target.value as ScheduleRule["type"],
                    ),
                  )
                }
              >
                {(
                  ["daily", "weekly", "monthly", "once", "interval"] as const
                ).map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`scheduled.${kind}`)}
                  </option>
                ))}
              </select>
              <CubeIcon name="chevron-down" size={16} />
            </span>
          </label>
          {rule.type === "weekly" && (
            <fieldset className="scheduled-weekdays">
              <legend>{t("scheduled.weekdaysTitle")}</legend>
              {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                <label key={day}>
                  <input
                    type="checkbox"
                    checked={rule.weekdays.includes(day)}
                    onChange={(event) =>
                      change({
                        weekdays: event.target.checked
                          ? [...rule.weekdays, day].sort()
                          : rule.weekdays.filter((value) => value !== day),
                      })
                    }
                  />
                  {t(`scheduled.weekdays.${day}`)}
                </label>
              ))}
            </fieldset>
          )}
          {rule.type === "once" ? (
            <label className="scheduled-editor-label">
              {t("scheduled.onceAt")}
              <ScheduledPicker
                testId="scheduled-once"
                kind="once"
                disabled={saving}
                label={t("scheduled.onceAt")}
                value={formatLocalOnce(rule.at)}
                onChange={(value) => change({ at: parseLocalOnce(value) })}
                invalid={invalid}
                describedBy={describedBy}
                style={style}
              />
            </label>
          ) : (
            <ScheduledScheduleFields
              rule={
                rule.type === "weekly"
                  ? {
                      type: "daily",
                      localTime: rule.localTime,
                      timeZone: rule.timeZone,
                    }
                  : rule
              }
              saving={saving}
              fieldClass="field-input scheduled-editor-field"
              labelClass="scheduled-editor-label"
              fieldStyle={() => style}
              errorProps={() => ({
                "aria-invalid": invalid,
                "aria-describedby": describedBy,
              })}
              onChange={change}
            />
          )}
        </div>
      </details>
    </div>
  );
}
