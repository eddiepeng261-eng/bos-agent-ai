import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Native modal semantics keep keyboard focus inside and restore it on close.
export function FileDialog({
  children,
  label,
  onDismiss,
}: {
  children: ReactNode;
  label: string;
  onDismiss: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      className="fw-modal"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}
