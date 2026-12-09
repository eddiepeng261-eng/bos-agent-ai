import { useTranslation } from "react-i18next";
import { isJsonAgentResult } from "../../shared/agent-result-text";

export function RawAgentResultDetails({ text, partial = false }: {
  text: string;
  partial?: boolean;
}) {
  const { t } = useTranslation();
  if (!isJsonAgentResult(text)) return null;
  return (
    <details className="agent-raw-result">
      <summary>{t("task.rawResultLabel")}</summary>
      {partial ? <p className="agent-details-muted">{t("task.partialRawResult")}</p> : null}
      <pre>{text}</pre>
    </details>
  );
}
