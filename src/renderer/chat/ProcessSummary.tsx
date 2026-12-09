import { Disclosure } from "@heroui/react";
import type { Ref, ReactNode } from "react";
import { CubeIcon } from "../ui/CubeIcon";

/** Shared disclosure chrome. Runtime state and process contents belong to callers. */
export function ProcessSummary({
  work = false,
  titleRef,
  open,
  detailsId,
  toggle,
  active,
  label,
  children,
  trailing,
}: {
  work?: boolean;
  titleRef: Ref<HTMLElement>;
  open: boolean;
  detailsId: string;
  toggle(): void;
  active: boolean;
  label: ReactNode;
  children?: ReactNode;
  trailing?: ReactNode;
}) {
  // A 14px square reaches 20px mid-rotation; reserve its trailing 3px.
  const caret = (
    <CubeIcon
      name="chevron-right"
      size={14}
      className={`conversation-process-caret mr-[3px] shrink-0 text-muted transition-transform duration-150 ${open ? "rotate-90" : ""}`}
    />
  );
  const Trigger = work ? Disclosure.Trigger : "summary";
  return (
    <Trigger
      ref={titleRef as Ref<HTMLButtonElement>}
      className="process-summary-row work-disclosure-trigger flex min-h-[26px] w-full min-w-0 cursor-pointer list-none items-center gap-[5px] rounded py-0.5 text-left text-[13px] font-medium text-muted outline-none select-none [&::-webkit-details-marker]:hidden [&::marker]:hidden"
      aria-controls={open ? detailsId : undefined}
      aria-expanded={open}
      onClick={work ? undefined : (event) => {
        event.preventDefault();
        toggle();
      }}
    >
      <span
        className={`min-w-0 truncate ${active ? "work-current-action" : ""}`}
        title={typeof label === "string" ? label : undefined}
      >
        {label}
      </span>
      {children}
      {trailing && (
        <span className="process-summary-trailing flex min-w-0 max-w-full items-center empty:hidden">
          {trailing}
        </span>
      )}
      {caret}
    </Trigger>
  );
}
