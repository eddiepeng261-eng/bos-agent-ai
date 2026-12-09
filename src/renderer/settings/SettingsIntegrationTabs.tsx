import { useTranslation } from "react-i18next";
import type { SettingsRoute } from "../router";

const tabs = [
  { id: "skills", label: "Skills" },
  { id: "plugins", label: "Plugins" },
  { id: "mcp", label: "MCP" },
] as const;

export function SettingsIntegrationTabs({
  category,
  onCategory,
}: {
  category: SettingsRoute;
  onCategory: (category: SettingsRoute) => void;
}) {
  const { t } = useTranslation();
  if (category !== "figma" && !tabs.some((tab) => tab.id === category)) {
    return null;
  }
  return (
    <div
      className="integrations-tabs integrations-tabs-primary"
      role="tablist"
      aria-label={t("settingsSurface.integrations")}
    >
      {tabs.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={
            category === id || (id === "plugins" && category === "figma")
          }
          onClick={() => onCategory(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
