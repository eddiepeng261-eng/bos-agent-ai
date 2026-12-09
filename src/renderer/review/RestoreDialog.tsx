import { useTranslation } from "react-i18next";
import { AlertDialog } from "@heroui/react";
import { btn, btnDanger } from "../ui";

export type RestoreTarget = ({ scope: "all" } | { scope: "file"; path: string }) & { runId: string };

/** 还原确认对话框：仅当前轮目标可确认，陈旧目标（stale 或 runId 不匹配）禁用。 */
export function RestoreDialog({
  restore,
  onClose,
  onConfirm,
  restoring,
  stale,
  expectedRunId,
}: {
  restore: RestoreTarget | null;
  onClose: () => void;
  onConfirm: () => void;
  restoring: boolean;
  stale: boolean;
  expectedRunId: string | null | undefined;
}) {
  const { t } = useTranslation();
  return (
    <AlertDialog.Root
      isOpen={restore !== null}
      onOpenChange={(open) => {
        if (!open && !restoring) onClose();
      }}
    >
      <AlertDialog.Backdrop>
        <AlertDialog.Container size="md">
          <AlertDialog.Dialog>
            <AlertDialog.Header>
              <AlertDialog.Icon status="danger" />
              <AlertDialog.Heading>{t("reviewCopy.restoreTitle")}</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              {t("reviewCopy.restoreDescription", { file: restore?.scope === "file" ? ` (${restore.path})` : "" })}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <button
                type="button"
                className={`${btn} px-3 py-1.5 text-[12px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
                disabled={restoring}
                onClick={onClose}
              >
                {t("reviewCopy.cancel")}
              </button>
              <button
                type="button"
                className={`${btnDanger} px-3 py-1.5 text-[12px] enabled:cursor-pointer disabled:cursor-not-allowed!`}
                disabled={restoring || stale || restore?.runId !== expectedRunId}
                onClick={onConfirm}
              >
                {restoring ? t("reviewCopy.restoring") : t("reviewCopy.restore")}
              </button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </AlertDialog.Root>
  );
}
