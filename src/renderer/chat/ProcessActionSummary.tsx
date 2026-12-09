import { useTranslation } from "react-i18next";
import { summarizeProcessActions } from "./process-action-summary";

export function ProcessActionSummary({ tools }: { tools: readonly { id: string; name: string }[] }) {
  const { t } = useTranslation();
  const counts = summarizeProcessActions(tools);
  if (!counts.length) return null;
  const summary = counts.map(({ kind, count }) => t(`process.actionCounts.${kind}`, { count })).join(" · ");
  return <span className="process-action-summary min-w-0 truncate text-muted" title={summary}>
    {summary}
  </span>;
}
