import { queryOptions } from "@tanstack/react-query";
import type {
  AttachmentPreview,
  FileAttachment,
} from "../../shared/attachments";
import type { DesktopBridge } from "../../shared/protocol";
import { generatedImageFileExtension, type GeneratedImageIdentity } from "../../shared/generated-image";

export type AttachmentPreviewScope =
  | { source: "pending"; sessionId?: string }
  | { source: "session"; sessionId: string };
export type AttachmentPreviewTarget = (AttachmentPreviewScope & {
  attachment: FileAttachment;
})
  | { source: "generated"; sessionId: string; image: GeneratedImageIdentity; attachment: FileAttachment };

export function attachmentTargetKey(target: AttachmentPreviewTarget): string {
  return JSON.stringify([target.source, target.sessionId ?? null, target.source === "generated" ? [target.image.entryId, target.image.index] : target.attachment.id]);
}

export function generatedImageTarget(sessionId: string, image: GeneratedImageIdentity): AttachmentPreviewTarget {
  return { source: "generated", sessionId, image, attachment: { id: `${image.entryId}:${image.index}`, name: `image-${image.index + 1}.${generatedImageFileExtension(image.mimeType)}`, size: image.bytes } };
}

export function loadAttachmentPreview(
  reads: Pick<DesktopBridge, "previewAttachment" | "previewPendingAttachment"> & Partial<Pick<DesktopBridge, "previewGeneratedImage">>,
  target: AttachmentPreviewTarget,
): Promise<AttachmentPreview> {
  const { attachment, sessionId } = target;
  if (target.source === "generated") {
    if (!reads.previewGeneratedImage) return Promise.reject(new Error("image_preview_unavailable"));
    return reads.previewGeneratedImage({ sessionId: target.sessionId, entryId: target.image.entryId, index: target.image.index })
      .then(preview => ({ kind: "image", attachment, ...preview }));
  }
  return target.source === "pending"
    ? reads.previewPendingAttachment({ attachment, sessionId })
    : reads.previewAttachment({ attachment, sessionId: target.sessionId });
}

export function attachmentPreviewQueryOptions(
  target: AttachmentPreviewTarget | null,
  load: (target: AttachmentPreviewTarget) => Promise<AttachmentPreview>,
) {
  return queryOptions({
    queryKey: ["attachment-preview", target] as const,
    queryFn: async ({ signal }) => {
      signal.throwIfAborted();
      const result = target ? await load(target) : null;
      signal.throwIfAborted();
      return result;
    },
    enabled: target !== null,
    networkMode: "always",
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}
