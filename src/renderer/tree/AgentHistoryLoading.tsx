import { useTranslation } from "react-i18next";

export function AgentHistoryLoading() {
  const { t } = useTranslation();
  return (
    <div className="agent-history-loading" role="status">
      <span className="sr-only">{t("app.loading")}</span>
      <div className="agent-history-skeleton" aria-hidden="true">
        <div className="agent-history-skeleton-bubble" />
        <div className="agent-history-skeleton-line" />
        <div className="agent-history-skeleton-line" />
        <div className="agent-history-skeleton-line" />
      </div>
    </div>
  );
}
