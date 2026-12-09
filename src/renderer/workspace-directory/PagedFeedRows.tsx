import { SIDEBAR_PAGE_SIZE } from "../../shared/sdk-directory";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useIsPresent } from "motion/react";
import { useTranslation } from "react-i18next";
import { SdkConversationRows } from "../sessions/SdkConversationRows";
import { SidebarMore } from "../sessions/SidebarSection";
import { rawDirectoryRange, removedRowPositions } from "./date-window";
import { usePagedDirectory } from "./PagedDirectory";
import {
  feedWindow,
  FEED_ROW_HEIGHT as height,
  FEED_SCROLL_ROWS as span,
} from "./viewport";

type RowProps = Omit<ComponentProps<typeof SdkConversationRows>, "items">;
type Handoff = {
  temporaryRows?: readonly { id: string; content: ReactNode }[];
  temporaryScopes?: ReadonlyMap<string, string>;
  takeOver?: (ids: readonly string[]) => void;
  onVisibleIds?: (ids: readonly string[]) => void;
};
/** Keep the existing row and menus; allocate only visible positions. */
export function PagedFeedRows({
  scope,
  pageSessions = false,
  temporaryRows,
  temporaryScopes,
  takeOver,
  onVisibleIds,
  ...props
}: RowProps & Handoff & { scope: string; pageSessions?: boolean }) {
  const directory = usePagedDirectory();
  const { t } = useTranslation();
  const viewport = directory?.viewport;
  const windowKey = `${directory?.snapshot?.mode ?? 0}:${scope}`;
  const node = useRef<HTMLDivElement>(null);
  const [window, setWindow] = useState(
    () => viewport?.windowFor(windowKey) ?? { base: 0, start: 0, end: 1 },
  );
  const base = useRef(window.base);
  const list = directory?.snapshot?.lists.find((list) => list.scope === scope);
  const present = useIsPresent();
  const [limit, setLimit] = useState<number>(SIDEBAR_PAGE_SIZE);
  const [requested, setRequested] = useState<number>();
  const [hoverStart, setHoverStart] = useState<number>();
  const total = list?.count ?? 1;
  const count = pageSessions ? Math.min(total, limit) : total;
  const token = directory?.snapshot?.token;
  const rawCount = directory?.rawSnapshot?.lists.find(
    (item) => item.scope === scope,
  )?.count;
  const removedKey = removedRowPositions(
    directory?.rawSnapshot,
    directory?.unavailableFeeds,
    scope,
  ).join(",");
  const removedPositions = useMemo(
    () => (removedKey ? removedKey.split(",").map(Number) : []),
    [removedKey],
  );
  useEffect(() => {
    const saved = viewport?.windowFor(windowKey) ?? {
      base: 0,
      start: 0,
      end: 1,
    };
    base.current = saved.base;
    setWindow((old) =>
      old.base === saved.base &&
      old.start === saved.start &&
      old.end === saved.end
        ? old
        : saved,
    );
  }, [viewport, windowKey]);
  useEffect(() => {
    if (!viewport) return;
    const datesOrRecent =
      scope === "recent" || scope === "today" || scope === "earlier";
    const datePage = pageSessions && datesOrRecent;
    const read = () => {
      const element = node.current;
      if (
        !element ||
        element.closest('[aria-hidden="true"]') ||
        (!datePage && count === 0)
      )
        return;
      const rect = element.getBoundingClientRect();
      let top = Math.max(0, rect.top),
        bottom = Math.min(innerHeight, rect.bottom);
      let demandTop = top;
      let demandBottom = datePage
        ? Math.min(innerHeight, rect.top + limit * height)
        : bottom;
      let scroller: HTMLElement | undefined;
      for (
        let parent = element.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        const overflow = getComputedStyle(parent).overflowY;
        if (["auto", "scroll", "hidden", "clip"].includes(overflow)) {
          const clip = parent.getBoundingClientRect();
          top = Math.max(top, clip.top);
          bottom = Math.min(bottom, clip.bottom);
          if (!parent.hasAttribute("data-sidebar-disclosure-body")) {
            demandTop = Math.max(demandTop, clip.top);
            demandBottom = Math.min(demandBottom, clip.bottom);
          }
          if (!scroller && ["auto", "scroll"].includes(overflow))
            scroller = parent;
        }
      }
      // Start the first page inside the visible scroll area while the
      // disclosure still clips the rows. Rendering keeps using the real clip.
      const firstPage =
        pageSessions &&
        scope.startsWith("project:") &&
        limit === SIDEBAR_PAGE_SIZE &&
        demandBottom > demandTop
          ? { scope, start: 0, end: Math.min(list?.count ?? limit, limit) }
          : undefined;
      const demand = () => {
        if (firstPage)
          return rawDirectoryRange(firstPage, removedPositions, rawCount);
        if (datesOrRecent && demandBottom > demandTop) {
          // Date reads leave room for growth while the displayed count is held.
          const range = feedWindow(
            pageSessions ? limit : count,
            base.current,
            demandTop - rect.top,
            demandBottom - demandTop,
          );
          return rawDirectoryRange(
            { scope, start: range.demandStart, end: range.demandEnd },
            removedPositions,
            rawCount,
          );
        }
      };
      if (bottom <= top) {
        setWindow((old) => (old.end ? { ...old, end: 0 } : old));
        return demand();
      }
      const offset = top - rect.top;
      if (base.current >= count) base.current = Math.max(0, count - span);
      const previousBase = base.current;
      const physical = Math.floor(offset / height);
      // Rebase a bounded native scroll surface. No additional slider or controls.
      if (
        scroller &&
        count > span &&
        ((physical > span - 100 && base.current + span < count) ||
          (physical < 100 && base.current > 0))
      ) {
        const next = Math.max(
          0,
          Math.min(count - span, base.current + physical - span / 2),
        );
        const delta = next - base.current;
        base.current = next;
        scroller.scrollTop -= delta * height;
      }
      const measured = feedWindow(
        // Keep the window's capacity when a refreshed date count grows.
        // Rendering still clamps it to the actual count.
        datePage ? limit : count,
        base.current,
        offset + (previousBase - base.current) * height,
        bottom - top,
      );
      viewport.remember(windowKey, {
        base: base.current,
        start: measured.start,
        end: measured.end,
      });
      setWindow((old) =>
        old.base === base.current &&
        old.start === measured.start &&
        old.end === measured.end
          ? old
          : { base: base.current, start: measured.start, end: measured.end },
      );
      return (
        demand() ??
        rawDirectoryRange(
          {
            scope,
            start: measured.demandStart,
            end: measured.demandEnd,
          },
          removedPositions,
          rawCount,
        )
      );
    };
    const unregister = viewport.register(read);
    const observer = new ResizeObserver(viewport.queue);
    for (
      let target: HTMLElement | null = node.current;
      target;
      target = target.parentElement
    )
      observer.observe(target);
    return () => {
      unregister();
      observer.disconnect();
    };
  }, [
    viewport,
    count,
    scope,
    token,
    window.base,
    windowKey,
    pageSessions,
    limit,
    list?.count,
    removedPositions,
    rawCount,
  ]);
  useEffect(() => {
    if (!present) return;
    setLimit(SIDEBAR_PAGE_SIZE);
    setRequested(undefined);
    setHoverStart(undefined);
  }, [token, scope, present]);
  useEffect(() => {
    if (!viewport || !present || requested === undefined) return;
    return viewport.register(
      () =>
        rawDirectoryRange(
          {
            scope,
            start: limit,
            end: Math.min(total, requested),
          },
          removedPositions,
          rawCount,
        ),
      true,
    );
  }, [
    viewport,
    present,
    requested,
    scope,
    limit,
    total,
    removedPositions,
    rawCount,
  ]);
  const loaded =
    requested !== undefined &&
    (requested <= limit ||
      (directory?.snapshot?.rows.filter(
        (row) =>
          row.scope === scope &&
          row.position >= limit &&
          row.position < Math.min(total, requested),
      ).length ?? 0) >=
        Math.min(total, requested) - limit);
  const failed = !!(list?.error || directory?.error);
  useEffect(() => {
    if (present && loaded && !failed && requested !== undefined) {
      setHoverStart(limit);
      setWindow((old) =>
        old.end === limit ? { ...old, end: Math.min(total, requested) } : old,
      );
      setLimit(requested);
      setRequested(undefined);
    }
  }, [present, loaded, failed, requested, limit, total]);
  const rows = new Map(
    directory?.snapshot?.rows
      .filter((row) => row.scope === scope)
      .map((row) => [row.position, row.feed]),
  );
  const runtime = directory?.runtimeByFeed;
  const replaced = new Set<string>();
  if (present && temporaryRows?.length) {
    for (
      let position = window.start;
      position < Math.min(count, window.end);
      position++
    ) {
      const feed = rows.get(position);
      const id = feed && (runtime?.get(feed.id) ?? feed.runtimeSessionId);
      if (id && temporaryRows.some((row) => row.id === id)) replaced.add(id);
    }
  }
  useLayoutEffect(() => {
    if (replaced.size) takeOver?.([...replaced]);
  });
  useLayoutEffect(() => {
    const ids: string[] = [];
    for (
      let position = window.start;
      position < Math.min(count, window.end);
      position++
    ) {
      const feed = rows.get(position);
      const runtimeId =
        feed && (runtime?.get(feed.id) ?? feed.runtimeSessionId);
      const temporaryScope = runtimeId && temporaryScopes?.get(runtimeId);
      if (
        feed &&
        (!temporaryScope || temporaryScope === scope) &&
        !directory?.unavailableFeeds.has(feed.id) &&
        (!props.query?.trim() ||
          feed.name
            .toLocaleLowerCase()
            .includes(props.query.trim().toLocaleLowerCase()))
      )
        ids.push(feed.id);
    }
    onVisibleIds?.(ids);
  });
  if (!directory) return null;
  return (
    <>
      {temporaryRows?.map((row) =>
        replaced.has(row.id) ? null : (
          <div key={row.id} style={{ minHeight: height }}>
            {row.content}
          </div>
        ),
      )}
      <div
        ref={node}
        data-directory-scope={scope}
        onPointerMove={
          hoverStart === undefined ? undefined : () => setHoverStart(undefined)
        }
        style={{
          position: "relative",
          height: Math.max(0, Math.min(count - window.base, span)) * height,
          overflowAnchor: "none",
        }}
      >
        {!list?.error &&
          !directory.error &&
          Array.from(
            { length: Math.max(0, Math.min(count, window.end) - window.start) },
            (_, offset) => window.start + offset,
          ).some((position) => !rows.has(position)) && (
            <span className="sr-only" role="status">
              {t("sessionList.conversationsLoading")}
            </span>
          )}
        {Array.from(
          { length: Math.max(0, Math.min(count, window.end) - window.start) },
          (_, offset) => {
            const position = window.start + offset,
              feed = rows.get(position);
            const runtimeId =
              feed && (runtime?.get(feed.id) ?? feed.runtimeSessionId);
            const temporaryScope = runtimeId && temporaryScopes?.get(runtimeId);
            // Position controls layout; Feed identity owns row state across insertions.
            return (
              <div
                key={feed ? `feed:${feed.id}` : `slot:${position}`}
                data-sidebar-hover-held={
                  hoverStart !== undefined && position >= hoverStart
                    ? ""
                    : undefined
                }
                style={{
                  position: "absolute",
                  top: (position - window.base) * height,
                  left: 0,
                  right: 0,
                }}
              >
                {feed ? (
                  (!temporaryScope || temporaryScope === scope) && (
                    <SdkConversationRows
                      {...props}
                      items={[
                        {
                          ...feed,
                          runtimeSessionId: runtimeId ?? feed.runtimeSessionId,
                        },
                      ]}
                    />
                  )
                ) : list?.error || directory.error ? (
                  <p className="workspace-empty-hint" role="alert">
                    {t("sessionList.conversationsLoadFailed")}
                    <button
                      type="button"
                      onClick={() => directory.model.refresh()}
                    >
                      {t("sessionList.retryProjects")}
                    </button>
                  </p>
                ) : (
                  <div
                    className="mx-2 my-3 ml-7 h-3 w-[55%] rounded-md bg-[var(--bg-subtle)]"
                    aria-hidden="true"
                  />
                )}
              </div>
            );
          },
        )}
      </div>
      {pageSessions && list?.count != null && total > limit && (
        <SidebarMore
          rowHeight={height}
          pending={requested !== undefined && !failed}
          failed={requested !== undefined && failed}
          onClick={() => {
            if (failed) directory.model.refresh();
            setRequested(limit + SIDEBAR_PAGE_SIZE);
          }}
        />
      )}
    </>
  );
}

/** Use the unchanged local-data path when no native directory is active. */
export function SdkScopeRows({
  scope,
  pageSessions,
  temporaryRows,
  temporaryScopes,
  takeOver,
  onVisibleIds,
  ...props
}: ComponentProps<typeof SdkConversationRows> &
  Handoff & { scope?: string; pageSessions?: boolean }) {
  const directory = usePagedDirectory();
  return directory && scope ? (
    <PagedFeedRows
      {...props}
      scope={scope}
      pageSessions={pageSessions}
      temporaryRows={temporaryRows}
      temporaryScopes={temporaryScopes}
      takeOver={takeOver}
      onVisibleIds={onVisibleIds}
    />
  ) : (
    <SdkConversationRows {...props} />
  );
}
