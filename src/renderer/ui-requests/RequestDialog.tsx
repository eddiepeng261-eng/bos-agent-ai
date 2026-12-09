import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { btn, fieldInput } from "../ui";
import type { UiRequestView } from "../../shared/agent";

const fieldLabel =
  "my-4 grid gap-1.5 text-[13px] font-semibold text-foreground";
export function RequestDialog({
  request,
  remaining = 0,
  source,
  respond,
}: {
  request: UiRequestView;
  remaining?: number;
  source?: string | null;
  respond: (value: string | boolean | null) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(request.prefill);
  const isWebsiteApproval = request.kind === "select" &&
    request.choices?.some((choice) => choice.labelKey === "computerUse.allowPersist");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="m-auto max-h-[85vh] w-[min(560px,90vw)] overflow-auto rounded-2xl border border-border bg-overlay p-[26px] text-overlay-foreground shadow-overlay backdrop:bg-backdrop backdrop:backdrop-blur-[2px]"
      aria-labelledby="request-title"
      onCancel={(event) => {
        event.preventDefault();
        respond(null);
      }}
    >
      <h2 id="request-title" className="m-0 text-lg font-bold text-foreground">
        {request.i18n?.title
          ? t(request.i18n.title.key, request.i18n.title.params)
          : request.title}
      </h2>
      {source && (
        <p className="mt-2 mb-0 text-[12.5px] font-medium text-muted">
          {t("uiRequest.fromSession", { source })}
        </p>
      )}
      {request.workerContext && (
        <p className="mt-2 mb-0 text-[12.5px] font-medium text-muted">
          {t("uiRequest.fromWorker", {
            worker: request.workerContext.workerId ?? t("workers.unknown"),
            title: request.workerContext.title,
          })}
        </p>
      )}
      <p className="mt-4 mb-0 text-[13.5px] leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted">
        {request.i18n?.message
          ? t(request.i18n.message.key, request.i18n.message.params)
          : request.message}
      </p>
      {isWebsiteApproval && (
        <p className="mt-3 mb-0 text-[12.5px] leading-relaxed text-muted">
          {t("computerUse.approvalScope")}
        </p>
      )}
      {remaining > 0 && (
        <p className="mt-4 mb-0 text-[13.5px] text-muted">
          {t("uiRequest.remaining", { count: remaining })}
        </p>
      )}
      {(request.kind === "input" || request.kind === "secret") && (
        <label className={fieldLabel}>
          {request.kind === "secret" ? t("uiRequest.secretLabel") : t("uiRequest.inputLabel")}
          <input
            className={fieldInput}
            autoFocus
            type={request.kind === "secret" ? "password" : "text"}
            autoComplete={request.kind === "secret" ? "new-password" : "off"}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
      )}
      {(request.kind === "editor" || request.kind === "manual_code") && (
        <label className={fieldLabel}>
          {request.kind === "manual_code" ? t("uiRequest.manualCodeLabel") : t("uiRequest.editorLabel")}
          <textarea
            className={`${fieldInput} min-h-[200px]`}
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
      )}
      <div className="mt-3 flex justify-end gap-2">
        {request.kind === "confirm" ? (
          <>
            <button className={`${(btn) || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`} onClick={() => respond(false)}>
              {t("uiRequest.deny")}
            </button>
            <button className={`${(btn) || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`} onClick={() => respond(true)}>
              {t("uiRequest.allow")}
            </button>
          </>
        ) : (
          <>
            <button className={`${(btn) || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`} onClick={() => respond(null)}>
              {t("uiRequest.cancel")}
            </button>
            <button className={`${(btn) || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`} onClick={() => respond(value)}>
              {t("uiRequest.confirm")}
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}
