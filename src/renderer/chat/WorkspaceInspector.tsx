import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PanelResizer } from "../layout/PanelResizer";

// Leave room for a compact composer while the inspector is expanded.
const minimumConversationWidth = 260;
const separatorWidth = 6;
const overlaySelector =
  'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"][aria-expanded="true"]';

const focusable = (scope: HTMLElement) =>
  Array.from(
    scope.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"], [contenteditable="true"]',
    ),
  ).filter(
    (node) => node.getClientRects().length > 0 && !node.closest("[inert]"),
  );

/** Layout and focus only: TaskDetails retains its own tabs and resource owners. */
export function WorkspaceInspector({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: (width: number) => ReactNode;
}) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const isOpen = useRef(open);
  isOpen.current = open;
  const [availableWidth, setAvailableWidth] = useState(0);
  // null = 用户还没拖过，面板与会话栏平分可用宽度；拖动后记录用户选择的宽度。
  const [preferredWidth, setPreferredWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const layout = anchor.current?.parentElement;
    if (!layout) return;
    const measure = () =>
      setAvailableWidth(layout.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    return () => observer.disconnect();
  }, []);
  const overlay =
    availableWidth < minimumConversationWidth + 280 + separatorWidth;
  const maxWidth = Math.max(
    280,
    availableWidth - minimumConversationWidth - separatorWidth,
  );
  // 默认与会话栏平分左侧目录栏之外的宽度：各占一半，分隔条占去 6px。
  const defaultWidth = Math.min(
    maxWidth,
    Math.max(280, Math.floor((availableWidth - separatorWidth) / 2)),
  );
  const preferred = preferredWidth ?? defaultWidth;
  const width = overlay
    ? Math.min(preferred, Math.max(0, availableWidth - 24))
    : Math.min(preferred, maxWidth);

  useLayoutEffect(() => {
    const surface = panel.current;
    if (!open || !overlay || !surface) return;
    const layout = anchor.current?.parentElement;
    const previousFocus = document.activeElement as HTMLElement | null;
    // Inert ancestor siblings too, so the navigation cannot escape a modal
    // inspector. Existing and later portal dialogs remain independent overlays.
    const backgrounds: Array<readonly [HTMLElement, boolean]> = [];
    let branch: HTMLElement = surface;
    while (branch.parentElement && branch.parentElement !== document.body) {
      for (const node of Array.from(branch.parentElement.children)) {
        if (
          !(node instanceof HTMLElement) ||
          node === branch ||
          node === anchor.current ||
          node.classList.contains("workspace-inspector-scrim")
        )
          continue;
        backgrounds.push([node, node.inert]);
        node.inert = true;
      }
      branch = branch.parentElement;
    }
    const visibleChildOverlays = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(overlaySelector),
      ).filter(
        (node) =>
          node !== surface &&
          node.getClientRects().length > 0 &&
          !node.closest("[inert]"),
      );
    const frame = requestAnimationFrame(() => {
      if (
        visibleChildOverlays().some((node) =>
          node.contains(document.activeElement),
        )
      )
        return;
      if (!surface.contains(document.activeElement))
        (focusable(surface)[0] ?? surface).focus();
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const childOverlays = visibleChildOverlays();
      if (event.key === "Escape") {
        if (childOverlays.length) return;
        event.preventDefault();
        close.current();
      } else if (event.key === "Tab") {
        if (childOverlays.some((node) => node.getAttribute("role") !== "menu"))
          return;
        const scope = childOverlays.at(-1) ?? surface;
        const elements = focusable(scope);
        const first = elements[0] ?? surface;
        const last = elements.at(-1) ?? surface;
        if (
          !scope.contains(document.activeElement) ||
          (event.shiftKey && document.activeElement === first) ||
          (!event.shiftKey && document.activeElement === last)
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKey);
      backgrounds.forEach(([node, value]) => {
        node.inert = value;
      });
      requestAnimationFrame(() => {
        // A resize to a docked inspector must not move focus or remount content.
        if (isOpen.current) return;
        if (
          previousFocus?.isConnected &&
          previousFocus !== document.body &&
          !surface.contains(previousFocus) &&
          !previousFocus.closest("[inert]")
        )
          previousFocus.focus();
        else
          layout
            ?.querySelector<HTMLElement>('[data-testid="tree-toggle"]')
            ?.focus();
      });
    };
  }, [open, overlay]);

  useLayoutEffect(() => {
    window.dispatchEvent(new Event("bosagent:workspace-layout-settled"));
  }, [open, overlay, width]);

  return (
    <>
      <span ref={anchor} hidden />
      {open && overlay && (
        <button
          type="button"
          tabIndex={-1}
          className="workspace-inspector-scrim"
          aria-label={t("task.closeDetailsAria")}
          onClick={onClose}
        />
      )}
      {open && (
        <div
          ref={panel}
          className={`workspace-inspector ${overlay ? "is-overlay" : "is-docked"}`}
          data-testid="workspace-inspector"
          role={overlay ? "dialog" : "complementary"}
          aria-modal={overlay || undefined}
          aria-label={t("task.rightPanelAria")}
          tabIndex={-1}
          style={{ width: width + (overlay ? 0 : separatorWidth) }}
        >
          {!overlay && (
            <PanelResizer
              label={t("task.resizeDetails")}
              width={width}
              min={280}
              max={maxWidth}
              invert
              onResize={setPreferredWidth}
              testId="tree-resizer"
              className="panel-edge-resizer"
            />
          )}
          <div className="workspace-inspector-content">{children(width)}</div>
        </div>
      )}
    </>
  );
}
