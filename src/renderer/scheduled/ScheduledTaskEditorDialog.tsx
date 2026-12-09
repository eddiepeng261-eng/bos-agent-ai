import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  scheduledTaskDraftSchema,
  validateScheduledDraft,
  ScheduledTaskOperationError,
  type ScheduledTaskView,
  type ScheduledDraftSeed,
  type ScheduledTaskDraft,
  type ScheduledPreview,
  type ScheduledError,
} from "../../shared/scheduled";
import { nextScheduledRuns } from "../../shared/schedule-rules";
import { fieldInput } from "../ui";
import { ScheduledDialog } from "./ScheduledDialog";
import { ScheduledTimeField } from "./ScheduledTimeField";
import { ScheduledConfirmDialog } from "./ScheduledConfirmDialog";
import { ScheduledTaskContextFields } from "./ScheduledTaskContextFields";
import { ScheduledStopConditionField } from "./ScheduledStopConditionField";
import { ScheduledEditorAdvanced } from "./ScheduledEditorAdvanced";
import { ScheduledEditorFooter } from "./ScheduledEditorFooter";
import { formatLocalOnce, parseLocalOnce } from "./once-input";
import {
  ScheduledFieldError,
  scheduledFieldProps,
  scheduledFieldStyle,
} from "./field-error";
import {
  createScheduledEditorState,
  editorDraft,
  isScheduledDraftDirty,
  createScheduledPreviewController,
  visibleDraftErrors,
  editorPreview,
  type ScheduledEditorState,
} from "./scheduled-view";

