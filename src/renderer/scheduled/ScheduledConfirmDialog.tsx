import { useTranslation } from "react-i18next";
import { btnDanger } from "../ui";
import { ScheduledDialog } from "./ScheduledDialog";
export function ScheduledConfirmDialog({
  kind,
  taskName,
  busy,
  onConfirm,
  onCancel,
}: {
  kind: "discard" | "delete";
  taskName?: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <ScheduledDialog
      title={t(`scheduled.${kind}Title`)}
      onClose={() => {
        if (!busy) onCancel();
      }}
      testId="scheduled-confirm"
      layer={60}
      size="confirm"
    >
      <p className={`mb-4 ${kind === "delete" ? "min-h-20" : "min-h-10"} whitespace-normal break-words text-[14px] leading-5 text-ui-body`}>
        {t(`scheduled.${kind}Description`, { name: taskName })}
      </p>
      <footer className="flex min-h-10 shrink-0 flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          className="h-[30px] min-w-[96px] shrink-0 whitespace-nowrap rounded-[8px] border-0 bg-transparent px-3 py-0 text-[14px] text-ui-body enabled:cursor-pointer disabled:cursor-not-allowed!"
          disabled={busy}
          onClick={onCancel}
        >
          {t(
            kind === "discard"
              ? "scheduled.continueEditing"
              : "scheduled.cancel",
          )}
        </button>
        <button
          type="button"
          data-testid="scheduled-confirm-accept"
          className={`${btnDanger} h-[30px] min-w-[128px] shrink-0 whitespace-nowrap rounded-[8px] border-0 bg-[light-dark(#e5484d,var(--status-danger-bg))] px-3 py-0 text-[14px] font-medium text-white dark:text-status-danger hover:bg-[light-dark(#d63c42,var(--status-danger-bg))] enabled:cursor-pointer disabled:cursor-not-allowed!`}
          disabled={busy}
          onClick={onConfirm}
        >
          {t(kind === "discard" ? "scheduled.discard" : "scheduled.delete")}
        </button>
      </footer>
    </ScheduledDialog>
  );
}
