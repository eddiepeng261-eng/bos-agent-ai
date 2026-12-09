import { useEffect, useRef, useState } from "react";
import { Modal } from "@heroui/react";
import { CubeIcon } from "../ui/CubeIcon";
import { useTranslation } from "react-i18next";

export function RenameSessionDialog({
  title,
  maxLength = 120,
  onSave,
  onClose,
}: {
  title: string;
  maxLength?: number;
  onSave: (name: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const lock = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const save = async () => {
    const trimmed = name.trim();
    if (lock.current || !trimmed || trimmed.length > maxLength) return;
    if (trimmed === title) {
      onClose();
      return;
    }
    lock.current = true;
    setBusy(true);
    setError(false);
    try {
      await onSave(trimmed);
      onClose();
    } catch {
      setError(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal.Root
      isOpen
      onOpenChange={(open) => {
        if (!open && !lock.current) onClose();
      }}
    >
      <Modal.Backdrop isDismissable={!busy} className="z-[300] bg-backdrop">
        <Modal.Container size="lg" className="max-w-[640px]">
          <Modal.Dialog className="w-full max-w-[560px] rounded-[28px] border border-border bg-overlay p-[26px] text-overlay-foreground shadow-overlay">
            <Modal.Header className="mb-[18px] flex flex-row items-start justify-between gap-4 p-0">
              <div>
                <Modal.Heading className="m-0 text-[14px] font-semibold leading-tight tracking-tight text-foreground">
                  {t("sessionList.renameChatTitle")}
                </Modal.Heading>
                <p className="mb-0 mt-2 text-[14px] leading-6 text-muted">
                  {t("sessionList.renameChatHint")}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                aria-label={t("createProject.close")}
                className="grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-md border-0 bg-transparent text-muted hover:text-foreground disabled:cursor-not-allowed"
              >
                <CubeIcon name="xmark" size={20} />
              </button>
            </Modal.Header>
            <Modal.Body className="mx-0 mt-0! p-0">
              <input
                ref={inputRef}
                autoFocus
                aria-label={t("sessionList.renameSessionAria")}
                value={name}
                maxLength={maxLength}
                disabled={busy}
                onFocus={(event) => {
                  const input = event.currentTarget;
                  requestAnimationFrame(() => input.select());
                }}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void save();
                  }
                }}
                className="h-12 w-full min-w-0 rounded-xl border border-border bg-surface px-3.5 text-[14px] text-foreground outline-none focus-visible:border-focus focus-visible:ring-1 focus-visible:ring-focus"
              />
              {error && (
                <p role="alert" className="mb-0 mt-3 text-[14px] text-danger">
                  {t("app.operationFailed")}
                </p>
              )}
            </Modal.Body>
            <Modal.Footer className="mt-4! flex justify-end gap-4 p-0">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="h-[42px] cursor-pointer rounded-[14px] border border-border bg-surface px-[22px] text-[14px] text-foreground hover:bg-default-hover disabled:cursor-not-allowed"
              >
                {t("sessionList.cancel")}
              </button>
              <button
                type="button"
                disabled={
                  busy || !name.trim() || name.trim().length > maxLength
                }
                onClick={() => void save()}
                className="h-[42px] cursor-pointer rounded-[14px] border-0 bg-foreground px-[23px] text-[14px] text-background hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t(busy ? "editProject.saving" : "editProject.save")}
              </button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}