export function ScheduledTaskEditorDialog({
  task,
  initialDraft,
  leaveRequestId,
  onLeaveDecision,
  onPreview,
  onSave,
  onClose,
}: {
  leaveRequestId?: string;
  onLeaveDecision?: (requestId: string, allow: boolean) => void;
  task: ScheduledTaskView | null;
  /** A prefilled draft only becomes a task after an explicit successful save. */
  initialDraft?: ScheduledDraftSeed["draft"] | null;
  onPreview: (draft: ScheduledTaskDraft) => Promise<ScheduledPreview>;
  onSave: (draft: ScheduledTaskDraft) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [initial] = useState(() =>
    createScheduledEditorState(
      task,
      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      Date.now(),
      initialDraft,
    ),
  );
  const [state, setState] = useState(initial);
  const [endsInput, setEndsInput] = useState(() =>
    initial.endsAt ? formatLocalOnce(initial.endsAt) : "",
  );
  const [fields, setFields] = useState<ScheduledError["fields"]>({});
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [preview, setPreview] = useState<ScheduledPreview>({
    nextRunAt: null,
    error: null,
  });
  const [upcoming, setUpcoming] = useState<string[]>([]);
  const [previewPending, setPreviewPending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const controller = useMemo(() => createScheduledPreviewController(), []);
  const raw = editorDraft(state),
    rule = state.rules[state.kind];
  const invalid = validateScheduledDraft(raw, Date.now());
  const shown = visibleDraftErrors(raw, {
    touched,
    attempted,
    committed: fields,
    nowMs: Date.now(),
  });
  const serialized = JSON.stringify(raw);
  const processedLeave = useRef<string | undefined>(undefined);
  const followUp = task?.mode === "followUp";

  useEffect(() => {
    if (!leaveRequestId || saving || processedLeave.current === leaveRequestId)
      return;
    processedLeave.current = leaveRequestId;
    if (isScheduledDraftDirty(editorDraft(initial), raw)) setDiscard(true);
    else onLeaveDecision?.(leaveRequestId, true);
  }, [leaveRequestId, saving]);

  useEffect(() => {
    controller.invalidate();
    setError("");
    setFields({});
    const now = Date.now();
    const validation = validateScheduledDraft(raw, now);
    setPreview(editorPreview(rule, validation, now));
    setUpcoming(
      validation
        ? []
        : nextScheduledRuns(rule, now, 3).filter(
            (at) => !raw.endsAt || Date.parse(at) < Date.parse(raw.endsAt),
          ),
    );
    const parsed = scheduledTaskDraftSchema.safeParse(raw);
    if (!parsed.success || validation) {
      setPreviewPending(false);
      return;
    }
    setPreviewPending(true);
    const timer = setTimeout(() => {
      void controller.request(
        parsed.data,
        onPreview,
        (value) => {
          setPreview(value);
          setFields(value.error?.fields ?? {});
          setPreviewPending(false);
        },
        (cause) => {
          setPreviewPending(false);
          setPreview({
            nextRunAt: null,
            error:
              cause instanceof ScheduledTaskOperationError
                ? cause.detail
                : { code: "operation_failed", fields: {} },
          });
        },
      );
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.invalidate();
    };
    // The serialized draft owns preview refresh; parent callback identities do not.
  }, [serialized, controller]);

  useEffect(() => {
    if (!attempted && !Object.keys(fields).length) return;
    form.current
      ?.querySelector<HTMLElement>(
        'input[aria-invalid="true"],textarea[aria-invalid="true"],select[aria-invalid="true"],button[aria-invalid="true"],summary[aria-invalid="true"]',
      )
      ?.focus();
  }, [fields, attempted]);

  function close() {
    if (saving || discard) return;
    if (isScheduledDraftDirty(editorDraft(initial), raw)) setDiscard(true);
    else onClose();
  }
  function change(value: Partial<ScheduledEditorState>) {
    setState((current) => ({ ...current, ...value }));
  }
  function touch(field: string) {
    setTouched((current) => new Set(current).add(field));
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    setError("");
    if (validateScheduledDraft(raw, Date.now())) {
      setAttempted(true);
      return;
    }
    if (previewPending) return;
    if (preview.error) {
      setFields(preview.error.fields);
      setError(t(`scheduled.errors.${preview.error.code}`));
      return;
    }
    setFields({});
    setSaving(true);
    try {
      await onSave(scheduledTaskDraftSchema.parse(raw));
      onClose();
    } catch (cause) {
      if (cause instanceof ScheduledTaskOperationError) {
        setFields(cause.detail.fields);
        setError(t(`scheduled.errors.${cause.detail.code}`));
      } else setError(t("scheduled.errors.operation_failed"));
    } finally {
      setSaving(false);
    }
  }
  const fieldClass = `${fieldInput} scheduled-editor-field h-10 rounded-xl px-3 py-2 text-sm`;
  const labelClass =
    "scheduled-editor-label flex min-w-0 flex-col gap-2 text-sm";
  const fieldStyle = (key: keyof ScheduledError["fields"]) =>
    scheduledFieldStyle(shown, key);
  const errorProps = (key: keyof ScheduledError["fields"]) =>
    scheduledFieldProps(shown, key);
  return (
    <>
      <ScheduledDialog
        title={t(task ? "scheduled.editTitle" : "scheduled.createTitle")}
        onClose={close}
        testId="scheduled-editor"
        size="editor"
      >
        <form
          ref={form}
          className="scheduled-editor-form"
          onSubmit={(event) => void save(event)}
          noValidate
        >
          <div className="scheduled-editor-body scheduled-editor-scroll">
            <fieldset disabled={saving} className="scheduled-editor-fields">
              <div className="scheduled-instructions-section">
                <label className={labelClass}>
                  <span className="sr-only">{t("scheduled.prompt")}</span>
                  <textarea
                    data-autofocus
                    data-testid="scheduled-prompt"
                    className={`${fieldClass} scheduled-instructions-input`}
                    maxLength={20000}
                    value={state.prompt}
                    placeholder={t("scheduled.editor.promptPlaceholder")}
                    onChange={(event) => change({ prompt: event.target.value })}
                    onBlur={() => touch("prompt")}
                    style={fieldStyle("prompt")}
                    {...errorProps("prompt")}
                  />
                  <ScheduledFieldError
                    shown={shown}
                    name="prompt"
                    gap={8}
                    t={t}
                  />
                </label>
                <ScheduledTaskContextFields task={task} shown={shown} />
              </div>
              <div>
                <ScheduledTimeField
                  state={state}
                  setState={setState}
                  saving={saving}
                  invalid={!!shown.schedule}
                  describedBy={errorProps("schedule")["aria-describedby"]}
                  style={fieldStyle("schedule")}
                />
                <ScheduledFieldError
                  shown={shown}
                  name="schedule"
                  gap={0}
                  t={t}
                />
              </div>
              {followUp && (
                <ScheduledStopConditionField
                  value={state.stopCondition}
                  shown={shown}
                  disabled={saving}
                  fieldClass={fieldClass}
                  labelClass={labelClass}
                  onChange={(stopCondition) => change({ stopCondition })}
                  onBlur={() => touch("stopCondition")}
                />
              )}
              <ScheduledEditorAdvanced
                state={state}
                suggestedName={raw.name}
                endsInput={endsInput}
                followUp={followUp}
                shown={shown}
                saving={saving}
                initiallyOpen={!!(initial.endsAt || initial.stopCondition)}
                fieldClass={fieldClass}
                labelClass={labelClass}
                onChange={change}
                onEndsChange={(value) => {
                  setEndsInput(value);
                  change({ endsAt: parseLocalOnce(value) || null });
                }}
                onTouch={touch}
              />
            </fieldset>
          </div>
          <ScheduledEditorFooter
            enabled={state.enabled}
            saving={saving}
            pending={previewPending}
            editing={!!task}
            preview={preview}
            invalid={invalid}
            upcoming={upcoming}
            error={error}
            onEnabledChange={(enabled) => change({ enabled })}
            onClose={close}
          />
        </form>
      </ScheduledDialog>
      {discard && (
        <ScheduledConfirmDialog
          kind="discard"
          busy={saving}
          onCancel={() => {
            setDiscard(false);
            if (leaveRequestId) onLeaveDecision?.(leaveRequestId, false);
          }}
          onConfirm={() => {
            if (leaveRequestId) onLeaveDecision?.(leaveRequestId, true);
            else onClose();
          }}
        />
      )}
    </>
  );
}
