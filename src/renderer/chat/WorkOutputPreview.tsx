import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import type { FileContent } from "../../shared/workspace-files";
import { ChatImagePreview } from "./ChatImagePreview";
import { fileErrorMessage } from "../files/errors";

export async function matchesOutputContent(content: FileContent, hash: string) {
  if (content.type === "text") return content.version.endsWith(`:${hash}`);
  if (!("data" in content)) return null;
  const bytes = Uint8Array.from(atob(content.data), (char) =>
    char.charCodeAt(0),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    [...new Uint8Array(digest)]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("") === hash
  );
}
function pauseOthers(event: SyntheticEvent<HTMLMediaElement>) {
  document
    .querySelectorAll<HTMLMediaElement>(".work-output-media")
    .forEach((media) => {
      if (media !== event.currentTarget) media.pause();
    });
}
export function WorkOutputPreview({
  content,
  hash,
  name,
  onRetry,
  compactDocument = false,
}: {
  content: FileContent;
  hash: string;
  name: string;
  onRetry?: () => void;
  compactDocument?: boolean;
}) {
  const { t } = useTranslation();
  const [verified, setVerified] = useState<{
    content: FileContent;
    value: boolean | null;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    let active = true;
    void matchesOutputContent(content, hash)
      .then((value) => {
        if (active) setVerified({ content, value });
      })
      .catch(() => {
        if (active) setVerified({ content, value: null });
      });
    return () => {
      active = false;
    };
  }, [content, hash]);
  const retry = onRetry && (
    <button className="work-output-retry" onClick={onRetry}>
      {t("workOutput.retry")}
    </button>
  );
  if (content.type === "unavailable")
    return (
      <p className="work-output-notice">
        {t("workOutput.unavailable")}
        <br />
        {fileErrorMessage(content.reason, t)}
        {retry}
      </p>
    );
  if (content.type === "sqlite" || content.type === "office")
    return compactDocument ? null : (
      <p className="work-output-notice">{t("workOutput.document")}</p>
    );
  if (verified?.content !== content)
    return (
      <p className="work-output-loading" role="status">
        {t("workOutput.verifying")}
      </p>
    );
  if (verified.value !== true)
    return (
      <p className="work-output-notice" role="status">
        {t(
          verified.value === false
            ? "workOutput.changed"
            : "workOutput.unchecked",
        )}
        {retry}
      </p>
    );
  if (failed)
    return (
      <p className="work-output-notice" role="status">
        {t("workOutput.mediaFailed")}
        {retry}
      </p>
    );
  if (content.type === "text")
    return compactDocument ? null : (
      <p className="work-output-notice">{t("workOutput.document")}</p>
    );
  if (content.type === "pdf")
    return compactDocument ? null : (
      <p className="work-output-notice">PDF · {t("workOutput.document")}</p>
    );
  const url = `data:${content.mimeType};base64,${content.data}`;
  if (content.type === "image")
    return (
      <>
        <button
          ref={trigger}
          className="work-output-image"
          aria-label={`${t("workOutput.preview")} ${name}`}
          onClick={() => setZoom(true)}
        >
          <img src={url} alt={name} onError={() => setFailed(true)} />
        </button>
        <ChatImagePreview
          src={url}
          alt={name}
          isOpen={zoom}
          onClose={() => {
            setZoom(false);
            trigger.current?.focus();
          }}
        />
      </>
    );
  const props = {
    className: "work-output-media",
    src: url,
    controls: true,
    preload: "metadata",
    onPlay: pauseOthers,
    onError: () => setFailed(true),
    "aria-label": name,
  };
  return content.type === "video" ? (
    <video {...props} playsInline />
  ) : (
    <audio {...props} />
  );
}
