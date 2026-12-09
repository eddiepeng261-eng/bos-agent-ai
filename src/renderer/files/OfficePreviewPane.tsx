import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { OFFICE_PREVIEW_ORIGIN } from "../../shared/office-preview-address";
import type { OfficePreviewFormat } from "../../shared/workspace-files";
import type {
  OfficePreviewRequest,
  OfficePreviewStatus,
} from "./office-preview-message";

const source = `${OFFICE_PREVIEW_ORIGIN}/office-preview.html`;

export function OfficePreviewPane({
  data,
  format,
}: {
  data: string;
  format: OfficePreviewFormat;
}) {
  const { t, i18n } = useTranslation();
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const [result, setResult] = useState<{
    data: string;
    format: OfficePreviewFormat;
    status: OfficePreviewStatus;
  }>();
  const status =
    result?.data === data && result.format === format
      ? result.status
      : "loading";
  const english = !i18n.language?.startsWith("zh");

  useEffect(() => {
    const update = (status: OfficePreviewStatus) =>
      setResult({ data, format, status });
    const timeout = window.setTimeout(() => update("failed"), 20_000);
    if (!frame?.contentWindow) return () => window.clearTimeout(timeout);
    const channel = new MessageChannel();
    channel.port1.onmessage = (event: MessageEvent<OfficePreviewStatus>) => {
      if (event.data !== "ready" && event.data !== "failed") return;
      window.clearTimeout(timeout);
      update(event.data);
    };
    try {
      frame.contentWindow.postMessage(
        {
          type: "bosagent:office-preview",
          data,
          format,
          english,
          dark: document.documentElement.classList.contains("dark"),
        } satisfies OfficePreviewRequest,
        OFFICE_PREVIEW_ORIGIN,
        [channel.port2],
      );
    } catch {
      window.clearTimeout(timeout);
      update("failed");
    }
    return () => {
      window.clearTimeout(timeout);
      channel.port1.close();
      channel.port2.close();
    };
  }, [frame, data, format, english]);

  return (
    <div className="fw-office-preview">
      {status !== "ready" && (
        <p
          className="fw-notice"
          role={status === "failed" ? "alert" : "status"}
        >
          {t(
            status === "failed"
              ? "fileWorkbench.errors.invalidOffice"
              : "fileWorkbench.loadingOffice",
          )}
        </p>
      )}
      {status !== "failed" && (
        <iframe
          className="fw-office-frame"
          title={t("fileWorkbench.officePreview")}
          src={source}
          sandbox="allow-scripts allow-same-origin"
          onLoad={(event) => setFrame(event.currentTarget)}
        />
      )}
    </div>
  );
}
