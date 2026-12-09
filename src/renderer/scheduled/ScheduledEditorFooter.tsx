import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ScheduledPreview, ScheduledError } from "../../shared/scheduled";
import { btnPrimary } from "../ui";
import { formatScheduledDateTime } from "./format";

export function ScheduledEditorFooter({
  enabled,
  saving,
  pending,
  editing,
  preview,
  invalid,
  upcoming,
  error,
  onEnabledChange,
  onClose,
}: {
  enabled: boolean;
  saving: boolean;
  pending: boolean;
  editing: boolean;
  preview: ScheduledPreview;
  invalid: ScheduledError | null;
  upcoming: string[];
  error: string;
  onEnabledChange: (enabled: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [showUpcoming, setShowUpcoming] = useState(false);
  const displayTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const failure = invalid ?? preview.error;
  const firstError = failure && Object.values(failure.fields)[0];
  const status = failure
    ? firstError === "required"
      ? ""
      : firstError
        ? t(`scheduled.fieldErrors.${firstError}`)
        : t(`scheduled.errors.${failure.code}`)
    : pending
      ? t("scheduled.editor.previewLoading")
      : preview.nextRunAt
        ? t(enabled ? "scheduled.nextRun" : "scheduled.editor.pausedPreview", {
            at: `${formatScheduledDateTime(preview.nextRunAt)} · ${displayTimeZone}`,
          })
        : t("scheduled.noNextRun");
  const canPreview = !failure && !pending;
  return (
    <footer className="scheduled-editor-footer">
      {status && (
        <div
          className="scheduled-footer-preview"
          data-testid="scheduled-preview"
          aria-live="polite"
        >
          <span>{status}</span>
          {canPreview && upcoming.length > 1 && (
            <button
              type="button"
              data-testid="scheduled-upcoming-toggle"
              aria-expanded={showUpcoming}
              onClick={() => setShowUpcoming(!showUpcoming)}
            >
              {t(
                showUpcoming
                  ? "scheduled.editor.hideUpcoming"
                  : "scheduled.editor.showUpcoming",
                { count: upcoming.length - 1 },
              )}
            </button>
          )}
        </div>
      )}
      {canPreview && showUpcoming && upcoming.length > 1 && (
        <p data-testid="scheduled-upcoming" className="scheduled-field-hint">
          {upcoming
            .slice(1)
            .map((at) => formatScheduledDateTime(at))
            .join(" · ")}
          {` · ${displayTimeZone}`}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      )}
      <div className="scheduled-editor-actions">
        <label className="scheduled-enabled-label">
          <input
            data-testid="scheduled-enabled"
            type="checkbox"
            className="peer sr-only"
            checked={enabled}
            disabled={saving}
            onChange={(event) => onEnabledChange(event.target.checked)}
          />
          <span className="scheduled-enabled-switch" aria-hidden="true" />
          <span>{t("scheduled.editor.enableAfterSave")}</span>
        </label>
        <span
          className="scheduled-permission-badge"
          title={t("scheduled.editor.runtimeHint")}
        >
          {t("scheduled.editor.readOnly")}
        </span>
        <div className="scheduled-action-buttons">
          <button
            type="button"
            className="btn scheduled-editor-cancel"
            disabled={saving}
            onClick={onClose}
          >
            {t("scheduled.cancel")}
          </button>
          <button
            data-testid="scheduled-save"
            type="submit"
            className={`${btnPrimary} scheduled-editor-submit`}
            disabled={saving || pending || !!failure || !preview.nextRunAt}
          >
            {t(
              saving
                ? "scheduled.saving"
                : !enabled
                  ? "scheduled.editor.savePaused"
                  : editing
                    ? "scheduled.editor.saveEnabled"
                    : "scheduled.editor.createEnabled",
            )}
          </button>
        </div>
      </div>
    </footer>
  );
}
