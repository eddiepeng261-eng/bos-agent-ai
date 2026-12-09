import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ScheduledError } from "../../shared/scheduled";
import type { ScheduledEditorState } from "./scheduled-view";
import { ScheduledEndsAtField } from "./ScheduledEndsAtField";
import { ScheduledStopConditionField } from "./ScheduledStopConditionField";
import { ScheduledNotificationField } from "./ScheduledNotificationField";
import {
  ScheduledFieldError,
  scheduledFieldProps,
  scheduledFieldStyle,
} from "./field-error";
import { formatScheduledDateTime } from "./format";

/** The same draft stays mounted while disclosure only controls visibility. */
export function ScheduledEditorAdvanced({
  state,
  suggestedName,
  endsInput,
  followUp,
  shown,
  saving,
  initiallyOpen,
  fieldClass,
  labelClass,
  onChange,
  onEndsChange,
  onTouch,
}: {
  state: ScheduledEditorState;
  suggestedName: string;
  endsInput: string;
  followUp: boolean;
  shown: ScheduledError["fields"];
  saving: boolean;
  initiallyOpen: boolean;
  fieldClass: string;
  labelClass: string;
  onChange: (change: Partial<ScheduledEditorState>) => void;
  onEndsChange: (value: string) => void;
  onTouch: (field: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(initiallyOpen);
  const expanded =
    open ||
    Boolean(shown.name || shown.endsAt || (!followUp && shown.stopCondition));
  const summary = [
    state.notificationPolicy !== "all"
      ? t(`notifications.${state.notificationPolicy}`)
      : null,
    state.endsAt
      ? `${t("scheduled.endsAt")} ${formatScheduledDateTime(state.endsAt)}`
      : null,
    state.stopCondition.trim() ? t("scheduled.editor.hasStopCondition") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <section className="scheduled-editor-advanced">
      <button
        type="button"
        data-testid="scheduled-advanced-toggle"
        className="scheduled-advanced-toggle"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setOpen(!expanded)}
        disabled={saving}
      >
        <span>
          {t("scheduled.editor.advanced")}
          <ChevronDown
            size={14}
            aria-hidden="true"
            style={{ transform: expanded ? "rotate(180deg)" : undefined }}
          />
        </span>
        {summary && (
          <span className="scheduled-advanced-summary" title={summary}>
            {summary}
          </span>
        )}
      </button>
      <div id={id} hidden={!expanded} data-testid="scheduled-advanced-content">
        <div className="scheduled-advanced-fields">
          <label className={labelClass}>
            <span>{t("scheduled.name")}</span>
            <input
              data-testid="scheduled-name"
              className={fieldClass}
              maxLength={120}
              value={state.name}
              placeholder={suggestedName || t("scheduled.namePlaceholder")}
              title={t("scheduled.editor.nameHint")}
              onChange={(event) => onChange({ name: event.target.value })}
              onBlur={() => onTouch("name")}
              style={scheduledFieldStyle(shown, "name")}
              {...scheduledFieldProps(shown, "name")}
            />
            <ScheduledFieldError shown={shown} name="name" gap={8} t={t} />
          </label>
          <ScheduledEndsAtField
            value={endsInput}
            shown={shown}
            disabled={saving}
            labelClass={labelClass}
            onChange={onEndsChange}
          />
          {!followUp && (
            <ScheduledStopConditionField
              value={state.stopCondition}
              shown={shown}
              disabled={saving}
              fieldClass={fieldClass}
              labelClass={labelClass}
              onChange={(stopCondition) => onChange({ stopCondition })}
              onBlur={() => onTouch("stopCondition")}
            />
          )}
          <ScheduledNotificationField
            value={state.notificationPolicy}
            disabled={saving}
            fieldClass={fieldClass}
            labelClass={labelClass}
            onChange={(notificationPolicy) => onChange({ notificationPolicy })}
          />
        </div>
      </div>
    </section>
  );
}
