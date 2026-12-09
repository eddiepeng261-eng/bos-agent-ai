import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { SIDEBAR_COMPACT_QUERY as query } from "./sidebar-policy";
const subscribe = (notify: () => void) => {
  const media = window.matchMedia(query);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};
const isCompact = () => window.matchMedia(query).matches;
const serverCompact = () => false;
const overlaySelector =
  'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"][aria-expanded="true"]';

/** Keep the existing navigation mounted when its rail becomes a modal drawer. */
export function SidebarDrawerLayer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const compact = useSyncExternalStore(subscribe, isCompact, serverCompact);
  useLayoutEffect(() => {
    if (!open || !compact) return;
    const root = anchor.current?.parentElement;
    const rail = root?.querySelector<HTMLElement>(".workspace-sidebar-rail");
    if (!root || !rail) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const backgrounds = Array.from(root.children).filter(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && node !== rail && node !== anchor.current &&
        !node.classList.contains("workspace-sidebar-scrim"),
    );
    const inertStates = backgrounds.map((node) => [node, node.inert] as const);
    backgrounds.forEach((node) => {
      node.inert = true;
    });
    rail.setAttribute("role", "dialog");
    rail.setAttribute("aria-modal", "true");
    rail.setAttribute("aria-label", "BosAgent");
    const focusable = (scope: HTMLElement) => Array.from(
      scope.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]',
      ),
    ).filter((node) => node.getClientRects().length > 0 && !node.closest("[inert]"));
    const frame = requestAnimationFrame(() => focusable(rail)[0]?.focus());
    const onKey = (event: KeyboardEvent) => {
      const childOverlays = Array.from(document.querySelectorAll<HTMLElement>(overlaySelector))
        .filter((node) => node !== rail && node.getClientRects().length > 0);
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        // Existing portalled dialogs, menus and pickers own their Escape.
        if (childOverlays.length) return;
        event.preventDefault();
        close.current();
      } else if (event.key === "Tab") {
        // HeroUI dialogs and pickers manage focus. The existing row menu is
        // a plain portal, so keep its Tab sequence in the visible menu.
        if (childOverlays.some((node) => node.getAttribute("role") !== "menu")) return;
        const scope = childOverlays.at(-1) ?? rail;
        const elements = focusable(scope);
        const first = elements[0];
        const last = elements.at(-1);
        if (!first || !last) return;
        if (!scope.contains(document.activeElement) ||
            (event.shiftKey && document.activeElement === first) ||
            (!event.shiftKey && document.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKey);
      inertStates.forEach(([node, value]) => {
        node.inert = value;
      });
      rail.removeAttribute("role");
      rail.removeAttribute("aria-modal");
      rail.removeAttribute("aria-label");
      requestAnimationFrame(() => {
        if (previousFocus?.isConnected && previousFocus !== document.body &&
            !rail.contains(previousFocus) && !previousFocus.closest("[inert]")) previousFocus.focus();
        else root.querySelector<HTMLButtonElement>('[data-testid="sidebar-open"]')?.focus();
      });
    };
  }, [open, compact]);
  return (
    <>
      <span ref={anchor} hidden />
      {open && compact && (
        <button
          type="button"
          tabIndex={-1}
          className="workspace-sidebar-scrim"
          aria-label={t("app.collapseSidebar")}
          onClick={onClose}
        />
      )}
    </>
  );
}
