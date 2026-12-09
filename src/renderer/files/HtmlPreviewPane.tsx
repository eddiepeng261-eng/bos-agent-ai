import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HtmlPreviewResult } from "../../shared/html-preview";
import type { FileResource } from "../../shared/workspace-files";
import { desktopApi } from "../desktop-api";
import "./html-preview.css";

type Preview = Extract<HtmlPreviewResult, { kind: "preview" }>;

export function HtmlPreviewPane({
  resource,
  path,
  version,
  active,
  onRefresh,
}: {
  resource: FileResource;
  path: string;
  version?: string;
  active: boolean;
  onRefresh(): void;
}) {
  const { t, i18n } = useTranslation();
  const { sessionId, cwd, hasWorkspace } = resource;
  const english = !i18n.language?.startsWith("zh");
  const [started, setStarted] = useState(active);
  const [revision, setRevision] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (active) setStarted(true);
  }, [active]);
  useEffect(() => {
    if (!started) return;
    let cancelled = false;
    let id: string | undefined;
    function release(previewId: string) {
      void desktopApi()
        .htmlPreview({ action: "release", id: previewId })
        .catch(() => {});
    }
    async function prepare() {
      try {
        const result = await desktopApi().htmlPreview({
          action: "prepare",
          resource: { sessionId, cwd, hasWorkspace },
          path,
          english,
        });
        if (result.kind !== "preview")
          throw new Error("Invalid preview response");
        if (cancelled) release(result.id);
        else {
          id = result.id;
          setPreview(result);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    // Let StrictMode retire the throwaway setup before issuing the command.
    queueMicrotask(() => {
      if (!cancelled) void prepare();
    });
    return () => {
      cancelled = true;
      if (id) release(id);
    };
  }, [started, sessionId, cwd, hasWorkspace, path, english, revision]);

  function refresh() {
    onRefresh();
    setPreview(null);
    setFailed(false);
    setRevision((previous) => previous + 1);
  }
  return (
    <div className="fw-html-preview" hidden={!active}>
      <div className="fw-toolbar">
        {preview && version && preview.version !== version && (
          <span role="status">{t("workOutput.htmlUpdated")}</span>
        )}
        <button disabled={!preview && !failed} onClick={refresh}>
          {t("workOutput.htmlRefresh")}
        </button>
      </div>
      {failed ? (
        <p className="fw-error" role="alert">
          {t("workOutput.htmlFailed")}
        </p>
      ) : preview ? (
        <iframe
          key={preview.id}
          title={path}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={preview.url}
        />
      ) : (
        <p className="fw-notice" role="status">
          {t("workOutput.loading")}
        </p>
      )}
    </div>
  );
}
