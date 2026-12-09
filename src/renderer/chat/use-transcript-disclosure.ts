import { useStore } from "zustand";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useRef,
  useState,
  useEffect,
  type ReactNode,
} from "react";
import {
  transcriptReadingKey,
  type TranscriptReadingModel,
} from "./models/transcript-reading";

const ParentDisclosure = createContext<() => void>(() => {});

/** Child interaction retains each containing disclosure, as in PI-Desktop. */
export function TranscriptDisclosureScope({
  claim,
  children,
}: {
  claim: () => void;
  children: ReactNode;
}) {
  return createElement(ParentDisclosure.Provider, { value: claim }, children);
}

export function useTranscriptDisclosure(
  model: TranscriptReadingModel,
  owner: string,
  key: string,
  defaultOpen: boolean,
) {
  const choiceKey = transcriptReadingKey(owner, key);
  const choice = useStore(model.store, (state) => state.choices[choiceKey]);
  const open = choice ?? defaultOpen;
  const [retained, setRetained] = useState(open);
  useEffect(() => {
    if (open) {
      setRetained(true);
      return;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setRetained(false);
      return;
    }
    const timeout = window.setTimeout(() => setRetained(false), 200);
    return () => window.clearTimeout(timeout);
  }, [open]);
  const claimParent = useContext(ParentDisclosure);
  const titleRef = useRef<HTMLElement | null>(null);
  const claim = useCallback(() => {
    if (model.choice(owner, key) === undefined)
      model.setChoice(owner, key, open);
    claimParent();
  }, [model, owner, key, open, claimParent]);
  const setOpen = (next: boolean) => {
    claimParent();
    const title = titleRef.current;
    const restoreFocus = title === document.activeElement;
    let scroller = title?.parentElement ?? null;
    while (
      scroller &&
      !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement;
    const anchorTop = title?.getBoundingClientRect().top;
    model.setChoice(owner, key, next);
    if (restoreFocus) requestAnimationFrame(() => {
      if (title?.isConnected) return;
      document.querySelector<HTMLElement>(
        `[data-transcript-key="${CSS.escape(choiceKey)}"]`,
      )?.focus({ preventScroll: true });
    });
    if (title && scroller && anchorTop !== undefined) {
      const container = scroller;
      requestAnimationFrame(() => {
        if (title.isConnected && container.contains(title))
          container.scrollTop += title.getBoundingClientRect().top - anchorTop;
      });
    }
  };
  return {
    open,
    present: open || retained,
    titleKey: choiceKey,
    claim,
    titleRef,
    toggle: () => setOpen(!open),
    // Claim at pointer-down, before streaming can finish during a selection.
    bodyEvents: { onPointerDownCapture: claim, onFocusCapture: claim },
  };
}
