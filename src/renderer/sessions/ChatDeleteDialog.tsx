import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceCommand } from "../../shared/workspace";
import { SettingsConfirmDialog } from "../settings/components/SettingsPrimitives";

export type ChatDeleteTarget = {
  kind: "group" | "chat" | "sdk" | "work" | "sdkWork";
  id: string;
  name: string;
};

export function ChatDeleteDialog({
  target,
  execute,
  onClose,
}: {
  target: ChatDeleteTarget;
  execute: (command: WorkspaceCommand) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const confirm = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      const command: WorkspaceCommand =
        target.kind === "group"
          ? { action: "deleteChatGroup", groupId: target.id }
          : target.kind === "work"
            ? { action: "deleteWork", sessionId: target.id }
            : target.kind === "sdkWork"
              ? { action: "deleteSdkWork", feedId: target.id }
              : target.kind === "sdk"
                ? { action: "deleteSdkChat", feedId: target.id }
                : { action: "deleteChat", sessionId: target.id };
      if (!(await execute(command))) throw new Error(t("app.operationFailed"));
      onClose();
    } catch {
      setError(t("app.operationFailed"));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };
  return (
    <SettingsConfirmDialog
      open
      title={t(
        target.kind === "group"
          ? "chatMode.deleteGroupTitle"
          : "archived.deleteTitle",
      )}
      cancelLabel={t("chatMode.cancel")}
      confirmLabel={t("chatMode.delete")}
      pending={pending}
      error={error}
      dangerous
      onCancel={onClose}
      onConfirm={() => void confirm()}
      testId="chat-delete-confirm"
      confirmTestId="chat-delete-confirm-submit"
    >
      <p>
        {t(
          target.kind === "group"
            ? "chatMode.deleteGroupBody"
            : "chatMode.deleteSdkBody",
          { name: target.name },
        )}
      </p>
    </SettingsConfirmDialog>
  );
}
