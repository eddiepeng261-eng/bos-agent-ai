import { categories } from "./settings-categories";
import { ComputerUseSettingsPage } from "./ComputerUseSettingsPage";
import "./ComputerUseSettingsPage.css";
import { UsagePage } from "../usage/UsagePage";
import { SIDEBAR_COLLAPSIBLE } from "../layout/sidebar-policy";
import "./PrivacySettingsPage.css";
import "./ModelConnectionsPage.css";
import { FigmaSettingsPage } from "../figma/FigmaSettingsPage";
import { SettingsPageHeader } from "./components/SettingsPrimitives";
import { useState } from "react";
import { useStore } from "zustand";
import { PluginsPage } from "./PluginsPage";
import { FirstTaskGuideSettingsPage } from "./FirstTaskGuideSettingsPage";
import { SettingsIntegrationTabs } from "./SettingsIntegrationTabs";
import { SkillsPage } from "./SkillsPage";
import { useTranslation } from "react-i18next";
import { NotificationSettings } from "../notifications/NotificationSettings";
import { SettingsPanel } from "./SettingsPanel";
import { AboutPage } from "./AboutPage";
import type { DesktopController } from "../useDesktop";
import { ModelConnectionSettings } from "./ModelConnectionSettingsBridge";
import { btn } from "../ui";
import { WorkspaceIcon } from "../WorkspaceIcon";
import { SidebarDrawerLayer } from "../layout/SidebarDrawerLayer";
import { useResponsiveSidebar } from "../layout/useResponsiveSidebar";
import { SettingsNavigation } from "./SettingsNavigation";
import { PendingRequest } from "../ui-requests/PendingRequest";
import { ArchivedChatsPage } from "./ArchivedChatsPage";
import { McpPage } from "./McpPage";

import type { SettingsRoute } from "../router";
import { GeneralSettingsPage } from "./GeneralSettingsPage";
import { WorkspaceSettingsPage } from "./WorkspaceSettingsPage";
import { PrivacySettingsPage } from "./PrivacySettingsPage";
import { ShortcutsSettingsPage } from "./ShortcutsSettingsPage";
import { useSettingsController } from "./useSettingsController";
import { isMac } from "../platform";
import "./Settings.css";
import "./WorkspaceSettingsPage.css";
import "./SkillsPage.css";
import "./Integrations.css";
export type SettingsCategory = SettingsRoute;

function ExistingSettingsPages({
  category,
  desktop,
  archivedFocusSessionId,
}: {
  category: SettingsCategory;
  desktop: DesktopController;
  archivedFocusSessionId?: string;
}) {
  const { workspace, health, busy, crashed } = desktop;
  const anyBusy = useStore(
    desktop.agentStore,
    (state) =>
      state.globalAgent.busy ||
      Object.values(state.agents).some((agent) => agent.busy),
  );
  const effectiveCategory = category === "api" ? "model" : category;
  return (
    <>
      {category === "runtime" && (
        <div data-testid={`settings-${category}-page`}>
          <SettingsPanel
            health={health}
            loading={busy}
            refresh={() => void desktop.refresh()}
            openDirectory={() =>
              void desktop.openAgentDirectory().catch(desktop.failure)
            }
            openLogDirectory={() =>
              void desktop.openLogDirectory().catch(desktop.failure)
            }
          />
        </div>
      )}
      {effectiveCategory === "model" && (
        <div data-testid="settings-model-page">
          <ModelConnectionSettings desktop={desktop} agentBusy={anyBusy} />
        </div>
      )}
      {category === "skills" && (
        <SkillsPage
          sessionId={
            workspace.current?.summary.kind === "chat"
              ? undefined
              : workspace.current?.summary.id
          }
          hasWorkspace={workspace.current?.summary.hasWorkspace ?? false}
          projectPath={workspace.current?.summary.cwd}
        />
      )}
      {category === "mcp" && (
        <div data-testid="settings-mcp-page">
          <McpPage
            agentAction={desktop.agentAction}
            disabled={busy || crashed}
            taskBusy={anyBusy}
            failure={desktop.failure}
          />
        </div>
      )}
      {category === "archived" && (
        <div data-testid="settings-archived-page">
          <ArchivedChatsPage
            restore={sessionId => void desktop.workspaceAction({ action: "unarchive", sessionId })}
            remove={sessionId => void desktop.workspaceAction({ action: "deleteArchived", sessionId })}
            focusSessionId={archivedFocusSessionId}
            sessions={workspace.archivedSessions}
            disabled={busy || anyBusy || crashed}
            restoreDisabled={anyBusy}
          />
        </div>
      )}
    </>
  );
}

