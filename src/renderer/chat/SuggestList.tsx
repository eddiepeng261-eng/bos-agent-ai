import { autoUpdate, computePosition, flip, hide, offset, shift, size } from "@floating-ui/dom";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useShortcutCopy } from "./shortcut-copy";
import { matchingSlashCommands } from "../../shared/slash";
import type { ShortcutChoice } from "../../shared/composer-shortcuts";
import "./composer-shortcuts.css";

export type Suggestion = {
  id: string;
  label: string;
  hint?: string;
  symbol?: string;
  disabled?: boolean;
  choice?: ShortcutChoice;
};

export function activeSuggestionIndex(items: readonly Suggestion[], index: number): number {
  return items[index] && !items[index].disabled ? index : items.findIndex(item => !item.disabled);
}

export function moveSuggestionIndex(items: readonly Suggestion[], index: number, direction: -1 | 1): number {
  const active = activeSuggestionIndex(items, index);
  if (active < 0) return active;
  for (let step = 1; step < items.length; step++) {
    const next = (active + direction * step + items.length) % items.length;
    if (!items[next]!.disabled) return next;
  }
  return active;
}

export function SuggestList({ anchor, items, active, onPick, onDismiss, testId, title, keyword, kind, status, work = false }: {
  anchor: RefObject<HTMLElement | null>;
  items: readonly Suggestion[];
  active: number;
  onPick: (id: string) => void;
  onDismiss: () => void;
  testId: string;
  title: string;
  status?: string;
  keyword: string;
  kind: "commands" | "mcp" | "references";
  work?: boolean;
}) {
  const copy = useShortcutCopy();
  const resultCount = !items.length && kind === "references" && work
    ? copy.emptyWorkCount : copy.resultCount(items.length);
  const summary = status ?? (keyword ? resultCount : kind === "mcp" ? copy.configuredServices : undefined);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  useLayoutEffect(() => {
    const reference = anchor.current;
    const panel = panelRef.current;
    if (!reference || !panel) return;
    let revision = 0;
    const update = () => {
      const current = ++revision;
      panel.style.width = `${reference.getBoundingClientRect().width}px`;
      void computePosition(reference, panel, {
        placement: "top",
        strategy: "fixed",
        middleware: [
          offset(8),
          flip({ padding: 8 }),
          shift({ padding: 8 }),
          size({
            padding: 8,
            apply({ availableHeight }) {
              if (current !== revision) return;
              panel.style.maxHeight = `${Math.max(0, availableHeight)}px`;
            },
          }),
          hide(),
        ],
      }).then(({ x, y, middlewareData }) => {
        if (current !== revision) return;
        panel.style.left = `${x}px`;
        panel.style.top = `${y}px`;
        panel.style.visibility = middlewareData.hide?.referenceHidden ? "hidden" : "visible";
      });
    };
    const stop = autoUpdate(reference, panel, update);
    return () => { revision++; stop(); };
  }, [anchor]);
  useEffect(() => {
    const panel = panelRef.current;
    const composer = anchor.current;
    if (!panel || !composer) return;
    const doc = panel.ownerDocument;
    const dismissOnOutside = (event: PointerEvent) => {
      const path = event.composedPath();
      if (!path.includes(panel) && !path.includes(composer)) onDismiss();
    };
    doc.addEventListener("pointerdown", dismissOnOutside, true);
    return () => doc.removeEventListener("pointerdown", dismissOnOutside, true);
  }, [anchor, onDismiss]);
  useEffect(() => {
    const list = listRef.current;
    const row = list?.children[active] as HTMLElement | undefined;
    if (!list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    const bottom = row.offsetTop + row.offsetHeight;
    if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [active, items.length]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div ref={panelRef} className="composer-shortcut-panel" data-testid={testId}>
      <div className="composer-shortcut-title">{title}</div>
      {summary && <div className="composer-shortcut-status" role="status">{summary}</div>}
      {items.length ? (
        <ul ref={listRef} className="composer-shortcut-list" role="listbox" aria-label={title}>
          {items.map((item, index) => (
            <li key={item.id} role="option" aria-selected={index === active} aria-disabled={item.disabled}>
              <button type="button" tabIndex={-1} disabled={item.disabled}
                className="composer-shortcut-row" data-active={index === active}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onPick(item.id)}>
                {item.symbol && <span className="composer-shortcut-icon" data-symbol={item.symbol} aria-hidden="true">{item.symbol}</span>}
                <span className="composer-shortcut-copy">
                  <span className="composer-shortcut-label">{highlightMatch(item.label, keyword)}</span>
                  {item.hint && <span className="composer-shortcut-hint">{item.hint}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : !status && (
        <div className="composer-shortcut-empty">
          <span>{keyword && kind === "references" ? copy.noReferences(keyword) : copy.empty}</span>
          {keyword && kind === "references" &&
            <span className="composer-shortcut-empty-hint">{work ? copy.tryWorkReference : copy.tryReference}</span>}
        </div>
      )}
    </div>,
    document.body,
  );
}

function highlightMatch(label: string, keyword: string) {
  const index = keyword ? label.toLocaleLowerCase().indexOf(keyword.toLocaleLowerCase()) : -1;
  if (index < 0) return label;
  const end = index + keyword.length;
  return <>{label.slice(0, index)}<u>{label.slice(index, end)}</u>{label.slice(end)}</>;
}

export function slashItems(query: string, hints: ReturnType<typeof useShortcutCopy>["commandHints"]): Suggestion[] {
  return matchingSlashCommands(`/${query}`).map(item => ({
    id: item.id, label: item.label, hint: hints[item.id],
  }));
}
