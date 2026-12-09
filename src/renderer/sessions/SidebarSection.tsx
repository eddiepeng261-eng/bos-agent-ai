import { SIDEBAR_PAGE_SIZE } from "../../shared/sdk-directory";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SidebarGroupContent } from "./SidebarGroupContent";

export function SidebarSection({
  title, expanded, toggle, actions, children, testId, fitViewport, collapsible = true,
}: {
  title: string;
  expanded: boolean;
  toggle(): void;
  actions?: ReactNode;
  children: ReactNode;
  testId?: string;
  fitViewport?: boolean;
  collapsible?: boolean;
}) {
  return (
    <section aria-label={title} data-testid={testId}>
      <div className="workspace-projects-heading">
        <h2>
          {collapsible ? <button type="button" aria-expanded={expanded} onClick={toggle}
            className="inline-flex cursor-pointer items-center gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-focus">
            {title}
            <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10"
              className="sidebar-section-chevron">
              <path d="M2 4l3 3 3-3" fill="none" stroke="currentColor" />
            </svg>
          </button> : title}
        </h2>
        {actions}
      </div>
      <SidebarGroupContent expanded={!collapsible || expanded} fitViewport={fitViewport}>
        {children}
      </SidebarGroupContent>
    </section>
  );
}

export function SidebarMore({
  pending, failed, delayLoading = true, disabled, rowHeight, align = "session", onClick,
}: {
  pending?: boolean;
  failed?: boolean;
  delayLoading?: boolean;
  disabled?: boolean;
  rowHeight?: number;
  align?: "session" | "local-session" | "section";
  onClick(): void;
}) {
  const { t } = useTranslation();
  const [showLoading, setShowLoading] = useState(false);
  useEffect(() => {
    if (!pending || !delayLoading) {
      setShowLoading(false);
      return;
    }
    const timer = setTimeout(() => setShowLoading(true), 150);
    return () => clearTimeout(timer);
  }, [pending, delayLoading]);
  return (
    <button type="button" disabled={pending || disabled} aria-busy={pending} data-sidebar-more={align}
      className="sidebar-more workspace-empty-hint cursor-pointer text-left hover:text-foreground disabled:cursor-default"
      style={{ height: rowHeight }}
      onClick={onClick}>
      {t(pending && (!delayLoading || showLoading) ? "sessionList.sidebarLoading" : failed ? "sessionList.sidebarRetry" : "sessionList.sidebarMore")}
    </button>
  );
}


export function SidebarLocalRows({ rows, onVisibleKeys }: { rows: readonly ReactNode[]; onVisibleKeys?: (keys: readonly string[]) => void }) {
  const [count, setCount] = useState<number>(SIDEBAR_PAGE_SIZE);
  useLayoutEffect(() => {
    onVisibleKeys?.(rows.slice(0, count).map((row) => String((row as { key: string }).key)));
  });
  return (
    <>
      {rows.slice(0, count)}
      {rows.length > count && <SidebarMore align="local-session" onClick={() => setCount(count + SIDEBAR_PAGE_SIZE)} />}
    </>
  );
}
