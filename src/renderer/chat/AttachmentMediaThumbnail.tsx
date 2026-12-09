import { CubeIcon } from "../ui/CubeIcon";
import { useQuery } from "@tanstack/react-query";
import type {
  AttachmentPreview,
  FileAttachment,
} from "../../shared/attachments";
import {
  attachmentPreviewQueryOptions,
  type AttachmentPreviewTarget,
} from "./attachment-preview";

export function isVisualAttachment(attachment: FileAttachment): boolean {
  return /\.(?:png|jpe?g|gif|webp|mp4|mov|webm|m4v)$/i.test(attachment.name);
}

export function AttachmentMediaThumbnail({
  target,
  load,
}: {
  target: AttachmentPreviewTarget;
  load: (target: AttachmentPreviewTarget) => Promise<AttachmentPreview>;
}) {
  const { data: preview } = useQuery(
    attachmentPreviewQueryOptions(target, load),
  );
  if (preview?.kind === "video") return (
    <span className="relative block">
      <video className="attachment-image-thumbnail" muted playsInline preload="metadata"
        aria-label={target.attachment.name}
        src={`data:${preview.mimeType};base64,${preview.data}#t=0.001`} />
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
        <CubeIcon name="play" size={24} className="rounded-full bg-black/50 p-1 text-white" />
      </span>
    </span>
  );
  if (preview?.kind !== "image")
    return <span className="attachment-image-placeholder" aria-hidden="true" />;
  return (
    <img
      className="attachment-image-thumbnail"
      src={`data:${preview.mimeType};base64,${preview.data}`}
      alt={target.attachment.name}
      loading="lazy"
    />
  );
}
