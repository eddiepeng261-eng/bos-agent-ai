import { SIDEBAR_PAGE_SIZE } from "../../shared/sdk-directory";
import { useEffect, useState } from "react";
import { usePagedDirectory } from "./PagedDirectory";

export function useSidebarProjects<T>(
  expanded: boolean,
  items: readonly T[],
  locallyVisibleItems: readonly T[],
  key: (item: T) => string | undefined,
) {
  const directory = usePagedDirectory();
  const model = directory?.model;
  const token = directory?.snapshot?.token;
  const [limit, setLimit] = useState<number>(SIDEBAR_PAGE_SIZE);
  const membership = locallyVisibleItems.map(key).sort().join(",");
  useEffect(() => {
    setLimit(SIDEBAR_PAGE_SIZE);
    if (token) model?.setProjectDisclosure(token, expanded, membership);
  }, [model, token, expanded, membership]);
  const page = directory?.projects;
  // While refreshing old pages, hide items removed from the ordinary group locally.
  const metadata = page?.membership === membership ? items : locallyVisibleItems;
  const byId = new Map(metadata.map((item) => [key(item), item]));
  const hasMore = page?.hasMore ?? locallyVisibleItems.length > limit;
  const initialPending = page?.pending === "initial" && locallyVisibleItems.length > 0;
  const [showInitialLoading, setShowInitialLoading] = useState(false);
  useEffect(() => {
    if (!initialPending) {
      setShowInitialLoading(false);
      return;
    }
    const timer = setTimeout(() => setShowInitialLoading(true), 150);
    return () => clearTimeout(timer);
  }, [initialPending]);
  const pending =
    page?.pending === "append" || (initialPending && showInitialLoading);
  return {
    items: page
      ? page.ids.flatMap((id) => {
          const item = byId.get(id);
          return item ? [item] : [];
        })
      : locallyVisibleItems.slice(0, limit),
    more: hasMore || pending || page?.error ? {
      pending,
      failed: page?.error,
      delayLoading: page?.pending !== "initial",
      disabled: page?.pending === "refresh" || page?.pending === "reorder",
      onClick: () => {
        if (model) void model.loadProjects();
        else setLimit((count) => count + SIDEBAR_PAGE_SIZE);
      },
    } : undefined,
  };
}
