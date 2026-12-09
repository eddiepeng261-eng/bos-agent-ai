import type { SessionView } from "../../shared/workspace";
import {
  attachmentTargetKey,
  generatedImageTarget,
  type AttachmentPreviewTarget,
} from "../chat/attachment-preview";

export function uniqueFileTargets(
  targets: readonly AttachmentPreviewTarget[],
): AttachmentPreviewTarget[] {
  return [
    ...new Map(
      targets.map((target) => [attachmentTargetKey(target), target]),
    ).values(),
  ];
}

/** References only; bytes and authorization stay in Main and the preview Query. */
export function conversationFileTargets(
  session: SessionView | null,
): AttachmentPreviewTarget[] {
  if (!session) return [];
  const sessionId = session.summary.id;
  return uniqueFileTargets(
    session.branch.flatMap((entry) => [
      ...(entry.attachments ?? []).map((attachment) => ({
        source: "session" as const,
        sessionId,
        attachment,
      })),
      ...(entry.generatedImages ?? []).map((image) =>
        generatedImageTarget(sessionId, { ...image, entryId: image.entryId ?? entry.id }),
      ),
    ]),
  );
}

/** Chat links may open known attachments, never arbitrary local files. Ambiguous names stay inert. */
export function referencedAttachment(
  reference: string,
  targets: readonly AttachmentPreviewTarget[],
): AttachmentPreviewTarget | null {
  let name: string;
  try {
    name = decodeURIComponent(reference).replace(/^\.\//, "");
  } catch {
    return null;
  }
  if (/[\\/:]/.test(name)) return null;
  const matches = uniqueFileTargets(targets).filter(
    (target) => target.attachment.name === name,
  );
  return matches.length === 1 ? matches[0]! : null;
}
