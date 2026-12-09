import { useCallback, useLayoutEffect, useRef, type UIEvent } from "react";
import { useMessageWindow } from "./useMessageWindow";

/** Own Chat's viewport intent and live-row compensation together. */
export function useChatScroll({
  viewKey,
  empty,
  liveKey,
  lastAssistantKey,
  rowKeys,
  sendId,
  before,
  loadBefore,
}: {
  viewKey: string;
  empty: boolean;
  liveKey: string | null;
  lastAssistantKey: string | undefined;
  rowKeys: string[];
  sendId: string | undefined;
  before?: string;
  loadBefore?(cursor: string): Promise<boolean>;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const enteredViewKey = useRef<string | null>(null);
  const lastSent = useRef<string | undefined>(undefined);
  const reservedView = useRef<string | null>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const rowSignature = liveKey
    ? rowKeys.join("\u0000")
    : "settled:" + rowKeys.join("\u0000");
  // The live reply's own element, its start position in the last painted frame,
  // and the row sequence of the last frame that was balanced. Together they
  // keep the settled transcript still while the live turn reorganizes.
  const liveRow = useRef<HTMLDivElement>(null);
  const anchor = useRef<{
    key: string;
    top: number;
    bottom: number;
    pinned: boolean;
    hold?: number;
  } | null>(null);
  const framePinned = useRef(false);
  const frameHold = useRef<number | null>(null);
  const reassert = useRef<number | null>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const messageWindow = useMessageWindow({
    viewKey, rowKeys, scroller, body: rowsRef, sendId, before, loadBefore,
    onBrowse: () => { following.current = false; },
    isFollowing: () => following.current,
    onTailResize: () => {
      updateSpacer();
      if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    },
  });
  const updateSpacer = useCallback(() => {
    const viewport = scroller.current;
    const pad = spacer.current;
    const users = rowsRef.current?.querySelectorAll<HTMLElement>(
      ".conversation-user-message",
    );
    const user = users?.[users.length - 1];
    if (!viewport || !pad) return;
    const afterUser = user
      ? pad.getBoundingClientRect().top - user.getBoundingClientRect().bottom
      : 0;
    const height =
      messageWindow.atTail && reservedView.current === viewKey && user
        ? Math.max(0, viewport.clientHeight / 2 - afterUser)
        : 0;
    pad.style.height = `${height}px`;
  }, [viewKey, messageWindow.atTail]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) {
      enteredViewKey.current = null;
      following.current = true;
      return;
    }
    const sent = sendId !== undefined && lastSent.current !== sendId;
    if (sendId !== undefined) lastSent.current = sendId;
    const switched = enteredViewKey.current !== viewKey;
    if (!switched && !sent) return;
    enteredViewKey.current = viewKey;
    following.current = true;
    reservedView.current = sent || (switched && liveKey !== null) ? viewKey : null;
    if (sent) {
      // A deliberate send supersedes compensation for the previous reply.
      anchor.current = null;
      framePinned.current = true;
      frameHold.current = null;
      reassert.current = null;
    }
    updateSpacer();
    element.scrollTop = element.scrollHeight;
  }, [viewKey, empty, sendId, liveKey, updateSpacer]);
  useLayoutEffect(() => {
    if (!messageWindow.atTail || messageWindow.ownsScroll.current) {
      anchor.current = null;
      frameHold.current = null;
      reassert.current = null;
      return;
    }
    const viewport = scroller.current;
    const content = liveRow.current?.firstElementChild;
    const previous = anchor.current;
    const hold = reassert.current;
    reassert.current = null;
    frameHold.current = null;
    if (viewport) {
      const frame = viewport.getBoundingClientRect();
      const limit = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      const pinnedNow = limit - viewport.scrollTop <= 2;
      const wasPinned = anchor.current?.pinned === true || framePinned.current;
      if (content && previous && previous.key === liveKey) {
        // A pinned reader keeps the live reply's bottom edge still: the
        // transcript above it moves up by exactly what the reply adds. The
        // browser follows the bottom instead, which drags the whole transcript
        // down by that amount. While ordered parts exist the reply is an
        // ordinary row, so its top edge can only move when the turn itself is
        // reorganized (a finished thought folding, the fallback stream giving
        // way); then the reply simply stays at the bottom.
        const bottom = content.getBoundingClientRect().bottom;
        if (!following.current) {
          const moved = content.getBoundingClientRect().top - previous.top;
          // The browser already moved the viewport to keep the bottom in place;
          // move it back so the row under the reader's eyes stays put.
          if (Math.abs(moved) > 0.5) viewport.scrollTop += moved;
          framePinned.current = false;
        } else if (lastAssistantKey !== undefined) {
          // A constraint already applied by the browser makes the measured
          // bottom meaningless; the compensating adjustment from the previous
          // update still applies.
          if (Math.abs(bottom - previous.bottom) > 1) {
            frameHold.current = Math.min(
              limit,
              viewport.scrollTop + (bottom - previous.bottom),
            );
          } else if (previous.hold !== undefined) {
            frameHold.current = Math.min(
              limit,
              viewport.scrollTop + previous.hold,
            );
          }
          framePinned.current = true;
        } else if (wasPinned || pinnedNow) {
          // A reply that keeps growing from below the viewport's bottom edge
          // must not have that edge pushed out of view.
          if (Math.abs(bottom - frame.bottom) > 2) {
            frameHold.current = limit;
            framePinned.current = true;
          }
        } else {
          framePinned.current = false;
        }
      } else if (
        !following.current &&
        rowsRef.current &&
        rowKeys[0] === liveKey
      ) {
        // The reply became a settled row while someone was reading above it.
        const first = rowsRef.current.firstElementChild;
        if (first && previous && previous.top >= frame.top)
          viewport.scrollTop +=
            previous.top - first.getBoundingClientRect().top;
      }
      if (frameHold.current !== null) viewport.scrollTop = frameHold.current;
      // A second commit in the same update (React preserves the visual position
      // when it swaps the live row) must end where this one did.
      reassert.current = frameHold.current;
      const next = liveKey ? liveRow.current : null;
      anchor.current =
        next && liveKey
          ? {
              key: liveKey,
              top: next.getBoundingClientRect().top,
              bottom: next.getBoundingClientRect().bottom,
              pinned: framePinned.current,
              ...(frameHold.current !== null
                ? { hold: frameHold.current - viewport.scrollTop }
                : {}),
            }
          : null;
    }
    // React can swap the live row in a second commit of the same update and
    // restore the visual position, undoing the compensation above.
    if (hold !== null && viewport && Math.abs(viewport.scrollTop - hold) > 1)
      viewport.scrollTop = hold;
    // Rows are identified by their signature; `items` is recreated every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowSignature, liveKey, empty, sendId, messageWindow.start, messageWindow.end]);
  useLayoutEffect(() => {
    if (!messageWindow.atTail || messageWindow.ownsScroll.current) return;
    if (reservedView.current !== viewKey) return;
    updateSpacer();
    if (following.current && scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight;
  });
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    if (messageWindow.onScroll()) return;
    const element = event.currentTarget;
    following.current =
      messageWindow.atTail && element.scrollHeight - element.scrollTop - element.clientHeight <= 2;
  };
  return { scroller, liveRow, rowsRef, spacer, onScroll, messageWindow };
}
