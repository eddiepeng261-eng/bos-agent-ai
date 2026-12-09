import { useEffect, useState, type ReactNode } from "react";
import { Modal } from "@heroui/react";
import { CubeIcon } from "../../ui/CubeIcon";
import "./ConnectionDialog.css";

/** Cube configuration variant; HeroUI owns focus containment and dismissal. */
export function ConnectionDialog({
  title,
  closeLabel,
  onClose,
  pending = false,
  subdialog = false,
  wide = false,
  children,
  footer,
  testId,
}: {
  title: string;
  closeLabel: string;
  onClose(): void;
  pending?: boolean;
  subdialog?: boolean;
  wide?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  testId: string;
}) {
  const [returnFocus] = useState(
    () => document.activeElement as HTMLElement | null,
  );
  useEffect(
    () => () => {
      requestAnimationFrame(() => {
        if (
          returnFocus?.isConnected &&
          !document.querySelector('[role="dialog"]')
        )
          returnFocus.focus();
      });
    },
    [returnFocus],
  );
  return (
    <Modal.Root
      isOpen
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <Modal.Backdrop
        isDismissable={!pending}
        isKeyboardDismissDisabled={pending}
      >
        <Modal.Container size={wide ? "lg" : "md"}>
          <Modal.Dialog
            className={`connection-config-dialog${wide ? " connection-config-dialog-wide" : ""}`}
            data-testid={testId}
            data-subdialog-open={subdialog || undefined}
          >
            <Modal.Header>
              <Modal.Heading>{title}</Modal.Heading>
            </Modal.Header>
            <button
              type="button"
              className="connection-config-close"
              aria-label={closeLabel}
              disabled={pending}
              onClick={onClose}
            >
              <CubeIcon name="xmark" size={32} />
            </button>
            <Modal.Body className="connection-config-body">
              {children}
            </Modal.Body>
            {footer && (
              <Modal.Footer className="connection-config-footer">
                {footer}
              </Modal.Footer>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}
