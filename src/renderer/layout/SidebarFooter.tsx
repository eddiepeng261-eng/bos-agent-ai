import { useTranslation } from "react-i18next";
import { useDoctor } from "../doctor/context";
import { WorkspaceIcon } from "../WorkspaceIcon";

export function SidebarFooter({ onSettings }: { onSettings: () => void }) {
  const { t } = useTranslation();
  const { openDoctor } = useDoctor();
  return (
    <div className="workspace-sidebar-footer">
      <button
        type="button"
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
        data-testid="workspace-settings"
      >
        <WorkspaceIcon name="settings" />
        {t("sidebar.settings")}
      </button>
    </div>
  );
}
