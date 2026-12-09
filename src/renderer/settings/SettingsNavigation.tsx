import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BarChart3 } from "lucide-react";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { SIDEBAR_COLLAPSIBLE } from "../layout/sidebar-policy";
import { SidebarRail } from "../layout/SidebarRail";
import { PanelResizer } from "../layout/PanelResizer";
import type { SettingsRoute } from "../router";
import { SettingsNavIcon } from "./components/SettingsPrimitives";

/** Settings content uses the same Cube rail and responsive controller as Work. */
export function SettingsNavigation({
  open,
  safeWidth,
  maxWidth,
  effectiveCategory,
  integration,
  categories,
  onCategory,
  onBack,
  onClose,
  onResize,
}: {
  open: boolean;
  safeWidth: number;
  maxWidth: number;
  effectiveCategory: SettingsRoute;
  integration: boolean;
  categories: readonly { id: string; labelKey: string }[];
  onCategory: (category: SettingsRoute) => void;
  onBack: () => void;
  onClose: () => void;
  onResize: (width: number) => void;
}) {
  const { t } = useTranslation();
  const [resizing, setResizing] = useState(false);
  return (
    <SidebarRail open={open} width={safeWidth} resizing={resizing}>
      <aside
        className="settings-sidebar"
        style={{ width: safeWidth, maxWidth }}
        data-testid="settings-sidebar"
      >
        <div className="settings-sidebar-top drag-region">
          {SIDEBAR_COLLAPSIBLE && (
            <button
              type="button"
              className="settings-collapse no-drag enabled:cursor-pointer disabled:cursor-not-allowed!"
              aria-label={t("app.collapseSidebar")}
              onClick={() => onClose()}
            >
              <WorkspaceIcon name="collapse" />
            </button>
          )}
        </div>
        <button
          type="button"
          className="settings-back enabled:cursor-pointer disabled:cursor-not-allowed!"
          onClick={onBack}
        >
          <SettingsNavIcon name="arrow-left" />
          <span className="settings-nav-label">
            {t("settingsSurface.returnWorkbench")}
          </span>
        </button>
        <nav aria-label={t("settings.categoriesAria")}>
          {(
            [
              "general",
              "notifications",
              "model",
              "workspace",
              "computerUse",
              "usage",
            ] as const
          ).map((id) => {
            const item = categories.find((entry) => entry.id === id)!;
            return (
              <button
                type="button"
                key={id}
                aria-current={effectiveCategory === id ? "page" : undefined}
                onClick={() => onCategory(id)}
              >
                {id === "usage" ? (
                  <BarChart3 size={16} aria-hidden="true" />
                ) : (
                  <SettingsNavIcon
                    name={id}
                  />
                )}
                <span className="settings-nav-label">{t(item.labelKey)}</span>
              </button>
            );
          })}
          <button
            type="button"
            aria-current={integration ? "page" : undefined}
            onClick={() => onCategory("skills")}
          >
            <SettingsNavIcon name="integrations" />
            <span className="settings-nav-label">
              {t("settingsSurface.integrations")}
            </span>
          </button>
          {(["privacy", "firstTaskGuide", "archived", "about"] as const).map(
            (id) => {
              const item = categories.find((entry) => entry.id === id)!;
              return (
                <button
                  type="button"
                  key={id}
                  aria-current={effectiveCategory === id ? "page" : undefined}
                  onClick={() => onCategory(id)}
                >
                  <SettingsNavIcon name={id} />
                  <span className="settings-nav-label">{t(item.labelKey)}</span>
                </button>
              );
            },
          )}
        </nav>
      </aside>
      <PanelResizer
        label={t("app.resizeSidebar")}
        width={safeWidth}
        min={210}
        max={maxWidth}
        onResize={onResize}
        onDraggingChange={setResizing}
        testId="settings-resizer"
        className="-ml-[6px] z-10 panel-edge-resizer"
      />
    </SidebarRail>
  );
}
