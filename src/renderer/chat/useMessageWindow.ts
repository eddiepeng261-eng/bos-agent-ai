import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Full DOM inside a sliding segment, not estimated-height virtualization.
 * Counts are presentation rows (an assistant turn is one row), not SDK slots. */
export const MESSAGE_WINDOW = { size: 96, step: 32, edgePx: 96 } as const;

type Segment = { scope: string; first: string | null; fallback: number };
type Anchor = { key: string; top: number };
type Placement = { scope: string } & (
  | { kind: "anchor"; anchor: Anchor; start?: number }
  | { kind: "destination"; key: string }
  | { kind: "latest" }
);

/** Owns reading-anchor writes; tail-follow yields during segment transactions.
 * Tail-follow must yield while ownsScroll is true or the source tail is absent. */
export function useMessageWindow({
  viewKey, rowKeys, scroller, body, sendId, onBrowse, isFollowing, onTailResize,
  before, loadBefore, size = MESSAGE_WINDOW.size, step = MESSAGE_WINDOW.step,
}: {
  viewKey: string;
  rowKeys: readonly string[];
  scroller: RefObject<HTMLDivElement | null>;
  body: RefObject<HTMLDivElement | null>;
  sendId?: string;
  onBrowse(): void;
  isFollowing(): boolean;
  onTailResize?(): void;
  before?: string;
  loadBefore?(cursor: string): Promise<boolean>;
  size?: number;
  step?: number;
}) {
  const capacity = Math.max(3, Math.floor(size));
  const stride = Math.max(1, Math.min(Math.floor(step), Math.floor(capacity / 3)));
  const [segment, setSegment] = useState<Segment>({scope: viewKey, first: null, fallback: 0});
  const [seenSend, setSeenSend] = useState(sendId);
  const pending = useRef<Placement | null>(null);
  const earlier = useRef<{ scope: string; cursor: string; anchor: Anchor | null } | null>(null);
  const [loadingBefore, setLoadingBefore] = useState<string | null>(null);
  const readingAnchor = useRef<Anchor | null>(null);
  const ownsScroll = useRef(false);
  const releaseFrame = useRef<number | null>(null);
  const expectedTop = useRef<number | null>(null);
  let current = segment;
  if (segment.scope !== viewKey || (sendId !== undefined && sendId !== seenSend)) {
    current = {scope: viewKey, first: null, fallback: 0};
    setSegment(current);
    setSeenSend(sendId);
    pending.current = {scope: viewKey, kind: "latest"};
    earlier.current = null;
    readingAnchor.current = null;
    expectedTop.current = null;
  }
  const maxStart = Math.max(0, rowKeys.length - capacity);
  const found = current.first === null ? -1 : rowKeys.indexOf(current.first);
  const start = current.first === null ? maxStart : Math.min(maxStart, Math.max(0, found < 0 ? current.fallback : found));
  const end = Math.min(rowKeys.length, start + capacity);
  const atTail = end === rowKeys.length;
  const latest = useRef({viewKey, rowKeys, start, end, atTail, onBrowse, isFollowing, onTailResize});
  latest.current = {viewKey, rowKeys, start, end, atTail, onBrowse, isFollowing, onTailResize};
  const segmentRef = useRef(current);
  segmentRef.current = current;

  const rows = () => Array.from(body.current?.querySelectorAll<HTMLElement>("[data-window-key]") ?? []);
  const capture = (): Anchor | null => {
    const viewport = scroller.current;
    if (!viewport) return null;
    const frame = viewport.getBoundingClientRect();
    const row = rows().find(element => element.getBoundingClientRect().bottom > frame.top);
    return row ? {key: row.dataset.windowKey!, top: row.getBoundingClientRect().top - frame.top} : null;
  };
  const locked = () => {
    const content = body.current;
    const selection = window.getSelection();
    return !!content && (
      !!content.querySelector('[data-testid="message-edit-composer"], textarea:focus, [contenteditable="true"]:focus') ||
      (!!selection && !selection.isCollapsed &&
        (content.contains(selection.anchorNode) || content.contains(selection.focusNode)))
    );
  };
  const claim = () => {
    ownsScroll.current = true;
    if (releaseFrame.current !== null) cancelAnimationFrame(releaseFrame.current);
    releaseFrame.current = requestAnimationFrame(() => {
      releaseFrame.current = null;
      ownsScroll.current = false;
    });
  };
  const place = () => {
    const placement = pending.current;
    const viewport = scroller.current;
    if (!placement || !viewport || placement.scope !== latest.current.viewKey) return;
    if (placement.kind === "anchor" && placement.start !== undefined &&
        placement.start !== latest.current.start) return;
    pending.current = null;
    // Latest yields to the existing tail owner, including its reply spacer.
    if (placement.kind === "latest") {
      ownsScroll.current = false;
      return;
    }
    claim();
    const key = placement.kind === "anchor" ? placement.anchor.key : placement.key;
    const row = rows().find(element => element.dataset.windowKey === key);
    if (row) viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top -
      (placement.kind === "anchor" ? placement.anchor.top : 24);
    expectedTop.current = viewport.scrollTop;
    readingAnchor.current = capture();
  };
  // Segment changes commit synchronously before the existing tail-follow effect.
  useLayoutEffect(() => {
    const request = earlier.current;
    if (request?.scope === viewKey && request.cursor !== before) {
      earlier.current = null;
      const anchor = readingAnchor.current ?? request.anchor;
      if (anchor && rowKeys.includes(anchor.key)) {
        pending.current = {scope: viewKey, kind: "anchor", anchor};
        const next = Math.max(0, start - stride);
        const viewport = scroller.current;
        if (next < start && viewport && viewport.scrollTop <= MESSAGE_WINDOW.edgePx &&
            rowKeys.indexOf(anchor.key) < next + capacity) {
          pending.current = {scope: viewKey, kind: "anchor", anchor, start: next};
          ownsScroll.current = true;
          setSegment({scope: viewKey, first: rowKeys[next]!, fallback: next});
          return;
        }
      }
    }
  }, [viewKey, before, rowKeys, start, stride, scroller, capacity]);
  useLayoutEffect(place);
  useLayoutEffect(() => {
    const viewport = scroller.current;
    const content = body.current;
    if (!viewport || !content) return;
    const observer = new ResizeObserver(() => {
      if (ownsScroll.current || locked()) return;
      if (latest.current.atTail && latest.current.isFollowing()) {
        latest.current.onTailResize?.();
        readingAnchor.current = capture();
        return;
      }
      const anchor = readingAnchor.current;
      const row = anchor && rows().find(element => element.dataset.windowKey === anchor.key);
      if (row) {
        const delta = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.top;
        if (Math.abs(delta) > 0.5) {
          claim();
          viewport.scrollTop += delta;
          expectedTop.current = viewport.scrollTop;
        }
      }
      readingAnchor.current = capture();
    });
    observer.observe(content);
    const freezeInteraction = () => {
      if (!locked()) return;
      const active = latest.current;
      active.onBrowse();
      if (segmentRef.current.first === null && active.rowKeys[active.start])
        setSegment({scope: active.viewKey, first: active.rowKeys[active.start]!, fallback: active.start});
    };
    document.addEventListener("selectionchange", freezeInteraction);
    content.addEventListener("focusin", freezeInteraction);
    observer.observe(viewport);
    return () => {
      document.removeEventListener("selectionchange", freezeInteraction);
      content.removeEventListener("focusin", freezeInteraction);
      observer.disconnect();
      if (releaseFrame.current !== null) cancelAnimationFrame(releaseFrame.current);
      releaseFrame.current = null;
      ownsScroll.current = false;
    };
    // Reattach when an empty view acquires its transcript DOM.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey, rowKeys.length === 0]);

  const onScroll = () => {
    const viewport = scroller.current;
    if (!viewport) return false;
    if (expectedTop.current !== null && Math.abs(viewport.scrollTop - expectedTop.current) <= 1) {
      expectedTop.current = null;
      return true;
    }
    expectedTop.current = null;
    if (ownsScroll.current || pending.current) return true;
    readingAnchor.current = capture();
    if (locked()) return false;
    const {start: from, end: to, rowKeys: keys} = latest.current;
    const backwards = viewport.scrollTop <= MESSAGE_WINDOW.edgePx && from > 0;
    const forwards = !backwards && to < keys.length &&
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= MESSAGE_WINDOW.edgePx;
    if (!backwards && !forwards) {
      const pinned = to === keys.length && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2;
      if (pinned && current.first !== null) setSegment({scope: viewKey, first: null, fallback: from});
      else if (!pinned && current.first === null && keys[from])
        setSegment({scope: viewKey, first: keys[from]!, fallback: from});
      return false;
    }
    const next = backwards ? Math.max(0, from - stride) : Math.min(Math.max(0, keys.length - capacity), from + stride);
    const frame = viewport.getBoundingClientRect();
    const visible = rows().filter(row => {
      const rect = row.getBoundingClientRect();
      return rect.bottom > frame.top && rect.top < frame.bottom;
    });
    // Never trim a visible destination, including a row taller than a viewport.
    if (visible.some(row => {
      const index = Number(row.dataset.windowIndex);
      return index < next || index >= next + capacity;
    })) return false;
    const anchor = readingAnchor.current;
    if (!anchor || next === from) return false;
    latest.current.onBrowse();
    pending.current = {scope: viewKey, kind: "anchor", anchor};
    ownsScroll.current = true;
    setSegment({scope: viewKey, first: keys[next]!, fallback: next});
    return true;
  };
  const requestBefore = () => {
    if (!before || !loadBefore || start > 0 || loadingBefore === before ||
        earlier.current?.cursor === before || locked()) return;
    const anchor = capture();
    readingAnchor.current = anchor;
    onBrowse();
    if (current.first === null && rowKeys[start])
      setSegment({scope: viewKey, first: rowKeys[start]!, fallback: start});
    const request = {scope: viewKey, cursor: before, anchor};
    earlier.current = request;
    setLoadingBefore(before);
    const discard = () => { if (earlier.current === request) earlier.current = null; };
    void loadBefore(before).then(loaded => {
      if (!loaded) discard();
    }, discard).finally(() => setLoadingBefore(value => value === before ? null : value));
  };
  const onWheel = ({deltaY, ctrlKey}: {deltaY: number; ctrlKey: boolean}) => {
    if (ctrlKey || deltaY >= 0 || !scroller.current || scroller.current.scrollTop > MESSAGE_WINDOW.edgePx)
      return;
    if (start > 0) onScroll();
    else requestBefore();
  };
  const showLatest = () => {
    earlier.current = null;
    if (current.first === null && atTail && !pending.current) return false;
    if (atTail) {
      setSegment({scope: viewKey, first: null, fallback: 0});
      return false;
    }
    pending.current = {scope: viewKey, kind: "latest"};
    ownsScroll.current = true;
    setSegment({scope: viewKey, first: null, fallback: 0});
    return true;
  };
  const jumpTo = (index: number) => {
    if (index < 0 || index >= rowKeys.length) return;
    earlier.current = null;
    onBrowse();
    const next = Math.min(maxStart, Math.max(0, index - Math.floor(capacity / 3)));
    pending.current = {scope: viewKey, kind: "destination", key: rowKeys[index]!};
    ownsScroll.current = true;
    setSegment({scope: viewKey, first: rowKeys[next]!, fallback: next});
  };
  return {start, end, atTail, ownsScroll, onScroll, showLatest, jumpTo, onWheel, requestBefore, loadingBefore: loadingBefore === before};
}
