import { FileText, FolderOpen, Monitor } from "lucide-react";
import { useTranslation } from "react-i18next";

/** The right panel's existing shortcuts; navigation stays with its owner. */
export function RightPanelHome({ onBrowser, onReview, onFiles }: {
  onBrowser: () => void; onReview: () => void; onFiles: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="right-panel-home">
      <p className="right-panel-section-title">{t("interfaceCopy.startHere")}</p>
      <div className="right-panel-quick-actions">
        <button type="button" data-testid="right-panel-browser-action" onClick={onBrowser} className="enabled:cursor-pointer disabled:cursor-not-allowed!">
          <span className="right-panel-icon-circle"><Monitor size={15} /></span>{t("task.browserTab")}
        </button>
        <button type="button" data-testid="right-panel-review-action" onClick={onReview} className="enabled:cursor-pointer disabled:cursor-not-allowed!">
          <span className="right-panel-icon-circle"><FileText size={15} /></span>{t("task.reviewTab")}
        </button>
        <button type="button" onClick={onFiles} className="enabled:cursor-pointer disabled:cursor-not-allowed!">
          <span className="right-panel-icon-circle"><FolderOpen size={15} /></span>{t("task.fileTab")}
        </button>
      </div>
    </div>
  );
}
