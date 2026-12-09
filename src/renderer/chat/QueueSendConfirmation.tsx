import { useTranslation } from "react-i18next";
import { AlertDialog } from "@heroui/react";
import { btn, btnPrimary } from "../ui";

export function QueueSendConfirmation({ open, onCancel, onConfirm }: {
  open: boolean;
  onCancel: () => void;
  onConfirm: (choice: "clear" | "keep") => void;
}) {
  const { t } = useTranslation();
  return (
      <AlertDialog.Root
        isOpen={open}
        onOpenChange={(open) => {
          if (!open) onCancel();
        }}
      >
        <AlertDialog.Backdrop isKeyboardDismissDisabled={false}>
          <AlertDialog.Container
            className="permission-confirm-container"
            size="md"
          >
            <AlertDialog.Dialog className="permission-confirm-dialog">
              <AlertDialog.Header className="permission-confirm-header">
                <AlertDialog.Heading className="permission-confirm-heading">
                  {t("chat.queueSendTitle")}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body className="permission-confirm-body">
                {t("chat.queueSendMessage")}
              </AlertDialog.Body>
              <AlertDialog.Footer className="permission-confirm-footer">
                <button type="button" className={btn} onClick={onCancel}>
                  {t("chat.composer.permissionCancel")}
                </button>
                <button
                  type="button"
                  className={btn}
                  onClick={() => onConfirm("clear")}
                >
                  {t("chat.queueSendClear")}
                </button>
                <button
                  type="button"
                  className={btnPrimary}
                  onClick={() => onConfirm("keep")}
                >
                  {t("chat.queueSendKeep")}
                </button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog.Root>
  );
}
