import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AttachmentPreview, FileAttachment } from "../../shared/attachments";
import {
  attachmentPreviewQueryOptions,
  type AttachmentPreviewScope,
} from "./attachment-preview";
import { ChatImagePreview } from "./ChatImagePreview";

export function isImageAttachment(attachment: FileAttachment): boolean {
  return /\.(?:png|jpe?g|gif|webp)$/i.test(attachment.name);
}

export function MessageImageAttachment({
  attachment,
  previewScope,
  load,
}: {
  attachment: FileAttachment;
  previewScope: AttachmentPreviewScope;
  load: (attachment: FileAttachment) => Promise<AttachmentPreview>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const target = { ...previewScope, attachment };
  const query = useQuery(
    attachmentPreviewQueryOptions(target, () => load(attachment)),
  );
  const preview = query.data?.kind === "image" ? query.data : null;
  const src = preview ? `data:${preview.mimeType};base64,${preview.data}` : null;
  return (
    <>
      <button
        type="button"
        className="inline-flex max-w-[min(320px,72vw,100%)] cursor-pointer items-center gap-1.5 rounded-[7px] border border-border bg-surface px-2.5 py-1.5 text-left text-[11.5px] text-foreground shadow-card transition-colors hover:border-accent/30 hover:bg-accent-soft hover:text-foreground disabled:cursor-not-allowed! disabled:opacity-60 enabled:cursor-pointer message-image-attachment"
        onClick={() => {
          if (src) setOpen(true);
          else if (query.isError) void query.refetch();
        }}
        disabled={!src && !query.isError}
        title={t(
          query.isError ? "message.generatedImageLoadFailed" : "message.imagePreviewTitle",
          { name: attachment.name },
        )}
        aria-label={t("message.imagePreviewTitle", { name: attachment.name })}
        aria-busy={query.isPending && !query.isError}
      >
        {src ? (
          <img
            className="attachment-image-thumbnail"
            src={src}
            alt={attachment.name}
            loading="lazy"
          />
        ) : (
          <span className="attachment-image-placeholder" role="status">
            {query.isError ? (
              t("message.generatedImageLoadFailed")
            ) : (
              <LoaderCircle
                size={16}
                className="mx-auto mt-5 animate-spin"
                aria-label={t("message.generatedImageLoading")}
              />
            )}
          </span>
        )}
      </button>
      <ChatImagePreview
        src={src}
        alt={attachment.name}
        isOpen={open && !!src}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
