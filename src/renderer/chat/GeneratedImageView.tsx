import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { LoaderCircle, RotateCcw } from "lucide-react";
import { ChatImagePreview } from "./ChatImagePreview";
import { GeneratedImageContextMenu } from "./GeneratedImageContextMenu";
import type {
  GeneratedImageIdentity,
  GeneratedImagePreview,
  GeneratedImageSaveResult,
} from "../../shared/generated-image";
import {
  fakeGeneratedImageProgress,
  generatedImagePreviewQueryOptions,
  type GeneratedImageActivity,
} from "./generated-image-preview";

function useFakeGeneratedImageProgress(active: boolean): number {
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setStartedAt(Date.now());
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [active]);
  if (!active) return 0;
  return fakeGeneratedImageProgress(now - startedAt);
}

function GeneratedImagePlaceholder({
  phase,
  count = 1,
}: {
  phase: Exclude<GeneratedImageActivity, "failed">;
  count?: number;
}) {
  const { t } = useTranslation();
  const progress = useFakeGeneratedImageProgress(phase === "running");
  const slots = Math.min(3, Math.max(1, count));
  const label =
    phase === "waiting"
      ? t("message.generatedImageWaiting")
      : slots > 1
        ? t("message.generatingImages", { count: slots })
        : t("message.generatingImage");
  return (
    <div className="generated-image-slot">
      <p className="generated-image-slot-label m-0" role="status">
        {label}
      </p>
      <ul className="generated-image-placeholder-row m-0 flex list-none flex-wrap gap-2 p-0">
        {Array.from({ length: slots }, (_, index) => (
          <li
            key={index}
            className={`generated-image-dots generated-image-dots-live${phase === "running" ? " is-running" : " is-waiting"}`}
            style={{ animationDelay: `${index * 180}ms` }}
            aria-hidden="true"
          >
            <span className="generated-image-dots-shimmer" />
            {phase === "running" && (
              <span className="generated-image-progress-chip">{progress}%</span>
            )}
            {phase === "waiting" && index === 0 && (
              <span className="generated-image-progress-chip generated-image-progress-chip-quiet">
                <LoaderCircle
                  size={14}
                  className="animate-spin"
                  aria-hidden="true"
                />
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function GeneratedImageStopped({
  detail,
  onRetry,
  retryDisabled,
}: {
  detail?: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="generated-image-stopped">
      <div className="generated-image-stopped-copy">
        <p className="generated-image-stopped-label m-0" role="status">
          {t(
            detail
              ? "message.generatedImageFailedReason"
              : "message.generatedImageFailed",
          )}
        </p>
        {detail ? (
          <p className="generated-image-stopped-detail m-0" role="alert">
            {detail}
          </p>
        ) : null}
      </div>
      {onRetry && (
        <button
          type="button"
          className="generated-image-retry-pill enabled:cursor-pointer disabled:cursor-not-allowed!"
          onClick={onRetry}
          disabled={retryDisabled}
        >
          <RotateCcw size={14} aria-hidden="true" />
          {t("message.generatedImageRetry")}
        </button>
      )}
    </div>
  );
}

function GeneratedImageThumbnail({
  sessionId,
  image,
  load,
  save,
}: {
  sessionId: string;
  image: GeneratedImageIdentity;
  load: (image: GeneratedImageIdentity) => Promise<GeneratedImagePreview>;
  save?: (image: GeneratedImageIdentity) => Promise<GeneratedImageSaveResult>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { data, isError, isPending } = useQuery(
    generatedImagePreviewQueryOptions(sessionId, image, load),
  );
  const src = data ? `data:${data.mimeType};base64,${data.data}` : null;
  return (
    <GeneratedImageContextMenu
      key={`${sessionId}:${image.entryId}:${image.index}`}
      request={{ sessionId, entryId: image.entryId, index: image.index }}
    >
      <button
        type="button"
        className="generated-image-thumb enabled:cursor-pointer disabled:cursor-not-allowed!"
        onClick={() => setOpen(true)}
        disabled={!data && !isError}
        aria-label={t("message.generatedImagePreview")}
        aria-busy={isPending && !data && !isError}
      >
        {src ? (
          <img
            className="generated-image-thumb-img"
            src={src}
            alt=""
          />
        ) : (
          <span
            className={`generated-image-thumb-fallback${isError ? "" : " is-loading"}`}
            role="status"
          >
            {isError ? (
              t("message.generatedImageLoadFailed")
            ) : (
              <>
                <LoaderCircle
                  size={16}
                  className="animate-spin"
                  aria-hidden="true"
                />
                <span>{t("message.generatedImageLoading")}</span>
              </>
            )}
          </span>
        )}
      </button>
      <ChatImagePreview
        src={src}
        alt={t("message.imagePreview")}
        isOpen={open && !!src}
        onClose={() => setOpen(false)}
        onSave={save ? () => save(image) : undefined}
      />
    </GeneratedImageContextMenu>
  );
}

export function GeneratedImages({
  sessionId,
  images,
  phase,
  placeholderCount = 1,
  failureDetail,
  load,
  save,
  onRetry,
  retryDisabled,
}: {
  sessionId?: string;
  images: readonly GeneratedImageIdentity[];
  phase: GeneratedImageActivity | null;
  placeholderCount?: number;
  failureDetail?: string;
  load?: (image: GeneratedImageIdentity) => Promise<GeneratedImagePreview>;
  save?: (image: GeneratedImageIdentity) => Promise<GeneratedImageSaveResult>;
  onRetry?: () => void;
  retryDisabled?: boolean;
}) {
  const { t } = useTranslation();
  if ((!sessionId || !load || !images.length) && !phase) return null;
  return (
    <div className="mt-2">
      {phase === "failed" && images.length === 0 ? (
        <GeneratedImageStopped
          detail={failureDetail}
          onRetry={onRetry}
          retryDisabled={retryDisabled}
        />
      ) : null}
      {sessionId && load && images.length > 0 && (
        <ul
          className="m-0 flex list-none flex-wrap gap-2 p-0"
          aria-label={t("message.generatedImagesAria")}
        >
          {images.map((image) => (
            <li key={`${image.entryId}:${image.index}`}>
              <GeneratedImageThumbnail
                sessionId={sessionId}
                image={image}
                load={load}
                save={save}
              />
            </li>
          ))}
        </ul>
      )}
      {phase === "running" || phase === "waiting" ? (
        <GeneratedImagePlaceholder phase={phase} count={placeholderCount} />
      ) : null}
      {phase === "failed" && images.length > 0 ? (
        <GeneratedImageStopped
          detail={failureDetail}
          onRetry={onRetry}
          retryDisabled={retryDisabled}
        />
      ) : null}
    </div>
  );
}
