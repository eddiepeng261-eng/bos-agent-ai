import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { CodeBlock, toolOutputLanguage } from "./CodeBlock";
import { toolOutputPreview } from "./tool-row-presentation";
import { CubeIcon } from "../ui/CubeIcon";

/** One evidence surface: expansion replaces the preview, never duplicates it. */
export function WorkToolOutput({ output, error }: { output: string; error: boolean }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  const preview = toolOutputPreview(output);
  if (!output) return null;
  return <CodeBlock code={expanded ? output : preview.preview} copyText={output}
    language={toolOutputLanguage(output)} surface="tool" tone={error ? "error" : "neutral"}
    showHeader contentId={contentId}
    headerActions={preview.folded ?
      <button type="button" className="work-tool-output-toggle" aria-expanded={expanded} aria-controls={contentId}
        title={t(expanded ? "tool.collapseOutput" : "tool.expandOutput")}
        onClick={() => setExpanded(value => !value)}>
        <span>{t(expanded ? "tool.collapseOutput" : "tool.expandOutput")}</span>
        <CubeIcon name="chevron-down" size={16} />
      </button>
      : undefined} />;
}
