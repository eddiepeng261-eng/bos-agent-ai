import { CodeBlock } from "./CodeBlock";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import { type SearchResultFile } from "./tool-search-details";

/** Kept inside the existing tool disclosure; no file reads or new global state. */
export function SearchResultDetails({
  files,
}: {
  files: readonly SearchResultFile[];
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-2 space-y-1">
      {files.map((file, index) => (
        <details
          key={`${file.path}:${index}`}
          className="conversation-tool-data"
        >
          <summary className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-border">
            <CubeIcon name="document" size={14} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-foreground wrap-anywhere">
                {file.path.split("/").at(-1)}
              </span>
              <span className="block text-[11px] text-muted wrap-anywhere">
                {file.path}
              </span>
            </span>
            <span className="shrink-0 text-[11px] text-muted">
              {t("tool.searchShownMatches", { count: file.matches })}
            </span>
          </summary>
          <CodeBlock
            code={file.output}
            language="plaintext"
            surface="tool"
            showHeader={false}
          />
        </details>
      ))}
    </div>
  );
}
