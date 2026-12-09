import { MAX_ATTACHMENTS } from "../../shared/attachments";
import { parseUserFacingError } from "../../shared/user-error";

export function attachmentLimitMessage(
  error: unknown,
  translate: (key: string, options?: {count: number}) => string,
): string | null {
  const code = parseUserFacingError(error)?.code;
  if (code === "attachment_too_large") return translate("main.attachmentTooLarge");
  if (code === "attachment_too_many") return translate("main.maxFilesPerPick", {count: MAX_ATTACHMENTS});
  return null;
}

export function reportAttachmentSelectionError(
  error: unknown,
  translate: (key: string, options?: {count: number}) => string,
  notify: (message: string) => void,
  failure: (error: unknown) => void,
): void {
  const notice = attachmentLimitMessage(error, translate);
  if (notice) notify(notice);
  else failure(error);
}
