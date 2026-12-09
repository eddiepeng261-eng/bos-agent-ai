import { useRef, useState, type KeyboardEvent } from "react";
import { Check } from "lucide-react";
import { CubeIcon } from "../ui/CubeIcon";
import { useTranslation } from "react-i18next";
import {
  UI_REQUEST_NEXT_QUESTION_VALUE,
  type UiRequestView as UiRequest,
} from "../../shared/agent";

const OTHER_OPTION = "Other (type your own)";

/** A select and its following Other editor share presentation, never authority. */
export function InlineChoice({
  request,
  context,
  initialValue,
  respond,
  heading,
  onPrevious,
}: {
  request: UiRequest;
  heading?: string;
  context?: UiRequest;
  initialValue?: string;
  respond: (value: string | boolean | null) => void;
  onPrevious?: () => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(
    initialValue ??
      ((context ?? request).choices?.some(
        (choice) => choice.labelKey === "computerUse.allowPersist",
      )
        ? "allow_persist"
        : ""),
  );
  const [customText, setCustomText] = useState(request.prefill ?? "");
  const composing = useRef(false);
  const source = context ?? request;
  const choices = source.choices?.length
    ? source.choices
    : source.options.map((option) => ({ id: option, label: option }));
  const options = choices.filter(
    (choice) => choice.id !== UI_REQUEST_NEXT_QUESTION_VALUE,
  );
  const multi = source.selectionMarker === "checkbox";
  const editor = request.kind === "editor";
  const isOther = (choice: (typeof options)[number]) =>
    choice.id === OTHER_OPTION ||
    (!source.questions && choice.label === OTHER_OPTION);
  const other = options.find(isOther);
  const showInput = editor || value === other?.id;
  const websiteApproval = choices.some(
    (choice) =>
      "labelKey" in choice && choice.labelKey === "computerUse.allowPersist",
  );
  const form = source.questions?.[source.askIndex ?? 0]?.form;
  const optional = form?.required === false;
  const immediate = !multi && !websiteApproval && !optional;
  const showSubmit = editor || !immediate;
  const hasSelected = (request.checkedIndices?.length ?? 0) > 0;
  const canFinishMulti =
    (hasSelected || optional) &&
    (request.canGoForward ||
      source.options.includes(UI_REQUEST_NEXT_QUESTION_VALUE));
  const valid = editor
    ? optional || Boolean(customText.trim())
    : multi
      ? canFinishMulti
      : optional || Boolean(value && value !== other?.id);
  const select = (id: string) => {
    setValue(id);
    if (editor) {
      if (id !== other?.id) respond(null);
    } else if (!websiteApproval || id === other?.id) respond(id);
  };
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      multi ||
      !["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)
    )
      return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        'button[role="radio"]:not(:disabled)',
      ),
    );
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0 || !buttons.length) return;
    event.preventDefault();
    const next =
      buttons[
        (index +
          (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) +
          buttons.length) %
          buttons.length
      ];
    next.focus();
    if (websiteApproval) next.click();
  };
  return (
    <div
      className="question-choice"
      data-testid="inline-choice"
      data-question-kind={websiteApproval ? "website" : "clarification"}
    >
      <div className="question-choice-body">
        <div className="question-choice-header">
          <p className="question-choice-heading">
            {heading && !websiteApproval
              ? heading
              : t(
                  websiteApproval
                    ? "computerUse.websitePermissionSource"
                    : "uiRequest.question",
                )}
          </p>
          <p className="question-choice-title">
            {source.i18n?.title
              ? t(source.i18n.title.key, source.i18n.title.params)
              : source.title}
          </p>
          {source.message && (
            <p className="question-choice-description">
              {source.i18n?.message
                ? t(source.i18n.message.key, source.i18n.message.params)
                : source.message}
            </p>
          )}
          {websiteApproval && (
            <p
              className="question-choice-description"
              data-testid="website-approval-scope"
            >
              {t("computerUse.approvalScope")}{" "}
              {t("computerUse.websitePermissionBoundary")}
            </p>
          )}
          {request.workerContext && (
            <p className="question-choice-description">
              {t("uiRequest.fromWorker", {
                worker: request.workerContext.workerId ?? t("workers.unknown"),
                title: request.workerContext.title,
              })}
            </p>
          )}
        </div>
        {options.length > 0 && (
          <div
            className="question-choice-options"
            role={multi ? "group" : "radiogroup"}
            aria-label={source.title}
            onKeyDown={navigate}
          >
            {options.map((choice, index) => {
              const checked = editor
                ? isOther(choice) ||
                  (multi && source.checkedIndices?.includes(index))
                : multi
                  ? request.checkedIndices?.includes(index)
                  : value === choice.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  role={multi ? "checkbox" : "radio"}
                  aria-checked={Boolean(checked)}
                  className="question-choice-option"
                  data-choice-id={choice.id}
                  onClick={() => select(choice.id)}
                >
                  {multi ? (
                    <span
                      className="question-choice-checkbox"
                      aria-hidden="true"
                    >
                      {checked && <Check size={10} />}
                    </span>
                  ) : (
                    <span
                      className="question-choice-radio"
                      data-ordinal={index + 1}
                      aria-hidden="true"
                    />
                  )}
                  <span className="question-choice-copy">
                    <span>
                      {isOther(choice)
                        ? t("uiRequest.otherLabel")
                        : "labelKey" in choice && choice.labelKey
                          ? t(choice.labelKey)
                          : choice.label}
                    </span>
                    {"description" in choice && choice.description && (
                      <span className="question-choice-description">
                        {choice.description}
                      </span>
                    )}
                  </span>
                  {!multi && (
                    <CubeIcon
                      name="arrow-right"
                      size={16}
                      className="question-choice-hover-arrow"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
        {showInput && (
          <textarea
            className="question-choice-input"
            rows={1}
            autoFocus
            aria-label={t("uiRequest.otherPlaceholder")}
            placeholder={t("uiRequest.otherPlaceholder")}
            value={customText}
            onChange={(event) => setCustomText(event.target.value)}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onKeyDown={(event) => {
              if (
                !immediate ||
                event.key !== "Enter" ||
                event.shiftKey ||
                composing.current ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              )
                return;
              event.preventDefault();
              if (editor && valid && !event.repeat) respond(customText);
            }}
          />
        )}
      </div>
      {(showSubmit || onPrevious || form) && (
        <div className="question-choice-actions">
          {onPrevious && (
            <button
              type="button"
              className="question-choice-cancel structured-question-back"
              onClick={onPrevious}
            >
              {t("uiRequest.previous")}
            </button>
          )}
          {(form || (editor && !context)) && (
            <button
              type="button"
              className="question-choice-cancel"
              onClick={() => respond(null)}
            >
              {t("uiRequest.cancel")}
            </button>
          )}
          {showSubmit && (
            <button
              type="button"
              className="question-choice-submit"
              data-testid="question-send-answer"
              disabled={!valid}
              onClick={() =>
                respond(
                  editor
                    ? customText
                    : multi || (optional && !value)
                      ? UI_REQUEST_NEXT_QUESTION_VALUE
                      : value,
                )
              }
            >
              {t(
                websiteApproval ? "uiRequest.confirm" : "uiRequest.sendAnswer",
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
