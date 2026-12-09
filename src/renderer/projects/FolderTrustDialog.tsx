import { Modal } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { FolderTrustConfirmation } from "../../shared/folder-trust";
import "./FolderTrustDialog.css";

export function FolderTrustDialog({ candidate, busy, error, onRespond }: {
  candidate: FolderTrustConfirmation | null;
  busy: boolean;
  error: string;
  onRespond(allow: boolean): Promise<void>;
}) {
  const { t } = useTranslation();
  if (!candidate) return null;
  return (
    <Modal.Root isOpen onOpenChange={open => { if (!open && !busy) void onRespond(false); }}>
      <Modal.Backdrop className="folder-trust-backdrop" isDismissable={!busy}>
        <Modal.Container size="lg">
          <Modal.Dialog className="folder-trust-dialog" data-testid="folder-trust-dialog">
            <Modal.Header className="folder-trust-header">
              <Modal.Heading className="folder-trust-title">{t("folderTrust.title")}</Modal.Heading>
              <button type="button" className="folder-trust-close" disabled={busy} aria-label={t("folderTrust.cancel")} onClick={() => void onRespond(false)}>×</button>
            </Modal.Header>
            <Modal.Body className="folder-trust-body">
              <p className="folder-trust-path">{candidate.path}</p>
              <p>{t("folderTrust.description")}</p>
              <p className="folder-trust-system">{t("folderTrust.system")}</p>
              {error && <p className="folder-trust-error" role="alert">{error}</p>}
            </Modal.Body>
            <Modal.Footer className="folder-trust-actions">
              <button type="button" className="folder-trust-accept" disabled={busy} onClick={() => void onRespond(true)}>{t(busy ? "folderTrust.saving" : "folderTrust.accept")}</button>
              <button type="button" className="folder-trust-cancel" disabled={busy} onClick={() => void onRespond(false)}>{t("folderTrust.cancel")}</button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}
