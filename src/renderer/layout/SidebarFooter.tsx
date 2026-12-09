import { useTranslation } from "react-i18next";
import { useDoctor } from "../doctor/context";
import { WorkspaceIcon } from "../WorkspaceIcon";

export function SidebarFooter({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const { openDoctor } = useDoctor();
  const label = t("sidebar.settings");
  return (
    <div className="workspace-sidebar-footer">
      <button
        type="button"
        className="workspace-sidebar-doctor"
        onClick={() => openDoctor()}
        aria-haspopup="dialog"
        data-testid="doctor-open"
      >
        <WorkspaceIcon name="doctor" />
        {t("doctor.title")}
      </button>
      <button
        type="button"
        onClick={onSettings}
        className="workspace-sidebar-settings"
        aria-label={label}
        title={label}
        data-testid="workspace-settings"
      >
        <WorkspaceIcon name="settings" />
      </button>
    </div>
  );
}
