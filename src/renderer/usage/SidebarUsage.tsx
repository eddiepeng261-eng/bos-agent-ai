import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
} from "@floating-ui/dom";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { ChartNoAxesCombined } from "lucide-react";
import type { AuthStateStore } from "../ai-connections/model";
import { accountQuotaQuery, quotaResource } from "./account-quota-query";
import { AccountQuotaView } from "./AccountQuotaView";

export function SidebarUsage({
  authStore,
  onOpen,
}: {
  authStore: AuthStateStore;
  onOpen: () => void;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: "accountQuota" });
  const resource = useStore(authStore, quotaResource);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = useId();
  const query = useQuery({ ...accountQuotaQuery(resource), enabled: open });
  const warning = query.data?.accounts.some((a) =>
    a.limits.some(
      (l) =>
        l.status === "exhausted" ||
        l.status === "warning" ||
        (l.usedPercent ?? 0) >= 80,
    ),
  );
  function clearTimer() {
    clearTimeout(timer.current);
  }
  function show(delay = 0) {
    clearTimer();
    if (delay) timer.current = setTimeout(() => setOpen(true), delay);
    else setOpen(true);
  }
  function hide(delay = 180) {
    clearTimer();
    if (delay)
      timer.current = setTimeout(() => {
        if (
          !trigger.current?.contains(document.activeElement) &&
          !panel.current?.contains(document.activeElement)
        )
          setOpen(false);
      }, delay);
    else setOpen(false);
  }
  function navigate() {
    hide(0);
    onOpen();
  }
  function blur(event: React.FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (!trigger.current?.contains(next) && !panel.current?.contains(next))
      hide();
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open || !trigger.current || !panel.current) return;
    const anchor = trigger.current,
      floating = panel.current;
    let active = true;
    const stop = autoUpdate(anchor, floating, () => {
      void computePosition(anchor, floating, {
        placement: window.innerWidth < 600 ? "top-start" : "right-end",
        strategy: "fixed",
        middleware: [
          offset(8),
          flip(),
          shift({ padding: 12, crossAxis: true }),
        ],
      }).then(({ x, y }) => {
        if (active)
          Object.assign(floating.style, {
            left: `${x}px`,
            top: `${y}px`,
            visibility: "visible",
          });
      });
    });
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        clearTimeout(timer.current);
        // Return keyboard focus before closing so the focus handler cannot reopen it.
        if (floating.contains(document.activeElement)) anchor.focus();
        setOpen(false);
      }
    };
    document.addEventListener("keydown", escape);
    return () => {
      active = false;
      stop();
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <>
      <button
        type="button"
        className="sidebar-usage-trigger enabled:cursor-pointer"
        ref={trigger}
        data-testid="sidebar-usage"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") show(250);
        }}
        onPointerLeave={() => hide()}
        onFocus={() => show()}
        onBlur={blur}
        onClick={() => show()}
        onKeyDown={(event) => {
          if (
            open &&
            !event.shiftKey &&
            (event.key === "Tab" || event.key === "ArrowRight")
          ) {
            const first = panel.current?.querySelector<HTMLButtonElement>(
              "button:not(:disabled)",
            );
            if (first) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <ChartNoAxesCombined size={16} aria-hidden="true" />
        <span>{t("usage")}</span>
        {warning && (
          <span
            className="sidebar-usage-warning"
            role="img"
            aria-label={t("soon")}
          />
        )}
      </button>
      {open &&
        createPortal(
          <div
            id={id}
            ref={panel}
            role="dialog"
            aria-label={t("title")}
            className="sidebar-usage-popover"
            data-testid="sidebar-usage-popover"
            onPointerEnter={clearTimer}
            onPointerLeave={() => hide()}
            onFocus={clearTimer}
            onBlur={blur}
          >
            <AccountQuotaView
              data={query.data}
              busy={query.isFetching}
              failed={query.isError}
              refresh={() => void query.refetch()}
              viewAll={navigate}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