export function SettingsPage({
  archivedFocusSessionId,
  desktop,
  category,
  width,
  maxWidth,
  onCategory,
  onBack,
  onStartFirstTaskGuide,
}: {
  archivedFocusSessionId?: string;
  desktop: DesktopController;
  category: SettingsCategory;
  width: number;
  maxWidth: number;
  onCategory: (category: SettingsCategory) => void;
  onBack: () => void;
  onStartFirstTaskGuide: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [sidebarWidth, setSidebarWidth] = useState(width);
  const { sidebarOpen, setSidebarOpen, closeAfterNavigation } = useResponsiveSidebar();
  const safeWidth = Number.isFinite(sidebarWidth)
    ? Math.min(Math.max(sidebarWidth, 210), maxWidth)
    : width;
  const effectiveCategory = category === "api" ? "model" : category;
  const integration = ["plugins", "skills", "mcp", "figma"].includes(
    effectiveCategory,
  );
  const selected = categories.find((item) => item.id === effectiveCategory)!;
  const error = desktop.error || (effectiveCategory === "model" ? desktop.config?.error : undefined);
  return (
    <div className="settings-shell" data-sidebar-collapsible={SIDEBAR_COLLAPSIBLE} data-testid="settings-root">
      <SettingsNavigation open={sidebarOpen} safeWidth={safeWidth} maxWidth={maxWidth}
        effectiveCategory={effectiveCategory} integration={integration} categories={categories}
        onClose={() => setSidebarOpen(false)} onResize={setSidebarWidth} onBack={onBack}
        onCategory={(next) => { onCategory(next); closeAfterNavigation(); }} />
      {SIDEBAR_COLLAPSIBLE && <SidebarDrawerLayer open={sidebarOpen} onClose={() => setSidebarOpen(false)} />}
      <div className="settings-content">
        <div
          className={`settings-topbar drag-region ${
            !sidebarOpen && isMac ? "settings-topbar-sidebar-closed" : ""
          }`}
        >
          {!sidebarOpen && (
            <button
              type="button"
              data-testid="sidebar-open"
              aria-expanded={false}
              className="settings-expand no-drag enabled:cursor-pointer disabled:cursor-not-allowed!"
              aria-label={t("app.expandSidebar")}
              onClick={() => setSidebarOpen(true)}
            >
              <WorkspaceIcon name="collapse" />
            </button>
          )}
          {t("settings.title")}
        </div>
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 bg-danger-soft px-6 py-3 text-sm text-danger"
          >
            <span>{error}</span>
            {desktop.error && (
              <button
                type="button"
                className={`${btn || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
                disabled={desktop.busy}
                onClick={() =>
                  void (desktop.crashed ? desktop.restart() : desktop.refresh())
                }
              >
                {desktop.crashed
                  ? t("app.restartRuntime")
                  : t("onboarding.flow.recheck")}
              </button>
            )}
          </div>
        )}
        <div className="settings-scroll" key={effectiveCategory}>
          {effectiveCategory === "usage" ? (
            <UsagePage />
          ) : effectiveCategory === "about" ? (
            <AboutPage appVersion={desktop.health?.appVersion} />
          ) : (
            <div
              className={`settings-page ${effectiveCategory === "computerUse" ? "settings-page-computer-use" : ""} ${
                effectiveCategory === "archived" ? "settings-page-archived" : ""
              } ${integration ? "settings-integrations" : ""}`}
            >
              {effectiveCategory !== "model" &&
                effectiveCategory !== "archived" &&
                effectiveCategory !== "plugins" && (
                  <SettingsPageHeader
                    title={t(
                      integration
                        ? "settingsSurface.integrations"
                        : selected.labelKey,
                    )}
                    description={
                      integration
                        ? t(
                            effectiveCategory === "skills"
                              ? "settingsSurface.skillsDescription"
                              : effectiveCategory === "mcp"
                                ? "settingsSurface.mcpDescription"
                                : "settingsSurface.integrationsDescription",
                          )
                        : [
                              "general",
                              "workspace",
                              "shortcuts",
                              "privacy",
                              "firstTaskGuide",
                            ].includes(effectiveCategory)
                          ? t(`settingsSurface.${effectiveCategory}Description`)
                          : effectiveCategory === "notifications"
                            ? t("settingsSurface.notificationsDescription")
                            : effectiveCategory === "computerUse"
                              ? t("computerUse.pageDescription")
                              : t(
                                  `settings.categories.${effectiveCategory}.description`,
                                )
                    }
                  />
                )}
              {effectiveCategory === "plugins" ? (
                <PluginsPage
                  navigation={
                    <SettingsIntegrationTabs
                      category="plugins"
                      onCategory={onCategory}
                    />
                  }
                />
              ) : (
                <>
                  <SettingsIntegrationTabs
                    category={effectiveCategory}
                    onCategory={onCategory}
                  />
                  <SettingsCategoryContent
                    category={effectiveCategory}
                    desktop={desktop}
                    archivedFocusSessionId={archivedFocusSessionId}
                    onStartFirstTaskGuide={onStartFirstTaskGuide}
                  />
                </>
              )}
            </div>
          )}
        </div>
      </div>
      <PendingRequest
        agentStore={desktop.agentStore}
        sessions={desktop.workspace.sessions}
        includeCurrentTools
        agentAction={desktop.agentAction}
        failure={desktop.failure}
      />
    </div>
  );
}
function SettingsCategoryContent({
  category,
  desktop,
  archivedFocusSessionId,
  onStartFirstTaskGuide,
}: {
  category: SettingsCategory;
  desktop: DesktopController;
  archivedFocusSessionId?: string;
  onStartFirstTaskGuide: () => Promise<void>;
}) {
  const controller = useSettingsController(desktop);
  if (category === "general")
    return (
      <GeneralSettingsPage
        workspace={desktop.workspace}
        controller={controller}
      />
    );
  if (category === "notifications")
    return <NotificationSettings desktop={desktop} controller={controller} />;
  if (category === "workspace")
    return <WorkspaceSettingsPage controller={controller} desktop={desktop} />;
  if (category === "computerUse")
    return <ComputerUseSettingsPage desktop={desktop} />;
  if (category === "privacy")
    return <PrivacySettingsPage controller={controller} desktop={desktop} />;
  if (category === "shortcuts") return <ShortcutsSettingsPage />;
  if (category === "firstTaskGuide")
    return <FirstTaskGuideSettingsPage onStart={onStartFirstTaskGuide} />;
  if (category === "figma") return <FigmaSettingsPage />;
  return (
    <ExistingSettingsPages
      category={category}
      desktop={desktop}
      archivedFocusSessionId={archivedFocusSessionId}
    />
  );
}
