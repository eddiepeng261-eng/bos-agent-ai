import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  FilePlus,
  FolderPlus,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { PanelResizer } from "../layout/PanelResizer";

/** Shared file surface. Resource owners supply the tree/list and authorized actions. */
export function WorkbenchLayout({
  search,
  onSearch,
  onRefresh,
  onNewFile,
  onNewFolder,
  options,
  notices,
  sidebar,
  children,
}: {
  search: string;
  onSearch(value: string): void;
  onRefresh(): void;
  onNewFile?: () => void;
  onNewFolder?: () => void;
  options: ReactNode;
  notices?: ReactNode;
  sidebar: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(null);
  const [layoutWidth, setLayoutWidth] = useState(0);
  const layoutRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = layoutRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setLayoutWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const max = Math.max(
    0,
    Math.min(560, layoutWidth - Math.min(240, layoutWidth * 0.4) - 6),
  );
  const min = Math.min(160, max);
  const width = Math.min(
    max,
    Math.max(min, sidebarWidth ?? layoutWidth * 0.32),
  );
  return (
    <div className="fw-workbench" data-testid="file-workbench">
      <div className="fw-toolbar fw-main-toolbar">
        <button
          aria-label={t(
            collapsed ? "fileWorkbench.showTree" : "fileWorkbench.collapseTree",
          )}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? (
            <PanelRightOpen size={16} />
          ) : (
            <PanelRightClose size={16} />
          )}
        </button>
        <input
          aria-label={t("fileWorkbench.searchFiles")}
          placeholder={t("fileWorkbench.searchPlaceholder")}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
        <button
          aria-label={t("fileWorkbench.refreshFiles")}
          title={t("fileWorkbench.refreshDisk")}
          onClick={onRefresh}
        >
          <RefreshCw size={14} />
        </button>
        <button
          aria-label={t("fileWorkbench.newFile")}
          disabled={!onNewFile}
          onClick={onNewFile}
        >
          <FilePlus size={15} />
        </button>
        <button
          aria-label={t("fileWorkbench.newFolder")}
          disabled={!onNewFolder}
          onClick={onNewFolder}
        >
          <FolderPlus size={15} />
        </button>
      </div>
      <div className="fw-toolbar fw-options">{options}</div>
      {notices}
      <div
        ref={layoutRef}
        className={`fw-layout ${collapsed ? "collapsed" : ""}`}
        style={
          !collapsed && layoutWidth > 0
            ? { gridTemplateColumns: `minmax(0, 1fr) 6px ${width}px` }
            : undefined
        }
      >
        <main className="fw-content">{children}</main>
        {!collapsed && (
          <PanelResizer
            label={t("fileWorkbench.resizeTree")}
            width={width || 320}
            min={min || 160}
            max={max || 560}
            invert
            onResize={setSidebarWidth}
            testId="file-tree-resizer"
            className="fw-resizer"
          />
        )}
        {!collapsed && <aside className="fw-sidebar">{sidebar}</aside>}
      </div>
    </div>
  );
}
