import { useTranslation } from "react-i18next";
import { FileText } from "lucide-react";
import type { ReviewFile } from "../../shared/review";

export function FilePreviewPanel({
  files,
  activePath,
}: {
  files: ReviewFile[];
  activePath: string | null;
}) {
  const { t } = useTranslation();
  const active = files.find((file) => file.path === activePath);
  if (!active) return <p className="right-panel-empty">{t("interfaceCopy.noPreviewChanges")}</p>;
  const pathParts = active.path
    .replaceAll("\\", "/")
    .split("/")
    .filter(Boolean);
  const source = active.patch?.unified ?? "";
  const lines = source ? source.split(/\r?\n/) : [];
  return (
    <div className="right-panel-preview">
      <div className="right-panel-path-row">
        <FileText size={12} aria-hidden="true" />
        <div className="right-panel-breadcrumb" title={active.path}>
          {pathParts.map((part, index) => (
            <span key={`${part}-${index}`}>{part}</span>
          ))}
        </div>
        <div className="right-panel-path-meta">
          <span className="right-panel-language">
            {languageOf(active.path)}
          </span>
          <span className="right-panel-lines">{t("interfaceCopy.lineCount", { count: lineCount(source) })}</span>
        </div>
      </div>
      {lines.length > 0 ? (
        <div
          className="right-panel-code"
          data-testid="right-panel-file-preview"
        >
          {lines.map((line, index) => (
            <div className="right-panel-code-line" key={`${index}-${line}`}>
              <span className="right-panel-line-number">{index + 1}</span>
              <code>{line || " "}</code>
            </div>
          ))}
        </div>
      ) : (
        <p className="right-panel-code-empty">{t("interfaceCopy.noFileContent")}</p>
      )}
    </div>
  );
}
function languageOf(path: string) {
  const ext = path.split(".").at(-1)?.toLowerCase();
  return ext ? ext.toUpperCase() : "TEXT";
}
function lineCount(value: string) {
  return value ? value.split(/\r?\n/).length : 0;
}
