import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CubeIcon } from "../ui/CubeIcon";
import { useTranslation } from "react-i18next";
import { btnIcon } from "../ui";
export function ScheduledDialog({
  title,
  onClose,
  children,
  testId,
  layer = 50,
  placement = "center",
  size = "default",
  headerActions,
}: {
  title: string;
  headerActions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  testId: string;
  layer?: number;
  placement?: "center" | "drawer";
  size?: "default" | "editor" | "confirm";
}) {
  const { t } = useTranslation();
  const id = useId(),
    body = useRef<HTMLDivElement>(null),
    close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      [
        ...body.current!.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]',
        ),
      ].filter((element) => element.getClientRects().length > 0);
    (
      body.current?.querySelector<HTMLElement>("[data-autofocus]") ??
      focusable()[0]
    )?.focus();
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        document
          .querySelectorAll(".scheduled-dialog")
          .item(document.querySelectorAll(".scheduled-dialog").length - 1) !==
          body.current ||
        document.querySelector("[data-scheduled-picker]")
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        close.current();
      }
      if (
        placement === "drawer" ||
        event.key !== "Tab" ||
        !body.current?.contains(document.activeElement)
      )
        return;
      const list = focusable(),
        first = list[0],
        last = list.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return createPortal(
    <div
      className={`fixed inset-0 flex ${placement === "drawer" ? "pointer-events-none items-stretch justify-end bg-transparent" : "cube-modal-backdrop items-center justify-center p-5"}`}
      style={{ zIndex: layer }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close.current();
      }}
      data-testid={`${testId}-backdrop`}
    >
      <div
        ref={body}
        role="dialog"
        aria-modal={placement !== "drawer"}
        aria-labelledby={id}
        data-testid={testId}
        className={`scheduled-dialog ${size === "editor" ? "scheduled-editor-dialog" : ""} ${placement === "drawer" ? "scheduled-details-dialog" : ""} flex flex-col overflow-y-auto text-foreground shadow-xl ${placement === "drawer" ? "pointer-events-auto h-full max-h-full w-[359px] max-w-full rounded-none border-l border-ui-divider bg-subtle p-0" : size === "editor" ? "max-h-[calc(100vh-40px)] w-full max-w-[640px] rounded-[24px] bg-overlay p-6" : size === "confirm" ? "max-h-[calc(100vh-40px)] w-full max-w-[442px] rounded-[16px] bg-overlay p-6" : "max-h-[90vh] w-full max-w-[560px] rounded-[16px] bg-overlay p-6"}`}
      >
        <header
          className={`scheduled-dialog-header relative flex shrink-0 items-center justify-between ${placement === "drawer" ? "h-[41px] w-full border-b border-ui-divider px-6" : `h-[22px] ${size === "editor" ? "mb-6" : "mb-4"}`}`}
        >
          <h2
            id={id}
            className={
              placement === "drawer" ? "sr-only" : "scheduled-dialog-title"
            }
          >
            {title}
          </h2>
          {headerActions}
          <button
            type="button"
            className={`${btnIcon} no-drag ${placement === "drawer" ? "h-4 w-4 border-0 bg-transparent p-0" : "absolute -right-1 top-[-5px] h-8 w-8 border-0 bg-transparent p-0"} text-ui-copy enabled:cursor-pointer disabled:cursor-not-allowed!`}
            aria-label={t("scheduled.close")}
            onClick={() => close.current()}
          >
            <CubeIcon name="xmark" size={20} />
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}
