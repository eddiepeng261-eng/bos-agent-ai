import { Modal } from "@heroui/react";
import { CubeIcon } from "../ui/CubeIcon";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import type { GeneratedImageSaveResult } from "../../shared/generated-image";

/** Shared large-image dialog used by images in both sides of a conversation. */
export function ChatImagePreview({
  src,
  alt,
  isOpen,
  onClose,
  onSave,
}: {
  src: string | null;
  alt: string;
  isOpen: boolean;
  onClose(): void;
  onSave?: () => Promise<GeneratedImageSaveResult>;
}) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  return (
    <Modal.Root isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Modal.Backdrop isDismissable>
        <Modal.Container
          size="lg"
          className="attachment-preview-container chat-image-preview-container"
        >
          <Modal.Dialog
            className="attachment-preview-dialog chat-image-preview-dialog"
            aria-label={alt || t("message.imagePreview")}
          >
            <Modal.Header className="attachment-preview-header">
              <Modal.Heading className="sr-only">
                {alt || t("message.imagePreview")}
              </Modal.Heading>
              {onSave ? (
                <button
                  type="button"
                  className="attachment-preview-close"
                  aria-label={t("message.generatedImageSave")}
                  disabled={saving}
                  onClick={() => {
                    if (saving) return;
                    setSaving(true);
                    setSaveFailed(false);
                    void onSave()
                      .catch(() => setSaveFailed(true))
                      .finally(() => setSaving(false));
                  }}
                >
                  <CubeIcon name="save" size={16} aria-hidden="true" />
                </button>
              ) : null}
              <Modal.CloseTrigger
                className="attachment-preview-close ml-auto"
                aria-label={t("message.imagePreviewClose")}
              >
                <CubeIcon name="xmark" size={17} aria-hidden="true" />
              </Modal.CloseTrigger>
            </Modal.Header>
            <Modal.Body className="attachment-preview-body chat-image-preview-body">
              {saveFailed ? (
                <p className="sr-only" role="alert">
                  {t("message.generatedImageSaveFailed")}
                </p>
              ) : null}
              {src ? (
                <img
                  src={src}
                  alt={alt}
                  className="attachment-preview-image chat-image-preview-image"
                />
              ) : null}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}
